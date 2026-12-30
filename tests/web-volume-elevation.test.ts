import {afterEach,describe,expect,it,vi} from 'vitest';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {dimensionNames,parseElevation,elevationFromText} from '../vercel-app/app/web/plan-reserve-workspace/volume-elevation';
import {applyElevation,connectElevation,type ElevationSession} from '../vercel-app/app/web/plan-reserve-workspace/volume-elevation-session';
import {prepareVolumes,projectVolumes,initialCamera,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const profile={ceiling:2.86,opening:2.22,wardrobe:2.32,nightstand:.58,headboard:1.26,
  headboardBase:.096,tubRim:.55,counter:.81,basinRim:.9};
const saved={elevation:profile,revision:'ver-1',canEdit:true};
const empty={elevation:null,revision:'',canEdit:true};
const sheet={userId:'owner',projectId:'site',planId:'sheet',page:2,label:'Private',currentUrl:'private'};
const refresh=()=>new Promise<void>(resolve=>queueMicrotask(resolve));
const auth=vi.hoisted(()=>vi.fn());
vi.mock('../vercel-app/lib/supabase-browser',()=>({supabaseBrowser:{auth:{getSession:auth}}}));
afterEach(()=>{vi.unstubAllGlobals();auth.mockReset();});
function inspect(request:Parameters<typeof connectElevation>[3]){
  const controller=new AbortController();
  const events:ElevationSession[]=[];
  connectElevation(sheet,'asset',controller.signal,request,info=>events.push(info));
  return {current:()=>events[events.length-1],events,controller};
}
describe('Dimensions for the current authorized floor',()=>{
  it('only accepts complete metric profiles with coherent heights and no metadata',()=>{
    expect(parseElevation(profile)).toEqual(profile);
    for(const bad of [{ceiling:2},{opening:8},{wardrobe:2.99},{nightstand:.01},{headboardBase:.7},
      {tubRim:.84},{counter:.97},{basinRim:1.3},{source:'label'},{ceiling:'3'},{ceiling:NaN},
      {opening:2.00001},{nightstand:undefined},{headboard:.5},{headboardBase:-.6}])
      expect(parseElevation({...profile,...bad})).toBeUndefined();
    const text=Object.fromEntries(dimensionNames.map(k=>[k,String(profile[k]).replace('.',',')]));
    expect(elevationFromText(text)).toEqual(profile);
    for(const value of ['','2.3.4','-2','2e0','275','2m75'])expect(elevationFromText({...text,ceiling:value})).toBeUndefined();
  });
  it('publishes the selected floor exactly once and never includes filenames, labels or URLs',async()=>{
    const send=vi.fn().mockResolvedValueOnce(empty).mockResolvedValueOnce(saved);
    const {current}=inspect(send);
    current().save(profile);
    await refresh();
    expect(current().state).toBe('ready');
    const before=current();
    before.save(profile);before.save(profile);current().save(profile);
    expect(current().state).toBe('saving');
    await refresh();
    expect(current()).toMatchObject({...saved,state:'saved'});
    before.save(profile);
    const scope={owner:'owner',projectId:'site',planId:'sheet',assetId:'asset',page:2};
    expect(send.mock.calls.map(x=>x[0])).toEqual([{...scope,action:'read'},
      {...scope,action:'save',revision:'',elevation:profile}]);
  });
  it('does not silently replace an unseen update or save with viewer access',async()=>{
    const send=vi.fn().mockResolvedValueOnce(empty).mockRejectedValueOnce(Error('CONFLICT'))
      .mockResolvedValueOnce({...saved,canEdit:false});
    const {current}=inspect(send);
    await refresh();
    current().save(profile);await refresh();
    expect(current().state).toBe('conflict');
    current().save(profile);current().refresh();await refresh();
    current().save(profile);
    expect(current().elevation).toEqual(profile);
    expect(send).toHaveBeenCalledTimes(3);
  });
  it('rejects invalid replies and stale callbacks when the viewer changes levels',async()=>{
    const send=vi.fn().mockResolvedValueOnce({...saved,revision:''}).mockResolvedValueOnce(saved);
    const {current,controller}=inspect(send);
    await refresh();
    expect(current().state).toBe('unavailable');
    current().refresh();controller.abort();await refresh();current().save(profile);
    expect(current().elevation).toBeNull();
    expect(send).toHaveBeenCalledTimes(2);
  });
  it('preserves the original audit, floor spacing, XY geometry and adjacent storey',async()=>{
    const {current}=inspect(async()=>saved);await refresh();
    const floor:VolumeLevel={id:'a',label:'A',rooms:[],pins:[],width:1000,height:1000,printScale:100,
      footprints:[[{x:2,y:2},{x:90,y:2},{x:90,y:90},{x:2,y:90}]],
      structuralWalls:[],quality:{report:{checked:4,repaired:2,remaining:0,issues:[]}}};
    const updated=applyElevation(floor,current()),other={...floor,id:'b'};
    expect(updated.quality?.report).toBe(floor.quality?.report);
    expect(updated.footprints).toBe(floor.footprints);
    expect(updated.floorToFloorMeters).toBeUndefined();
    expect(updated.ceilingMeters).toBe(profile.ceiling);
    expect(floor.ceilingMeters).toBeUndefined();
    const [a,b]=projectVolumes(prepareVolumes([updated,other],'a'),initialCamera,800,600,'a',false);
    expect(a.rise/a.nominalRise).toBeCloseTo(profile.ceiling/2.7);
    expect(a.elevation).toEqual(profile);
    expect(b.elevation).toBeUndefined();
    expect(b.rise/b.nominalRise).toBeCloseTo(1);
    expect(applyElevation({...floor,quality:undefined},current()).ceilingMeters).toBeUndefined();
  });
  it('binds the exchange to the current session and never replays an uncertain save',async()=>{
    const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/app/web/plan-reserve-workspace/useVolumeSource.ts')).href;
    const {exchangeElevation}=await import(/* @vite-ignore */ url);
    const session=(id:string)=>({data:{session:{user:{id},access_token:'test'}}});
    const fetcher=vi.fn().mockResolvedValueOnce(new Response(null,{status:409})).mockResolvedValueOnce(Response.json(saved));
    vi.stubGlobal('fetch',fetcher);auth.mockResolvedValue(session('owner'));
    const signal=new AbortController().signal;
    await expect(exchangeElevation('owner',{action:'save'},signal)).rejects.toThrow('CONFLICT');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledWith('/api/volume-elevation',expect.objectContaining({cache:'no-store',redirect:'error'}));
    auth.mockResolvedValueOnce(session('owner')).mockResolvedValue(session('other'));
    await expect(exchangeElevation('owner',{action:'read'},signal)).rejects.toThrow('SESSION');
    await expect(exchangeElevation('owner',{action:'save'},signal)).rejects.toThrow('SESSION');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
