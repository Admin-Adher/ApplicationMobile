import type {ProjectedFloor} from './volume-geometry';

// Only the connections between the displayed storeys belong in an
// assembly. Isolated or exploded sheets retain their own departure marks.
export function flightView(scene:ProjectedFloor[],floor:ProjectedFloor,assembled:boolean){
  const edge={...floor.edge},visible:boolean[]=[];
  const stacked=assembled&&scene.length>1&&scene.some(f=>f.stairRuns.some(r=>r?.fold||r?.paired||r?.exterior));
  for(const [i,run] of floor.stairRuns.entries()){
    if(!run?.ascent)continue;
    const external=!!(run.fold||run.exterior);
    const active=!stacked||!external||(run.arrival?floor!==scene[0]:floor!==scene[scene.length-1]);
    const repeated=stacked&&run.arrival&&run.paired;
    visible[i]=active&&!repeated;
    if(!visible[i]||!run.fold||run.arrival)continue;
    for(const p of [...floor.stairs[i],...run.fold.lower,...run.landing??[]]){
      edge.top=Math.min(p.y,edge.top);edge.bottom=Math.max(p.y,edge.bottom);
      edge.left=Math.min(p.x,edge.left);edge.right=Math.max(p.x,edge.right);
    }
  }
  return {edge,visible};
}
