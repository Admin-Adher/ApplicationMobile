// Private provider code. No user-supplied payloads, origins or fallback.
import {readExpoReply} from './plan-notice-expo-response-v3.mjs';
const check=x=>{if(!x)throw Error('NOTICE_PROVIDER');};
export const templates=Object.freeze({
  created:'Une nouvelle réserve est disponible.',
  status:'Le statut d’une réserve a changé.',
  overdue:'Une réserve est en retard.',
  escalation:'Une réserve en retard nécessite votre attention.',
  summary:'Consultez les réserves en retard dans BuildTrack.',
});

async function tickets(response,expected,signal) {
  const payload=await readExpoReply(response,signal);
  check(!payload.errors&&Array.isArray(payload.data)&&payload.data.length===expected);
  const ids=new Set();
  return payload.data.map(item=>{
    if(item?.status==='ok'){
      check(typeof item.id==='string'&&/^[a-zA-Z0-9_-]{1,128}$/.test(item.id)&&
        !ids.has(item.id)&&!item.details?.error);
      ids.add(item.id);
      return {outcome:'accepted',ticket:item.id};
    }
    // Never delete a token by address. The authority must revoke only
    // the same endpoint version that was checked out for this lease.
    check(item?.status==='error'&&item.details?.error==='DeviceNotRegistered'&&!Object.hasOwn(item,'id'));
    return {outcome:'declined',invalid:true};
  });
}

export async function sendExpoBatch({tokens,template,signal,expo,expoAccessToken}){
  check(Object.hasOwn(templates,template)&&!signal.aborted&&Array.isArray(tokens)&&
    tokens.length>0&&tokens.length<=100&&tokens.every(t=>typeof t==='string'&&/^Expo(?:nent)?PushToken\[[\w-]{1,240}\]$/.test(t))&&
    new Set(tokens.map(t=>t.slice(t.indexOf('[')))).size===tokens.length&&
    (expo==='bearer'?typeof expoAccessToken==='string'&&/^[\w.~-]{1,2048}$/.test(expoAccessToken):
      expo==='standard'&&expoAccessToken===undefined));
  const body=JSON.stringify(tokens.map(to=>({to,title:'BuildTrack',body:templates[template],
    sound:'default',channelId:'buildtrack'})));
  const response=await fetch('https://exp.host/--/api/v2/push/send',{method:'POST',
    redirect:'manual',signal,headers:{'content-type':'application/json',accept:'application/json',
      ...(expo==='bearer'?{authorization:'Bearer '+expoAccessToken}:{})},body});
  return tickets(response,tokens.length,signal);
}
