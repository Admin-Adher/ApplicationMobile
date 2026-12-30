import {AwsClient} from 'aws4fetch';
import rows from './eu-inventory.json';
import {euEnabled} from './eu-replica';
import {createJournalPhotoRegistry} from '../../cloudflare/plan-journal-photo-v3.mjs';

const deny=():never=>{throw Error('PLAN_JOURNAL_CLOSED')};

// Use the same signed-off EU inventory as the PDF reader. Never retry
// the previous bucket when the copy or its metadata does not match.
export function euPhotoReader(platform:string,env=process.env){
  const {BT_EU_ACCOUNT:account='',BT_EU_MEDIA:bucket='',BT_EU_PLANS:plans='',BT_EU_SCOPE_PIN:scopePin='',
    BT_EU_ACCESS_KEY_ID:accessKeyId='',BT_EU_SECRET_ACCESS_KEY:secretAccessKey=''}=env;
  if(!euEnabled(platform,env)||!/^[a-f0-9]{32}$/.test(account)||account===env.R2_ACCOUNT_ID||
    !/^[a-f0-9]{32}$/.test(accessKeyId)||accessKeyId===env.R2_ACCESS_KEY_ID||
    !/^[a-f0-9]{64}$/.test(secretAccessKey)||secretAccessKey===env.R2_SECRET_ACCESS_KEY)return deny();
  const registry=createJournalPhotoRegistry({rows,account,bucket,plans,scopePin});
  const client=new AwsClient({accessKeyId,secretAccessKey,service:'s3',region:'auto',retries:0});
  return {
    verify:registry.verify,
    async get(key:string,etag:string,signal:AbortSignal){
      if(!key||Buffer.byteLength(key)>1024||/[\\?#\x00-\x1f\x7f]/.test(key)||key.includes('://')||
         key.split('/').some(s=>!s||s==='.'||s==='..')||!/^[a-f0-9]{32}$/.test(etag))return deny();
      const url='https://'+account+'.eu.r2.cloudflarestorage.com/'+bucket+'/'+key.split('/').map(encodeURIComponent).join('/');
      const req=await client.sign(url,{method:'GET',headers:{'if-match':'"'+etag+'"'},aws:{allHeaders:true}});
      if(req.url!==url||req.headers.get('if-match')!=='"'+etag+'"')return deny();
      return fetch(req,{signal,cache:'no-store',redirect:'error',credentials:'omit'});
    },
  };
}
