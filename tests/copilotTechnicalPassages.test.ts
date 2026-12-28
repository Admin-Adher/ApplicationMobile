import { describe, expect, it, vi } from 'vitest';
import type { Input } from '../lib/copilot/contracts';
import type { Row, Snapshot } from '../vercel-app/lib/copilot-data';
import { siteContext, withSiteTools } from '../vercel-app/lib/copilot-site-context';

vi.mock('../vercel-app/lib/plan-command-v3',()=>({readPlanProgress:vi.fn()}));
const today='2026-03-15';
const yesterday='2026-03-14';
const secret='PRIVATE_VALUE';

async function ask(question:string,records:Record<string,Row[]>,badCount=false){
  const calls:{table:string;fields:string;filters:Record<string,string>}[]=[];
  const from=(table:string)=>{
    const call={table,fields:'',filters:{} as Record<string,string>};
    calls.push(call);
    return {
      select(fields:string){call.fields=fields;return this;},
      eq(key:string,value:string){call.filters[key]=value;return this;},
      order(){return this;},range(){return this;},
      abortSignal(){
        const data=(records[table]??[]).map((row,i)=>({
          organization_id:'org',chantier_id:'site',id:'PRIVATE_'+i,...row,
        }));
        return {data,count:badCount?null:data.length};
      },
    };
  };
  const scope={user:{from} as unknown as Parameters<typeof withSiteTools>[0]['user'],
    enabled:true,org:'org',projectId:'site'};
  const input:Input={projectId:'site',task:'chat',lang:'fr',today,question};
  const d:Snapshot={site:{id:'site'},reserves:[],tasks:[],visits:[],companies:[],documents:[],lots:[],plans:[]};
  const result=await withSiteTools(scope,input,d);
  return {input,result,context:siteContext(result,input,today),calls};
}

describe('Question-specific technical passages',()=>{
  it('retains the exact condition, negation, value and unit in the requested report, separate from totals',async()=>{
    const decision='Ne pas couler le béton si la température est inférieure à 5 °C.';
    const action='Vérifier le béton avant le coulage.';
    const {context,calls}=await ask('Décisions et actions de réunion sur le béton du 14/03/2026 ?',{
      project_meeting_reports:[
        {day:yesterday,decisions:[decision,'Repeindre la façade.'],participants:secret,
          actions:[{description:action,status:'pending',deadline:today,responsible:secret,reserveId:secret}]},
        {day:today,decisions:['Reprendre le béton.'],actions:[]},
      ],
    });
    expect(calls.map(c=>c.table)).toEqual(['project_meeting_reports']);
    expect(context).toMatchObject({siteFacts:{operations:{meetingReports:{decisions:3,actions:1}}}});
    expect(context.technicalPassages).toHaveLength(2);
    expect(context.technicalPassages).toEqual(expect.arrayContaining([
      expect.objectContaining({source:'decision',date:yesterday,text:decision}),
      expect.objectContaining({source:'action',date:yesterday,text:action,deadline:today,status:'pending'}),
    ]));
    expect(JSON.stringify(context.siteFacts)).not.toContain('béton');
    expect(JSON.stringify(context)).not.toContain('PRIVATE');
  });

  it('uses only the explicitly requested work and material fields and binds them to the question',async()=>{
    const records={journal_entries:[
      {entry_date:yesterday,materials:'30 sacs de ciment',work_done:'Pose de gaines',author:secret,visitors:secret},
      {entry_date:today,materials:'10 sacs de ciment',work_done:'Pose de la porte',author:secret},
    ]};
    const {context,calls,input,result}=await ask('Quels matériaux et travaux dans le journal hier ?',records);
    expect(calls[0].fields).toMatch(/work_done,materials/);
    expect(context.technicalPassages?.map(p=>p.text).sort()).toEqual(['30 sacs de ciment','Pose de gaines']);
    expect(siteContext(result,{...input,question:'Quels matériaux aujourd’hui ?'},today).technicalPassages).toBeUndefined();
    expect(siteContext(result,input,yesterday).technicalPassages).toBeUndefined();
    expect(siteContext(result,{...input,task:'summary'},today).technicalPassages).toBeUndefined();
    expect(siteContext(result,{...input,focus:{kind:'plan',id:'x'}},today).technicalPassages).toBeUndefined();
    for(const text of ['Bilan complet','Combien de journaux ?', 'Qui est l’auteur du journal ?']){
      const general=await ask(text,records);
      expect(general.calls.find(c=>c.table==='journal_entries')?.fields).not.toContain('work_done');
      expect(general.context.technicalPassages).toBeUndefined();
    }
  });

  it('reads labels, titles and handover items under caller filters without contacts, signatures or notes',async()=>{
    const {context,calls}=await ask('Quels contrôles, incidents et OPR concernent la toiture ?',{
      checklists:[{created_at:today,items:[{label:'Toiture étanche',checked:true,note:secret}]}],
      incidents:[{title:'Fuite en toiture',reported_at:yesterday,status:'open',reported_by:secret,witnesses:secret}],
      oprs:[{title:'Contrôle de la toiture',date:today,status:'signed',conducteur:secret,signatories:[secret],
        items:[{description:'Reprise de la toiture',status:'reserve',verifiedBy:secret,entreprise:secret,note:secret}]}],
    });
    expect(calls).toHaveLength(3);
    for(const c of calls){
      expect(c.filters).toEqual({organization_id:'org',chantier_id:'site'});
      expect(c.fields).not.toMatch(/author|reported_by|witness|signature|signator|conducteur|visitors|notes|email|\*/);
    }
    expect(context.technicalPassages?.map(p=>p.source).sort()).toEqual(['check','handover','handoverItem','incident']);
    expect(JSON.stringify(context)).not.toContain('PRIVATE');
  });

  it('rejects entire unsafe or ambiguous clauses, failed counts and out-of-scope rows',async()=>{
    const records={journal_entries:[{work_done:'Pose de béton',entry_date:today}]};
    for(const unsafe of ['par Jean Dupont','par jean dupont','par 张伟','a@b.test','06 00 01 02 03','https://fixture.invalid',
      'btmedia://fixture','PRIVATE_id','0606060606','sauf exception confidentielle','10 kg si secret','@personne']){
      const {context}=await ask('Quels travaux dans le journal ?',{
        journal_entries:[{...records.journal_entries[0],work_done:'Pose de béton '+unsafe}],
      });
      expect(context.technicalPassages).toBeUndefined();
    }
    expect((await ask('Travaux du journal ?',records,true)).context.technicalPassages).toBeUndefined();
    expect((await ask('Travaux du journal ?',{
      journal_entries:[...records.journal_entries,{chantier_id:'other',work_done:'Pose de béton'}],
    })).context.technicalPassages).toBeUndefined();
  });

  it('ranks relevant material by date, without clipping any clause or exceeding the serialized budget',async()=>{
    const {context}=await ask('Matériaux du journal pour le béton ?',{
      journal_entries:Array.from({length:80},(_,i)=>({entry_date:i===79?today:yesterday,
        materials:'Béton '+i+' m³ '+('pour le coulage des dalles '.repeat(8)).trim()+'.'})),
    });
    const technicalPassages=context.technicalPassages;
    expect(technicalPassages?.[0].date).toBe(today);
    expect(technicalPassages?.every(p=>p.text.endsWith('dalles.'))).toBe(true);
    expect(JSON.stringify({technicalPassages}).length).toBeLessThanOrEqual(2800);
    expect(context).toMatchObject({siteFacts:{operations:{journal:{entries:80}}}});
  });
});
