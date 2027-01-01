import {describe,expect,it} from 'vitest';
import {facingTracks} from '../vercel-app/app/web/plan-reserve-workspace/volume-facing-tracks';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';

function fixture(shift=0){
  const width=700,height=500,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const p=(x:number,y:number)=>({x:(x+shift)*100/width,y:y*100/height});
  const vertical=(x:number,y:number,z:number)=>({a:p(x,y),b:p(x,z)});
  const level:VolumeLevel={
    id:'unit',label:'',width,height,rooms:[],pins:[],
    envelope:{kind:'garden',width:10,length:20,pool:9,depth:2,terrace:4,annex:2},
    terracePools:[[p(8,100),p(24,100),p(24,300),p(8,300)]],
    sliders:[68,589].flatMap(x=>[vertical(x,93,177),vertical(x,407,326)]),
    structuralWalls:[vertical(182,178,324),vertical(448,338,178),
      {a:p(70,180),b:p(587,180)},{a:p(70,323),b:p(588,323)}],
  };
  const patch=(x:number,y:number,r:number,b:number,color=0xff000000)=>{
    for(let i=y;i<=b;i++)pixels.fill(color,i*width+x+shift,i*width+r+shift+1);
  };
  for(const [x,sign] of [[180,1],[450,-1]]){
    for(const edge of [x-4,x+4])patch(edge,181,edge,321);
    for(const y of [181,321])patch(x-14,y,x+14,y);
    for(let i=1;i<=4;i++)patch(x-4,181+28*i,x+4,181+28*i);
    for(let i=1;i<=3;i++)patch(x+6*sign,191+28*i,x+6*sign,199+28*i);
  }
  return {sheet:{width,height,pixels},level,patch,p};
}

describe('Opposite sliding tracks between projecting wings',()=>{
  it.each([0,47])('uses the printed rails at offset %i and keeps the long return',shift=>{
    const {sheet,level,p}=fixture(shift);
    const result=facingTracks(sheet,level);
    expect(result.sliders?.slice(4)).toEqual([180,450].map(x=>({
      a:p(x+.5,181.5),b:p(x+.5,321.5),panels:5,widthPct:900/700,
    })));
    expect(result.structuralWalls).toEqual([...level.structuralWalls!.slice(2),{a:p(448,321.5),b:p(448,338)}]);
    expect(facingTracks(sheet,result)).toBe(result);
    expect(level.sliders).toHaveLength(4);
    expect(level.structuralWalls).toHaveLength(4);
  });
  it.each(['rail','joint','arrow','jamb','solid','partition','opening','other'])('rejects ambiguous evidence (%s)',kind=>{
    const {sheet,level,p,patch}=fixture(),white=0xffffffff;
    if(kind==='rail')patch(446,235,446,276,white);
    if(kind==='joint')patch(447,237,453,237,white);
    if(kind==='arrow')patch(444,242,444,260,white);
    if(kind==='jamb')patch(455,321,465,321,white);
    if(kind==='solid')patch(446,182,454,320);
    if(kind==='partition')level.structuralWalls!.push({a:p(420,215),b:p(465,215)});
    if(kind==='opening')level.doors=[{a:p(450,255),b:p(450,270)}];
    if(kind==='other')delete level.envelope;
    expect(facingTracks(sheet,level)).toBe(level);
  });
});
