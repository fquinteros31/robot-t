import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

test('browser sources and shared modules do not import Node or server-only modules',async()=>{
  for(const directory of ['src','shared']){
    for(const relative of await readdir(directory,{recursive:true})){
      if(!/\.(?:ts|tsx)$/.test(relative))continue;
      const file=join(directory,relative),source=await readFile(file,'utf8');
      assert.equal(/from\s+['"]node:/.test(source),false,`${file} imports a Node module`);
      assert.equal(/from\s+['"][^'"]*\/server\//.test(source),false,`${file} imports a server module`);
      assert.equal(/from\s+['"]\.\.\/src\//.test(source),false,`${file} imports the browser bundle from shared/server`);
    }
  }
});
