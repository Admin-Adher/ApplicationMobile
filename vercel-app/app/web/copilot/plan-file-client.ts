import type { Input } from '../../../../lib/copilot/contracts';
import type { PlanPinLayer } from '../../../../lib/copilot/planPinView';
import { jointType, readJointTransfer, type OnJointFile } from '../../../lib/joint-transfer';
import { foregroundRead } from '../../../lib/plan-read-priority';

export async function requestFile(input: Input, headers: Record<string, string>, signal?: AbortSignal, ready?: OnJointFile) {
  const { projectId, task, documentId, planId, lang } = input;
  // Keep the transfer of the prepared image ahead of heavy background pages.
  return foregroundRead(async () => {
    const res = await fetch('/api/copilot/file', { method:'POST', cache:'no-store', redirect:'error', signal,
      priority:task==='plan' ? 'high' : 'auto',
      headers: {...headers, 'Content-Type':'application/json'},
      body: JSON.stringify({ projectId, task, documentId, planId, lang }) });
    if (res.status === 401) throw Error('SESSION');
    if (res.status === 403) throw Error('FORBIDDEN');
    if (res.status === 408 || res.status === 504) throw Error('TIMEOUT');
    const result = res.ok && ready && res.headers.get('content-type')?.split(';')[0]===jointType
      ? await readJointTransfer(res,ready,signal) : await res.json().catch(() => null);
    if (!res.ok) {
      const error=Error(result?.code || 'UNAVAILABLE');
      // Only a gateway failure without an application decision is
      // eligible for the volume reader's one transport retry.
      if (!result?.code && [502,522,524].includes(res.status))
        Object.assign(error,{code:'PLAN_GATEWAY'});
      throw error;
    }
    if (typeof result?.url !== 'string' || typeof result.assetId !== 'string' || !result.assetId) throw Error('UNAVAILABLE');
    return result as { url: string; assetId: string; sheet?:unknown; volumeChecks?:unknown; volumeShapes?:unknown; volumeElevation?:unknown; catalog?:unknown; renderVersion?:unknown; reviews?:unknown; prepared?:unknown } & PlanPinLayer;
  });
}

// Only an explicit reader opening requests the first page of personal
// reviews. File-only tasks and model submissions keep their original body.
export function requestPlanFile(input: Input, headers: Record<string, string>, signal: AbortSignal, picker:boolean, mode?:'comparison', ready?:OnJointFile) {
  const page=input.page ?? 1;
  return requestFile(input, {
    ...headers,
    ...(ready ? {'X-BuildTrack-Transfer':'1'} : {}),
    ...(picker ? {'X-BuildTrack-Plan-Catalog':'1'} : {}),
    ...(mode==='comparison' && !picker && input.task==='plan' && page===1 ? {'X-BuildTrack-Compare':'1'} : {}),
    ...(input.task==='plan' && page===1 ? {'X-BuildTrack-Prepared':'1'} : {}),
    ...(input.task==='plan' && Number.isSafeInteger(page) && page>=1 && page<=9999
      ? {'X-BuildTrack-Plan-Reviews':String(page)} : {}),
  },signal,ready);
}
