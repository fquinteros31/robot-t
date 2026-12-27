import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { accessMode, resolveAccessConfig } from '../server/access-mode';

test('access mode is explicit and depends only on the installation launcher',()=>{
  assert.equal(accessMode('local','pc'),'local');
  assert.equal(accessMode('local-google','pc'),'local-google');
  assert.equal(accessMode('vps','vps'),'vps');
  for(const [value,installation] of [
    ['vps','pc'],['local','vps'],['local-google','vps'],['remote','pc'],['','pc'],[undefined,'pc'],[undefined,'vps'],[null,'vps'],
  ] as const){
    assert.throws(()=>accessMode(value,installation),/Modo de acceso incompatible/);
  }
});

test('VPS requires Google secrets and HTTPS, PC Google requires a localhost redirect',()=>{
  assert.throws(()=>resolveAccessConfig({}),/Modo de acceso incompatible/);
  assert.deepEqual(resolveAccessConfig({SPOT_ACCESS_MODE:'local'}),{installation:'pc',mode:'local'});
  assert.throws(()=>resolveAccessConfig({SPOT_ACCESS_MODE:'vps'}),/Modo de acceso incompatible/);
  assert.throws(()=>resolveAccessConfig({SPOT_INSTALLATION:'vps',SPOT_ACCESS_MODE:'local'}),/Modo de acceso incompatible/);
  assert.throws(()=>resolveAccessConfig({SPOT_INSTALLATION:'vps',SPOT_ACCESS_MODE:'vps'}),/Falta la configuración obligatoria SPOT_GOOGLE_CLIENT_ID/);

  const vpsBase={
    SPOT_INSTALLATION:'vps',SPOT_ACCESS_MODE:'vps',
    SPOT_GOOGLE_CLIENT_ID:'client-id',SPOT_GOOGLE_CLIENT_SECRET:'client-secret',
  };
  assert.throws(()=>resolveAccessConfig({...vpsBase,SPOT_GOOGLE_REDIRECT_URI:'http://panel.example/auth/google/callback'}),/HTTPS/);
  assert.throws(()=>resolveAccessConfig({...vpsBase,SPOT_GOOGLE_REDIRECT_URI:'https://panel.example/other'}),/callback/);
  assert.throws(()=>resolveAccessConfig({...vpsBase,SPOT_GOOGLE_REDIRECT_URI:'https://panel.example/auth/google/callback',SPOT_PUBLIC_ORIGIN:'https://other.example'}),/coincidir/);
  const vps=resolveAccessConfig({...vpsBase,SPOT_GOOGLE_REDIRECT_URI:'https://panel.example/auth/google/callback'});
  assert.equal(vps.mode,'vps');
  assert.equal(vps.remote?.publicOrigin,'https://panel.example');
  assert.equal(vps.remote?.issuer,'https://accounts.google.com');

  const pcGoogle={SPOT_INSTALLATION:'pc',SPOT_ACCESS_MODE:'local-google',SPOT_GOOGLE_CLIENT_ID:'client-id',SPOT_GOOGLE_CLIENT_SECRET:'client-secret'};
  assert.throws(()=>resolveAccessConfig({...pcGoogle,SPOT_GOOGLE_REDIRECT_URI:'https://panel.example/auth/google/callback'}),/localhost/);
  assert.throws(()=>resolveAccessConfig({...pcGoogle,SPOT_GOOGLE_REDIRECT_URI:'http://127.0.0.1:4002/auth/google/callback',SPOT_PUBLIC_ORIGIN:'http://127.0.0.1:4002/path'}),/origen/i);
  const localGoogle=resolveAccessConfig({...pcGoogle,SPOT_GOOGLE_REDIRECT_URI:'http://127.0.0.1:4002/auth/google/callback',SPOT_PUBLIC_ORIGIN:'http://127.0.0.1:4002'});
  assert.equal(localGoogle.mode,'local-google');
  assert.equal(localGoogle.remote?.redirectUri,'http://127.0.0.1:4002/auth/google/callback');
});

test('the production entrypoint refuses to start without a resolved access mode',async()=>{
  const source=await readFile('server/index.ts','utf8');
  assert.match(source,/resolveAccessConfig\(process\.env\)/);
  assert.doesNotMatch(source,/SPOT_ACCESS_MODE\s*\?\?\s*['"]local['"]/);
  assert.match(source,/accessMode:access\.mode/);
});
