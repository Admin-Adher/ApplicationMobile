import {describe,expect,it} from 'vitest';
import {sheetCatalog,groupSheetLevels,defaultSheet,overviewFor,roomHintsFor,zoneSuggestions,zoneKey} from '../vercel-app/app/web/plan-reserve-workspace/sheet-catalog';

const top={id:'a',building:'Tower 8',buildingId:'tower',project:'p',levelId:'high',level:'R+1',
  name:'88.A51.70 Tower Nivel 02',filename:'',source:'btmedia://a',type:'pdf'};
const construction={...top,id:'b',name:'88.A91.81 Planta Constructiva Nivel 02',level:'R+2',
  building:'Tower 8-niv2',buildingId:'annex',levelId:'orphan',source:'btmedia://b'};
const base={...top,id:'g',name:'Slab Level 01',level:'RDC',levelId:'low',source:'btmedia://g'};
const first={...base,id:'c',name:'801',source:'btmedia://c'};
const second={...base,id:'d',name:'802',source:'btmedia://d'};
const docs=[construction,second,top,first,base];
const index=sheetCatalog(docs);
const rows=docs.map(d=>{
  const v=index.get(d.id)!;
  return {...d,...v,readerRoom:v.room,readerKind:v.kind,readerDetail:v.detail};
});

describe('floor navigation',()=>{
  it('orders overviews and rooms without losing document identity',()=>{
    const groups=groupSheetLevels(rows);
    expect(groups.map(g=>g.label)).toEqual(['RDC','R+1']);
    expect(groups[0].rooms.map(d=>d.id)).toEqual(['c','d']);
    expect(groups[1].general.map(d=>d.id)).toEqual(['a','b']);
    expect(defaultSheet(rows)?.id).toBe('g');
    expect(defaultSheet(groups[1].all)?.id).toBe('a');
    expect(defaultSheet([rows[1]])?.id).toBe('d');
    expect(defaultSheet([])).toBeUndefined();
  });
  it('does not merge conflicting IDs or infer a discipline from a sheet code',()=>{
    expect(groupSheetLevels([top,{...top,levelId:'x'}])).toHaveLength(2);
    expect(sheetCatalog([{...top,name:'88.A51.70 Other Nivel 02'}]).get('a')?.kind).toBe('other');
    expect(sheetCatalog([{...top,name:'88.A51.70 Tower Nivel 02 Ceiling'}]).get('a')?.kind).toBe('ceiling');
  });
  it('offers only a unique same-level overview and never swaps the original source',()=>{
    expect(overviewFor(rows[0],rows)?.id).toBe('a');
    expect(rows[0].source).toBe('btmedia://b');
    expect(overviewFor(rows[2],rows)).toBeUndefined();
    expect(overviewFor(rows[0],[...rows,{...rows[2],id:'e'}])).toBeUndefined();
    for(const delta of [{levelId:'low'},{project:'q'},{buildingId:'other'},{type:'image'},{source:''},{levelId:''}]){
      expect(overviewFor(rows[0],[{...rows[2],...delta}])).toBeUndefined();
    }
  });
  it('proposes only rooms from the selected floor and removes existing zones',()=>{
    const hints=roomHintsFor(docs,index);
    expect(hints).toHaveLength(2);
    expect(zoneSuggestions([...hints,...hints],'tower','low',[])).toEqual(['Chambre 801','Chambre 802']);
    expect(zoneSuggestions(hints,'tower','high',[])).toEqual([]);
    expect(zoneSuggestions(hints,'annex','low',[])).toEqual([]);
    expect(zoneSuggestions(hints,'tower','low',[],'802')).toEqual(['Chambre 802']);
    for(const name of ['801','Chambre 801','Habitación 801','Room 801','Ch. 801']){
      expect(zoneSuggestions(hints,'tower','low',[{name}])).toEqual(['Chambre 802']);
    }
    expect(zoneKey('Office 801')).toBe('OFFICE 801');
    expect(sheetCatalog([{...first,name:'Room 705'}]).get('c')?.room).toBe('705');
    expect(sheetCatalog([first]).get('c')?.room).toBeUndefined();
  });
});
