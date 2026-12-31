import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {dashedBedroomSets} from '../vercel-app/app/web/plan-reserve-workspace/volume-bed-sets';

function sample(turn=0,pitch=12,omit=''){
  const width=2000,height=1500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const [dx,dy]=[[1,0],[0,1],[-1,0],[0,-1]][turn];
  const xy=(u:number,v:number)=>[640.5+u*dx-v*dy,510.5+u*dy+v*dx];
  const point=(u:number,v:number)=>{
    const [x,y]=xy(u,v);
    return {x:x*100/width,y:y*100/height};
  };
  const dot=(u:number,v:number,shade:number)=>{
    const [x,y]=xy(u,v);
    pixels[Math.floor(y)*width+Math.floor(x)]=0xff000000+(255-shade)*0x10101;
  };
  const p=(n:number)=>Math.round(n*pitch);
  const back=3,lo=p(5.6),hi=lo+p(5.85),mid=(lo+hi+1)/2;
  const foot=back+p(6.5),len=hi+p(5.8),face=back+p(1.32);
  for(let u=0;u<=len;u++){
    if(omit!=='wall')dot(u,0,228);
    dot(u,back,76);
  }
  for(const u of [lo,hi]){
    if(omit==='side'&&u===hi)continue;
    for(let i=back+1;i<=foot;i++)if((i-back)%pitch<=pitch/2||omit==='solid'){
      dot(u,i,75);dot(u+1,i,72);
    }
  }
  for(const k of [-2.55,-1.5,-.5,.5,1.5,2.55]){
    for(let j=-p(.21);j<=p(.21);j++){
      const u=Math.round(mid+k*pitch)+j;
      if(omit!=='head')dot(u,back+1,74);
      if(omit!=='foot')for(let v=foot-1;v<=foot+1;v++)dot(u,v,62);
    }
  }
  if(omit==='blank')for(let u=lo+4;u<hi-4;u++)for(let v=back+4;v<foot-4;v++)dot(u,v,90);
  for(const side of [-1,1]){
    if(omit==='wing'&&side<0)continue;
    const origin=side<0?lo:hi+1;
    const near=p(.31),far=p(side<0?4.7:5.2);
    for(let z=near;z<=far;z++){
      const u=origin+side*z;
      for(let v=back+1;v<=face+1;v++){
        if((u-v)%4===0&&omit!=='hatch')dot(u,v,30);
        if(z===near||z===far)dot(u,v,73);
        if(v===face||v===face+1)dot(u,v,53);
        if(omit!=='stand'&&z>=p(.64)&&z<=p(2.07)&&
           (v===face-3||v===face-2||z===p(.64)||z===p(2.07)))dot(u,v,58);
      }
    }
  }
  const rect=(u:number,v:number,r:number,b:number)=>[point(u,v),point(r,v),point(r,b),point(u,b)];
  const level:VolumeLevel={id:'simulation',label:'test',width,height,pins:[],
    rooms:[{kind:'room',label:'Bedroom',id:'room',polygon:rect(-3,1,len+3,foot+50),...point(lo,foot+19)}],
    structuralWalls:[{a:point(0,0),b:point(len,0)}],
    footprints:[rect(-10,-5,len+10,foot+70)]};
  return {sheet:{pixels,width,height},level,point,rect,lo,hi,mid,foot,back,face};
}

describe('Dashed beds with two separately printed bedside cabinets',()=>{
  it('preserves the head, foot and measured lengths of both tops through rotations and changes of pitch',()=>{
    for(const turn of [0,1,2,3]){
      const pitch=turn%2?16:12;
      const {sheet,level,point,lo,hi,back,foot,face}=sample(turn,pitch);
      const result=dashedBedroomSets(sheet,level);
      expect(result.beds).toHaveLength(1);
      expect(result.beds[0][0]).toEqual(point(lo,back));
      expect(result.beds[0][1]).toEqual(point(hi+1,back));
      expect(result.beds[0][2]).toEqual(point(hi+1,foot));
      expect(result.shelves).toHaveLength(2);
      expect(result.shelves[0][1]).toEqual(point(lo-Math.round(4.7*pitch),face+.5));
      expect(result.shelves[1][0]).toEqual(point(hi+1+Math.round(5.2*pitch),face+.5));
      expect(result.nightstands).toHaveLength(2);
      expect(result.nightstands[0][1]).toEqual(point(lo-Math.round(2.07*pitch),face-3));
      const repeated=dashedBedroomSets(sheet,{...level,beds:result.beds});
      expect(repeated.beds).toEqual([]);
    }
  });
  it('requires four dashed edges, a wall, hatching and both shorter enclosed units',()=>{
    for(const omit of ['head','foot','wall','side','solid','wing','stand','hatch','blank']){
      const {sheet,level}=sample(1,12,omit);
      expect(dashedBedroomSets(sheet,level)).toEqual({beds:[],nightstands:[],shelves:[]});
    }
  });
  it('uses a caption-sized room only with a direct route and without enlarging its polygon',()=>{
    const {sheet,level,point,rect,lo,foot}=sample();
    const polygon=rect(lo-14,foot-12,lo+10,foot+24);
    const rooms=[{...level.rooms[0],polygon}];
    const block={a:point(lo-10,foot+10),b:point(lo+21,foot+10)};
    expect(dashedBedroomSets(sheet,{...level,rooms}).beds).toHaveLength(1);
    expect(dashedBedroomSets(sheet,{...level,rooms,passages:[block]}).beds).toEqual([]);
    expect(rooms[0].polygon).toEqual(rect(lo-14,foot-12,lo+10,foot+24));
  });
  it('rejects uncertain labels, non-floor views and an unrelated adjacent room',()=>{
    const {sheet,level,rect,point,mid}=sample();
    for(const change of [{label:'Chambre froide'},{label:'Office'},{label:'Bedroom corridor'},
       {axis:true},{candidate:true},{reference:'external'},{learned:true},{inferred:true}] as const){
      expect(dashedBedroomSets(sheet,{...level,rooms:[{...level.rooms[0],...change}]}).beds).toEqual([]);
    }
    const second={...level.rooms[0],id:'other',label:'Kitchen',polygon:rect(mid,15,mid+24,56),...point(mid+12,24)};
    expect(dashedBedroomSets(sheet,{...level,rooms:[...level.rooms,second]}).beds).toEqual([]);
    expect(dashedBedroomSets(sheet,{...level,purpose:'ceiling'}).beds).toEqual([]);
    expect(dashedBedroomSets({...sheet,width:1200},level).beds).toEqual([]);
  });
  it('never clears a barrier or uses an occupied surface to complete the set',()=>{
    const {sheet,level,point,rect,mid,lo,foot}=sample();
    const barrier={a:point(mid,34),b:point(mid,foot+13)};
    const hole=rect(mid-4,38,mid+4,42);
    for(const change of [{doors:[barrier]},{structuralWalls:[...level.structuralWalls!,barrier]},
        {footprints:[...level.footprints!,hole]},{nightstands:[rect(lo-24,5,lo-8,20)]}]){
      expect(dashedBedroomSets(sheet,{...level,...change})).toEqual({beds:[],nightstands:[],shelves:[]});
    }
  });
});
