import { NextResponse } from 'next/server';
import { authenticateRequest, enforcePrivateMediaClient } from './server-auth';
import { checkRateLimit } from './rateLimit';
import { CopilotError, readCopilotBody, check } from './copilot-input';
import { modelConfigured, ModelError, readBudget } from './copilot-model';
import { answer, catalog } from './copilot-engine';
import { openScope, resolveFile, snapshot } from './copilot-scope';

const headers = {'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff'};
const codes = { SESSION:401, FORBIDDEN:403, INVALID:400, UNAVAILABLE:503, LIMIT:429, RATE:429, INPUT:422,
  TOO_LARGE:413, MODEL:502, NETWORK:503 };

export async function copilotRequest(request:Request,fileOnly=false) {
  try {
    const auth = await authenticateRequest(request,undefined,{reportUnavailable:true});
    check(auth,'SESSION');
    const gate = await enforcePrivateMediaClient(request,auth.supabase);
    check(gate.allowed,gate.status===503?'UNAVAILABLE':'FORBIDDEN');
    check(checkRateLimit('copilot:'+auth.authority.userId,45,60000).allowed,'RATE');
    const input=await readCopilotBody(request,fileOnly);
    const scope=await openScope(auth,input);
    if (fileOnly) return NextResponse.json(await resolveFile(auth,scope,input),{headers});
    // Recheck the selected private asset after extraction and immediately before use.
    if (input.assetId) await resolveFile(auth,scope,input);
    const enabled=scope.enabled && modelConfigured();
    const d=await snapshot(scope,input);
    if (input.task==='catalog') {
      const budget=enabled ? await readBudget(auth.supabase) : undefined;
      return NextResponse.json({...catalog(d,input.lang),enabled,canCreate:scope.canCreate,
        canExport:scope.canExport,...budget},{headers});
    }
    check(!request.signal.aborted,'NETWORK');
    const result=await answer(auth.supabase,input,d,enabled);
    // A summary needs no full catalogue of records to render or to check export rights.
    if (input.task==='summary') return NextResponse.json({...result,
      siteName:scope.site.name,canExport:scope.canExport},{headers});
    return NextResponse.json(result,{headers});
  } catch (e) {
    const code = e instanceof CopilotError || e instanceof ModelError ? e.code : 'UNAVAILABLE';
    return NextResponse.json({code},{status:codes[code],headers});
  }
}
