import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PlanFeature } from '../lib/copilot/plan-intelligence';
import { sheetGeometry } from '../vercel-app/app/web/plan-reserve-workspace/volume-source';
import * as tools from '../vercel-app/app/web/plan-reserve-workspace/volume-tools';
import * as shapes from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-evaluation';

// Keep the Next-only native JPEG dependency out of the Expo test build.
const url=pathToFileURL(resolve(import.meta.dirname,'../vercel-app/lib/volume-rebuild.ts')).href;
const renderer=()=>import(/* @vite-ignore */ url);

function fixture(){
  const width=500,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const room=(left:number,top:number,right:number,bottom:number,id:number):PlanFeature=>{
    for(const d of [0,5]){
      const x1=5*left+d,y1=4*top+d,x2=5*right-d,y2=4*bottom-d;
      for(let y=y1-1;y<=y2;y++)for(let x=x1-1;x<=x2;x++)
        if(x<=x1||x>=x2-1||y<=y1||y>=y2-1)pixels[y*width+x]=0xff000000;
    }
    return {id:'r'+id,x:(left+right)/2,y:(top+bottom)/2,label:'CHAMBRE '+id,kind:'room',
      polygon:[{x:left,y:top},{x:right,y:top},{x:right,y:bottom},{x:left,y:bottom}]};
  };
  const features=[room(10,10,50,45,1),room(50,10,90,45,2),room(10,45,50,88,3),room(50,45,90,88,4)];
  const sheet={projectId:'private-project',planId:'private-plan',assetId:'private-asset',owner:'private-owner'};
  const input={analysis:{width,height,features,lines:[]},image:'data:image/jpeg;base64,/9j/2Q==',
    memory:{version:0,revisions:[]},sheet,masks:{unit:0,collective:0,detached:0},models:[],elevation:null};
  return {input,decode:vi.fn(async(_jpeg:Buffer)=>({width,height,pixels}))};
}

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});

describe('server-side volume rebuild',()=>{
  it('replays the prepared page and edits without storage, a browser or a network',async()=>{
    const {rebuildVolume}=await renderer();
    const {input,decode}=fixture();
    const fetch=vi.fn(()=>{throw Error('NETWORK');});
    vi.stubGlobal('fetch',fetch);
    const local=vi.spyOn(tools,'readReview'),browser=vi.spyOn(tools,'readVolumeRaster');
    const before=await rebuildVolume(input,decode);
    expect(decode).toHaveBeenCalledWith(Buffer.from([255,216,255,217]));
    expect(before.footprints.length).toBeGreaterThan(0);
    expect(before.structuralWalls.length).toBeGreaterThan(0);
    expect(before.rooms[0].label).toBe('CHAMBRE 1');
    const feature={...input.analysis.features[0],label:'SALON'};
    const memory={version:1,revisions:[{action:'correct',feature}],metersPerWidth:18};
    const elevation={ceiling:3,opening:2.1,wardrobe:2.5,nightstand:.5,headboard:1.2,
      headboardBase:.1,tubRim:.45,counter:.8,basinRim:.86};
    const after=await rebuildVolume({...input,memory,elevation},decode);
    expect(after.rooms[0].label).toBe('SALON');
    expect(after).toMatchObject({elevation,ceilingMeters:3,metersPerWidth:18,pins:[]});
    expect(after).not.toHaveProperty('texture');
    expect(after.quality).not.toHaveProperty('review');
    for(const value of [...Object.values(input.sheet),input.image])expect(JSON.stringify(after)).not.toContain(value);
    expect(local).not.toHaveBeenCalled();
    expect(browser).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('selects hints for the measured family without a local veto and replays shared shape models',async()=>{
    const {rebuildVolume}=await renderer();
    const {input,decode}=fixture();
    const audit=vi.spyOn(tools,'auditVolume'),evaluate=vi.spyOn(shapes,'evaluateShapes');
    const models=[{kind:'beds',values:Array(24).fill(68)}];
    await rebuildVolume({...input,models,masks:{unit:33,detached:1,collective:2}},decode);
    expect(audit.mock.calls[0][2]).toMatchObject({automatic:['wall','stairs'],watch:[]});
    expect(evaluate.mock.calls[0][0].training).toEqual(models);
    expect(evaluate.mock.calls[0][0].level.pins).toEqual([]);
  });

  it('produces the same geometry as the ordinary reader given the same page pixels',async()=>{
    const {rebuildVolume}=await renderer();
    const {input,decode}=fixture();
    const actual=await rebuildVolume(input,decode);
    const raster=await decode(Buffer.alloc(0));
    vi.spyOn(tools,'readVolumeRaster').mockResolvedValue(raster);
    const {level}=await sheetGeometry({...input.sheet,label:'',revision:'r1'},input.analysis,
      input.memory,[],'fr',input.sheet.assetId,input.image);
    expect(actual).toEqual({...level,id:'level',texture:undefined,quality:{report:level.quality?.report}});
  });

  it('rejects invalid snapshots, remote URLs, mismatched rasters and room-only fallbacks',async()=>{
    const {rebuildVolume}=await renderer();
    const {input,decode}=fixture();
    for(const bad of [{image:'https://example.invalid/page.jpg'},{image:input.image+'?'},
      {elevation:{ceiling:45}},{masks:{...input.masks,collective:256}},{models:[{kind:'beds',values:[1]}]}])
      await expect(rebuildVolume({...input,...bad},decode)).rejects.toThrow();
    expect(decode).not.toHaveBeenCalled();
    const raster=await decode(Buffer.alloc(0));
    for(const bad of [{width:400},{pixels:new Uint32Array(2)},{height:2401}])
      await expect(rebuildVolume(input,async()=>({...raster,...bad}))).rejects.toThrow('RASTER');
    raster.pixels.fill(0xffffffff);
    await expect(rebuildVolume(input,decode)).rejects.toThrow('EMPTY');
  });
});
