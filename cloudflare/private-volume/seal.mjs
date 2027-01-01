// Offline provisioning. Always keep all inputs and outputs outside the repo.
// node seal.mjs <sanitised-pair.json> <new-private-directory>
import {randomBytes,createHash,createCipheriv} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {mkdirSync,writeFileSync,readFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
const digest=s=>createHash('sha256').update(s).digest();
export function seal(pair){
  if(pair?.version!==1||!Array.isArray(pair.levels)||pair.levels.length!==2||
    pair.levels[0].id===pair.levels[1].id)throw Error('Two separate models required');
  const json=JSON.stringify(pair,(name,value)=>{
    if(['texture','quality','source','reviews','references','examples','notes','memory','uri',
        'url','metadata','attachments','reserves','email','__proto__','constructor','prototype'].includes(name)||
       (name==='pins'&&(!Array.isArray(value)||value.length))||
       (typeof value==='string'&&(value.length>140||/data:|:\/\/|@|\.pdf\b/i.test(value))))throw Error('Non-geometry data');
    return value;
  });
  const raw=Buffer.from(json);
  if(raw.length>2_000_000)throw Error('Model too large');
  const key='BT3-'+randomBytes(32).toString('base64url');
  const auth=digest('bt-read-1/'+key).toString('hex');
  const id=digest('bt-object-1/'+auth).toString('hex');
  const iv=randomBytes(12);
  const c=createCipheriv('aes-256-gcm',digest('bt-decrypt-1/'+key),iv);
  c.setAAD(Buffer.from('bt-view-1/'+auth));
  const packet=Buffer.concat([iv,c.update(gzipSync(raw)),c.final(),c.getAuthTag()]);
  if(packet.length>524288)throw Error('Packet too large');
  return {key,id,packet};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const [file,directory]=process.argv.slice(2);
  const {key,id,packet}=seal(JSON.parse(readFileSync(file,'utf8')));
  mkdirSync(directory,{mode:0o700});
  for(const [name,value] of [['key.txt',key],['id',id],['packet',packet]]) {
    writeFileSync(join(directory,name),value,{mode:0o600,flag:'wx'});
  }
}
