import {describe,expect,it} from 'vitest';
import {angledDeck} from '../vercel-app/app/web/plan-reserve-workspace/volume-angled-deck';
import {prepareVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(skip='',angle=.37,reverse=false){
  const width=1800,height=1230,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle),u=20;
  const point=(x:number,y:number)=>({x:(780+u*(x*c-y*s))*100/width,y:(560+u*(x*s+y*c))*100/height});
  const box=(x:number,y:number,m:number,n:number)=>[point(x,y),point(x+m,y),point(x+m,y+n),point(x,y+n)];
  const line=(x:number,y:number,m:number,n:number)=>({a:point(x,y),b:point(x+m,y+n)});
  const draw=(x:number,y:number,m:number,n:number)=>{
    for(let i=0;i<=500;i++){
      const p=point(x+i*m/500,y+i*n/500);
      pixels[Math.floor(p.y*height/100)*width+Math.floor(p.x*width/100)]=0xff000000;
    }
  };
  const frame=(x:number,y:number,m:number,n:number)=>{
    draw(x,y,m,0);draw(x,y+n,m,0);draw(x,y,0,n);draw(x+m,y,0,n);
  };
  frame(.3,3.6,7.45,2.4);
  if(skip!=='shelf')draw(6.45,3.6,0,2.4);
  if(skip!=='inlet')frame(.3,2.94,.6,.66);
  if(skip!=='front')draw(0,6.46,8.15,0);
  draw(0,7.10,8.15,0);
  for(const x of [4.5,6.11]){
    frame(x,.9,1,2);
    draw(x,1.45,1,0);
    if(skip!=='seam'||x<5)draw(x,1.7,1,0);
  }
  if(skip!=='table')frame(5.555,1.1,.5,.5);
  const level:VolumeLevel={id:'a',label:'',pins:[],rooms:[],width,height,
    footprints:[box(-.6,-4,20,12)],
    sliders:[{...reverse?line(8.15,0,-8.15,0):line(0,0,8.15,0),panels:5}],
    structuralWalls:[line(0,-2,0,9),line(8.15,-3,0,10),line(0,6.46,8.4,0),line(0,7.1,17,0)],
    tables:[box(1.1,1.1,1.4,1.4)],chairs:Array.from({length:6},(_,j)=>{
      const angle=Math.PI*j/3;
      return box(1.6+Math.cos(angle),1.6+Math.sin(angle),.4,.4);
    }),terracePools:[box(10,3,6,2)],poolShelves:[box(15,3,1,2)]};
  if(skip==='wall')level.structuralWalls!.push(line(3,-1,0,8));
  if(skip==='gap')level.footprints!.push(box(6,3,.8,1));
  if(skip==='occupied')level.loungers=[box(4.5,.9,1,2)];
  if(skip==='preexisting')level.terracePools!.push(box(.3,3.6,7.45,2.4));
  if(skip==='chairs')level.chairs!.pop();
  const run=(input=level)=>angledDeck({width,height,pixels},input);
  return {level,run,point,draw,line,box,frame};
}

function throughRoom(skip=''){
  const {level,run,point,draw,line,box,frame}=sample('',-.43);
  level.kitchens=[{top:box(2,-11.65,4.3,1.2),seats:[],sink:box(5,-11.5,.9,.5),hob:box(3.75,-11.5,.8,.5)}];
  const contour=[point(-.56,-14.3),point(.03,-14.3),point(.03,-13.7),point(1.5,-13.7),
    point(3,-13.7),point(4,-13.0),point(6,-13.15),point(8.05,-13.7),point(19,-13.7),point(19,8),point(-.55,8)];
  for(let i=0;i<30;i++){
    const y=-2.3-i*.4;
    contour.push(point(i===0?-.54:y< -11?-.22:.14,y));
    if(i===0)contour.push(point(.14,-2.25));
  }
  const gap=[point(8.05,-12.9),point(8.28,-12.9),point(8.71,-12.9),point(8.71,-11.4),
    point(8.71,-9.12),point(8.3,-9.12),point(8.05,-9.12),point(8.05,-11.3)];
  level.footprints=skip==='gap'?[contour]:[contour,gap];
  level.structuralWalls=[line(0,0,0,7),line(8.15,-3,0,10),line(0,6.46,8.4,0),line(0,7.1,17,0),
    line(0,-13.35,5.5,0),line(6.6,-13.35,5,0),line(0,-14.3,0,1.4),line(-.5,-2.25,0,4),line(8.95,-13.65,0,4.61)];
  if(skip==='wall')level.structuralWalls.push(line(.16,-6.5,0,4));
  if(skip==='cabinet')level.consoles=[box(-.3,-8.8,.6,1.8)];
  draw(0,-13.72,8.15,0);
  draw(0,-13.41,8.15,0);
  if(skip!=='track')draw(0,-13.19,8.15,0);
  draw(-.03,-14.18,0,1.3);
  draw(-.51,-14.12,0,8.22);draw(-.51,-4.95,0,2.7);
  draw(-.12,-12.82,.33,0);
  draw(.22,-12.75,0,3.8);draw(.22,-6.87,0,6.34);
  for(const y of [-8.88,-6.99,-5.90,-4.95,-4.5])draw(-.5,y,.72,0);
  draw(-.23,-4.32,0,3.75);draw(0,-.52,.22,0);draw(-.02,-.52,0,.4);
  draw(8.14,-13.17,.54,0);draw(8.72,-13.10,0,3.92);draw(8.95,-13.1,0,3.92);
  frame(8.06,-12.9,.64,3.76);frame(-.28,-8.81,.60,1.8);frame(-.14,-3.14,.36,1.04);
  if(skip!=='arc')for(let i=0;i<120;i++){
    const t=i*Math.PI/240;
    draw(.22-.95*Math.cos(t),-5.90+.95*Math.sin(t),.015,0);
  }
  return {level,run,point,box,line};
}

function tracedRoom(skip=''){
  const {level,run,point,box,line}=throughRoom();
  const [left,right,,,head,shared,...returns]=level.structuralWalls!;
  level.structuralWalls=[left,right,line(8.15,6.45,.25,0),line(8.15,7.1,8.85,0),
    line(7.78,6.51,.64,-.07),...returns,line(.19,-12.91,0,7.05),
    {...shared,a:point(7.97,-13.35)}];
  if(skip==='wall')level.structuralWalls.push(head);
  level.sliders!.push({...line(-.13,-13.28,8.1,0),panels:skip==='panels'?3:5});
  level.rails=[line(8.15,6.43,skip==='rail'?-7:-8.15,0),line(10,6,6,0)];
  level.terracePools!.unshift(box(.29,3.61,7.45,2.4));
  level.poolShelves!.unshift(box(skip==='shelf'?5.8:6.44,3.61,1.3,2.4));
  level.poolFittings=[box(.29,2.95,.60,.66)];
  if(skip==='basin')level.terracePools![0][1]=point(7,3.61);
  return {level,run,point};
}

describe('Dining terrace with a rotated pool',()=>{
  for(const angle of [.37,-.67,1.6])it('fits the stepped pool and two cushioned loungers at '+angle,()=>{
    const {level,run,point}=sample('',angle,angle<0),original=JSON.stringify(level),out=run();
    expect(out.terracePools).toHaveLength(2);
    expect(out.terracePools![0]).toBe(level.terracePools![0]);
    expect(out.poolShelves![1][0].x).toBeCloseTo(point(6.45,3.6).x,6);
    expect(out.poolFittings).toHaveLength(1);
    expect(out.decks).toHaveLength(1);
    expect(out.structuralWalls!.at(-1)!.a.y).toBeCloseTo(point(8.15,7.10).y,6);
    expect(out.structuralWalls!.at(-1)!.b.x).toBeCloseTo(point(17,7.10).x,6);
    expect(out.sliders).toBe(level.sliders);
    expect(out.footprints).toBe(level.footprints);
    expect(out.fittings?.map(t=>[t.kind,t.poolCushion])).toEqual([['deckChair',true],['deckChair',true]]);
    expect(out.coffeeTables).toHaveLength(1);
    const [floor]=prepareVolumes([out],out.id);
    expect(floor.fittings).toHaveLength(2);
    expect(floor.decks).toHaveLength(1);
    expect(floor.terracePools).toHaveLength(2);
    expect(run(out)).toBe(out);
    expect(JSON.stringify(level)).toBe(original);
  });
  for(const reason of ['shelf','front','wall','chairs','gap','preexisting'])it('leaves uncertain geometry intact for '+reason,()=>{
    const {run,level}=sample(reason);
    expect(run()).toBe(level);
  });
  it('requires independent evidence for the inlet, seats and table',()=>{
    expect(sample('inlet').run().poolFittings).toBeUndefined();
    for(const reason of ['seam','occupied'])expect(sample(reason).run().fittings).toBeUndefined();
    const out=sample('table').run();
    expect(out.coffeeTables).toBeUndefined();
    expect(out.fittings).toHaveLength(2);
  });
  it('restores a second track and the door between two separate recessed cabinets',()=>{
    const {level,run,point}=throughRoom(),out=run();
    expect(out.sliders?.map(q=>q.panels)).toEqual([5,5]);
    expect(out.doors).toHaveLength(1);
    expect(out.doors![0].a.x).toBeCloseTo(point(.17,-5.9).x,6);
    expect(out.doors![0].b.y).toBeCloseTo(point(.17,-4.95).y,6);
    expect(out.footprints).toHaveLength(1);
    expect(out.kitchens).toBe(level.kitchens);
    const [floor]=prepareVolumes([out],out.id);
    expect(floor.consoles).toHaveLength(2);
    expect(floor.bayCabinets).toHaveLength(1);
    expect(run(out)).toBe(out);
  });
  for(const skip of ['gap','wall','cabinet','track','arc'])it('preserves the unconfirmed side detail for '+skip,()=>{
    const {level,run}=throughRoom(skip),out=run();
    expect(out.sliders).toBe(level.sliders);
    expect(out.footprints).toBe(level.footprints);
    expect(out.doors).toBeUndefined();
    expect(out.decks).toHaveLength(1);
  });
  it('keeps already matched pools and realigns a detected kitchen track without duplicating it',()=>{
    const {level,run,point}=tracedRoom(),original=JSON.stringify(level),out=run();
    expect(out.terracePools).toBe(level.terracePools);
    expect(out.poolShelves).toBe(level.poolShelves);
    expect(out.poolFittings).toBe(level.poolFittings);
    expect(out.rails).toEqual(level.rails!.slice(1));
    expect(out.sliders).toHaveLength(2);
    expect(out.sliders![1].a.x).toBeCloseTo(point(0,-13.3).x,6);
    expect(out.sliders![1].b.y).toBeCloseTo(point(8.15,-13.3).y,6);
    const [floor]=prepareVolumes([out],out.id);
    expect(floor.fittings).toHaveLength(2);
    expect(floor.coffeeTables).toHaveLength(1);
    expect(floor.consoles).toHaveLength(2);
    expect(floor.bayCabinets).toHaveLength(1);
    expect(floor.doors).toHaveLength(1);
    expect(run(out)).toBe(out);
    expect(JSON.stringify(level)).toBe(original);
  });
  for(const skip of ['basin','shelf','rail'])it('avoids reusing a mismatched '+skip,()=>{
    const {level,run}=tracedRoom(skip);
    expect(run()).toBe(level);
  });
  for(const skip of ['wall','panels'])it('preserves other kitchen geometry for conflicting '+skip,()=>{
    const {level,run}=tracedRoom(skip),out=run();
    expect(out.sliders).toBe(level.sliders);
    expect(out.footprints).toBe(level.footprints);
    expect(out.fittings).toHaveLength(2);
  });
});
