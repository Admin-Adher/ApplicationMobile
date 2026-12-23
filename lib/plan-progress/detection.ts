import { isScanTarget, type Input } from '../copilot/contracts';

export type DuctCandidates = {
  ducts: { points: { x:number; y:number }[]; width?: number }[];
  partial: boolean;
};

// Use only the host's active file. The editor cannot select another plan,
// supply a URL to fetch, forward a token or submit a progress operation here.
export function scanInput(projectId:string | undefined, planId:string, ref:string, payload:unknown):Input {
  if (!projectId || !planId || !ref || !payload || typeof payload !== 'object') throw Error('INPUT');
  const {page,pageCount,image,target} = payload as Record<string,unknown>;
  if (target !== undefined && !isScanTarget(target)) throw Error('INPUT');
  if (typeof page !== 'number' || typeof pageCount !== 'number' || !Number.isSafeInteger(page) ||
      !Number.isSafeInteger(pageCount) || page < 1 || page > pageCount || pageCount > 2000 ||
      typeof image !== 'string' || image.length > 1_400_000 || !image.startsWith('data:image/jpeg;base64,/9j/')) throw Error('INPUT');
  return {task:'plan', lang:'fr', projectId, planId, page, pageCount, images:[image], ductScanRef:ref,
    ...(target === undefined ? {} : {target})};
}

export async function scanWithTimeout(run:(controller:AbortController)=>Promise<DuctCandidates>) {
  const controller = new AbortController();
  const timer = setTimeout(()=>controller.abort(), 95_000);
  try {
    const data = await run(controller);
    if (!Array.isArray(data?.ducts)) throw Error('MODEL');
    return {ducts:data.ducts,partial:data.partial===true};
  } finally { clearTimeout(timer); }
}
