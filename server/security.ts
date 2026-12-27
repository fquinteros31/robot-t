import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Environment } from '../shared/types';
export interface Credentials {apiKey:string;apiSecret:string;environment:Exclude<Environment,'demo'>;}

// Windows DPAPI protects each vault key with the current OS user's identity.
// Neither keys nor decrypted credentials are sent to the browser.
function protectWindows(input:Buffer, decrypt:boolean):Buffer {
  const code=`Add-Type -AssemblyName System.Security; $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $result=[Security.Cryptography.ProtectedData]::${decrypt?'Unprotect':'Protect'}($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($result))`;
  return Buffer.from(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',code],{input:input.toString('base64'),encoding:'utf8',windowsHide:true}).trim(),'base64');
}

export interface VaultKeyVersion {
  version: number;
  key: Buffer;
  createdAt: string;
}
export interface VaultKeyring {
  active: number;
  versions: VaultKeyVersion[];
}
/** Injected key-management boundary; production uses the protected local file provider. */
export interface VaultKeyProvider {
  load(): VaultKeyring | undefined;
  save(keyring: VaultKeyring): void;
}
interface StoredKeyVersion { version:number; key:string; createdAt:string; }
interface StoredKeyring { format:1; active:number; versions:StoredKeyVersion[]; }

/** Default provider: one JSON keyring with a versioned, OS-protected (Windows) or 0600 file. */
export class FileVaultKeyProvider implements VaultKeyProvider {
  constructor(private readonly directory: string, private readonly now: () => Date = () => new Date()) {}

  private get keyringPath(){return join(this.directory,'master-keys.json');}
  private get legacyPath(){return join(this.directory,process.platform==='win32'?'master.dpapi':'master.key');}
  private protect(bytes:Buffer,decrypt:boolean){return process.platform==='win32'?protectWindows(bytes,decrypt):bytes;}

  load(): VaultKeyring | undefined {
    if(existsSync(this.keyringPath)){
      let parsed:StoredKeyring;
      try{parsed=JSON.parse(readFileSync(this.keyringPath,'utf8')) as StoredKeyring;}
      catch{throw new Error('No se pudo leer el llavero versionado del servidor');}
      if(!parsed||parsed.format!==1||!Number.isInteger(parsed.active)||!Array.isArray(parsed.versions)||!parsed.versions.length)throw new Error('El llavero versionado del servidor es inválido');
      const versions=parsed.versions.map(entry=>{
        if(!entry||!Number.isInteger(entry.version)||entry.version<=0||typeof entry.key!=='string'||typeof entry.createdAt!=='string')throw new Error('El llavero versionado del servidor es inválido');
        const key=this.protect(Buffer.from(entry.key,'base64'),true);
        if(key.length!==32)throw new Error('No se pudo abrir la clave de cifrado del servidor');
        return {version:entry.version,key,createdAt:entry.createdAt};
      });
      if(!versions.some(entry=>entry.version===parsed.active))throw new Error('El llavero no contiene la versión activa');
      return {active:parsed.active,versions};
    }
    // Read installations created before versioned keyrings. The legacy material becomes
    // key version 1 on next save; legacy raw ciphertexts remain readable through fallback.
    if(existsSync(this.legacyPath)){
      const raw=readFileSync(this.legacyPath);
      const key=process.platform==='win32'?protectWindows(raw,true):raw;
      if(key.length!==32)throw new Error('No se pudo abrir la clave de cifrado del servidor');
      return {active:1,versions:[{version:1,key,createdAt:this.now().toISOString()}]};
    }
    return undefined;
  }

  save(keyring: VaultKeyring): void {
    mkdirSync(this.directory,{recursive:true});
    const stored:StoredKeyring={
      format:1,active:keyring.active,
      versions:keyring.versions.map(entry=>({
        version:entry.version,
        key:this.protect(entry.key,false).toString('base64'),
        createdAt:entry.createdAt,
      })),
    };
    const target=this.keyringPath,temp=`${target}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
    try{
      writeFileSync(temp,JSON.stringify(stored),{mode:0o600,flag:'wx'});
      renameSync(temp,target);
    }catch(error){
      try{unlinkSync(temp);}catch{}
      throw error;
    }
  }
}

export interface VaultOptions {
  allowCreate?: boolean;
  keyProvider?: VaultKeyProvider;
  scope?: string;
  profileId?: string;
  now?: () => Date;
}

export interface VaultRotationResult {
  previousVersion: number;
  activeVersion: number;
  retainedVersions: number[];
  retiredVersions: number[];
}

const ENVELOPE_PREFIX='v2';
const scopeFor=(options:VaultOptions)=>options.scope??(options.profileId?`profile:${options.profileId}`:'default');

function cloneKeyring(keyring:VaultKeyring):VaultKeyring {
  return {active:keyring.active,versions:keyring.versions.map(entry=>({version:entry.version,key:Buffer.from(entry.key),createdAt:entry.createdAt}))};
}

export class Vault {
  private readonly provider: VaultKeyProvider;
  private readonly now: () => Date;
  readonly scope: string;
  private keyring: VaultKeyring;

  constructor(directory:string,options:VaultOptions={}) {
    this.scope=scopeFor(options);
    this.now=options.now??(()=>new Date());
    if(options.keyProvider)this.provider=options.keyProvider;
    else{
      mkdirSync(directory,{recursive:true});
      this.provider=new FileVaultKeyProvider(directory,this.now);
    }
    const loaded=this.provider.load();
    if(loaded){
      if(!Number.isInteger(loaded.active)||!loaded.versions.length||!loaded.versions.some(entry=>entry.version===loaded.active)||loaded.versions.some(entry=>!Number.isInteger(entry.version)||entry.key.length!==32)){
        throw new Error('El llavero versionado del servidor es inválido');
      }
      this.keyring=cloneKeyring(loaded);
    }else{
      if(options.allowCreate===false)throw new Error('Falta la clave de cifrado del servidor y existen perfiles cifrados. No se creó una clave nueva.');
      this.keyring={active:1,versions:[{version:1,key:randomBytes(32),createdAt:this.now().toISOString()}]};
      this.provider.save(this.keyring);
    }
  }

  get activeVersion(){return this.keyring.active;}
  keyInfo(){
    return {
      scope:this.scope,
      active:this.activeVersion,
      versions:this.keyring.versions.map(entry=>({version:entry.version,createdAt:entry.createdAt,active:entry.version===this.activeVersion})),
    };
  }

  private key(version:number){
    const entry=this.keyring.versions.find(item=>item.version===version);
    if(!entry)throw new Error('La versión de clave requerida no está disponible para descifrar');
    return entry;
  }
  private aad(version:number){return Buffer.from(`robot-t|${this.scope}|v${version}`,'utf8');}

  private encryptWith(version:number,value:string):string {
    const entry=this.key(version);
    const iv=randomBytes(12);
    const cipher=createCipheriv('aes-256-gcm',entry.key,iv);
    cipher.setAAD(this.aad(version));
    const encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);
    return `${ENVELOPE_PREFIX}:${version}:${Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64')}`;
  }
  private decryptWith(version:number,value:string):string {
    const entry=this.key(version);
    const data=Buffer.from(value,'base64');
    if(data.length<28)throw new Error('Bloque cifrado inválido');
    const iv=data.subarray(0,12);
    const decipher=createDecipheriv('aes-256-gcm',entry.key,iv);
    decipher.setAAD(this.aad(version));
    decipher.setAuthTag(data.subarray(12,28));
    return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString('utf8');
  }
  /** Legacy unversioned AES-GCM values from before P06 remain readable with a retained key. */
  private decryptLegacy(value:string):string {
    const data=Buffer.from(value,'base64');
    if(data.length<28)throw new Error('Bloque cifrado inválido');
    const order=[...this.keyring.versions].sort((left,right)=>Number(right.version===this.keyring.active)-Number(left.version===this.keyring.active)||right.version-left.version);
    for(const entry of order){
      try{
        const decipher=createDecipheriv('aes-256-gcm',entry.key,data.subarray(0,12));
        decipher.setAuthTag(data.subarray(12,28));
        return Buffer.concat([decipher.update(data.subarray(28)),decipher.final()]).toString('utf8');
      }catch{/* Try the next retained key version. */}
    }
    throw new Error('No se pudo descifrar el bloque con las claves disponibles');
  }

  encrypt(value:Credentials,scope?:string):string {return this.encryptText(JSON.stringify(value),scope);}
  decrypt(value:string,scope?:string):Credentials {return JSON.parse(this.decryptText(value,scope)) as Credentials;}
  encryptText(value:string,scope?:string):string {
    const effectiveScope=scope??this.scope;
    if(effectiveScope===this.scope)return this.encryptWith(this.activeVersion,value);
    return this.withScope(effectiveScope).encryptWith(this.activeVersion,value);
  }
  decryptText(value:string,scope?:string):string {
    const effectiveScope=scope??this.scope;
    const target=effectiveScope===this.scope?this:this.withScope(effectiveScope);
    if(value.startsWith(`${ENVELOPE_PREFIX}:`)){
      const parts=value.split(':');
      if(parts.length!==3||!parts[1]||!parts[2])throw new Error('Bloque cifrado inválido');
      const version=Number(parts[1]);
      if(!Number.isInteger(version)||version<=0)throw new Error('Bloque cifrado inválido');
      return target.decryptWith(version,parts[2]);
    }
    return target.decryptLegacy(value);
  }
  private withScope(scope:string):Vault {
    const clone=Object.create(Object.getPrototypeOf(this)) as Vault;
    Object.assign(clone,this,{scope});
    return clone;
  }

  /**
   * Installs a new key version, proves the new version can be persisted and read,
   * and only then optionally retires older versions after the caller re-encrypted data.
   */
  async rotateKey(options:{
    verify?:(vault:Vault,version:number)=>boolean|Promise<boolean>;
    reencrypt?:(vault:Vault,version:number)=>void|Promise<void>;
    retirePrevious?:boolean;
  }={}):Promise<VaultRotationResult> {
    const previous=cloneKeyring(this.keyring);
    const previousVersion=previous.active;
    const nextVersion=Math.max(...previous.versions.map(entry=>entry.version))+1;
    const candidate:VaultKeyring={
      active:nextVersion,
      versions:[...previous.versions.map(entry=>({...entry,key:Buffer.from(entry.key)})),{version:nextVersion,key:randomBytes(32),createdAt:this.now().toISOString()}],
    };
    this.provider.save(candidate);
    const beforeVerification=cloneKeyring(this.keyring);
    this.keyring=candidate;
    try{
      const probe=this.encryptText('vault-rotation-probe');
      const reloaded=this.provider.load();
      if(!reloaded||!reloaded.versions.some(entry=>entry.version===nextVersion))throw new Error('La nueva versión de clave no quedó disponible');
      const verificationVault=Object.create(Object.getPrototypeOf(this)) as Vault;
      Object.assign(verificationVault,this,{keyring:cloneKeyring(reloaded)});
      const decoded=verificationVault.decryptText(probe);
      if(decoded!=='vault-rotation-probe')throw new Error('La nueva versión de clave no pudo verificar la lectura');
      if(options.verify){const ok=await options.verify(verificationVault,nextVersion);if(ok!==true)throw new Error('La verificación de lectura de la nueva versión de clave falló');}
    }catch(error){
      this.keyring=beforeVerification;
      this.provider.save(beforeVerification);
      throw error;
    }
    const shouldRetire=options.retirePrevious??Boolean(options.reencrypt);
    if(options.reencrypt){
      await options.reencrypt(this,nextVersion);
      if(shouldRetire){
        const retired=this.keyring.versions.filter(entry=>entry.version!==nextVersion).map(entry=>entry.version);
        this.keyring={active:nextVersion,versions:this.keyring.versions.filter(entry=>entry.version===nextVersion)};
        this.provider.save(this.keyring);
        return {previousVersion,activeVersion:nextVersion,retainedVersions:[nextVersion],retiredVersions:retired};
      }
    }
    return {previousVersion,activeVersion:nextVersion,retainedVersions:this.keyring.versions.map(entry=>entry.version),retiredVersions:[]};
  }

  /** Removes a non-active version only after an explicit read verification succeeds. */
  async retireVersion(version:number,verify:()=>boolean|Promise<boolean>):Promise<void> {
    if(version===this.keyring.active)throw new Error('No se puede retirar la versión activa de la clave');
    if(!this.keyring.versions.some(entry=>entry.version===version))return;
    const ok=await verify();
    if(ok!==true)throw new Error('No se retiró la versión de clave sin verificar la lectura');
    this.keyring={active:this.keyring.active,versions:this.keyring.versions.filter(entry=>entry.version!==version)};
    this.provider.save(this.keyring);
  }
}
