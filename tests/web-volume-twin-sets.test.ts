import {describe,expect,it} from 'vitest';
import {twinSets} from '../vercel-app/app/web/plan-reserve-workspace/volume-twin-sets';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(turn=0,omit=''){
  const width=288,height=288,pixels=new Uint32Array(width*height).fill(0xffffffff);
  function point(x:number,y:number){
    for(let i=0;i<turn;i++)[x,y]=[width-1-y,x];
    return {x,y};
  }
  function at(u:number,v:number){
    const p=point(u,60+v);
    return {x:(p.x+.5)*100/width,y:(p.y+.5)*100/height};
  }
  const box=(x:number,y:number,r:number,b:number)=>[at(x,y),at(r,y),at(r,b),at(x,b)];
  function mark(x:number,y:number,color=0xffbdbdbd){
    const p=point(x,60+y);
    pixels[p.y*width+p.x]=color;
  }
  if(omit!=='wall')for(let u=35;u<=240;u++)mark(u,0,0xff000000);
  // Four independent longitudinal outlines and two dashed feet on a
  // twelve-pixel pitch. There are no side tables in the source.
  for(const left of [65,141]){
    if(omit==='second'&&left===141)continue;
    const right=left+(omit==='unequal'&&left===141?60:52);
    for(const u of [left,right]){
      if(omit==='side'&&u===right&&left===65)continue;
      for(let j=0;j<7;j++)for(let v=4;v<=10;v++)for(const d of [0,1]){
        mark(u+d,v+12*j,omit==='dark'?0xff111111:undefined);
        if(omit==='solid'&&j<6)mark(u+d,v+6+12*j);
      }
    }
    if(omit!=='foot'||left===65)for(let j=0;j<5;j++)for(let u=0;u<=6;u++){
      mark(left+u+12*j,81);mark(left+u+12*j,82);
    }
    if(omit==='filled')for(let u=left+2;u<right;u++)for(let v=10;v<75;v++)mark(u,v);
  }
  const level:VolumeLevel={id:'f',label:'L',width,height,pins:[],footprints:[box(12,-24,266,190)],
    structuralWalls:[{a:at(35,0),b:at(240,0)}],
    rooms:[{id:'room',kind:'room',label:'Bedroom',...at(110,52),polygon:box(41,15,230,141)}]};
  return {sheet:{width,height,pixels},level,at,box};
}

describe('Dashed pairs on a bedroom plan',()=>{
  it.each([0,1,2,3])('retains both beds with the back towards the measured wall after %d turns',turn=>{
    const {sheet,level}=sample(turn);
    const before=JSON.stringify(level);
    const sets=twinSets(sheet,level);
    expect(sets).toHaveLength(1);
    expect(sets[0].beds).toHaveLength(2);
    expect(sets[0].consoles??[]).toEqual([]);
    for(const [a,b,,d] of sets[0].beds){
      expect((b.x-a.x)*(d.y-a.y)-(b.y-a.y)*(d.x-a.x)).toBeGreaterThan(0);
      expect([d.y-a.y,a.x-d.x,a.y-d.y,d.x-a.x][turn]).toBeGreaterThan(0);
    }
    expect(JSON.stringify(level)).toBe(before);
  });

  it.each(['second','unequal','wall','side','solid','dark','foot','filled'])(
    'does not complete missing or inconsistent outlines (%s)',omit=>{
      const {sheet,level}=sample(0,omit);
      expect(twinSets(sheet,level)).toEqual([]);
    });

  it('rejects the pair on a disputed room, opening, occupied space or floor void',()=>{
    const {sheet,level,at,box}=sample(),r=level.rooms[0];
    const q=box(160,20,166,35);
    const changes:Partial<VolumeLevel>[]=[
      {rooms:[{...r,label:'Kitchen'}]},{rooms:[{...r,candidate:true}]},
      {rooms:[r,{...r,id:'b',label:'Bathroom',polygon:q}]},
      {purpose:'ceiling'},{structuralWalls:[]},{beds:[q]},{wardrobes:[q]},
      {doors:[{a:at(185,-5),b:at(185,110)}]},{footprints:[...level.footprints!,q]},
      {structuralWalls:[...level.structuralWalls!,{a:at(129,0),b:at(129,138)}]},
    ];
    for(const patch of changes)expect(twinSets(sheet,{...level,...patch})).toEqual([]);
  });
});

