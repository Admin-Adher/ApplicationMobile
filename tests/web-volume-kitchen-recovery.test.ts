import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {traceOutdoor} from '../vercel-app/app/web/plan-reserve-workspace/volume-outdoor';
import {recoverShapes} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-recovery';
import {shapeMatcher,shapeSignature} from '../vercel-app/app/web/plan-reserve-workspace/volume-shape-signatures';

const box=(x:number,y:number,r:number,b:number)=>[{x,y},{x:r,y},{x:r,y:b},{x,y:b}];
const enabled=new Set(['islands']);
const allow=()=>true;

function island(offset=0,sink=true){
  const width=400,height=320,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const level:VolumeLevel={id:'local',label:'',pins:[],width,height,
    rooms:[{id:'room',label:'',kind:'room',x:50,y:50,polygon:box(8,8,92,92)}],
    structuralWalls:[{a:{x:8,y:8},b:{x:92,y:8}}],footprints:[box(2,2,98,98)]};
  for(let y=110;y<210;y++)for(let x=95;x<305;x++){
    const u=(x+.5-200-offset)/22,v=(y+.5-160)/22;
    const edge=(x:number,y:number,w:number,h:number)=>Math.abs(Math.max(Math.abs(x)-w,Math.abs(y)-h))<.037;
    const hatch=Math.abs(u)<2.38&&Math.abs(v-.3)<.66&&Math.abs((u+v)*4-Math.round((u+v)*4))<.135;
    const seat=[1.22,1.87].some(d=>edge(u+d,Math.abs(v-.3)-.93,.23,.19));
    let grey=hatch||seat||edge(u,v-.3,2.38,.66)?230:255;
    if(Math.abs(u)<.5&&Math.abs(v)<.29)grey=184;
    const dx=Math.abs(u-1.77);
    if(dx<.54&&Math.abs(v)<.32){
      grey=sink&&(edge(dx,v,.49,.27)||dx<.04||Math.hypot(dx-.24,v)<.087)?145:255;
    }
    pixels[y*width+x]=0xff000000|grey*65793;
  }
  return {sheet:{width,height,pixels},level};
}

describe('Kitchen recovery from the current sheet',()=>{
  it('confirms the whole island from the original ink, never from a previous location',()=>{
    const source=island(-42),{sheet,level}=island(32);
    expect(traceOutdoor(sheet,[],[],level.footprints).kitchens).toBeUndefined();
    const [reference]=recoverShapes(source.sheet,source.level,source.level.rooms,allow,enabled).added;
    const values=shapeSignature(source.sheet,reference.quad)!;
    const model=shapeMatcher([{kind:'islands',values}]);
    const before=sheet.pixels.slice();
    const result=recoverShapes(sheet,level,level.rooms,(kind,q)=>model.matches(kind,shapeSignature(sheet,q)),model.enabled);
    expect(result.added).toHaveLength(1);
    const [item]=result.added;
    if(item.kind!=='islands')throw Error('Missing island');
    expect(item.kitchen.top).toBe(item.quad);
    expect(item.quad[0].x-reference.quad[0].x).toBeCloseTo(18.5);
    expect(item.kitchen.hob).toHaveLength(4);
    expect(item.kitchen.sink).toHaveLength(4);
    expect(item.kitchen.seats).toHaveLength(4);
    expect(result.level.kitchens?.[0]).toBe(item.kitchen);
    expect(sheet.pixels.every((p,i)=>p===before[i])).toBe(true);
    expect(level.kitchens).toBeUndefined();
    expect(recoverShapes(sheet,result.level,level.rooms,allow,enabled).level).toBe(result.level);
  });

  it('requires an island match, a measured sink and a clean review',()=>{
    const {sheet,level}=island();
    expect(recoverShapes(sheet,level,level.rooms,()=>false,enabled).level).toBe(level);
    expect(recoverShapes(sheet,level,level.rooms,allow,new Set(['cooktops'])).level).toBe(level);
    expect(recoverShapes(island(0,false).sheet,level,level.rooms,allow,enabled).level).toBe(level);
    const flagged={...level,quality:{report:{checked:4,repaired:0,remaining:1,issues:[]}}};
    expect(recoverShapes(sheet,flagged,level.rooms,allow,enabled).level).toBe(flagged);
  });

  it('reserves the worktop and stools even during bed or sanitary recovery',()=>{
    const width=360,height=360,pixels=new Uint32Array(width*height).fill(0xffffffff);
    const put=(x:number,y:number)=>{pixels[y*width+x]=0xffe7e7e7;};
    const border=(l:number,t:number,r:number,b:number)=>{
      for(let x=l;x<=r;x++){put(x,t);put(x,b);}
      for(let y=t;y<=b;y++){put(l,y);put(r,y);}
    };
    border(140,130,189,170);border(142,133,152,148);border(142,151,152,166);
    for(let i=0;i<=40;i++)put(153+Math.round(9*i/40),130+i);
    for(let i=64;i<114;i++)for(let j=44;j<91;j++){
      const u=Math.abs(i-90),v=Math.abs(j-67);
      const arc=(a:number)=>Math.hypot(Math.max(0,u-a),v);
      if(Math.abs(arc(6)-4)<=.8||Math.abs(arc(10)-8)<=1.1||u+v===0)pixels[j*width+i]=0xff939393;
    }
    const sheet={width,height,pixels},level={...island().level,width,height};
    for(const kind of ['beds','baths']){
      const selected=new Set([kind]);
      expect(recoverShapes(sheet,level,level.rooms,allow,selected).added).toHaveLength(1);
      const cut=kind==='beds'?box(46,45,48,47):box(24,18,26,19),clear=box(61,44,74,49);
      for(const [top,chair] of [[cut,clear],[clear,cut]]){
        const current={...level,kitchens:[{top,sink:top,seats:[chair]}]};
        expect(recoverShapes(sheet,current,current.rooms,allow,selected).level).toBe(current);
      }
    }
  });

  it('rejects a collision or uncertain room even for just one stool',()=>{
    const {sheet,level}=island();
    const stool=box(39,45,40,46);
    const seatRoom={...level.rooms[0],id:'secondary',polygon:stool};
    const changes:Partial<VolumeLevel>[]=[
      {rooms:[...level.rooms,seatRoom]},{rooms:[{...level.rooms[0],polygon:box(20,47,80,80)}]},
      {footprints:[...level.footprints!,stool]},{doors:[{a:stool[0],b:stool[1]}]},
      {beds:[stool]},{insetCounters:[stool]},{squareTables:[stool]},{stairs:[box(48,49,49,50)]},
      {chairs:Array(161).fill(box(10,12,11,13))},
    ];
    for(const patch of changes){
      const current={...level,...patch};
      expect(recoverShapes(sheet,current,current.rooms,allow,enabled).level).toBe(current);
    }
    level.chairs=Array(160).fill(box(10,12,11,13));
    expect(recoverShapes(sheet,level,level.rooms,allow,enabled).added).toHaveLength(1);
  });
});
