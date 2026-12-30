import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {createWorkspaceReadQueue,duringSplitGrant,workspaceTablesForTab} from '../vercel-app/lib/progressive-workspace-load';
import {splitPreviewSync} from '../vercel-app/lib/plan-read-priority';

const workspace=['chantiers','reserves','site_plans','companies','organizations','visites','lots','messages'];
const priority=(table:string)=>workspaceTablesForTab('plans').includes(table)?10:0;
const preview='perf/mobile-drawing-refresh-pressure';
function activate(search='?choose=split',env='preview',branch=preview){
  vi.stubGlobal('window',{location:{search}});
  vi.stubEnv('NEXT_PUBLIC_VERCEL_ENV',env);
  vi.stubEnv('NEXT_PUBLIC_VERCEL_GIT_COMMIT_REF',branch);
}
function deferred(){
  let end!:()=>void;
  const task=new Promise<void>(resolve=>{end=resolve;});
  return {task,end};
}

describe('split picker workspace priority',()=>{
  beforeEach(()=>{vi.useFakeTimers();activate();});
  afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();vi.unstubAllGlobals();});
  it('starts real secondary transfers immediately and serially after the five initial lists',async()=>{
    const queue=createWorkspaceReadQueue(priority,4,false,true);
    const first=deferred(),second=deferred();
    const sent:string[]=[];
    const results=workspace.map(table=>queue.run(table,async()=>{
      sent.push(table);
      if(priority(table))await first.task;
      if(table==='organizations')await second.task;
      return table;
    }));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(workspace.slice(0,4));
    first.end();
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual([...workspace.slice(0,4),'lots','organizations']);
    expect(vi.getTimerCount()).toBe(0);
    second.end();
    await expect(Promise.all(results)).resolves.toEqual(workspace);
    expect(sent.slice(-2)).toEqual(['visites','messages']);
  });
  it('keeps the active read and refreshes the current listing before heavy reserves on reopening',async()=>{
    const queue=createWorkspaceReadQueue(priority,4,true,true);
    const site=deferred(),check=deferred();
    const sent:string[]=[];
    const results=workspace.map(table=>queue.run(table,async()=>{
      sent.push(table);
      if(table==='chantiers')await site.task;
      return table;
    }));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(['chantiers']);
    const grant=duringSplitGrant(()=>check.task);
    site.end();
    await expect(results[0]).resolves.toBe('chantiers');
    expect(sent).toEqual(['chantiers']);
    check.end();await grant;
    await expect(Promise.all(results)).resolves.toEqual(workspace);
    expect(sent).toEqual(['chantiers','companies','lots','site_plans','reserves','organizations','visites','messages']);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('finishes the running list and starts each visible-list RPC once, even when the grant fails',async()=>{
    const queue=createWorkspaceReadQueue(priority,4,true,true);
    const company=deferred(),access=deferred();
    const sent:string[]=[];
    const pending=['reserves','site_plans','lots','companies','chantiers'].map(table=>queue.run(table,async()=>{
      sent.push(table);
      if(table==='companies')await company.task;
    }));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(['chantiers','companies']);
    const grant=duringSplitGrant(async()=>{await access.task;throw Error('FORBIDDEN');});
    company.end();
    await vi.advanceTimersByTimeAsync(100);
    expect(sent).toEqual(['chantiers','companies']);
    access.end();
    await expect(grant).rejects.toThrow('FORBIDDEN');
    await Promise.all(pending);
    expect(sent).toEqual(['chantiers','companies','lots','site_plans','reserves']);
    expect(vi.getTimerCount()).toBe(0);
  });
  it('does not delay a higher-priority sheet for a lower-priority company or lot',async()=>{
    const queue=createWorkspaceReadQueue(t=>t==='site_plans'?15:priority(t),4,true,true);
    const sent:string[]=[];
    await Promise.all(['companies','lots','site_plans'].map(t=>queue.run(t,async()=>sent.push(t))));
    expect(sent).toEqual(['site_plans','companies','lots']);
  });
  it('lets a slow list finish and limits the wait for reserves to four seconds from the first click',async()=>{
    const queue=createWorkspaceReadQueue(priority,4,true,true);
    const plans=deferred(),access=deferred();
    const rows=vi.fn(async()=>true);
    const current=queue.run('site_plans',()=>plans.task);
    const next=queue.run('reserves',rows);
    await vi.advanceTimersByTimeAsync(0);
    const grant=duringSplitGrant(()=>access.task);
    await vi.advanceTimersByTimeAsync(2800);
    plans.end();
    await current;
    const overlap=duringSplitGrant(()=>access.task);
    await vi.advanceTimersByTimeAsync(1199);
    expect(rows).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(next).resolves.toBe(true);
    access.end();
    await Promise.all([grant,overlap]);
    expect(rows).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it('releases other transfers on navigation and propagates a refusal unchanged',async()=>{
    let plans=true;
    const queue=createWorkspaceReadQueue(table=>plans?priority(table):table==='messages'?10:0,4,false,true);
    const pending=deferred();
    const sent:string[]=[];
    const blocked=queue.run('visites',async()=>{sent.push('visites');await pending.task;throw Error('FORBIDDEN');});
    const background=['tasks','messages'].map(table=>queue.run(table,async()=>sent.push(table)));
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).toEqual(['visites']);
    plans=false;queue.pump();
    await Promise.all(background);
    expect(sent).toEqual(['visites','messages','tasks']);
    pending.end();
    await expect(blocked).rejects.toThrow('FORBIDDEN');
  });
  it.each([
    ['?choose=split','production',preview],['?choose=plan','preview',preview],
    ['?choose=split','preview','unrelated'],['?planTiming=1','preview',preview],
  ])('leaves other scopes untouched (%s, %s, %s)',async(search,env,branch)=>{
    activate(search,env,branch);
    expect(splitPreviewSync()).toBe(false);
    const queue=createWorkspaceReadQueue(priority,4,true,true);
    const sent:string[]=[];
    await Promise.all(workspace.map(table=>queue.run(table,async()=>sent.push(table))));
    expect(sent.slice(0,4)).toEqual(workspace.slice(0,4));
  });
});
