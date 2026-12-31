import {describe,expect,it} from 'vitest';
import {traceOutdoor} from '../vercel-app/app/web/plan-reserve-workspace/volume-outdoor';
import {recoverKitchenFloor} from '../vercel-app/app/web/plan-reserve-workspace/volume-kitchen';
import {prepareVolumes,projectVolumes,initialCamera} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

const box=(l:number,t:number,r:number,b:number)=>[{x:l,y:t},{x:r,y:t},{x:r,y:b},{x:l,y:b}];
const slab=box(0,0,100,100);
type Change='blank'|'no sink'|'no divider'|'no hatch'|'no seats'|'no hob'|'incomplete';
function drawing(angle=0,sign=1,change?:Change){
  const width=500,height=400,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle),unit=22;
  for(let y=90;y<310;y++)for(let x=140;x<360;x++){
    const u=((x+.5-250)*c+(y+.5-200)*s)/unit*sign;
    const v=((y+.5-200)*c-(x+.5-250)*s)/unit;
    const rim=(a:number,b:number,w:number,h:number)=>Math.abs(Math.max(Math.abs(u-a)-w,Math.abs(v-b)-h))<.037;
    let mark=rim(0,.3,2.38,.66);
    if(change!=='no hatch'&&Math.abs(u)<2.38&&Math.abs(v-.3)<.66&&Math.abs((u+v)*4-Math.round((u+v)*4))<.135)mark=true;
    if(change!=='no hob'&&Math.abs(u)<.5&&Math.abs(v)<.29)mark=true;
    if(Math.abs(u-1.77)<.54&&Math.abs(v)<.32){
      mark=change!=='no sink'&&(rim(1.77,0,.49,.27)||(change!=='no divider'&&Math.abs(u-1.77)<.04)||
        Math.hypot(Math.abs(u-1.77)-.24,v)<.087);
    }
    if(change!=='no seats')for(const d of [1,-1])for(const offset of [1.22,1.87]){
      if(change==='incomplete'&&d===1&&offset>1.3)continue;
      if(rim(-offset,.3+d*.93,.23,.19))mark=true;
    }
    if(mark&&change!=='blank')pixels[y*width+x]=0xff000000;
  }
  return {width,height,pixels};
}
const find=(angle=0,sign=1,change?:Change)=>traceOutdoor(drawing(angle,sign,change),[],[],[slab]).kitchens??[];

describe('kitchen islands and counter seating',()=>{
  it('distinguishes seating, cooking and washing on mirrored and rotated drawings',()=>{
    for(const angle of [0,.15,Math.PI/2])for(const sign of [-1,1]){
      const group=find(angle,sign);
      expect(group).toHaveLength(1);
      expect(group[0].seats).toHaveLength(4);
      expect(group[0].hob).toHaveLength(4);
      expect(group[0].sink).toHaveLength(4);
      const dx=group[0].sink[0].x-50,dy=group[0].sink[0].y-50;
      expect((dx*Math.cos(angle)+dy*Math.sin(angle))*sign).toBeGreaterThan(0);
    }
  });
  it('keeps only printed seats and does not infer a hob from the counter',()=>{
    expect(find(0,1,'incomplete')[0].seats).toHaveLength(3);
    expect(find(0,1,'no seats')[0].seats).toHaveLength(0);
    expect(find(0,1,'no hob')).toHaveLength(1);
    expect(find(0,1,'no hob')[0].hob).toBeUndefined();
  });
  it('rejects isolated hobs, outlines without a divider and missing hatches',()=>{
    for(const change of ['blank','no sink','no divider','no hatch'] as const)expect(find(0,1,change)).toHaveLength(0);
    expect(traceOutdoor(drawing(),[],[],[slab,box(45,45,55,55)]).kitchens).toBeUndefined();
  });
  it('requires both printed uses and physical evidence before recovering a room',()=>{
    const rings=[slab,box(34,34,66,66)];
    for(const names of [['Cocina','Sala'],['Cuisine','Salon'],['Kitchen','Living room']]){
      const labels=names.map((label,i)=>({label,x:40+i*20,y:60}));
      expect(recoverKitchenFloor(drawing(),rings,labels)).toHaveLength(1);
      expect(recoverKitchenFloor(drawing(),rings,labels.slice(0,1))).toBe(rings);
      expect(recoverKitchenFloor(drawing(0,1,'no sink'),rings,labels)).toBe(rings);
      expect(recoverKitchenFloor(drawing(),rings,[...labels,{x:51,y:51,label:'Patio'}])).toBe(rings);
    }
  });
  it('keeps fixture geometry grouped through projection and inspection',()=>{
    const kitchens=find();
    const floors=prepareVolumes([{id:'a',label:'',width:500,height:400,rooms:[],pins:[],structuralWalls:[],footprints:[slab],kitchens}],'a');
    const [scene]=projectVolumes(floors,initialCamera,600,400,'a',false,false,{id:'a',kind:'islands',index:0});
    expect(scene.islands).toHaveLength(1);
    expect(scene.kitchens[0].seats).toHaveLength(4);
    expect(scene.tables).toHaveLength(0);
    expect(scene.chairs).toHaveLength(0);
  });
});
