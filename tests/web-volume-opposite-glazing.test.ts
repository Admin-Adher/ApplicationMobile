import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {loungeGlazing} from '../vercel-app/app/web/plan-reserve-workspace/volume-lounge-glazing';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';

function drawing(n:4|5,angle=0,mirror=false,omit=''){
  const width=640,height=520,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle),sheet={width,height,pixels};
  const pitch=32,half=n*pitch/2;
  const point=(t:number,d:number)=>{
    const x=mirror?-t:t;
    return {x:(320.5+c*x-s*d)*100/width,y:(260.5+s*x+c*d)*100/height};
  };
  const rect=(l:number,t:number,w:number,h:number)=>[point(l,t),point(l+w,t),point(l+w,t+h),point(l,t+h)];
  const line=(t:number,d:number,u:number,v:number)=>({a:point(t,d),b:point(u,v)});
  const stop=half+7;
  const near=line(-half-2,54,half+3,54);
  const track=line(-half,-157,n===4?half:20,-157);
  const tail=n===4?line(8,-152,stop,-166):line(half-30,-157,half+54,-157);
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],
    footprints:[rect(-190,-210,380,360)],structuralWalls:[near,track,tail],
    lowTables:[rect(-16,-9,32,18)],sofas:[rect(-40,-39,78,17)],tables:[rect(-30,-91,60,25)]};
  function stroke(t:number,d:number,value=0xff000000){
    const p=point(t,d);
    pixels[Math.floor(p.y*height/100)*width+Math.floor(p.x*width/100)]=value;
  }
  for(const t of [-half,half]){
    for(let d=32;d<=85;d++)stroke(t,d);
    if(t<0||omit!=='stop')for(let d=-175;d<=-120;d++)stroke(t,d);
  }
  for(let t=-half;t<half;t++){
    const j=Math.floor((t+half)/pitch),depth=n===4?3-j:[0,1,2,2,1][j];
    stroke(t,51);stroke(t,58);
    for(let d=52+depth;d<58;d++)stroke(t,d);
    const color=n===5&&j===1?(omit==='colour'?0xff464646:0xff0000d2):0xff000000;
    stroke(t,-161,color);stroke(t,-154,color);
    for(let d=-160+depth;d<-154;d++)stroke(t,d,color);
    if(n===4&&t>0&&omit!=='stack')for(let d=-165;d<=-153;d++)if(d< -161||d> -154)stroke(t,d);
  }
  for(let j=1;j<n-1;j++)for(let d=-5;d<=5;d++){
    const t=-half+(j+.5)*pitch+d;
    stroke(t,49);
    if(omit!=='motion'||j===1)stroke(t,-152);
  }
  const get=()=>loungeGlazing(sheet,level,()=>true);
  return {sheet,level,track,tail,get,point,line};
}

describe('Opposite glazing on a rotated plan',()=>{
  it('distinguishes overlapping panels from a diagonal trace or a coloured annotation',()=>{
    for(const angle of [0,.16,Math.PI/2])for(const mirror of [false,true])for(const n of [4,5] as const){
      const {get,level,tail}=drawing(n,angle,mirror);
      const before=JSON.stringify(level);
      const result=get();
      expect(result?.sliders.map(s=>s.panels),[n,angle,mirror].join('/')).toEqual([n,n]);
      const end=result?.walls.find(w=>w.a===tail.b||w.b===tail.b);
      expect(end).toBeDefined();
      const cut=end?.a===tail.b?end.b:end!.a;
      const dx=tail.b.x-tail.a.x,dy=tail.b.y-tail.a.y;
      expect((cut.x-tail.a.x)*dy-(cut.y-tail.a.y)*dx).toBeCloseTo(0);
      expect(JSON.stringify(level)).toBe(before);
    }
  });
  it('requires independent rails, stops and travel marks in the opposite opening',()=>{
    for(const n of [4,5] as const)for(const omit of ['motion','stop',n===4?'stack':'colour']){
      const {get}=drawing(n,0,false,omit);
      expect(get()?.sliders,[n,omit].join('/')).toHaveLength(1);
    }
  });
  it('keeps independent crossings, close walls, doors and voids',()=>{
    for(const n of [4,5] as const)for(const mode of ['cross','wall','door','void','other']){
      const {sheet,level,track,tail,line,point}=drawing(n);
      const crossing=line(12,-198,11,-108),adjacent=line(-32,-152,32,-152);
      if(mode==='cross')level.structuralWalls!.push(crossing);
      if(mode==='wall')level.structuralWalls!.push(adjacent);
      if(mode==='door')level.doors=[line(-20,-157,15,-157)];
      if(mode==='other')level.structuralWalls!.push(line(6,-143,77,-168));
      const result=loungeGlazing(sheet,level,p=>mode!=='void'||p.y>point(0,-110).y);
      if(mode==='wall'){expect(result?.walls).toContain(adjacent);continue;}
      expect(result?.sliders,[n,mode].join('/')).toHaveLength(1);
      expect(result?.walls).toContain(track);
      expect(result?.walls).toContain(tail);
    }
  });
  it('protects an attached return and a slit under an overprint',()=>{
    const first=drawing(4);
    first.level.structuralWalls!.push(first.line(71,-166,71,-190));
    expect(first.get()?.sliders).toHaveLength(1);
    const second=drawing(5);
    const gap=second.point(27,-157);
    const result=loungeGlazing(second.sheet,second.level,p=>Math.abs(p.x-gap.x)>.15||Math.abs(p.y-gap.y)>1);
    expect(result?.sliders).toHaveLength(1);
  });
  it('preserves the independent audit and its local veto',()=>{
    for(const n of [4,5] as const){
      const {sheet,level}=drawing(n);
      expect(auditVolume(sheet,level).level.sliders).toHaveLength(2);
      expect(auditVolume(sheet,level,{watch:['glazing']}).level.sliders).toBeUndefined();
      expect(auditVolume(sheet,level,{conservative:true}).level.sliders).toBeUndefined();
    }
  });
});
