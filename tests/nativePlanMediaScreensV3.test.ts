import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { it, vi } from 'vitest';

const readSource = (path:string) => readFileSync(resolve(import.meta.dirname,'..',path),'utf8');
const plans = readSource('app/(tabs)/plans.tsx');
const form = readSource('app/reserve/new.tsx');
const viewer = readSource('components/PdfPlanViewer.tsx');

// Exercise the actual screen callbacks without importing Expo, mounting a
// native view or granting the fixture access to a network, disk or session.
function part(source:string, start:string, end:string) {
  const from = source.indexOf(start), to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from, start);
  return source.slice(from,to);
}
function callbacks(body:string, names:string, context:Record<string,unknown>) {
  const js = transpileModule('(() => {' + body + '\nreturn {' + names + '};})()', {
    compilerOptions:{target:ScriptTarget.ES2022, module:ModuleKind.None},
  });
  return runInNewContext(js.outputText,context,{timeout:1000});
}
const plan = {id:'drawing',chantierId:'site',fileType:'pdf',uri:'https://files.invalid/bare.pdf',revisionNumber:1};
const base = {
  user:{id:'user',organizationId:'pilot',role:'conducteur'},
  process:{env:{EXPO_PUBLIC_PLAN_MEDIA_V3_ORG:'pilot'}}, Platform:{OS:'android'},
  nativePlanMediaV3:(user:{organizationId:string}) => user?.organizationId === 'pilot',
  t:(value:string)=>value, i18n:{language:'fr'},
};

function exportScreen(org:string,reportGrant=false) {
  const show=vi.fn(), busy=vi.fn(), deliver=vi.fn(), row={planId:plan.id};
  const share=vi.fn();
  let unmount=()=>{};
  const screen = callbacks(
    part(plans,'const unknownMediaOwner =','const reportRows = useMemo(') +
    part(plans,'function openPdfModal()', 'const pinSize = Math.max('),
    'openPdfModal,submitPlanReport,handleEmailReport,reportAllowed', {
      ...base,user:{...base.user,organizationId:org},permissions:{canExport:true},
      reports:{pilot:org==='pilot',allowed:org==='pilot'&&reportGrant,legacy:()=>org==='other',share},
      React:{useLayoutEffect:(fn:()=>()=>void)=>{unmount=fn();}},useMemo:(fn:()=>unknown)=>fn(),useRef:()=>({current:null}),
      activeChantierId:plan.chantierId,currentPlanId:plan.id,currentPlan:plan,reportSelection:{current:null},
      submittingReport:{current:false},reportRows:[row],setPdfModalVisible:show,setPdfLoading:busy,
      Alert:{alert:vi.fn()},setGlobalReportProgress:vi.fn(),generateAndSendPdfReport:deliver,
      exportPlanPDF:deliver,exportGlobalReport:deliver,capturePreRenderPlan:deliver,
    });
  return {screen,show,busy,deliver,row,unmount,share};
}

it('blocks direct, sheet, picker and email callbacks for a pilot with ordinary export permission',async()=>{
  const {screen,show,busy,deliver,row} = exportScreen('pilot');
  assert.equal(screen.reportAllowed(),false);
  screen.openPdfModal();
  for (const scope of ['plan','global']) for (const action of ['share','print','email'])
    await screen.submitPlanReport([row],scope,action,'test@example.invalid',{});
  await screen.handleEmailReport([row],'test@example.invalid',null);
  assert.ok(!show.mock.calls.some(([visible])=>visible));
  assert.equal(busy.mock.calls.length,0);
  assert.equal(deliver.mock.calls.length,0);
  assert.match(plans,/onExport=\{openPdfModal\}[\s\S]*?canExport=\{canExportReports\}/);
  assert.match(plans,/pdfModalVisible && currentPlan && canExportReports && \(\s*<ReportPicker/);
  assert.match(plans,/canExportReports && \(\s*<TouchableOpacity[^>]+onPress=\{openPdfModal\}/);
});

it('permits other organizations but revokes existing callbacks on scope teardown',async()=>{
  const {screen,show,busy,row,unmount} = exportScreen('other');
  screen.openPdfModal();
  assert.equal(show.mock.calls[0][0],true);
  assert.equal(screen.reportAllowed(),true);
  unmount();
  assert.equal(screen.reportAllowed(),false);
  await screen.submitPlanReport([row],'plan','share','',{});
  assert.equal(busy.mock.calls.length,0);
  assert.equal(exportScreen('').screen.reportAllowed(),false);
});

it('routes an explicit report grant to selected rows only, never raw plans, printing or email',async()=>{
  const {screen,share,deliver,row,unmount}=exportScreen('pilot',true);
  assert.equal(screen.reportAllowed(),true);
  for(const scope of ['plan','global']){
    await screen.submitPlanReport([row],scope,'share','',{});
    await screen.submitPlanReport([row],scope,'share','test@example.invalid',{});
    await screen.submitPlanReport([row],scope,'email','test@example.invalid',{});
    await screen.submitPlanReport([row],scope,'print','',{});
    await screen.submitPlanReport([{...row}],scope,'share','',{});
  }
  await screen.handleEmailReport([row],'test@example.invalid',null);
  unmount();
  await screen.submitPlanReport([row],'plan','share','',{});
  assert.deepEqual(share.mock.calls,[['global_reserves',[row]],['global_reserves',[row]]]);
  assert.equal(deliver.mock.calls.length,0);
});

it('guards the raw file helpers and the eventual print/share operation independently of the picker',async()=>{
  const reports = callbacks(part(plans,'async function exportPlanPDF(', '// Messages, badges'),
    'exportPlanPDF, exportGlobalReport', {RESERVE_STATUS_COLORS:{},RESERVE_PRIORITY_COLORS:{}});
  await reports.exportPlanPDF(()=>false);
  await reports.exportGlobalReport(()=>false);
  assert.match(plans,/if \(!reportAllowed\(\)\) return;\s*let exportUri[\s\S]{1,90}loadFileAsDataUrl\(planUri,/);
  assert.match(plans,/await exportPlanPDF\(\s*reportAllowed,/);
  assert.match(plans,/await exportGlobalReport\(\s*reportAllowed,/);
  assert.match(plans,/if \(!reportAllowed\(\)\) return;\s*const result = await generateAndSendPdfReport/);
  assert.match(plans,/if \(canShare && reportAllowed\(\)\)/);
});

function placement(overrides:Record<string,unknown>={}) {
  const legacy=vi.fn(async()=>null), modal=vi.fn(), scope=vi.fn(), confirmed=vi.fn();
  const screen=callbacks(
    part(form,'function isImagePlanUri(', 'function SelectRow') +
    part(form,'const selectedPlanSupportsInlinePin =','const selectedPlanPinnedReserves =') +
    part(form,'async function openPinPlacement()', 'function removeDraftPin()'),
    'openPinPlacement,confirmPinPlacement,pinMediaScope,canConfirmPin', {
      ...base,selectedPlan:plan,selectedPlanId:plan.id,chantierPlans:[plan],isSessionValidationPending:false,
      pinModalVisible:false,openedMediaScope:'',pinViewerReady:false,previewPlanId:{current:plan.id},
      previewPin:{x:1,y:2},draftPin:null,setPreviewPin:vi.fn(),setPinViewerReady:vi.fn(),setDraftPin:confirmed,
      setOpenedMediaScope:scope,setPinModalVisible:modal,Alert:{alert:vi.fn()},
      isOnline:false,getCachedPlanUri:legacy,...overrides,
    });
  return {screen,legacy,modal,scope,confirmed};
}

it('passes the complete PDF to the scoped viewer online and offline without a historical lookup',async()=>{
  for (const isOnline of [true,false]) {
    const {screen,legacy,modal,scope}=placement({isOnline});
    await screen.openPinPlacement();
    assert.equal(legacy.mock.calls.length,0);
    assert.deepEqual(modal.mock.calls,[[true]]);
    assert.equal(scope.mock.calls[0][0],screen.pinMediaScope);
  }
  assert.match(form,/<PdfPlanViewer\s+key=\{selectedPlan.id\}\s+mediaPlan=\{selectedPlan\}\s+planUri=\{selectedPlan.uri\}/);
  assert.match(viewer,/await openPilotPdf\(user!,\s*mediaPlan!,\s*isOnline,/);
});

it('only accepts placement after the scoped viewer is ready for that owner and revision',()=>{
  const openedMediaScope = placement().screen.pinMediaScope;
  const ready={pinModalVisible:true,openedMediaScope,pinViewerReady:true};
  const valid=placement(ready);
  valid.screen.confirmPinPlacement();
  assert.equal(valid.confirmed.mock.calls.length,1);
  for (const change of [{pinViewerReady:false},{selectedPlan:{...plan,revisionNumber:2}},
    {user:{...base.user,id:'different'}},{isSessionValidationPending:true}]) {
    const stale=placement({...ready,...change});
    stale.screen.confirmPinPlacement();
    assert.equal(stale.confirmed.mock.calls.length,0);
  }
  assert.match(form,/onReady=\{pilotPdf \? \(\) => setPinViewerReady\(true\)/);
  assert.match(form,/disabled=\{!canConfirmPin\}/);
});

it('keeps the existing offline check outside the pilot and blocks an unresolved pilot owner',async()=>{
  const other=placement({user:{...base.user,organizationId:'other'}});
  await other.screen.openPinPlacement();
  assert.equal(other.legacy.mock.calls.length,1);
  assert.equal(other.modal.mock.calls.length,0);
  for (const state of [{user:{}},{isSessionValidationPending:true}]) {
    const pending=placement(state);
    await pending.screen.openPinPlacement();
    assert.equal(pending.legacy.mock.calls.length,0);
    assert.equal(pending.modal.mock.calls.length,0);
  }
});

function retryScreen(overrides:Record<string,unknown>={}) {
  const attempt=vi.fn(), open=vi.fn(async()=>({localUri:'file:///mock/authorized.pdf'}));
  const legacy=vi.fn(), source=vi.fn(), loading=vi.fn();
  let unmount=()=>{};
  const screen=callbacks(
    part(viewer,'const pilotFailure =','function changePage(') +
    part(viewer,'async function loadRemote()', 'async function loadLocal()'),
    'canRetryPilot,retryPilotPdf,loadRemote', {
      ...base, pilot:true, mediaPlan:plan, planId:plan.id, planUri:plan.uri, isImagePlan:false,
      viewerLoading:false, loadError:null, offlineUnavailable:true, isOnline:true,
      isSessionValidationPending:false, mounted:{current:true}, cancelled:false,
      currentMediaCacheUserId:()=>base.user.id, pilotAttempt:0, setPilotAttempt:attempt,
      React:{useLayoutEffect:(fn:()=>()=>void)=>{unmount=fn();}}, useRef:()=>({current:null}),
      setUriLoading:loading, openPilotPdf:open, getPlanUriForDisplay:legacy, getCachedPlanUri:legacy,
      canUseDirectLocalUri:()=>true, forcedInlineLocalUri:null, setResolvedUri:source,
      setLoadError:vi.fn(), setOfflineUnavailable:vi.fn(), setFromCache:vi.fn(), ...overrides,
    });
  return {screen,attempt,open,legacy,source,loading,unmount};
}

it('enables a manual retry on reconnection and accepts a single press per failed load',async()=>{
  const {screen,attempt,open,legacy,source,loading}=retryScreen();
  assert.equal(screen.canRetryPilot,true);
  assert.equal(attempt.mock.calls.length,0);
  assert.equal(open.mock.calls.length,0);
  screen.retryPilotPdf();
  screen.retryPilotPdf();
  assert.deepEqual(attempt.mock.calls,[[1]]);
  assert.deepEqual(loading.mock.calls,[[true]]);
  // The attempt counter drives the existing scoped effect, never connectivity alone.
  assert.match(viewer,/\}, \[planUri, planId, isImagePlan, isLocalUri, isRemoteUri, forcedInlineLocalUri, pilot, pilotAttempt\]\)/);
  assert.match(viewer,/onPress=\{retryPilotPdf\} disabled=\{!canRetryPilot\}/);
  await screen.loadRemote();
  assert.equal(open.mock.calls.length,1);
  assert.deepEqual(open.mock.calls[0].slice(0,3),[base.user,plan,true]);
  assert.deepEqual(source.mock.calls,[['file:///mock/authorized.pdf']]);
  assert.equal(legacy.mock.calls.length,0);
});

it('rejects stale presses after account, role or revision changes and outside the failed pilot viewer',()=>{
  const key=(user:unknown,plan:unknown)=>callbacks(
    part(viewer,'const key = pilot ? JSON.stringify(', 'return <MobileViewer '),
    'key',{pilot:true,user,plan}).key;
  const active=key(base.user,plan);
  assert.notEqual(active,key({...base.user,id:'different'},plan));
  assert.notEqual(active,key({...base.user,role:'admin'},plan));
  assert.notEqual(active,key(base.user,{...plan,revisionNumber:2}));
  const stale=retryScreen({loadError:'failed',offlineUnavailable:false});
  assert.equal(stale.screen.canRetryPilot,true);
  stale.unmount();
  stale.screen.retryPilotPdf();
  assert.equal(stale.attempt.mock.calls.length,0);
  for (const change of [{pilot:false},{isOnline:false},{viewerLoading:true},{isSessionValidationPending:true},
    {mediaPlan:null},{planId:'other'},{planUri:'other'},{isImagePlan:true},{offlineUnavailable:false},
    {mounted:{current:false}},{currentMediaCacheUserId:()=>'different'}]) {
    const {screen,attempt,loading}=retryScreen(change);
    screen.retryPilotPdf();
    assert.equal(attempt.mock.calls.length,0);
    assert.equal(loading.mock.calls.length,0);
  }
});
