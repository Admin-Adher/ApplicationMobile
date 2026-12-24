import { detectInteriors } from '../lib/copilot/plan-interiors';
import { describe, expect, it } from 'vitest';
import { planFixtures, type Wall } from '../lib/copilot/plan-fixtures';
import type { Operators } from '../lib/copilot/plan-extract-vector';

const view={width:1000,height:500,transform:[1,0,0,1,0,0]};
const line=(x:number,y:number,u:number,v:number)=>[0,x,y,1,u,v];
const ops=(...paths:number[][]):Operators=>({
  fnArray:paths.map(()=>91),argsArray:paths.map(path=>[20,[new Float32Array(path)]]),
});
const quarter=[0,120,100,2,120,111.0457,111.0457,120,100,120];
const leaf=line(100,100,120,100);
const fixtures=(...paths:number[][])=>planFixtures(view,ops(...paths));

function half(x:number,y:number,r:number,side=1){
  const commands:number[]=[];
  for(let i=0;i<=12;i++)commands.push(i?1:0,x+side*r*Math.sin(i*Math.PI/12),y+r*Math.cos(i*Math.PI/12));
  return commands;
}
function rim(x:number,y:number,w:number,h:number){
  const out:number[][]=[];
  for(const [a,b,u,v]of [[x,y,w,0],[x+w,y,0,h],[x+w,y+h,-w,0],[x,y+h,0,-h]]){
    for(let i=0;i<5;i++)out.push(line(a+u*i*2/9,b+v*i*2/9,a+u*(2*i+1)/9,b+v*(2*i+1)/9));
  }
  return out;
}
function vanity(x:number){
  return [line(x,100,x,112),line(x,100,x+9.4,100),line(x+10.6,100,x+20,100),
    line(x+20,100,x+20,112),line(x,112,x+20,112)];
}

describe('local drafting cues',()=>{
  it('distinguishes a swing with a leaf from a mere arc or two tied radii',()=>{
    expect(fixtures(quarter)).toEqual([]);
    expect(fixtures(quarter,leaf,line(100,100,100,120))).toEqual([]);
    const [opening]=fixtures(quarter,leaf);
    expect(opening).toMatchObject({kind:'door',hinge:{x:10,y:20},edge:{x:10,y:24},x:10,y:22});
    expect(opening.size).toBeCloseTo(2);
  });
  it('excludes callout circles split into four quadrants even with one radius',()=>{
    const full=[...quarter,2,88.9543,120,80,111.0457,80,100,2,80,88.9543,88.9543,80,100,80,
      2,111.0457,80,120,88.9543,120,100,4];
    expect(fixtures(full,leaf)).toEqual([]);
  });
  it('applies nested form transforms, including rotation, and restores state',()=>{
    const [arc,stroke]=ops(quarter,leaf).argsArray as unknown[][];
    const {x,y}=planFixtures(view,{fnArray:[74,10,12,91,91,11,75],
      argsArray:[[[0,1,-1,0,500,0]],[],[1,0,0,1,20,10],arc,stroke,[],[]]})[0];
    expect(x).toBeCloseTo(38);
    expect(y).toBeCloseTo(24);
  });
  it('excludes hidden strokes, fills, off-page elements and excessive operator lists',()=>{
    const [arc,stroke]=ops(quarter,leaf).argsArray as unknown[][];
    for(const [cmd,arg]of [[58,['#ffffff']],[92,[]],[9,[[['CA',0]]]],[12,[1,0,0,1,-500,0]]] as [number,unknown[]][])
      expect(planFixtures(view,{fnArray:[cmd,91,91],argsArray:[arg,arc,stroke]})).toEqual([]);
    expect(planFixtures(view,{fnArray:[91,91],argsArray:[[22,[quarter]],stroke]})).toEqual([]);
    expect(planFixtures(view,{fnArray:new Uint8Array(1_200_001),argsArray:[]})).toEqual([]);
  });
  it('keeps only solid wall strokes and preserves line weight across save/restore',()=>{
    const walls:Wall[]=[];
    const [stroke]=ops(leaf).argsArray as unknown[][];
    planFixtures(view,{fnArray:[2,10,6,91,11,91],argsArray:[[3],[],[[2,1],0],stroke,[],stroke]},walls);
    expect(walls).toHaveLength(1);
    expect(walls[0].weight).toBeCloseTo(.3);
  });
  it('requires a round front, two sides and a back for a basic sanitary pan',()=>{
    const paths=[half(200,100,5),line(200,95,190,95),line(200,105,190,105)];
    expect(fixtures(...paths)).toEqual([]);
    expect(fixtures(...paths,line(190,95,190,105))).toMatchObject([{kind:'wc',y:20}]);
  });
  it('ignores a clipped sanitary symbol over a blank raster',()=>{
    const paths=ops(half(200,100,5),line(200,95,190,95),line(200,105,190,105),line(190,95,190,105));
    const pixels=new Uint32Array(500000).fill(0xffffffff);
    expect(detectInteriors(view,paths,{...view,pixels},[])).toEqual([]);
    pixels.fill(0xff000000,100190,100201);
    expect(detectInteriors(view,paths,{...view,pixels},[])).toMatchObject([{clue:'wc'}]);
  });
  it('requires an additional rim on a tub',()=>{
    const paths=[half(200,100,5),half(215,100,5,-1),line(200,105,215,105)];
    expect(fixtures(...paths)).toEqual([]);
    expect(fixtures(...paths,line(199.5,106,215.5,106))).toMatchObject([{kind:'bath'}]);
  });
  it('rejects a lone rectangle or sink and detects a matched pair of basins',()=>{
    expect(fixtures(...vanity(120))).toEqual([]);
    expect(fixtures(...vanity(120),...vanity(160))).toMatchObject([{kind:'basin'},{kind:'basin'}]);
  });
  it('only accepts nested dashed bed outlines at a plausible scale',()=>{
    const cue=[quarter,leaf,...rim(200,200,40,36)];
    expect(fixtures(...cue).some(f=>f.kind==='bed')).toBe(false);
    expect(fixtures(...cue,...rim(200,200,40,36)).some(f=>f.kind==='bed')).toBe(false);
    expect(fixtures(...cue,...rim(199,199,42,38)).filter(f=>f.kind==='bed')).toMatchObject([{x:22,y:43.6}]);
    expect(fixtures(quarter,leaf,...rim(200,200,100,90),...rim(199,199,102,92)).some(f=>f.kind==='bed')).toBe(false);
  });
});

