import { resolve } from 'node:path';
import { Store } from '../server/store';
const store=new Store(resolve('data','spot.sqlite'));
try{console.log(JSON.stringify({version:store.get('robot_config_version'),configurations:store.presets().length,runs:store.bots().length}));}finally{store.close();}
