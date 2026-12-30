// Shared bounded, duplicate-key rejecting parser. No provider capability.
const check=x=>{if(!x)throw Error('NOTICE_PROVIDER');};
export async function readExpoReply(response,signal) {
  check(response.status===200&&!response.redirected&&/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type')??''));
  const reader=response.body?.getReader();
  check(reader);
  const bytes=new Uint8Array(65536);
  const stop=()=>reader.cancel().catch(()=>{});
  signal.addEventListener('abort',stop,{once:true});
  let n=0;
  try {
    while(!signal.aborted) {
      const {value,done}=await reader.read();
      if(done)break;
      check(value instanceof Uint8Array&&value.length>0&&n+value.length<=bytes.length);
      bytes.set(value,n);n+=value.length;
    }
  } finally {signal.removeEventListener('abort',stop);stop();}
  check(!signal.aborted);
  const raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes.subarray(0,n));
  const payload=JSON.parse(raw);
  // Ignore JSON whitespace outside strings only. JSON.parse alone
  // accepts duplicate status and ticket keys, losing prior results.
  check(raw.replace(/"(?:[^"\\]|\\.)*"|\s+/gu,s=>s[0]==='"'?s:'')===JSON.stringify(payload));
  return payload;
}
