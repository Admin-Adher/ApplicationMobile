// One authenticated POST, two records. No URL in response headers or logs.
// The first record only starts the selected R2 download. The second is the
// normal complete file response, including the same grant and revision.
export type JointFile = {url:string;assetId:string;sheet:string};
export type OnJointFile = (file:JointFile)=>Promise<void>;
export const jointType='application/x-ndjson';
const prefixLimit=8192;

export async function beginJointTransfer<T extends {data:unknown;timing:string}>(
  open:(ready:(file:JointFile,timing:string)=>void)=>Promise<T|undefined>,
  headers:Record<string,string>,
) {
  let announce!:(grant:{file:JointFile;timing:string})=>void;
  const first=new Promise<{file:JointFile;timing:string}>(resolve=>{announce=resolve;});
  const result=open((file,timing)=>announce({file,timing}));
  // A denial or ordinary response retains its original HTTP status/contract.
  const event=await Promise.race([first,result.then(opened=>({opened}))]);
  if('opened' in event)return event.opened;
  const encoder=new TextEncoder();
  const prefix=encoder.encode(JSON.stringify(event.file)+'\n');
  if(prefix.length>prefixLimit)return result;
  const body=new ReadableStream<Uint8Array>({
    start(controller){controller.enqueue(prefix);},
    async pull(controller){
      const full=await result;
      if(!full)throw Error('UNAVAILABLE');
      controller.enqueue(encoder.encode(JSON.stringify(full.data)));
      controller.close();
    },
  });
  return new Response(body,{headers:{...headers,'Content-Type':jointType,
    'Server-Timing':event.timing+', joint;dur=0'}});
}

function asGrant(line:string):JointFile{
  const value=JSON.parse(line);
  if(!value || typeof value.url!=='string' || typeof value.sheet!=='string' ||
      typeof value.assetId!=='string' || !value.assetId)throw Error('FORBIDDEN');
  return value;
}

export async function readJointTransfer(response:Response,ready:OnJointFile,signal?:AbortSignal){
  const reader=response.body?.getReader();
  if(!reader)throw Error('UNAVAILABLE');
  const decoder=new TextDecoder('utf-8',{fatal:true});
  let grant:JointFile|undefined;
  let received=0, json='';
  try{
    for(;;){
      const {done,value}=await reader.read();
      signal?.throwIfAborted();
      if(done)break;
      received+=value.byteLength;
      if(received>16*1024*1024)throw Error('TOO_LARGE');
      if(!grant){
        const split=value.indexOf(10);
        if(received-value.length+(split===-1?value.length:split+1)>prefixLimit)throw Error('INPUT');
        if(split<0){json+=decoder.decode(value,{stream:true});continue;}
        grant=asGrant(json+decoder.decode(value.subarray(0,split)));
        await ready(grant);
        signal?.throwIfAborted();
        json=decoder.decode(value.subarray(split+1),{stream:true});
      }else json+=decoder.decode(value,{stream:true});
    }
    if(!grant)throw Error('UNAVAILABLE');
    const data=JSON.parse(json+decoder.decode());
    if(!data || data.sheet!==grant.sheet || data.url!==grant.url || data.assetId!==grant.assetId)
      throw Error('FORBIDDEN');
    return data;
  }finally{void reader.cancel().catch(()=>{});}
}
