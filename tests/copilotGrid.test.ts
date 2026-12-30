import { describe,expect,it } from 'vitest';
import type { Input } from '../lib/copilot/contracts';
import { gridOf,matchGrids } from '../vercel-app/lib/copilot-grid';

type Line=NonNullable<Input['analysis']>['lines'][number];
const columns:Line[]=[12,21,33,39,49,66,75].map((x,i)=>[x,10,String(37-i)]);
const rows:Line[]=[21,33,45,57].map((y,i)=>[81,y,'KLMN'[i]]);
const lines=[...columns,...rows];
function sheet(lines:Line[],width=1200,height=800):Input {
  return {task:'plan',projectId:'demo',lang:'en',analysis:{width,height,lines,features:[]}};
}

describe('Comparison of printed structural grids',()=>{
  it('matches ordered axes after translation, even with a different paper size and relocated ends',()=>{
    const drawing=gridOf(sheet(lines))!;
    const shifted:Line[]=lines.map(([x,y,label],i)=>[
      (x+5+(i===2 ? .01 : 0)+(x===81?2:0))/1.2,
      (y+8+(y===10?6:0))/1.25,label,
    ]);
    shifted.push([15,23,'22.5'],[53,10,'12′'],[74,60,'ROOM 3'],[41,79,'Z']);
    const other=gridOf(sheet(shifted.reverse(),1440,1000))!;
    const match=matchGrids(drawing,other);
    expect(match).toMatchObject({vertical:7,horizontal:4});
    expect(match?.error).toBeCloseTo(.12*6/7);
    expect(matchGrids(other,drawing)).toEqual(match);
  });

  it('counts opposing bubbles only once and also recognizes lettered columns',()=>{
    const borders:Line[]=[...lines,...columns.map<Line>(([x,,s])=>[x,66,s]),...rows.map<Line>(([,y,s])=>[7,y,s])];
    const drawing=gridOf(sheet(borders))!;
    expect(matchGrids(drawing,gridOf(sheet(lines))!)).toEqual({vertical:7,horizontal:4,error:0});
    const transposed=gridOf(sheet(lines.map(([x,y,s])=>[y,x,s])))!;
    expect(matchGrids(transposed,transposed)).toMatchObject({vertical:4,horizontal:7});
    expect(matchGrids(drawing,transposed)).toBeUndefined();
  });

  it('requires both families and rejects incomplete, disordered or ambiguous views',()=>{
    expect(gridOf({...sheet([]),analysis:undefined,pages:[{page:1,text:'K L M N'}]})).toBeUndefined();
    expect(gridOf(sheet(lines,NaN))).toBeUndefined();
    expect(gridOf(sheet(columns))).toBeUndefined();
    expect(gridOf(sheet(lines.slice(0,-1)))).toBeUndefined();
    expect(gridOf(sheet(lines.filter((_,i)=>i!==3)))).toBeUndefined();
    expect(gridOf(sheet([...columns.map<Line>(([,y,s],i)=>[12+i*10,y,s]),...rows]))).toBeUndefined();
    expect(gridOf(sheet([...lines,[23,10,columns[1][2]]]))).toBeUndefined();
    expect(gridOf(sheet(lines.map(([x,y,s],i)=>[i===3?15:x,y,s])))).toBeUndefined();
    expect(gridOf(sheet([...columns,...rows.map<Line>(([,y,s])=>[47,y,s])]))).toBeUndefined();
    expect(gridOf(sheet([...lines,...columns.map<Line>(([x,,s])=>[x+3,64,s])]))).toBeUndefined();
  });

  it('never fits a subset, a reflection or a displaced interior axis by stretching the page',()=>{
    const a=gridOf(sheet(lines))!;
    for(const input of [
      sheet(lines.slice(1)),
      sheet(lines.map(([x,y,s])=>[100-x,y,s])),
      sheet(lines.map(([x,y,s])=>[x,y===33?34:y,s])),
      sheet(lines.map(([x,y,s])=>[x,y,/^\d+$/.test(s)?String(+s+1):s])),
      sheet(lines,1200,808),
    ]) {
      const b=gridOf(input)!;
      expect(b).toBeDefined();
      expect(matchGrids(a,b)).toBeUndefined();
    }
  });
});
