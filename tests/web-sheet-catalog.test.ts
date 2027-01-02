import {describe,expect,it} from 'vitest';
import {sheetCatalog,openedSheetKind} from '../vercel-app/app/web/plan-reserve-workspace/sheet-catalog';
import {companionSheets} from '../vercel-app/app/web/plan-reserve-workspace/studio-model';
import {buildPlanLibraryModel} from '../vercel-app/app/web/plan-reserve-workspace/workspace-model';

const top={id:'a',building:'Tower 8',buildingId:'tower',project:'p',levelId:'upper',level:'R+1',
  name:'88.A51.70 Tower Nivel 02',filename:'',source:'btmedia://a',type:'pdf',revision:'',count:0};
const alias={...top,id:'b',name:'88.A91.81 Planta Constructiva Nivel 02',level:'R+2',
  building:'tower 8-niv2',buildingId:'annex',levelId:'orphan',source:'btmedia://b'};
const base={...top,id:'g',name:'Slab Level 01',level:'RDC',levelId:'low',source:'btmedia://g'};
const first={...base,id:'c',name:'801',source:'btmedia://c'};
const second={...base,id:'d',name:'802',source:'btmedia://d'};
const docs=[base,first,second,top,alias];

describe('drawing catalog',()=>{
  it('joins a corroborated level suffix for display only',()=>{
    const raw=JSON.stringify(docs);
    const catalog=sheetCatalog(docs);
    expect(catalog.get('b')?.buildingId).toBe('tower');
    expect(catalog.get('b')?.levelId).toBe('upper');
    expect(catalog.get('b')?.level).toBe('R+1');
    expect(JSON.stringify(docs)).toBe(raw);
    const model=buildPlanLibraryModel(docs.map(s=>({...s,...catalog.get(s.id)})),[
      {id:'r',plan_id:'b',plan_x:3,plan_y:5},{id:'s',plan_id:'d',plan_x:8,plan_y:11}]);
    expect(model.groups).toHaveLength(1);
    expect(model.planCount).toBe(5);
    expect(model.reserveCount).toBe(2);
    expect(model.pinnedCount).toBe(2);
  });
  it('keeps projects, unequal series, conflicting levels and ambiguous IDs separate',()=>{
    for(const extra of [[{...top,project:'q'}],[{...top,name:'66.A01 Tower Nivel 02'}],
      [{...top,name:'88.A01 Tower Nivel 03'}],[top,{...top,id:'x',buildingId:'other'}]]){
      expect(sheetCatalog([alias,...extra]).get('b')?.buildingId).toBe('annex');
    }
  });
  it('excludes room details in both directions without hiding other disciplines',()=>{
    const catalog=sheetCatalog(docs);
    const rows=docs.map(d=>({...d,...catalog.get(d.id)}));
    expect(companionSheets(rows[3],rows)).toEqual([rows[0]]);
    expect(companionSheets(rows[4],rows)).toEqual([rows[0]]);
    expect(companionSheets(rows[0],rows)).toEqual(rows.slice(3));
    expect(companionSheets(rows[1],rows)).toEqual([]);
    expect(sheetCatalog([base,first]).get('c')?.detail).toBe(false);
  });
  it('recognises technical titles and keeps opaque file names neutral',()=>{
    expect(sheetCatalog([{...first,filename:'MEP_CEILING_801.pdf'}]).get('c')?.kind).toBe('ceiling');
    expect(openedSheetKind('room','https://example.invalid/a_MEP_CELING_B.pdf')).toBe('ceiling');
    expect(openedSheetKind('room','https://example.invalid/item.pdf?name=ceiling')).toBe('room');
  });
});
