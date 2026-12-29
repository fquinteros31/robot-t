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
/**
 * Custody contract (M47). A vault is bound to one profile scope (`default` for the
 * primary installation, `profile:<id>` for additional profiles) and the scope is
 * part of the AES-GCM AAD, so material sealed for profile A never opens under
 * profile B even when both vaults share a provider instance.
 *
 * The synchronous provider is the local boundary only: `load`/`save` exchange a
 * whole versioned keyring with a local custodian (OS-protected file) and are
 * never called from a remote service. Remote custody uses
 * {@link AsyncVaultKeyProvider} (see server/external-vault.ts), which MUST be
 * opened outside the order cycle: the async unwrap happens once at startup or
 * during a staged rotation, the resulting keyring lives only in process memory,
 * and no key material is ever written to a temporary file, a log, or the browser.
 *
 * Every version keeps its own key; `active` is the only reference that changes
 * during rotation, and changing it is a single persisted keyring replacement.
 * Providers must preserve `versions` (version, key, createdAt) verbatim, must
 * never log the keyring, and must reject a save atomically instead of writing a
 * partial keyring. An external reference (`provider://profile/version`) is a
 * non-secret identifier recorded by callers; it is not a credential.
 */
export interface VaultKeyProvider {
  load(): VaultKeyring | undefined;
  save(keyring: VaultKeyring): void;
}

/**
 * Remote custody boundary (KMS/HSM-style). Implementations perform network or
 * provider calls asynchronously and return the unwrapped keyring only to the
 * in-process caller. A provider that never exports keys does not implement this
 * interface; it implements envelope protect/open instead (external-vault.ts).
 */
export interface AsyncVaultKeyProvider {
  loadAsync(): Promise<VaultKeyring | undefined>;
  saveAsync(keyring: VaultKeyring): Promise<void>;
}

function cloneVaultKeyring(keyring: VaultKeyring): VaultKeyring {
  return { active: keyring.active, versions: keyring.versions.map(entry => ({ version: entry.version, key: Buffer.from(entry.key), createdAt: entry.createdAt })) };
}

/** In-process provider used as the live mirror of an async-opened vault. */
export class InMemoryVaultKeyProvider implements VaultKeyProvider {
  private keyring: VaultKeyring | undefined;
  constructor(initial?: VaultKeyring) { if (initial) this.keyring = cloneVaultKeyring(initial); }
  load(): VaultKeyring | undefined { return this.keyring ? cloneVaultKeyring(this.keyring) : undefined; }
  save(keyring: VaultKeyring): void { this.keyring = cloneVaultKeyring(keyring); }
  peek(): VaultKeyring | undefined { return this.keyring ? cloneVaultKeyring(this.keyring) : undefined; }
}

/** Version referenced by a `v2:<version>:<ciphertext>` envelope, if present. */
export function envelopeVersion(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined;
  const match = /^v2:(\d+):(.+)$/.exec(value);
  if (!match) return undefined;
  const version = Number(match[1]);
  return Number.isInteger(version) && version > 0 ? version : undefined;
}

/** Sorted, de-duplicated key versions referenced by stored envelopes (never decrypts). */
export function collectEnvelopeVersions(values: Iterable<unknown>): number[] {
  const found = new Set<number>();
  for (const value of values) {
    const version = envelopeVersion(value);
    if (version !== undefined) found.add(version);
  }
  return [...found].sort((a, b) => a - b);
}
interface StoredKeyVersion { version:number; key:string; createdAt:string; }
interface StoredKeyring { format:1; active:number; versions:StoredKeyVersion[]; }

/**
 * Default local provider: one JSON keyring with a versioned, OS-protected
 * (Windows DPAPI) or 0600 file. Custodian is the host OS user/filesystem;
 * legacy single-key files (`master.dpapi`/`master.key`) load as version 1 so
 * pre-keyring installations — including Telegram-only ones — stay readable.
 */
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
  /** Remote custody opened via {@link Vault.openAsync}; never load it in the constructor. */
  asyncKeyProvider?: AsyncVaultKeyProvider;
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

/** How long a replaced key version is retained for recovery before it may retire. */
export const DEFAULT_VAULT_RECOVERY_WINDOW_MS = 7 * 86_400_000;

export type VaultRotationStage = 'prepared' | 'verified-prepared' | 'committed' | 'reopened' | 'reencrypting' | 'ready';

export interface VaultStagedRotationResult {
  previousVersion: number;
  activeVersion: number;
  preparedVersion: number;
  retainedVersions: number[];
  retiredVersions: number[];
  /** ISO instant before which the previous version must be retained. */
  previousRetainedUntil: string;
  stage: VaultRotationStage;
}

export interface VaultStagedRotationOptions {
  /** Called with a vault that already holds the candidate key, at the prepared gate and again after reopening the persisted reference. Must return true. */
  verify?: (vault: Vault, version: number, stage: 'prepared' | 'reopened', probe: string) => boolean | Promise<boolean>;
  /** Re-seals stored material under the now-active version. Failure leaves both versions readable and nothing retired. */
  reencrypt?: (vault: Vault, version: number) => void | Promise<void>;
  recoveryWindowMs?: number;
  now?: () => Date;
  /** Observer for stage transitions. Throwing before commit rolls the preparation back; throwing after commit leaves the committed, retained state recoverable. */
  onStage?: (stage: VaultRotationStage, result: VaultStagedRotationResult) => void | Promise<void>;
}

const ENVELOPE_PREFIX='v2';
const scopeFor=(options:VaultOptions)=>options.scope??(options.profileId?`profile:${options.profileId}`:'default');

function cloneKeyring(keyring:VaultKeyring):VaultKeyring {
  return {active:keyring.active,versions:keyring.versions.map(entry=>({version:entry.version,key:Buffer.from(entry.key),createdAt:entry.createdAt}))};
}

export class Vault {
  private readonly provider: VaultKeyProvider;
  private readonly asyncProvider?: AsyncVaultKeyProvider;
  private readonly now: () => Date;
  readonly scope: string;
  private keyring: VaultKeyring;

  private static validateKeyring(loaded: VaultKeyring): void {
    if(!Number.isInteger(loaded.active)||!loaded.versions.length||!loaded.versions.some(entry=>entry.version===loaded.active)||loaded.versions.some(entry=>!Number.isInteger(entry.version)||entry.version<=0||entry.key.length!==32||typeof entry.createdAt!=='string')){
      throw new Error('El llavero versionado del servidor es inválido');
    }
  }

  constructor(directory:string,options:VaultOptions={}) {
    this.scope=scopeFor(options);
    this.now=options.now??(()=>new Date());
    if(options.asyncKeyProvider&&!options.keyProvider){
      // A remote unwrap cannot run in a synchronous constructor. Opening it here
      // would either block the event loop or silently invent an empty local key.
      throw new Error('El proveedor remoto de claves debe abrirse con Vault.openAsync fuera del ciclo de órdenes');
    }
    this.asyncProvider=options.asyncKeyProvider;
    if(options.keyProvider)this.provider=options.keyProvider;
    else{
      mkdirSync(directory,{recursive:true});
      this.provider=new FileVaultKeyProvider(directory,this.now);
    }
    const loaded=this.provider.load();
    if(loaded){
      Vault.validateKeyring(loaded);
      this.keyring=cloneKeyring(loaded);
    }else{
      if(options.allowCreate===false)throw new Error('Falta la clave de cifrado del servidor y existen perfiles cifrados. No se creó una clave nueva.');
      this.keyring={active:1,versions:[{version:1,key:randomBytes(32),createdAt:this.now().toISOString()}]};
      this.provider.save(this.keyring);
    }
  }

  /**
   * Opens a remotely custodied keyring. The async load happens here, once,
   * outside the order cycle; afterwards the vault works synchronously from an
   * in-memory mirror and staged rotations persist back through the provider.
   * Material is never written to a temporary file by this path.
   */
  static async openAsync(options:VaultOptions&{asyncKeyProvider:AsyncVaultKeyProvider}):Promise<Vault>{
    const loaded=await options.asyncKeyProvider.loadAsync();
    if(!loaded&&options.allowCreate===false)throw new Error('Falta la clave de cifrado del servidor y existen perfiles cifrados. No se creó una clave nueva.');
    const memory=new InMemoryVaultKeyProvider(loaded);
    const vault=new Vault('',{...options,keyProvider:memory,asyncKeyProvider:options.asyncKeyProvider});
    if(!loaded)await options.asyncKeyProvider.saveAsync(cloneKeyring(vault.keyring));
    return vault;
  }

  private async persistKeyring(keyring:VaultKeyring):Promise<void>{
    const copy=cloneKeyring(keyring);
    Vault.validateKeyring(copy);
    if(this.asyncProvider)await this.asyncProvider.saveAsync(cloneKeyring(copy));
    this.provider.save(cloneKeyring(copy));
  }

  private async reloadKeyring():Promise<VaultKeyring|undefined>{
    if(this.asyncProvider){
      const loaded=await this.asyncProvider.loadAsync();
      if(!loaded)return this.provider.load();
      Vault.validateKeyring(loaded);
      this.provider.save(cloneKeyring(loaded));
      return cloneKeyring(loaded);
    }
    const loaded=this.provider.load();
    if(loaded)Vault.validateKeyring(loaded);
    return loaded?cloneKeyring(loaded):undefined;
  }

  private vaultWithKeyring(keyring:VaultKeyring):Vault{
    const clone=Object.create(Object.getPrototypeOf(this)) as Vault;
    Object.assign(clone,this,{keyring:cloneKeyring(keyring)});
    return clone;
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
   * Staged rotation (M47):
   * 1. prepare — persist the candidate beside the still-active previous version;
   * 2. verify the candidate opens the expected material (probe + caller check);
   * 3. commit — replace the persisted reference in a single save, then reload
   *    and verify the reopened keyring actually opens the probe;
   * 4. optionally re-encrypt stored material under the new version.
   * The previous version is always retained by this method. Failures before
   * commit roll the preparation back; failures after commit (including an
   * interrupted re-encryption) leave the new version active with the previous
   * version retained, so both old and new envelopes stay readable and the
   * operator can complete or roll back during the recovery window.
   */
  async rotateKeyStaged(options:VaultStagedRotationOptions={}):Promise<VaultStagedRotationResult> {
    const nowFn=options.now??this.now;
    const previous=cloneKeyring(this.keyring);
    const previousVersion=previous.active;
    const preparedVersion=Math.max(...previous.versions.map(entry=>entry.version))+1;
    const windowMs=options.recoveryWindowMs??DEFAULT_VAULT_RECOVERY_WINDOW_MS;
    const preparedAt=nowFn();
    const previousRetainedUntil=new Date(preparedAt.getTime()+windowMs).toISOString();
    const candidateEntry={version:preparedVersion,key:randomBytes(32),createdAt:preparedAt.toISOString()};
    const preparedKeyring:VaultKeyring={active:previousVersion,versions:[...previous.versions,candidateEntry]};
    const committedKeyring:VaultKeyring={active:preparedVersion,versions:[...previous.versions,candidateEntry]};
    const result=(stage:VaultRotationStage,activeVersion:number):VaultStagedRotationResult=>({
      previousVersion,activeVersion,preparedVersion,
      retainedVersions:committedKeyring.versions.map(entry=>entry.version),
      retiredVersions:[],previousRetainedUntil,stage,
    });
    const notify=async(stage:VaultRotationStage,activeVersion:number)=>{if(options.onStage)await options.onStage(stage,result(stage,activeVersion));};
    const rollbackPrepared=async()=>{
      try{await this.persistKeyring(previous);}catch{/* A dormant, non-active candidate is harmless and can be retired later. */}
    };

    await this.persistKeyring(preparedKeyring);
    try{
      await notify('prepared',previousVersion);
      const reloaded=await this.reloadKeyring();
      if(!reloaded||!reloaded.versions.some(entry=>entry.version===preparedVersion))throw new Error('La nueva versión de clave no quedó disponible');
      const preparedVault=this.vaultWithKeyring({active:preparedVersion,versions:reloaded.versions});
      const probe=preparedVault.encryptText('vault-rotation-probe');
      if(preparedVault.decryptText(probe)!=='vault-rotation-probe')throw new Error('La nueva versión de clave no pudo verificar la lectura');
      if(options.verify){const ok=await options.verify(preparedVault,preparedVersion,'prepared',probe);if(ok!==true)throw new Error('La verificación de lectura de la nueva versión de clave falló');}
      await notify('verified-prepared',previousVersion);
    }catch(error){
      await rollbackPrepared();
      throw error;
    }

    await this.persistKeyring(committedKeyring);
    this.keyring=cloneKeyring(committedKeyring);
    await notify('committed',preparedVersion);

    try{
      const reloaded=await this.reloadKeyring();
      if(!reloaded||reloaded.active!==preparedVersion||!reloaded.versions.some(entry=>entry.version===preparedVersion))throw new Error('La referencia a la nueva versión de clave no quedó disponible al reabrir');
      const reopenedVault=this.vaultWithKeyring(reloaded);
      const probe=reopenedVault.encryptText('vault-rotation-probe');
      if(reopenedVault.decryptText(probe)!=='vault-rotation-probe')throw new Error('La nueva versión de clave no pudo verificar la reapertura');
      if(options.verify){const ok=await options.verify(reopenedVault,preparedVersion,'reopened',probe);if(ok!==true)throw new Error('La verificación de reapertura de la nueva versión de clave falló');}
    }catch(error){
      const rollback:VaultKeyring={active:previousVersion,versions:cloneKeyring(committedKeyring).versions};
      try{await this.persistKeyring(rollback);this.keyring=cloneKeyring(rollback);}catch{/* Provider still holds the committed reference; keep memory consistent with it. */}
      throw error;
    }
    await notify('reopened',preparedVersion);

    if(options.reencrypt){
      await notify('reencrypting',preparedVersion);
      try{
        await options.reencrypt(this,preparedVersion);
      }catch{
        throw new Error('La rotación quedó activa sin terminar de re-cifrar el material; la versión anterior se conserva durante la ventana de recuperación');
      }
    }
    await notify('ready',preparedVersion);
    return result('ready',preparedVersion);
  }

  /**
   * Retires replaced versions only after the recovery window elapsed and the
   * caller verified that no retained material still needs them. The persisted
   * reference and this vault change only after a successful save.
   */
  async completeStagedRotation(options:{
    verify:(vault:Vault)=>boolean|Promise<boolean>;
    recoveryWindowMs?:number;
    now?:()=>Date;
    retireVersions?:number[];
  }):Promise<VaultStagedRotationResult>{
    const activeVersion=this.keyring.active;
    const activeEntry=this.keyring.versions.find(entry=>entry.version===activeVersion);
    if(!activeEntry)throw new Error('La versión activa de clave no está disponible');
    const windowMs=options.recoveryWindowMs??DEFAULT_VAULT_RECOVERY_WINDOW_MS;
    const previousRetainedUntil=new Date(Date.parse(activeEntry.createdAt)+windowMs).toISOString();
    const nowFn=options.now??this.now;
    if(nowFn().getTime()<Date.parse(previousRetainedUntil)){
      throw new Error('La ventana de recuperación de la rotación todavía no venció; la versión anterior se conserva');
    }
    const retireVersions=[...(options.retireVersions??this.keyring.versions.filter(entry=>entry.version!==activeVersion).map(entry=>entry.version))];
    if(retireVersions.includes(activeVersion))throw new Error('No se puede retirar la versión activa de la clave');
    const ok=await options.verify(this);
    if(ok!==true)throw new Error('No se completó la rotación sin verificar la lectura del material');
    const next:VaultKeyring={active:activeVersion,versions:this.keyring.versions.filter(entry=>!retireVersions.includes(entry.version))};
    await this.persistKeyring(next);
    this.keyring=cloneKeyring(next);
    return {
      previousVersion:retireVersions[0]??activeVersion,activeVersion,preparedVersion:activeVersion,
      retainedVersions:next.versions.map(entry=>entry.version),retiredVersions:retireVersions,
      previousRetainedUntil,stage:'ready',
    };
  }

  /**
   * Reverts the active reference to a retained version (e.g. after an
   * interrupted update) while keeping every version decryptable. The caller
   * must verify that no material exists only under the version being left.
   */
  async rollbackRotation(options:{
    toVersion:number;
    verify?:(vault:Vault)=>boolean|Promise<boolean>;
  }):Promise<VaultStagedRotationResult>{
    const leftVersion=this.keyring.active;
    if(options.toVersion===leftVersion)throw new Error('La versión indicada ya es la versión activa de la clave');
    if(!this.keyring.versions.some(entry=>entry.version===options.toVersion))throw new Error('La versión de clave de reversión no está disponible');
    if(options.verify){const ok=await options.verify(this);if(ok!==true)throw new Error('No se revirtió la rotación sin verificar la lectura del material');}
    const next:VaultKeyring={active:options.toVersion,versions:cloneKeyring(this.keyring).versions};
    await this.persistKeyring(next);
    this.keyring=cloneKeyring(next);
    return {
      previousVersion:leftVersion,activeVersion:options.toVersion,preparedVersion:leftVersion,
      retainedVersions:next.versions.map(entry=>entry.version),retiredVersions:[],
      previousRetainedUntil:'',stage:'ready',
    };
  }

  /**
   * Legacy rotation entry point, kept for existing callers. It delegates to the
   * staged core; when the caller re-encrypted material it may still retire the
   * previous version immediately (historical behaviour), otherwise previous
   * versions are retained.
   */
  async rotateKey(options:{
    verify?:(vault:Vault,version:number)=>boolean|Promise<boolean>;
    reencrypt?:(vault:Vault,version:number)=>void|Promise<void>;
    retirePrevious?:boolean;
  }={}):Promise<VaultRotationResult> {
    const staged=await this.rotateKeyStaged({
      verify:options.verify?async(vault,version)=>options.verify!(vault,version):undefined,
      reencrypt:options.reencrypt,
      recoveryWindowMs:0,
    });
    if(options.reencrypt&&(options.retirePrevious??true)){
      const retired=staged.retainedVersions.filter(version=>version!==staged.activeVersion);
      const next:VaultKeyring={active:staged.activeVersion,versions:this.keyring.versions.filter(entry=>entry.version===staged.activeVersion)};
      await this.persistKeyring(next);
      this.keyring=cloneKeyring(next);
      return {previousVersion:staged.previousVersion,activeVersion:staged.activeVersion,retainedVersions:[staged.activeVersion],retiredVersions:retired};
    }
    return {previousVersion:staged.previousVersion,activeVersion:staged.activeVersion,retainedVersions:staged.retainedVersions,retiredVersions:[]};

  }

  /** Removes a non-active version only after an explicit read verification succeeds. */
  async retireVersion(version:number,verify:()=>boolean|Promise<boolean>):Promise<void> {
    if(version===this.keyring.active)throw new Error('No se puede retirar la versión activa de la clave');
    if(!this.keyring.versions.some(entry=>entry.version===version))return;
    const ok=await verify();
    if(ok!==true)throw new Error('No se retiró la versión de clave sin verificar la lectura');
    const next:VaultKeyring={active:this.keyring.active,versions:this.keyring.versions.filter(entry=>entry.version!==version)};
    await this.persistKeyring(next);
    this.keyring=cloneKeyring(next);
  }
}
