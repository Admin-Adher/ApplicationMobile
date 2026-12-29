import {beforeEach,describe,expect,it,vi} from 'vitest';
import {planChatSuggestions} from '../lib/copilot/planChat';
import type {Input} from '../lib/copilot/contracts';
import type {Snapshot} from '../vercel-app/lib/copilot-data';
import {siteChat} from '../vercel-app/lib/copilot-agent';
import {parseInput} from '../vercel-app/lib/copilot-input';
import {roomRegister} from '../vercel-app/lib/copilot-rooms';
import {answer} from '../vercel-app/lib/copilot-engine';
import {ModelError} from '../vercel-app/lib/copilot-model';

const tools=vi.hoisted(()=>({open:vi.fn(),image:vi.fn(),sign:vi.fn(),pdf:vi.fn(),model:vi.fn(),memory:vi.fn()}));
vi.mock('../vercel-app/lib/copilot-opening',()=>({openPlanBundle:tools.open}));
vi.mock('../vercel-app/lib/copilot-scope',()=>({resolveFile:tools.sign}));
vi.mock('../vercel-app/lib/copilot-memory',()=>({planMemory:tools.memory}));
vi.mock('../vercel-app/lib/copilot-file-reader',()=>({readPrivateImage:tools.image,readPrivatePdf:tools.pdf}));
vi.mock('../vercel-app/lib/copilot-model',async original=>({
  ...await original<typeof import('../vercel-app/lib/copilot-model')>(),runModel:tools.model,
}));
const auth={authority:{userId:'owner'},supabase:{}} as Parameters<typeof siteChat>[1];
const scope={projectId:'s',enabled:true} as Parameters<typeof siteChat>[2];
const plan={kind:'plan' as const,id:'b'};
const base:Input={task:'chat',lang:'fr',focus:plan,projectId:'s',question:'Elle a combien de piece ce plan ?'};
const doc={kind:'document' as const,id:'doc'};
const data:Snapshot={site:{id:'s',name:'Test'},tasks:[],visits:[],companies:[],lots:[],
  plans:['a','b','c'].map(id=>({id,name:'Vue niveau bas',building:'Bloc '+id,level:'RDC',file_type:'pdf'})),
  documents:[{id:'doc',name:'Cahier technique'}],
  reserves:Array.from({length:87},(_,n)=>({id:'i'+n,plan_id:n===86?'c':'b',plan_number:n+1,
    title:n===86?'PRIVATE_OTHER':'Intervention '+n,status:n<10?'closed':'open'}))};
const sheet={pageCount:1,images:['data:image/jpeg;base64,/9j/AAAA'],
  pages:[{page:1,text:'HABITACIÓN #601 \n HABITACION #602 HABITACION #603 HABITACION #601 SECRET_EXCERPT'}],
  analysis:{lines:[[1,2,'HABITACION #602']],features:[],width:1000,height:500}};
const prepared={version:1,assetId:'asset',planId:'b',page:1,part:sheet};
const reviews={projectId:'s',assetId:'asset',owner:'owner',planId:'b',page:1,lang:'fr',memory:{version:0,revisions:[]}};
function ask(params:Partial<Input>={},db=data){
  const request=new Request('https://app.example/api/copilot',{headers:{'x-buildtrack-compare':'1'}});
  return siteChat(request,auth,scope,{...base,...params},db,true);
}
beforeEach(()=>{
  vi.resetAllMocks();
  tools.open.mockResolvedValue({data:{prepared,assetId:'asset',reviews}});
  tools.sign.mockResolvedValue({url:'PRIVATE_SIGNED',assetId:'asset'});
  tools.model.mockResolvedValue({text:'Réponse',citations:[1]});
  tools.memory.mockResolvedValue({version:0,revisions:[]});
});

describe('Read-only site assistant',()=>{
  it('resolves the selected ID before counting numbered bedrooms, without spending a model call',async()=>{
    const result=await ask();
    expect(result.text).toContain('3 chambres numérotées (601 à 603)');
    expect(result.sources).toEqual([{kind:'plan',id:'b',page:1,label:'Vue niveau bas',detail:'Bloc b · RDC'}]);
    expect(result.mode).toBe('rules');
    expect(tools.open.mock.calls[0][1]).toEqual({projectId:'s',lang:'fr',task:'plan',planId:'b'});
    expect(tools.open.mock.calls[0][0].headers.has('x-buildtrack-compare')).toBe(false);
    for(const fn of [tools.memory,tools.pdf,tools.model])expect(fn).not.toHaveBeenCalled();
  });
  it('asks which drawing to use then resolves the building on a subsequent turn',async()=>{
    const question='Combien de pièces sur le plan Vue niveau bas ?';
    const result=await ask({focus:undefined,question});
    expect(result.sources.map(s=>s.id)).toEqual(['a','b','c']);
    expect(tools.open).not.toHaveBeenCalled();
    const next=await ask({focus:undefined,question:'Bloc b',history:[{role:'user',text:question}]});
    expect(next.sources[0].id).toBe('b');
    expect(next.text).toContain('3 chambres');
    expect(tools.model).not.toHaveBeenCalled();
  });
  it('checks current plan and site access before calling any tool',async()=>{
    await expect(ask({focus:{...plan,id:'gone'}})).rejects.toThrow('FORBIDDEN');
    await expect(ask({projectId:'other'})).rejects.toThrow('FORBIDDEN');
    await expect(ask({}, {...data,site:{id:'other'}})).rejects.toThrow('FORBIDDEN');
    for(const fn of [tools.open,tools.sign,tools.pdf,tools.model])expect(fn).not.toHaveBeenCalled();
  });
  it('cannot attach a client-supplied drawing to chat',()=>{
    for(const field of [{analysis:sheet.analysis},{pages:sheet.pages},{images:sheet.images}]){
      expect(()=>parseInput({...base,...field})).toThrow();
    }
  });
  it('binds history, the original drawing and complete issue totals to the selected plan, redacting the archive',async()=>{
    const result=await ask({question:'Quelle est la disposition des chambres ?',history:[{role:'user',text:'Question précédente'}]});
    const request=tools.model.mock.calls[0][1];
    expect(request.task).toBe('plan');
    expect(request.images).toEqual(sheet.images);
    expect(JSON.parse(request.context)).toMatchObject({planIssues:{total:86,closed:10},roomRegister:{numberedBedrooms:3},
      history:[{role:'user',text:'Question précédente'}],siteFacts:{scope:'selectedPlan',reserves:86}});
    expect(request.context).not.toContain('PRIVATE_OTHER');
    expect(JSON.stringify(result)).not.toMatch(/SECRET_EXCERPT|PRIVATE_SIGNED|data:image/);
  });
  it('uses the database alone for issue statuses and retrieves a high-numbered record',async()=>{
    await ask({question:'Donne le statut de la réserve 83'});
    const ctx=JSON.parse(tools.model.mock.calls[0][1].context);
    expect(ctx.planIssues.total).toBe(86);
    expect(ctx.sources[1].reserveNumber).toBe(83);
    expect(tools.open).not.toHaveBeenCalled();
  });
  it('can explicitly switch to the full site without leaking a private URL or using the PDF',async()=>{
    await ask({question:'Combien de réserves pour tout le chantier ?'});
    expect(JSON.parse(tools.model.mock.calls[0][1].context).siteFacts).toMatchObject({scope:'wholeSite',reserves:87});
    expect(tools.open).not.toHaveBeenCalled();
  });
  it('uses the separately checked current PDF if the prepared file does not match',async()=>{
    tools.open.mockResolvedValue({data:{prepared:{...prepared,assetId:'old'},url:'PRIVATE_SIGNED',assetId:'next'}});
    tools.pdf.mockResolvedValue({pageCount:1,pages:[{page:1,text:'Chambre 47 Chambre 52'}]});
    const result=await ask();
    expect(result.text).toContain('2 chambres numérotées (47, 52)');
    expect(tools.sign.mock.calls[0][2].assetId).toBe('next');
    tools.sign.mockRejectedValue(new Error('FORBIDDEN'));
    await expect(ask()).rejects.toThrow('FORBIDDEN');
    expect(tools.model).not.toHaveBeenCalled();
  });
  it('reads a technical document without retaining the document body in its citations',async()=>{
    tools.pdf.mockResolvedValue({pageCount:4,pages:[{page:2,text:'SECRET_EXCERPT alimentation'}]});
    const result=await ask({focus:doc,question:'Page 2, que dit le cahier sur l’alimentation ?'});
    expect(tools.open).not.toHaveBeenCalled();
    expect(tools.model.mock.calls[0][1].task).toBe('search');
    expect(tools.model.mock.calls[0][1].context).toContain('SECRET_EXCERPT');
    expect(JSON.stringify(result)).not.toMatch(/SECRET_EXCERPT|PRIVATE_SIGNED/);
    expect(result.sources[0]).toMatchObject({...doc,page:2});
  });
  it('does not present a failed read or an unlabeled scan as zero rooms',async()=>{
    tools.open.mockResolvedValue(undefined);
    expect((await ask()).text).toContain('pas pu lire');
    expect(tools.model).not.toHaveBeenCalled();
    tools.pdf.mockResolvedValue({pageCount:1,pages:[],images:sheet.images});
    await ask();
    expect(tools.model.mock.calls[0][1].images).toEqual(sheet.images);
  });
  it('ignores area labels, grid references, inferred shapes and rejected features',()=>{
    const feature={id:'f',kind:'room' as const,label:'Chambre 75',x:1,y:2};
    const input={...base,pages:[{page:1,text:'Chambre 15 m² Axe 4 Chambre 75 Pièce 12,5'}],
      analysis:{width:12,height:10,lines:[],features:[feature,{...feature,id:'g',label:'Chambre 67',inferred:true as const}]}};
    expect(roomRegister(input,{version:1,revisions:[{action:'reject',feature}]})).toBeUndefined();
  });
  it('supports direct reader questions in other languages and leaves more specific questions to the model',async()=>{
    const input:Input={...base,focus:undefined,task:'plan',planId:'b',page:1,pages:sheet.pages};
    for(const [lang,question,expected] of [['es','¿Cuántas habitaciones hay?','3 habitaciones'],['en','How many rooms?','3 numbered bedrooms']] as const){
      expect((await answer(auth.supabase,{...input,lang,question},data,true)).text).toContain(expected);
    }
    await ask({question:'Combien de pièces jointes ?'});
    await ask({question:'Combien de chambres avec une réserve ?'});
    expect(tools.model).toHaveBeenCalledTimes(2);
  });
});

describe('Technical questions and drawing comparisons',()=>{
  function twoSheets(){
    tools.open.mockImplementation(async (_r:Request,{planId}:Input)=>{
      const part=planId==='b'?sheet:{...sheet,analysis:{...sheet.analysis,lines:[]},images:['data:image/jpeg;base64,/9j/BBBB'],
        pages:[{page:1,text:'Chambre 701 Chambre 702'}]};
      return {data:{assetId:'asset-'+planId,prepared:{...prepared,planId,assetId:'asset-'+planId,part}}};
    });
  }
  it('distinguishes drawings that have the same title and binds each issue count to its own page',async()=>{
    twoSheets();
    const result=await ask({question:'Compare ce plan à celui du Bloc c, quelles différences techniques ?'});
    expect(result.sources.map(s=>s.id)).toEqual(['b','c']);
    const request=tools.model.mock.calls[0][1];
    const ctx=JSON.parse(request.context);
    expect(request.images).toHaveLength(2);
    expect(ctx.planComparison).toBe(true);
    expect(ctx.sheets).toMatchObject([
      {imageNumber:1,roomRegister:{numberedBedrooms:3},planIssues:{total:86}},
      {imageNumber:2,roomRegister:{numberedBedrooms:2},planIssues:{total:1}},
    ]);
    expect(JSON.stringify(result)).not.toContain('SECRET_EXCERPT');
  });
  it('does not send one duplicated or unpaired raster as a two-sheet visual comparison',async()=>{
    tools.pdf.mockResolvedValue({pages:sheet.pages,pageCount:1});
    for(const second of [sheet.images,[]]){
      tools.open.mockImplementation(async (_r:Request,{planId}:Input)=>{
        if(planId==='c'&&!second.length)return;
        const part={...sheet,images:planId==='b'?sheet.images:second};
        const assetId='asset-'+planId;
        return {data:{assetId,prepared:{...prepared,planId,assetId,part}}};
      });
      const result=await ask({question:'Compare ce plan à celui du Bloc c, quelles différences techniques ?'});
      expect(result.sources.map(s=>s.id)).toEqual(['b','c']);
      expect(result.mode).toBe('rules');
      expect(result.warning).toContain('Comparaison visuelle indisponible');
      expect(tools.model).not.toHaveBeenCalled();
    }
  });
  it('keeps the existing comparison of two text-only pages and discloses the absence of images',async()=>{
    const {compareSheets}=await import('../vercel-app/lib/copilot-compare');
    const page=(id:string)=>({
      source:{kind:'plan' as const,id,label:id},
      input:{...base,task:'plan' as const,planId:id,page:1,pages:sheet.pages},
      memory:{version:0,revisions:[]},
    });
    const result=await compareSheets(auth.supabase,{...base,question:'Compare les détails techniques'},data,[page('b'),page('c')]);
    expect(result.sources.map(s=>s.id)).toEqual(['b','c']);
    expect(result.mode).toBe('model');
    expect(result.warning).toContain('sans images');
    expect(tools.model.mock.calls[0][1].images).toEqual([]);
  });
  it('identifies a rejected comparison, keeps authorized records and never retries or claims model success',async()=>{
    twoSheets();
    const request={question:'Compare ce plan à celui du Bloc c, quelles différences techniques ?'};
    tools.model.mockRejectedValueOnce(new ModelError('MODEL'));
    const result=await ask(request);
    expect(result.mode).toBe('rules');
    expect(result.warning).toContain('rejetée');
    expect(result.sources.map(s=>s.id)).toEqual(['b','c']);
    expect(result.text).not.toContain('SECRET_EXCERPT');
    expect(tools.model).toHaveBeenCalledTimes(1);
    tools.model.mockRejectedValueOnce(new ModelError('LIMIT'));
    await expect(ask(request)).rejects.toMatchObject({code:'LIMIT'});
    expect(tools.model).toHaveBeenCalledTimes(2);
  });
  it('can compare both numbered inventories without inference or a model call',async()=>{
    twoSheets();
    const result=await ask({focus:undefined,question:'Compare le nombre de chambres des plans du Bloc b et du Bloc c'});
    expect(result.text).toMatch(/Bloc b.*\n3 chambre/);
    expect(result.text).toMatch(/Bloc c.*\n2 chambre/);
    expect(tools.model).not.toHaveBeenCalled();
  });
  it('asks which second drawing to read before processing the first one',async()=>{
    const result=await ask({question:'Compare les deux plans'});
    expect(result.text).toContain('second plan');
    expect(tools.open).not.toHaveBeenCalled();
  });
  it('does not interpret a site issue list or attachments as a request for a floor plan',async()=>{
    for(const question of ['Combien de pièces jointes ?','Quelles réserves ouvertes en chambre 611 ?']){
      await ask({focus:undefined,question});
    }
    expect(tools.model).toHaveBeenCalledTimes(2);
    expect(tools.open).not.toHaveBeenCalled();
  });
  it('uses the last user-selected page, never a page from model prose',async()=>{
    tools.pdf.mockResolvedValue({pages:[{page:5,text:'Chambre 446'}],pageCount:9});
    const result=await ask({history:[{role:'user',text:'Page 5 · compte les chambres'},{role:'assistant',text:'Page 7'}]});
    expect(result.sources[0].page).toBe(5);
    expect(tools.pdf.mock.calls[0][3]).toBe(5);
  });
  it('reads explicitly attached written dimensions before relying on an estimated contour',async()=>{
    const part={...sheet,pages:[{page:1,text:'Chambre 607 — 3,50 x 4,25 m'}]};
    tools.open.mockResolvedValue({data:{prepared:{...prepared,part},assetId:'asset',reviews}});
    const result=await ask({question:'Quelles sont les dimensions de la chambre 607 ?'});
    expect(result.text).toContain('3,50 x 4,25 m');
    expect(tools.model).not.toHaveBeenCalled();
  });
  it('does not silently treat the printed ratio as a verified calibration',async()=>{
    const part={...sheet,pages:[{page:1,text:'ESCALA: 1 : 50\nChambre 607'}]};
    tools.open.mockResolvedValue({data:{prepared:{...prepared,part},assetId:'asset',reviews}});
    const result=await ask({question:'Quelle est la largeur de la chambre 607 ?'});
    expect(result.warning).toContain('1:50');
    expect(result.warning).toContain('étalonnage');
    const ctx=JSON.parse(tools.model.mock.calls[0][1].context);
    expect(ctx.technicalReading.calibrated).toBe(false);
    expect(ctx.quantities).toBeUndefined();
  });
  it('cross-checks an authorized specification and its page without archiving its content',async()=>{
    const db={...data,documents:[{id:'d',name:'CCTP Lots techniques'}]};
    tools.pdf.mockResolvedValue({pages:[{page:1,text:'SECRET_CCTP ventilation'}],pageCount:1});
    tools.model.mockResolvedValue({text:'Résumé',citations:[1,2]});
    const result=await ask({question:'Compare le plan et le CCTP pour la ventilation'},db);
    expect(tools.model.mock.calls[0][1].context).toContain('SECRET_CCTP');
    expect(result.sources.map(s=>[s.kind,s.page])).toEqual([['plan',1],['document',1]]);
    expect(JSON.stringify(result)).not.toContain('SECRET_CCTP');
  });
  it('warns when a technical specification cannot be found',async()=>{
    const result=await ask({question:'Vérifie les exigences du CCTP sur ce plan'});
    expect(result.warning).toContain('introuvable');
    expect(tools.pdf).not.toHaveBeenCalled();
  });
  it('passes a re-encoded image to the drawing reader',async()=>{
    tools.image.mockResolvedValue(sheet.images[0]);
    const plans=data.plans.map(row=>({...row,file_type:'image'}));
    await ask({question:'Que vois-tu sur ce plan ?'},{...data,plans});
    expect(tools.model.mock.calls[0][1].images).toEqual(sheet.images);
    expect(tools.open).not.toHaveBeenCalled();
  });
});

describe('Inventory across an entire building',()=>{
  const question='Combien de chambres ou pièces numérotées y a-t-il dans tout ce bâtiment, tous niveaux confondus ?';
  const site={id:'s',name:'Test',buildings:[{name:'Tour Nord',levels:[{name:'RDC'},{name:'R+1'}]}]};
  const db={...data,site,plans:[
    {id:'b',name:'Niveau bas',building:'Tour Nord',level:'RDC',file_type:'pdf'},
    {id:'upper',name:'Niveau haut',building:'Tour Nord',level:'R+1',file_type:'pdf'},
    {id:'detail',name:'Détail',building:'Tour Nord',level:'RDC',file_type:'pdf'},
    {id:'other',name:'Niveau bas',building:'Tour Sud',level:'RDC',file_type:'pdf'},
  ]};
  beforeEach(()=>{
    tools.open.mockImplementation(async (_r:Request,{planId}:Input)=>{
      const text=planId==='b'?'Chambre 41 Chambre 42':planId==='upper'?'Chambre 41 Chambre 43 Chambre 44':'Chambre 41';
      const part={...sheet,analysis:{...sheet.analysis,lines:[]},pages:[{page:1,text}]};
      return {data:{assetId:'asset-'+planId,prepared:{...prepared,planId,assetId:'asset-'+planId,part}}};
    });
  });
  it('counts by level and deduplicates overlapping details without reading other buildings',async()=>{
    const result=await ask({question},db);
    expect(result.text).toContain('Tour Nord — 5 chambres numérotées');
    expect(result.text).toContain('RDC — 2');
    expect(result.text).toContain('R+1 — 3');
    expect(result.text).toContain('une seule fois');
    expect(result.warning).toBeUndefined();
    expect(tools.open.mock.calls.map(c=>c[1].planId).sort()).toEqual(['b','detail','upper']);
    expect(tools.model).not.toHaveBeenCalled();
    expect(result.sources).toHaveLength(3);
  });
  it('recognizes the building by name in a general chat, also on follow-up',async()=>{
    const query='Combien de pièces dans ce bâtiment ?';
    const prompt=await ask({focus:undefined,question:query},db);
    expect(prompt.text).toContain('Quel bâtiment');
    const result=await ask({focus:undefined,question:'Tour Nord',history:[{role:'user',text:query}]},db);
    expect(result.text).toContain('Tour Nord — 5 chambres');
    const named=await ask({focus:undefined,question:'Combien de chambres pour Tour Nord ?'},db);
    expect(named.text).toContain('Tour Nord — 5 chambres');
  });
  it('marks a missing level as incomplete and never substitutes another building',async()=>{
    const result=await ask({question},{...db,plans:[db.plans[0],db.plans[3]]});
    expect(result.warning).toContain('partiel');
    expect(result.text).toContain('R+1 — à vérifier');
    expect(result.text).not.toContain('Tour Sud');
    expect(tools.open).toHaveBeenCalledTimes(1);
  });
  it('reports an unreadable page as unknown and propagates access denials',async()=>{
    tools.open.mockResolvedValue(undefined);
    const result=await ask({question},db);
    expect(result.text).toContain('Aucun décompte fiable');
    expect(result.text).not.toContain('0 chambre');
    tools.open.mockRejectedValue(Error('FORBIDDEN'));
    await expect(ask({question},db)).rejects.toThrow('FORBIDDEN');
  });
  it('distinguishes level signs and reads the entire building across batches',async()=>{
    const plans=Array.from({length:15},(_,i)=>({...db.plans[0],level:i===0?'R-1':i===1?'R+1':'RDC',id:'plan'+i}));
    const result=await ask({question:'How many numbered bedrooms or rooms are there in this entire building, across all floors?',
      lang:'en',focus:{kind:'plan',id:'plan0'}},{...db,plans});
    expect(tools.open).toHaveBeenCalledTimes(15);
    expect(result.text).toContain('R-1 — 1');
    expect(result.text).toContain('R+1 — 1');
    expect(result.warning).toBeUndefined();
  });
});

describe('Project-wide survey',()=>{
  let actor=0;
  const question='Combien de chambres au total, tous bâtiments confondus ?';
  const surveySite={...data.site,buildings:['Alpha','Bravo'].map(name=>({name,levels:[{name:'RDC'}]}))};
  const row=(id:string,building='Alpha',name='Plan')=>({id,building,level:'RDC',file_type:'pdf',name});
  const all={...data,site:surveySite,plans:Array.from({length:51},(_,i)=>row('d'+i,i===50?'Bravo':'Alpha'))};
  const open=(planId:string,text:string,pageCount=1)=>{
    const part={...sheet,pageCount,analysis:{...sheet.analysis,lines:[]},pages:[{page:1,text}]};
    return {data:{assetId:'asset-'+planId,url:'PRIVATE_SIGNED',prepared:{...prepared,planId,assetId:'asset-'+planId,part}}};
  };
  const survey=(changes:Partial<Input>={},db:Snapshot=all)=>{
    const request=new Request('https://app.example/api/copilot');
    const caller={...auth,authority:{...auth.authority,userId:'surveyor-'+ ++actor}};
    return siteChat(request,caller,scope,{...base,focus:{kind:'plan',id:db.plans[0].id},question,...changes},db,true);
  };
  beforeEach(()=>{
    tools.open.mockImplementation(async (_r,{planId})=>open(planId,'Chambre '+(planId==='d50'?400:400+Number(planId.slice(1)))));
  });
  it.each(['fr','en','es'] as const)('uses the entire catalogue from the %s drawing shortcut',async lang=>{
    const result=await survey({lang,question:planChatSuggestions[lang].at(-1)!.question});
    expect(result.text).toContain('51/51');
    expect(result.text).toContain('Alpha — 50');
    expect(result.text).toContain('Bravo — 1');
    expect(tools.open).toHaveBeenCalledTimes(51);
    expect(tools.model).toHaveBeenCalledTimes(1);
    expect(result.mode).toBe('rules');
    expect(result.warning).toBeTruthy();
  });
  it('deduplicates details but preserves a shared file assigned to different buildings',async()=>{
    const plans=[row('d1'),row('d2'),row('d3','Bravo')];
    tools.open.mockImplementation(async (_r,{planId})=>({...open(planId,'Bedroom 480 Room 900'),surveyIdentity:'PRIVATE_TAG'}));
    const result=await survey({focus:undefined,question:'Et pour tout le chantier ?',
      history:[{role:'user',text:'Combien de chambres dans ce bâtiment ?'}]},{...all,plans});
    expect(result.text).toContain('2 chambres numérotées');
    expect(result.text).toContain('une seule fois');
    expect(result.warning).toContain('non validée');
    expect(result.text).not.toContain('900');
    expect(result.text).toContain('1 PDF distinct');
    expect(JSON.stringify(result)).not.toContain('PRIVATE_TAG');
  });
  it('keeps an explicit building filter even when all its drawings are requested',async()=>{
    const result=await survey({question:'Combien de chambres sur tous les plans de Bravo ?'});
    expect(result.text).toContain('Bravo — 1');
    expect(tools.open).toHaveBeenCalledTimes(1);
  });
  it('uses the complete page set even when only the first page was prepared',async()=>{
    tools.open.mockImplementation(async (_r,{planId})=>open(planId,'Chambre 400',3));
    tools.pdf.mockResolvedValue({pageCount:3,pages:[{page:1,text:'Chambre 400'},{page:2,text:'Chambre 401'},{page:3,text:'Chambre 402'}]});
    const result=await survey({}, {...all,plans:[row('d1')]});
    expect(result.text).toContain('3 chambres numérotées');
    expect(result.text).toContain('3 pages analysées');
    expect(tools.sign.mock.calls[0][2].assetId).toBe('asset-d1');
  });
  it('preserves the level and number when resolving duplicate discipline sheets',async()=>{
    const plans=[row('d1','Alpha','Mobilier niveau 4'),{...row('d2','Alpha-niv4','Réseaux niveau 04'),level:'R+4'}];
    tools.open.mockImplementation(async (_r,{planId})=>open(planId,'Chambre 450 Chambre 451'));
    const result=await survey({}, {...all,plans});
    expect(result.text).toContain('2 chambres numérotées');
    expect(result.text).toContain('Recoupements probables');
    expect(result.warning).toBeTruthy();
    const different=await survey({}, {...all,plans:[plans[0],{...plans[1],name:'Niveau 5'}]});
    expect(different.text).toContain('4 chambres numérotées');
  });
  it('never counts unreadable, missing or unassigned sheets as zero and stops on revocation',async()=>{
    tools.open.mockImplementation(async (_r,{planId})=>planId==='d2'?undefined:open(planId,'Chambre 480',2));
    const result=await survey({}, {...all,plans:[row('d1'),row('d2'),row('d3','')]});
    expect(result.text).toContain('2/3');
    expect(result.text).toContain('pages manquantes');
    expect(result.warning).toBeTruthy();
    tools.open.mockImplementation(async (_r,{planId})=>{
      if(planId==='d50')throw Error('FORBIDDEN');
      return open(planId,'Chambre 480');
    });
    await expect(survey()).rejects.toThrow('FORBIDDEN');
    expect(tools.model).not.toHaveBeenCalled();
  });
  it('reconciles an apartment detail with estimated rooms on its parent sheet',async()=>{
    const plans=[row('overview','Alpha','Niveau bas'),row('detail','Alpha Est','51.B72.6Z.09 appartement')];
    tools.open.mockImplementation(async (_r,{planId})=>{
      if(planId==='detail')return open(planId,'Bedroom B510 Bedroom B512');
      const data=open(planId,'51.B72.6Z.02');
      const features=[10,40,70].map(x=>({kind:'room',label:'Bedroom',id:String(x),x,y:45}));
      Object.assign(data.data.prepared.part.analysis,{features});
      return data;
    });
    const result=await survey({}, {...all,plans});
    expect(result.text).toContain('environ 3 chambres');
    expect(result.text).toContain('2 chambres numérotées + 1');
    expect(result.text).not.toContain('Alpha Est — 2');
    expect(result.warning).toBeTruthy();
    const copy=row('second-view','Alpha','Niveau bas');
    for(const ordered of [[copy,...plans],[...plans,copy]]){
      const repeated=await survey({}, {...all,plans:ordered});
      expect(repeated.text).toContain('3/3');
      expect(repeated.text).toContain('environ 3 chambres');
      expect(repeated.text).toContain('2 chambres numérotées + 1');
      expect(repeated.text).not.toContain('Alpha Est — 2');
    }
    const ambiguous=await survey({}, {...all,plans:[plans[0],
      row('second-view','Alpha Est','Niveau bas'),{...plans[1],building:'Alpha Est Sud'}]});
    expect(ambiguous.text).toContain('Alpha Est Sud — 2');
  });
  it('ranks a late technical hit before compacting context without exposing source text in chat',async()=>{
    tools.open.mockImplementation(async (_r,{planId})=>open(planId,planId==='d50'?'SECRET_EXCERPT ventilation':'Trame'));
    const result=await survey({question:'Croise tous les plans et contrôle la ventilation'});
    const request=tools.model.mock.calls[0][1];
    const context=JSON.parse(request.context);
    expect(context.coverage.read).toBe(51);
    expect(context.sources[0].excerpt).toContain('ventilation');
    expect(result.sources[0].id).toBe('d50');
    expect(request.images).toEqual([]);
    expect(request.context.length).toBeLessThan(36000);
    expect(JSON.stringify(result)).not.toMatch(/SECRET_EXCERPT|PRIVATE_SIGNED|data:image/);
  });
});
