import {describe,expect,it} from 'vitest';
import type {Point} from '../lib/copilot/plan-intelligence';
import {loungeRenderer,paintRug} from '../vercel-app/app/web/plan-reserve-workspace/volume-lounge-mesh';

function scene(angle=0,sine=.6,mirror=false,detail=true,blue=false){
  const c=Math.cos(angle),s=Math.sin(angle),w=mirror?-168:168,d=80,rise=270;
  const point=(u:number,v:number)=>({x:260+c*w*u-s*d*v,y:245+sine*(s*w*u+c*d*v)});
  const q=[point(0,0),point(1,0),point(1,1),point(0,1)];
  const vertices:{u:number;v:number;z:number}[]=[],colors=new Set<string>();
  const record=({x,y}:Point,z:number)=>{
    const a=x-260,b=(y+z-245)/sine;
    vertices.push({u:(a*c+b*s)/w,v:(b*c-a*s)/d,z:z/100});
  };
  const mesh=loungeRenderer({width:540,height:490,rise,sine,unit:100/rise,detail,blue,stone:[245,227,209],
    quadAt:([a,b,,d],u,v)=>({x:a.x+(b.x-a.x)*u+(d.x-a.x)*v,y:a.y+(b.y-a.y)*u+(d.y-a.y)*v}),
    panel:(ring,base,top,color,lid)=>{
      colors.add(String(color));colors.add(String(lid));
      for(const p of ring)for(const h of [base,top])record({x:p.x,y:p.y-h*rise},h*rise);
    },
    face:(ring,color)=>{
      colors.add(String(color));
      for(const p of ring)record(p,p.z);
    },
  });
  const peak=()=>vertices.reduce((a,b)=>a.z>=b.z?a:b);
  return {mesh,q,vertices,peak,colors};
}

const types=['diningSquare','diningRect','diningRound','diningChair','deckSeat','deckChair','paddedSeat','roundStand'];
describe('measured lounge furniture',()=>{
  it('keeps projected vertices inside the symbol at low and high tilt, including reflected returns',()=>{
    for(const mirror of [true,false])for(const sine of [.23,.96]){
      const {mesh,q,vertices}=scene(.69,sine,mirror);
      for(const kind of types)expect(mesh.loungeFitting(kind,q)).toBe(true);
      mesh.livingPiece(q,'sofas','main');mesh.livingPiece(q,'sofas','side');
      mesh.livingPiece(q,'armchairs');mesh.livingPiece(q,'lowTables');
      mesh.lounger(q);mesh.diningTable(q);mesh.roundTable(q);
      mesh.patioPiece(q,true,true);mesh.patioPiece(q,true);mesh.patioPiece(q,false);
      expect(vertices.length).toBeGreaterThan(500);
      expect(vertices.every(({u,v,z})=>u>=-1e-8&&v>=-1e-8&&u<=1+1e-8&&v<=1+1e-8&&z>=0&&z<1)).toBe(true);
    }
  });
  it('keeps each high back on the edge specified by its symbol',()=>{
    for(const kind of ['diningChair','deckSeat','deckChair','paddedSeat']){
      const {mesh,q,peak}=scene(1.75,.8,true);
      mesh.loungeFitting(kind,q);
      expect(peak().v).toBeGreaterThan(.65);
    }
    const living=scene(),terrace=scene(),patio=scene();
    living.mesh.livingPiece(living.q,'sofas');
    terrace.mesh.lounger(terrace.q);patio.mesh.patioPiece(patio.q,true);
    expect(living.peak().v).toBeLessThan(.35);
    expect(terrace.peak().u).toBeLessThan(.35);
    expect(patio.peak().u).toBeLessThan(.35);
  });
  it('keeps the dining surface at the same height in motion and in both palettes',()=>{
    for(const kind of ['diningSquare','diningRect','diningRound']){
      const regular=scene(),plan=scene(0,.6,false,true,true),moving=scene(0,.6,false,false);
      for(const item of [regular,plan,moving]){
        item.mesh.loungeFitting(kind,item.q);
        expect(item.peak().z).toBeCloseTo(.75);
      }
      expect(plan.vertices).toEqual(regular.vertices);
      expect(plan.colors).not.toEqual(regular.colors);
      expect(moving.vertices.length).toBeLessThan(regular.vertices.length);
    }
  });
  it('aligns the five slats between the foot and raised edge of a deck chair',()=>{
    const {mesh,q,vertices,peak}=scene(.73,.48,true);
    mesh.loungeFitting('deckChair',q);
    const ends=(v:number,z:number)=>new Set(vertices
      .filter(p=>Math.abs(p.v-v)<1e-6&&Math.abs(p.z-z)<1e-6).map(p=>p.u.toFixed(5)));
    const back=ends(peak().v,peak().z);
    expect(back.size).toBe(10);
    expect(ends(.012,.392)).toEqual(back);
  });
  it('skips invalid or invisible footprints and leaves unrelated fittings to their own renderer',()=>{
    const {mesh,q,vertices}=scene();
    expect(mesh.loungeFitting('chair',q)).toBe(false);
    mesh.livingPiece([q[0],q[0],q[2],q[3]],'sofas');
    mesh.loungeFitting('deckSeat',[]);
    mesh.patioPiece([{x:NaN,y:4},...q.slice(1)],true);
    mesh.roundTable(q.map(p=>({...p,x:p.x-1000})));
    expect(vertices).toHaveLength(0);
  });
  it('clips the rug binding and weave to the measured floor polygon and restores the canvas',()=>{
    const events:string[]=[];
    const ctx={save:()=>events.push('save'),restore:()=>events.push('restore'),clip:()=>events.push('clip'),
      beginPath(){},closePath(){},lineTo(){},moveTo(){},fill:()=>events.push('fill'),
      stroke:()=>events.push('stroke'),createLinearGradient:()=>({addColorStop(){}})} as unknown as CanvasRenderingContext2D;
    paintRug(ctx,[],false,true);
    expect(events).toHaveLength(0);
    paintRug(ctx,scene(.42,.7,true).q,false,true);
    expect(events.slice(0,3)).toEqual(['save','clip','fill']);
    expect(events[events.length-1]).toBe('restore');
    expect(events.filter(s=>s==='stroke').length).toBeGreaterThan(5);
  });
});

it('fits padded terrace recliners and a stone insert within their plan symbols',()=>{
  for(const mirror of [false,true]){
    const a=scene(.72,.46,mirror),b=scene(-1.9,.8,mirror);
    a.mesh.loungeFitting('deckChair',a.q,true);
    b.mesh.patioPiece(b.q,false,false,true);
    expect(a.peak().v).toBeGreaterThan(.7);
    expect(a.peak().z).toBeCloseTo(.829,2);
    expect(b.peak().z).toBeCloseTo(.448);
    for(const {vertices} of [a,b])
      expect(vertices.every(({u,v,z})=>u>=-1e-8&&v>=-1e-8&&u<=1+1e-8&&v<=1+1e-8&&z>=0&&z<1)).toBe(true);
  }
});

it('keeps the standing light, table lamp and seating within separate symbols',()=>{
  for(const kind of ['seat','round','pebble','end','bench','tableLamp','standingLamp'] as const){
    for(const mirror of [false,true]){
      const {mesh,vertices,q,peak}=scene(-.94,.52,mirror);
      mesh.sittingPiece(q,kind);
      expect(vertices.length).toBeGreaterThan(10);
      expect(vertices.every(({u,v,z})=>u>=-1e-8&&v>=-1e-8&&u<=1+1e-8&&v<=1+1e-8&&z>=0&&z<=1.4)).toBe(true);
      if(kind==='seat')expect(peak().v).toBeLessThan(.25);
      if(kind==='tableLamp')expect(Math.min(...vertices.map(v=>v.z))).toBeCloseTo(.528);
      if(kind==='standingLamp')expect(peak().z).toBeCloseTo(1.39);
    }
  }
});
