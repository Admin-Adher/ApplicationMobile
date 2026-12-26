import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ user: vi.fn(), sign: vi.fn() }));
vi.mock('@/lib/server-auth', () => ({createUserScopedClient:mocks.user}));
vi.mock('@/lib/r2', () => ({presignR2Read:mocks.sign}));

type Asset = {assetId:string;url:string};
type Hint = {id:string;assetId?:string};
let read: (auth:unknown, refs:string[], seconds:number, plan?:Hint) => Promise<Asset[]>;
beforeAll(async () => {
  const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/private-media-server.ts')).href;
  read=(await import(/* @vite-ignore */ url)).resolveAuthorizedMediaRefs;
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.sign.mockResolvedValue({url:'https://test.invalid/signed'});
});

const row = {asset_id:'asset', organization_id:'org', resource_type:'site_plans', resource_id:'plan',
  status:'ready', provider:'r2', object_key:'files/a.pdf', legacy_url:'https://test.invalid/old.pdf'};
const hint = {id:'plan'};
const ref = 'btmedia://asset';
const allowed = {data:[{id:'plan'}],error:null};
function fixture() {
  const visible = vi.fn().mockResolvedValue(allowed);
  const from = vi.fn(() => ({select:() => ({in:visible})}));
  mocks.user.mockImplementation(token => token==='user-bearer' ? {from} : null);
  const rpc = vi.fn().mockResolvedValue({data:[row]});
  const auth = {token:'user-bearer',authority:{userId:'owner',organizationId:'org'},supabase:{rpc}};
  return {auth,rpc,from,visible};
}

describe('Plan links in the private media registry', () => {
  it('uses the exact service batch and still checks caller visibility before signing',async () => {
    const {auth,rpc,visible} = fixture();
    const combined = {...auth,mediaGate:{allowed:true},
      mediaBatch:{owner:'owner',refs:[ref],candidates:[row]}};
    visible.mockResolvedValueOnce({data:[],error:null});
    expect(await read(combined,[ref],180,hint)).toEqual([]);
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(await read(combined,[ref],180,hint)).toMatchObject([{assetId:'asset'}]);
    expect(visible).toHaveBeenCalledTimes(2);
    expect(rpc).not.toHaveBeenCalled();
    expect(mocks.sign).toHaveBeenCalledTimes(1);
  });
  it('refuses another owner, client or batch before signing',async () => {
    const {auth,rpc} = fixture();
    const combined = {...auth,mediaGate:{allowed:true},
      mediaBatch:{owner:'owner',refs:[ref],candidates:[row]}};
    await expect(read({...combined,authority:{userId:'other'}},[ref],180)).rejects.toThrow('mismatch');
    await expect(read({...combined,mediaGate:{allowed:false}},[ref],180)).rejects.toThrow('mismatch');
    await expect(read(combined,['other'],180)).rejects.toThrow('mismatch');
    expect(mocks.sign).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });
  it.each([ref, row.legacy_url+'?v=1', '/documents/files/a.pdf', 'files/a.pdf'])(
    'checks current visibility alongside the registry, signs only after both approve %s', async reference => {
      const {auth,rpc,visible,from} = fixture();
      let release!: () => void;
      let confirm!: () => void;
      rpc.mockReturnValue(new Promise(resolve => { release = () => resolve({data:[
        {...row,status:reference===ref?'ready':'legacy'},
      ]}); }));
      visible.mockReturnValue(new Promise(resolve => { confirm = () => resolve(allowed); }));
      const pending=read(auth,[reference],180,hint);
      expect(rpc).toHaveBeenCalledWith('server_get_media_candidates',{p_user_id:'owner',p_refs:[reference]});
      expect(from.mock.calls).toEqual([['site_plans']]);
      expect(visible.mock.calls).toEqual([['id',['plan']]]);
      release();
      await Promise.resolve();
      expect(mocks.sign).not.toHaveBeenCalled();
      confirm();
      expect(await pending).toMatchObject([{assetId:'asset',url:'https://test.invalid/signed'}]);
      expect(visible).toHaveBeenCalledTimes(1);
      expect(mocks.sign).toHaveBeenCalledWith(row.object_key,180);
    });

  it.each([ {data:[]}, {data:[{id:'other'}]}, {...allowed,error:{}}, {data:null,error:{}} ])(
    'does not accept an id in place of a successful RLS result %j', async result => {
      const {auth,visible} = fixture();
      visible.mockResolvedValue(result);
      expect(await read(auth,[ref],180,hint)).toEqual([]);
      expect(mocks.sign).not.toHaveBeenCalled();
    });

  it.each([
    {name:'other plan', candidates:[{...row,resource_id:'other'}]},
    {name:'another table', candidates:[{...row,resource_type:'documents'}]},
    {name:'ambiguous', candidates:[row,{...row,resource_id:'other'}]},
    {name:'different media', candidates:[{...row,asset_id:'different'}]},
    {name:'wrong organization', candidates:[{...row,organization_id:'other'}]},
    {name:'pending', candidates:[{...row,status:'pending'}]},
    {name:'different memory target', candidates:[row],assetId:'superseded'},
  ])('uses the normal check for $name',async test => {
    const {auth,rpc,visible,from}=fixture();
    rpc.mockResolvedValue({data:test.candidates});
    visible.mockResolvedValueOnce(allowed).mockResolvedValue({data:[]});
    expect(await read(auth,[ref],180,{...hint,assetId:test.assetId})).toEqual([]);
    expect(from).toHaveBeenLastCalledWith(test.candidates[0].resource_type);
    expect(visible).toHaveBeenCalledTimes(2);
    expect(mocks.sign).not.toHaveBeenCalled();
  });

  it('still supports an indirect link when the actual resource is visible',async () => {
    const {auth,rpc,visible}=fixture();
    rpc.mockResolvedValue({data:[{...row,resource_type:'documents',resource_id:'other'}]});
    visible.mockResolvedValueOnce({data:[]}).mockResolvedValue({data:[{id:'other'}]});
    expect(await read(auth,[ref],180,hint)).toMatchObject([{assetId:'asset'}]);
    expect(visible).toHaveBeenLastCalledWith('id',['other']);
  });

  it('never signs a refused registry lookup or reuses a previous positive check', async () => {
    const {auth,rpc,visible}=fixture();
    rpc.mockResolvedValueOnce({error:Error('unavailable')});
    await expect(read(auth,[ref],180,hint)).rejects.toThrow('unavailable');
    visible.mockRejectedValueOnce(Error('offline'));
    expect(await read(auth,[ref],180,hint)).toEqual([]);
    expect(mocks.sign).not.toHaveBeenCalled();
  });
});
