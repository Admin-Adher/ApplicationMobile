import { describe,expect,it } from 'vitest';
import { extractPlan, isPlanCallout } from '../lib/copilot/plan-extract';
import type { Operators } from '../lib/copilot/plan-extract-vector';

const view={width:1000,height:500,scale:1,transform:[1,0,0,-1,0,500]};
const empty={fnArray:[],argsArray:[]};
function text(str:string,x:number,y:number) {
  return {str,height:10,width:32,transform:[10,0,0,10,x-16,500-y-3.6]};
}
function names(rows:ReturnType<typeof text>[]) {
  return extractPlan(view,rows,empty).features.filter(f=>f.kind==='room').map(f=>f.label);
}

describe('Room tags in construction drawings',()=>{
  it('distinguishes a numbered space from an unnumbered technical term',()=>{
    expect(names([
      text('VESTIAIRES',100,50),text('R12',100,62),
      text('SERVICIO',200,100),text('SANITARIO',200,112),text('B15',200,124),
      text('MEETING ROOM',350,100),text('3',350,112),text('C05',350,124),
      text('MEP',460,150),text('SANITARIO',490,230),text('ACCESO',500,325),
      text('ACCESO',620,300),text('31-01',620,312),
      text('SALA DE REUNIÓN - PLANTAS',860,120),
    ])).toEqual(['VESTIAIRES R12','SERVICIO SANITARIO B15','MEETING ROOM 3 C05','ACCESO 31-01']);
  });
  it('matches code, printed area and name by alignment when stored out of order',()=>{
    expect(names([
      text('304',110,80),text('24 m²',110,92),text('DIRECTION',110,68),
      text('305',210,80),text('12 m²',210,92),text('COMPTABILITÉ',210,56),text('INTERNE',210,68),
      text('306',310,80),text('18 m²',310,92),text('ÉQUIPE',380,68),
      text('307',410,80),text('3 m²',410,140),text('ÉQUIPE',410,68),
    ])).toEqual(['DIRECTION 304','COMPTABILITÉ INTERNE 305']);
  });
  it('keeps job titles, dimensions, and entries in a materials key out of rooms',()=>{
    expect(names([
      text('SPA',100,50),text('DIRECTOR',100,62),
      text('ACCESO',200,100),text('2.50',200,112),
      text('PARED LIVIANA',310,80),text('LOSA ESTRUCTURAL',310,92),text('JARDÍN INTERNO',310,104),
      text('SPA',400,110),text('JARDÍN',500,230),text('JARDÍN INTERNO',600,230),text('19',600,242),
    ])).toEqual(['SPA','JARDÍN','JARDÍN INTERNO 19']);
    const key=extractPlan(view,[
      text('SALIDA DE DRENAJE A PISO',580,440),text('LOSA ESTRUCTURAL',720,455),text('JARDIN INTERNO',580,465),
    ],empty);
    expect(key.features).toEqual([]);
    expect(key.lines[2][2]).toBe('JARDIN INTERNO');
  });

  // One solid dot and one segment, in PDF coordinates.
  const disc=[0,103,300,2,103,301.657,101.657,303,100,303,
    2,98.343,303,97,301.657,97,300,2,97,298.343,98.343,297,100,297,
    2,101.657,297,103,298.343,103,300,4];
  const leader=[0,100,300,1,100,372];
  const labels=[text('CUARTO',100,108),text('B34',100,120)];
  function tag(ops:Operators) {
    return extractPlan(view,labels,ops).features.find(f=>f.kind==='room')!;
  }
  it('anchors on the printed dot, preserving the correction key and text coordinates',()=>{
    const source=tag(empty);
    const ops={fnArray:[91,91],argsArray:[[23,[disc]],[20,[leader]]]};
    expect(tag(ops)).toMatchObject({label:'CUARTO B34',id:source.id,x:10,y:40});
    expect(extractPlan(view,labels,ops).lines[0]).toEqual([10,21.6,'CUARTO']);
    const form={fnArray:[74,91,91,75],argsArray:[[[1,0,0,1,20,-10]],[23,[disc]],[20,[leader]],[]]};
    const shifted=[text('CUARTO',120,118),text('B34',120,130)];
    expect(extractPlan(view,shifted,form).features[0]).toMatchObject({x:12,y:42});
  });
  it('follows lateral leaders on either side of a numbered label, including an elbow in either order',()=>{
    const lateral=[0,100,300,1,160,300];
    const leg=[0,100,300,1,100,260];
    const end=[0,100,260,1,160,260];
    function read(y:number,paths:number[][]) {
      const rows=[text('CUARTO',187.5,y-6),text('B34',187.5,y+6)];
      return extractPlan(view,rows,{fnArray:[91,...paths.map(()=>91)],
        argsArray:[[23,[disc]],...paths.map(p=>[20,[p]])]}).features[0];
    }
    expect(read(200,[lateral])).toMatchObject({x:10,y:40});
    expect(read(240,[leg,end])).toMatchObject({x:10,y:40});
    expect(read(240,[end,leg])).toMatchObject({x:10,y:40});
    expect(read(240,[leg])).toMatchObject({x:18.75});
    expect(read(210,[lateral])).toMatchObject({x:18.75});
    expect(read(240,[leg,end,end])).toMatchObject({x:18.75});
    const rows=[text('CUARTO',42.5,194),text('B34',42.5,206)];
    const mirror={fnArray:[91,91],argsArray:[[23,[disc]],[20,[[0,100,300,1,70,300]]]]};
    expect(extractPlan(view,rows,mirror).features[0]).toMatchObject({x:10,y:40});
  });
  it('uses the printed area under the code and preserves text and correction IDs',()=>{
    const rows=[text('16 m²',100,132),...labels];
    const ops={fnArray:[91,91],argsArray:[[23,[disc]],[20,[[0,100,300,1,100,362]]]]};
    const original=extractPlan(view,rows,empty);
    const page=extractPlan(view,rows,ops);
    expect(page.features[0]).toMatchObject({id:original.features[0].id,x:10,y:40});
    expect(page.lines).toEqual(original.lines);
    expect(extractPlan(view,labels,ops).features[0]).toEqual(tag(empty));
  });
  it('does not follow orphan lines, disconnected dots, hollow circles or ambiguous anchors',()=>{
    const source=tag(empty);
    expect(tag({fnArray:[91],argsArray:[[20,[leader]]]})).toEqual(source);
    expect(tag({fnArray:[91,91],argsArray:[[20,[disc]],[20,[leader]]]})).toEqual(source);
    expect(tag({fnArray:[91,91],argsArray:[[23,[disc]],[20,[[0,100,304,1,100,372]]]]})).toEqual(source);
    expect(tag({fnArray:[59,91,91],argsArray:[['#ffffff'],[23,[disc]],[20,[leader]]]})).toEqual(source);
    expect(tag({fnArray:[91,91,91],argsArray:[[23,[disc]],[20,[leader]],[20,[leader]]]})).toEqual(source);
  });
});

describe('Printed grid bubbles',()=>{
  const circle=[0,10,0,2,10,5.52285,5.52285,10,0,10,2,-5.52285,10,-10,5.52285,-10,0,
    2,-10,-5.52285,-5.52285,-10,0,-10,2,5.52285,-10,10,-5.52285,10,0,4];
  function bubbles(entries:[string,number,number][]) {
    const items=entries.map(([str,x,y])=>({...text(str,x,y),width:16,transform:[10,0,0,10,x-8,500-y-3.6]}));
    const ops={
      fnArray:entries.flatMap(()=>[74,91,75]),
      argsArray:entries.flatMap(([,x,y])=>[[[1,0,0,1,x,500-y]],[20,[circle]],[]]),
    };
    return extractPlan(view,items,ops).features;
  }
  it('keeps decimal and lettered grid names exactly as printed',()=>{
    const names=['A','B.3','C','12','11,5','11'];
    expect(names.every(isPlanCallout)).toBe(true);
    expect(['1:50','3.14 m','PLAN','A-15','Ø20'].some(isPlanCallout)).toBe(false);
    const axes=bubbles([['A',100,100],['B.3',100,165],['C',100,280],['12',200,50],['11,5',260,50],['11',310,50]]);
    expect(axes.map(f=>f.label)).toEqual(names);
    expect(axes.every(f=>f.kind==='symbol' && f.axis)).toBe(true);
    expect(extractPlan(view,[text('A',100,100),text('11.5',300,50)],empty).features).toEqual([]);
  });
  it('leaves repeated or isolated callouts as symbols without inferring an axis',()=>{
    const entries=bubbles([['35',100,100],['35',100,180],['35',100,250],['4.5',300,50]]);
    expect(entries).toHaveLength(4);
    expect(entries.some(f=>f.axis)).toBe(false);
  });
  it('recognises inclined rows with upright lettering and staggered subdivisions',()=>{
    const entries=bubbles([['12',100,90],['11.5',200,100],['11',300,110],['A',400,120],['B',400,240]]);
    expect(entries.every(f=>f.axis)).toBe(true);
    const staggered=bubbles([['A',120,100],['B',240,100],['C',360,100],['B.2',270,120]]);
    expect(staggered.every(f=>f.axis)).toBe(true);
    const notes=bubbles([['28',100,100],['155',200,100],['39',300,100]]);
    expect(notes.some(f=>f.axis)).toBe(false);
  });
});
