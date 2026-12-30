import {describe,expect,it} from 'vitest';
import {endBay} from '../vercel-app/app/web/plan-reserve-workspace/volume-end-bay';
import {initialCamera,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';

type Options={mirror?:boolean;missingArc?:boolean;frame?:boolean;solid?:boolean;connected?:boolean;noProof?:boolean};
function drawing({mirror,missingArc,frame,solid,connected,noProof}:Options={}){
  const width=2000,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const X=(x:number)=>350.5+(mirror?-x:x),Y=(y:number)=>180.5+y;
  const at=(x:number,y:number)=>({x:X(x)*100/width,y:Y(y)*100/height});
  const line=(x:number,y:number,u:number,v:number)=>({a:at(x,y),b:at(u,v)});
  const mark=(x:number,y:number)=>{pixels[Math.floor(Y(y))*width+Math.floor(X(x))]=0xff000000;};
  const row=(x:number,y:number,u:number)=>{for(let i=x;i<=u;i++)mark(i,y);};
  const column=(x:number,y:number,v:number)=>{for(let j=y;j<=v;j++)mark(x,j);};
  const gap=line(0,40,0,0),party=line(75,-91,75,185);
  const known=[line(0,-91,0,0),line(0,40,0,185),party];
  const cross=[line(-6,44,75,44),line(-6,140,48,140)];
  const furniture=[line(14,7,14,27),line(14,27,50,27)];
  const shelf=line(0,-36,41,-36),foot=line(0,176,69,176),leaf=line(67,121,67,140);
  const doors=[line(40,-20,40,-5),line(42,-20,62,-20)];
  const walls=[...known,...cross,...furniture,leaf,shelf,foot,line(40,-30,40,-20),line(56,-91,82,-91)];
  if(connected)walls.push(line(0,7,14,7));
  column(0,0,40);
  if(frame)column(-5,0,40);
  for(const y of [44,140]){
    row(0,y,75);
    column(67,y-19,y);
    for(let i=0;i<160;i++){
      if(y===44&&(missingArc||(i>36&&i<59)||(i>95&&i<122)))continue;
      const t=Math.PI*i/320;
      mark(67-19*Math.cos(t),y-19*Math.sin(t));
    }
  }
  for(const x of [14,21,43,50])column(x,7,27);
  for(const y of [7,27])row(14,y,50);
  if(solid)for(let y=7;y<=27;y++)row(14,y,50);
  if(!noProof){
    for(const y of [-30,-29,-28])row(0,y,40);
    row(0,176,75);
    column(56,-91,-85);
  }
  const level:VolumeLevel={id:'a',label:'1',width,height,pins:[],rooms:[],structuralWalls:walls,
    openings:[gap],doors,passages:[line(31,-85,56,-85)],rails:[line(69,176,160,176)]};
  return {sheet:{width,height,pixels},level,known,doors,walls,furniture,shelf,foot,leaf,line};
}

describe('Measured end bays',()=>{
  it('cuts independently supported doors and joins the printed returns in either direction',()=>{
    for(const mirror of [true,false]){
      const {sheet,level,known,doors,furniture,shelf,leaf,line}=drawing({mirror});
      const result=endBay(sheet,level,()=>true)!;
      const {structuralWalls:walls}=result.updated;
      expect(result.gaps).toHaveLength(2);
      expect(result.updated.doors.slice(0,2)).toEqual(doors);
      expect(result.updated.openings).toEqual([]);
      expect(result.updated.rails).toBe(level.rails);
      for(const wall of known)expect(walls).toContain(wall);
      for(const wall of [...furniture,shelf,leaf])expect(walls).not.toContain(wall);
      for(const l of [line(0,176,75,176),line(0,-30,40,-30),line(56,-91,56,-85)])
        expect(walls.some(w=>[w.a.x-l.a.x,w.b.x-l.b.x,w.a.y-l.a.y,w.b.y-l.b.y].every(v=>Math.abs(v)<.001))).toBe(true);
      for(const gap of result.gaps){
        expect(walls.some(w=>w.b.x===gap.a.x&&w.b.y===gap.a.y)).toBe(true);
        expect(walls.some(w=>w.a.x===gap.b.x&&w.a.y===gap.b.y)).toBe(true);
      }
      expect(endBay(sheet,result.updated,()=>true)).toBeUndefined();
    }
  });
  it('retains real glazing, connected or solid returns and unsupported offsets',()=>{
    for(const options of [{solid:true},{connected:true}]){
      const {sheet,level,furniture,shelf,foot}=drawing({...options,noProof:true,frame:true});
      const {updated}=endBay(sheet,level,()=>true)!;
      expect(updated.openings).toEqual(level.openings);
      for(const wall of [...furniture,shelf,foot])expect(updated.structuralWalls).toContain(wall);
    }
  });
  it('rejects a lone swing, a second partition, a missing common wall or a blocked access',()=>{
    const partial=drawing({missingArc:true});
    expect(endBay(partial.sheet,partial.level,()=>true)).toBeUndefined();
    const {sheet,level,walls,known,line}=drawing();
    expect(endBay(sheet,level,()=>false)).toBeUndefined();
    for(const structuralWalls of [[...walls,line(52,36,52,55)],walls.filter(w=>w!==known[2])])
      expect(endBay(sheet,{...level,structuralWalls},()=>true)).toBeUndefined();
  });
  it('distinguishes a filled post and a shared wall from plain transverse lines',()=>{
    for(const filled of [true,false]){
      const {sheet,level,walls,line}=drawing();
      const crossing=line(-11,140,48,140),stub=line(69,104,79,104);
      const structuralWalls=[...walls.slice(0,4),crossing,...walls.slice(5),stub];
      const sliders=[line(79,104,130,104)];
      const mark=(x:number,y:number,value=0xff000000)=>{sheet.pixels[(180+y)*sheet.width+350+x]=value;};
      for(let x=-11;x<=0;x++)for(let y=134;y<=145;y++){
        if(x===-11||x===0||y===134||y===145)mark(x,y);
        else if(filled)mark(x,y,0xff808080);
      }
      if(filled)for(let y=99;y<=109;y++)for(let x=69;x<=75;x++)mark(x,y);
      const {updated}=endBay(sheet,{...level,structuralWalls,sliders},()=>true)!;
      expect(updated.sliders).toBe(sliders);
      expect(updated.posts).toHaveLength(filled?1:0);
      if(!filled){
        expect(updated.structuralWalls).toContain(stub);
        continue;
      }
      const {a,b,square}=updated.posts[0];
      expect(square).toBe(true);
      expect((b.x-a.x)*sheet.width/100).toBeCloseTo(11);
      expect(updated.structuralWalls).not.toContain(stub);
      expect(updated.structuralWalls.some(w=>Math.abs(w.a.x-line(75,104,79,104).a.x)<.001&&
        Math.abs(w.b.x-stub.b.x)<.001)).toBe(true);
      const plan={...updated,footprints:[[{x:2,y:2},{x:80,y:2},{x:80,y:90},{x:2,y:90}]],
        posts:[...updated.posts,line(2,-90,12,-90)]};
      const [f]=projectVolumes(prepareVolumes([plan],plan.id),initialCamera,600,400,plan.id,false);
      expect(f.posts.map(p=>p.square)).toEqual([true,undefined]);
    }
  });
  it('undoes tilt only for measured square posts and bounds malformed widths',()=>{
    const render=(span:number,square?:boolean)=>{
      const pixels=new Uint8ClampedArray(128*128*4);
      const mesh=lightBuffer(128,128,pixels,8,Math.PI/6,false,true);
      mesh.post({x:64,y:32},{x:64,y:32+span/2},6,square);
      return (x:number)=>pixels[4*(128*36+x)+3];
    };
    expect(render(20,true)(55)).toBe(255);
    expect(render(20,true)(53)).toBe(0);
    expect(render(20)(55)).toBe(0);
    expect(render(20)(64)).toBe(255);
    expect(render(80,true)(40)).toBe(0);
  });
});
