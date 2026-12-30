import type { Point } from '../../../../lib/copilot/plan-intelligence';
import { contours } from './volume-seat-dining';

type Ink=(x:number,y:number)=>boolean;
type Bounds={left:number;top:number;right:number;bottom:number};

// A complete row of four matching seats sets the pitch and rotation.
// Check the opposite row, the two ends, the printed dishes, all four
// straight edges and every seat independently in that local frame.
export function rectangularSets(bounds:Bounds,ink:Ink,
  point:(x:number,y:number)=>Point,onSlab:(p:Point)=>boolean,shapes=contours(bounds,ink)){
  const tables:Point[][]=[],chairs:Point[][]=[];
  const patches=shapes.filter(p=>p.fill>.54&&p.side>=5&&p.side<=20&&Math.max(p.w,p.h)<1.9*Math.min(p.w,p.h));
  if(patches.length>1200)return {tables,chairs};
  const groups=[];
  let budget=8000,candidates=64;
  for(let i=0;i<patches.length;i++)for(let j=i+1;j<patches.length;j++){
    const a=patches[i],b=patches[j],dx=b.x-a.x,dy=b.y-a.y;
    if(dx>7*a.side)break;
    const d=Math.hypot(dx,dy),pitch=d/3;
    if(pitch<11||pitch>35||Math.abs(a.side/pitch-.5)>.09||Math.abs(b.side/pitch-.5)>.09)continue;
    if(--budget<0)return {tables,chairs};
    const u=dx/d,v=dy/d;
    const find=(x:number,y:number)=>{
      let low=0,high=patches.length;
      while(low<high){
        const mid=(low+high)>>1;
        if(patches[mid].x<x-.15*pitch)low=mid+1;else high=mid;
      }
      for(let k=low;k<patches.length&&patches[k].x<=x+.15*pitch;k++){
        const p=patches[k];
        if(Math.abs(p.side/pitch-.5)<.115&&Math.hypot(p.x-x,p.y-y)<.15*pitch)return p;
      }
    };
    if(!find(a.x+dx/3,a.y+dy/3)||!find(b.x-dx/3,b.y-dy/3))continue;
    for(const sign of [-1,1]){
      const x=(a.x+b.x)/2-v*sign*1.12*pitch,y=(a.y+b.y)/2+u*sign*1.12*pitch;
      const at=(s:number,t:number)=>({x:x+pitch*(s*u-t*v),y:y+pitch*(s*v+t*u)});
      const seat=(s:number,t:number)=>{
        const c=at(s,t);
        return find(c.x,c.y);
      };
      const locations=[-1.5,-.5,.5,1.5];
      const opposite=locations.filter(s=>seat(s,sign*1.12));
      const ends=[-1,1].filter(k=>seat(k*2.83,0));
      if(opposite.length<2||opposite.length+ends.length<4)continue;
      if(--candidates<0)return {tables,chairs};
      const dishes=shapes.filter(p=>p.fill>.55&&p.side>.235*pitch&&p.side<.46*pitch&&
        Math.max(p.w,p.h)<1.45*Math.min(p.w,p.h)&&Math.abs((p.x-x)*u+(p.y-y)*v)<2.33*pitch&&
        Math.abs((p.y-y)*u-(p.x-x)*v)<.58*pitch);
      if(dishes.length<3)continue;
      const check=(s:number,t:number)=>{
        const p=at(s,t);
        return ink(Math.floor(p.x),Math.floor(p.y));
      };
      function edge(vertical:boolean,k:number){
        let best=0,pos=0;
        const center=vertical?2.55:.86,span=vertical?.84:2.5;
        for(const z of [0,-.04,.04,-.08,.08,-.12,.12]){
          const offset=k*(center+z);
          let score=0;
          for(let n=0;n<40;n++){
            const along=(n-19.5)*span/20;
            if([0,-.9,.9].some(h=>vertical?check(offset+h/pitch,along):check(along,offset+h/pitch)))score++;
          }
          if(score>best){best=score;pos=offset;}
        }
        return {best,pos};
      }
      const l=edge(true,-1),r=edge(true,1),t=edge(false,-1),z=edge(false,1);
      const scores=[l.best,r.best,t.best,z.best];
      if(Math.min(...scores)<35)continue;
      const evidence:number[][]=[],group:Point[][]=[];
      const pt=(s:number,t:number)=>{const p=at(s,t);return point(p.x,p.y);};
      function chair(s:number,t:number,du:number,dv:number){
        const probe=(a:number,b:number)=>check(s+a*du-b*dv,t+a*dv+b*du);
        let back=0,left=0,right=0,clear=0;
        for(let n=0;n<12;n++){
          const across=(n-5.5)*.05,along=.04+n*.041;
          if([.48,.54,.60,.66,.72,.78].some(k=>probe(k,across)))back++;
          if([.29,.35,.41].some(k=>probe(along,k)))left++;
          if([.29,.35,.41].some(k=>probe(along,-k)))right++;
          if(!probe(.12+n%4*.08,(Math.floor(n/4)-1)*.15))clear++;
        }
        const closed=seat(s+.26*du,t+.26*dv);
        evidence.push([back,left,right,clear,Number(!!closed)]);
        const corner=(a:number,b:number)=>pt(s+a*du-b*dv,t+a*dv+b*du);
        group.push([corner(.68,-.34),corner(0,-.34),corner(0,.34),corner(.68,.34)]);
      }
      for(const s of locations){chair(s,t.pos,0,-1);chair(s,z.pos,0,1);}
      chair(l.pos,0,-1,0);chair(r.pos,0,1,0);
      if(evidence.filter(e=>e[4]).length<8||evidence.some(([back,left,right,clear])=>back<10||left<8||right<8||clear<7||back+left+right<28))continue;
      const box=[pt(l.pos,t.pos),pt(r.pos,t.pos),pt(r.pos,z.pos),pt(l.pos,z.pos)];
      const score=scores.reduce((a,b)=>a+b,0)+evidence.flat().reduce((a,b)=>a+b,0);
      groups.push({x,y,pitch,box,group,score});
    }
  }
  const done:Point[]=[];
  const supported=(q:Point[])=>{
    if(!q.every(onSlab))return false;
    const [a,b,,d]=q;
    return [.25,.5,.75].every(u=>[.25,.5,.75].every(v=>onSlab({
      x:a.x+u*(b.x-a.x)+v*(d.x-a.x),y:a.y+u*(b.y-a.y)+v*(d.y-a.y),
    })));
  };
  let checks=20;
  for(const g of groups.sort((a,b)=>b.score-a.score)){
    if(done.length>=10||done.some(p=>Math.hypot(g.x-p.x,g.y-p.y)<3*g.pitch))continue;
    // Check the whole setting before accepting any part of it.
    if(--checks<0)break;
    if(!supported(g.box)||!g.group.every(supported))continue;
    done.push(g);
    tables.push(g.box);chairs.push(...g.group);
  }
  return {tables,chairs};
}
