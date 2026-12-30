import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { it, vi } from 'vitest';
import { evidenceDrafts, persistEvidencePhoto, storedPhotos } from '../lib/nativeReserveEvidenceV3';
import type { Reserve, ReservePhoto } from '../constants/types';

const path = 'file:///documents/photos/fixture.jpg';
const uri = 'file:///cache/camera.jpg';
const user = { id: 'actor', organizationId: 'org', name: 'Test' };
const original: Reserve = {
  id: 'r', chantierId: 'site', planId: 'p', title: 'R', description: 'Details', version: 3, priority: 'medium',
  company: 'A', companies: ['A'], building: 'A', zone: 'north', level: '1', status: 'open', history: [], comments: [],
  createdAt: '2026-06-01', deadline: '—', photoUri: 'btmedia://existing',
};
const photo: ReservePhoto = { id: 'proof', kind: 'resolution', uri: path, takenBy: user.name, takenAt: '2026-06-01' };

// Exercise the real event handlers without loading Expo, the network or a device.
const source = readFileSync('app/reserve/[id].tsx', 'utf8');
const tree = ts.createSourceFile('screen.tsx', source, ts.ScriptTarget.Latest, true);
const component = tree.statements.find(n => ts.isFunctionDeclaration(n) && n.name?.text === 'ReserveDetailScreen') as ts.FunctionDeclaration;
const names = ['keepEvidencePhoto','saveEditPhoto','saveLiftPhoto','handleSubmitLiftRequest','handleSaveEdit',
  'handleRejectVerification','handleAddComment','handleSaveEditComment','handleSignatureSave','handleEnterpriseAck'];
const funcs = component.body!.statements.filter(n => ts.isFunctionDeclaration(n) && names.includes(n.name!.text));
assert.equal(funcs.length, names.length);
const js = ts.transpileModule(funcs.map(f => f.getText(tree)).join('\n'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None },
}).outputText;
function harness(local: boolean, online = true) {
  const noop = () => {};
  const captured = {
    localEvidence: () => local, isOnline: online, ownerKey: 'actor', liveOwner: { current: 'actor' },
    canRequestAssignedLift: vi.fn(()=>false),
    localCaptures: { current: new Map<string,string>() },
    persistEvidencePhoto, storedPhotos, user: { ...user, role: 'conducteur' }, permissions: { canEdit: true },
    reserve: { ...original }, storedReserve: original, isSupabaseConfigured: true,
    sigPadRef: { current: { isEmpty:()=>false, getSVGData:()=>'<svg/>' } }, signataireName:'Staff',
    signingForCompany:null, canSignReserveForCurrentUser:()=>true,
    setSignatureModalVisible:vi.fn(), setSigningForCompany:vi.fn(),
    rejectReason:' Motif ', reserveCompanyNames:['A'], setShowRejectModal:vi.fn(), setRejectReason:vi.fn(),
    comment:' Message ', addComment:vi.fn(), setComment:vi.fn(), setShowCommentBox:vi.fn(),
    updateComment:vi.fn(), editingCommentId:'c', editingCommentText:' Edit ', setEditingCommentId:vi.fn(),setEditingCommentText:vi.fn(),
    persistLocalPhoto: vi.fn(async (_: string) => path), uploadPhoto: vi.fn(async () => 'remote'),
    FileSystem: { documentDirectory: 'file:///documents/', getInfoAsync: vi.fn(async () => ({ exists: true, size: 2 })) },
    Alert: {alert:vi.fn()}, INTERACTIVE_UPLOAD_TIMEOUT_MS: 100, formatDateFR: () => '2026-06-01', genId: () => 'new',
    LIFT_REQUEST_STATUSES: ['open'], setLiftSubmitting: noop, liftSubmitting: false, liftPhotoUploading: false,
    setLiftPhotoUploading: noop, setEditPhotoUploading: noop, setLiftPhoto: vi.fn(), setEditPhotos: vi.fn(),
    t: (s: string) => s, statusLabels: { open: 'Open', verification: 'Verification' },
    liftPhoto: photo as ReservePhoto | null, liftComment: 'Note', setLiftComment: vi.fn(), setLiftModalVisible: vi.fn(),
    updateReserveFields: vi.fn(async (): Promise<string | undefined> => 'draft'),
    updateReserveStatus: vi.fn(), addPhoto: vi.fn(), setSaveSuccess: vi.fn(), setTimeout: noop,
    editVersion: { current: original.version }, editLotId: '', lots: [{ id:'trade',name:'Trade' }],
    activeChantier: { id:'site', buildings:[{id:'b',name:'B',levels:[{id:'two',name:'2'}]}] },
    editPhotoUploading: false, editTitle: 'Edited', editBuilding: 'A', editLevel: '1', editZone: 'north',
    editDescription: 'Details', editCompanies: ['A'], editPriority: 'medium', editDeadline: '',
    buildChangeSummary: () => [{oldVal:'R',newVal:'Edited'}], getReserveDescriptionText: (x: string) => x,
    editPhotos: [photo], allPhotos: storedPhotos(original), setEditModalVisible: vi.fn(),
  };
  const handlers = runInNewContext(js + '\n({' + names.join(',') + '})', captured);
  return { captured, handlers };
}

it.each([true,false])('keeps the picker and lift evidence local in the pilot online=%s', async online => {
  const { captured: x, handlers } = harness(true, online);
  await handlers.saveEditPhoto(uri);
  await handlers.saveLiftPhoto(uri);
  assert.equal(x.uploadPhoto.mock.calls.length, 0);
  assert.equal(x.persistLocalPhoto.mock.calls.length, 2);
  assert.equal(x.localCaptures.current.get('new'), path);
  assert.equal(x.localCaptures.current.has('proof'), false);
  assert.equal(x.setLiftPhoto.mock.calls[0][0].uri, path);
  assert.equal(x.setEditPhotos.mock.calls[0][0]([])[0].uri, path);
  await handlers.handleSubmitLiftRequest();
  await handlers.handleSaveEdit();
  assert.deepEqual(x.updateReserveFields.mock.calls.map(args => (args as unknown[])[1]), ['liftRequest','editPhotos']);
  const lift = (x.updateReserveFields.mock.calls[0] as unknown[])[0] as Reserve;
  assert.equal(lift.photos?.[0].uri, path);
  assert.ok(lift.comments[0].content.includes('Note'));
  assert.equal(lift.status, 'verification');
  for (const fn of [x.addPhoto,x.updateReserveStatus,x.setSaveSuccess]) assert.equal(fn.mock.calls.length, 0);
});

it('preserves a plain status change and a scalar edit without converting the legacy photo placeholder', async () => {
  const { captured: x, handlers } = harness(true);
  x.liftPhoto = null;
  x.liftComment = '  ';
  await handlers.handleSubmitLiftRequest();
  assert.equal(x.updateReserveStatus.mock.calls.length, 1);
  assert.equal(x.updateReserveFields.mock.calls.length, 0);
  x.editPhotos = storedPhotos(original);
  await handlers.handleSaveEdit();
  const args = x.updateReserveFields.mock.calls[0] as unknown[];
  assert.equal(args.length, 1);
  assert.equal((args[0] as Reserve).photoUri, original.photoUri);
  assert.equal((args[0] as Reserve).photos, undefined);
  assert.equal((args[0] as Reserve).title, 'Edited');
});

it('retains a subcontractor request without invoking the staff-only status command', async () => {
  const { captured: x, handlers } = harness(true);
  x.user.role = 'sous_traitant';
  x.liftPhoto = null;
  x.liftComment = '';
  await handlers.handleSubmitLiftRequest();
  assert.equal(x.updateReserveStatus.mock.calls.length, 0);
  assert.equal((x.updateReserveFields.mock.calls[0] as unknown[])[1], 'liftRequest');
});

it('only forwards a typed action for an eligible subcontractor text request, keeping photos in drafts',async()=>{
  for(const attached of [false,true]){
    const {captured:x,handlers}=harness(true);
    x.user.role='sous_traitant';
    x.storedReserve={...original,planId:undefined,photoUri:undefined,assignedLiftEligible:true};
    x.canRequestAssignedLift.mockReturnValue(true);
    x.liftPhoto=attached?photo:null;
    await handlers.handleSubmitLiftRequest();
    const [row,intent]=x.updateReserveFields.mock.calls[0] as unknown[];
    if(attached)assert.equal(intent,'liftRequest');
    else {
      assert.equal(row,x.storedReserve);
      assert.deepEqual(JSON.parse(JSON.stringify(intent)),{action:'requestLift',reason:'Note'});
    }
    assert.equal(x.updateReserveStatus.mock.calls.length,0);
    assert.equal(x.addPhoto.mock.calls.length,0);
  }
});

it('keeps unsaved forms open, rejects a failed copy, and discards picker results after an account switch', async () => {
  const { captured: x, handlers } = harness(true);
  x.updateReserveFields.mockResolvedValue(undefined);
  x.liftPhoto = null;
  await handlers.handleSubmitLiftRequest();
  await handlers.handleSaveEdit();
  assert.equal(x.setEditModalVisible.mock.calls.length + x.setLiftModalVisible.mock.calls.length, 0);
  assert.equal(x.updateReserveStatus.mock.calls.length, 0);
  x.persistLocalPhoto.mockResolvedValueOnce(uri);
  await handlers.saveEditPhoto(uri);
  x.FileSystem.getInfoAsync.mockResolvedValueOnce({ exists:false, size:0 });
  await handlers.saveLiftPhoto(uri);
  const pending = handlers.saveLiftPhoto(uri);
  x.liveOwner.current = 'other';
  await pending;
  for (const fn of [x.uploadPhoto,x.setLiftPhoto,x.setEditPhotos,x.setSaveSuccess]) assert.equal(fn.mock.calls.length, 0);
});

it('keeps the online and offline flow for another organization', async () => {
  for (const online of [true,false]) {
    const { captured: x, handlers } = harness(false,online);
    await handlers.saveEditPhoto(uri);
    await handlers.saveLiftPhoto(uri);
    await handlers.handleSubmitLiftRequest();
    await handlers.handleSaveEdit();
    assert.equal(x.uploadPhoto.mock.calls.length, online ? 2 : 0);
    assert.equal(x.persistLocalPhoto.mock.calls.length, online ? 0 : 2);
    assert.equal(x.updateReserveStatus.mock.calls.length, 1);
    assert.equal(x.addPhoto.mock.calls.length, 2);
    assert.equal(x.setSaveSuccess.mock.calls.length, 2);
  }
});

it('limits the draft summary to the same account, site, drawing and reserve after a restart', () => {
  const entry = {terminal:true,terminalStatus:'plan_local_draft',planCommand:{
    owner:user.id,org:user.organizationId,site:original.chantierId!,reserve:original.id,operation:'op',
    state:'queued' as const,kind:'draft' as const,action:'liftRequest',
    input:{...original,photos:[photo],comments:[{id:'one',authorId:user.id,content:'Note'}]},
  }};
  const rehydrated = JSON.parse(JSON.stringify([entry]));
  assert.deepEqual(evidenceDrafts(rehydrated,user,original),[
    {operation:'op',action:'liftRequest',title:'R',comment:'Note',photos:1},
  ]);
  for (const actor of [null,{...user,id:'other'},{...user,organizationId:'other'}])
    assert.equal(evidenceDrafts(rehydrated,actor,original).length,0);
  for (const row of [{...original,id:'other'},{...original,chantierId:'other'},{...original,planId:'other'}])
    assert.equal(evidenceDrafts(rehydrated,user,row).length,0);
  assert.equal(evidenceDrafts([{...entry,terminal:false}],user,original).length,0);
  assert.ok(source.includes('drafts.map(') && source.includes('Aucun envoi automatique.'));
  const network = readFileSync('context/NetworkContext.tsx','utf8');
  assert.ok(network.includes("if (op?.planCommand?.kind === 'draft') collect(op.planCommand.input)"));
});

it('does not split a refusal into a status and a separate comment, and retains input when writing fails', async () => {
  for (const local of [true,false]) {
    const { captured:x, handlers } = harness(local);
    x.reserve.status='verification';
    handlers.handleRejectVerification();
    await Promise.resolve();
    assert.equal(x.addComment.mock.calls.length,local?0:1);
    assert.equal(x.updateReserveStatus.mock.calls.length,local?0:1);
    assert.equal(x.setSaveSuccess.mock.calls.length,local?0:1);
    if(local) {
      assert.equal(x.updateReserveFields.mock.calls.length,1);
      const intent=(x.updateReserveFields.mock.calls[0] as unknown[])[1];
      assert.deepEqual(JSON.parse(JSON.stringify(intent)),{action:'rejectLift',reason:'Motif'});
      x.addComment.mockResolvedValue(false);
      x.updateComment.mockResolvedValue(false);
      await handlers.handleAddComment();
      await handlers.handleSaveEditComment();
      assert.equal(x.setComment.mock.calls.length,0);
      assert.equal(x.setEditingCommentText.mock.calls.length,0);
    }
  }
});

it('submits text as one explicit staff action, clearing only a durable draft or a queued action',async()=>{
  for(const outcome of ['queued','draft',undefined]){
    const {captured:x,handlers}=harness(true);
    x.liftPhoto=null;
    x.updateReserveFields.mockResolvedValue(outcome);
    await handlers.handleSubmitLiftRequest();
    const [row,intent]=x.updateReserveFields.mock.calls[0] as unknown[];
    assert.equal(row,x.storedReserve);
    assert.deepEqual(JSON.parse(JSON.stringify(intent)),{action:'requestLift',reason:'Note'});
    assert.equal(x.setLiftComment.mock.calls.length,outcome?1:0);
    x.reserve.status='verification';
    handlers.handleRejectVerification();
    // The confirmation handler starts an async callback in a separate VM.
    await new Promise<void>(resolve=>setTimeout(resolve,0));
    assert.equal(x.setRejectReason.mock.calls.length,outcome?1:0);
    assert.equal(x.updateReserveFields.mock.calls.length,2);
    for(const fn of [x.setSaveSuccess,x.addComment,x.addPhoto,x.updateReserveStatus])assert.equal(fn.mock.calls.length,0);
  }
});

it('shows only the owner’s local text request and never needs a speculative comment snapshot',()=>{
  const planCommand={kind:'draft' as const,action:'liftRequest',state:'queued' as const,
    operation:'m',owner:user.id,org:user.organizationId,reserve:original.id,site:original.chantierId!,
    input:{id:original.id,planId:original.planId,chantierId:original.chantierId,title:original.title,reason:'Contrôle'}};
  const queue=[{terminal:true,terminalStatus:'plan_local_draft',planCommand}];
  assert.equal(evidenceDrafts(queue,user,original)[0].comment,'Contrôle');
  assert.deepEqual(evidenceDrafts(queue,{...user,id:'other'},original),[]);
});

it('keeps the edit modal on storage failure or account change, and closes after an owner-bound queue receipt',async()=>{
  for(const result of ['queued',undefined,'draft','changed']){
    const {captured:x,handlers}=harness(true);
    x.editPhotos=storedPhotos(original);
    let release!: (v:string|undefined)=>void;
    x.updateReserveFields.mockReturnValueOnce(new Promise<string|undefined>(resolve=>{release=resolve;}));
    const pending=handlers.handleSaveEdit();
    assert.equal(x.setEditModalVisible.mock.calls.length,0);
    if(result==='changed')x.liveOwner.current='other';
    release(result==='changed'?'queued':result);
    await pending;
    assert.equal(x.setEditModalVisible.mock.calls.length,result==='queued'?1:0);
    assert.equal(x.setSaveSuccess.mock.calls.length,0);
  }
});

it('does not advertise an unsupported signature or acknowledgment as applied or discard the signature pad',async()=>{
  for(const local of [true,false]){
    const {captured:x,handlers}=harness(local);
    x.reserve.enterpriseAcknowledgedAt='2026-03-01';
    x.updateReserveFields.mockResolvedValue(undefined);
    await handlers.handleSignatureSave();
    assert.equal(x.setSignatureModalVisible.mock.calls.length,local?0:1);
    x.reserve.enterpriseAcknowledgedAt=undefined;
    handlers.handleEnterpriseAck();
    const buttons=x.Alert.alert.mock.calls.at(-1)![2];
    await buttons[1].onPress();
    assert.equal(x.updateReserveFields.mock.calls.length,2);
    assert.equal(x.setSaveSuccess.mock.calls.length,local?0:2);
  }
});

it('never accepts a temporary photo URI in a new pilot reserve after a failed copy',async()=>{
  const page=readFileSync('app/reserve/new.tsx','utf8');
  const tree=ts.createSourceFile('new.tsx',page,ts.ScriptTarget.Latest,true);
  const found:ts.FunctionDeclaration[]=[];
  const find=(node:ts.Node):void=>{
    if(ts.isFunctionDeclaration(node)&&node.name?.text==='savePhoto')found.push(node);
    ts.forEachChild(node,find);
  };
  find(tree);
  assert.equal(found.length,1);
  const code=ts.transpileModule(found[0].getText(tree),{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText;
  const {captured:x}=harness(true);
  const setPhotos=vi.fn(),setPhotoUploading=vi.fn();
  const save=runInNewContext(code+'\nsavePhoto',{...x,setPhotos,setPhotoUploading,planSqlBlocked:()=>true});
  x.persistLocalPhoto.mockResolvedValueOnce(uri);
  await save(uri);
  assert.equal(setPhotos.mock.calls.length,0);
  assert.equal(x.Alert.alert.mock.calls.length,1);
  await save(uri);
  assert.equal(setPhotos.mock.calls[0][0]([])[0].uri,path);
});

it('resolves linked mobile edits only for one building and one level at the original version',async()=>{
  const {captured:x,handlers}=harness(true);
  x.editPhotos=storedPhotos(original);
  x.editBuilding='B';
  x.editLevel='2';
  x.editLotId='trade';
  x.editVersion.current=1;
  await handlers.handleSaveEdit();
  assert.equal(x.updateReserveFields.mock.calls.length,0);
  x.editVersion.current=original.version;
  x.activeChantier.buildings.push({...x.activeChantier.buildings[0],id:'ambiguous'});
  await handlers.handleSaveEdit();
  assert.equal(x.updateReserveFields.mock.calls.length,0);
  x.activeChantier.buildings.pop();
  await handlers.handleSaveEdit();
  assert.equal(x.updateReserveFields.mock.calls.length,1);
  const row=(x.updateReserveFields.mock.calls[0] as unknown[])[0] as Reserve;
  assert.deepEqual([row.buildingId,row.levelId,row.lotId],['b','two','trade']);
  assert.equal(row.photoUri,original.photoUri);
});
