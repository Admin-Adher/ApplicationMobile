import type { PlanFeature } from './plan-intelligence';
import { groupPlanAxes } from './plan-axis-groups';

// Keep primes and decimal separators meaningful. General text search folds
// punctuation, which would otherwise collapse A and A′ or 7 and 7.5.
export function axisKey(value:string) {
  return value.trim().toUpperCase().replace(/[,]/g,'.').replace(/[’‘′]/g,"'").replace(/[″"]/g,"''");
}

export function matchesAxisLabel(label:string,query:string) {
  const key=axisKey(label);
  const target=axisKey(query.replace(/^(?:axes?|ejes?|grid(?:\s+lines?)?)(?:\s+|$)/i,''));
  if (!target) return true;
  if (/^(?:\d{1,4}(?:\.\d{1,2})?[A-Z]?|[A-Z]{1,2}(?:\.?\d{1,3})?)'{0,2}$/.test(target))
    return key===target;
  return key.startsWith(target);
}

function byCode(a:PlanFeature,b:PlanFeature) {
  const parts=(s:string)=>axisKey(s).match(/\d+(?:\.\d+)?|[^\d]+/g) ?? [];
  const left=parts(a.label),right=parts(b.label);
  for(let i=0;i<Math.max(left.length,right.length);i++){
    const x=left[i]||'',y=right[i]||'';
    if(x===y)continue;
    return x && y && /^\d/.test(x) && /^\d/.test(y) && +x!==+y ? +x-+y : x<y?-1:1;
  }
  return a.y-b.y || a.x-b.x;
}

export function planFeatureView<T extends PlanFeature>(items:T[]) {
  const main:T[]=[],axes:T[]=[];
  for(const item of items)(item.axis && item.kind==='symbol' ? axes:main).push(item);
  return {main,axes:groupPlanAxes(axes).slice().sort(byCode)};
}
