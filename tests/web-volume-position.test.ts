import {afterEach, describe, expect, it, vi} from 'vitest';
import {cameraPaintMode,fitCamera,readCamera,rememberCamera,readDevice,saveDevice} from '../vercel-app/app/web/plan-reserve-workspace/volume-position';
import {forgetLocation} from '../vercel-app/app/web/workspace-location';

const scope={owner:'workspace-test',sheet:'rev-a.3'};
const camera={zoom:3.75,yaw:-97,elevation:35,dx:242,dy:-181};

function environment(){
  vi.useFakeTimers();
  const values=new Map([[scope.owner,'{}']]);
  const host=Object.assign(new EventTarget(),{setTimeout,clearTimeout,localStorage:{
    getItem:(s:string)=>values.get(s)??null,
    setItem:(s:string,v:string)=>values.set(s,v),
    removeItem:(s:string)=>values.delete(s),
  }});
  vi.stubGlobal('window',host);
  return {values,host};
}
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});

describe('3D position in the authorized reader',()=>{
  it('restores pan and orbit for the same scope and scales offsets with the model',()=>{
    const {host,values}=environment();
    const tracker=rememberCamera(scope);
    tracker.record({...camera,dx:1},1510);
    tracker.record({...camera,privateLabel:'ignored'} as typeof camera,1510);
    expect(readCamera(scope)).toBeNull();
    host.dispatchEvent(new Event('pagehide'));
    const saved=readCamera(scope)!;
    expect(fitCamera(saved,1510)).toEqual(camera);
    expect(fitCamera(saved,755)).toEqual({...camera,dx:121,dy:-90.5});
    expect(values.get(scope.owner+':camera')).not.toContain('ignored');
    expect(readCamera({...scope,owner:'other'})).toBeNull();
    expect(readCamera({...scope,sheet:'rev-a.2'})).toBeNull();
    expect(readCamera({...scope,sheet:'rev-b.3'})).toBeNull();
    tracker.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('flushes the trace flag with the exact camera and divider even without a new gesture',()=>{
    const {host}=environment();
    const tracker=rememberCamera(scope);
    const orbit={...camera,dx:-141.625,dy:201.25,yaw:129.125,elevation:27.5,zoom:6.375};
    tracker.record(orbit,4200,true,44.75);
    host.dispatchEvent(new Event('pagehide'));
    const saved=readCamera(scope)!;
    expect(saved).toMatchObject({trace:true,split:44.75});
    expect(fitCamera(saved,4200)).toEqual(orbit);
    expect(readCamera({...scope,sheet:'rev-a.4'})).toBeNull();
    expect(readCamera({...scope,sheet:'rev-b.3'})).toBeNull();
    tracker.record(orbit,4200,false,44.75);
    tracker.close();
    expect(readCamera(scope)).toMatchObject({...orbit,trace:false,split:44.75});
  });

  it('preserves older camera bookmarks and ignores malformed optional settings',()=>{
    const {values}=environment();
    for(const extra of [{},{trace:'false',split:100},{trace:1,split:'55'}]){
      values.set(scope.owner+':camera',JSON.stringify({...camera,sheet:scope.sheet,span:800,...extra}));
      const saved=readCamera(scope)!;
      expect(saved.trace).toBe(false);
      expect(saved.split).toBeUndefined();
      expect(fitCamera(saved,800)).toEqual(camera);
    }
  });

  it('remembers the last toggle in a burst without saving a plan or stale session',()=>{
    const {values}=environment();
    const writer=rememberCamera(scope);
    writer.record(camera,1400,true,40);
    writer.record(camera,1400,false,43);
    writer.record(camera,1400,true,60);
    vi.advanceTimersByTime(200);
    expect(readCamera(scope)).toEqual({...camera,span:1400,trace:true,split:60});
    writer.record(camera,1400,true,65);
    forgetLocation(scope.owner);
    writer.close();
    expect(values.size).toBe(0);
  });

  it('flushes on reader unmount without recreating a logged-out session',()=>{
    const {values}=environment();
    const tracker=rememberCamera(scope);
    tracker.record(camera,1400);
    tracker.close();
    expect(readCamera(scope)).toMatchObject(camera);
    const later=rememberCamera(scope);
    later.record({...camera,dx:10},1200);
    forgetLocation(scope.owner);
    later.close();
    expect(values.size).toBe(0);
  });

  it('keeps an explicit input preference for this account until logout',()=>{
    const {values}=environment();
    expect(readDevice(scope.owner)).toBe('auto');
    saveDevice(scope.owner,'trackpad');
    expect(readDevice(scope.owner)).toBe('trackpad');
    expect(readDevice('other')).toBe('auto');
    forgetLocation(scope.owner);
    saveDevice(scope.owner,'mouse');
    expect(values.size).toBe(0);
    expect(readDevice(scope.owner)).toBe('auto');
  });

  it('rejects invalid zoom, offsets and non-numeric values',()=>{
    const {values}=environment();
    for(const bad of [{zoom:50},{dx:null},{elevation:200},{dy:1e8},{span:0},{yaw:'12'}]){
      values.set(scope.owner+':camera',JSON.stringify({...camera,sheet:scope.sheet,span:800,...bad}));
      expect(readCamera(scope)).toBeNull();
    }
    vi.stubGlobal('window',{get localStorage(){throw Error('disabled');}});
    expect(readCamera(scope)).toBeNull();
  });
});

describe('restored floor finishes',()=>{
  it('paints full detail on the restored frame even if the split view remounts',()=>{
    const restored={...camera};
    expect(cameraPaintMode(restored,restored,false,true)).toBe('detail');
    expect(cameraPaintMode(restored,restored,false,false)).toBe('detail');
  });
  it('keeps gesture feedback and refines subsequent camera changes',()=>{
    expect(cameraPaintMode(camera,undefined,false,true)).toBe('settling');
    expect(cameraPaintMode(camera,camera,true,true)).toBe('interactive');
    const zoom={...camera,zoom:5};
    expect(cameraPaintMode(zoom,camera,false,true)).toBe('settling');
    expect(cameraPaintMode(zoom,camera,false,false)).toBe('detail');
  });
});
