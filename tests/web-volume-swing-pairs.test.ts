import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {fitServiceSymbols} from '../vercel-app/app/web/plan-reserve-workspace/volume-fittings';
import {liveWetAccess} from '../vercel-app/app/web/plan-reserve-workspace/volume-swing-pairs';

const width=640,height=640;
const point=(x:number,y:number)=>({x:x*100/width,y:y*100/height});
const quad=(x:number,y:number,r:number,b:number)=>[point(x,y),point(r,y),point(r,b),point(x,b)];
const room=(label:string,x:number,y:number,r:number,b:number)=>({
  id:label,kind:'room' as const,label,...point((x+r)/2,(y+b)/2),polygon:quad(x,y,r,b)});
const line=(x:number,y:number,r:number,b:number)=>({a:point(x,y),b:point(r,b)});

function sample(sign=1,change=''){
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  const mark=(x:number,y:number)=>{pixels[y*width+x]=0xff191919;};
  const upper=212,lower=284,mid=248,left=215,right=285;
  const hinge=sign>0?220:280,rail=hinge-sign*13;
  // Draw independent quarter circles. Each hinge has an open leaf extending
  // out of the middle room and a clear, white swept area.
  function swings(x:number,side:number){
    for(const [y,dir] of [[upper,-1],[lower,1]]){
      const radius=change==='unequal'&&dir===1?22:30;
      for(let v=0;v<=radius;v++){
        if(change!=='leaf'||dir===1)mark(x,y+dir*v);
        if(change==='arc'&&dir===1)continue;
        for(let u=0;u<=radius;u++){
          const r=Math.hypot(u,v);
          if(Math.abs(r-radius)<.56||change==='solid'&&r<radius)mark(x+side*u,y+dir*v);
        }
      }
    }
  }
  if(change!=='blank'){
    swings(hinge,sign);
    if(change==='ambiguous')swings(sign>0?280:220,-sign);
    if(change!=='noRail'){
      for(let y=mid-19;y<=mid+19;y++)for(let x=rail-5;x<=rail+4;x++){
        if(y===mid-19||y===mid+19&&change!=='jamb'||
            x>=rail-2&&x<rail+2&&change!=='core'||
            change==='closed'||change==='leftChannel'&&x<rail-2||
            change==='rightChannel'&&x>=rail+2)mark(x,y);
      }
    }
  }
  const closet=sign>0?room('Closet',146,upper,rail-5,lower):room('Closet',rail+5,upper,350,lower);
  const level:VolumeLevel={id:'mock',label:'test',width,height,pins:[],rooms:[
    room('Bathroom',left,upper+3,right,lower-2),room('WC',left,160,right,upper-3),
    room('Shower',left,lower+4,right,332),closet],
    structuralWalls:[line(left,upper,right,upper),line(left,lower,right,lower),line(rail,upper,rail,lower)],
    footprints:[quad(125,130,375,350)]};
  return {sheet:{width,height,pixels},level,upper,lower,rail,hinge};
}

describe('Printed swing pairs and the adjacent sliding panel',()=>{
  it('measures both mirrored openings and the rail in PDF units',()=>{
    for(const sign of [-1,1]){
      const {sheet,level,upper,lower,hinge,rail}=sample(sign);
      const scale=1.5;
      const access=liveWetAccess(sheet,{...level,width:width*scale,height:height*scale});
      expect(access.map(q=>q[0])).toEqual([1,2,3]);
      for(const [i,y] of [upper,lower+1].entries()){
        const [,l,t,r,b]=access[i];
        expect((t+b)/2).toBeCloseTo(y*scale);
        expect((r-l)/scale).toBeCloseTo(31.6);
        expect((l+r)/2/scale).toBeCloseTo(hinge+.5+sign*15.2);
      }
      const [,l,t,r,b]=access[2];
      expect((l+r)/2).toBeCloseTo(rail*scale);
      expect(t).toBeCloseTo(230*scale);
      expect(b).toBeCloseTo(267*scale);
    }
  });
  it('refuses incomplete, filled, mismatched and ambiguous door pairs',()=>{
    for(const change of ['blank','arc','leaf','solid','unequal','ambiguous']){
      const {sheet,level}=sample(1,change);
      expect(liveWetAccess(sheet,level)).toEqual([]);
    }
  });
  it('keeps the swings but refuses sliding access unless both channels, core and stops are present',()=>{
    for(const change of ['noRail','core','closed','jamb','leftChannel','rightChannel']){
      const {sheet,level}=sample(-1,change);
      expect(liveWetAccess(sheet,level).map(q=>q[0])).toEqual([1,2]);
    }
  });
  it('requires an eligible bathroom on a matching floor sheet',()=>{
    const {sheet,level}=sample();
    for(const change of [{label:'WC'},{label:'Office'},{candidate:true},{inferred:true},
        {axis:true},{reference:'external'},{learned:true}] as const){
      expect(liveWetAccess(sheet,{...level,rooms:[{...level.rooms[0],...change}]})).toEqual([]);
    }
    expect(liveWetAccess(sheet,{...level,purpose:'ceiling'})).toEqual([]);
    expect(liveWetAccess(sheet,{...level,footprints:[]})).toEqual([]);
    expect(liveWetAccess(sheet,{...level,structuralWalls:[]})).toEqual([]);
    expect(liveWetAccess(sheet,{...level,height:880})).toEqual([]);
    expect(liveWetAccess({...sheet,height:360},level)).toEqual([]);
  });
  it('uses the proposals only with three independent fittings and a clear opening',()=>{
    const {sheet,level,upper,lower,rail}=sample();
    const wetAccess=liveWetAccess(sheet,level);
    const item=(kind:string,t:number)=>[kind,quad(260,t,278,t+18).map(p=>[p.x,p.y])];
    const items=[item('wcBowl',173),item('vanitySingle',233),item('shower',301)];
    const packet={version:1,width,height,items,wetAccess};
    const updated=fitServiceSymbols(level,packet);
    expect(updated.doors).toHaveLength(2);
    expect(updated.slidingAccess).toEqual([line(rail,230,rail,267)]);
    expect(updated.doors?.map(q=>q.a.y)).toEqual([point(0,upper).y,point(0,lower).y]);
    const partial=fitServiceSymbols(level,{...packet,items:items.slice(1)});
    expect(partial.structuralWalls).toBe(level.structuralWalls);
    const edited=fitServiceSymbols({...level,openings:[line(224,upper-2,224,upper+2)]},packet);
    expect(edited.structuralWalls).toContainEqual(level.structuralWalls![0]);
  });
});
