import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Input } from '../lib/copilot/contracts';
import { passages } from '../lib/copilot/retrieval';
import { answer, packEvidence } from '../vercel-app/lib/copilot-engine';
import { assign, catalog, companyWork, risk, similar, summary, visitWork } from '../vercel-app/lib/copilot-evidence';
import { ModelError, runModel } from '../vercel-app/lib/copilot-model';
import type { Snapshot } from '../vercel-app/lib/copilot-data';

vi.mock('../vercel-app/lib/copilot-model',async importOriginal => ({
  ...await importOriginal<typeof import('../vercel-app/lib/copilot-model')>(),runModel:vi.fn(),
}));
const today='2026-12-23';
const site={id:'site',name:'Test',address:'PRIVATE_ADDRESS'};
const reserve={id:'r',zone:'Appartement 203',title:'Joint de douche absent',status:'open',company:'Plomb',deadline:'2026-12-22',
  plan_number:17,plan_id:'p',plan_x:20,plan_y:24,comments:['PRIVATE_COMMENT'],photos:['PRIVATE_PHOTO']};
function data():Snapshot {
  return {site,reserves:[
    reserve,{...reserve,id:'other',zone:'Appartement 204',company:'Est'},
    {...reserve,id:'closed',status:'closed'},{...reserve,id:'waiting',title:'Vérifier la peinture',status:'verification'},
    {...reserve,id:'observation',kind:'observation'},{...reserve,id:'next',title:'Porte à revoir',deadline:'2026-12-30'},
  ],visits:[{id:'v',title:'Visite R+2',notes:'Contrôler le joint.',reserve_ids:['r'],date:today}],
  tasks:[{id:'t',title:'Isolation',deadline:'2026-12-25',start_date:'2026-12-15',progress:20,status:'in_progress'}],
  companies:[{id:'c',name:'Plomb',email:'PRIVATE_EMAIL'},{id:'c2',name:'Est'}],
  lots:[{id:'l',name:'Plomberie',company_id:'c'}],
  plans:[{id:'p',name:'Plan R+2',revision_code:'C',uri:'PRIVATE_URI'}],
  documents:[{id:'d',name:'CCTP électricité',type:'technical',uri:'PRIVATE_URI'}]};
}
const model=vi.mocked(runModel);
function ask(task:Input['task'],params:Partial<Input>={},enabled=true,db=data()) {
  return answer({} as Parameters<typeof answer>[0],{task,lang:'fr',projectId:site.id,today,...params},db,enabled);
}
beforeEach(()=>{model.mockReset(); model.mockResolvedValue({text:'Réponse',citations:[1],remaining:7440,limit:8000});});

describe('Copilot evidence selection',()=>{
  it('distinguishes open issues, observations, closed issues and pending verifications',()=>{
    expect(summary(data(),today)).toMatchObject({activeReservesIncludingVerification:4,overdueReservesExcludingVerification:2,
      awaitingVerification:1,observations:1,closedReserves:1,dueNext7DaysIncludingToday:1});
    expect(catalog(data(),'fr').reserves.map(x=>x.id)).not.toContain('closed');
  });
  it('treats a due date as a local civil day and avoids invented forecasts',()=>{
    expect(risk({...reserve,deadline:today},'reserve',today,'fr')?.reason).toContain('aujourd’hui');
    expect(risk({...reserve,deadline:'2026-02-31'},'reserve',today,'fr')).toBeUndefined();
    expect(risk({...reserve,status:'verification'},'reserve',today,'fr')).toBeUndefined();
    expect(risk(data().tasks[0],'task',today,'fr')?.reason).toContain('80 %');
    expect(risk({...data().tasks[0],status:'done'},'task',today,'fr')).toBeUndefined();
  });
  it('detects synonyms near the same pin and rejects different rooms and distant pins',()=>{
    const db=data();
    db.reserves.push({...reserve,id:'copy',title:'Joint de douche manquant',plan_x:21},
      {...reserve,id:'far',plan_x:95});
    expect(similar(db,'fr',reserve).map(x=>x.id)).toEqual(['copy']);
    expect(similar(db,'fr').map(x=>x.id)).toEqual(['r','copy']);
  });
  it('does not send duplicates to a provider',async()=>{
    expect((await ask('duplicates',{reserveId:'r'})).mode).toBe('rules');
    expect(model).not.toHaveBeenCalled();
  });
  it('ignores ambiguous contractor names and unrelated visits',()=>{
    const db=data();
    expect(companyWork(db,db.companies[0]).map(x=>x.id)).toEqual(['r','next']);
    db.companies.push({id:'c3',name:'PLOMB'});
    expect(companyWork(db,db.companies[0])).toEqual([]);
    expect(assign({title:'a',description:'b',priority:'medium',lot:'Plomberie'},db).company).toBeUndefined();
    expect(visitWork(db,db.visits[0]).map(x=>x.id)).toEqual(['r']);
  });
  it('preserves searchable passages near the end of long pages and accented words',()=>{
    const p=passages([{page:2,text:'x '.repeat(7800)+'Électricité et tableau général.'},{page:1,text:'Préface'}],'electricite',1);
    expect(p[0].page).toBe(2);
    expect(p[0].text).toContain('Électricité');
    expect(p[0].text.length).toBeLessThanOrEqual(1600);
  });
  it('bounds model context and strips internal source identifiers',()=>{
    const p=packEvidence({sources:Array.from({length:60},(_,i)=>({id:'ID_PRIVATE'+i,kind:'document',
      label:'A',detail:'a'.repeat(1600)})),extra:{}},today,'Site');
    expect(p.partial).toBe(true);
    expect(p.content.length).toBeLessThan(36000);
    expect(p.content).not.toContain('ID_PRIVATE');
  });
});

describe('Copilot workflows',()=>{
  it('keeps apartment numbers out of the floor field on dictated drafts',async()=>{
    model.mockResolvedValue({text:'Brouillon',citations:[],draft:{title:reserve.title,description:'Joint absent',
      priority:'low',zone:'Salle de bain',level:'203',lot:'Plomberie'}});
    const result=await ask('dictate',{question:'Appartement 203, salle de bain, joint de douche absent.'});
    expect(result.draft).toMatchObject({company:'Plomb',lotId:'l',zone:'Appartement 203 · Salle de bain'});
    expect(result.draft?.level).toBeUndefined();
    expect(result.sources.map(x=>x.id)).not.toContain('other');
  });
  it('does not infer deadlines or locations from a photo alone',async()=>{
    model.mockResolvedValue({text:'Photo',citations:[],draft:{title:'Joint',description:'Joint absent',priority:'low',
      building:'A',level:'2',deadline:today,zone:'Cuisine'}});
    const result=await ask('photo',{images:['image']});
    expect(result.draft?.level).toBeUndefined();
    expect(result.draft?.building).toBeUndefined();
    expect(result.draft?.deadline).toBeUndefined();
    expect(result.draft?.zone).toBeUndefined();
  });
  it('compares in order and never changes status',async()=>{
    const db=data();
    model.mockResolvedValue({text:'À revoir',citations:[1],verdict:'inconclusive'});
    const result=await ask('verify',{reserveId:'r',images:['before','after']},true,db);
    expect(model.mock.calls[0][1].images).toEqual(['before','after']);
    expect(result.verdict).toBe('inconclusive');
    expect(db.reserves[0].status).toBe('open');
    await expect(ask('verify',{reserveId:'closed'})).rejects.toThrow('INPUT');
  });
  it('uses the selected company and visit only, even when titles overlap',async()=>{
    await ask('visit',{visitId:'v'});
    const v=JSON.parse(model.mock.calls[0][1].context);
    expect(v.sources).toHaveLength(2);
    expect(v.notes).toBe('Contrôler le joint.');
    await ask('reminder',{companyId:'c'});
    const raw=model.mock.calls[1][1].context;
    expect(raw).not.toContain('Appartement 204');
    expect(raw).not.toContain('PRIVATE_');
    expect(JSON.parse(raw).sources).toHaveLength(2);
  });
  it('sends bounded chat with site statistics and returns navigable evidence',async()=>{
    const result=await ask('chat',{question:'Joint de douche ?',history:[{role:'user',text:'Question'}]});
    expect(result.sources[0].id).toBe('r');
    const raw=model.mock.calls[0][1].context;
    expect(raw).not.toContain('PRIVATE_');
    expect(JSON.parse(raw).history).toHaveLength(1);
    expect(JSON.parse(raw).stats.overdueReservesExcludingVerification).toBe(2);
  });
  it('names the selected revision and references pages without passing the source URL',async()=>{
    const plan=await ask('plan',{planId:'p',page:4,images:['image']});
    expect(plan.sources[0]).toMatchObject({id:'p',page:4,kind:'plan',detail:'C'});
    expect(model.mock.calls[0][1].context).not.toContain('PRIVATE_URI');
    const doc=await ask('search',{documentId:'d',question:'Tableau ?',page:1,pages:[{page:4,text:'Tableau général'}]});
    expect(doc.sources[0]).toMatchObject({id:'d',page:4,kind:'document'});
    expect((await ask('search',{question:'Electricité'})).sources[0].id).toBe('d');
    expect(model).toHaveBeenCalledTimes(2);
  });
  it('provides local fallback with no fabricated visual review or automatic message',async()=>{
    model.mockRejectedValue(new ModelError('LIMIT'));
    for (const task of ['summary','delays','visit','reminder'] as const) {
      const result=await ask(task,{visitId:'v',companyId:'c'});
      expect(result.mode).toBe('rules');
      expect(result.warning).toContain('Budget');
      expect(result.text).toContain('Joint de douche absent');
    }
    await expect(ask('verify',{reserveId:'r'})).rejects.toThrow('LIMIT');
    await expect(ask('photo',{},false)).rejects.toThrow('UNAVAILABLE');
  });
  it('rejects an inaccessible source before calling the model',async()=>{
    await expect(ask('reminder',{companyId:'foreign'})).rejects.toThrow('FORBIDDEN');
    await expect(ask('plan',{planId:'foreign'})).rejects.toThrow('FORBIDDEN');
    await expect(ask('visit',{visitId:'foreign'})).rejects.toThrow('FORBIDDEN');
    expect(model).not.toHaveBeenCalled();
  });
});

describe('Assistance from the record in view',()=>{
  it('limits chat evidence to the current record and rejects missing or mismatched records',async()=>{
    const result=await ask('chat',{question:'Où ?',focus:{kind:'reserve',id:'r'}});
    expect(result.sources.map(s=>s.id)).toEqual(['r']);
    const context=model.mock.calls[0][1].context;
    expect(JSON.parse(context)).toMatchObject({currentRecord:1,sources:[{label:'#17 · '+reserve.title}]});
    expect(context).not.toContain('Appartement 204');
    expect(context).not.toContain('PRIVATE_');
    for (const id of ['other-project','t']) {
      await expect(ask('chat',{question:'Où ?',focus:{kind:'reserve',id}})).rejects.toThrow('FORBIDDEN');
    }
    expect(model).toHaveBeenCalledTimes(1);
  });
  it('keeps reminder scope when the selected issue is closed, reassigned or unknown',async()=>{
    const selection={companyId:'c',reserveId:'r',tone:'brief' as const};
    const result=await ask('reminder',selection);
    expect(result.sources.map(s=>s.id)).toEqual(['r']);
    expect(JSON.parse(model.mock.calls[0][1].context)).toMatchObject({tone:'brief',outstanding:1});
    expect(model.mock.calls[0][1].context).toContain('Échéance 2026-12-22');
    const fallback=await ask('reminder',selection,false);
    expect(fallback.text).toContain('Quelle date pouvez-vous confirmer');
    expect(fallback.text).not.toContain('Porte à revoir');
    for (const reserveId of ['closed','waiting','other','missing']) {
      await expect(ask('reminder',{...selection,reserveId})).rejects.toThrow('FORBIDDEN');
    }
    expect(model).toHaveBeenCalledTimes(1);
  });
  it('computes figures consistently even without a model',async()=>{
    for (const enabled of [true,false]) {
      const result=await ask('summary',{},enabled);
      expect(result.stats).toEqual({active:4,closed:1,overdue:2,verification:1,lateTasks:0});
    }
  });
  it('separates a single task from site-wide alerts and leaves missing dates unestimated',async()=>{
    const focus={kind:'task' as const,id:'t'};
    const result=await ask('delays',{focus});
    expect(result.sources).toMatchObject([{id:'t',progress:20,expected:80}]);
    expect(model.mock.calls[0][1].context).not.toContain('Appartement');
    const db=data();
    db.tasks[0].start_date=null;
    db.tasks[0].deadline=null;
    const none=await ask('delays',{focus},true,db);
    expect(none.mode).toBe('rules');
    expect(none.sources[0].expected).toBeUndefined();
    expect(model).toHaveBeenCalledTimes(1);
  });
});

describe('Direct site briefing',()=>{
  it('uses the entire backlog for totals while reserving space for urgent, upcoming and verification items',async()=>{
    const db=data();
    db.reserves=Array.from({length:892},(_,i)=>({...reserve,id:'hidden-key-'+i,title:'Joint '+i,deadline:'2026-01-01'}));
    db.reserves[888]={...reserve,id:'critical',title:'Garde-corps à reprendre',priority:'critical',deadline:null};
    db.reserves[889]={...reserve,id:'soon',title:'Réception du vitrage',deadline:'2026-12-30'};
    db.reserves[890]={...reserve,id:'review',status:'verification'};
    db.reserves[891]={...reserve,id:'done',status:'closed'};
    db.tasks.push({...db.tasks[0],id:'late',deadline:'2026-10-01',title:'Peinture'});
    const result=await ask('summary',{},true,db);
    expect(result.stats).toEqual({active:891,closed:1,overdue:888,verification:1,lateTasks:1});
    expect(result.text).toBe('Réponse');
    expect(result.sources.length).toBeLessThanOrEqual(24);
    expect(result.sources.map(s=>s.id)).toEqual(expect.arrayContaining(['critical','soon','review','late','t']));
    const raw=model.mock.calls[0][1].context;
    expect(raw.length).toBeLessThan(35000);
    expect(raw).not.toMatch(/hidden-key-|PRIVATE_/);
    expect(JSON.parse(raw)).toMatchObject({
      sourcesAreExamples:true,horizon:'2026-12-30',
      stats:{criticalOutstandingReserves:1,dueNext7DaysIncludingToday:1},
      byCompany:[{name:'Plomb',outstanding:890,overdue:888}],
    });
  });
  it('compares civil days against the last completed visit and picks the nearest planned visit',async()=>{
    const db=data();
    db.visits=[
      {id:'visit',title:'Tour R+2',date:'2026-12-20',status:'completed',notes:'UNSHARED_NOTES'},
      {id:'nextVisit',title:'Contrôle',date:'2026-12-24',status:'planned'},
      {id:'later',title:'Fin des travaux',date:'2027-01-15',status:'planned'},
      {id:'invalid',date:'2027-02-01',status:'completed'},
    ];
    db.reserves=[
      {...reserve,created_at:'2026-12-21'},
      {...reserve,id:'sameDay',created_at:'2026-12-20T23:59:59Z'},
      {...reserve,id:'future',created_at:'2026-12-27'},
      {...reserve,id:'closed',closed_at:'2026-12-23',status:'closed'},
      {...reserve,id:'reopened',closed_at:'2026-12-21'},
      {...reserve,id:'note',created_at:'2026-12-21',kind:'observation'},
    ];
    const result=await ask('summary',{},true,db);
    const raw=model.mock.calls[0][1].context;
    expect(JSON.parse(raw)).toMatchObject({lastCompletedVisit:'2026-12-20',nextPlannedVisit:'2026-12-24',
      changesAfterVisitDay:{created:1,closed:1}});
    expect(raw).not.toContain('UNSHARED_NOTES');
    expect(result.sources.filter(s=>s.kind==='visit').map(s=>s.id)).toEqual(['visit','nextVisit']);
  });
  it('excludes ambiguous and joint assignments and resolves internal company keys before generation',async()=>{
    const db=data();
    db.companies.push({name:'PLOMB',id:'c3'});
    db.reserves=[
      reserve,{...reserve,id:'shared',companies:['Plomb','Est']},
      {...reserve,id:'resolved',company:'c2',companies:['Est','Est']},
      {...reserve,id:'unknown',company:'internal-company-key'},
    ];
    await ask('summary',{},true,db);
    const raw=model.mock.calls[0][1].context;
    expect(JSON.parse(raw).byCompany).toEqual([{name:'Est',outstanding:1,overdue:1}]);
    expect(raw).not.toMatch(/internal-company-key|Plomb|PLOMB/);
  });
  it('keeps actionable sections in all three languages when generation is unavailable',async()=>{
    for (const [lang,heading] of [['fr','Contrôles avant levée'],['en','Check before closing'],['es','Comprobar antes del cierre']] as const) {
      const result=await ask('summary',{lang},false);
      expect(result.mode).toBe('rules');
      expect(result.text).toContain(heading);
      expect(result.text).toContain('Vérifier la peinture');
      expect(result.text).toContain('Porte à revoir');
      expect(result.text).toContain('Isolation');
      expect(result.text).not.toContain('PRIVATE_');
    }
    expect(model).not.toHaveBeenCalled();
  });
  it('avoids a paid request on an empty site and still reports closed work',async()=>{
    const db={...data(),reserves:[],tasks:[],visits:[]};
    expect((await ask('summary',{},true,db)).text).toContain('Aucune réserve');
    const result=await ask('summary',{},true,{...db,reserves:[{...reserve,status:'closed'}]});
    expect(result.stats?.closed).toBe(1);
    expect(result.text).toContain('Levées · 1');
    expect(model).not.toHaveBeenCalled();
  });
});

describe('Questions about the visual summary',()=>{
  it('keeps a critical item ahead of a late one even if the AI cites the latter first',async()=>{
    const db=data();
    db.reserves[1].priority='critical';
    db.reserves[1].deadline=null;
    model.mockResolvedValueOnce({text:'Point urgent.',citations:[2]});
    for (const enabled of [true,false]) {
      const result=await ask('summary',{},enabled,db);
      expect(result.priorities).toMatchObject([
        {label:'Point critique',source:{id:'other'},location:'Appartement 204 · Est'},
        {label:'Confirmer la reprise',source:{id:'r'},date:'2026-12-22'},
      ]);
      expect(result.priorities?.[0].date).toBeUndefined();
    }
  });
  it('reloads a closed priority and treats a missing one as unavailable without shifting the order',async()=>{
    const db=data();
    db.reserves[0]={...db.reserves[0],status:'closed'};
    const item={kind:'reserve' as const,id:'r'};
    model.mockResolvedValueOnce({text:'La réserve #17 est clôturée [1].',citations:[1]});
    const result=await ask('chat',{question:'Et la seconde ?',brief:{excerpt:'Avant, elle était ouverte.',
      items:[{...item,id:'NOT_IN_PROJECT'},item]},history:[{role:'user',text:'Question'}]},true,db);
    const raw=model.mock.calls[0][1].context;
    const context=JSON.parse(raw);
    expect(result.text).toBe('La réserve #17 est clôturée.');
    expect(raw).not.toMatch(/NOT_IN_PROJECT|PRIVATE_/);
    expect(context.displayedPrioritySourceNumbers).toEqual([null,1]);
    expect(context.sources[0].detail).toContain('Clôturée');
    expect(context.history[0]).toEqual({role:'assistant',text:'Avant, elle était ouverte.'});
    expect(context.stats.closedReserves).toBe(2);
  });
  it('keeps aggregate figures and actionable records when questions span several turns',async()=>{
    await ask('chat',{question:'La première ?',brief:{excerpt:'Deux priorités',
      items:[{kind:'task',id:'t'},{kind:'reserve',id:'r'}]}});
    const context=JSON.parse(model.mock.calls[0][1].context);
    expect(context.displayedPrioritySourceNumbers).toEqual([1,2]);
    expect(context.sources[0]).toMatchObject({kind:'task',label:'Isolation'});
    expect(context.sources[1].label).toContain('#17');
    expect(context.stats.overdueReservesExcludingVerification).toBe(2);
    expect(context.byCompany[0].overdue).toBe(1);
  });
});
