// No live project, credentials or uploads. Both entry points use the production
// ReviewSession, InspectionReview, native bridge, web request client and CSS.
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');
const { chromium } = require('playwright-core');

const id = '00000000-0000-4000-8000-000000000001';
const planId = '00000000-0000-4000-8000-000000000002';
const title = 'Joint à reprendre côté porte';
// Synthetic VP8, three keyframes at 1 fps, no audio. Blue at 0 s, green at
// 1 s (the reviewer's choice), amber at 2 s (the proposed finding).
const clip = 'data:video/webm;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAKqEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHGTbuMU6uEElTDZ1OsggETTbuMU6uEHFO7a1OsggJw7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBNgIRMYXZmV0GETGF2ZkSJiECncAAAAAAAFlSua8iuAQAAAAAAAD/XgQFzxYgAAAAAAAAAAZyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhDuaygDgkLCBoLqBWpqBAlWwhFW5gQESVMNn0HNzzWPAi2PFiAAAAAAAAAABZ8iYRaOHRU5DT0RFUkSHi0xhdmMgbGlidnB4Z8ihRaOIRFVSQVRJT05Eh5MwMDowMDowMy4wMDAwMDAwMDAAH0O2dUEC54EAo9SBAACAMAYAnQEqoABaAABHCIWFiJmEiAICAnWqA/gD+AIGypak569GXiOevRl4jnr0ZeI569GXiOevRl4jlAD+/tBUP/ewWCc+/9bv/00UYUx9tACjz4ED6IBwBQCdASqgAFoAAEcIhYWImYSIAgICdPJA6CxqqTXcQ6qk13EOqpNdxDqqTXcQ6qk13EOmAP7nMO9y0Uiv/w2b//w2b//w2b/4YUCj1oEH0IAwBgCdASqgAFoAAEcIhYWImYSIAgICdaoD+AP6AgbKlaYaqk13EOqpNdxDqqTXcQ6qk13EOqpNdxDeAP782gX/42tJe2mf/G1//0cSxWkz/0XAHFO7a7W7j7OBALeK94EB8YIBaPCBA7uQs4ID6LeK94EB8YIBaPCBWbuQs4IH0LeK94EB8YIBaPCBqg==';

async function bundle() {
  const { outputFiles } = await esbuild.build({
    stdin: {
      resolveDir: path.resolve('vercel-app/app/inspection'), loader: 'tsx',
      contents: [
        "import { createRoot } from 'react-dom/client';",
        "import InspectionEntry from './InspectionEntry';",
        "import InspectionPage from './page';",
        "const props = { language:'fr', owner:'demo/demo', planId:'" + planId + "', planName:'Plan test',",
        "revision:'A', planUrl:'', fileType:'png', onRefresh(){} };",
        "createRoot(document.body).render(window.ReactNativeWebView ? <InspectionPage/> : <InspectionEntry {...props}/>);",
      ].join('\n'),
    },
    nodePaths: (process.env.NODE_PATH || '').split(path.delimiter).filter(Boolean),
    bundle: true, write: false, jsx: 'automatic', format: 'esm', outfile: 'review.js',
    define: { 'process.env.NODE_ENV': '"production"' },
    loader: { '.module.css': 'local-css' },
    // This review-only fixture neither records nor opens a PDF.
    external: ['./WebCapture', '../web/plan-reserve-workspace/pdfjs-client', 'pdfjs-dist/*'],
    plugins: [{
      name: 'local-session',
      setup(build) {
        build.onResolve({ filter: /\/supabase-(browser|public-config)$/ }, args => ({ path: args.path, namespace: 'fixture' }));
        build.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
          contents: "export const supabaseUrl='https://buildtrack.test', supabaseBrowser={auth:{getSession:async()=>({data:{session:{user:{id:'demo'}}}})}};",
        }));
      },
    }],
  });
  return new Map(outputFiles.map(file => ['/' + path.basename(file.path), file.text]));
}

function fixture(scenario) {
  const row = {
    id: '00000000-0000-4000-8000-000000000003', at: 0, zone: 'Entrée', x: 52, y: 38,
    title: 'Joint de porte', description: 'Interstice visible', priority: 'medium', selected: true,
    warnings: [], duplicateIds: [], confirmed: false, responsible: '', trade: '', companyId: '',
    deadline: '', action: '', lotId: '',
  };
  const detail = {
    id, planId, createdAt: '2026-01-02T09:00:00Z', duration: 3, revision: 'A', language: 'fr',
    status: 'review', version: 5, count: 1, items: [row], created: [], error: '',
    videoUrl: clip, planUrl: '', zones: [{ at: 0, x: 52, y: 38, label: row.zone }],
    aiAvailable: true, aiAttemptsRemaining: 3,
    aiBudget: { used: 44.08, limit: 8000, remaining: 7955.92, blocked: false, measuredAt: new Date().toISOString() },
    context: {
      plan: { id: planId, name: 'Plan test', revision: 'A', building: 'Villa', level: 'RDC', fileType: 'png' },
      companies: [], lots: [], rules: [], existing: [], mep: [],
    },
  };
  if (scenario === 'ready') Object.assign(detail, { status: 'ready', items: [], count: 0 });
  if (scenario === 'quota') Object.assign(detail.aiBudget, { used: 8000, remaining: 0, blocked: true });
  if (scenario === 'insufficient') Object.assign(detail.aiBudget, { used: 7997, remaining: 3, blocked: true });
  if (scenario === 'unmeasured') Object.assign(detail, { aiBudget: undefined, aiRemaining: 2 });
  if (scenario === 'malformed') detail.aiBudget.limit = 0;
  if (scenario === 'ready') Object.assign(detail, { aiQuota: true, aiRemaining: 0 }); // A legacy quota must not override a live balance.
  if (scenario === 'attempts') Object.assign(detail, { aiAvailable: false, aiAttemptsRemaining: 0 });
  if (scenario === 'committed') Object.assign(detail, {
    status: 'committed', created: [{ itemId: row.id, id: 'created', number: 42 }],
  });
  if (scenario === 'evidence') {
    detail.zones.push({ at: 1, x: 52, y: 38, label: 'Séjour' });
    detail.zones.push({ at: 2, x: 20, y: 32, label: 'Cuisine' });
    detail.context.existing.push({ id: 'existing', title: row.title, number: 412, x: row.x, y: row.y });
    Object.assign(row, {
      at: 1.25, zone: 'Séjour', source: 'ai', selected: false, decision: 'pending', duplicateIds: ['existing'],
      evidence: { at: 1.25, source: 'both', speechAt: 0.1, checked: true },
    });
    detail.items.push({
      ...row, id: '00000000-0000-4000-8000-000000000005', source: 'manual', title: 'Luminaire',
      evidence: undefined, decision: undefined, duplicateIds: [], x: 20, y: 32, at: 2, zone: 'Cuisine',
    });
    detail.count++;
  }
  const writes = [];
  let polls = 0;
  function call(body) {
    if (body.action === 'list') return { enabled: true, aiAvailable: true, inspections: [detail] };
    assert.equal(body.id, id);
    if (body.action === 'get') {
      if (detail.status === 'analyzing') {
        polls++;
        if (scenario === 'interrupted') {
          if (polls <= 4) throw Error('NETWORK');
        } else if (polls === 1) return { id, status: 'analyzing', version: detail.version };
        detail.version++;
        Object.assign(detail.aiBudget, { used: 65.57, remaining: 7934.43, estimated: true });
        detail.aiAttemptsRemaining--;
        if (scenario === 'failed') Object.assign(detail, { status: 'failed', error: 'ai_failed' });
        else {
          const ai = { ...row, id: '00000000-0000-4000-8000-000000000004', at: 2,
            title: 'Plinthe décalée', source: 'ai', selected: false };
          detail.items.push(ai);
          Object.assign(detail, { status: 'review', aiAdded: 1, count: detail.items.length });
        }
      }
      return detail;
    }
    writes.push(body.action);
    assert.equal(body.version, detail.version, 'stale version');
    if (body.action === 'save') {
      assert.equal(body.editDraft, true);
      if (scenario === 'ready') assert.equal(body.items[0].source, 'manual');
      else assert.equal(body.items[0].id, row.id);
      if (scenario === 'save-error') throw Error('CONFLICT');
      detail.status = 'review';
      detail.items = body.items;
      detail.count = body.items.length;
      return { version: ++detail.version };
    }
    assert.equal(body.action, 'analyze');
    assert.equal(body.allowAI, true);
    assert.equal(detail.items[0].title, title, 'analysis started without saving the draft');
    detail.status = 'analyzing';
    detail.version++;
    return { id, status: detail.status };
  }
  return { call, detail, writes, get polls() { return polls; } };
}

// Decode actual JPEG previews. Checking the time alone would miss a stale
// thumbnail or an accidental replacement with a proposed frame.
async function checkChosenPhoto(image) {
  const [r, g, b] = await image.evaluate(async img => {
    await img.decode();
    const ctx = document.createElement('canvas').getContext('2d');
    ctx.drawImage(img, 0, 0, 1, 1);
    return [...ctx.getImageData(0, 0, 1, 1).data];
  });
  assert.ok(g > r + 60 && g > b + 25, 'expected the selected green frame, got ' + [r, g, b]);
}

async function check(browser, files, width, height, scenario) {
  const mobile = width < 600;
  const page = await browser.newPage({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile });
  page.setDefaultTimeout(16000);
  const api = fixture(scenario);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const service = body => {
    try { return { ok: true, data: api.call(body) }; }
    catch (e) {
      if (!['CONFLICT', 'NETWORK'].includes(e.message)) errors.push(e.message);
      return { ok: false, data: { code: e.message } };
    }
  };
  if (mobile) {
    await page.exposeFunction('fixtureService', service);
    await page.addInitScript(proof => {
      window.ReactNativeWebView = { async postMessage(raw) {
        const { type, requestId, body, proof: received } = JSON.parse(raw);
        if (type === 'inspection.close') { window.closedReview = true; return; }
        const reply = received === proof ? await window.fixtureService(body) : { challenge: proof };
        window.dispatchEvent(new CustomEvent('inspection.response', { detail: { requestId, ...reply } }));
      } };
    }, planId);
  }
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === 'https://buildtrack.test') {
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html; charset=utf-8', body:
        '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">' +
        '<link rel="icon" href="data:,"><link rel="stylesheet" href="/review.css"><body style="margin:0"><script type="module" src="/review.js"></script></body>' });
      if (files.has(url.pathname)) return route.fulfill({ body: files.get(url.pathname),
        contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript; charset=utf-8' });
      if (!mobile && url.pathname === '/api/inspections' && req.method() === 'POST') {
        const res = service(req.postDataJSON());
        return route.fulfill({ status: res.ok ? 200 : res.data.code === 'NETWORK' ? 503 : 409, json: res.data });
      }
    }
    errors.push('Unexpected request: ' + url.origin + url.pathname);
    return route.abort();
  });
  const control = key => page.getByTestId('review-' + key);
  const checkBudget = async (container = page) => {
    const meter = container.getByTestId('review-ai-budget');
    const { used, limit, estimated, measuredAt } = api.detail.aiBudget;
    const data = await meter.evaluate(element => {
      const progress = element.querySelector('progress');
      return {
        used: progress.value, limit: progress.max, label: progress.getAttribute('aria-valuetext'),
        estimated: element.dataset.estimated, time: element.querySelector('time')?.dateTime,
        fits: element.scrollWidth <= element.clientWidth + 1 && progress.clientWidth > 0,
      };
    });
    assert.equal(data.fits, true);
    assert.equal(data.used, used);
    assert.equal(data.limit, limit);
    assert.equal(data.time, measuredAt);
    assert.equal(data.estimated, String(!!estimated));
    assert.match(data.label, /8\s*000 neurones/);
    assert.match(await meter.innerText(), estimated ? /Estimation/ : /Mesuré/);
  };
  const originalPhoto = control('card').first().locator('img');
  const click = key => mobile ? control(key).tap() : control(key).click();
  const shot = name => page.screenshot({ path: '/tmp/inspection-hybrid-' + width + '-' + scenario + '-' + name + '.png' });
  const back = async () => {
    if (mobile) assert.equal(await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('inspection.back', { cancelable: true }))), false);
    else await page.keyboard.press('Escape');
    await control('save-leave').waitFor();
  };
  async function open() {
    await page.goto('https://buildtrack.test/' + (mobile ? '?native=1&lang=fr&id=' + id : ''));
    if (!mobile) {
      await page.locator('[data-inspection-button]').click();
      await page.locator('dialog article button').first().click();
    }
    if (api.detail.status === 'ready') {
      await click('add');
      assert.deepEqual(api.writes, [], 'opening a new recording must not clear the draft');
    }
    await control('title').waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  }
  try {
    await open();
    if (scenario === 'evidence') {
      await click('mode-ai');
      const state = () => control('evidence').getAttribute('data-decision');
      const original = control('replay').locator('img');
      assert.equal(await state(), 'pending');
      assert.match(await control('decisions').innerText(), /En attente\s*1/);
      assert.match(await control('replay').innerText(), /Image et commentaire/);
      assert.match(await control('replay').innerText(), /Seconde lecture IA/);
      assert.match(await control('replay').innerText(), /Séjour/);
      await checkChosenPhoto(original);
      await click('listen');
      await page.waitForFunction(() => !document.querySelector('video[controls]').paused);
      await click('replay');
      await page.waitForFunction(() => {
        const v = document.querySelector('video[controls]');
        return v.paused && !v.seeking && Math.abs(v.currentTime - 1.25) < 0.05;
      });
      await click('accept');
      assert.equal(await state(), 'accepted');
      await click('accept');
      assert.equal(await state(), 'pending');
      await click('reject');
      assert.equal(await state(), 'rejected');
      await page.getByRole('button', { name: 'Sélectionner hors refus' }).click();
      assert.equal(await state(), 'rejected', 'bulk selection must preserve explicit rejections');
      await click('reject');
      assert.equal(await state(), 'pending');
      assert.match(await page.locator('body').innerText(), /#412/);
      await control('title').fill('Carrelage à reprendre');
      assert.equal(await state(), 'edited');
      assert.doesNotMatch(await page.locator('body').innerText(), /#412/);
      await page.locator('video[controls]').evaluate(video => { video.currentTime = 2.25; });
      await page.waitForFunction(() => {
        const v = document.querySelector('video[controls]');
        return !v.seeking && Math.abs(v.currentTime - 2.25) < 0.05;
      });
      await page.getByRole('button', { name: 'Choisir cette image' }).click();
      await page.locator('figure img').waitFor();
      await checkChosenPhoto(original);
      assert.match(await control('replay').innerText(), /Séjour/);
      assert.equal(await control('evidence').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
      await control('evidence').scrollIntoViewIfNeeded();
      await shot('edited');
      await click('reject');
      await click('save');
      await page.getByText('Brouillon enregistré').first().waitFor({ state: 'attached' });
      assert.deepEqual(api.writes, ['save']);
      assert.equal(api.detail.items[0].selected, false);
      assert.equal(api.detail.items[0].decision, 'rejected');
      assert.equal(api.detail.items[0].wasEdited, true);
      assert.equal(api.detail.items[0].at, 2.25);
      assert.equal(api.detail.items[0].evidence.at, 1.25);
      assert.equal(api.detail.items[1].decision, undefined);
      await open();
      assert.equal(await state(), 'rejected');
      await checkChosenPhoto(original);
      await click('reject');
      await click('accept');
      assert.equal(await state(), 'edited');
      await click('mode-ai');
      assert.match(await control('decisions').innerText(), /Modifiées\s*1/);
      return;
    }
    if (scenario === 'committed') {
      assert.equal(await control('mode-ai').count(), 0);
      assert.equal(await control('title').isDisabled(), true);
      assert.match(await control('card').innerText(), /#42/);
      assert.deepEqual(api.writes, []);
      return;
    }
    assert.equal(await control('mode-manual').getAttribute('aria-pressed'), 'true');
    assert.equal(await control('card').getAttribute('data-source'), scenario === 'ready' ? 'manual' : 'legacy');
    await control('title').fill(title);
    if (scenario === 'success') {
      await back();
      await click('cancel');
      await click('add');
      await control('title').fill('Reprise manuelle');
      await control('card').first().click();
    }
    if (scenario === 'success' || scenario === 'interrupted') {
      await page.waitForFunction(() => document.querySelector('video[controls]')?.readyState >= 2);
      await page.locator('video[controls]').evaluate(video => {
        video.pause();
        video.currentTime = 1.25;
      });
      await page.waitForFunction(() => {
        const video = document.querySelector('video[controls]');
        return video && !video.seeking && video.readyState >= 2 && Math.abs(video.currentTime - 1.25) < 0.1;
      });
      await page.getByRole('button', { name: 'Choisir cette image' }).click();
      await checkChosenPhoto(page.locator('figure img'));
      await shot('manual');
    }
    await click('mode-ai');
    if (scenario === 'unmeasured' || scenario === 'malformed') {
      assert.equal(await control('ai-budget').count(), 0);
    } else await checkBudget();
    if (['quota', 'attempts', 'insufficient', 'unmeasured', 'malformed'].includes(scenario)) {
      assert.equal(await control('ai-blocked').getAttribute('data-reason'), scenario === 'malformed' ? 'unmeasured' : scenario);
      assert.equal(await control('analyze').count(), 0);
      await shot('blocked');
      await click('mode-manual');
      assert.equal(await control('title').inputValue(), title);
      assert.equal(await control('title').isEditable(), true);
      assert.deepEqual(api.writes, []);
      return;
    }
    await click('analyze');
    await control('ai-consent').waitFor();
    assert.match(await page.locator('dialog[open]').last().innerText(), /Cloudflare Workers AI/);
    await checkBudget(page.locator('dialog[open]').last());
    await shot('consent');
    await click('cancel');
    await click('mode-manual');
    assert.equal(await control('title').inputValue(), title);
    assert.deepEqual(api.writes, [], 'refusing consent must not start analysis');
    await click('mode-ai');
    await click('analyze');
    await click('ai-consent');
    if (scenario === 'interrupted') {
      await control('resume').waitFor({ timeout: 24000 });
      assert.equal(api.polls, 4);
      assert.deepEqual(api.writes, ['save', 'analyze']);
      assert.equal(await control('analyze').count(), 0);
      assert.equal(await control('title').isDisabled(), true);
      assert.equal(await control('title').inputValue(), title);
      await checkChosenPhoto(originalPhoto);
      await shot('waiting');
      await click('resume');
      await control('mode-manual').waitFor();
      assert.equal(await control('title').inputValue(), title);
      assert.equal(await control('title').isEditable(), true);
      await checkChosenPhoto(originalPhoto);
      // The decoder must keep the manually chosen frame after a fresh
      // mount as well as after polling the interrupted session.
      await open();
      assert.equal(await control('title').inputValue(), title);
      await checkChosenPhoto(originalPhoto);
      await click('mode-ai');
      await checkBudget();
      await click('proposals');
      assert.equal(await control('title').inputValue(), 'Plinthe décalée');
      assert.equal(api.polls, 5);
      assert.deepEqual(api.writes, ['save', 'analyze'], 'reopening must only read the result');
      await shot('resumed');
      return;
    }
    if (scenario === 'failed' || scenario === 'save-error') {
      await control('ai-error').waitFor();
      await checkBudget();
      await shot('error');
      await click('mode-manual');
      assert.equal(await control('title').inputValue(), title);
      assert.deepEqual(api.writes, scenario === 'failed' ? ['save', 'analyze'] : ['save']);
      return;
    }
    await control('ai-result').waitFor();
    await checkBudget();
    assert.deepEqual(api.writes, ['save', 'analyze']);
    await shot('suggestions');
    await click('proposals');
    assert.equal(await control('title').inputValue(), 'Plinthe décalée');
    await click('mode-manual');
    await control('card').first().click();
    assert.equal(await control('title').inputValue(), title);
    if (scenario === 'ready') {
      assert.equal(await control('card').count(), 2);
      return;
    }
    await checkChosenPhoto(originalPhoto);
    await control('title').fill(title + ' RDC');
    await back();
    await click('save-leave');
    if (mobile) await page.waitForFunction(() => window.closedReview);
    else await control('title').waitFor({ state: 'detached' });
    assert.deepEqual(api.writes, ['save', 'analyze', 'save']);
    await open();
    assert.equal(await control('title').inputValue(), title + ' RDC');
    await checkChosenPhoto(originalPhoto);
    assert.deepEqual(await control('card').evaluateAll(cards => cards.map(c => c.dataset.source)), ['legacy', 'manual', 'ai']);
    assert.deepEqual(api.detail.items.map(i => [i.title, i.selected]), [
      [title + ' RDC', true], ['Reprise manuelle', true], ['Plinthe décalée', false],
    ]);
    await shot('reopened');
  } catch (e) {
    await shot('failure').catch(() => {});
    console.error((await page.locator('body').innerText()).slice(0, 1000), api.writes, errors);
    throw e;
  } finally {
    await page.close();
    assert.deepEqual(errors, [], 'runtime errors or unexpected requests');
  }
}

async function run() {
  const files = await bundle();
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true });
  try {
    for (const [width, height, scenario] of [
      [320, 568, 'evidence'], [1280, 720, 'evidence'],
      [320, 568, 'success'], [1280, 720, 'success'], [390, 740, 'failed'], [390, 740, 'ready'],
      [1280, 720, 'save-error'], [360, 640, 'quota'], [1280, 720, 'attempts'], [390, 740, 'committed'],
      [320, 568, 'insufficient'], [390, 740, 'unmeasured'], [1280, 720, 'malformed'],
      [390, 740, 'interrupted'], [1280, 720, 'interrupted'],
    ]) {
      console.log(width, height, scenario);
      await check(browser, files, width, height, scenario);
    }
  } finally { await browser.close(); }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
