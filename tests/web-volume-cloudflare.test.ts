import {describe,expect,it,vi} from 'vitest';
import {sheetDigest,exactSheetLink,lookupSheetLinks} from '../vercel-app/lib/cloudflare-sheet';
import {launchVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-launch';
import {overlapsSync} from '../vercel-app/app/web/plan-reserve-workspace/plan-timing';
import {supabaseUrl} from '../vercel-app/lib/supabase-public-config';

const plan={id:'sheet',uri:'https://buildtrack-files.example.workers.dev/test',uploaded_at:'t',revision_number:2};
const request={userId:'owner',projectId:'site',planId:plan.id,lang:'fr' as const,page:1,
  revision:plan.uri,version:JSON.stringify(['t',2])};
const file={url:'https://example.invalid/signed',assetId:'asset',sheet:sheetDigest('owner','site',plan,'asset'),planPins:[],planPinsPartial:false};
const auth=async()=>({access_token:'current'});
const signal=new AbortController().signal;
describe('fresh joint sheet grant',()=>{
  it('uses one request, two consumers and no second take',async()=>{
    const send=vi.fn(async()=>file);
    const open=launchVolume(request,auth,send);
    expect(await open.media()).toBe(file.url);
    expect(await open.take(request,'current',signal)).toBe(file);
    expect(open.take(request,'current',signal)).toBeUndefined();
    expect(send).toHaveBeenCalledTimes(1);
    open.dispose();
  });
  it.each(['userId','projectId','planId','version','revision'])('rejects mismatched %s',async field=>{
    const open=launchVolume({...request,[field]:'changed'},auth,async()=>file);
    await expect(open.media()).rejects.toThrow('FORBIDDEN');
    open.dispose();
  });
  it('rejects a token change and never reuses a denial',async()=>{
    let n=0;
    const open=launchVolume(request,async()=>({access_token:String(n++)}),async()=>file);
    await expect(open.media()).rejects.toThrow('SESSION');
    open.dispose();
    const denied=launchVolume(request,auth,async()=>{throw Error('FORBIDDEN');});
    await expect(denied.media()).rejects.toThrow('FORBIDDEN');
    denied.dispose();
  });
  it('never promotes an ordinary file to a combined grant',async()=>{
    const open=launchVolume(request,auth,async()=>({...file,sheet:undefined}));
    expect(await open.media()).toBeUndefined();
    open.dispose();
  });
  it('checks independent links including mixed resource classes, errors and stale objects',async()=>{
    const row={asset_id:'asset',resource_type:'site_plans',resource_id:plan.id,status:'ready',organization_id:'org',
      provider:'r2',bucket:'documents',object_key:'k',legacy_url:plan.uri};
    const run=async(data:unknown[],error=false)=>exactSheetLink(await lookupSheetLinks({rpc:()=>({abortSignal:async()=>({data,error})})} as never,
      'owner',plan.uri,signal),row);
    expect(await run([row])).toBe(true);
    expect(await run([row],true)).toBe(false);
    expect(await run([])).toBe(false);
    for(const field of Object.keys(row))expect(await run([row,{...row,[field]:'other'}])).toBe(false);
  });
  it('only counts sync reads actually overlapping a paint window',()=>{
    const read=(host:string,path:string,at:number)=>
      overlapsSync([{name:host+'/rest/v1/'+path,startTime:at,duration:100} as PerformanceEntry],100,200);
    expect(read(supabaseUrl,'rpc/mobile_sync_visible_v2',65)).toBe(true);
    expect(read(supabaseUrl,'companies?select=*',165)).toBe(true);
    expect(read(supabaseUrl,'companies',0)).toBe(false);
    expect(read(supabaseUrl,'companies',200)).toBe(false);
    expect(read(supabaseUrl,'rpc/plan_open_visible',120)).toBe(false);
    expect(read('https://external.invalid','companies',120)).toBe(false);
  });
});
