// PDF.js legacy 6.x constructPath operations. Distances below are in the
// *displayed* page coordinate system (crop, page rotation and forms applied).
type Matrix = ArrayLike<number>;
export type Operators = { fnArray: ArrayLike<number>; argsArray: ArrayLike<unknown[]> };
type Arc = { x: number; y: number; radius: number; dx: number; dy: number };
export type Circle = Pick<Arc,'x'|'y'|'radius'>;

export function compose([a,b,c,d,e,f]: number[], n: Matrix) {
  return [a*n[0]+c*n[1], b*n[0]+d*n[1], a*n[2]+c*n[3], b*n[2]+d*n[3],
    a*n[4]+c*n[5]+e, b*n[4]+d*n[5]+f];
}

function half(m: number[], path: Matrix, start: number): Arc | undefined {
  // Two cubic quarter turns with the control points of a circular arc.
  const [a,b,c,d,e,f] = m;
  const x = (i:number) => a*path[start+i]+c*path[start+i+1]+e;
  const y = (i:number) => b*path[start+i]+d*path[start+i+1]+f;
  const cx = (x(0)+x(14))/2, cy = (y(0)+y(14))/2;
  const rx = x(0)-cx, ry = y(0)-cy, dx = x(7)-cx, dy = y(7)-cy;
  const r = Math.hypot(rx,ry);
  if (!(r > 0) || Math.abs(Math.hypot(dx,dy)-r) > 0.035*r || Math.abs(dx*rx+dy*ry) > 0.035*r*r) return;
  const k = .552285;
  const near = (i:number,u:number,v:number) => Math.hypot(x(i)-cx-u,y(i)-cy-v) < .05*r;
  if (near(3,rx+k*dx,ry+k*dy) && near(5,dx+k*rx,dy+k*ry) &&
      near(10,dx-k*rx,dy-k*ry) && near(12,k*dx-rx,k*dy-ry))
    return {x:cx,y:cy,radius:r,dx,dy};
}

export function calloutCircles(view: number[], ops: Operators) {
  // A single arc (e.g. a door swing) isn't a callout. Find the opposite
  // half, either in the same path or in a separately transformed form.
  const arcs = new Map<string,Arc[]>(), circles: Circle[] = [];
  let m = view, visible = true, opaque = true;
  const stack: {m:number[];visible:boolean;opaque:boolean}[] = [];
  const {fnArray,argsArray} = ops;
  let budget = 100_000;
  for (let i=0; i<fnArray.length && i<1_200_000; i++) {
    const op = fnArray[i], args = argsArray[i];
    if (op===10 || op===74 || op===76) {
      if (stack.length>=256) return {circles, partial:true};
      stack.push({m,visible,opaque});
      if (op===74 && args[0]) m = compose(m,args[0] as Matrix);
    } else if (op===11 || op===75 || op===77) {
      const state = stack.pop();
      if (state) ({m,visible,opaque}=state);
    } else if (op===12) m = compose(m,args as number[]);
    else if (op===58) visible = args[0]!=='#ffffff';
    else if (op===92) visible = false;
    else if (op===9) {
      for (const [key,value] of args[0] as [string,number][]) if (key==='CA') opaque = value>0;
    } else if (op===91 && visible && opaque) {
      const [paint,paths] = args as [number,Matrix[]];
      if (paint<20 || paint>=28 || paint===22 || paint===23) continue;
      for (const path of paths) {
        if (!path || path[0]!==0 || path[3]!==2 || path[10]!==2) continue;
        const full = path[17]===2 && path[24]===2;
        const n = full ? 31 : 17;
        if (path.length!==n && !(path.length===n+1 && path[n]===4)) continue;
        for (let start=1; start+15<n; start+=14) {
          if (--budget<=0) return {circles, partial:true};
          const arc = half(m,path,start);
          if (!arc) continue;
          const {x,y,radius,dx,dy} = arc;
          const key = [x,y,radius].map(v=>Math.round(v*10)).join(',');
          const group = arcs.get(key) || [];
          const match = group.find(other=>Math.hypot(other.dx+dx,other.dy+dy)<radius*.04);
          if (match) {
            circles.push({x,y,radius});
            arcs.delete(key);
          } else if (group.length<16) {
            group.push(arc);
            arcs.set(key,group);
          }
        }
      }
    }
  }
  return {circles, partial:fnArray.length>1_200_000};
}
