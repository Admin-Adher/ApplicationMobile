import type { Point } from '../../../../lib/copilot/plan-intelligence';
import type { SheetGeometry } from './volume-source';
import type { WallTrace } from './volume-walls';

// The centre of a grid bubble can slide along its axis between sheets.
// Only its perpendicular coordinate locates the actual gridline.
// Use this alternative only with independent long wall evidence, a common
// scale, non-ambiguous labels and matching outer spans in both directions.
export function gridRegistration(base:SheetGeometry,second:SheetGeometry):Point|undefined {
  const anchors=(sheet:SheetGeometry)=>{
    const rows=new Map<string,Point|null>();
    for(const axis of sheet.axes) {
      const key=axis.label.toUpperCase().trim();
      if(!/^(?:[A-Z]{1,2}|\d{1,3})$/.test(key)||!(axis.x>=0&&axis.x<=100&&axis.y>=0&&axis.y<=100))continue;
      rows.set(key,rows.has(key)?null:axis);
    }
    return rows;
  };
  const left=anchors(base),right=anchors(second);
  function offset(axis:'x'|'y'){
    const across=axis==='x'?'y':'x';
    const rows:Array<{a:Point;b:Point}>=[];
    for(const [key,a] of left) {
      const b=right.get(key);
      if(a&&b&&(/^\d/.test(key)===(axis==='x')))rows.push({a,b});
    }
    if(rows.length<2)return;
    rows.sort((u,v)=>u.a[axis]-v.a[axis]);
    const lo=rows[0],hi=rows[rows.length-1];
    if(hi.a[axis]-lo.a[axis]<15 || rows.some(({a,b},i)=>
      (i>0&&(b[axis]<=rows[i-1].b[axis]||a[axis]<=rows[i-1].a[axis])) ||
      Math.abs(lo.a[across]-a[across])>.15||Math.abs(lo.b[across]-b[across])>.15))return;
    const start=lo.a[axis]-lo.b[axis],end=hi.a[axis]-hi.b[axis];
    if(Math.abs(start-end)>.1)return;
    const delta=(start+end)/2;
    const matches=rows.filter(({a,b})=>Math.abs(a[axis]-b[axis]-delta)<.1);
    // Interior gridlines sometimes change on setbacks. Never force them
    // to coincide by warping a level or copying rooms between storeys.
    if(matches.length*2<rows.length || rows.some(({a,b})=>Math.abs(a[axis]-b[axis]-delta)>2))return;
    return {delta,count:matches.length,total:rows.length};
  }
  const x=offset('x'),y=offset('y');
  if(!x||!y||x.count+y.count<5||(x.count+y.count)*5<(x.total+y.total)*3||
      Math.hypot(x.delta,y.delta)>20)return;
  const delta={x:x.delta,y:y.delta};
  const first=base.registrationWalls ?? base.level.structuralWalls;
  const secondWalls=second.registrationWalls ?? second.level.structuralWalls;
  if(!first?.length||!secondWalls?.length||first.length>480||secondWalls.length>480)return;
  // Require a shared structural line in the interior, not a title frame.
  const centre=(line:WallTrace,dim:'x'|'y')=>(line.a[dim]+line.b[dim])/2;
  for(const dim of ['x','y'] as const){
    const along=dim==='x'?'y':'x';
    const parallels=(walls:WallTrace[])=>walls.filter(w=>Math.abs(w.a[dim]-w.b[dim])<.08&&
      centre(w,dim)>10&&centre(w,dim)<90&&Math.abs(w.a[along]-w.b[along])>=8);
    const candidates=parallels(secondWalls);
    for(const a of parallels(first)) for(const b of candidates) {
      if(Math.abs(centre(a,dim)-centre(b,dim)-delta[dim])>.12)continue;
      const lo=Math.max(Math.min(a.a[along],a.b[along]),Math.min(b.a[along],b.b[along])+delta[along]);
      const hi=Math.min(Math.max(a.a[along],a.b[along]),Math.max(b.a[along],b.b[along])+delta[along]);
      if(hi-lo>=8)return delta;
    }
  }
}
