import {describe,expect,it} from 'vitest';
import type {PlanFeature} from '../lib/copilot/plan-intelligence';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {wetLabels} from '../vercel-app/app/web/plan-reserve-workspace/volume-wet-labels';

function sample(turn=0,omit=''){
  const width=1800,height=1200,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const [dx,dy]=[[0,1],[1,0],[0,-1],[-1,0]][turn];
  const pitch=turn%2?80:60;
  const pos=(u:number,v:number)=>[600.5+dy*u+dx*v,520.5-dx*u+dy*v];
  function at(u:number,v:number){
    const [x,y]=pos(u,v);
    return {x:x*100/width,y:y*100/height};
  }
  const rect=(l:number,t:number,r:number,b:number)=>[at(l,t),at(r,t),at(r,b),at(l,b)];
  function stroke(u:number,v:number){
    const [x,y]=pos(u,v);
    pixels[Math.floor(y)*width+Math.floor(x)]=0xff111111;
  }
  const l=-pitch*.6,r=pitch*.3,t=-2,a=.6*pitch,b=1.6*pitch,end=2.3*pitch;
  for(let u=l-2;u<=r+2;u++)for(const v of [t,a,b,end]){
    if(omit==='cap'&&v===end||omit==='partition'&&v===b)continue;
    stroke(u,v);
    if(omit!=='thin'){stroke(u,v+1);stroke(u,v+2);}
  }
  for(let v=t;v<=end;v++){
    if(omit!=='side'||v<b){stroke(l,v);stroke(l-1,v);}
    stroke(r,v);stroke(r+1,v);
  }
  const features:PlanFeature[]=[
    {kind:'room',id:'toilet',label:'WC',...at(0,0)},
    {kind:'room',id:'basin',label:'S.S',...at(0,pitch),polygon:rect(-9,a+4,r-1,b-2)},
    {kind:'room',id:'shower',label:'Douche',...at(0,2*pitch),polygon:rect(l+2,b+4,r-1,end-2)},
  ];
  const level:VolumeLevel={id:'mock',label:'test',width,height,pins:[],rooms:features.slice(1),
    structuralWalls:[{a:at(l,t),b:at(l,end)}],footprints:[rect(l-20,t-20,r+20,end+20)]};
  return {sheet:{pixels,width,height},level,features,rect,at,pitch};
}

describe('Display-only wet room boundaries from reviewed printed labels',()=>{
  it('finds the measured cells in all orientations, keeping ids, labels and source geometry intact',()=>{
    for(const turn of [0,1,2,3]){
      const {sheet,level,features}=sample(turn);
      const before=JSON.stringify({features,level});
      const result=wetLabels(sheet,level,features);
      expect(result.map(r=>[r.id,r.label])).toEqual(features.map(r=>[r.id,r.label]));
      expect(result.every(r=>r.polygon?.length===4)).toBe(true);
      expect(result[0].y===features[0].y&&result[0].x===features[0].x).toBe(false);
      expect(result[1].x).toBe(features[1].x);
      expect(result[1].y).toBe(features[1].y);
      expect(JSON.stringify({features,level})).toBe(before);
      expect(wetLabels(sheet,{...level,rooms:result},result)).toEqual([]);
    }
  });
  it('does not replace rejections, reference contours, confirmations or personal edits',()=>{
    const {sheet,level,features}=sample();
    for(let i=0;i<features.length;i++){
      expect(wetLabels(sheet,level,features.filter((_,index)=>index!==i))).toEqual([]);
      const edits:Partial<PlanFeature>[]=[{confirmed:true},{candidate:true},{reference:'external'},
        {learned:true},{axis:true},{inferred:true},{teach:true},{originalPolygon:[]}];
      for(const change of edits){
        const copy=features.map((f,index)=>index===i?{...f,...change}:f);
        expect(wetLabels(sheet,level,copy)).toEqual([]);
      }
    }
    const altered={...level.rooms[0],x:level.rooms[0].x+1};
    expect(wetLabels(sheet,{...level,rooms:[altered,...level.rooms.slice(1)]},features)).toEqual([]);
    expect(wetLabels(sheet,{...level,rooms:[{...features[0],confirmed:true},...level.rooms]},features)).toEqual([]);
  });
  it('needs strong transverse and lateral strokes and a matching floor',()=>{
    for(const omit of ['side','thin','partition','cap']){
      const {sheet,level,features}=sample(1,omit);
      expect(wetLabels(sheet,level,features)).toEqual([]);
    }
    const {sheet,level,features}=sample();
    const invalid:Partial<VolumeLevel>[]=[{purpose:'ceiling'},{structuralWalls:[]},{footprints:[]},{height:540}];
    for(const change of invalid){
      expect(wetLabels(sheet,{...level,...change},features)).toEqual([]);
    }
  });
  it('rejects duplicate anchors and a zone intruding into a neighbouring room',()=>{
    const {sheet,level,features,rect,at,pitch}=sample();
    const duplicate={...features[1],id:'alternative'};
    expect(wetLabels(sheet,level,[...features,duplicate])).toEqual([]);
    const adjacent:PlanFeature={kind:'room',id:'other',label:'Office',polygon:rect(-51,50,-23,76),...at(-32,pitch)};
    expect(wetLabels(sheet,{...level,rooms:[...level.rooms,adjacent]},features)).toEqual([]);
  });
});
