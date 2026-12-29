import { describe,expect,it } from 'vitest';
import type { Point, PlanFeature } from '../lib/copilot/plan-intelligence';
import { refinePerimeters } from '../vercel-app/app/web/plan-reserve-workspace/volume-perimeter';
import { initialCamera,prepareVolumes,projectVolumes } from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(angle=0,stair=false){
  const w=900,h=600,pixels=new Uint32Array(w*h).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const p=(x:number,y:number)=>({x:(400+x*c-y*s)*100/w,y:(300+x*s+y*c)*100/h});
  const rect=(x:number,y:number,u:number,v:number)=>[p(x,y),p(u,y),p(u,v),p(x,v)];
  const line=(x:number,y:number,u:number,v:number)=>({a:p(x,y),b:p(u,v)});
  const stamp=(x:number,y:number,u:number,v:number,shade=0xff000000)=>{
    for(let i=190;i<600;i++)for(let j=112;j<500;j++){
      const X=c*(i-400)+s*(j-300),Y=c*(j-300)-s*(i-400);
      if(X>=x&&X<=u&&Y>=y&&Y<=v)pixels[j*w+i]=shade;
    }
  };
  stamp(-3,-102,1,29);
  stamp(81,-102,85,29);
  stamp(stair?18:-3,-102,85,-98);
  stamp(-3,25,85,28);
  stamp(-3,-3,85,2);
  const sheet={width:w,height:h,pixels};
  const source=[rect(-2,-101,84,28),rect(185,-90,265,23)];
  const rooms:PlanFeature[]=[14,54].map(x=>({...p(x,-30),kind:'room',label:'',id:String(x)}));
  const across=line(4,27,42,27),partition=line(41,-53,41,-10);
  const walls=[partition,across],sliders=[line(3,0,80,0)];
  const read=(runs:Point[][]=[],furnished=false)=>refinePerimeters(sheet,source,walls,sliders,runs,[],rooms,
    furnished?{loungers:[rect(5,5,14,22)],tables:[rect(57,7,67,17)]}:undefined);
  return {sheet,source,rooms,stamp,partition,across,sliders,read,rect};
}

describe('Independent upper storey perimeters',()=>{
  it.each([0,.17,-.41])('measures all three external returns and keeps an outdoor edge low at angle %s',angle=>{
    const f=sample(angle),result=f.read();
    expect(result.decks).toHaveLength(1);
    expect(result.walls).toContain(f.partition);
    expect(result.walls).not.toContain(f.across);
    expect(result.walls).toHaveLength(4);
    expect(result.footprints[1]).toBe(f.source[1]);
    const level={id:'a',label:'',width:900,height:600,rooms:[],pins:[],structuralWalls:result.walls,
      footprints:result.footprints,decks:result.decks};
    const floors=prepareVolumes([level],'a');
    for(const yaw of [-75,0,175]){
      const [projected]=projectVolumes(floors,{...initialCamera,yaw},1000,700,'a',false);
      expect(projected.decks).toHaveLength(1);
      expect(projected.decks[0][1]).toEqual(projected.footprints[0][3]);
      expect(projected.decks[0][2]).toEqual(projected.footprints[0][2]);
    }
  });
  it('retains the open landing only on evidence of the corresponding stair',()=>{
    const f=sample(0,true);
    expect(f.read().decks).toEqual([]);
    const run=f.rect(1,-94,18,-20);
    const result=f.read([run]);
    expect(result.decks).toHaveLength(1);
    expect(result.walls[1].a.x).toBeCloseTo(run[1].x);
    expect(result.walls[1].a.x).toBeGreaterThan(result.footprints[0][0].x);
  });
  it('keeps a small internal void without dropping the facade or the terrace',()=>{
    const f=sample(-.24);
    const hole=f.rect(39,-71,45,-64).reverse();
    f.source.push(hole);
    const result=f.read([],true);
    expect(result.footprints[2]).toBe(hole);
    expect(result.decks).toHaveLength(1);
    expect(result.walls).toHaveLength(4);
  });
  it('retains the printed back when an unrelated outdoor edge is broken',()=>{
    const f=sample(0);
    f.stamp(18,19,43,32,0xffffffff);
    const result=f.read([],true);
    expect(result.decks).toEqual([]);
    expect(result.walls).toHaveLength(3);
    const rear=result.walls.at(-1)!;
    expect(rear.a.y).toBeCloseTo(rear.b.y);
    expect(rear.b.x-rear.a.x).toBeGreaterThan(8);
    f.stamp(19,-110,43,-85,0xffffffff);
    expect(f.read([],true).walls).toHaveLength(2);
  });
  it('does not close a real break or alter a courtyard or a user correction',()=>{
    const f=sample(.15);f.stamp(-9,-47,9,-25,0xffffffff);
    expect(f.read().decks).toEqual([]);
    const g=sample();g.source.push(g.rect(20,-80,40,-60).reverse());
    expect(g.read().footprints).toBe(g.source);
    const k=sample();k.rooms[0].confirmed=true;
    expect(k.read().decks).toEqual([]);
  });
});
