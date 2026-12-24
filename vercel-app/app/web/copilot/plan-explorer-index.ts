import type { FeatureKind, LocatedFeature } from '../../../../lib/copilot/plan-intelligence';
import { categories } from './plan-layer';

type Group = FeatureKind | 'zone';

// Keep the printed category/position order, including candidates. Never sort
// the source in place: the comparison and editor share these same features.
export function indexElements(items: LocatedFeature[]) {
  const all = items.slice().sort((a,b) =>
    categories.indexOf(a.kind)-categories.indexOf(b.kind) || a.y-b.y || a.x-b.x);
  const groups = new Map<Group, LocatedFeature[]>();
  for (const item of all) {
    const key = item.candidate ? 'zone' : item.kind;
    const bucket = groups.get(key);
    if (bucket) bucket.push(item);
    else groups.set(key,[item]);
  }
  return {all,groups};
}
