import {describe,expect,it} from 'vitest';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import {recyclingStations} from '../vercel-app/app/web/plan-reserve-workspace/volume-recycling';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function bank(dx=0){
  const width=500,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:(x+dx)*100/width,y:y*100/height});
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const box=(x:number,y:number,u:number,v:number)=>[point(x,y),point(u,y),point(u,v),point(x,v)];
  const paint=(x:number,y:number,u:number,v:number,c=0xff000000)=>{
    for(let i=x;i<=u;i++)for(let j=y;j<=v;j++)pixels[j*width+i+dx]=c;
  };
  for(const y of [136,144,149,176])paint(168,y,332,y);
  for(const x of [175,225,275,325])for(const offset of [-2,3])paint(x+offset,144,x+offset,176);
  for(const x of [190,210,240,260,290,310]){
    paint(x-8,151,x+8,151);paint(x-8,166,x+8,166);
    paint(x-8,151,x-8,166);paint(x+8,151,x+8,166);
    paint(x-3,160,x+3,166);
  }
  const retained=[line(168,136,332,136),line(168,60,168,250),line(332,60,332,151)];
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    footprints:[box(60,40,440,350)],structuralWalls:[...retained,line(168,176,332,176),
      line(168,149,332,149),line(225,136,225,162),line(275,136,275,176),line(228,166,248,166)]};
  const lines:[number,number,string][]=[[point(250,190).x,47.5,'ÁREA DE'],[point(250,200).x,50,'RECICLAJE']];
  return {sheet:{width,height,pixels},level,lines,retained,line,box,paint};
}

describe('Recycling stations with paired rectangular apertures',()=>{
  for(const dx of [-40,35]){
    it('replaces only the five equipment strokes and keeps exterior walls at offset '+dx,()=>{
      const {sheet,level,lines,retained}=bank(dx);
      const before=structuredClone(level);
      const fitted=auditVolume(sheet,level,{lines}).level;
      expect(level).toEqual(before);
      expect(fitted.structuralWalls).toEqual(retained);
      expect(fitted.recycling).toHaveLength(3);
      expect(fitted.recycling![0][1]).toEqual(fitted.recycling![1][0]);
      expect(fitted.recycling![1][2]).toEqual(fitted.recycling![2][3]);
      expect(fitted.footprints).toEqual(level.footprints);
      expect(auditVolume(sheet,fitted,{lines}).level.recycling).toEqual(fitted.recycling);
    });
  }
  it('requires local zone text, six dark tabs and six complete rims',()=>{
    for(const missing of ['tab','rim','divider','rear']){
      const {sheet,level,lines,paint}=bank();
      if(missing==='tab')paint(207,160,213,165,0xffffffff);
      if(missing==='rim')paint(298,166,322,166,0xffffffff);
      if(missing==='divider')paint(273,146,273,175,0xffffffff);
      if(missing==='rear')paint(168,136,332,136,0xffffffff);
      expect(recyclingStations(sheet,level,lines)).toBeUndefined();
    }
    const {sheet,level,lines}=bank();
    expect(recyclingStations(sheet,level,[lines[1]])).toBeUndefined();
    expect(recyclingStations(sheet,level,[lines[0],[50,50,'CUARTO TÉCNICO']])).toBeUndefined();
    expect(recyclingStations(sheet,level,[[50,50,'SE ACTUALIZÓ AREA DE RECICLAJE']])).toBeUndefined();
    expect(recyclingStations({...sheet,width:100},level,lines)).toBeUndefined();
  });
  it('retains the original walls on an obstruction, unsupported slab or manual review',()=>{
    const {sheet,level,lines,line,box}=bank();
    const crossing=line(210,130,210,200),obstacle=box(185,153,190,165);
    for(const extra of [{structuralWalls:[...level.structuralWalls!,crossing]},
      {doors:[crossing]},{passages:[crossing]},{consoles:[obstacle]},
      {footprints:[...level.footprints!,obstacle]}]){
      const source={...level,...extra},fitted=auditVolume(sheet,source,{lines}).level;
      expect(fitted.recycling).toBeUndefined();
      expect(fitted.structuralWalls).toEqual(source.structuralWalls);
    }
    expect(auditVolume(sheet,level,{lines,watch:['wall']}).level.recycling).toBeUndefined();
    expect(auditVolume(sheet,level,{lines,conservative:true}).level.recycling).toBeUndefined();
  });
});
