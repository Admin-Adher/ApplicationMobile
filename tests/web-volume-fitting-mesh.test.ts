import {describe,expect,it} from 'vitest';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';
import {fittingAtWall} from '../vercel-app/app/web/plan-reserve-workspace/volume-service-mesh';
import type {FittingKind} from '../vercel-app/app/web/plan-reserve-workspace/volume-fittings';

function sample(kind:FittingKind,yaw=0,detail=true,tilt=Math.PI/2){
  const loop=kind==='conveyor',scale=loop?40:98,side=320;
  const pixels=new Uint8ClampedArray(side*side*4);
  const rise=Math.max(.001,2.7*scale*Math.cos(tilt));
  const point=(u:number,v:number,z=0)=>{
    const a=scale*(u-(loop?2.5:.5)),b=scale*(v-(loop?1.5:.36));
    return {x:side/2+a*Math.cos(yaw)-b*Math.sin(yaw),
      y:side/2+(a*Math.sin(yaw)+b*Math.cos(yaw))*Math.sin(tilt)+rise*(.25-z/2.7)};
  };
  const rect=(u:number,v:number,x:number,y:number)=>[point(u,v),point(x,v),point(x,y),point(u,y)];
  const mesh=lightBuffer(side,side,pixels,rise,tilt,!detail,detail);
  mesh.fitting(kind,loop?[point(0,0),point(5,0),point(5,1),point(1,1),point(1,3),point(0,3)]:rect(0,0,1,.72));
  const read=(x:number,y:number,z=0,channel=3)=>{
    const p=point(x,y,z);
    return pixels[(Math.floor(p.x)+side*Math.floor(p.y))*4+channel];
  };
  return {read,pixels};
}

describe('Service equipment cutaway',()=>{
  it('keeps the sink lip inside the wall face without changing the source ring',()=>{
    const ring=[{x:1,y:0},{x:11,y:0},{x:11,y:4},{x:1,y:4}];
    const item={kind:'sink' as const,room:'storage',ring};
    const walls=[{a:{x:0,y:-1},b:{x:0,y:6}}];
    const fitted=fittingAtWall(item,walls,.5,4);
    expect(fitted.ring[0].x).toBe(2);
    expect(fitted.ring[2]).toEqual(ring[2]);
    expect(ring[0].x).toBe(1);
    expect(fittingAtWall({...item,kind:'worktop'},walls,.5,4).ring).toBe(ring);
  });
  it('keeps both rail runs, rounded ends and an empty inside corner through orbit',()=>{
    for(const angle of [0,45,90,135,180,270])for(const detail of [true,false]){
      const {read}=sample('conveyor',angle*Math.PI/180,detail);
      for(const [x,y] of [[2.3,.085],[2.3,.915],[.085,1.96],[.915,1.96],[4.915,.5],[.5,2.915]])
        expect(read(x,y)).toBe(255);
      for(const [x,y] of [[3,2],[4.9,.05],[.02,2.95],[2,.45]])expect(read(x,y)).toBe(0);
    }
  });
  it('places the desk at the back and the separate seat at the front',()=>{
    for(const angle of [0,72,180,252]){
      const {read}=sample('desk',angle*Math.PI/180);
      expect(read(.1,.2)).toBe(255);
      expect(read(.1,.58)).toBe(0);
      expect(read(.5,.58)).toBe(255);
      expect(read(.5,.417)).toBe(0);
    }
  });
  it('keeps the inside of a cart recessed and the drain flush with the floor',()=>{
    const cart=sample('cart').read;
    expect(cart(.5,.36,0,0)).toBeLessThan(cart(.03,.36,0,0));
    const grate=sample('drain',0,true,.12).read;
    expect(grate(.5,.36,0)).toBe(255);
    expect(grate(.5,.36,.15)).toBe(0);
  });
  it('supports a screen at worktop height without extending it to the floor',()=>{
    const screen=sample('monitor',0,true,.10).read,desk=sample('worktop',0,true,.10).read;
    expect(desk(.5,.36,.86)).toBe(255);
    expect(screen(.5,.36,.89)).toBe(255);
    expect(screen(.5,.36,1.2)).toBe(255);
    expect(screen(.5,.36,.70)).toBe(0);
  });
  it('distinguishes a circular top from the dining table envelope',()=>{
    for(const angle of [0,.5,1.3,2.4]){
      const table=sample('diningRound',angle);
      expect(table.read(.5,.36)).toBe(255);
      expect(table.read(.03,.03)).toBe(0);
      expect(sample('diningSquare',angle).read(.03,.03)).toBe(255);
    }
  });
  it('draws two separate recesses in a single continuous top',()=>{
    for(const angle of [0,.5,1.3,2.4]){
      const {read}=sample('vanityDouble',angle);
      expect(read(.5,.46)).toBe(255);
      for(const x of [.27,.77])expect(read(x,.46,0,0)).toBeLessThan(read(.5,.46,0,0));
      const shower=sample('shower',angle);
      expect(shower.read(.5,.36)).toBe(255);
      expect(shower.read(.12,.6)).toBe(0);
    }
  });
  for(const kind of ['bathTub','vanitySingle','vanityDouble','vanityRight','shower','bidetBowl','wcBowl','washBasin','stand','press','machine','sink','rack','chair','shirtPress','collarPress','formFinisher',
      'trouserFinisher','frontUnit','diningRound','diningRect','diningSquare','diningChair','deckSeat','deckChair',
      'paddedSeat','roundStand','bedStand'] as const){
    it('draws the '+kind+' during and after orbit',()=>{
      for(const detail of [false,true])expect(sample(kind,.68,detail,.9).pixels.includes(255)).toBe(true);
    });
  }
});
