import {describe,expect,it} from 'vitest';
import {deskReturns,deskCut} from '../vercel-app/app/web/plan-reserve-workspace/volume-desk-returns';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';
import {prepareVolumes,projectVolumes} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(mirror=false){
  const w=2000,h=240,pixels=new Uint32Array(w*h).fill(0xffffffff);
  const x=(v:number)=>mirror?490-v:v;
  const point=(u:number,v:number)=>({x:x(u)*100/w,y:v*100/h});
  const table=[point(250,108),point(250,132),point(274,132),point(274,108)];
  const line=(u:number,v:number,du:number,dv:number,n:number,shade=0xffaaaaaa)=>{
    for(let i=0;i<n;i++)pixels[Math.floor(x(u+i*du-.5))+(v+i*dv)*w]=shade;
  };
  line(245,40,0,1,104,0xff101010);
  line(255,41,0,1,66);
  line(255,41,-1,0,10);
  line(255,143,-1,0,10);
  line(255,133,0,1,11);
  return {sheet:{width:w,height:h,pixels},line,table};
}
describe('Furniture and room clearance',()=>{
  it.each([false,true])('keeps the break at the inset table, mirror = %s',mirror=>{
    const {sheet,table,line}=sample(mirror);
    const fits=deskReturns(sheet,[table]);
    expect(fits).toHaveLength(1);
    const [a,b,c,d]=fits[0];
    const front=[d,c,b,a];
    const fit=deskCut(front,[table],1);
    expect(fit?.l).toBeGreaterThan(.6);
    expect(fit?.h).toBeLessThan(.95);
    expect(fit?.depth).toBeGreaterThan(.3);
    expect(deskCut(front,[table,table],1)).toBeUndefined();
    line(255,107,0,1,26);
    expect(deskReturns(sheet,[table])).toEqual([]);
  });
  it('does not infer a desk from a table, an open outline or invalid data',()=>{
    const {sheet,table,line}=sample();
    line(255,133,0,1,11,0xffffffff);
    expect(deskReturns(sheet,[table])).toEqual([]);
    expect(deskReturns(sheet,[])).toEqual([]);
    expect(deskReturns({...sheet,pixels:new Uint32Array(2)},[table])).toEqual([]);
    expect(deskReturns(sheet,[[...table,table[0]]])).toEqual([]);
  });
  it('renders distinct heights inside the same plan footprint',()=>{
    const shape=[{x:20,y:132},{x:160,y:132},{x:160,y:100},{x:20,y:100}];
    const tops=(['wardrobes','bayCabinets','consoles','nightstands','benches'] as const).map(kind=>{
      const pixels=new Uint8ClampedArray(200*180*4);
      const mesh=lightBuffer(200,180,pixels,80,Math.PI/4,false,true);
      mesh.wardrobe(shape,kind);
      expect(pixels[(134*200+80)*4+3]).toBe(0);
      expect(pixels[(110*200+12)*4+3]).toBe(0);
      return Math.floor(pixels.findIndex((v,i)=>i%4===3&&!!v)/800);
    });
    expect(tops[0]).toBeGreaterThan(0);
    for(let i=1;i<tops.length;i++)expect(tops[i]).toBeGreaterThan(tops[i-1]);
  });
  it('projects furniture for close inspection and discards off-slab detections',()=>{
    const quad=(x:number,y:number,n:number)=>[{x,y},{x:x+n,y},{x:x+n,y:y+n},{x,y:y+n}];
    const id='room',items=[quad(34,24,4),quad(82,88,5)];
    const floors=prepareVolumes([{id,label:'',width:2000,height:1200,rooms:[],pins:[],
      footprints:[quad(10,10,60)],structuralWalls:[],nightstands:items,consoles:items,bayCabinets:items,benches:items}],id);
    for(const kind of ['nightstands','consoles','bayCabinets','benches'] as const){
      const [f]=projectVolumes(floors,{yaw:32,elevation:80,dx:0,dy:0,zoom:4},640,400,id,false,false,{id,kind,index:0});
      expect(f[kind]).toHaveLength(1);
      expect(f[kind][0].reduce((n,p)=>n+p.x/4,0)).toBeCloseTo(320);
      expect(f[kind][0].reduce((n,p)=>n+p.y/4,0)).toBeCloseTo(200);
    }
  });
});
