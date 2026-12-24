import {describe,it,expect} from 'vitest';
import {readWords} from '../lib/copilot/trial/plan-letter-shapes';
const glyphs={
 C:[[[7,2],[6,1],[4,0],[2,0],[0,2],[0,8],[2,10],[5,10],[7,8]]],
 H:[[[0,0],[0,10]],[[0,5],[7,5]],[[7,0],[7,10]]],
 W:[[[0,0],[2,10],[4,0],[6,10],[8,0]]],
 R:[[[0,10],[0,0],[5,0],[7,1],[7,4],[5,5],[0,5]],[[3.5,5],[7,10]]],
};
function word(s:string,angle:number,split:boolean,scale:number){
 const point=([x,y]:number[],i:number)=>({x:100+scale*((10*i+x)*Math.cos(angle)-y*Math.sin(angle)),y:80+scale*((10*i+x)*Math.sin(angle)+y*Math.cos(angle))});
 return s.split('').flatMap((key,i)=>glyphs[key as keyof typeof glyphs].flatMap(a=>{
   const line=a.map(t=>point(t,i));
   return split?line.slice(1).map((q,j)=>({p:[q,line[j]],pen:0})):[{p:line,pen:.6}];
 })).reverse();
}
describe('technical outline reading',()=>{
 for(const a of [0,Math.PI*.5,-Math.PI*.5,Math.PI])for(const split of [true,false]){
  it('separates the return, rotation '+a+' split '+split,()=>{
    const r=readWords(word('HWR',a,split,split?.6:1.2),['HW','HWR','CW']);
    expect(r.map(t=>t.text)).toEqual(['HWR']);
  });
 }
 it('does not expand a single W to a service',()=>{
   expect(readWords(word('W',0,true,1),['CW','HW'])).toEqual([]);
 });
 it('keeps the callout at its printed position after reordering the strokes',()=>{
   const r=readWords(word('CW',0,true,1),['CW']);
   expect(r).toHaveLength(1);
   expect(r[0].x).toBeCloseTo(109);expect(r[0].y).toBeCloseTo(85);
 });
});
