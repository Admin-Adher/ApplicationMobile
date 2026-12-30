import type { Input, Result } from '../../lib/copilot/contracts';
import { conversationBudget, type ConversationReply, type Thread, type ThreadPage } from '../../lib/copilot/conversations';
import type { SummaryTurn } from '../../lib/copilot/summaryThread';
import { check, CopilotError } from './copilot-input';

type Frame = Pick<Input, 'brief' | 'focus'>;
type Stored = { context?:Frame; thread?:Thread; turn?:SummaryTurn; turns?:SummaryTurn[];
  older?:boolean; items?:Thread[]; more?:boolean; deleted?:true };
export type ConversationStore = (operation: Record<string,unknown>) =>
  PromiseLike<{data:unknown;error:unknown}>;

// PostgreSQL JSONB rejects NUL and lone surrogates left by UTF-16 clipping.
// Unicode mode preserves valid surrogate pairs, including emoji in site names.
function clip(value:string, max:number):string {
  return value.slice(0,max).replace(/[\u0000\uD800-\uDFFF]/gu,'�');
}

function historyFor(turns: SummaryTurn[]):Input['history'] {
  return turns.slice(-3).flatMap(({question,result}) => [
    {role:'user' as const, text:clip(question,800)},
    {role:'assistant' as const, text:clip(result.text,800)},
  ]);
}

function archived(result: Result):Result {
  // Save just the displayed text and links into BuildTrack. No audio, files,
  // credentials, quota snapshots, catalogues or generated form values.
  const { text, mode, warning } = result;
  const sources = result.sources.slice(0,12).map(({kind,id,label,detail,page}) => ({
    kind,id,label:clip(label,220),detail:detail && clip(detail,520),page,
  }));
  return { text:clip(text,7500), mode, warning:warning && clip(warning,2000), sources };
}

function readPage(data:Stored):ThreadPage {
  check(data.thread && Array.isArray(data.turns) && typeof data.older === 'boolean','UNAVAILABLE');
  return {thread:data.thread,turns:data.turns,older:data.older};
}

// Called after openScope. Only the server binds the validated user, org and
// project to the store. A request can never name an owner or append an answer.
export async function converse(input:Input, db:ConversationStore,
  generate:(effective:Input)=>Promise<Result>):Promise<ConversationReply> {
  const operation=input.conversation;
  check(input.task==='chat' && operation);
  async function run(command:Record<string,unknown>):Promise<Stored> {
    const { data,error }=await db(command);
    check(!error && data && typeof data==='object' && !Array.isArray(data),'UNAVAILABLE');
    if ('code' in data) {
      const code=data.code;
      if (code==='CONFLICT' || code==='MISSING' || code==='INVALID') throw new CopilotError(code);
      throw new CopilotError('UNAVAILABLE');
    }
    return data;
  }
  if (operation.action==='list') {
    const data=await run(operation);
    check(Array.isArray(data.items) && typeof data.more==='boolean','UNAVAILABLE');
    return {items:data.items,more:data.more};
  }
  if (operation.action==='read') return readPage(await run(operation));
  if (operation.action==='delete') {
    check((await run(operation)).deleted,'MISSING');
    return {deleted:true};
  }

  const {id,version,requestId}=operation;
  const question=input.question;
  check(question);
  // A mobile timeout may have happened just after the earlier commit.
  const earlier=await run({action:'lookup',requestId});
  if (earlier.turn) {
    check(earlier.thread && earlier.turn.question===question && (!id || id===earlier.thread.id)
      && earlier.thread.version===version+1,'CONFLICT');
    return {...earlier.turn.result,thread:earlier.thread};
  }
  let frame:Frame = input.brief ? {brief:{...input.brief,excerpt:clip(input.brief.excerpt,3000)}}
    : input.focus ? {focus:input.focus} : {};
  let turns: SummaryTurn[]=[];
  if (id) {
    const data=await run({action:'read',id});
    const page=readPage(data);
    check(page.thread.id===id && version===page.thread.version,'CONFLICT');
    frame=data.context ?? {};
    turns=page.turns;
  }
  // Recover the subject from the original discussion, while fetching fresh
  // chantier facts for every question. Don't forward unrelated local context.
  const result=await generate({
    task:'chat',projectId:input.projectId,lang:input.lang,today:input.today,question,
    brief:frame.brief,focus:frame.focus,history:historyFor(turns),
  });
  const title=Array.from(question.replace(/\s+/g,' ')).slice(0,88).join('');
  const saved=await run({
    action:'append',id,version,requestId,title,context:frame,
    origin:frame.brief?'summary':frame.focus?'focus':'chat',
    turn:{question,result:archived(result)},
  });
  check(saved.thread && saved.turn && saved.turn.question===question,'UNAVAILABLE');
  check(saved.thread.version===version+1 && (!id || id===saved.thread.id),'CONFLICT');
  // Attach only the validated live balance after the archival write.
  return {...saved.turn.result,...conversationBudget(result),thread:saved.thread};
}
