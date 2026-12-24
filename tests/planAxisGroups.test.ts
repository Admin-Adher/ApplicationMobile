import { describe, expect, it } from 'vitest';
import { groupPlanAxes } from '../lib/copilot/plan-axis-groups';
import type { PlanFeature } from '../lib/copilot/plan-intelligence';

function mark(label:string,x:number,y:number):PlanFeature{
  return {id:label+'-'+x+'-'+y,kind:'symbol',axis:true,label,x,y};
}
function pair(label:string,y:number,left=10,right=90):PlanFeature[]{
  return [mark(label,left,y),mark(label,right,y)];
}
const cross=[mark('S',18,12),mark('T',47,12),mark('U',82,12)];

describe('Grouping opposite grid markers for display',()=>{
  it('joins parallel ends, keeps decimals distinct and retains the original representative metadata',()=>{
    const sheet=[...pair('18',20),...pair('17.2',38,12),...pair('17.1',49,12),...pair('17',71),...cross];
    const original=sheet.map((f,i)=>({...f,extra:i}));
    const saved=JSON.stringify(original);
    const grouped=groupPlanAxes(original);
    expect(grouped.map(f=>f.label)).toEqual(['18','17.2','17.1','17','S','T','U']);
    expect(grouped[1]).toMatchObject({extra:2,id:original[2].id,x:12,y:38,axisEnds:[{x:12,y:38},{x:90,y:38}]});
    expect(grouped.filter(f=>f.axisEnds)).toHaveLength(4);
    expect(grouped.every(f=>!f.polygon)).toBe(true);
    expect(grouped[4]).toBe(original[8]);
    expect(JSON.stringify(original)).toBe(saved);
    expect(groupPlanAxes(grouped)).toEqual(grouped);
  });
  it('keeps the approved endpoint if it is the second point in the drawing',()=>{
    const sheet=[...pair('25',25),...pair('26',42),...cross];
    sheet[1].confirmed=true;
    const result=groupPlanAxes(sheet).find(f=>f.label==='25');
    expect(result).toMatchObject({confirmed:true,id:sheet[1].id,axisEnds:[{x:90,y:25},{x:10,y:25}]});
  });
  it('joins a partial bay and handles order changes in tilted drawings',()=>{
    const sheet=[...pair('31',16,10,46),...pair('32',26).reverse(),...pair('33',54),...cross];
    const turned=sheet.map(f=>({...f,x:88-f.y+.075*f.x,y:f.x+.02*f.y}));
    const result=groupPlanAxes(turned.reverse());
    expect(result.filter(f=>f.axisEnds).map(f=>f.label).sort()).toEqual(['31','32','33']);
    expect(result.find(f=>f.label==='31')?.axisEnds).toEqual([{x:75.45,y:46.32},{x:72.75,y:10.32}]);
  });
  it('never pairs a translated copy of another view, even when both sets have aligned rows',()=>{
    const wing=[mark('P',8,28),mark('Q',8,42),mark('R',8,65),mark('20',15,10),mark('21',23,10)];
    const copy=wing.map(f=>mark(f.label,f.x+45,f.y));
    const duplicated=[...wing,...copy];
    expect(groupPlanAxes(duplicated)).toEqual(duplicated);
    const third=wing.map(f=>mark(f.label,f.x+23,f.y+24));
    expect(groupPlanAxes([...duplicated,...third])).toEqual([...duplicated,...third]);
  });
  it('does not connect multiple wings with unrelated duplicated codes, a short echo or a stray point',()=>{
    const split=[mark('7',8,24),mark('7',63,56),mark('A',20,16),mark('A',31,65),
      mark('8',27,24),mark('8',27,28),...cross];
    expect(groupPlanAxes(split)).toEqual(split);
    const paired=[...pair('X',36),...pair('Y',65),mark('51',31,15),mark('52',72,15)];
    const extra=[...paired,mark('X',12,78),mark('Y',89,83)];
    expect(groupPlanAxes(extra)).toEqual(extra);
  });
  it('matches decimal comma and prime glyphs without absorbing the parent code',()=>{
    const sheet=[mark('23,1',10,20),mark('23.1',90,20),mark("23'",10,40),mark('23′',90,40),
      mark('23',65,61),...cross];
    const result=groupPlanAxes(sheet);
    expect(result.filter(f=>f.axisEnds).map(f=>f.label)).toEqual(['23,1',"23'"]);
    expect(result.find(f=>f.label==='23')?.axisEnds).toBeUndefined();
  });
  it('abstains when independent geometry is absent or records come from another sheet',()=>{
    const row=[...pair('12',20),...pair('13',34),...pair('14',73)];
    expect(groupPlanAxes(row)).toEqual(row);
    const orphan=[...pair('11',22),...cross,mark('V',40,8)];
    expect(groupPlanAxes(orphan)).toEqual(orphan);
    const external=[...row,...cross.map(f=>({...f,reference:'detail'}))];
    expect(groupPlanAxes(external)).toEqual(external);
  });
});
