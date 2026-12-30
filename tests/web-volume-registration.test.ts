import {describe, expect, it} from 'vitest';
import { combineLevels, legacyPlanRef, type SheetGeometry } from '../vercel-app/app/web/plan-reserve-workspace/volume-source';
import {traceVolumeWalls} from '../vercel-app/app/web/plan-reserve-workspace/volume-walls';

const marks=[
  {x:15,y:12,label:'1'},{x:39,y:12,label:'2'},{x:65,y:12,label:'3'},{x:85,y:12,label:'4'},
  {x:6,y:18,label:'A'},{x:6,y:40,label:'B'},{x:6,y:62,label:'C'},{x:6,y:83,label:'D'}
];
const ground:SheetGeometry={assetId:'a',uncertain:false,axes:marks,level:{
  id:'a', label:'RDC',width:2000,height:1000,rooms:[],pins:[],
  structuralWalls:[{a:{x:45,y:19},b:{x:45,y:43}}],
}};
const second:SheetGeometry={assetId:'b',uncertain:false,level:{
  ...ground.level,id:'b',label:'R+1',structuralWalls:[{a:{x:46,y:20},b:{x:46,y:48}}]},
  axes:marks.map(({x,y,label},i)=>({label,x:x+1+(i>=4?3:i===1?1:0),y:y-2+(i<4?5:i===5?1:0)}))};

describe('Cross-floor grid evidence',()=>{
  it('uses the axial coordinate when grid labels moved, with a matching long wall',()=>{
    const result=combineLevels(ground,second);
    expect(result).toHaveLength(2);
    expect(result[1].offset).toEqual({x:-1,y:2});
    expect(combineLevels(second,ground)[0].offset).toEqual({x:1,y:-2});
    expect(result[1].structuralWalls).toBe(second.level.structuralWalls);
    expect(result[0].structuralWalls).toBe(ground.level.structuralWalls);
  });
  it('refuses unmatched structure, duplicate outer labels, distorted spans and incompatible scales',()=>{
    const shifted={a:{x:50,y:10},b:{x:50,y:40}};
    for(const alternative of [
      {...second,level:{...second.level,structuralWalls:undefined}},
      {...second,level:{...second.level,structuralWalls:[shifted]}},
      {...second,axes:[...second.axes,second.axes[0]]},
      {...second,axes:second.axes.map((a,i)=>i===0?{...a,x:a.x+1}:a)},
      {...second,level:{...second.level,width:1500}},
    ])expect(combineLevels(ground,alternative)).toEqual([ground.level]);
  });
  it('only treats the original known registry format as an older companion reference',()=>{
    const good='https://buildtrack-files.example.workers.dev/test/floor.pdf';
    expect(legacyPlanRef(good)).toBe(true);
    for(const value of [good+'?token=example',good+'#a',good.replace('.dev/','.dev.invalid/'),
      good.replace('https','http'),good.replace('files.','files.bad.'),'blob:example'])expect(legacyPlanRef(value)).toBe(false);
  });
});

describe('Structural wall lines',()=>{
  const width=400,height=200;
  const frame=[{x:5,y:5},{x:94,y:5},{x:94,y:94},{x:5,y:94}];
  it('does not close a door, lift a thin gridline or draw the title block',()=>{
    const pixels=new Uint32Array(width*height).fill(0xffffffff);
    for(let i=12;i<185;i++){
      pixels[i*width+65]=0;
      pixels.fill(0,i*width+390,i*width+394);
      if(i<65||i>110)pixels.fill(0,i*width+102,i*width+106);
    }
    const walls=traceVolumeWalls({pixels,width,height},[frame]);
    expect(walls).toHaveLength(2);
    for(const wall of walls){
      expect(wall.a.x).toBeGreaterThan(25);
      expect(wall.b.x).toBeLessThan(27);
      expect(Math.min(wall.a.y,wall.b.y)>50||Math.max(wall.a.y,wall.b.y)<35).toBe(true);
    }
    expect(traceVolumeWalls({width,height,pixels},[])).toEqual([]);
    expect(traceVolumeWalls({width,height,pixels},[[{x:NaN,y:1},...frame]])).toEqual([]);
  });
  it('recognises a sustained diagonal without converting it into a box',()=>{
    const pixels=new Uint32Array(width*height).fill(0xffffffff);
    for(let i=0;i<120;i++) pixels.fill(0,(i+30)*width+i+68,(i+30)*width+i+73);
    const walls=traceVolumeWalls({pixels,width,height},[frame]);
    expect(walls.some(w=>Math.abs(w.a.x-w.b.x)>25 && Math.abs(w.a.y-w.b.y)>50)).toBe(true);
  });
});
