import {describe,it,expect} from 'vitest';
import {liftLobby} from '../vercel-app/app/web/plan-reserve-workspace/volume-lift-lobby';
import {liftCar} from '../vercel-app/app/web/plan-reserve-workspace/volume-lift-car';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(turn:number,closed=false,cross=true){
  const width=800,height=800,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(turn),s=Math.sin(turn);
  const pt=(x:number,y:number)=>({x:(400+c*x-s*y)/8,y:(400+s*x+c*y)/8});
  const rect=(x:number,y:number,r:number,b:number)=>[pt(x,y),pt(r,y),pt(r,b),pt(x,b)];
  for(let i=320;i<480;i++)for(let j=320;j<480;j++){
    const u=i+.5-400,v=j+.5-400;
    const x=Math.abs(u*c+v*s),y=v*c-u*s,d=Math.max(x,Math.abs(y));
    let g=255;
    if(d>=31&&d<=41&&(closed||y<31||x>=18))g=d<32.3||d>39?0:127;
    if(!closed&&x<18&&y>31&&y<40&&(y<32.7||y>38))g=5;
    if(cross&&d<31&&Math.abs(Math.abs(y)-1.09*x)<.9)g=36;
    pixels[j*width+i]=(0xff000000|g*65793)>>>0;
  }
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],footprints:[rect(-160,-160,160,160)],
    structuralWalls:[{a:pt(-40,-36),b:pt(40,-36)},{a:pt(-40,36),b:pt(40,36)},
    {a:pt(-36,-34),b:pt(-36,34)},{a:pt(36,-34),b:pt(36,34)}]};
  return {sheet:{width,height,pixels},level,pt};
}
describe('Lift entrance from the local plan',()=>{
  for(const n of [0,1,2,3]){
    it('keeps the threshold on the printed face after quarter turns '+n,()=>{
      const {sheet,level,pt}=sample(n*Math.PI/2);
      const out=liftLobby(sheet,level);
      expect(out.liftWells?.length).toBe(1);
      const q=out.liftWells![0],p=pt(0,32);
      expect(Math.hypot((q[2].x+q[3].x)/2-p.x,(q[2].y+q[3].y)/2-p.y)).toBeLessThan(.32);
      expect(out.liftCars).toBe(undefined);
      expect(liftLobby(sheet,out)).toBe(out);
      expect(level.structuralWalls?.length).toBe(4);
    });
  }
  it('does not make a lift from a closed duct or a doorway without the car symbol',()=>{
    for(const {sheet,level} of [sample(0,true),sample(0,false,false)])
      expect(liftLobby(sheet,level)).toBe(level);
  });
  it('leaves existing explicit doors intact',()=>{
    const {sheet,level,pt}=sample(0);
    level.doors=[{a:pt(-12,33),b:pt(12,33)}];
    expect(liftLobby(sheet,level)).toBe(level);
  });
  it('does not duplicate the cabin on a crossed landing',()=>{
    const {pt}=sample(0);
    let wood=0,metal=0;
    liftCar([pt(-30,-30),pt(30,-30),pt(30,30),pt(-30,30)],false,(_,z,h,c)=>{
      if(c[0]>c[2]+30&&h-z>.1)wood++;
      if(z>.01&&h>.75)metal++;
    },true);
    expect(wood).toBe(0);
    expect(metal).toBeGreaterThan(0);
  });
});
