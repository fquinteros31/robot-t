import { Agent } from 'node:http';
import { connect } from 'node:net';
import { randomInt } from 'node:crypto';

export function loopbackAgent(options={}){
 const agent=new Agent({keepAlive:true,...options});
 if(process.platform!=='win32')return agent;
 let next=randomInt(1024);
 // The fallback is Windows loopback only, when the normal dynamic port allocation fails.
 agent.createConnection=(options,done)=>{
  const dial=(attempt=0)=>{
   const localPort=attempt?42000+(next++%1024):undefined;
   const socket=connect({host:'127.0.0.1',port:options.port,localAddress:'127.0.0.2',localPort});
   const failed=error=>{
    if(attempt<3&&['EADDRINUSE','EADDRNOTAVAIL'].includes(error.code)){dial(attempt+1);return;}
    done(error);
   };
   socket.once('error',failed);
   socket.once('connect',()=>{socket.removeListener('error',failed);done(null,socket);});
  };
  dial();
 };
 return agent;
}
