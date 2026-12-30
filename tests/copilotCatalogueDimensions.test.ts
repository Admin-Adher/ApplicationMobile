import { beforeEach,describe,expect,it,vi } from 'vitest';
import type { Input,Lang } from '../lib/copilot/contracts';
import type { Row,Snapshot } from '../vercel-app/lib/copilot-data';
import type { SurveyLoader } from '../vercel-app/lib/copilot-survey';
import { compareCatalogue } from '../vercel-app/lib/copilot-catalogue';

const model=vi.hoisted(()=>vi.fn());
vi.mock('../vercel-app/lib/copilot-model',()=>({runModel:model}));
const admin={} as Parameters<typeof compareCatalogue>[0];
const question='Croise tous les plans pour comparer les dimensions de la chambre A-71 avant la pose des cloisons.';
type Drawing={pages:string[];building?:string;level?:string;ocr?:string;partial?:boolean};
const page=(text:string,building='Test A',level='R+1'):Drawing=>({pages:[text],building,level});

async function ask(drawings:Drawing[],prompt=question,lang:Lang='fr'){
  const input:Input={projectId:'demo',lang,task:'chat',question:prompt};
  const plans=drawings.map(({building,level},i)=>({id:'drawing-'+i,name:'Layout '+i,building,level}));
  const data:Snapshot={site:{id:'demo',name:'Demo'},plans,tasks:[],lots:[],companies:[],documents:[],reserves:[],visits:[]};
  const load:SurveyLoader=vi.fn(async(row:Row)=>{
    const d=drawings[plans.indexOf(row as typeof plans[number])];
    return {source:{kind:'plan' as const,id:row.id,label:row.name},memory:{version:0,revisions:[]},
      input:{...input,task:'plan' as const,planId:row.id,page:1,pageCount:d.pages.length,
        pages:d.pages.map((text,i)=>({text,page:i+1})),
        analysis:d.ocr?{width:840,height:600,features:[],partial:d.partial,
          lines:[[20,10,d.ocr] as [number,number,string]]}:undefined}};
  });
  const result=await compareCatalogue(admin,input,data,load,new AbortController().signal);
  expect(load).toHaveBeenCalledTimes(plans.length);
  expect(model).toHaveBeenCalledOnce();
  const request=model.mock.calls[0][1];
  expect(request.task).toBe('chat');
  expect(request.images).toEqual([]);
  expect(request.context.length).toBeLessThanOrEqual(34500);
  const context=JSON.parse(request.context);
  expect(context.sources.map((s:Row)=>s.n)).toEqual(context.sources.map((_:unknown,i:number)=>i+1));
  for(const conflict of context.dimensionConflicts)for(const reading of conflict.readings){
    expect(context.sources[reading.n-1].page).toBe(reading.page);
  }
  return {result,context};
}

beforeEach(()=>{
  model.mockReset();
  model.mockResolvedValue({text:'Les valeurs concordent.',citations:[1],remaining:731,limit:10_000});
});

describe('Dimensions in project-wide technical questions',()=>{
  it('finds an exact late annotation on another page ahead of noisy high-ranking numeric matches',async()=>{
    const noise=(question+' chambre A71 référence 71. ').repeat(40);
    const unrelated=Array.from({length:82},()=>page(noise+'\nChambre A71 3 × 6 m\nChambre A-710 4 × 7 m'));
    const {result,context}=await ask([...unrelated,{...page(''),pages:['Vue générale',noise.repeat(4)+'\nChambre A-71 3,35 × 5,15 m']}]);
    expect(context.coverage).toMatchObject({total:83,read:83,pages:84});
    expect(context.sources[0]).toMatchObject({page:2,label:'Layout 82',excerptClipped:true});
    expect(context.sources[0].excerpt).toContain('3,35 × 5,15 m');
    expect(context.dimensionConflicts).toEqual([]);
    expect(context.partial).toBe(true);
    expect(result.sources[0]).toMatchObject({id:'drawing-82',page:2});
    expect(result).toMatchObject({mode:'model',remaining:731,limit:10_000});
    expect(result.warning).toContain('Synthèse partielle');
    expect(JSON.stringify(result)).not.toContain('chambre A71 référence');
  });

  it('keeps both witnesses even when the model claims agreement and cites one sheet only',async()=>{
    const {result,context}=await ask([page('Titre'),{...page('Texte peu utile'),ocr:'Room A-71 325 cm × 4 m'},
      {...page(''),pages:['Vue','Chambre A-71 3,50 x 4,00 m']}]);
    expect(context.dimensionConflicts).toEqual([expect.objectContaining({building:'Test A',level:'R+1',
      room:'A-71',kind:'dimensions',readings:[
        expect.objectContaining({n:1,page:1,value:'325 cm × 4 m'}),
        expect.objectContaining({n:2,page:2,value:'3,50 x 4,00 m'}),
      ]})]);
    expect(result.text).toBe('Les valeurs concordent.');
    expect(result.reliability).toBe('ambiguous');
    for(const text of ['contradictoires','Test A','R+1','A-71','325 cm','3,50','p. 2'])expect(result.warning).toContain(text);
    expect(result.sources.map(s=>[s.id,s.page])).toEqual([['drawing-1',1],['drawing-2',2]]);
  });

  it('does not pool rooms across buildings, level signs, suffixes, physical quantities or unknown locations',async()=>{
    const {result,context}=await ask([
      page('Room A-71 3 x 4 m'),page('Room A-71 5 x 4 m','Test B'),page('Room A-71 6 x 4 m','Test A','R-1'),
      page('Room A-71A 7 x 4 m'),page('Room A71 1 × 2 m'),page('Room A-71 area 26 m²'),
      page('Room A-71 9 x 4 m',''),page('Room A-71 8 x 4 m',''),page('Room A-71 6 × 3 m','Test A','N/A'),
    ]);
    expect(context.dimensionConflictCount).toBe(0);
    expect(context.unlocatedDimensionPages).toBe(3);
    expect(context.sources.filter((s:Row)=>s.location===null)).toHaveLength(3);
    expect(result.warning).toContain('non renseigné');
    expect(result.warning).not.toContain('contradictoires');
  });

  it('reconciles equivalent units and swapped unnamed sides without assigning an axis',async()=>{
    const {result,context}=await ask([
      page('Room A-71 3.25 × 4 m'),page('Room A-71 4000 mm x 325 cm'),
      page('Room A-71 area 13 m²'),page('Room A-71 130000 cm²'),
      page('Room A-71 Width 3.25 m'),page('Room A-71 Length 4 m'),page('Room A-71 largeur 3250 mm'),
    ]);
    expect(context.dimensionConflicts).toEqual([]);
    expect(result.warning).not.toContain('contradictoires');
  });

  it.each([
    ['en','Compare the width of room A-71 across all plans','Conflicting dimensions'],
    ['es','Compara el ancho del dormitorio A-71 en todos los planos','Cotas contradictorias'],
  ] as const)('reports missing pages separately from verified discrepancies in %s',async(lang,prompt,warning)=>{
    const {context,result}=await ask([{...page(''),pages:['Room A-71 width 3 m','','Room A-71 ancho 2,8 m']},
      {...page(''),ocr:'Room A-71 height 2,5 m',partial:true}],prompt,lang);
    expect(context.coverage).toMatchObject({missingPages:1,partialPages:1});
    expect(context.partial).toBe(true);
    expect(context.dimensionConflicts[0].kind).toBe('width');
    expect(result.warning).toContain(warning);
    expect(result.sources.map(s=>s.page)).toEqual([1,3]);
  });

  it('never promotes an incomplete trailing annotation when PDF text stops inside a note',async()=>{
    const tail='\nRoom A-71 5 × 5 m';
    const {context}=await ask([page('Room A-71 3 × 4 m'),page('x'.repeat(120000-tail.length)+tail)]);
    expect(context.partial).toBe(true);
    expect(context.dimensionConflicts).toEqual([]);
  });

  it('counts all disagreements and keeps a bounded set of complete citation pairs',async()=>{
    const groups=Array.from({length:35},(_,i)=>'Floor '+i);
    const {result,context}=await ask([
      ...groups.map(level=>page('Bedroom A-71 3 × 4 m','North',level)),
      ...groups.map(level=>page('Bedroom A-71 5 × 4 m','North',level)),
    ]);
    expect(context.dimensionConflictCount).toBe(35);
    expect(context.dimensionConflicts).toHaveLength(4);
    expect(context.partial).toBe(true);
    expect(result.warning).toContain('(4/35)');
    expect(result.warning!.length).toBeLessThan(2000);
    expect(result.sources).toHaveLength(8);
    expect(result.sources.slice(0,2).map(s=>s.id)).toEqual(['drawing-0','drawing-35']);
  });
});
