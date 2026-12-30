import {describe,expect,it} from 'vitest';
import {bathSurrounds} from '../vercel-app/app/web/plan-reserve-workspace/volume-bath-surrounds';
import {lightBuffer} from '../vercel-app/app/web/plan-reserve-workspace/volume-light';
import {initialCamera,insideRoom,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function drawing(angle=0,mirror=1,ink:'hatched'|'plain'|'solid'='hatched'){
  const width=2000,height=320,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(350.5+c*x-s*y*mirror)*100/width,y:(150.5+s*x+c*y*mirror)*100/height});
  const local=(p:ReturnType<typeof point>)=>{
    const x=p.x*width/100-350.5,y=p.y*height/100-150.5;
    return {x:x*c+y*s,y:(y*c-x*s)*mirror};
  };
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const rect=(x:number,y:number,u:number,v:number)=>[point(x,y),point(x,v),point(u,v),point(u,y)];
  const rear=line(-18,0,44,0),side=line(44,-10,44,32),trace=line(.5,-12,.5,21);
  const door=line(44,32,44,51),jamb=line(44,31,44,32);
  const tub=rect(4,4,36,18),top=rect(-16,0,0,66);
  const level:VolumeLevel={id:'sheet',label:'',width,height,pins:[],rooms:[],
    footprints:[rect(-60,-45,72,93)],structuralWalls:[rear,side,trace],doors:[door],jambs:[jamb],
    insetCounters:[top],basins:[rect(-12,28,-4,40),rect(-12,48,-4,60)],baths:[tub]};
  // Sample the drawing at pixel centres. The ceramic well interrupts
  // the hatch, while the two adjacent horizontal surfaces share it.
  for(let i=-85;i<=85;i++)for(let j=-85;j<=85;j++){
    const x=i*c+j*s,y=(j*c-i*s)*mirror;
    const backing=Math.abs(y)<2&&x>=-18&&x<=44;
    const end=Math.abs(x-44)<1.6&&y>=-10&&y<=32;
    const seam=Math.abs(x)<.75&&y>=0&&y<=66;
    const rim=x>=0&&x<=44&&Math.abs(y-22)<.75;
    const vanity=Math.abs(x+16)<.75&&y>=0&&y<=66||Math.abs(y-66)<.75&&x>=-16&&x<=0;
    const bath=x>4&&x<36&&y>4&&y<18;
    const lip=x>=3.5&&x<=36.5&&y>=3.5&&y<=18.5&&
      Math.min(Math.abs(x-4),Math.abs(x-36),Math.abs(y-4),Math.abs(y-18))<.7;
    const stripe=ink!=='plain'&&!bath&&x>=-16&&x<=44&&y>=0&&y<=22&&
      Math.abs(x+y-5*Math.round((x+y)/5))<.65;
    const partition=ink==='solid'&&Math.abs(x-.5)<2.6&&y>=-12&&y<=32;
    if(backing||end||seam||rim||vanity||lip||stripe||partition)pixels[(150+j)*width+350+i]=0xff111111;
  }
  return {sheet:{width,height,pixels},level,local,line,rect,rear,side,trace,tub};
}

describe('Bath surround adjacent to a double vanity',()=>{
  it.each([0,.31,-.54,Math.PI/2])('fits the printed rim and preserves the wall axes at %s radians',angle=>{
    for(const mirror of [1,-1]){
      const {sheet,level,local,rear,side,tub,trace}=drawing(angle,mirror);
      if(mirror<0)level.structuralWalls=[rear,side,{a:trace.b,b:trace.a}];
      const original=structuredClone(level);
      const {walls,surrounds}=bathSurrounds(sheet,level);
      expect(level).toEqual(original);
      expect(surrounds).toHaveLength(1);
      const [ring]=surrounds;
      expect(ring).toHaveLength(4);
      expect(tub.every(p=>insideRoom(p,ring))).toBe(true);
      const corners=ring.map(local);
      for(const x of [0,44])for(const y of [0,22]){
        expect(corners.some(p=>Math.abs(p.x-x)<1e-5&&Math.abs(p.y-y)<(y===0?1e-5:1))).toBe(true);
      }
      expect(walls).toHaveLength(3);
      expect(walls).toContainEqual(rear);
      expect(walls).toContainEqual(side);
      expect(walls.some(w=>[w.a,w.b].some(p=>p.x===original.jambs![0].b.x&&p.y===original.jambs![0].b.y))).toBe(true);
      const stub=walls.find(({a,b})=>[a,b].some(p=>Math.abs(local(p).y+12)<1e-6));
      expect(stub).toBeDefined();
      const [end,stop]=[local(stub!.a),local(stub!.b)].sort((a,b)=>a.y-b.y);
      expect(end.x).toBeCloseTo(.5,7);
      expect(end.y).toBeCloseTo(-12,7);
      expect(stop.x).toBeCloseTo(.5,7);
      expect(stop.y).toBeCloseTo(0,7);
    }
  });

  it('does not add a partition where the two surfaces already meet',()=>{
    const {sheet,level,rear,side}=drawing();
    const structuralWalls=[rear,side];
    const result=bathSurrounds(sheet,{...level,structuralWalls});
    expect(result.surrounds).toHaveLength(1);
    expect(result.walls).toEqual(structuralWalls);
    const installed={...level,structuralWalls,bathSurrounds:result.surrounds};
    expect(bathSurrounds(sheet,installed)).toEqual({walls:structuralWalls,surrounds:[]});
  });

  it.each(['plain','solid'] as const)('leaves a %s print untouched',ink=>{
    const {sheet,level}=drawing(0,1,ink);
    expect(bathSurrounds(sheet,level)).toEqual({walls:level.structuralWalls,surrounds:[]});
  });

  it('keeps through walls, protected openings, nearby fixtures and slab holes intact',()=>{
    const {sheet,level,line,rect,rear,side,trace}=drawing();
    const crossing=line(-5,9,47,9),cut=rect(38,6,42,16);
    for(const patch of [
      {structuralWalls:[rear,side,line(.5,-12,.5,39)]},
      {structuralWalls:[side,trace]},{structuralWalls:[rear,trace]},
      {doors:[crossing]},{passages:[crossing]},{jambs:[crossing]},
      {openings:[crossing]},{sliders:[crossing]},{posts:[crossing]},
      {toilets:[cut]},{footprints:[...level.footprints!,cut]},
      {insetCounters:[],basins:[]},{baths:[]},{basins:level.basins!.slice(0,1)},
      {baths:[rect(12,44,44,58)]},
    ]){
      const source={...level,...patch};
      const original=structuredClone(source);
      const result=bathSurrounds(sheet,source);
      expect(source).toEqual(original);
      expect(result.surrounds,Object.keys(patch).join(',')).toEqual([]);
      expect(result.walls).toEqual(original.structuralWalls);
    }
  });

  it('projects one surround and keeps the bath well visible in the rendered buffer',()=>{
    const {sheet,level}=drawing();
    const {walls,surrounds}=bathSurrounds(sheet,level);
    const fitted={...level,structuralWalls:walls,bathSurrounds:surrounds};
    expect(bathSurrounds(sheet,fitted)).toEqual({walls,surrounds:[]});
    const floors=prepareVolumes([fitted],level.id);
    for(const yaw of [-110,0,45])for(const elevation of [30,89.98]){
      const [floor]=projectVolumes(floors,{...initialCamera,yaw,elevation,zoom:3},512,420,level.id,false);
      expect(floor.bathSurrounds).toHaveLength(1);
      expect(floor.baths).toHaveLength(1);
      expect(floor.bathSurrounds[0][0]).toEqual(floor.insetCounters[0][3]);
    }
    const p=(x:number,y:number)=>({x,y});
    for(const reverse of [false,true]){
      const pixels=new Uint8ClampedArray(128*120*4);
      const mesh=lightBuffer(128,120,pixels,24,1.4,false,true);
      const deck=[p(10,30),p(118,30),p(118,98),p(10,98)];
      mesh.bathDeck(reverse?deck.reverse():deck);
      mesh.fixture([p(24,44),p(24,84),p(104,84),p(104,44)],'baths',undefined,false,false,true);
      const pixel=(x:number,y:number)=>Array.from(pixels.slice(4*(y*128+x),4*(y*128+x)+4));
      expect(pixel(64,58)).toEqual([175,196,202,255]);
      expect(pixel(15,35)).toEqual([226,215,196,255]);
      expect(pixel(64,19)[3]).toBe(0);
    }
  });

  it('keeps the vanity above the bath with matching stone fixed to the floor as the ceiling changes',()=>{
    const p=(x:number,y:number)=>({x,y});
    const render=(rise:number,shift:number,detail:boolean)=>{
      const pixels=new Uint8ClampedArray(220*200*4);
      const frame={origin:p(shift,0),axis:p(1,0)};
      const mesh=lightBuffer(220,200,pixels,rise,Math.PI/4,false,detail,135,frame);
      const deck=[p(92+shift,65),p(185+shift,65),p(185+shift,112),p(92+shift,112)];
      mesh.bathDeck(deck);
      mesh.vanity([p(22+shift,65),p(22+shift,174),p(92+shift,174),p(92+shift,65)],false,true,deck);
      return (x:number,y:number)=>Array.from(pixels.slice(4*(y*220+x+shift),4*(y*220+x+shift)+4));
    };
    const a=render(135,0,true),b=render(200,9,true),moving=render(135,0,false);
    // 50 px per vertical metre. The sink counter starts at y=25,
    // the bath surround at y=39, with a continuous vertical transition.
    expect(a(40,24)[3]).toBe(0);
    expect(a(40,25)[3]).toBe(255);
    expect(a(110,38)[3]).toBe(0);
    expect(a(110,39)[3]).toBe(255);
    const tones=new Set<number>();
    for(let x=45;x<=145;x++){
      const y=x<92?51:65;
      expect(a(x,y)).toEqual(b(x,y));
      expect(a(x,y)[3]).toBe(255);
      tones.add(a(x,y)[0]);
      expect(moving(x,y)).toEqual([226,215,196,255]);
    }
    expect(tones.size).toBeGreaterThan(5);
  });
});
