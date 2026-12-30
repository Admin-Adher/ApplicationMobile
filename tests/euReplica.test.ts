import {createHash} from 'node:crypto';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {euEnabled,euReader,isEuSignedRead} from '../vercel-app/lib/eu-replica';

const sha=(s:string)=>createHash('sha256').update(s).digest('hex');
const asset={provider:'r2',bucket:'documents',asset_id:'asset',object_key:'docs/épreuve.pdf',
  organization_id:'tenant',resource_type:'site_plans',resource_id:'sheet',status:'legacy'};
const plan={id:'sheet',chantier_id:'job',organization_id:'tenant',uri:'btmedia://asset',
  uploaded_at:'2026-03-01T10:00:00Z',revision_number:2};
const etag='b'.repeat(32);
function fixture(photo=false) {
  const a=photo?{...asset,bucket:'photos',object_key:'a.jpg',resource_type:'photos',provider:'supabase'}:asset;
  const key=photo?'supabase/photos/'+a.object_key:a.object_key;
  const proof=sha(['eu1',a.organization_id,a.asset_id,a.provider,a.bucket,sha(a.object_key),a.status,
    ...(photo?['','','','','']:[plan.id,plan.chantier_id,'2',plan.uploaded_at,sha(plan.uri)])].join('\n'));
  const rows=[[sha(key),proof,17,etag,!photo]];
  const env:NodeJS.ProcessEnv={NODE_ENV:'test',BT_EU_ACCOUNT:'a'.repeat(32),BT_EU_PLANS:'drawings',BT_EU_MEDIA:'media',VERCEL_ENV:'preview',
    BT_EU_MODE:'preview',BT_EU_SCOPE_PIN:sha(JSON.stringify(rows)),BT_EU_ACCESS_KEY_ID:'c'.repeat(32),
    BT_EU_SECRET_ACCESS_KEY:'d'.repeat(64)};
  return {a,env,rows,read:euReader(env,rows)};
}
function head(extra:Record<string,string>={},status=200) {
  return vi.fn(async()=>new Response(null,{status,headers:{'content-type':'application/pdf',
    'content-length':'17',etag:'"'+etag+'"',...extra}}));
}
afterEach(()=>{vi.unstubAllGlobals()});
describe('isolated read-only EU storage',()=>{
  it('only serves enrolled clients and the exact environment',()=>{
    const {env}=fixture();
    expect(euEnabled('android',env)).toBe(true);
    expect(euEnabled('web',env)).toBe(true);
    expect(euEnabled(' AnDroId ',env)).toBe(true);
    expect(euEnabled(' Web ',env)).toBe(true);
    expect(euEnabled('ios',env)).toBe(false);
    expect(euEnabled(' iOS ',env)).toBe(false);
    expect(euEnabled(undefined,env)).toBe(false);
    expect(euEnabled('web',{...env,VERCEL_ENV:'production'})).toBe(false);
    expect(euEnabled('web',{...env,BT_EU_MODE:'off'})).toBe(false);
    expect(()=>euEnabled('web',{...env,BT_EU_MODE:'bad'})).toThrow();
  });
  it('signs the bound version after a conditional HEAD and only accepts the dedicated host',async()=>{
    const {read,env}=fixture();const f=head();vi.stubGlobal('fetch',f);
    const url=new URL((await read(asset,180,plan))!);
    expect(url.pathname).toBe('/drawings/docs/%C3%A9preuve.pdf');
    expect(url.searchParams.get('X-Amz-Expires')).toBe('180');
    const req=(f.mock.calls[0] as unknown as [Request])[0];
    expect(req.method).toBe('HEAD');expect(req.headers.get('if-match')).toBe('"'+etag+'"');
    expect(req.headers.get('authorization')).toContain('if-match');
    expect(isEuSignedRead(url,env)).toBe(true);
    const other=new URL(url);other.hostname='other.invalid';
    expect(isEuSignedRead(other,env)).toBe(false);
    other.hostname=url.hostname;other.pathname='/unknown/file';
    expect(isEuSignedRead(other,env)).toBe(false);
    url.searchParams.append('X-Amz-Expires','60');expect(isEuSignedRead(url,env)).toBe(false);
  });
  it('maps a registered Supabase photo to the isolated prefix',async()=>{
    vi.stubGlobal('fetch',head({'content-type':'image/jpeg'}));
    const {read,a}=fixture(true);
    expect(new URL((await read(a,600))!).pathname).toBe('/media/supabase/photos/a.jpg');
  });
  it('leaves unlisted keys alone and refuses a different identity, site or revision',async()=>{
    const {read}=fixture();const f=head();vi.stubGlobal('fetch',f);
    expect(await read({...asset,object_key:'private/another.pdf'},180,plan)).toBeUndefined();
    for(const delta of [{asset_id:'bad'},{organization_id:'bad'},{status:'deleted'},{resource_id:'bad'}])
      await expect(read({...asset,...delta},180,plan)).rejects.toThrow();
    for(const delta of [{id:'bad'},{chantier_id:'bad'},{uri:'file'},{uploaded_at:'late'},{revision_number:3},
      {deleted_at:'past'},{is_latest_revision:false},{replaced_by_plan_id:'other'}])
      await expect(read(asset,180,{...plan,...delta})).rejects.toThrow();
    await expect(read(asset,180)).rejects.toThrow();
    expect(f).not.toHaveBeenCalled();
  });
  it('never retries the old location for an enrolled object with changed bytes or metadata',async()=>{
    for(const f of [head({},412),head({etag:'other'}),head({'content-length':'18'}),head({'content-type':'text/plain'}),
      head({'content-encoding':'gzip'})]){
      vi.stubGlobal('fetch',f);
      await expect(fixture().read(asset,180,plan)).rejects.toThrow('EU_REPLICA_UNAVAILABLE');
      expect(f).toHaveBeenCalledTimes(1);
    }
  });
  it('refuses tampered tables and reuse of primary credentials',()=>{
    const {rows,env}=fixture();
    expect(()=>euReader(env,[...rows,...rows])).toThrow();
    expect(()=>euReader({...env,R2_ACCOUNT_ID:env.BT_EU_ACCOUNT},rows)).toThrow();
    expect(()=>euReader({...env,R2_ACCESS_KEY_ID:env.BT_EU_ACCESS_KEY_ID},rows)).toThrow();
  });
});
