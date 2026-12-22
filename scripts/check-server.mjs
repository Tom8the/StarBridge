import fs from 'node:fs';
import path from 'node:path';
import {X509Certificate} from 'node:crypto';
import {configFile,read,root} from '../env.mjs';
import {connectionProblem,probe,serverTLS} from '../client/connection.mjs';

const {ip,port}=read(configFile);
const remote='https://'+ip+':'+port;
try{
  // Use the public certificate shipped to clients, not the server's private files.
  const cert=new X509Certificate(fs.readFileSync(path.join(root,'StarBridge.cer')));
  await probe(remote,serverTLS(cert));
}catch(error){
  console.error(connectionProblem(error,remote));
  process.exitCode=1;
}
