import {createHash} from 'node:crypto';
import type {Row} from './copilot-data';

// Only emitted after a live caller RLS check, the server-only registry
// verification and the two independent Cloudflare integrity checks.
export function sheetDigest(owner:string,site:string,plan:Row,asset:string){
  return createHash('sha256').update(JSON.stringify([owner,site,plan.id,plan.uri,
    JSON.stringify([plan.uploaded_at,plan.revision_number]),asset])).digest('hex');
}
