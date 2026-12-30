import {describe,expect,it,vi} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {recoverShapes} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-recovery';
import {traceBeds} from '../vercel-app/app/web/plan-reserve-workspace/volume-furniture';
import {traceSanitary} from '../vercel-app/app/web/plan-reserve-workspace/volume-sanitary';

const enabled=new Set(['beds','basins','baths','toilets','bidets']);
const allow=()=>true;
function drawing(rotate=false){
  const width=360,height=360,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const point=(x:number,y:number)=>({x:(rotate?width-y:x)*100/width,y:(rotate?x:y)*100/height});
  const box=(x:number,y:number,u:number,v:number)=>[point(x,y),point(u,y),point(u,v),point(x,v)];
  const edge=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const put=(x:number,y:number,tone:number)=>{pixels[rotate?x*width+width-1-y:y*width+x]=0xff000000|tone*65793;};
  // Pale mattress, enclosed pillows and a diagonal fold.
  const rect=(x:number,y:number,u:number,v:number)=>{
    for(let i=x;i<=u;i++){put(i,y,231);put(i,v,231);}
    for(let i=y;i<=v;i++){put(x,i,231);put(u,i,231);}
  };
  rect(140,130,189,170);rect(142,133,152,148);rect(142,151,152,166);
  for(let i=0;i<=40;i++)put(153+Math.round(9*i/40),130+i,231);
  // Distinct printed bath rims, paired sinks, tank and pan.
  for(let y=45;y<142;y++)for(let x=45;x<130;x++){
    const a=Math.abs(x-90),b=Math.abs(y-67);
    const arc=(n:number)=>Math.hypot(Math.max(0,a-n),b);
    const tub=Math.abs(arc(6)-4)<=.8||Math.abs(arc(10)-8)<=1.1||a+b===0;
    const sink=[65,87].some(mid=>{
      const t=Math.abs(x-mid),s=Math.abs(y-100);
      return t<=6&&s<=4&&(t>=5||s>=2||t<=1);
    });
    const u=x-112,v=Math.abs(y-127.5);
    const pan=u<=5&&Math.abs(Math.hypot(Math.max(0,-u-1.5),v)-4)<.99;
    if(tub||sink||pan||(u>=4&&u<=5&&v<=4.5)||(u>=7&&u<=12&&v<=6))put(x,y,147);
  }
  const level:VolumeLevel={id:'local',label:'',pins:[],width,height,
    rooms:[{id:'room',label:'',kind:'room',...point(101,121),polygon:box(20,25,202,210)}],
    structuralWalls:[edge(20,25,202,25)],footprints:[box(10,10,214,214)],insetCounters:[box(55,89,99,110)]};
  return {sheet:{width,height,pixels},level,edge,box};
}

describe('Second reading of a currently open sheet',()=>{
  it.each([false,true])('measures faint strokes independently and only appends matched symbols, rotated=%s',rotate=>{
    const {sheet,level}=drawing(rotate),before=JSON.stringify(level),copy=sheet.pixels.slice();
    expect(traceBeds(sheet,level.rooms,level.footprints)).toEqual([]);
    expect(traceSanitary(sheet,level.footprints!)).toEqual({baths:[],toilets:[],basins:[],bidets:[]});
    const recovered=recoverShapes(sheet,level,level.rooms,allow,enabled);
    expect(recovered.added.map(i=>i.kind)).toEqual(['beds','baths','toilets','basins','basins']);
    expect(recovered.level.structuralWalls).toBe(level.structuralWalls);
    expect(recovered.level.insetCounters).toBe(level.insetCounters);
    expect(recovered.level.rooms).toBe(level.rooms);
    expect(sheet.pixels.every((p,i)=>p===copy[i])).toBe(true);
    expect(JSON.stringify(level)).toBe(before);
    const again=recoverShapes(sheet,recovered.level,level.rooms,allow,enabled);
    expect(again.level).toBe(recovered.level);
    expect(again.added).toEqual([]);
  });
  it('only asks for eligible kinds, rejects mismatches and needs the actual symbol',()=>{
    const {sheet,level}=drawing(),matches=vi.fn(()=>false);
    expect(recoverShapes(sheet,level,level.rooms,matches,new Set()).level).toBe(level);
    expect(matches).not.toHaveBeenCalled();
    const beds=new Set(['beds']);
    expect(recoverShapes(sheet,level,level.rooms,matches,beds).level).toBe(level);
    expect(matches).toHaveBeenCalledTimes(1);
    expect(matches).toHaveBeenCalledWith('beds',expect.any(Array));
    sheet.pixels.fill(0xffffffff);
    expect(recoverShapes(sheet,level,level.rooms,allow,enabled).level).toBe(level);
  });
  it('can recover the fold when faint grey shading joined the mattress interior to the ink',()=>{
    const {sheet,level}=drawing();
    const {width,pixels}=sheet;
    for(let i=0;i<pixels.length;i++){
      const x=i%width,y=Math.floor(i/width);
      const fabric=x>=140&&x<=189&&y>=130&&y<=170;
      const grey=pixels[i]!==0xffffffff?170:fabric?223:241;
      pixels[i]=0xff000000|grey*65793;
    }
    expect(traceBeds(sheet,level.rooms,level.footprints)).toEqual([]);
    expect(recoverShapes(sheet,level,level.rooms,allow,new Set(['beds'])).added).toHaveLength(1);
    pixels.fill(0xff777777);
    expect(recoverShapes(sheet,level,level.rooms,allow,enabled).level).toBe(level);
  });
  it('keeps an existing placement even when the new measurement differs by rounding error',()=>{
    const {sheet,level,box}=drawing();
    const beds=new Set(['beds']);
    const [found]=recoverShapes(sheet,level,level.rooms,allow,beds).added;
    const present=found.quad.map(p=>({x:p.x*(1-1e-14),y:p.y*(1-1e-14)}));
    level.beds=[present];
    expect(recoverShapes(sheet,level,level.rooms,allow,beds).level).toBe(level);
    level.beds=[box(25,150,45,190)];
    const next=recoverShapes(sheet,level,level.rooms,allow,beds);
    expect(next.level.beds).toHaveLength(2);
    expect(next.level.beds![0]).toBe(level.beds[0]);
  });
  it('does not place a sink without one existing counter that fully contains it',()=>{
    const {sheet,level,box}=drawing(),basins=new Set(['basins']);
    for(const insetCounters of [[],[box(62,95,89,105)],[...level.insetCounters!,...level.insetCounters!]]){
      expect(recoverShapes(sheet,{...level,insetCounters},level.rooms,allow,basins).added).toEqual([]);
    }
    const first=recoverShapes(sheet,level,level.rooms,(_kind,q)=>q[0].x<21,basins);
    expect(first.added).toHaveLength(1);
    const other=recoverShapes(sheet,first.level,level.rooms,allow,basins);
    expect(other.added).toHaveLength(1);
    expect(other.level.basins![0]).toBe(first.level.basins![0]);
  });
  it('checks segments, small enclosed obstacles, openings, holes and ambiguous rooms',()=>{
    const {sheet,level,edge,box}=drawing(),beds=new Set(['beds']);
    const blocked:Partial<VolumeLevel>[]=[
      {structuralWalls:[edge(125,155,200,155)]},{jambs:[edge(169,152,169,154)]},
      {slidingAccess:[edge(150,90,150,180)]},{doors:[edge(128,140,175,140)]},
      {stairs:[box(165,153,167,155)]},{wardrobes:[box(188,151,198,168)]},
      {footprints:[...level.footprints!,box(162,154,164,156)]},
      {rooms:[...level.rooms,...level.rooms]},{rooms:[{...level.rooms[0],reference:'other'}]},
      {rooms:[{...level.rooms[0],polygon:box(110,110,171,180)}]},
    ];
    for(const patch of blocked){
      const current={...level,...patch};
      expect(recoverShapes(sheet,current,current.rooms,allow,beds).level).toBe(current);
    }
  });
  it('abstains on unsupported rasters, over-budget data and outstanding review issues',()=>{
    const {sheet,level}=drawing(),matches=vi.fn(allow);
    for(const invalid of [{...sheet,width:120},{...sheet,height:0},{...sheet,width:2500}]){
      expect(recoverShapes(invalid,level,level.rooms,matches,enabled).level).toBe(level);
    }
    const changes:Partial<VolumeLevel>[]=[{footprints:[]},{structuralWalls:[]},
      {doors:Array(513).fill(level.structuralWalls![0])},{rooms:Array(513).fill(level.rooms[0])},
      {quality:{report:{checked:4,repaired:2,remaining:1,issues:[]}}}];
    for(const patch of changes){
      const current={...level,...patch};
      expect(recoverShapes(sheet,current,current.rooms,matches,enabled).level).toBe(current);
    }
    expect(matches).not.toHaveBeenCalled();
  });
});
