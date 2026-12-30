import {describe,expect,it} from 'vitest';
import {auditVolume} from '../vercel-app/app/web/plan-reserve-workspace/volume-audit';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {traceGallery} from '../vercel-app/app/web/plan-reserve-workspace/volume-gallery';
import {gallerySides} from '../vercel-app/app/web/plan-reserve-workspace/volume-gallery-sides';

function sample(vertical=false,reverse=false){
  const width=vertical?420:720,height=vertical?720:420;
  const pixels=new Uint32Array(width*height).fill(0xffffffff);
  function paint(x:number,y:number,n:number,m:number,color=0xff000000){
    for(let i=x;i<x+n;i++)for(let j=y;j<y+m;j++){
      const row=reverse?419-j:j;
      pixels[vertical?i*width+row:row*width+i]=color;
    }
  }
  const point=(x:number,y:number)=>{
    const a=100*x/720,b=(reverse?420-y:y)*100/420;
    return vertical?{x:b,y:a}:{x:a,y:b};
  };
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  const sheet={width,height,pixels};
  const footprints=[[point(40,40),point(680,40),point(680,390),point(40,390)]];
  paint(40,40,640,1);
  for(let i=40;i<680;i+=5)paint(i,41,1,2);
  paint(40,43,640,2);
  paint(40,55,640,1);
  for(const x of [40,129,276,345,417,530,670]){
    paint(x,45,10,10);
    paint(x+1,46,8,8,0xff828282);
  }
  for(const x of [40,679])paint(x,56,1,47);
  for(const x of [38,680])paint(x,56,2,47,0xff888888);
  paint(40,103,640,7);
  const a=line(40.5,44,40.5,113),b=line(679.5,44,679.5,113),wall=line(40,105,680,105);
  const edge=line(250,378.5,278,378.5),lip=line(244,388.5,278,388.5);
  const walls=[a,b,wall,edge,lip];
  const {posts,rails}=traceGallery(sheet,walls,footprints);
  posts.push(line(40,108,50,108));
  rails.push(line(55,378.5,250,378.5),line(278,378.5,470,378.5),line(278,388.5,470,388.5));
  paint(55,378,415,1);
  paint(244,388,226,1);
  const level:VolumeLevel={id:'a',label:'',rooms:[],pins:[],width,height,footprints,posts,rails,
    structuralWalls:walls,thresholds:[line(471,388,505,388)]};
  return {sheet,level,a,b,wall,edge,lip,walls,paint,point,line};
}

describe('Low gallery ends and interrupted paired rail traces',()=>{
  it('uses the printed limits, leaves an existing post and preserves both masonry returns',()=>{
    for(const vertical of [false,true])for(const reverse of [false,true]){
      const {sheet,level,a,b,edge,lip,wall,walls,line}=sample(vertical,reverse);
      const result=gallerySides(sheet,level)!;
      expect(result.repairs).toEqual([a,b,edge,lip]);
      expect(result.updated.structuralWalls).toHaveLength(3);
      expect(result.updated.structuralWalls).toContain(wall);
      const lines=[line(679.5,103,679.5,113),line(244,388.5,250,388.5)];
      for(const [i,l] of lines.entries())for(const k of ['a','b'] as const)for(const axis of ['x','y'] as const){
        expect(result.updated.structuralWalls[i?2:0][k][axis]).toBeCloseTo(l[k][axis],6);
      }
      expect(result.updated.rails).toHaveLength(level.rails!.length+4);
      expect(result.updated.posts).toBe(level.posts);
      expect(result.updated.thresholds).toBe(level.thresholds);
      expect(level.structuralWalls).toHaveLength(5);
      expect(level.structuralWalls).toBe(walls);
      expect(gallerySides(sheet,result.updated)).toBeUndefined();
    }
  });
  it('protects solid returns, a side entrance, intersecting walls and missing marks',()=>{
    for(const reason of ['ink','entrance','return','single','no-pier']){
      const {sheet,level,a,b,line,paint,walls}=sample();
      if(reason==='ink')paint(40,56,5,47);
      if(reason==='entrance')level.passages=[line(40,69,40,94)];
      if(reason==='return')walls.push(line(40,72,80,72));
      if(reason==='single')paint(38,56,2,47,0xffffffff);
      if(reason==='no-pier')level.posts=level.posts!.slice(1);
      const {updated}=gallerySides(sheet,level)!;
      expect(updated.structuralWalls,reason).toContain(a);
      expect(updated.structuralWalls,reason).not.toContain(b);
    }
  });
  it('requires both printed edges, a clear channel and unbroken flanking rail evidence',()=>{
    for(const reason of ['solid','access','rail','missing','branch']){
      const {sheet,level,edge,lip,line,paint,walls}=sample();
      if(reason==='solid')paint(250,378,28,10);
      if(reason==='access')level.thresholds=[line(252,386,275,386)];
      if(reason==='rail')level.rails=level.rails!.slice(0,-1);
      if(reason==='missing')paint(252,388,14,1,0xffffffff);
      if(reason==='branch')walls.push(line(268,334,268,382));
      const {updated}=gallerySides(sheet,level)!;
      expect(updated.structuralWalls,reason).toEqual(expect.arrayContaining([edge,lip]));
    }
  });
});

it('rechecks new rails and distinguishes repairs from unresolved flags on an initially clean drawing',()=>{
  const {sheet,level}=sample();
  const {level:fixed,report}=auditVolume(sheet,level);
  expect(fixed.rails).toHaveLength(level.rails!.length+4);
  expect(report.remaining).toBe(0);
  expect(report.repaired).toBe(4);
  expect(report.issues).toEqual([{kind:'wall',status:'corrected',count:4}]);
  expect(level.structuralWalls).toHaveLength(5);
  const watched=auditVolume(sheet,level,{watch:['wall']});
  expect(watched.level.structuralWalls).toEqual(level.structuralWalls);
  expect(watched.level.rails).toBe(level.rails);
});
