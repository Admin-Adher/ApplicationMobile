import { bearerToken,createServiceClient } from './server-auth';
import { check } from './copilot-input';

const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
type Lease={sessionId:string;expires:number};

// Only for the branch-scoped split reader. The SDK verifies the signature,
// using the Auth server for symmetric signing keys. No user/decision cache.
// This proof alone cannot open a sheet. The original JWT must pass RLS and
// the service must verify the live session, user and current membership.
export async function splitIdentity(request:Request){
  const token=bearerToken(request);
  check(token && token.length<=16384,'SESSION');
  const client=createServiceClient(request.signal);
  check(client,'UNAVAILABLE');
  const issuer=(process.env.NEXT_PUBLIC_SUPABASE_URL??process.env.EXPO_PUBLIC_SUPABASE_URL??'')
    .trim().replace(/\/+$/,'')+'/auth/v1';
  const {data,error}=await client.auth.getClaims(token);
  check(!request.signal.aborted,'NETWORK');
  if(error&&(!error.status||error.status>=500||error.status===429||error.status===408))
    check(false,'UNAVAILABLE');
  check(!error&&data,'SESSION');
  const c=data.claims;
  check(['ES256','RS256','HS256'].includes(data.header.alg)&&issuer.startsWith('https://')&&
    c.iss===issuer && c.aud==='authenticated' && c.role==='authenticated' &&
    typeof c.sub==='string' && uuid.test(c.sub)&&typeof c.session_id==='string'&&uuid.test(c.session_id)&&
    c.is_anonymous===false && c.client_id==null && Number.isSafeInteger(c.exp) &&
    c.exp*1000>Date.now() && (c.nbf===undefined || Number.isSafeInteger(c.nbf)&&c.nbf*1000<=Date.now()),'SESSION');
  return {client,token,authUser:{id:c.sub,is_anonymous:false},
    lease:{sessionId:c.session_id,expires:c.exp} satisfies Lease};
}

export function validSessionSnapshot(lease:Lease,source:Record<string,unknown>|null|undefined){
  if(source?.sessionVerified!==true||lease.expires*1000<=Date.now())return false;
  const until=source.sessionUntil;
  return until===null || (typeof until==='number' && Number.isSafeInteger(until) && until*1000>Date.now());
}
