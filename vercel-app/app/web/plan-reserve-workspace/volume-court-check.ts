import type { SheetPixels } from '../../../../lib/copilot/plan-extract-raster';
import type { PlanAnalysis } from '../../../../lib/copilot/plan-intelligence';
import type { VolumeLevel } from './volume-geometry';
import type { VolumeReport, auditVolume } from './volume-audit';
import { clearAisle, restoreBoundary } from './volume-boundary';
import { serviceBay } from './volume-service-bay';
import { facingTracks } from './volume-facing-tracks';

type Options=NonNullable<Parameters<typeof auditVolume>[2]>;

// Recheck the rendered surfaces, including the pool deck added after the
// initial wall audit. Keep the original trace counts and door diagnostics.
// A local vote or an explicit watch must always take precedence.
export function checkCourt(sheet:SheetPixels,level:VolumeLevel,analysis:PlanAnalysis,
    report:VolumeReport,options:Options,inspect:typeof auditVolume) {
  const prior={level,report};
  if(level.envelope?.kind!=='garden'||analysis.partial||options.conservative||options.watch?.length||
    !report.remaining||!report.sites||report.sites.length!==report.remaining+report.repaired||
    !report.sites.some(q=>q.kind==='outline'&&q.status==='review')||
    level.rooms.some(r=>r.confirmed))return prior;
  const joined=restoreBoundary(sheet,level,analysis);
  if(joined===level)return prior;
  const glazed=facingTracks(sheet,joined);
  const candidate=serviceBay(sheet,clearAisle(sheet,glazed,analysis.lines),analysis.lines);
  const check=inspect(sheet,candidate,options).report;
  const sites=report.sites;
  if(check.repaired||!check.sites||check.sites.length!==check.remaining||check.remaining>=report.remaining)return prior;
  const pending=sites.filter(s=>s.status==='review');
  const resolved=pending.slice();
  for(const s of check.sites){
    const i=resolved.findIndex(t=>t.kind===s.kind&&t.x===s.x&&t.y===s.y);
    if(i<0)return prior;
    resolved.splice(i,1);
  }
  if(!resolved.length||resolved.some(s=>s.kind!=='outline'||
      !level.rooms.some(r=>!r.axis&&!r.reference&&r.kind==='room'&&r.x===s.x&&r.y===s.y)))return prior;
  const issues=report.issues.map(i=>i.kind==='outline'?
    {...i,count:i.count+(i.status==='corrected'?1:-1)*resolved.length}:i).filter(i=>i.count>0);
  if(!issues.some(i=>i.kind==='outline'&&i.status==='corrected'))
    issues.push({kind:'outline',status:'corrected',count:resolved.length});
  return {level:candidate,report:{...report,issues,repaired:report.repaired+resolved.length,
    remaining:check.remaining,sites:sites.map(s=>resolved.includes(s)?{...s,status:'corrected' as const}:s)}};
}
