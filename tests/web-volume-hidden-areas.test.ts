import { describe, expect, it, vi } from 'vitest';
import type { PlanMemory, PlanAnalysis } from '../lib/copilot/plan-intelligence';
import '../vercel-app/app/web/plan-reserve-workspace/volume-tools';
import { prepareVolumes } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {
  hasVolumeGeometry, sheetGeometry, volumeCandidates, volumeRoomAt,
} from '../vercel-app/app/web/plan-reserve-workspace/volume-source';

const size=400;
const starts=[10,39];

function raster(blank:boolean) {
  const pixels=new Uint32Array(size*size).fill(0xffffffff);
  if (!blank) for (const left of starts) {
    for(let y=40;y<160;y++) for(let x=left*4;x<(left+30)*4;x++) {
      if(y<44||y>=156||x<left*4+4||x>=(left+29)*4) pixels[y*size+x]=0xff000000;
    }
  }
  return {width:size,height:size,pixels};
}

vi.mock('../vercel-app/app/web/plan-reserve-workspace/volume-tools',async importOriginal=>({
  ...await importOriginal<typeof import('../vercel-app/app/web/plan-reserve-workspace/volume-tools')>(),
  readVolumeRaster:async (image:string)=>image==='broken'?undefined:raster(image==='blank'),
}));

const sheet={planId:'p',projectId:'s',label:'L',revision:'a'};
const analysis:PlanAnalysis={width:size,height:size,features:[],lines:[],interiors:starts.map(x=>({
  x:x+15,y:25,clue:'closed',polygon:[
    {x:x+1,y:11},{x:x+29,y:11},{x:x+29,y:39},{x:x+1,y:39},
  ],
}))};
const pin={x:25,y:25,id:'point',number:1,title:'Example',status:'open'};
const empty:PlanMemory={version:0,revisions:[]};
const linked:PlanMemory={...empty,references:analysis.interiors!.map(({x,y,polygon},i)=>({
  x,y,polygon:polygon!.map(p=>({...p})),id:'other-'+i,label:'',kind:'room',candidate:true,reference:'detail',
}))};
const render=(data:PlanMemory,image?:string)=>sheetGeometry(sheet,analysis,data,[pin],'en',undefined,image);

describe('Drawing support when linked suggestions cover every local interior',()=>{
  it('retains the measured slab and walls without assigning a hidden room to a marker',async()=>{
    const plain=await render(empty,'drawing');
    expect(plain.level.rooms).toHaveLength(2);
    const {level,uncertain}=await render(linked,'drawing');
    expect(uncertain).toBe(true);
    expect(level.rooms).toEqual([]);
    expect(hasVolumeGeometry(level)).toBe(true);
    expect(level.footprints?.length).toBeGreaterThan(0);
    expect(level.structuralWalls?.length).toBeGreaterThan(0);
    expect(level.footprints).toEqual(plain.level.footprints);
    expect(level.structuralWalls).toEqual(plain.level.structuralWalls);
    expect(volumeRoomAt(level.rooms,pin)).toBeUndefined();
    const floors=prepareVolumes([level],sheet.planId);
    expect(floors).toHaveLength(1);
    expect(floors[0].markers).toHaveLength(1);
    expect(floors[0].markers[0].room).toBeUndefined();
  });

  it('keeps the printed-rim check when linked suggestions hide the only tilted interior',async()=>{
    const background={id:'grid',kind:'room' as const,label:'Title',x:82,y:76,
      polygon:[{x:70,y:68},{x:94,y:68},{x:94,y:84},{x:70,y:84}]};
    const tilted={clue:'closed' as const,x:54,y:25,
      polygon:[{x:41,y:12},{x:67,y:13},{x:66,y:38},{x:41,y:37}]};
    const drawing={...analysis,features:[background],interiors:[analysis.interiors![0],tilted]};
    const references=[{...tilted,id:'overlay',label:'',kind:'room' as const,candidate:true as const,reference:'other'}];
    const read=(memory:PlanMemory)=>sheetGeometry(sheet,drawing,memory,[],'en',undefined,'drawing');
    const before=await read(empty),linked=await read({...empty,references});
    expect(before.level.rooms).toHaveLength(2);
    expect(linked.level.rooms).toHaveLength(1);
    expect(linked.level.rooms).toEqual(before.level.rooms.filter(r=>r.polygon!==tilted.polygon));
    expect(linked.level.rooms.some(r=>r.id===background.id)).toBe(false);
    expect(linked.level.footprints).toEqual(before.level.footprints);
    expect(linked.level.structuralWalls).toEqual(before.level.structuralWalls);
    const approved=await read({...empty,references,revisions:[{action:'confirm',feature:background}]});
    expect(approved.level.rooms.some(r=>r.id===background.id&&r.confirmed)).toBe(true);
    expect(approved.level.quality?.report.issues.some(f=>f.kind==='outline')).toBe(true);
  });

  it('uses the same evidence in the studio and the geometry reader',async()=>{
    const {level}=await render(linked,'drawing');
    expect(hasVolumeGeometry({...level,footprints:[]})).toBe(false);
    expect(hasVolumeGeometry({...level,structuralWalls:[]})).toBe(false);
    expect(hasVolumeGeometry((await render(empty)).level)).toBe(true);
    expect(hasVolumeGeometry({rooms:[]})).toBe(false);
  });

  it('preserves local rejections even when every zone has a linked suggestion',async()=>{
    const {structure}=await volumeCandidates(analysis,linked,'en');
    const revisions=structure.map(feature=>({action:'reject' as const,feature}));
    const partial=await volumeCandidates(analysis,{...linked,revisions:revisions.slice(1)},'en');
    expect(partial.structure).toEqual(structure.slice(0,1));
    await expect(render({...linked,revisions},'drawing')).rejects.toThrow('EMPTY');
  });

  it.each([undefined,'broken','blank'])('requires independent raster evidence (%s)',async image=>{
    await expect(render(linked,image)).rejects.toThrow('EMPTY');
  });
  it('never substitutes an overlay for missing local evidence',async()=>{
    await expect(sheetGeometry(sheet,{...analysis,interiors:[]},linked,[],'en',undefined,'drawing'))
      .rejects.toThrow('EMPTY');
  });
});

it('separates cross-page observations from later explicit shared checks in the mounted reader',async()=>{
  const {observe,readReview,reviewIdentity}=await import('../vercel-app/app/web/plan-reserve-workspace/volume-learning');
  const storage={getItem:()=>null,setItem:vi.fn(),removeItem:vi.fn()};
  vi.stubGlobal('window',{localStorage:storage});
  try{
    const open=()=>sheetGeometry(sheet,analysis,linked,[],'en','asset','drawing','viewer');
    const original=await open();
    const previous=await reviewIdentity('viewer',sheet.projectId,'other','previous','',1,original.level);
    observe(readReview(previous!,storage)!,{checked:1,repaired:0,remaining:1,
      issues:[{kind:'wall',status:'review',count:1}]});
    const next=await open();
    expect(next.level.quality?.review).toMatchObject({watch:[],automatic:['wall']});
    expect(next.level.quality!.report.checked).toBeGreaterThan(original.level.quality!.report.checked);
    expect(next.level.structuralWalls).toEqual(original.level.structuralWalls);
    const shared=next.withChecks!(['wall']);
    expect(shared.quality?.review).toMatchObject({watch:['wall'],automatic:[]});
    expect(next.level.quality?.review).toMatchObject({watch:[],automatic:['wall']});
    expect(storage.setItem).not.toHaveBeenCalled();
  }finally{vi.unstubAllGlobals();}
});
