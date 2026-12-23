import type { Input, Lang, Result } from './contracts';
import { summaryInput, type SummaryReport } from './summary';
import { followUpInput, type SummaryTurn } from './summaryThread';

export type Thread = {
  id:string; title:string; updatedAt:string; version:number; origin:'chat'|'summary'|'focus';
};

export type ConversationAction =
  | { action:'list'; offset:number }
  | { action:'read'; id:string; before?:number }
  | { action:'delete'; id:string; version:number }
  | { action:'send'; id?:string; version:number; requestId:string };

export type ThreadPage = { thread: Thread; turns: SummaryTurn[]; older: boolean };
export type ConversationReply = (Result & {thread?:Thread}) | ThreadPage | {items:Thread[];more:boolean} | {deleted:true};

export function messageInput(
  projectId:string, lang:Lang, question:string, requestId:string, thread?:Thread,
  report?:SummaryReport, focus?:Input['focus'],
):Input {
  // For a resumed conversation the server restores its original frame and
  // recent turns. A different page's open card must not replace that frame.
  const input:Input = !thread && report ? followUpInput(projectId,lang,report,[],question) :
    { ...summaryInput(projectId,lang),task:'chat',question,...(!thread && focus ? {focus}: {}) };
  delete input.history;
  return { ...input, conversation:{ action:'send', id:thread?.id, version:thread?.version ?? 0, requestId } };
}

export function mergeTitles(before:Thread[], page:Thread[]):Thread[] {
  return [...new Map([...before, ...page].map(item => [item.id,item])).values()]
    .sort((a,b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));
}
