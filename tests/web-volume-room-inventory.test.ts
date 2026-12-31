import {describe,expect,it} from 'vitest';
import {inventory} from '../vercel-app/app/web/plan-reserve-workspace/volume-room-inventory';
import {initialCamera,prepareVolumes,projectVolumes,type VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const rect=(x:number,y:number,w:number,h:number)=>[{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
const sheet:VolumeLevel={id:'a',label:'L',width:1000,height:1000,pins:[],footprints:[rect(1,1,98,98)],
  rooms:[10,50].map((x,i)=>({kind:'room',label:'Room '+i,id:String(i),polygon:rect(x,10,40,40),x:x+20,y:30})),
  structuralWalls:[{a:{x:50,y:10},b:{x:50,y:50}}],
  fittings:[{kind:'desk',room:'Room 1',ring:rect(70,20,7,5)}],
  tables:[rect(13,20,3,7),rect(35,21,3,7),rect(46,27,8,7),rect(16,60,8,7)]};
function view(yaw:number){
  return projectVolumes(prepareVolumes([sheet],sheet.id),{...initialCamera,yaw},920,640,sheet.id,false,false)[0];
}
describe('Furniture index',()=>{
  it('keeps focus indices and excludes a bisected footprint, independent of orbit',()=>{
    for(const yaw of [0,31,90,170]){
      const {items,unmatched}=inventory(view(yaw),sheet);
      expect(items.map(i=>[i.room,i.kind,i.index])).toEqual([['Room 1','fittings',0],
        ['Room 0','tables',0],['Room 0','tables',1],['','tables',2],['','tables',3]]);
      expect(unmatched).toEqual([]);
    }
  });
  it('requires two continuing partitions to associate a bathroom with a guest unit',()=>{
    const level={...sheet,rooms:sheet.rooms.map((r,i)=>({...r,label:'Guest room '+i})),
      structuralWalls:[10,50,90].map(x=>({a:{x,y:10},b:{x,y:80}})),
      tables:[],beds:[rect(14,20,10,10),rect(61,20,10,10)],baths:[rect(20,60,10,6)]};
    for(const yaw of [0,41,95]){
      const f=projectVolumes(prepareVolumes([level],level.id),{...initialCamera,yaw},920,640,level.id,false,false)[0];
      expect(inventory(f,level).items.find(x=>x.kind==='baths')?.annex).toBe(true);
      expect(inventory({...f,walls:[]},level).items.find(x=>x.kind==='baths')?.room).toBe('');
    }
  });
  it('does not label furniture from a guessed room and does not report a ceiling as bare',()=>{
    const model=view(0);
    expect(inventory(model,{rooms:sheet.rooms.map(r=>({...r,candidate:true}))}).items[1].room).toBe('');
    expect(inventory(model,{...sheet,purpose:'ceiling'})).toEqual({items:[],unmatched:[]});
    expect(inventory({...model,fittings:[]},sheet).unmatched).toEqual(['Room 1']);
  });
});

it('retains the owner of a set beyond a clipped bedroom label only with matching indices',()=>{
  const level:VolumeLevel={...sheet,rooms:[{...sheet.rooms[0],label:'Bedroom'}],
    bedroomOwners:{beds:['0'],nightstands:[],consoles:[]},beds:[rect(42,19,17,14)]};
  for(const yaw of [0,76,151]){
    const f=projectVolumes(prepareVolumes([level],level.id),{...initialCamera,yaw},920,640,level.id,false,false)[0];
    const bed=(s:VolumeLevel)=>inventory(f,s).items.find(x=>x.kind==='beds')?.room;
    expect(bed(level)).toBe('Bedroom');
    expect(bed({...level,bedroomOwners:undefined})).toBe('');
    expect(bed({...level,bedroomOwners:{beds:['0','0'],nightstands:[],consoles:[]}})).toBe('');
  }
});
