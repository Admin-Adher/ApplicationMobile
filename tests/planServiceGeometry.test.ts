import {describe,expect,it} from 'vitest';
import {technicalStrokes} from '../lib/copilot/plan-technical-layers';
import {addTechnicalFeatures,technicalRuns,type Detection} from '../lib/copilot/plan-technical-network';
import {technicalSelection} from '../lib/copilot/plan-technical-labels';
import {layerConnections} from '../lib/copilot/plan-connectivity';
import type {PlanFeature} from '../lib/copilot/plan-intelligence';

const page={width:1000,height:500,transform:[1,0,0,1,0,0]};
const water='Eau froide',air='Gaine de ventilation',fire='Réseau incendie';
const line=(x:number,y:number,u:number,v:number,label=water,layer='L')=>({a:{x,y},b:{x:u,y:v},label,layer});
function read(name:string){
  return technicalStrokes(page,{fnArray:[70,91,71],argsArray:[
    ['OC',{type:'OCG',id:'L'}],[20,[new Float32Array([0,10,10,1,40,10])]],[],
  ]},{L:name});
}

describe('Explicit service layers',()=>{
  it('distinguishes water services, air and fire across CAD exports',()=>{
    for(const [name,label] of [
      ['xref|P-DOMW-CW',water],['P-WS-CW',water],['PLB_EFS',water],['P-CW-N',water],
      ['P-PIPING-HW','Eau chaude'],['P-DOMW-HWR','Bouclage ECS'],['P-SANT-UNDG-E','Évacuation sanitaire'],
      ['M-HVAC-RETN-DUCT',air],['CVC_Gaine_Extraction',air],['M-DUCT-FLEX',air],['M-DUCT-STD-SUPP',air],
      ['F-SPRN-PIPE-N',fire],['Zone$0$F-WET-PIPE-E',fire],['FF-PIPE',fire],['Red de rociadores',fire],
    ])expect(read(name),name).toEqual([line(1,2,4,2,label)]);
  });
  it('rejects ambiguous utilities, symbol keys, phases of demolition and insulation',()=>{
    for(const name of ['FIRE','WATER','P-PIPE','P-DOMW','P-VENT-PIPE','A-WALL-FIRE','HVAC',
      'P-PIPING-CW-TEXT','P-DOMW-HW-DEMO','F-WET-PIPE-D','F-DRY-PIPE-HATCH','M-DUCT-INSUL',
      'M-HVAC-DUCT-SUPPLY-HIDDEN','FP-ANNO-NOTE','M-DETL-DUCT','P-PIPING-WASTE-VENT'])
      expect(read(name),name).toEqual([]);
  });
  it('keeps the feed, return, sprinkler heads and pipes separate in searches',()=>{
    const rows=[water,'Eau chaude','Bouclage ECS',fire,'Sprinkler'].map(label=>({label,kind:'network'}));
    for(const [q,n] of [['EFS',0],['CW',0],['ECS',1],['retour ECS',2],['hot water return',2],
      ['retorno de agua caliente',2],['sprinkler piping',3],['réseau de sprinklers',3],['sprinklers',4]] as const)
      expect(technicalSelection(q,rows),q).toEqual([rows[n]]);
  });
});

describe('Geometric evidence on a single layer',()=>{
  it('traces a repeated dash-dot pattern without snapping isolated ends or different layers',()=>{
    const rows=[line(3,5,3.5,5),line(3.6,5,3.7,5),line(3.8,5,4.3,5),line(4.4,5,4.5,5)];
    expect(technicalRuns(page,rows)).toMatchObject([{derived:true,polygon:[rows[0].a,rows[3].b]}]);
    for(const last of [line(4.5,5,4.6,5),line(4.4,5,4.5,5.1),{...rows[3],layer:'next'},{...rows[3],label:fire}])
      expect(technicalRuns(page,[...rows.slice(0,3),last])).toEqual([]);
    expect(technicalRuns(page,[line(4,5,6,5),line(6.1,5,8,5)])).toHaveLength(2);
  });
  it('uses the overlap of parallel walls, never an extension, at any page rotation',()=>{
    const walls=[line(2,10,10,10,air),line(9.8,11,2,11,air)];
    expect(technicalRuns(page,walls)).toMatchObject([{derived:true,polygon:[{x:2,y:10.5},{x:9.8,y:10.5}]}]);
    expect(technicalRuns(page,[line(2,10,2,26,air),line(2.5,10,2.5,26,air)]))
      .toMatchObject([{derived:true,polygon:[{x:2.25,y:10},{x:2.25,y:26}]}]);
    expect(technicalRuns(page,[walls[0],{...walls[1],layer:'return'}])).toHaveLength(2);
    expect(technicalRuns(page,[walls[0],line(4,11,8,11,air)])).toHaveLength(2);
  });
  it('needs stable flex width, direction, pitch and sufficient extent',()=>{
    const ribs=Array.from({length:10},(_,i)=>line(10+i*.1,5,10+i*.1,6,air));
    const runs=technicalRuns(page,ribs);
    expect(runs).toHaveLength(1);
    expect(runs[0].polygon).toHaveLength(10);
    expect(runs[0].polygon.every(p=>p.y===5.5)).toBe(true);
    expect(technicalRuns(page,ribs.filter((_,i)=>i!==4))).toEqual([]);
    expect(technicalRuns(page,ribs.map(s=>({...s,label:water})))).toEqual([]);
  });
  it('does not turn a fitted path and a projected crossing into a connection',()=>{
    const runs=technicalRuns(page,[...Array.from({length:6},(_,i)=>line(5+i*.5,5,5.4+i*.5,5,fire)),line(6,1,6,10,fire)]);
    const assigned=new Map<Detection,string>(),items:PlanFeature[]=[];
    addTechnicalFeatures(items,runs,8000,assigned);
    expect(items).toHaveLength(2);
    expect(layerConnections(page,runs,assigned,[{x:6,y:5,layer:'L',label:fire,radius:.1}],[])).toEqual([]);
    expect(JSON.stringify(items)).not.toContain('derived');
  });
});

describe('Filled CAD pipe geometry',()=>{
  const strip=(x:number,y:number,u:number,v:number)=>[0,x,y,1,x,y+1,1,u,v,4,0,x,y+1,1,u,v,1,u,v+1,4,4];
  function strokes(arr:number[],name='F-SPRN-PIPE',fill='#000000'){
    return technicalStrokes(page,{fnArray:[70,59,91,71],argsArray:[
      ['OC',{type:'OCG',id:'L'}],[fill],[26,[new Float32Array(arr)]],[],
    ]},{L:name});
  }
  it('recognises a pair of solid triangles only on a visible pipe layer',()=>{
    const pair=strip(50,50,100,50);
    expect(strokes(pair)).toEqual([{...line(5,10.1,10,10.1,fire),strip:true}]);
    expect(strokes(pair,'A-WALL')).toEqual([]);
    expect(strokes(pair,'F-SPRN-PIPE','#ffffff')).toEqual([]);
    expect(strokes(pair.slice(0,10))).toEqual([]);
    expect(strokes(strip(50,50,51,50))).toEqual([]);
    expect(strokes(strip(-10,50,100,50))).toEqual([]);
    expect(strokes(strip(50,50,100,60))).toEqual([]);
    pair[11]+=1;
    expect(strokes(pair)).toEqual([]);
  });
  it('requires an actual three-way contact and rejects a through crossing',()=>{
    const wires=[...strokes(strip(50,49.5,100,49.5)),...strokes(strip(100,49.5,150,49.5))];
    const branch={...line(10,10,10,20,fire),strip:true};
    const links=(rows:typeof wires)=>{
      const runs=technicalRuns(page,rows),assigned=new Map<Detection,string>();
      addTechnicalFeatures([],runs,8000,assigned);
      return layerConnections(page,runs,assigned,[],[]);
    };
    expect(links([...wires,branch])).toHaveLength(3);
    expect(links([...wires,{...branch,a:{x:10,y:2}}])).toEqual([]);
    expect(links([...wires,{...branch,a:{x:10,y:10.1}}])).toEqual([]);
    expect(links([...wires,branch].map(s=>({...s,label:'Eau sanitaire'})))).toEqual([]);
  });
  it('never assumes a temperature on mixed domestic piping layers',()=>{
    for(const n of ['P-DOMW-HPIP','P-DOMW-CPIP','P-DOMW-PIPE']){
      const rows=read(n).map(s=>({kind:'network',label:s.label}));
      expect(technicalSelection('eau sanitaire',rows)).toEqual(rows);
      expect(technicalSelection('eau chaude',rows)).toBeUndefined();
      expect(technicalSelection('eau froide',rows)).toBeUndefined();
    }
  });
  it('fits a regular flexible symbol without straightening an arbitrary bend',()=>{
    const rows=Array.from({length:16},(_,i)=>{
      const y=(k:number)=>5+[0,.2,0,-.2][k%4];
      return line(5+i*.05,y(i),5+(i+1)*.05,y(i+1),air);
    });
    expect(technicalRuns(page,rows)).toMatchObject([{derived:true,polygon:[{x:5,y:5},{x:5.8,y:5}]}]);
    rows[7].b.y=rows[8].a.y=5.1;
    expect(technicalRuns(page,rows)[0].derived).toBeUndefined();
  });
});

describe('Overlapping dimensions and services',()=>{
  it('requires visible sprinkler context and ink along the line',()=>{
    const names={L:'NW-PIPE LENGTHS',D:'NW-PIPE DIAMETERS',P:'NW-PIPE',T:'NW-SPRINKLER TEXT'};
    const ops={fnArray:[70,91,71],argsArray:[['OC',{type:'OCG',id:'L'}],[20,[new Float32Array([0,10,10,1,80,10])]],[]]};
    const sheet={width:1000,height:500,pixels:new Uint32Array(500000).fill(0xffffffff)};
    expect(technicalStrokes(page,ops,names)).toEqual([]);
    sheet.pixels.fill(0xff000000,10010,10080);
    expect(technicalStrokes(page,ops,names,sheet)).toEqual([]);
    sheet.pixels.fill(0xff0000ff,10010,10080);
    expect(technicalStrokes(page,ops,names,sheet)).toEqual([line(1,2,8,2,fire)]);
    expect(technicalStrokes(page,ops,{...names,T:'NW-TEXT'},sheet)).toEqual([]);
    expect(technicalStrokes(page,ops,{...names,D:'OTHER-NW-PIPE DIAMETERS'},sheet)).toEqual([]);
  });
  it('keeps long straight flex sequences selectable as one path',()=>{
    const rows=Array.from({length:200},(_,i)=>line(5+i*.05,10,5+i*.05,11,air));
    const runs=technicalRuns(page,rows);
    expect(runs).toHaveLength(1);
    expect(runs[0].polygon[0]).toEqual({x:5,y:10.5});
    expect(runs[0].polygon.at(-1)).toEqual({x:14.95,y:10.5});
  });
});

describe('Preserving real branches without adding symbol strokes',()=>{
  it('retains the two short elbows terminating a printed dashed run',()=>{
    const rows=[line(3,5.6,3,5),...Array.from({length:6},(_,i)=>line(3+i*.6,5,3.5+i*.6,5)),line(6.5,5,6.5,5.6)];
    const runs=technicalRuns(page,rows);
    expect(runs).toHaveLength(3);
    for(const s of [rows[0],rows[7]])expect(runs.some(r=>r.polygon[0].x===s.a.x&&r.polygon[1].x===s.b.x)).toBe(true);
  });
  it('follows long narrow outlines and centred tails, excluding nearby squares and arrow strokes',()=>{
    const rect=(x:number,w:number)=>new Float32Array([0,x,60,1,x+w,60,1,x+w,120,1,x,120,1,x,60]);
    const ops={fnArray:[70,91,71],argsArray:[['OC',{type:'OCG',id:'L'}],[20,[rect(10,4),rect(70,4),rect(130,4),rect(200,60)]],[]]};
    const rows=technicalStrokes(page,ops,{L:'M-DUCT'});
    const runs=technicalRuns(page,[...rows,line(1.2,24,1.2,28,air),line(30,8,32,12,air)]);
    expect(runs).toHaveLength(4);
    expect(runs.filter(r=>r.derived)).toHaveLength(3);
    expect(runs.some(r=>r.x===1.2&&r.y===26)).toBe(true);
  });
  it('rejects short transverse bars in air terminal symbols',()=>{
    const pair=new Float32Array([0,10,10,1,10,11,1,15,10,4,0,10,11,1,15,10,1,15,11,4,4]);
    const ops={fnArray:[70,91,71],argsArray:[['OC',{type:'OCG',id:'L'}],[26,[pair]],[]]};
    expect(technicalStrokes(page,ops,{L:'M-DUCT'})).toEqual([]);
  });
});

describe('Rigid service exports',()=>{
  it('handles phase-coded supply without adding demolition or notes',()=>{
    expect(read('M-HVAC-SUPP-N')[0].label).toBe(air);
    expect(read('M-HVAC-RETN-E')[0].label).toBe(air);
    const [leg]=read('M-HVAC-SUPP-N');
    expect(technicalRuns(page,[leg])).toEqual([]);
    expect(technicalRuns(page,[leg,{...leg,a:{...leg.a,y:3},b:{...leg.b,y:3}}])).toHaveLength(1);
    expect(read('M-HVAC-SUPP-D')).toEqual([]);
    expect(read('M-HVAC-RETN-NOTE')).toEqual([]);
  });
  it('matches parallel sides separated by a cap without extending either end',()=>{
    const r=technicalRuns(page,[line(1,2,1,6,air),line(1,6,1.3,6,air),line(1.3,6,1.3,2.1,air)]);
    expect(r).toMatchObject([{derived:true,polygon:[{x:1.15,y:2.1},{x:1.15,y:6}]}]);
  });
});
