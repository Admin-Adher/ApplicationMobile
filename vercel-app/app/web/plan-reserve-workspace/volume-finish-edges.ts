import type {Point} from '../../../../lib/copilot/plan-intelligence';
import type {VolumeLevel} from './volume-geometry';

type Axis='x'|'y';
const eps=1e-7;
const other=(axis:Axis):Axis=>axis==='x'?'y':'x';
const point=(axis:Axis,value:number,t:number)=>axis==='x'?{x:value,y:t}:{x:t,y:value};

// The analysis polygon stops at the clear side of a wall. A material
// must instead run under the visible wall face, up to its centreline.
// Openings supply a common datum on both sides, never a new wall.
export function finishEdges(level:VolumeLevel){
  const axes={x:[] as {at:number;lo:number;hi:number}[],y:[] as {at:number;lo:number;hi:number}[]};
  const scale={x:level.width/100,y:level.height/100};
  const lines=[level.structuralWalls,level.doors,level.passages,level.slidingAccess,
    level.halls,level.sideAccess,level.suiteAccess,level.openings,level.sliders,level.thresholds].flatMap(a=>a??[]);
  if(!level.structuralWalls?.length||lines.length>1600)return (ring:Point[])=>ring;
  for(const {a,b} of lines){
    const axis=Math.abs(a.x-b.x)<eps?'x':Math.abs(a.y-b.y)<eps?'y':undefined;
    if(!axis)continue;
    const run=other(axis);
    axes[axis].push({at:a[axis],lo:Math.min(a[run],b[run]),hi:Math.max(a[run],b[run])});
  }
  return (ring:Point[])=>{
    if(ring.length<4||ring.length>128||ring.some((a,i)=>{
      const b=ring[(i+1)%ring.length];return a.x!==b.x&&a.y!==b.y;
    }))return ring;
    const edges=ring.map((a,i)=>{
      const b=ring[(i+1)%ring.length],axis:Axis=a.x===b.x?'x':'y',run=other(axis);
      const lo=Math.min(a[run],b[run]),hi=Math.max(a[run],b[run]);
      // checkedRing normalises winding before this pass.
      const outward=Math.sign(b[run]-a[run])*(axis==='x'?1:-1);
      const max=Math.min(20,.4*(hi-lo)*scale[run]);
      const near=axes[axis].filter(l=>{
        const gap=(l.at-a[axis])*outward*scale[axis];
        return gap>=-4.5&&gap<=max&&Math.min(hi,l.hi)-Math.max(lo,l.lo)>eps;
      }).sort((l,r)=>Math.abs(l.at-a[axis])-Math.abs(r.at-a[axis]));
      const support=near.find(l=>{
        const overlap=Math.min(hi,l.hi)-Math.max(lo,l.lo);
        return overlap>=Math.min(.3*(hi-lo),34/scale[run])&&
          ((l.at-a[axis])*outward>=-eps||overlap>.88*(hi-lo));
      });
      const at=support?.at??a[axis];
      // The opposite jamb or a recess can change the datum on part
      // of a side. Respect the end of each observed segment.
      const steps=support?near.filter(l=>Math.abs(l.at-at)>eps&&Math.abs(l.at-at)*scale[axis]<14&&
        (Math.min(l.hi,hi)-Math.max(l.lo,lo))*scale[run]>10&&
        (l.hi<=support.lo+2/scale[run]||l.lo>=support.hi-2/scale[run])):[];
      return {axis,run,at,steps};
    });
    if(edges.every((edge,i)=>edge.at===ring[i][edge.axis]&&!edge.steps.length))return ring;
    const out:Point[]=[];
    const sides=edges.map(({axis,run,at,steps},i)=>{
      const start=edges[(i+edges.length-1)%edges.length].at,end=edges[(i+1)%edges.length].at;
      const lo=Math.min(start,end),hi=Math.max(start,end);
      const positions=Array.from(new Set([lo,hi,...steps.flatMap(l=>[l.lo,l.hi])
        .filter(t=>t>lo+eps&&t<hi-eps)])).sort((a,b)=>a-b);
      const parts:{at:number;lo:number;hi:number}[]=[];
      for(let j=1;j<positions.length;j++){
        const left=positions[j-1],right=positions[j],mid=(left+right)/2;
        const value=steps.find(s=>mid>=s.lo&&mid<=s.hi)?.at??at;
        const last=parts[parts.length-1];
        if(last&&Math.abs(value-last.at)<eps)last.hi=right;
        else parts.push({at:value,lo:left,hi:right});
      }
      if(start>end)parts.reverse();
      return {axis,run,parts,forward:start<end};
    });
    if(sides.some(s=>!s.parts.length))return ring;
    for(const [i,{axis,run,parts,forward}] of sides.entries()){
      const prev=sides[(i+sides.length-1)%sides.length].parts;
      const start=prev[prev.length-1].at,end=sides[(i+1)%sides.length].parts[0].at;
      if((end-start)*(ring[(i+1)%ring.length][run]-ring[i][run])<=eps)return ring;
      out.push(point(axis,parts[0].at,start));
      for(let j=1;j<parts.length;j++){
        const t=forward?parts[j].lo:parts[j].hi;
        if(t<=Math.min(start,end)||t>=Math.max(start,end))return ring;
        out.push(point(axis,parts[j-1].at,t),point(axis,parts[j].at,t));
      }
    }
    return out;
  };
}
