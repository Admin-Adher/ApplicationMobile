import type { FeatureKind, PlanFeature, comparePlans } from './plan-intelligence';

// A plan list has a substantial header before the first row. Keep its
// visible neighbours ready without laying out the entire sheet on Android.
export const planListWindow = {
  initialNumToRender: 4, maxToRenderPerBatch: 4, windowSize: 3,
} as const;

export const featureGroup = (f: PlanFeature): FeatureKind | 'zone' | 'axis' =>
  f.candidate ? 'zone' : f.axis ? 'axis' : f.kind;

export function featureCounts(features: PlanFeature[]) {
  const counts = new Map<ReturnType<typeof featureGroup>, number>();
  for (const f of features) {
    const group = featureGroup(f);
    counts.set(group, (counts.get(group) ?? 0) + 1);
  }
  return counts;
}

type Row = {key:string} & ({title:string} | {from:PlanFeature;to:PlanFeature} | {side:'A'|'B'; item:PlanFeature});

export function comparisonRows(diff: ReturnType<typeof comparePlans> | undefined, emptySide: boolean,
  labels: {moved:string; removed:string; added:string}) {
  const rows: Row[] = [];
  if (!diff || emptySide) return rows;
  rows.push({key:'moved', title:labels.moved+' · '+diff.moved.length});
  for (const {from,to} of diff.moved) rows.push({key:'m:'+from.id, from,to});
  rows.push({key:'removed', title:labels.removed+' · '+diff.removed.length});
  for (const item of diff.removed) rows.push({key:'a:'+item.id, side:'A',item});
  rows.push({key:'added', title:labels.added+' · '+diff.added.length});
  for (const item of diff.added) rows.push({key:'b:'+item.id, side:'B',item});
  return rows;
}
