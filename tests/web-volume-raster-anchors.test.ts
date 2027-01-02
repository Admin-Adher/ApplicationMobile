import {describe,expect,it} from 'vitest';
import {fitArrival,fitPier} from '../vercel-app/app/web/plan-reserve-workspace/volume-raster-anchors';

const sheet=()=>({width:200,height:200,pixels:new Uint32Array(40000).fill(0xffffffff)});
const P=(x:number,y:number)=>({x:x/2,y:y/2});
const pier=(x:number,y:number)=>({a:P(x-5,y),b:P(x+5,y),square:true as const});
const flight=(y:number)=>[P(40,y),P(66,y),P(66,151.5),P(40,151.5)];
describe('printed edges in a detached wing',()=>{
  it('uses the entire square even with a grid through the core',()=>{
    for(const gray of [0xff777777,0xff818181]){
      const s=sheet();
      for(let y=59;y<=69;y++)for(let x=45;x<=55;x++){
        s.pixels[y*200+x]=x===45||x===55||y===59||y===69||y===64?0xff050505:gray;
      }
      const target=pier(50.5,64.5);
      for(const q of [pier(49.5,63.5),pier(50.5,63.5),target])expect(fitPier(s,q)).toEqual(target);
    }
  });
  it('leaves unconfirmed squares and margins alone',()=>{
    const s=sheet(),q=pier(55.5,45.5),edge=pier(5.5,6.5);
    expect(fitPier(s,q)).toBe(q);
    s.pixels.fill(0xff777777);
    expect(fitPier(s,edge)).toBe(edge);
    for(let i=40;i<=50;i++)s.pixels[200*i+49]=0;
    expect(fitPier(s,q)).toBe(q);
  });
  it('anchors clipped arrivals to the same repeated tread and keeps the lower edge',()=>{
    const s=sheet();
    for(let y=39;y<=151;y+=7)for(let x=40;x<=66;x++)s.pixels[200*y+x]=0xff333333;
    for(const q of [flight(38.4),flight(39.2),flight(39.5)]){
      const m=fitArrival(s,q,16);
      expect(m).toEqual(flight(39.5));
      expect(m[2]).toBe(q[2]);
      expect(m[3]).toBe(q[3]);
    }
  });
  it('ignores a single grid line, solid fill and oblique stairs',()=>{
    const s=sheet(),q=flight(38.4);
    s.pixels.fill(0,39*200,40*200);
    expect(fitArrival(s,q,16)).toBe(q);
    s.pixels.fill(0);
    expect(fitArrival(s,q,16)).toBe(q);
    q[0]=P(41,38);
    expect(fitArrival(s,q,16)).toBe(q);
  });
});
