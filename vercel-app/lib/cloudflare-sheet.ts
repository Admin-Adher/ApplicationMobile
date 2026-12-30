import {createHash} from 'node:crypto';
import type {SupabaseClient} from '@supabase/supabase-js';
import type {Row} from './copilot-data';

// The selected sheet has already passed plan_open_visible under the caller's
// RLS and server_plan_read_v2 under the verified user ID. Recheck the raw
// registry too: the filtered plan RPC cannot expose a second, conflicting
// resource link. No hint, catalog snapshot or client URI can grant access.
export async function lookupSheetLinks(client:SupabaseClient,owner:string,ref:string,signal:AbortSignal){
  const read=client.rpc('server_get_media_candidates',{p_user_id:owner,p_refs:[ref]});
  const {data,error}=await read.abortSignal(signal);
  signal.throwIfAborted();
  if(error || !Array.isArray(data) || data.length===0 || data.length>250)return;
  return data as Row[];
}
export function exactSheetLink(data:Row[]|undefined,asset:Row){
  const fields=['organization_id','asset_id','resource_id','resource_type','status','provider','bucket','object_key','legacy_url'];
  return !!data?.length &&
    data.every(row=>row && fields.every(k=>row[k]===asset[k]));
}

export function sheetDigest(owner:string,site:string,plan:Row,asset:string){
  return createHash('sha256').update(JSON.stringify([owner,site,plan.id,plan.uri,
    JSON.stringify([plan.uploaded_at,plan.revision_number]),asset])).digest('hex');
}
