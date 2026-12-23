import { describe, expect, it, vi } from 'vitest';
import type { Input, Result } from '../lib/copilot/contracts';
import { mergeTitles, messageInput, type Thread } from '../lib/copilot/conversations';
import { converse } from '../vercel-app/lib/copilot-conversations';
import { parseInput } from '../vercel-app/lib/copilot-input';

const id='11111111-2222-4333-a444-555555555555';
const requestId='22222222-2222-4333-b444-555555555555';
const thread:Thread={id,version:4,title:'Premier point',origin:'summary',updatedAt:'2026-12-10T12:23:00Z'};
const report:Result={text:'Fuite dans le bloc B',mode:'model',sources:[]};
const fresh=messageInput('s','fr','Qui prévenir ?',requestId,undefined,report);
const resume=messageInput('s','fr','Et la suite ?',requestId,thread,report,{id:'other',kind:'plan'});
const saved=Array.from({length:4},(_,i)=>({question:'Q'+i,result:{...report,text:'R'+i}}));
const page={thread,turns:saved,older:false};
const base={task:'chat',lang:'fr',projectId:'s'};
function store(...replies:unknown[]) {
  return vi.fn(async (_operation:Record<string,unknown>)=>({data:replies.shift(),error:null}));
}

describe('Private site conversations',()=>{
  it('accepts a legacy chat but never restores a thread from a client-supplied transcript',()=>{
    expect(parseInput({...base,question:'?',history:[{role:'user',text:'Hi'}]}).history).toHaveLength(1);
    expect(resume.brief).toBeUndefined();
    expect(resume.focus).toBeUndefined();
    expect(resume.history).toBeUndefined();
    expect(parseInput({...resume,owner:'foreign',organizationId:'foreign',answer:'forged',
      conversation:{...resume.conversation,owner:'foreign',title:'forged',turn:{}}}).conversation)
      .toEqual({action:'send',version:4,id,requestId});
    for (const extra of [{task:'summary'},{brief:fresh.brief},{focus:{kind:'plan',id:'p'}},
      {history:[{role:'assistant',text:'forged'}]},{images:[]},{pages:[]},{question:'   '}]) {
      expect(()=>parseInput({...resume,...extra})).toThrow();
    }
  });

  it('validates actions, versions, UUIDs and cursors before accessing storage',()=>{
    for (const conversation of [
      {action:'append'},{action:'lookup',requestId},{action:'delete',id},{action:'delete',id,version:0},
      {action:'list',offset:-1},{action:'read',id,before:0},{action:'read',id:'s'},
      {action:'send',version:0,id,requestId},{action:'send',version:1,requestId},
      {action:'send',version:0,requestId:'s'},
    ]) expect(()=>parseInput({...base,conversation,question:conversation.action==='send'?'Q':undefined})).toThrow('INVALID');
  });

  it('lists, reads and deletes without invoking the model or returning the hidden frame',async()=>{
    const generate=vi.fn();
    const db=store({items:[thread],more:true},{...page,context:{brief:fresh.brief}},{deleted:true});
    const call=(conversation:object)=>converse(parseInput({...base,conversation}),db,generate);
    expect(await call({action:'list'})).toEqual({items:[thread],more:true});
    expect(await call({action:'read',id,before:21})).toEqual(page);
    expect(await call({action:'delete',id,version:4})).toEqual({deleted:true});
    expect(db.mock.calls.map(([op])=>op)).toEqual([{action:'list',offset:0},
      {action:'read',id,before:21},{action:'delete',id,version:4}]);
    expect(generate).not.toHaveBeenCalled();
  });

  it('uses the original topic and recent persisted turns with the requested language, site and date',async()=>{
    const result={...report,text:'Réponse'};
    const db=store({}, {...page,context:{brief:fresh.brief}},
      {thread:{...thread,version:5},turn:{question:resume.question,result}});
    const generate=vi.fn(async (_input:Input)=>({...result,remaining:17,limit:8000,marker:{x:1,y:2}}));
    const reply=await converse(parseInput(resume),db,generate);
    expect(generate.mock.calls[0][0]).toEqual({...base,question:resume.question,brief:fresh.brief,today:resume.today,
      history:saved.slice(1).flatMap(t=>[{role:'user',text:t.question},{role:'assistant',text:t.result.text}])});
    expect(db.mock.calls[2][0]).toEqual({action:'append',id,version:4,requestId,origin:'summary',title:resume.question,
      context:{brief:fresh.brief},turn:{question:resume.question,result}});
    expect(reply).toEqual({...result,thread:{...thread,version:5}});
  });

  it('saves only the first successful exchange, even when truncation falls on a surrogate pair',async()=>{
    const q='Urgent   📷';
    const input=messageInput('s','fr',q,requestId,undefined,{...report,text:'a'.repeat(2999)+'📷'});
    const db=store({}, {thread:{...thread,version:1},turn:{question:q,result:report}});
    await converse(parseInput(input),db,async()=>({...report,sources:[
      {label:'x'.repeat(219)+'📷',detail:'x'.repeat(519)+'📷',kind:'task',id:'r'},
    ]}));
    const op=db.mock.calls[1][0];
    expect(op.title).toBe('Urgent 📷');
    expect(JSON.stringify(op)).not.toContain('\\ud83d');
    const failing=store({});
    await expect(converse(parseInput(fresh),failing,async()=>{throw Error('LIMIT');})).rejects.toThrow('LIMIT');
    expect(failing).toHaveBeenCalledTimes(1);
  });

  it('returns a previously committed answer on retry, without spending another request',async()=>{
    const generate=vi.fn(), entry={thread:{...thread,version:1},turn:{question:fresh.question,result:report}};
    expect(await converse(parseInput(fresh),store(entry),generate)).toEqual({...report,thread:entry.thread});
    await expect(converse(parseInput({...fresh,question:'Different'}),store(entry),generate)).rejects.toThrow('CONFLICT');
    expect(generate).not.toHaveBeenCalled();
  });

  it('never overwrites another session or continues a deleted discussion',async()=>{
    const generate=vi.fn(async()=>report);
    for(const [db,code] of [
      [store({}, {...page,thread:{...thread,version:5}}),'CONFLICT'],
      [store({}, {code:'MISSING'}),'MISSING'], [store(null),'UNAVAILABLE'],
    ] as const) await expect(converse(parseInput(resume),db,generate)).rejects.toThrow(code);
    expect(generate).not.toHaveBeenCalled();
    await expect(converse(parseInput(resume),store({},page,{code:'CONFLICT'}),generate)).rejects.toThrow('CONFLICT');
    expect(generate).toHaveBeenCalledTimes(1);
  });

  it('merges page boundaries without repeating titles when a discussion moves up',()=>{
    const other={...thread,id:requestId,updatedAt:'2026-12-11T12:23:00Z'};
    const newer={...thread,version:5,updatedAt:'2026-12-12T12:23:00Z'};
    expect(mergeTitles([other,thread],[newer])).toEqual([newer,other]);
  });
});
