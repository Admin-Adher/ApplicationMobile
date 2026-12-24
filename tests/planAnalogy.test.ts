import {describe,expect,it} from 'vitest';
import {analogy} from '../lib/copilot/plan-analogy';

function rectangle(x:number,y:number,w:number,h:number){
  return [{x,y},{x:x+w,y},{x:x+w,y:y+h},{x,y:y+h}];
}

// Synthetic repeated bays. The generated plan has four copies of the
// same asymmetrical mark, but detail sheets for only three of them.
function example(){
  const columns=[10,34,58,82],w=200,h=200;
  const cells=new Array<string>(w*h).fill('A');
  const outlines=columns.map(x=>({polygon:rectangle(x-8,55,16,20)}));
  for(const x of columns)for(let y=78;y<110;y++)for(let u=-16;u<16;u++){
    if((u===-9&&y<99)||(y===98&&u<0)||(u>0&&u<9&&y>81&&y<90)||
       (u>3&&u<12&&y>99&&y<107&&(y+u)%3===1))cells[y*w+x*2+u]='M';
  }
  const sources=columns.slice(0,3).flatMap((x,i)=>{
    const reference='source-'+i;
    return [
      {category:'main',reference,polygon:outlines[i].polygon},
      {category:'left',reference,polygon:rectangle(x-8,39,7,15)},
      {category:'right',reference,polygon:rectangle(x+1,39,7,15)},
    ];
  });
  return {outlines,sources,texture:{w,h,cells:cells.join('')}};
}

describe('Registered detail analogy',()=>{
  it('returns only projected, generic review geometry and does not copy an identifier',()=>{
    const {texture,outlines,sources}=example();
    const before=JSON.stringify(sources);
    const result=analogy(texture,[...outlines,...outlines],sources);
    expect(result).toHaveLength(2);
    expect(result.map(r=>r.category)).toEqual(['left','right']);
    expect(result[0].x).toBeCloseTo(77.5);
    expect(result[1].x).toBeCloseTo(86.5);
    expect(JSON.stringify(result)).not.toContain('source-');
    expect(JSON.stringify(sources)).toBe(before);
  });
  it('requires independent, consistent, authorized registered examples',()=>{
    const {texture,outlines,sources}=example();
    expect(analogy(texture,outlines,sources.slice(0,6))).toEqual([]);
    expect(analogy(texture,outlines,sources.map(s=>({...s,reference:'same'})))).toEqual([]);
    expect(analogy(texture,outlines,sources.map((s,i)=>({...s,candidate:i<3})))).toEqual([]);
    expect(analogy(texture,outlines,sources.map((s,i)=>({...s,inferred:i<3})))).toEqual([]);
    sources[2].category='different';
    expect(analogy(texture,outlines,sources)).toEqual([]);
  });
  it('rejects dissimilar source shapes and omits already documented spaces',()=>{
    const {texture,outlines,sources}=example();
    expect(analogy(texture,outlines,[...sources,
      {category:'known',reference:'additional',polygon:rectangle(74,39,7,15)}])
      .map(r=>r.category)).toEqual(['right']);
    sources[1].polygon=rectangle(2,39,3,7);
    expect(analogy(texture,outlines,sources)).toEqual([]);
  });
  it('abstains for missing data, blank images, ruled grids and mismatched bays',()=>{
    const {texture,outlines,sources}=example();
    expect(analogy(undefined,outlines,sources)).toEqual([]);
    for(const cells of ['A','R'.repeat(40000),'B'.repeat(40000),'AAAM'.repeat(10000),
      texture.cells.split('').map((s,i)=>i%200>144?'A':s).join('')]){
      expect(analogy({...texture,cells},outlines,sources)).toEqual([]);
    }
    outlines[0].polygon[0].x=NaN;
    expect(analogy(texture,outlines,sources)).toEqual([]);
  });
});
