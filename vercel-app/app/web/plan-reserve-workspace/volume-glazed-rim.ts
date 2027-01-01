import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type PaneFrame={p:(x:number,y:number)=>Point; ink:(x:number,y:number)=>number};

// Recover the shaded apron independently of the dashed projection. Sample
// the transition to unshaded paper at several stations and fit the rake.
export function shadedApron({p,ink}:PaneFrame,edge:number,rim:number,level:VolumeLevel){
  if((level.roofPatches?.length??0)>=24||!level.footprints?.length)return;
  const shade=(x:number,y:number)=>{const v=ink(x,y);return v>=14&&v<=39;};
  const samples:{x:number;depth:number}[]=[];
  for(let i=8;i<=19;i++){
    const x=edge*i/20;
    for(let d=edge*.21;d>=6;d-=1){
      let paper=0,fill=0;
      for(const dx of [-3,0,3])for(const dy of [2,3.5,5]){
        if(ink(x+dx,rim-d-dy)<13)paper++;
        if(shade(x+dx,rim-d+dy))fill++;
      }
      if(paper>=5&&fill>=5){samples.push({x,depth:d});break;}
    }
  }
  if(samples.length<5)return;
  const mid=(values:number[])=>values.sort((a,b)=>a-b)[Math.floor(values.length/2)];
  const slopes=samples.flatMap(a=>samples.filter(b=>b.x-a.x>edge*.18).map(b=>(b.depth-a.depth)/(b.x-a.x)));
  if(slopes.length<3)return;
  const slope=mid(slopes);
  if(slope<.09||slope>.38)return;
  // Refine the offset on the drawn boundary rather than a neighbouring
  // grey pixel. Reject isolated ticks and short, dark crossings.
  const rough=mid(samples.map(a=>a.x-a.depth/slope));
  let start=rough,best=0;
  for(let delta=-3;delta<=3;delta+=.25){
    const origin=rough+delta/slope;
    let hits=0;
    for(let i=1;i<60;i++){
      const x=origin+(edge-origin)*i/64;
      hits+=Math.min(150,ink(x,rim-(x-origin)*slope));
    }
    if(hits>best){best=hits;start=origin;}
  }
  if(start<edge*.12||start>edge*.62)return;
  const depth=(edge-start)*slope/(1+slope*slope);
  const tip=edge-depth*slope;
  if(depth<edge*.07||depth>edge*.21)return;
  let supported=0;
  for(let j=1;j<20;j++){
    const x=start+(tip-start)*j/20,y=rim-depth*j/20;
    if([-2,-1,0,1,2].some(v=>ink(x,y+v)>70))supported++;
  }
  if(supported<11)return;
  // The convergence symbol has a light core and a dark annulus.
  // Never infer an outlet from the intersection of two dimension lines.
  let score=0,drain:Point|undefined;
  for(let x=Math.ceil(start+(.38*(tip-start)));x<tip-8;x++)for(let y=Math.ceil(rim-(x-start)*slope+6);y<rim-5;y++){
    if(ink(x,y)>12)continue;
    let ring=0,core=0,back=0;
    for(let k=0;k<16;k++){
      const a=k*Math.PI/8;
      const at=(d:number)=>ink(x+d*Math.cos(a),y+d*Math.sin(a));
      if(at(1)<20)core++;
      if([3,4,5].some(r=>at(r)>92))ring++;
      if(shade(x+7*Math.cos(a),y+7*Math.sin(a)))back++;
    }
    const fit=core+ring+back;
    if(core>=10&&ring>=13&&back>=5&&fit>score){score=fit;drain=p(x,y);}
  }
  const patch=[p(start,rim),p(tip,rim-depth),p(edge,rim)];
  if(patch.some(q=>!(q.x>=0&&q.y>=0&&q.x<=100&&q.y<=100)))return;
  return {patch,drain};
}

// Use only an explicit, unique paper scale and a matching dimension
// centred on this opening. Do not calibrate the floor or set any heights.
export function dimensionSpan(lines:[number,number,string][],level:VolumeLevel,
  local:(q:Point)=>Point,p:PaneFrame['p']){
  if(!lines.length||lines.length>10000||!level.width||!level.height)return;
  const scales=new Set(lines.flatMap(([,,s])=>{
    const m=/^1\s*:\s*(\d{2,3})$/.exec(s.trim());
    return m?[Number(m[1])]:[];
  }));
  if(scales.size!==1)return;
  const dims=lines.filter(([x,y,s])=>{
    if(!/^\d{1,2}[.,]\d{2,3}$/.test(s.trim()))return false;
    const q=local({x,y});
    return Math.abs(q.x-90)<6&&q.y>10&&q.y<23;
  });
  if(dims.length!==1)return;
  const a=p(0,0),b=p(180,0);
  const length=Math.hypot((b.x-a.x)*level.width,(b.y-a.y)*level.height)/100;
  const projected=length*[...scales][0]*.0254/72;
  const span=180*Number(dims[0][2].replace(',','.'))/projected;
  if(Math.abs(span-180)<1.5)return span;
}
