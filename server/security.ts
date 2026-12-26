import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import type { Environment } from '../shared/types';
export interface Credentials {apiKey:string;apiSecret:string;environment:Exclude<Environment,'demo'>;}

// Windows DPAPI protects the AES key with the current OS user's identity.
// Neither this key nor decrypted credentials are sent to the browser.
function protectWindows(input:Buffer, decrypt:boolean):Buffer {
  const code=`Add-Type -AssemblyName System.Security; $bytes=[Convert]::FromBase64String([Console]::In.ReadToEnd()); $result=[Security.Cryptography.ProtectedData]::${decrypt?'Unprotect':'Protect'}($bytes,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Out.Write([Convert]::ToBase64String($result))`;
  return Buffer.from(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',code],{input:input.toString('base64'),encoding:'utf8',windowsHide:true}).trim(),'base64');
}
export class Vault {
  private readonly key:Buffer;
  constructor(directory:string,options:{allowCreate?:boolean}={}) {
    mkdirSync(directory,{recursive:true});
    const path=join(directory,process.platform==='win32'?'master.dpapi':'master.key');
    if(existsSync(path)){const raw=readFileSync(path);this.key=process.platform==='win32'?protectWindows(raw,true):raw;}
    else {
      if(options.allowCreate===false)throw new Error('Falta la clave de cifrado del servidor y existen perfiles cifrados. No se creó una clave nueva.');
      this.key=randomBytes(32);
      writeFileSync(path,process.platform==='win32'?protectWindows(this.key,false):this.key,{mode:0o600,flag:'wx'});
    }
    if(this.key.length!==32)throw new Error('No se pudo abrir la clave de cifrado del servidor');
  }
  encrypt(value:Credentials):string {return this.encryptText(JSON.stringify(value));}
  decrypt(value:string):Credentials {return JSON.parse(this.decryptText(value)) as Credentials;}
  encryptText(value:string):string {const iv=randomBytes(12);const cipher=createCipheriv('aes-256-gcm',this.key,iv);const encrypted=Buffer.concat([cipher.update(value,'utf8'),cipher.final()]);return Buffer.concat([iv,cipher.getAuthTag(),encrypted]).toString('base64');}
  decryptText(value:string):string {const data=Buffer.from(value,'base64');const cipher=createDecipheriv('aes-256-gcm',this.key,data.subarray(0,12));cipher.setAuthTag(data.subarray(12,28));return Buffer.concat([cipher.update(data.subarray(28)),cipher.final()]).toString('utf8');}
}
