import {describe,expect,it} from 'vitest';
import {loungeGlazing} from '../vercel-app/app/web/plan-reserve-workspace/volume-lounge-glazing';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function sample(n=4,turn=false,reverse=false){
  const size=480,pitch=32,half=pitch*n/2;
  const pixels=new Uint32Array(size*size).fill(0xffffffff);
  const sheet={width:size,height:size,pixels};
  const point=(x:number,y:number)=>{
    const a=100*(x+234.5)/size,b=100*(y+195.5)/size;
    return turn?{x:100-b,y:a}:{x:a,y:b};
  };
  const rect=(x:number,y:number,w:number,h:number)=>[point(x,y),point(x+w,y),point(x+w,y+h),point(x,y+h)];
  const line=(x:number,y:number,u:number,v:number)=>({a:point(x,y),b:point(u,v)});
  const wall=line(-half-6,54,half+8,54);
  const level:VolumeLevel={id:'a',label:'',width:size,height:size,pins:[],rooms:[],
    footprints:[rect(-150,-130,305,295)],structuralWalls:[wall],
    lowTables:[rect(-16,-9,32,18)],sofas:[rect(-40,-39,78,17)]};
  function stroke(x:number,y:number,value=0){
    const p=point(x,y);
    pixels[Math.floor(p.y*size/100)*size+Math.floor(p.x*size/100)]=value;
  }
  for(const x of [-half,half])for(let y=31;y<=85;y++)stroke(x,y);
  function tracks(){
    for(let i=0;i<2*half;i++){
      const x=i-half,k=Math.floor(i/pitch);
      const depth=n===5?[0,1,2,2,1][reverse?4-k:k]:reverse?3-k:k;
      stroke(x,51);stroke(x,58);
      for(let y=52+depth;y<58;y++)stroke(x,y);
    }
  }
  function arrows(){
    for(let k=1;k<n-1;k++)for(let dx=-5;dx<=5;dx++)stroke(-half+pitch*(k+.5)+dx,49);
  }
  const get=()=>loungeGlazing(sheet,level,()=>true);
  return {sheet,level,stroke,tracks,arrows,wall,get,half,line,rect};
}

describe('measured tracks beside a seating group',()=>{
  it('distinguishes four moving leaves and a five-leaf stack in either page orientation',()=>{
    for(const n of [4,5])for(const turn of [true,false])for(const reverse of [true,false]){
      const {get,wall,level,tracks,arrows}=sample(n,turn,reverse);
      tracks();arrows();
      const cut=get();
      expect(cut?.sliders.map(s=>s.panels)).toEqual([n]);
      expect(cut?.walls).toEqual([{a:wall.a,b:cut!.sliders[0].a},{a:cut!.sliders[0].b,b:wall.b}]);
      expect(level.structuralWalls).toEqual([wall]);
    }
  });
  it('requires both rails, varying depth, two travel marks and both jambs',()=>{
    const {get,tracks,arrows,stroke,half}=sample();
    expect(get()).toBeUndefined();
    tracks();
    expect(get()).toBeUndefined();
    arrows();
    expect(get()).toBeDefined();
    for(let y=31;y<=85;y++)stroke(-half,y,0xffffffff);
    expect(get()).toBeUndefined();
    for(let y=31;y<=85;y++)stroke(-half,y);
    for(let x=-half;x<half;x++)for(let y=51;y<=58;y++)stroke(x,y);
    expect(get()).toBeUndefined();
    tracks();
    for(let x=-12;x<=12;x++)for(let y=51;y<=58;y++)stroke(x,y,0xffffffff);
    expect(get()).toBeUndefined();
  });
  it('leaves crossings, existing doors, voids and missing anchors untouched',()=>{
    const {get,sheet,level,tracks,arrows,line}=sample();
    tracks();arrows();
    expect(loungeGlazing(sheet,level,p=>p.x<45||p.x>53)).toBeUndefined();
    level.structuralWalls!.push(line(5,39,5,85));
    expect(get()).toBeUndefined();
    level.structuralWalls!.pop();
    level.doors=[line(-16,54,16,54)];
    expect(get()).toBeUndefined();
    level.doors=[];level.sofas=[];
    expect(get()).toBeUndefined();
  });
  it('checks the final audit, respecting a local veto and existing geometry',()=>{
    const {level,sheet,tracks,arrows}=sample();
    tracks();arrows();
    const result=auditVolume(sheet,level);
    expect(result.level.sliders?.[0].panels).toBe(4);
    expect(result.report.issues).toContainEqual({kind:'glazing',status:'corrected',count:1});
    for(const kind of ['glazing','wall','slab','evidence'] as const)
      expect(auditVolume(sheet,level,{watch:[kind]}).level.sliders).toBeUndefined();
    expect(auditVolume(sheet,level,{conservative:true}).level.sliders).toBeUndefined();
  });
});

it('keeps a separate dark partition just behind the second rail',()=>{
  const {level,tracks,arrows,stroke,line,get,half}=sample(5);
  tracks();arrows();
  level.structuralWalls=[line(-half-6,61,half+8,61)];
  for(let x=-half-6;x<=half+8;x++)for(let y=61;y<=65;y++)stroke(x,y);
  expect(get()).toBeUndefined();
});

it('requires fresh stops, rails, overlap and movement before cutting an opposite wall',()=>{
  const {level,tracks,arrows,stroke,line,get,half,rect}=sample(4);
  tracks();arrows();
  level.tables=[rect(-35,-91,70,26)];
  level.structuralWalls!.push(line(-half-4,-157,half+4,-157));
  expect(get()?.sliders).toHaveLength(1);
  for(let x=-half;x<half;x++){
    stroke(x,-160);stroke(x,-153);
    for(let i=1;i<=5-Math.floor((x+half)/32);i++)stroke(x,-160+i);
  }
  expect(get()?.sliders).toHaveLength(1);
  for(const x of [-half,half])for(let y=-174;y<=-130;y++)stroke(x,y);
  expect(get()?.sliders).toHaveLength(1);
  for(const x of [-16,16])for(let dx=-5;dx<=5;dx++)stroke(x+dx,-151);
  expect(get()?.sliders.map(s=>s.panels)).toEqual([4,4]);
  level.doors=[line(-20,-157,15,-157)];
  expect(get()?.sliders).toHaveLength(1);
});

it('rechecks walls after another drawing without freezing independent printed sliders',()=>{
  const {level,sheet,tracks,arrows}=sample(5);
  tracks();arrows();
  const ordinary=auditVolume(sheet,level);
  const automatic=auditVolume(sheet,level,{automatic:['wall']});
  expect(automatic.report.checked).toBeGreaterThan(ordinary.report.checked);
  expect(automatic.level.sliders).toEqual(ordinary.level.sliders);
  expect(automatic.level.structuralWalls).toEqual(ordinary.level.structuralWalls);
  expect(automatic.level.sliders?.[0].panels).toBe(5);
  const explicit=auditVolume(sheet,level,{watch:['wall'],automatic:['wall']});
  expect(explicit.level.structuralWalls).toEqual(level.structuralWalls);
  expect(explicit.level.sliders).toBeUndefined();
});

it('still reports closely spaced wall faces under automatic scrutiny',()=>{
  const {level,sheet,line}=sample();
  level.structuralWalls=[line(-40,50,45,50),line(45,50.75,-40,50.75)];
  const result=auditVolume(sheet,level,{automatic:['wall']});
  expect(result.report.issues).toContainEqual({kind:'wall',status:'review',count:1});
  expect(result.level.structuralWalls).toEqual(level.structuralWalls);
});
