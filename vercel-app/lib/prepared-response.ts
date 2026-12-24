import { gunzipSync } from 'node:zlib';
import type { SupabaseClient } from '@supabase/supabase-js';
import { preparedPart, type PreparedPlan } from '../../lib/copilot/prepared-plan';
import type { Row } from './copilot-data';

// The caller has already checked actor, membership, project, revision,
// direct registry link and media policy. The derivative cannot authorize
// access. Treat incomplete or corrupt records exactly as an unprepared PDF.
export async function readPrepared(client:SupabaseClient,stored:Row|undefined,asset:Row,
    projectId:string,planId:string,canonical:boolean):Promise<PreparedPlan|undefined> {
  if (!stored || stored.assetId!==asset.asset_id || stored.version!==1 ||
      !stored.etag || typeof stored.payload!=='string' || stored.payload.length>2_600_000) return;
  try {
    // Older R2 URLs can be replaced in place. Never use an old drawing
    // without confirming its current object identity.
    if (!canonical || asset.status==='legacy') {
      if (asset.provider!=='r2') return;
      const {headR2Object}=await import('./r2');
      const current=await headR2Object(asset.object_key);
      if (!current.ok || !current.etag) return;
      if (current.etag!==stored.etag) {
        await client.rpc('server_requeue_plan_preparation',{
          p_site:projectId,p_plan:planId,p_asset:asset.asset_id,p_old_etag:stored.etag,
        });
        return;
      }
    }
    const raw=JSON.parse(gunzipSync(Buffer.from(stored.payload,'base64'),{maxOutputLength:2_000_000}).toString('utf8'));
    const entry={version:1 as const,assetId:String(asset.asset_id),planId,page:1 as const};
    const part=preparedPart({...entry,part:raw},planId,entry.assetId,1);
    if (part) return {...entry,part};
  } catch { /* The original is available via the freshly signed link. */ }
}
