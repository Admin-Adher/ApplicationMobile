import { strict as assert } from 'node:assert';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, it, vi } from 'vitest';
import { analyzeInspection, inspectionMaxNeurons, isInspectionAIConfigured } from '../vercel-app/lib/inspection-ai';
import { inspectionSourceWarnings, matchInspection } from '../vercel-app/lib/inspection-matching';
import type { InspectionContext, InspectionStart } from '../vercel-app/lib/inspection-types';

function sample() {
  const video = Buffer.from('000000206674797069736f6d0000000069736f6d6d70343269736f3261766331', 'hex');
  const start: InspectionStart = {
    id: 'a9edf391-7c3b-477f-86e4-290e1b8c81df', planId: 'private-plan', revision: 'A', language: 'es', allowAI: true,
    mime: 'video/mp4', duration: 22, size: video.length,
    zones: [{ at: 0, x: 12, y: 34, label: 'Suite 41' }, { at: 8, x: 0, y: 100, label: 'Local 800' }],
  };
  const context: InspectionContext = {
    plan: { id: start.planId, name: 'Private plan', revision: 'A', level: '1', building: 'N', fileType: 'pdf' },
    lots: [{ id: 'air', name: 'Ventilation' }, { id: 'cable', name: 'Electricidad' }],
    companies: [{ id: 'one', name: 'Entreprise A' }, { id: 'two', name: 'Entreprise B' }],
    rules: [
      { lotId: 'air', companyId: 'two' },
      { lotId: 'air', companyId: 'one', building: 'n', level: '1', zone: 'Suite 41', responsible: 'Responsable A' },
      { lotId: 'cable', companyId: 'two', building: 'N' },
    ],
    existing: [
      { id: 'old', x: 12.5, y: 33, title: 'Gaine non raccordée', lotId: 'air' },
      { id: 'far', x: 33, y: 12, title: 'Conducto sin conexión', lotId: 'air' },
      { id: 'different', x: 12, y: 34, title: 'Porte à régler' },
    ],
    mep: [{ id: 'private-mep', label: 'CTA-34', status: 'Contrôlé' }],
  };
  return { start, context, video };
}

const duct = {
  source: 'both', frame: 1, speech: 0, at: 3.25, title: 'Conducto sin conexión', description: 'El conducto CTA-34 está desconectado.',
  priority: 'medium', discipline: 'hvac', trade: 'Ventilación', action: 'Revisar la conexión.', uncertain: false,
};

const secret = 'inspection-test-only-000000000000000000';
const endpoint = 'https://inspection.test.workers.dev/v1/inspect';
const workerUrl = pathToFileURL(resolve(import.meta.dirname, '../workers/buildtrack-inspections.mjs')).href;
const calls: { url: string; options: RequestInit }[] = [];
const transforms: { mode: string; time: string; duration?: string; imageCount?: number }[] = [];
const mediaStreams: number[] = [];
const models: string[] = [];
let prompt = '';
let vision: { max_completion_tokens: number; response_format: { type: string } };
let completion: unknown;
let tail: unknown;
let verification: unknown;
let transcript: unknown;
let coverage: unknown;
let lastCheck = '';
let failure: (() => Response) | undefined;
let noAudio = false;
let silent = false;
let noVideo = false;
let oversized = false;
function respond(items: unknown[], finishReason = 'stop', overflow = false) {
  completion = { usage: { neurons: 6.5 }, choices: [{ finish_reason: finishReason, message: { content: JSON.stringify({ items, overflow }) } }] };
}

// Exercise the deployed entry point as an ES module. Only the two platform bindings are doubles.
const env = {
  BUILDTRACK_INSPECTION_SECRET: secret,
  MEDIA: {
    input(source: ReadableStream<Uint8Array>) {
      return {
        transform() { return this; },
        output(options: (typeof transforms)[number]) {
          transforms.push(options);
          return {
            async response() {
              const data = await new Response(source).arrayBuffer();
              mediaStreams.push(data.byteLength);
              if (options.mode === 'audio') {
                if (noAudio) throw new Error('No track');
                return new Response('AAC', { headers: { 'Content-Type': 'audio/mp4' } });
              }
              if (noVideo) throw new Error('No picture');
              return new Response(oversized ? new Uint8Array(2 ** 21 + 1) : 'JPEG', { headers: { 'Content-Type': 'image/jpeg' } });
            },
          };
        },
      };
    },
  },
  AI: {
    async run(model: string, payload: typeof vision & { audio?: string; task?: string; messages?: unknown[] }) {
      models.push(model);
      if (model === '@cf/openai/whisper-large-v3-turbo') {
        assert.equal(payload.audio, Buffer.from('AAC').toString('base64'));
        assert.equal(payload.task, 'transcribe');
        if (transcript) return transcript;
        if (silent) return { text: '', usage: { neurons: 12.25 } };
        return { usage: { neurons: 12.25 }, text: 'Défaut constaté.', segments: [{ start: 1.25, end: 5, text: 'Défaut constaté.' }, {start: 8,end: 10,text:'Caja suelta.'}] };
      }
      assert.equal(model, '@cf/google/gemma-4-26b-a4b-it');
      const body = JSON.stringify(payload.messages);
      if ((payload.response_format as {json_schema?:{name:string}}).json_schema?.name === 'coverage') {
        lastCheck = body;
        return coverage;
      }
      if ((payload.response_format as {json_schema?:{name:string}}).json_schema?.name === 'verification') {
        lastCheck = body;
        if (verification instanceof Error) throw verification;
        return verification;
      }
      prompt = body;
      if (body.includes('absoluteStart\\":60') && tail) return tail;
      vision = payload;
      return completion;
    },
  },
};

async function runWorker(request: Request, bindings: Partial<typeof env> = env): Promise<Response> {
  const worker = (await import(/* @vite-ignore */ workerUrl)).default;
  return worker.fetch(request, bindings);
}
beforeEach(() => {
  calls.length = 0;
  mediaStreams.length = 0;
  transforms.length = 0;
  models.length = 0;
  silent = noVideo = noAudio = oversized = false;
  failure = undefined;
  tail = transcript = coverage = undefined;
  verifyWith([]);
  lastCheck = '';
  respond([duct]);
  vi.stubEnv('BUILDTRACK_INSPECTION_SECRET', secret);
  vi.stubEnv('BUILDTRACK_INSPECTION_WORKER_URL', endpoint);
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    calls.push({ url, options });
    if (failure) return failure();
    return runWorker(new Request(url, options));
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('runs a private binary inspection through both Cloudflare bindings with no project metadata', async () => {
  const data = sample();
  respond([
    { ...duct, source: 'speech', frame: -1, speech: 1, at: 8, title: 'Caja suelta', description: 'Se indica una caja suelta.', discipline: 'power', trade: 'CFO' },
    { ...duct, x: 99, y: 22, companyId: 'two', responsible: 'Other', id: 'forced', confirmed: true,
      photoRef: 'btmedia://fake', deadline: '2027-01-01' },
  ]);
  const result = await analyzeInspection(data);
  assert.equal(calls.length, 1);
  const { url, options } = calls[0];
  assert.equal(url, endpoint);
  const headers = new Headers(options.headers);
  assert.equal(headers.get('authorization'), 'Bearer ' + secret);
  assert.equal(headers.get('content-type'), 'video/mp4');
  assert.equal(headers.get('x-inspection-seconds'), '22');
  assert.equal(headers.get('x-inspection-language'), 'es');
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal);
  assert.deepEqual(Buffer.from(await new Response(options.body).arrayBuffer()), data.video);
  assert.deepEqual(mediaStreams, [data.video.length, data.video.length, data.video.length]);
  assert.doesNotMatch(prompt, /inspection-test-only|Suite 41|Local 800|Entreprise A|Responsable A|private-|CTA-34|Gaine non raccordée|Electricidad/i);
  assert.match(prompt, /Spanish/);
  assert.match(prompt, /Défaut constaté/);
  assert.match(prompt, /data:image\/jpeg;base64,SlBFRw==/);
  assert.equal(vision.response_format.type, 'json_schema');
  assert.ok(vision.max_completion_tokens <= 8192);
  assert.deepEqual(models, ['@cf/openai/whisper-large-v3-turbo','@cf/google/gemma-4-26b-a4b-it','@cf/google/gemma-4-26b-a4b-it']);
  assert.deepEqual(result.map(r => [r.at, r.zone, r.x, r.y, r.lotId, r.companyId, r.responsible]), [
    [2.75, 'Suite 41', 12, 34, 'air', 'one', 'Responsable A'],
    [8, 'Local 800', 0, 100, 'cable', 'two', ''],
  ]);
  assert.deepEqual(result[0].duplicateIds, ['old']);
  assert.match(result[0].warnings.join(' '), /MEP.*CTA-34/);
  assert.match(result[1].warnings.join(' '), /oral/);
  assert.notEqual(result[0].id, result[1].id);
  for (const item of result) {
    assert.match(item.id, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/);
    assert.deepEqual([item.selected, item.confirmed, item.deadline, item.photoRef], [true, false, '', undefined]);
  }
});

it('leaves uncertain trades empty, preserves repeated points and separates review warnings', async () => {
  const data = sample();
  respond([{ ...duct, uncertain: true }, { ...duct, at: 5.5, discipline: 'other' }]);
  const result = await analyzeInspection(data);
  for (const item of result) {
    assert.deepEqual([item.lotId, item.companyId, item.responsible], ['', '', '']);
    assert.match(item.warnings.join(' '), /ubicación/);
  }
  assert.doesNotMatch(inspectionSourceWarnings(result[0].warnings).join(' '), /MEP|lote/);
  assert.match(inspectionSourceWarnings(result[0].warnings).join(' '), /Verifique/);
  data.context.lots.push({ id: 'other', name: 'VENTILATION' });
  respond([duct]);
  assert.equal((await analyzeInspection(data))[0].lotId, '');
});

it('refuses ambiguous, unknown or out-of-scope contractors and avoids loose MEP matches', () => {
  const { context } = sample();
  const item = { ...duct, lotId: 'air', zone: 'Suite 41', x: 12, y: 34 };
  context.rules.push({ lotId: 'air', companyId: 'two', building: 'N', level: '1', zone: 'Suite 41' });
  assert.equal(matchInspection(item, context, 'fr').companyId, '');
  context.rules.pop();
  assert.equal(matchInspection({ ...item, zone: '' }, context, 'fr').companyId, '');
  context.companies.shift();
  assert.equal(matchInspection(item, context, 'fr').companyId, '');
  context.plan.level = '-1';
  assert.equal(matchInspection(item, context, 'fr').companyId, 'two');
  assert.doesNotMatch(matchInspection({ ...item, description: 'CTA-345' }, context, 'en').warnings.join(' '), /MEP/);
  context.rules = [{ lotId: 'air', companyId: 'two', building: 'Other' }];
  context.lots[0].companyId = 'two';
  assert.equal(matchInspection(item, context, 'fr').companyId, '');
});

it('forwards MOV and WebM to media processing and supports zero proposals', async () => {
  const data = sample();
  respond([]);
  data.start.mime = 'video/quicktime';
  assert.deepEqual(await analyzeInspection(data), []);
  assert.equal(new Headers(calls[0].options.headers).get('content-type'), 'video/quicktime');
  data.video = Buffer.from('1a45dfa39f4286810142f7810142f2810442f381084282847765626d4287810442858102', 'hex');
  data.start.size = data.video.length;
  data.start.mime = 'video/webm';
  await analyzeInspection(data);
  assert.equal(new Headers(calls[1].options.headers).get('content-type'), 'video/webm');
});

it('stops before any transfer without consent, configuration, a valid scope or a bounded clip', async () => {
  const data = sample();
  for (const change of [
    { allowAI: false }, { duration: 91 }, { size: 0 }, { revision: 'B' }, { planId: 'unknown' },
    { zones: [] }, { zones: [{ x: 101, y: 0, at: 0, label: '' }] },
  ]) {
    await assert.rejects(analyzeInspection({ ...data, start: { ...data.start, ...change } }), { code: 'ai_input' });
  }
  await assert.rejects(analyzeInspection({ ...data, video: Buffer.alloc(data.video.length) }), { code: 'ai_input' });
  const oversized = new Uint8Array(40 * 1024 * 1024 + 1);
  await assert.rejects(analyzeInspection({ ...data, video: oversized, start: { ...data.start, size: oversized.length } }), { code: 'ai_input' });
  for (const unsafe of ['http://demo.workers.dev/v1/inspect', 'https://other.invalid/v1/inspect', endpoint + '?x=y']) {
    vi.stubEnv('BUILDTRACK_INSPECTION_WORKER_URL', unsafe);
    assert.equal(isInspectionAIConfigured(), false);
  }
  vi.stubEnv('BUILDTRACK_INSPECTION_WORKER_URL', endpoint);
  vi.stubEnv('BUILDTRACK_INSPECTION_SECRET', '');
  assert.equal(isInspectionAIConfigured(), false);
  await assert.rejects(analyzeInspection(data), { code: 'ai_unavailable' });
  assert.equal(calls.length, 0);
});

it('fails closed on truncated, blocked, malformed, unsafe or out-of-range observations', async () => {
  for (const reason of ['length', 'content_filter']) {
    respond([duct], reason);
    await assert.rejects(analyzeInspection(sample()), { code: 'ai_result' });
  }
  for (const items of [
    [{ ...duct, at: -1 }], [{ ...duct, at: 23 }], [{ ...duct, discipline: '__proto__' }],
    [{ ...duct, title: 'https://example.invalid' }], [{ ...duct, title: 1 }],
    [{ ...duct, priority: 'invalid' }], Array(21).fill(duct),
  ]) {
    respond(items);
    await assert.rejects(analyzeInspection(sample()), { code: 'ai_result' });
  }
  completion = { choices: [{ finish_reason: 'stop', message: { content: '{' } }] };
  await assert.rejects(analyzeInspection(sample()), { code: 'ai_result' });
});

it('redacts upstream errors and never retries a billable generation implicitly', async () => {
  failure = () => new Response('secret upstream message', { status: 429 });
  await assert.rejects(analyzeInspection(sample()), { code: 'ai_rate', message: 'ai_rate' });
  assert.equal(calls.length, 1);
  failure = () => { throw new Error('secret upstream message'); };
  await assert.rejects(analyzeInspection(sample()), { code: 'ai_provider', message: 'ai_provider' });
  assert.equal(calls.length, 2);
  failure = () => { throw Object.assign(new Error('secret upstream message'), { name: 'TimeoutError' }); };
  await assert.rejects(analyzeInspection(sample()), { code: 'ai_timeout', message: 'ai_timeout' });
  assert.equal(calls.length, 3);
});

it('uses only positive receipts, including billed generations with rejected proposals',async()=>{
  const observed:number[]=[];
  const onUsage=(n:number)=>{observed.push(n);};
  const data=sample();
  assert.ok(inspectionMaxNeurons(data.start.duration)>0);
  assert.ok(inspectionMaxNeurons(90)>=inspectionMaxNeurons(1));
  assert.throws(()=>inspectionMaxNeurons(91),{code:'ai_input'});
  const result={items:[],overflow:false,missingAudio:false};
  for (const usage of [null,{}, {neurons:-8}, {neurons:0}, {neurons:'3'}, {neurons:18.239}]) {
    failure=()=>Response.json({...result,usage});
    assert.deepEqual(await analyzeInspection(data,onUsage),[]);
  }
  failure=()=>Response.json({...result,items:[{...duct,at:99}],usage:{neurons:4}});
  await assert.rejects(analyzeInspection(data,onUsage),{code:'ai_result'});
  failure=()=>Response.json({usage:{neurons:5}},{status:422});
  await assert.rejects(analyzeInspection(data,onUsage),{code:'ai_result'});
  failure=()=>Response.json({usage:{neurons:-9}},{status:422});
  await assert.rejects(analyzeInspection(data,onUsage),{code:'ai_result'});
  assert.deepEqual(observed,[18.239,4,5]);
});

it('checks English output language and warns when the provider reached the limit', async () => {
  const data = sample();
  data.start.language = 'en';
  data.start.duration = 90;
  data.start.zones = Array.from({ length: 20 }, (_, at) => ({ at, x: at, y: 1, label: 'Zone ' + at }));
  transcript={text:'Défaut constaté.',segments:Array.from({length:10},(_,i)=>({start:i===1?1.25:i,text:'Défaut '+i})),usage:{neurons:3}};
  const items = data.start.zones.map(z => ({ ...duct, source:'speech', frame:-1, speech:z.at % 10, at:z.at }));
  respond(items.slice(10).map(i => ({ ...i, at: i.at + 50 })), 'stop', true);
  tail = completion;
  respond(items.slice(0, 10), 'stop', true);
  const result = await analyzeInspection(data);
  assert.equal(result.length, 20);
  assert.equal(result[19].x, 19);
  assert.equal(result[19].at, 69);
  assert.match(result[19].warnings.join(' '), /20 suggestions/);
  assert.equal(calls.length, 1);
  assert.match(prompt, /English/);
  assert.match(prompt, /61.25/);
  assert.equal(mediaStreams.length, 6);
  assert.equal(models.length, 4);
  assert.deepEqual(transforms.map(x => [x.mode, x.time, x.duration]), [
    ['spritesheet','0s','30s'], ['spritesheet','30s','30s'], ['audio','0s','60s'],
    ['spritesheet','60s','15s'], ['spritesheet','75s','15s'], ['audio','60s','30s'],
  ]);
});

it('authenticates before touching the media or model and bounds the posted binary', async () => {
  const req = (auth: string, size = 32, duration = 10) => new Request(endpoint, {
    method: 'POST', body: new Uint8Array(32), headers: {
      authorization: 'Bearer ' + auth, 'content-type': 'video/mp4', 'content-length': String(size),
      'x-inspection-language': 'fr', 'x-inspection-seconds': String(duration),
    },
  });
  assert.equal((await runWorker(req(secret), {})).status, 401);
  assert.equal((await runWorker(req('1'.repeat(secret.length)))).status, 401);
  assert.equal((await runWorker(req(secret, 40 * 1024 * 1024 + 1))).status, 400);
  assert.equal((await runWorker(req(secret, 32, 90.01))).status, 400);
  assert.equal((await runWorker(req(secret), { ...env, MEDIA: undefined })).status, 503);
  assert.equal(models.length, 0);
  assert.equal(transforms.length, 0);
});

it('warns about a missing track, refuses invented speech, and fails safely without images', async () => {
  noAudio = true;
  respond([{ ...duct, source: 'visual' }]);
  assert.match((await analyzeInspection(sample()))[0].warnings.join(' '), /Audio no disponible/);
  assert.deepEqual(models, ['@cf/google/gemma-4-26b-a4b-it','@cf/google/gemma-4-26b-a4b-it']);
  respond([duct]);
  await assert.rejects(analyzeInspection(sample()), { code: 'ai_result' });
  noVideo = true;
  await assert.rejects(analyzeInspection(sample()), { code: 'ai_provider' });
  noVideo = false;
  oversized = true;
  await assert.rejects(analyzeInspection(sample()), { code: 'ai_result' });
});

it('meters both bindings once, including multiple audio tracks and a rejected generation', async () => {
  const values: number[] = [];
  const bill = (n: number) => { values.push(n); };
  const data = sample();
  data.start.duration = 17;
  respond([{ ...duct, source: 'visual', uncertain: false, trade: 'medium' }], 'stop', true);
  const items = await analyzeInspection(data, bill);
  assert.deepEqual(transforms.map(x => [x.time, x.duration, x.imageCount]), [
    ['0s', '9s', 3], ['9s', '8s', 3], ['0s', '17s', undefined],
  ]);
  assert.deepEqual([items[0].lotId, items[0].companyId, items[0].trade], ['', '', '']);
  assert.match(items[0].warnings.join(' '), /Verifique/);
  assert.doesNotMatch(items[0].warnings.join(' '), /20 propuestas/);
  data.start.duration = 90;
  const first = completion;
  respond([{ ...duct, at: 62 }]);
  tail = completion;
  completion = first;
  await analyzeInspection(data, bill);
  respond([duct], 'length');
  await assert.rejects(analyzeInspection(data, bill), { code: 'ai_result' });
  completion = { choices: [{ finish_reason: 'stop', message: { content: '{"items":[],"overflow":false}' } }] };
  await analyzeInspection(data, bill);
  assert.deepEqual(values, [23.75, 42.5, 37.5]); // No partial receipt.
});

it('bounds concurrent reads at segment boundaries and never loses the tail', async () => {
  silent = true;
  for (const duration of [0.8, 1, 5, 6, 30, 30.5, 60, 60.25, 80, 81, 90]) {
    const data = sample();
    data.start.duration = duration;
    data.start.zones.length = 1;
    transforms.length = 0;
    respond([]);
    await analyzeInspection(data);
    assert.ok(transforms.length <= 6);
    const audio = transforms.filter(t => t.mode === 'audio');
    assert.equal(audio.reduce((n, t) => n + parseInt(t.duration || '0'), 0), Math.ceil(duration));
    const picture = transforms.filter(t => t.mode !== 'audio').at(-1)!;
    assert.equal(parseInt(picture.time) + parseInt(picture.duration || '1'), Math.ceil(duration));
  }
});

it('keeps silent footage in human review without assigning trades or assuming severity', async () => {
  silent = true;
  respond([{ at: 4, frame: 1, title: 'Cable', description: 'Cable vertical', action: 'Verificar recorrido' }]);
  const result = await analyzeInspection(sample());
  assert.equal(result.length, 1);
  assert.deepEqual([result[0].priority, result[0].confirmed, result[0].lotId, result[0].companyId, result[0].trade],
    ['low', false, '', '', '']);
  assert.match(result[0].warnings.join(' '), /Verifique/);
  respond([duct]);
  await assert.rejects(analyzeInspection(sample()), { code: 'ai_result' });
});

function verifyWith(reviews: unknown[], neurons=5) {
  verification = { usage:{neurons}, choices:[{finish_reason:'stop',message:{content:JSON.stringify({reviews})}}] };
}

it('selects a sharper frame within the targeted strip, retains the oral cue and bills both passes',async()=>{
  const values:number[]=[];
  respond([{...duct,frame:0,speech:0}]);
  verifyWith([{index:0,frame:1,result:'supported'}]);
  const [found]=await analyzeInspection(sample(),n=>values.push(n));
  assert.deepEqual(found.evidence,{at:2.75,source:'both',speechAt:1.25,checked:true});
  assert.equal(found.at,2.75);
  assert.equal(found.confirmed,false);
  assert.equal(models.length,3);
  assert.equal(mediaStreams.length,3);
  assert.equal((lastCheck.match(/image_url":\{/g)||[]).length,1);
  assert.doesNotMatch(lastCheck,/private-plan|Suite 41|Entreprise A|Responsable A/);
  assert.deepEqual(values,[23.75]);
});

it('keeps a reported issue when not visible and discards an unsupported visual guess',async()=>{
  respond([{...duct,frame:0,speech:0},{...duct,frame:1,speech:-1,source:'visual'}]);
  verifyWith([{index:0,frame:-1,result:'speech_only'},{index:1,frame:-1,result:'discard'}]);
  const found=await analyzeInspection(sample());
  assert.equal(found.length,1);
  assert.deepEqual(found[0].evidence,{at:1.25,source:'speech',speechAt:1.25,checked:true});
  assert.equal(found[0].lotId,'');
  assert.match(found[0].warnings.join(' '),/oral/);
});

it('ignores a malformed verification in full, never creates a new issue or silently discounts usage',async()=>{
  respond([{...duct,frame:0,speech:0}]);
  const values:number[]=[];
  for(const rows of [
    [{index:2,frame:0,result:'supported'}],
    [{index:0,frame:4,result:'supported'}],
    [{index:0,frame:0,result:'new'}],
    [{index:0,frame:0,result:'discard'},{index:0,frame:0,result:'supported'}],
  ]){
    verifyWith(rows);
    const [found]=await analyzeInspection(sample(),n=>values.push(n));
    assert.deepEqual(found.evidence,{at:0,source:'both',speechAt:1.25,checked:false});
  }
  verification=new Error('upstream');
  const found=await analyzeInspection(sample(),n=>values.push(n));
  assert.equal(found.length,1);
  assert.deepEqual(values,[23.75,23.75,23.75,23.75]);
});

it('keeps individual speech cues inside one long segment without inventing timestamps',async()=>{
  transcript={text:'Primero. Segundo.',segments:[{start:1,text:'Primero. Segundo.',
    words:[{start:1,word:'Primero.'},{start:12,word:' Segundo.'}]}],usage:{neurons:5}};
  respond([{...duct,source:'speech',speech:1,frame:-1}]);
  const [found]=await analyzeInspection(sample());
  assert.equal(found.at,12);
  assert.equal(found.evidence?.speechAt,12);
  assert.equal(found.zone,'Local 800');
  assert.equal(models.length,2);
  assert.equal(lastCheck,'');
});

it('rejects invented or out-of-range references and refuses client-like evidence fields',async()=>{
  for(const change of [{frame:8,speech:0},{frame:0,speech:2},{frame:0.5,speech:0},{frame:-1,speech:0}]){
    respond([{...duct,...change}]);
    await assert.rejects(analyzeInspection(sample()),{code:'ai_result'});
  }
  respond([{...duct,checked:true,speechAt:12,evidence:{at:12}}]);
  const [found]=await analyzeInspection(sample());
  assert.deepEqual(found.evidence,{at:2.75,source:'both',speechAt:1.25,checked:false});
  failure=()=>Response.json({items:[{...duct,speechAt:40}],missingAudio:false,overflow:false});
  await assert.rejects(analyzeInspection(sample()),{code:'ai_result'});
});

it('rejects a dual-source assertion missing either reference, and honours an explicit negative review',async()=>{
  for(const change of [{frame:undefined},{speech:undefined}]){
    respond([{...duct,...change}]);
    await assert.rejects(analyzeInspection(sample()),{code:'ai_result'});
  }
  respond([duct]);
  verifyWith([{index:0,frame:-1,result:'discard'}]);
  assert.deepEqual(await analyzeInspection(sample()),[]);
});

it('preserves a useful silent window if the other window has no audio or observations',async()=>{
  noAudio=true;
  const data=sample();
  data.start.duration=85;
  respond([]);
  tail=completion;
  respond([{...duct,source:'visual'}]);
  const [found]=await analyzeInspection(data);
  assert.ok(found.evidence && found.at<60);
  assert.match(found.warnings.join(' '),/Audio no disponible/);
  respond([]);
  await assert.rejects(analyzeInspection(data),{code:'ai_result'});
});

it('excludes speech in the rounded media tail and rejects a falsely associated remark',async()=>{
  const data=sample();
  data.start.duration=17.4;
  transcript={text:'Défaut. Bruit.',segments:[{start:1,text:'Défaut.'},{start:17.6,text:'Bruit.'}],usage:{neurons:4}};
  respond([{...duct,source:'speech',speech:0}]);
  const [found]=await analyzeInspection(data);
  assert.equal(found.at,1);
  assert.doesNotMatch(prompt,/Bruit/);
  respond([{...duct,source:'speech',speech:1}]);
  await assert.rejects(analyzeInspection(data),{code:'ai_result'});
});

it('rechecks unlinked speech once, accepting only anchored, distinct, unassigned suggestions', async()=>{
  transcript={text:'Défaut. Étiquette manquante. Autre zone.',usage:{neurons:3},segments:[
    {start:1,text:'Défaut.'},{start:9,text:'Étiquette manquante.'},{start:14,text:'Autre zone.'}]};
  respond([{...duct,source:'speech',frame:-1,speech:0}]);
  const candidate={cue:1,anchor:'Étiquette manquante',title:'Étiquetage',description:'Mention orale',action:'À vérifier'};
  coverage={usage:{neurons:4},choices:[{finish_reason:'stop',message:{content:JSON.stringify({missing:[
    candidate,{...candidate,cue:2,title:'Autre'},{...candidate,cue:0,title:'Nouveau',anchor:'Défaut.'},
  ]})}}]};
  const bill:number[]=[];
  const found=await analyzeInspection(sample(),n=>bill.push(n));
  assert.equal(found.length,2);
  assert.deepEqual(found[1].evidence,{source:'speech',at:9,speechAt:9,checked:true});
  assert.deepEqual([found[1].lotId,found[1].companyId,found[1].confirmed],['','',false]);
  assert.equal(models.length,3);
  assert.equal((lastCheck.match(/image_url":\{/g)||[]).length,1);
  assert.doesNotMatch(lastCheck,/private-plan|Suite 41|Entreprise A|Responsable A/);
  assert.deepEqual(bill,[13.5]);
});

it('treats a visual compliance claim as a check and strips unsupported replacement orders',async()=>{
  const data=sample();
  data.start.language='fr';
  respond([{...duct,source:'visual',speech:-1,title:'Boîtier non conforme',
    description:'Le boîtier nécessite un remplacement par le modèle XYZ.',action:'Installer le modèle XYZ.'}]);
  const [found]=await analyzeInspection(data);
  assert.equal(found.title,'Boîtier à vérifier');
  assert.doesNotMatch(found.description+found.action,/XYZ|non conforme|installer/i);
  assert.equal(found.priority,'low');
  assert.equal(found.lotId,'');
});

it('does not route an electrical remark to a ceiling contractor on a mismatched model code',async()=>{
  respond([{...duct,trade:'Electricidad',discipline:'hvac',source:'speech',frame:-1}]);
  const [found]=await analyzeInspection(sample());
  assert.deepEqual([found.lotId,found.companyId],['','']);
});
