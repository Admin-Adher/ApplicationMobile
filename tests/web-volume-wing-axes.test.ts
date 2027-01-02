import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {wingAxes} from '../vercel-app/app/web/plan-reserve-workspace/volume-wing-axes';

const P=(x:number,y:number)=>({x:8+y/16,y:50-x/16});
const line=(x:number,y:number,u:number,v:number)=>({a:P(x,y),b:P(u,v)});
const rect=(x:number,y:number,u:number,v:number)=>[P(x,y),P(u,y),P(u,v),P(x,v)];
function floor():VolumeLevel{
  const footprints=[rect(0,0,320,400),rect(-400,0,-80,400)];
  return {id:'test',width:1600,height:1600,label:'',purpose:'furniture',rooms:[],pins:[],
    cover:{outer:footprints[0],inner:footprints[1]},footprints,decks:[rect(0,310,320,400),rect(-400,310,-80,400)],
    baths:[rect(150,6,200,30)],beds:[rect(20,210,75,260)],toilets:[rect(20,18,38,31),rect(286,75,302,90)],
    bidets:[rect(272,75,282,90)],
    structuralWalls:[line(48,60,205,60),line(12,150,149,150),line(117,111,117,150),line(161,150,320,150)]};
}
function scan(blank=false){
  const pixels=new Uint32Array(1600*1600).fill(0xffffffff);
  if(!blank)for(let y=58;y<=310;y++)for(let x=112;x<=320;x++){
    if((x>=116&&x<=120&&y<=150)||(x>=298&&x<=302&&y>=150)||(y===307&&x>=295)){
      pixels[(800-x)*1600+128+y]=0xff000000;
    }
  }
  return {pixels,width:1600,height:1600};
}
describe('wall evidence in detached rotated wings',()=>{
  it('extends supported runs only once, without editing the input',()=>{
    const n=floor(),sheet=scan(),m=wingAxes(sheet,n);
    expect(m.structuralWalls![2]).toEqual(line(117,72,117,150));
    expect(m.structuralWalls![4]).toEqual(line(298.5,150,298.5,310));
    expect(n.structuralWalls![2]).toEqual(line(117,111,117,150));
    expect(wingAxes(sheet,m)).toEqual(m);
  });
  it('respects protected openings, an existing survey and weak evidence',()=>{
    const n=floor(),sheet=scan();
    const cuts={...n,openings:[line(115,89,120,89),line(298,238,303,238)]};
    expect(wingAxes(sheet,cuts)).toBe(cuts);
    expect(wingAxes(scan(true),n)).toBe(n);
    const fixed={...n,doors:[line(150,150,160,150)]};
    expect(wingAxes(sheet,fixed)).toBe(fixed);
    const other={...n,cover:undefined};
    expect(wingAxes(sheet,other)).toBe(other);
  });
  it('keeps the common axis of overlapping observations without a second wall',()=>{
    const n=floor(),sheet=scan();
    n.structuralWalls!.splice(3,1,line(161,150,248,150),line(214,148.5,319,150),line(216,0,216,152));
    for(let x=160;x<320;x++)sheet.pixels[(800-x)*1600+278]=0xff000000;
    const m=wingAxes(sheet,n);
    expect(m.structuralWalls![3]).toEqual(line(161,150,320,150));
    expect(m.structuralWalls![4]).toEqual(line(216,0,216,150));
    expect(wingAxes(sheet,m)).toEqual(m);
  });
});
