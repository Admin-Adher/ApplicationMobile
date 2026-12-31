import {describe,expect,it} from 'vitest';
import {fitServiceSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-fittings';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {vanitySymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-vanity-symbols';

type Style='single'|'double'|'right';
const width=2000,height=1400;
function sample(style:Style='single',turn=0,omit=''){
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const [dx,dy]=[[1,0],[0,1],[-1,0],[0,-1]][turn];
  const length=style==='double'?148:style==='right'?72:64;
  const xy=(u:number,v:number)=>[400+u*dx-v*dy,400+u*dy+v*dx];
  const point=(u:number,v:number)=>{
    const [x,y]=xy(u,v);
    return {x:x*100/width,y:y*100/height};
  };
  function stroke(x:number,y:number,r:number,b:number,gray=0){
    for(let i=x;i<=r;i++)for(let j=y;j<=b;j++){
      const [u,v]=xy(i+.5,j+.5);
      pixels[Math.floor(v)*width+Math.floor(u)]=0xff000000+gray*0x010101;
    }
  }
  const both=style==='double',offset=style==='right';
  const ends=both?[12,132]:[0,length];
  const rim=both?10:8;
  stroke(0,-2,length,-1);
  if(!offset)stroke(ends[0],4,ends[1],4,170);
  if(omit!=='face')stroke(ends[0],24,ends[1],24,175);
  if(omit!=='ends')for(const x of ends)stroke(x,0,x,24,both?150:0);
  for(const x of both?[42,102]:offset?[52]:[32]){
    if(omit==='second'&&x>60)continue;
    for(const side of [-12,12])stroke(x+side,rim-2,x+side,rim+10);
    if(omit!=='channel')stroke(x-12,rim-2,x+12,rim-2);
    stroke(x-12,rim,x+12,rim);
    if(omit!=='rim')stroke(x-12,rim+10,x+12,rim+10);
    if(omit!=='tap')stroke(x,1,x,offset?rim+4:rim);
    if(omit==='clear')stroke(x-8,rim+4,x+8,rim+6);
  }
  const polygon=[point(0,0),point(length,0),point(length,82),point(0,82)];
  const level:VolumeLevel={id:'mock',label:'test',width,height,pins:[],
    rooms:[{kind:'room',label:offset?'Tocador':'Bathroom',id:'room',polygon,...point(33,47)}],
    structuralWalls:[{a:point(0,-2),b:point(length,-2)}],
    footprints:[[point(-8,-8),point(length+8,-8),point(length+8,90),point(-8,90)]]};
  return {sheet:{pixels,width,height},level,point};
}

describe('Live vanity candidates from the printed basin and tap',()=>{
  it('keeps the plumbing edge and the counter extent in each orientation',()=>{
    for(const turn of [0,1,2,3]){
      const {sheet,level,point}=sample('single',turn);
      const items=vanitySymbols(sheet,level);
      expect(items).toHaveLength(1);
      expect(items[0][0]).toBe('vanitySingle');
      expect(items[0][1][0]).toEqual([point(0,4).x,point(0,4).y]);
      expect(items[0][1][2]).toEqual([point(64,24).x,point(64,24).y]);
      const fitted=fitServiceSymbols(level,{version:1,width,height,items});
      expect(fitted.fittings).toHaveLength(1);
    }
  });
  it('needs both bowls and both returns for a double cabinet',()=>{
    const {sheet,level,point}=sample('double');
    const items=vanitySymbols(sheet,level);
    expect(items).toHaveLength(1);
    expect(items[0][0]).toBe('vanityDouble');
    expect(items[0][1][0]).toEqual([point(12,0).x,point(12,0).y]);
    for(const omit of ['second','ends','tap']){
      const s=sample('double',0,omit);
      expect(vanitySymbols(s.sheet,s.level)).toEqual([]);
    }
  });
  it('only admits an offset bowl with a projecting spout in a powder room',()=>{
    const {sheet,level}=sample('right');
    expect(vanitySymbols(sheet,level)[0][0]).toBe('vanityRight');
    level.rooms[0].label='Bathroom';
    expect(vanitySymbols(sheet,level)).toEqual([]);
  });
  it('rejects plain furniture, labels, disconnected rims and absent surface evidence',()=>{
    for(const omit of ['tap','clear','channel','rim','face','ends']){
      const {sheet,level}=sample('single',1,omit);
      expect(vanitySymbols(sheet,level)).toEqual([]);
    }
  });
  it('requires a verified rectangular bathroom on a matching floor plan',()=>{
    const {sheet,level}=sample();
    for(const change of [{label:'WC'},{label:'Hall'},{label:'Bathroom corridor'},
      {axis:true},{candidate:true},{reference:'external'},{learned:true},{inferred:true}] as const){
      expect(vanitySymbols(sheet,{...level,rooms:[{...level.rooms[0],...change}]})).toEqual([]);
    }
    expect(vanitySymbols(sheet,{...level,purpose:'ceiling'})).toEqual([]);
    expect(vanitySymbols({...sheet,width:1200},level)).toEqual([]);
    expect(vanitySymbols(sheet,{...level,width:400})).toEqual([]);
    expect(vanitySymbols(sheet,{...level,footprints:[]})).toEqual([]);
  });
  it('keeps the final slab, door and wall vetoes in force',()=>{
    const {sheet,level,point}=sample();
    const items=vanitySymbols(sheet,level);
    const barrier={a:point(30,0),b:point(30,70)};
    const hole=[point(28,9),point(28,15),point(38,15),point(38,9)];
    for(const change of [{structuralWalls:[barrier]},{doors:[barrier]},
        {footprints:[...level.footprints!,hole]}]){
      const updated=fitServiceSymbols({...level,...change},{version:1,width,height,items});
      expect(updated.fittings).toBeUndefined();
      expect(updated.pendingFittings).toHaveLength(1);
    }
  });
  it('proves a segmented bowl only from the closed inner ink boundary in each orientation',()=>{
    for(const turn of [0,1,2,3]){
      const {sheet,level,point}=sample('single',turn);
      const hole=[point(21,9),point(21,18),point(44,18),point(44,9)];
      const plan={...level,footprints:[...level.footprints!,hole]};
      const wetInteriors:[number,[number,number][]][]=[];
      const candidates=vanitySymbols(sheet,plan,wetInteriors,1);
      const items=[['chair',candidates[0][1]],...candidates];
      expect(wetInteriors).toEqual([[1,[point(20.5,8.5),point(44.5,8.5),point(44.5,18.5),point(20.5,18.5)]
        .map(p=>[p.x,p.y])]]);
      const layer={version:1,width,height,items};
      expect(fitServiceSymbols(plan,layer).fittings).toBeUndefined();
      const result=fitServiceSymbols(plan,{...layer,wetInteriors});
      expect(result.fittings?.[0].kind).toBe('vanitySingle');
      expect(result.footprints).toEqual(level.footprints);
      expect(plan.footprints).toHaveLength(2);
      const doors=[{a:point(30,0),b:point(30,70)}];
      const blocked=fitServiceSymbols({...plan,doors},{...layer,wetInteriors});
      expect(blocked.footprints).toBe(plan.footprints);
      expect(blocked.fittings).toBeUndefined();
    }
  });
  it('rejects near matches, a broken stroke or a mark inside the basin even if the cabinet is readable',()=>{
    for(const fault of ['short','notch','gap','ink']){
      const {sheet,level,point}=sample();
      const hole=[point(21,9),point(21,18),point(fault==='short'?43:44,18),point(fault==='short'?43:44,9)];
      if(fault==='notch')hole.splice(2,0,point(32,16));
      if(fault==='gap')sheet.pixels[(400+18)*width+400+24]=0xffffffff;
      if(fault==='ink')sheet.pixels[(400+12)*width+400+32]=0xff000000;
      const plan={...level,footprints:[...level.footprints!,hole]};
      const wetInteriors:[number,[number,number][]][]=[];
      const items=vanitySymbols(sheet,plan,wetInteriors);
      expect(items).toHaveLength(1);
      expect(wetInteriors).toEqual([]);
      const result=fitServiceSymbols(plan,{version:1,width,height,items,wetInteriors});
      expect(result.fittings).toBeUndefined();
      expect(result.footprints).toBe(plan.footprints);
    }
  });
});
