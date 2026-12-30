// Display heights in metres above finished floor. No floor-to-floor
// distance or wall thickness is inferred from this profile.
export const dimensionNames=['ceiling','opening','wardrobe','nightstand','headboard','headboardBase','tubRim','counter','basinRim'] as const;
export type FloorElevation=Record<typeof dimensionNames[number],number>;

export function parseElevation(raw:unknown):FloorElevation|undefined{
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==dimensionNames.length)return;
  const data=raw as Record<string,unknown>,out={} as FloorElevation;
  for(const key of dimensionNames){
    const v=data[key];
    if(!Object.prototype.hasOwnProperty.call(data,key)||typeof v!=='number'||!Number.isFinite(v)||
       Math.abs(v*1000-Math.round(v*1000))>.00001)return;
    out[key]=v;
  }
  const {ceiling,opening,wardrobe,nightstand,headboard,headboardBase,tubRim,basinRim,counter}=out;
  if(ceiling<2||ceiling>6||opening<1.8||opening>ceiling||wardrobe<1.2||wardrobe>ceiling||
    nightstand<.25||nightstand>1.1||headboardBase<0||headboardBase>nightstand||
    headboard<nightstand+.1||headboard>ceiling||tubRim<.3||tubRim>.9||counter<.45||
    counter>1.2||counter<=tubRim||basinRim<counter||basinRim>counter+.3||basinRim>1.35)return;
  return out;
}

export function elevationFromText(values:Partial<Record<keyof FloorElevation,string>>){
  const next={} as FloorElevation;
  for(const key of dimensionNames){
    const value=(values[key]??'').trim();
    if(!/^(?:\d(?:[.,]\d{1,3})?|[.,]\d{1,3})$/.test(value))return;
    next[key]=Number(value.replace(',','.'));
  }
  return parseElevation(next);
}
