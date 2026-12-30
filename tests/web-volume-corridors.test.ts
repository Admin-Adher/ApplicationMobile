import {describe,it,expect} from 'vitest';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import {restoreCorridors} from '../vercel-app/app/web/plan-reserve-workspace/volume-corridors';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function suite(angle=0,mode='clear'){
  const width=2000,height=480,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const at=(x:number,y:number)=>({x:(400.5+c*x-s*y)*100/width,y:(200.5+s*x+c*y)*100/height});
  const rect=(x:number,y:number,w:number,h:number)=>[at(x,y),at(x+w,y),at(x+w,y+h),at(x,y+h)];
  const wall={a:at(0,0),b:at(97,0)};
  const left={a:at(0,0),b:at(0,86)},right={a:at(28,0),b:at(28,85)};
  for(let i=250;i<550;i++)for(let j=50;j<350;j++){
    const x=(i-400)*c+(j-200)*s,y=(j-200)*c-(i-400)*s;
    const jamb=y>0&&y<86&&((mode!=='missing'&&Math.abs(x)<1.55)||Math.abs(x-28)<1.55);
    const thick=x>28&&x<97&&Math.abs(y)<2.6;
    const stop=x>=0&&x<=28&&(mode==='partition'?Math.abs(y)<2.6:mode==='thin'?y>=0&&y<2:Math.abs(y)<.6);
    if(jamb||thick||stop)pixels[j*width+i]=0xff090909;
  }
  const level:VolumeLevel={id:'a',label:'L',width,height,pins:[],structuralWalls:[wall,left,right],
    footprints:[rect(-34,-106,153,212)],beds:[rect(52,-80,32,34)],basins:[rect(66,39,12,17)],
    rooms:[{id:'room',kind:'room',label:'A',...at(50,-28),polygon:rect(-9,-97,98,97)},
      {id:'hall',kind:'room',label:'B',...at(12,48),candidate:true,polygon:rect(0,0,28,86)}]};
  return {sheet:{width,height,pixels},level,rect,wall,left,right};
}
describe('Interior bedroom approaches',()=>{
  it.each([0,.31,Math.PI/2,Math.PI])('trims only the supported sill and preserves the returns at %s',angle=>{
    const {sheet,level,left,right}=suite(angle);
    for(const reverse of [false,true]){
      if(reverse)level.structuralWalls=level.structuralWalls!.map(({a,b})=>({a:b,b:a}));
      const before=structuredClone(level);
      const {walls,gaps}=restoreCorridors(sheet,level);
      expect(gaps).toHaveLength(1);
      expect(walls.slice(1)).toEqual(before.structuralWalls!.slice(1));
      expect((reverse?gaps[0].b:gaps[0].a).x).toBeCloseTo(left.a.x);
      expect((reverse?walls[0].b:walls[0].a).x).toBeCloseTo(right.a.x);
      expect(restoreCorridors(sheet,{...level,structuralWalls:walls}).gaps).toEqual([]);
      expect(level).toEqual(before);
    }
  });
  it('uses local geometry when a linked label hides a vestibule, without reintroducing a room or a rejected contour',()=>{
    const {sheet,level}=suite();
    const visible={...level,rooms:level.rooms.slice(0,1)};
    const {level:out}=auditVolume(sheet,visible,{accessRooms:level.rooms});
    expect(out.halls).toHaveLength(1);
    expect(out.rooms).toBe(visible.rooms);
    expect(out.pins).toBe(visible.pins);
    expect(auditVolume(sheet,visible,{accessRooms:visible.rooms}).level.halls).toBeUndefined();
    expect(auditVolume(sheet,visible,{accessRooms:level.rooms,watch:['door']}).level.halls).toBeUndefined();
    expect(auditVolume(sheet,visible,{accessRooms:level.rooms,conservative:true}).level.halls).toBeUndefined();
  });
  it.each(['partition','thin','missing'])('retains the original trace with %s evidence',mode=>{
    const {sheet,level}=suite(0,mode);
    expect(restoreCorridors(sheet,level).walls).toBe(level.structuralWalls);
  });
  it('protects adjacent rooms, confirmed zones, facades, voids, fixtures, stairs and existing openings',()=>{
    const {sheet,level,rect,wall}=suite();
    const [room,hall]=level.rooms;
    const unsafe:Partial<VolumeLevel>[]=[
      {rooms:[room,{...hall,confirmed:true}]},{rooms:[room,{...hall,candidate:undefined}]},
      {rooms:[room]},{beds:[]},{basins:[]},{beds:[...level.beds!,rect(48,17,27,42)]},
      {footprints:[rect(-30,-90,150,90)]},{footprints:[...level.footprints!,rect(9,-1,.2,3)]},
      {stairs:[rect(10,-1,12,2)]},{sliders:[wall]},{doors:[wall]},{passages:[wall]},
      {footprints:[]},{rooms:[room,{...hall,polygon:rect(-16,0,75,90)}]}
    ];
    for(const patch of unsafe)expect(restoreCorridors(sheet,{...level,...patch}).gaps).toEqual([]);
  });
});
