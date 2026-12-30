import {describe,expect,it} from 'vitest';
import type {VolumeLevel} from '../vercel-app/app/web/plan-reserve-workspace/volume-geometry';
import {singleWardrobes} from '../vercel-app/app/web/plan-reserve-workspace/volume-single-wardrobe';

function sample(mode='',angle=0,sign=1){
  const width=2000,height=450,pixels=new Uint32Array(width*height).fill(0xffffffff);
  const c=Math.cos(angle),s=Math.sin(angle);
  const point=(x:number,y:number)=>({x:(760+c*x-sign*s*y)*100/width,y:(200+s*x+sign*c*y)*100/height});
  const line=(x:number,y:number,X:number,Y:number)=>({a:point(x,y),b:point(X,Y)});
  const quad=(x:number,y:number,X:number,Y:number)=>[point(x,y),point(x,Y),point(X,Y),point(X,y)];
  const short=mode==='short',r=short?12.5:15,end=short?71:78,middle=18+2*r;
  for(let i=-100;i<100;i++)for(let j=-100;j<100;j++){
    const x=(i+.5)*c+(j+.5)*s,y=sign*((j+.5)*c-(i+.5)*s);
    const outline=x>=0&&x<=16&&y>=17&&y<=end+1&&(x<=1.5||x>=14||y<19||y>end-1);
    const hatch=x>1&&x<15&&y>18&&y<end&&(mode==='fill'||mode!=='plain'&&(x+y)%5<1.6);
    const delta=Math.abs(y-middle);
    const leaf=x>=15&&x<15+r&&(delta<.9||Math.abs(delta-2*r)<.9);
    const swing=x>15&&delta<=r*2&&Math.abs(Math.hypot(x-15,delta<r?delta:delta-2*r)-r)<.82;
    if(outline||hatch||leaf||swing&&!(mode==='missing'&&y<middle-r))pixels[(200+j)*width+760+i]=0xff040404;
  }
  const back=line(0,-24,0,124),head=line(0,17,15,17),tail=line(0,end+1,20,end+1);
  const walls=[back,head,tail];
  if(mode!=='open')walls.push(line(15,17,15,short?62:mode==='long'?103:end+1));
  if(mode==='cross')walls.push(line(0,44,28,44));
  const exit=line(22,end+(short?2:1),42,end+(short?2:1));
  const level:VolumeLevel={id:'a',label:'',width,height,pins:[],rooms:[],structuralWalls:walls,
    toilets:[quad(0,-4,12,4)],basins:[quad(40,-6,32,6),quad(3,end+11,11,end+23),quad(3,end+31,11,end+43)],
    doors:[line(15,17,34,17),...short?[]:[exit]],slidingAccess:[line(44,23,44,44),...short?[exit]:[]]};
  return {sheet:{width,height,pixels},level,back,head,tail,line,point,end};
}

describe('Wardrobe next to a separate WC',()=>{
  it('uses the four door arcs and the hatched case, including a partial or absent face',()=>{
    for(const [mode,angle,sign] of [['',0,1],['open',.21,-1],['short',-.31,1]] as const){
      const {sheet,level,back,head,tail,point,end}=sample(mode,angle,sign);
      const result=singleWardrobes(sheet,level)!;
      expect(result?.walls,mode).toEqual([back,head,tail]);
      expect(result.wardrobes).toHaveLength(1);
      const [a,b,c,d]=result.wardrobes[0];
      for(const [p,q] of [[a,point(15,18)],[b,point(15,end)],[c,point(0,end)],[d,point(0,18)]])
        expect(Math.hypot((p.x-q.x)*20,(p.y-q.y)*4.5)).toBeLessThan(1.7);
      expect(level.structuralWalls).toHaveLength(mode==='open'?3:4);
      expect(singleWardrobes(sheet,{...level,structuralWalls:result.walls,wardrobes:result.wardrobes})).toBeUndefined();
    }
  });
  it('keeps incomplete symbols, long walls, branches and other openings untouched',()=>{
    for(const mode of ['missing','plain','fill','long','cross','basin','door','branch','duplicate']){
      const {sheet,level,line}=sample(mode);
      if(mode==='basin')level.basins!.pop();
      if(mode==='door')level.doors!.pop();
      if(mode==='branch')level.passages=[line(0,29,25,29)];
      if(mode==='duplicate')level.doors!.push(level.doors![0]);
      expect(singleWardrobes(sheet,level),mode).toBeUndefined();
    }
  });
});
