import {describe,it,expect} from 'vitest';
import {penSizes,arrowWater} from '../lib/copilot/trial/plan-arrow-water';
import {sheetKey} from '../lib/copilot/trial/plan-pipe-key';

function word(code:string){
  const first=code==='CW'
    ? [[[17,-10],[13,-10],[10,-5],[11,0],[16,0],[18,-3]]]
    : [[[10,0],[10,-10]],[[10,-5],[17,-5]],[[17,-10],[17,0]]];
  const suffix=[[[31,0],[31,-10]],[[31,-10],[36,-10],[39,-8],[36,-5],[31,-5],[39,0]]];
  return [
    [[-4,-10],[-4,0]],[[0,-10],[0,-6]],[[2,-6],[2,-10]],
    ...first,[[20,0],[24.5,-7],[29,0]],[[29,0],[29,-10]],[[20,-10],[20,0]],
    ...code==='HWR'?suffix:[]
  ];
}
function decode(paths:number[][][],angle=0,scale=1){
  const u=Math.cos(angle)*scale,v=Math.sin(angle)*scale;
  return penSizes(paths.map((points,id)=>({
    p:points.map(([x,y])=>({x:50+x*u-y*v,y:50+x*v+y*u})),pen:1,ink:'#000000',curves:0,id
  }))).map(size=>size.code);
}
function drawing(options:{hidden?:boolean;white?:boolean;conflict?:boolean;cross?:boolean;collar?:boolean;noArrow?:boolean;gap?:number;bridge?:boolean}={}){
  const fnArray:number[]=[],argsArray:unknown[][]=[];
  const add=(op:number,...args:unknown[])=>{fnArray.push(op);argsArray.push(args)};
  const path=(p:number[][],paint=20)=>add(91,paint,[p.flatMap(([x,y],i)=>[i?1:0,x,y])]);
  if(options.hidden)add(70,'OC',{id:'off'});
  for(const dx of [10,110,210]){
    add(2,1);
    for(const points of word('CW'))path(points.map(([x,y])=>[x+dx,y+30]));
    path([[60+dx,25],[32+dx,25]]);
    if(!options.noArrow)path([[60+dx,23.5],[70+dx,25],[60+dx,26.5]],26);
    add(2,1.3);
    if(options.gap){
      path([[70+dx,0],[70+dx,44-options.gap/2]]);
      path([[70+dx,44+options.gap/2],[70+dx,60]]);
      if(options.bridge)path([[40+dx,44],[96+dx,44]]);
    }else path([[70+dx,0],[70+dx,60]]);
    if(options.cross)path([[45+dx,25],[95+dx,25]]);
    path([[70+dx,60],[90+dx,60]]);
    add(91,20,[[0,90+dx,58,2,91.1+dx,58,92+dx,58.9,92+dx,60,2,92+dx,61.1,91.1+dx,62,90+dx,62]]);
    if(options.collar!==false)path([[86+dx,58],[86+dx,62]]);
  }
  if(options.hidden)add(71);
  const width=330,height=100,pixels=new Uint32Array(width*height).fill(options.white?0xffffffff:0xff000000);
  const key=sheetKey([]);
  if(options.conflict)key.codes.set('CW','Eau glacée');
  return arrowWater({width,height,transform:[1,0,0,1,0,0]},{fnArray,argsArray},{width,height,pixels},{},key);
}

describe('trial water leaders with stroke lettering',()=>{
  it('recognises three services across scales and rotations without text or layers',()=>{
    for(const code of ['CW','HW','HWR'])for(const angle of [0,.45,Math.PI/2,Math.PI]){
      for(const scale of [.5,1.2])expect(decode(word(code),angle,scale)).toEqual([code]);
    }
  });
  it('requires the size prefix, both ticks, a crossbar and a complete return suffix',()=>{
    expect(decode(word('CW').slice(1))).toEqual([]);
    expect(decode(word('CW').filter((_,i)=>i!==2))).toEqual([]);
    expect(decode(word('HW').filter((_,i)=>i!==4))).toEqual([]);
    expect(decode(word('HWR').slice(0,-1))).toEqual([]);
  });
  it('follows arrow tips through right angles to fittings, excluding leader lines',()=>{
    const found=drawing();
    expect(found?.devices.map(t=>t.at)).toEqual([100,200,300].map(x=>({x,y:60})));
    expect(found?.runs.map(t=>t.service)).toEqual(Array(6).fill('Eau froide'));
  });
  it('bridges only a diameter-sized gap at a real crossing without joining the transverse run',()=>{
    const found=drawing({gap:4,bridge:true});
    expect(found?.devices).toHaveLength(3);
    expect(found?.runs).toHaveLength(6);
    expect(drawing({gap:4})).toBeUndefined();
    expect(drawing({gap:8,bridge:true})).toBeUndefined();
  });
  it('rejects invisible marks, conflicting keys, ambiguous crossings and incomplete symbols',()=>{
    for(const option of [{hidden:true},{white:true},{conflict:true},{cross:true},{collar:false},{noArrow:true}]){
      expect(drawing(option)).toBeUndefined();
    }
  });
});
