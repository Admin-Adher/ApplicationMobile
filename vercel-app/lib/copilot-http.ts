import { planFrame } from './plan-wire-server';
import { NextResponse } from 'next/server';
import { authenticateRequest, enforcePrivateMediaClient } from './server-auth';
import { checkRateLimit } from './rateLimit';
import { cachedAnswer,planMemory } from './copilot-memory';
import { CopilotError, readCopilotBody, readPlanReview, check } from './copilot-input';
import { modelConfigured, ModelError, readBudget, runModel } from './copilot-model';
import { answer, catalog } from './copilot-engine';
import { converse } from './copilot-conversations';
import { openScope, resolveFile, snapshot } from './copilot-scope';

const headers = {'Cache-Control':'private, no-store', 'X-Content-Type-Options':'nosniff'};
const codes = { MISSING:404, CONFLICT:409, SESSION:401, FORBIDDEN:403, INVALID:400, UNAVAILABLE:503, LIMIT:429, RATE:429, INPUT:422,
  TOO_LARGE:413, MODEL:502, NETWORK:503 };

export async function copilotRequest(request:Request,fileOnly=false,memoryOnly=false) {
  try {
    // New readers request the initial corrections for one page. Other
    // calls (including all writes) keep their independent authorization.
    const page = fileOnly && !memoryOnly ? request.headers.get('x-buildtrack-plan-reviews') : null;
    const early = page && /^[1-9]\d{0,3}$/.test(page) ? await readCopilotBody(request,true) : undefined;
    let counted = false;
    if (early?.task==='plan' && early.planId) {
      const { openPlanBundle } = await import('./copilot-opening');
      const opened = await openPlanBundle(request,early,Number(page));
      if (opened) {
        const responseHeaders={...headers,'Server-Timing':opened.timing};
        const frame=opened.transportV2 && planFrame(request,opened.data,responseHeaders);
        return frame || NextResponse.json(opened.data,{headers:responseHeaders});
      }
      counted = true; // paginated or indirect link, already counted against the caller
    }
    const auth = await authenticateRequest(request,undefined,{reportUnavailable:true,checkMediaClient:fileOnly || memoryOnly});
    check(auth,'SESSION');
    const gate = auth.mediaGate ?? await enforcePrivateMediaClient(request,auth.supabase);
    check(gate.allowed,gate.status===503?'UNAVAILABLE':'FORBIDDEN');
    if (!counted) check(checkRateLimit('copilot:'+auth.authority.userId,45,60000).allowed,'RATE');
    if(memoryOnly){
      const {scope:selection,change}=await readPlanReview(request);
      const input={...selection,task:'plan' as const};
      const scope=await openScope(auth,input,true);
      if(change)check(scope.canCreate,'FORBIDDEN');
      const pin=change?.review.pin;
      const file=await resolveFile(auth,scope,input,!!pin);
      if(pin)check('planPins' in file && file.planPins?.some(p=>p.id===pin.id &&
        p.number===pin.number && p.x===pin.x && p.y===pin.y),'CONFLICT');
      check(!request.signal.aborted,'NETWORK');
      const memory=await planMemory(auth,scope,selection,change);
      // Older readers treat every revision as a correction to the drawing.
      if(!selection.pinLinks){
        memory.revisions=memory.revisions.filter(r=>!r.pin);
        memory.references=memory.references?.filter(f=>!f.originalPolygon);
      }
      return NextResponse.json(memory,{headers});
    }
    const input=early ?? await readCopilotBody(request,fileOnly);
    const withPicker=fileOnly && input.task==='plan' && request.headers.get('x-buildtrack-plan-catalog')==='1';
    const scope=input.task==='chat'?await openScope(auth,input,fileOnly,withPicker,request):
      await openScope(auth,input,fileOnly,withPicker);
    if (fileOnly) {
      // The selected viewer needs one authenticated request. Older readers,
      // comparisons and document tools retain the original file contract.
      if (withPicker) {
        const enabled=scope.enabled && modelConfigured();
        const selected=resolveFile(auth,scope,input);
        let verifiedMenu: Awaited<ReturnType<typeof snapshot>> | undefined;
        const authorizedMenu = snapshot(scope,{
          task:'catalog',catalogFor:'plan',projectId:scope.projectId,lang:input.lang,
        }).then(menu => {
          check(menu.plans.some(p => p.id===input.planId),'FORBIDDEN');
          verifiedMenu=menu;
          return menu;
        });
        const pickerData=Promise.all([
          authorizedMenu,
          enabled ? readBudget(auth.supabase) : undefined,
        ]).catch(error => {
          if (error instanceof CopilotError && error.code === 'UNAVAILABLE') return undefined;
          throw error;
        });
        // Keep the existing allowance for the project visibility check.
        // Once both the selected asset and menu are verified, only the
        // optional AI quota remains. Never discard an authorized list
        // solely because quota information is late.
        let finished=false;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let quotaTimer: ReturnType<typeof setTimeout> | undefined;
        const grace=selected.then(() => {
          if (finished) return;
          return new Promise<undefined>(done => {
            timer=setTimeout(() => done(undefined),2500);
            void authorizedMenu.then(() => {
              if (!finished && enabled) quotaTimer=setTimeout(() => done(undefined),120);
            }, () => { /* pickerData handles a refused or missing plan. */ });
          });
        });
        const [file,extra]=await Promise.all([selected,Promise.race([pickerData,grace])])
          .finally(() => { finished=true; clearTimeout(timer); clearTimeout(quotaTimer); });
        check(!request.signal.aborted,'NETWORK');
        // If only the list failed, leave the file usable and let the picker
        // retry by itself. A plan absent from a successful list is stale.
        const menu=extra?.[0] ?? verifiedMenu;
        if (!menu) return NextResponse.json(file,{headers});
        const budget=extra?.[1];
        const picker={...catalog(menu,input.lang),enabled,canCreate:scope.canCreate,
          canExport:scope.canExport,...budget};
        return NextResponse.json({...file,catalog:picker},{headers});
      }
      return NextResponse.json(await resolveFile(auth,scope,input),{headers});
    }
    // Recheck the selected private asset after extraction and immediately before use.
    if (input.assetId) await resolveFile(auth,scope,input);
    const enabled=scope.enabled && modelConfigured();
    if (input.ductScanRef) {
      check(enabled,'UNAVAILABLE');
      await resolveFile(auth,scope,input);
      check(!request.signal.aborted,'NETWORK');
      const result=await runModel(auth.supabase,{task:'plan',lang:'fr',images:input.images!,
        question:'', context:JSON.stringify({ductScan:true,target:input.target})});
      check(result.scan,'MODEL');
      return NextResponse.json(result.scan,{headers});
    }
    if (input.conversation) {
      const result=await converse(input, operation => auth.supabase.rpc('site_conversations',{
        p_owner:auth.authority.userId, p_org:scope.org, p_site:scope.projectId, p_input:operation,
      }), async effective => {
        check(enabled,'UNAVAILABLE');
        const records=await snapshot(scope,effective);
        check(!request.signal.aborted,'NETWORK');
        const response=await (await import('./copilot-agent')).siteChat(request,auth,scope,effective,records,enabled);
        check(!request.signal.aborted,'NETWORK');
        return response;
      });
      return NextResponse.json(result,{headers});
    }
    if (input.task==='catalog') {
      const [d,budget]=await Promise.all([
        snapshot(scope,input),enabled ? readBudget(auth.supabase) : undefined,
      ]);
      return NextResponse.json({...catalog(d,input.lang),enabled,canCreate:scope.canCreate,
        canExport:scope.canExport,...budget},{headers});
    }
    const d=await snapshot(scope,input);
    check(!request.signal.aborted,'NETWORK');
    if(input.task==='plan'&&input.analysis&&input.assetId&&input.planId&&input.page){
      check(enabled,'UNAVAILABLE');
      const memory=await planMemory(auth,scope,{projectId:scope.projectId,lang:input.lang,
        planId:input.planId,assetId:input.assetId,page:input.page});
      check(!request.signal.aborted,'NETWORK');
      const result=await cachedAnswer([scope.org,auth.authority.userId,input,d,memory.version,memory.metersPerWidth,memory.references],
        ()=>answer(auth.supabase,input,d,enabled,memory));
      return NextResponse.json(result,{headers});
    }
    const result=input.task==='chat'?await (await import('./copilot-agent')).siteChat(request,auth,scope,input,d,enabled):
      await answer(auth.supabase,input,d,enabled);
    // A summary needs no full catalogue of records to render or to check export rights.
    if (input.task==='summary') return NextResponse.json({...result,
      siteName:scope.site.name,canExport:scope.canExport},{headers});
    return NextResponse.json(result,{headers});
  } catch (e) {
    const code = e instanceof CopilotError || e instanceof ModelError ? e.code : 'UNAVAILABLE';
    return NextResponse.json({code},{status:codes[code],headers});
  }
}
