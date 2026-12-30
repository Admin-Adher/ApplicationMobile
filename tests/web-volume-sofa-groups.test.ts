import {describe,it,expect} from 'vitest';
import {sofaGroups,withoutConsoleEdges} from '../vercel-app/app/web/plan-reserve-workspace/volume-sofa-groups';

function box(x:number,y:number,w:number,h:number){
  return [{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
}
const back=box(10,30,40,9);
const side=[back[3],{x:10,y:55},{x:19,y:55},{x:19,y:39}];
const consoleTop=box(10,29,40,-4);
const wall={a:{x:10,y:29},b:{x:50,y:29}};

describe('Corner seats and supporting cabinets',()=>{
  it('presents both modules as one L for inspection in any projected orientation',()=>{
    for(const angle of [0,.9,-1.7]){
      const project=({x,y}:typeof back[0])=>({
        x:x*Math.cos(angle)-y*Math.sin(angle),y:(x*Math.sin(angle)+y*Math.cos(angle))*.24,
      });
      const groups=sofaGroups([back.map(project),side.map(project),box(59,10,26,10).map(project)]);
      expect(groups.map(g=>g.outline.length)).toEqual([6,4]);
      expect(groups[0].outline[3]).toEqual(project(side[3]));
      expect(groups[0].side).toEqual(side.map(project));
    }
  });
  it('keeps neighbouring and misaligned upholstered pieces separate',()=>{
    for(const other of [back,box(10,39,20,10),side.map(p=>({...p,x:p.x+.01})),side.slice().reverse()]){
      expect(sofaGroups([back,other])).toHaveLength(2);
    }
  });
  it('removes just an isolated line duplicating the full console edge in either direction',()=>{
    const neighbour={a:{x:58,y:12},b:{x:58,y:70}};
    for(const edge of [wall,{a:wall.b,b:wall.a}]){
      expect(withoutConsoleEdges([edge,neighbour],[consoleTop],[],400,400)).toEqual([neighbour]);
      expect(withoutConsoleEdges([edge],undefined,[],400,400)).toEqual([edge]);
    }
  });
  it('retains a longer wall, a shifted line and every junction or door',()=>{
    for(const edge of [{a:{x:8,y:29},b:wall.b},{a:{x:10,y:27},b:{x:50,y:27}}])
      expect(withoutConsoleEdges([edge],[consoleTop],[],400,400)).toEqual([edge]);
    for(const trace of [{a:{x:35,y:12},b:{x:35,y:70}},{a:wall.b,b:{x:70,y:29}},
        {a:{x:10,y:30},b:{x:10,y:80}}]){
      expect(withoutConsoleEdges([wall,trace],[consoleTop],[],400,400)).toEqual([wall,trace]);
      expect(withoutConsoleEdges([wall],[consoleTop],[trace],400,400)).toEqual([wall]);
    }
  });
});
