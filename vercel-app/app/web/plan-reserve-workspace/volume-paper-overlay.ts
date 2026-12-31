import type {PlanAnalysis,Point} from '../../../../lib/copilot/plan-intelligence';
import type {SheetGeometry} from './volume-source';

// An explicit scale next to the drawing is a consistency check only.
// Never infer a measured calibration from a print caption or title block.
export function planCaption(a:PlanAnalysis){
  if(a.partial||!a.lines?.length||a.lines.length>3500)return;
  const scales=new Set<number>();
  let captions=0;
  for(const [x,y,text] of a.lines){
    if(!(x>=0&&x<=100&&y>=0&&y<=100)||typeof text!=='string'||text.length>360)return;
    const t=text.trim().toUpperCase();
    if(/^(?:NOT TO SCALE|N\.?T\.?S\.?|SIN ESCALA|SANS [ÉE]CHELLE|HORS [ÉE]CHELLE|VISTA AMPLIADA|PLANTA AMPLIADA|ENLARGED PLAN|VUE AGRANDIE)\b/.test(t))return;
    const ratio=/^1\s*[:/]\s*([1-9]\d{1,2})$/.exec(t);
    if(!ratio){
      if(/\b1\s*[:/]\s*\d/.test(t)&&/^(?:ESCALA|[ÉE]CHELLE|SCALE)\b/.test(t))return;
      continue;
    }
    scales.add(Number(ratio[1]));
    if(x<80&&a.lines.some(([u,v,label])=>u<x&&x-u<5&&Math.abs(v-y)<.15&&
      /^(?:ESCALA|[ÉE]CHELLE|SCALE)\s*:?$/i.test(label.trim())))captions++;
  }
  if(captions===1&&scales.size===1)return [...scales][0];
}

// The active user can compare the two drawings in page space when field
// measurements disagree. Require an independently registered grid, eight
// precise grid controls including intermediate axes, and two separated
// long traces taken before display repairs. Never modify a source level.
export function paperOverlay(a:SheetGeometry,b:SheetGeometry,shift:Point|undefined){
  const first=a.registrationWalls,second=b.registrationWalls;
  if(!shift||!Number.isFinite(shift.x+shift.y)||Math.hypot(shift.x,shift.y)>20||
    !first?.length||!second?.length||first.length>480||second.length>480||
    !a.planRatio||a.planRatio!==b.planRatio||
    a.level.width!==b.level.width||a.level.height!==b.level.height||
    [a,b].some(s=>s.axes.length>100||!s.level.footprints?.length||s.level.viewScale||s.level.offset||
      !Number.isFinite(s.level.metersPerWidth)||!(s.level.metersPerWidth!>0)||
      !(s.level.width>0&&s.level.height>0)||s.level.purpose==='ceiling'||
      s.level.printScale!==undefined&&s.level.printScale!==s.planRatio))return;
  const marks=(s:SheetGeometry)=>{
    const map=new Map<string,Point|null>();
    for(const p of s.axes){
      const label=p.label.toUpperCase().trim();
      if(!/^(?:[A-Z]{1,2}|\d{1,3})(?:\.\d{1,2})?$/.test(label))continue;
      map.set(label,map.has(label)||!(p.x>0&&p.x<100&&p.y>0&&p.y<100)?null:p);
    }
    return map;
  };
  const left=marks(a),right=marks(b);
  for(const axis of ['x','y'] as const){
    const across=axis==='x'?'y':'x';
    const common:{label:string;p:Point;q:Point}[]=[];
    for(const [label,p] of left){
      const q=right.get(label);
      if(!p||!q||(/^\d/.test(label)!==(axis==='x'))||Math.abs(p[axis]-q[axis]-shift[axis])>.015)continue;
      common.push({label,p,q});
    }
    common.sort((x,y)=>x.p[axis]-y.p[axis]);
    if(common.length<4||!common.some(t=>t.label.includes('.'))||
      common[common.length-1].p[axis]-common[0].p[axis]<20||
      common.some(({p,q},i)=>Math.abs(p[across]-common[0].p[across])>.15||
        Math.abs(q[across]-common[0].q[across])>.15||i>0&&p[axis]-common[i-1].p[axis]<.25))return;
  }
  for(const d of ['x','y'] as const){
    const k=d==='x'?'y':'x';
    const runs=(walls:NonNullable<typeof first>,delta:Point)=>walls.filter(l=>Math.abs(l.a[d]-l.b[d])<.08&&
      Math.abs(l.a[k]-l.b[k])>=8&&[l.a,l.b].every(p=>p[d]>10&&p[d]<90&&p[k]>3&&p[k]<97))
      .map(l=>({mid:(l.a[d]+l.b[d])/2+delta[d],lo:Math.min(l.a[k],l.b[k])+delta[k],hi:Math.max(l.a[k],l.b[k])+delta[k]}));
    const lhs=runs(first,{x:0,y:0}),rhs=runs(second,shift),seen:number[]=[];
    for(const p of lhs){
      const matches=rhs.filter(q=>Math.abs(p.mid-q.mid)<=.12&&Math.min(p.hi,q.hi)-Math.max(p.lo,q.lo)>=8);
      if(matches.length!==1)continue;
      if(seen.some(x=>Math.abs(x-p.mid)>=15))return shift;
      seen.push(p.mid);
    }
  }
}
