import test from 'node:test';
import assert from 'node:assert/strict';
import { localApi } from './helpers/local-api';

test('retired wallet tabs keep the 410 contract without external reads',async()=>{
  const api=await localApi();
  try{
    const session=await api.call('/session'),auth={cookie:session.cookie!, 'x-csrf-token':session.body.csrf};
    for(const path of ['/portfolio','/portfolio/prices']){
      const response=await api.call(path,'GET',undefined,auth);
      assert.equal(response.status,410);
      assert.match(response.body.error,/retirada/);
    }
    assert.deepEqual(api.outbound,[]);
  }finally{await api.close();}
});
