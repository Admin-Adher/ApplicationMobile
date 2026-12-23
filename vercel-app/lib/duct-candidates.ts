import type { DuctCandidates } from '../../lib/plan-progress/detection';

// AI coordinates are relative to the full rendered page, normalised per axis.
// Do not extrapolate, clamp out-of-frame paths or join separated bad vertices.
export function parseDuctCandidates(value: unknown): DuctCandidates | null {
  if (!value || typeof value !== 'object') return null;
  const {ducts,partial}=value as Record<string,unknown>;
  if (!Array.isArray(ducts) || typeof partial!=='boolean') return null;
  const result:DuctCandidates={ducts:[],partial:partial || ducts.length>32};
  const seen=new Set<string>();
  for (const raw of ducts.slice(0,32)) {
    const coords:unknown=raw?.xy;
    if (!Array.isArray(coords) || coords.length<4 || coords.length>64 || coords.length%2 ||
        !coords.every(n=>Number.isFinite(n) && n>=0 && n<=1000)) {
      result.partial=true;
      continue;
    }
    const points:{x:number;y:number}[]=[];
    for (let i=0;i<coords.length;i+=2) {
      const prev=points.at(-1),x=coords[i],y=coords[i+1];
      if (!prev || Math.hypot(x-prev.x,y-prev.y)>=1) points.push({x,y});
    }
    if (points.length<2 || new Set(points.map(p=>p.x+','+p.y)).size!==points.length) {
      result.partial=true;
      continue;
    }
    const key=JSON.stringify(points);
    if (seen.has(key)) continue;
    seen.add(key);
    seen.add(JSON.stringify([...points].reverse()));
    const width=raw.width;
    result.ducts.push({points,...(Number.isFinite(width) && width>=0.1 && width<=150 ? {width}: {})});
  }
  return ducts.length && !result.ducts.length ? null : result;
}
