import type { Lang } from '../../../../lib/copilot/contracts';
import type { ProjectedFloor } from './volume-geometry';
import { ceilingMarkLabel, type CeilingKind } from './volume-sheet-purpose';

// Screen-space badges only. The plan symbol identifies a position, not
// a verified diameter, mounting height, rotation or equipment model.
const glyphs:Record<CeilingKind,[string,string]>={
  fan:['#116578','M0 -1C-5 -6 4 -8 2 -4L0 -1 M1 0C8 -2 6 6 3 4L1 0 M-1 0C-2 7 -8 2 -5 1L-1 0'],
  light:['#925009','M-4 -4H4V4H-4Z M-4 -4L4 4 M-4 4L4 -4'],
  pendant:['#925009','M0 -5V-2 M-4 2Q0 -6 4 2Z M-1 4H1'],
  sprinkler:['#b12343','M0 -5V-2 M-4 -2H4 M0 1V5 M-2 1L-4 4 M2 1L4 4'],
  hatch:['#334b64','M-4 -4H4V4H-4Z M-4 4L4 -4'],
  returnAir:['#116578','M-5 -4H5V4H-5Z M-3 -1.3H3 M-3 1.3H3'],
  occupancy:['#603db0','M-5 0Q0 -7 5 0Q0 7 -5 0Z M0 -1V1'],
  sensor:['#603db0','M-4 2Q0 -2 4 2 M-5 -1Q0 -6 5 -1 M0 4H.1'],
  fireAlarm:['#b12343','M0 -5L5 4H-5Z M0 -1V.5 M0 2.4H.1'],
};
function Badge({kind}:{kind:CeilingKind}){
  const [color,d]=glyphs[kind];
  return <g>
    <circle r={8} fill={color} stroke="white" strokeWidth={1.6}/>
    <path d={d} stroke="white" strokeWidth={1.35} strokeLinecap="round" strokeLinejoin="round" fill="none"/>
  </g>;
}

export function CeilingMarkIcon({kind}:{kind:CeilingKind}){
  return <svg viewBox="-9 -9 18 18" width={18} height={18} aria-hidden="true"><Badge kind={kind}/></svg>;
}

type Props={floor:Pick<ProjectedFloor,'active'|'ceilingMarks'|'rise'>;lang:Lang;drawing?:boolean};
export function VolumeCeilingMarks({floor,lang,drawing=false}:Props){
  const marks=floor.ceilingMarks;
  if(!floor.active||!marks?.length)return null;
  const title=lang==='fr'?'Repères du plan de plafond':lang==='es'?'Símbolos del plano de techo':'Ceiling plan symbols';
  // In PDF overlay mode the raster is on the slab. In 3D the illustrative
  // lift follows the active level, including height edits and orbit.
  return <g transform={'translate(0 '+(drawing?0:-floor.rise)+')'} pointerEvents="none" role="group" aria-label={title}>
    {marks.map(({kind,x,y},i)=>{
      // In tight clusters shrink the badge, never move the actual anchor.
      let space=18*18;
      for(let j=0;j<marks.length;j++){
        if(j===i)continue;
        const dx=x-marks[j].x,dy=y-marks[j].y;
        space=Math.min(space,dx*dx+dy*dy);
      }
      const label=ceilingMarkLabel(kind,lang);
      return <g key={i} transform={'translate('+x+' '+y+') scale('+Math.max(.5,Math.sqrt(space)/18)+')'}
        role="img" aria-label={label}>
        <title>{label}</title>
        <Badge kind={kind}/>
      </g>;
    })}
  </g>;
}
