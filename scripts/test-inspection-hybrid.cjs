// No live project, credentials or uploads. Both entry points use the production
// ReviewSession, InspectionReview, native bridge, web request client and CSS.
const assert = require('node:assert/strict');
const { tmpdir } = require('node:os');
const path = require('node:path');
const esbuild = require('esbuild');
const { chromium } = require('playwright-core');

const id = '00000000-0000-4000-8000-000000000001';
const planId = '00000000-0000-4000-8000-000000000002';
const title = 'Joint à reprendre côté porte';
const fieldScenarios = ['fields-ai', 'fields-manual', 'companies-only'];
const edited = {
  zone: 'Palier nord', title: 'Porte du palier', description: 'Un jour de 4 mm sous le vantail.',
  action: 'Régler les paumelles.', trade: 'Menuiserie intérieure', lotId: 'lot-2',
  companyId: 'atelier', responsible: 'Camille Martin', priority: 'high', deadline: '2032-04-19',
  pointVerified: true,
};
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
        "const props = { language:new URLSearchParams(location.search).get('lang') || 'fr', owner:'demo/demo', planId:'" + planId + "', planName:'Plan test',",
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
  if (['evidence', 'review', 'layout', 'commit', 'frame-error', 'resume', ...fieldScenarios].includes(scenario)) {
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
    if (scenario !== 'evidence') {
      detail.planUrl = 'data:image/svg+xml,' + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><path fill="none" stroke="#246" stroke-width="8" d="M8 8H632V472H8ZM300 8V290"/></svg>');
      detail.context.companies = [{ id: 'demo-co', name: 'Entreprise témoin' }];
      detail.context.lots = [{ id: 'lot-1', name: 'Menuiserie', companyId: 'demo-co' }];
      Object.assign(row, {
        title: 'Joint de porte discontinu', description: 'Un jour apparaît entre le mur et le montant droit de la porte.',
        action: 'Contrôler le joint.', companyId: 'demo-co', lotId: 'lot-1', trade: 'Menuiserie',
      });
      Object.assign(detail.context.existing[0], { title: 'Joint à reprendre côté porte', zone: row.zone, lotId: row.lotId });
      detail.items[1] = {
        ...row, id: '00000000-0000-4000-8000-000000000005', at: 0.25, zone: 'Entrée',
        title: 'Plinthe décalée', description: 'La plinthe dépasse près de la marche.', duplicateIds: [],
        evidence: { at: 0.25, source: 'visual', checked: true },
      };
      detail.items.push({
        ...row, id: '00000000-0000-4000-8000-000000000006', at: 2.25, x: 20, y: 32, zone: 'Cuisine',
        title: 'Passage de gaine à vérifier', description: 'Une gaine dépasse du mur près de la boîte.',
        duplicateIds: [], evidence: { at: 2.25, source: 'visual', checked: false },
        companyId: '', lotId: '', trade: '',
      });
      if (fieldScenarios.includes(scenario)) {
        detail.context.existing = [];
        detail.context.companies.push({ id: 'atelier', name: 'Atelier du Bois' });
        detail.context.lots.push({ id: 'lot-2', name: 'Portes', companyId: 'demo-co' });
        row.duplicateIds = [];
        detail.items[1].decision = 'rejected';
        // A separate unfinished manual finding must survive editing and saving the first.
        const draft = { ...detail.items[2], source: 'manual', title: '', responsible: 'À vérifier' };
        delete draft.decision;
        delete draft.evidence;
        detail.items[2] = draft;
        if (scenario === 'fields-manual') {
          row.source = 'manual';
          row.selected = true;
          delete row.evidence;
          delete row.decision;
          detail.items.splice(1, 1);
        }
        if (scenario === 'companies-only') {
          detail.context.lots = [];
          detail.context.manualCompanyIds = ['atelier'];
          for (const item of detail.items) item.lotId = '';
          Object.assign(row, { companyId: '', warnings: ['Lot à préciser.'] });
        }
      }
      if (scenario === 'resume') {
        const source = detail.items[1];
        detail.items = Array.from({ length: 20 }, (_, i) => ({
          ...source, id: i === 0 ? row.id : '00000000-0000-4000-8000-0000000000' + (10 + i),
          title: 'Constat ' + (i + 1), selected: i < 11,
          decision: i < 11 ? 'accepted' : i < 19 ? 'rejected' : 'pending',
        }));
      }
      detail.count = detail.items.length;
    }
  }
  const writes = [];
  const uploaded = new Map();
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
        else if (scenario === 'empty') Object.assign(detail, { status: 'review', aiAdded: 0 });
        else {
          const ai = { ...row, id: '00000000-0000-4000-8000-000000000004', at: 2,
            title: scenario === 'review' ? 'Porte à ajuster' : 'Plinthe décalée',
            source: 'ai', selected: false, duplicateIds: [],
            evidence: scenario === 'review' ? { at: 2, source: 'visual', checked: true } : undefined };
          detail.items.push(ai);
          Object.assign(detail, { status: 'review', aiAdded: 1, count: detail.items.length });
        }
      }
      return detail;
    }
    writes.push(body.action);
    assert.equal(body.version, detail.version, 'stale version');
    if (['commit', 'frame-error', 'companies-only'].includes(scenario) && body.action === 'frame') {
      assert.equal(body.itemId, row.id, 'never upload an unselected frame');
      assert.ok(!uploaded.has(body.itemId), 'a frame must be uploaded exactly once');
      assert.match(body.jpeg, /^data:image\/jpeg;base64,/);
      if (scenario === 'frame-error') throw Error('NETWORK');
      const photoRef = 'btmedia://' + body.itemId;
      uploaded.set(body.itemId, photoRef);
      return { photoRef };
    }
    if (['commit', 'companies-only'].includes(scenario) && body.action === 'commit') {
      assert.deepEqual(body.items.map(item => item.id), [row.id]);
      assert.equal(detail.items.length, 3, 'all draft rows must be saved before commit');
      if (scenario === 'commit') {
        assert.deepEqual(detail.items.map(item => item.decision), ['accepted', 'pending', 'pending']);
        assert.equal(body.items[0].companyId, 'demo-co');
      } else {
        assert.equal(body.items[0].companyId, 'atelier');
        assert.equal(body.items[0].lotId, '');
        assert.doesNotMatch(body.items[0].warnings.join(' '), /\blot\b/i);
        assert.equal(body.items[0].pointVerified, true);
        assert.equal(detail.items[1].decision, 'rejected');
        assert.equal(detail.items[2].title, '');
      }
      assert.equal(uploaded.size, 1);
      assert.equal(body.items[0].photoRef, uploaded.get(row.id));
      assert.ok(body.items[0].selected && body.items[0].confirmed);
      detail.created = [{ itemId: row.id, id: 'created', number: 413 }];
      detail.status = 'committed';
      detail.version++;
      return { created: detail.created };
    }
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
    if (scenario === 'review') {
      assert.deepEqual(detail.items.map(item => item.decision), ['accepted', 'rejected', 'accepted']);
      assert.equal(detail.items[1].title, 'Plinthe à reprendre');
      assert.equal(detail.items[1].wasEdited, true);
    } else assert.equal(detail.items[0].title, title, 'analysis started without saving the draft');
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

async function check(browser, files, width, height, scenario, lang = 'fr', native = width < 600) {
  const mobile = native || width < 600;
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
  if (native) {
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
      if (!native && url.pathname === '/api/inspections' && req.method() === 'POST') {
        const res = service(req.postDataJSON());
        return route.fulfill({ status: res.ok ? 200 : res.data.code === 'NETWORK' ? 503 : 409, json: res.data });
      }
    }
    errors.push('Unexpected request: ' + url.origin + url.pathname);
    return route.abort();
  });
  const control = key => page.getByTestId('review-' + key);
  const visible = key => control(key).filter({ visible: true });
  const dialog = page.locator('dialog[open]').last();
  const reader = control('reader');
  const checkBudget = async (container = page) => {
    const meter = container.getByTestId('review-ai-budget').filter({ visible: true });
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
  const press = locator => mobile ? locator.tap() : locator.click();
  const click = key => press(visible(key));
  const field = key => page.getByTestId('finding-' + key);
  const useField = key => press(field(key));
  const shot = name => page.screenshot({ path: path.join(process.env.INSPECTION_SHOTS || tmpdir(),
    'inspection-hybrid-' + [width, height, native ? 'native' : 'web', lang, scenario, name].join('-') + '.png') });
  const dismiss = async () => {
    if (native) assert.equal(await page.evaluate(() =>
      window.dispatchEvent(new CustomEvent('inspection.back', { cancelable: true }))), false);
    else await page.keyboard.press('Escape');
  };
  const back = async () => {
    await dismiss();
    await control('save-leave').waitFor();
  };
  async function manual() {
    await click('options');
    await checkBudget(dialog);
    await click('mode-manual');
    await control('title').waitFor();
    assert.equal(await control('mode-manual').getAttribute('aria-pressed'), 'true');
  }
  async function editTitle(value, keyboard = false) {
    await click('edit');
    await useField('tab-finding');
    if (mobile && keyboard) await page.setViewportSize({ width, height: 285 });
    await field('title').fill(value);
    assert.equal(await field('title').evaluate(el => el === document.activeElement), true);
    if (mobile && keyboard) await page.setViewportSize({ width, height });
    await click('return');
  }
  async function selectCompany(id, query) {
    await useField('company');
    const search = field('company-search');
    await search.fill(query.normalize('NFD').replace(/[\u0300-\u036f]/g, ''));
    const result = field('company-option').and(page.locator('[data-id="' + id + '"]'));
    await result.waitFor();
    assert.equal(await field('company-option').filter({ visible: true }).count(), 1);
    await press(result);
    await search.waitFor({ state: 'hidden' });
    assert.match(await field('company').innerText(), new RegExp(query, 'i'));
  }
  async function checkStep(key) {
    const control = field(key);
    await control.waitFor();
    const overflow = await control.evaluate(el => {
      for (let node = el.parentElement; node; node = node.parentElement) {
        if (node.scrollWidth > node.clientWidth + 1) return [node.tagName, node.className, node.scrollWidth, node.clientWidth];
      }
      return null;
    });
    assert.equal(overflow, null, key + ' horizontal overflow ' + JSON.stringify(overflow));
  }
  async function typeField(key, value, keyboard = false) {
    const input = field(key);
    await press(input);
    if (mobile && keyboard) {
      // Simulate the smaller visible viewport of an Android WebView with its IME open.
      await page.setViewportSize({ width, height: Math.max(210, Math.round(height * 0.55)) });
    }
    if (keyboard) {
      await page.keyboard.press('Control+a');
      await page.keyboard.insertText(value);
      await page.waitForFunction(key => {
        const el = document.activeElement;
        if (el?.dataset.testid !== 'finding-' + key) return false;
        const r = el.getBoundingClientRect();
        const body = el.closest('[data-testid="finding-body"]').getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth + 1 && r.top >= Math.max(0, body.top) - 1
          && r.bottom <= Math.min(innerHeight, body.bottom) + 1
          && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === el;
      }, key, { timeout: 3000 });
      await shot('keyboard-' + key);
      if (mobile) await page.setViewportSize({ width, height });
    } else await input.fill(value);
    assert.equal(await input.inputValue(), value, key);
  }
  async function testFields() {
    const ai = scenario !== 'fields-manual';
    const companiesOnly = scenario === 'companies-only';
    const previous = structuredClone(api.detail.items);
    const footer = field('editor').locator('footer button');
    const launch = async () => {
      if (ai) await click('edit');
      else await useField('open');
      await checkStep('zone');
    };
    const cancelTitleChange = async value => {
      await field('title').fill(value);
      await useField('cancel');
      await field('editor').waitFor({ state: 'hidden' });
    };
    const assertNoLots = async () => {
      assert.equal(await field('lot').count(), 0);
      assert.doesNotMatch(await page.locator('body').innerText(), /lot à préciser|précise[rz] (?:le|un) lot|lot manquant/i);
      assert.doesNotMatch((await page.getByRole('alert').allInnerTexts()).join(' '), /\blots?\b/i);
    };
    await launch();
    const toolbar = await field('editor').evaluate(el => {
      const buttons = el.querySelectorAll('nav button, footer button, [data-testid="review-save"], [data-testid="review-return"]');
      return [...buttons].filter(button => {
        const range = document.createRange();
        range.selectNodeContents(button);
        return button.offsetWidth < 44 || button.offsetHeight < 44 || button.scrollWidth > button.clientWidth + 1
          || new Set(Array.from(range.getClientRects(), line => Math.round(line.top))).size > 1;
      }).map(button => button.innerText);
    });
    assert.deepEqual(toolbar, [], 'editor navigation labels must fit on one line with 44 px targets');
    assert.equal(await field('zone').inputValue(), previous[0].zone);
    assert.equal(await field('point-check').isChecked(), false);
    await press(footer.first());
    await field('editor').waitFor({ state: 'hidden' });
    await launch();
    // Discard changes to two sections, including an incomplete required field.
    await press(field('zone-choice').filter({ hasText: 'Cuisine' }));
    assert.equal(await field('zone').inputValue(), 'Cuisine');
    await useField('point-check');
    await press(field('recorded-point').last());
    assert.equal(await field('point-check').isChecked(), false, 'moving a point invalidates its verification');
    await useField('restore-point');
    assert.equal(await field('zone').inputValue(), 'Cuisine', 'moving a point never overwrites the room name');
    await useField('next');
    await cancelTitleChange('');
    assert.equal(await control('title').inputValue(), previous[0].title);
    if (ai) assert.equal(await visible('evidence').getAttribute('data-decision'), 'pending');
    assert.deepEqual(api.writes, []);
    await launch();
    assert.equal(await field('zone').inputValue(), previous[0].zone);
    await typeField('zone', edited.zone);
    await useField('point-check');
    assert.equal(await field('point-check').isChecked(), true);
    await shot('place');
    await useField('next');
    await checkStep('title');
    await typeField('title', edited.title);
    await typeField('description', edited.description, true);
    await typeField('action', edited.action);
    await typeField('trade', edited.trade);
    await shot('finding');
    await useField('next');
    await checkStep('company');
    if (companiesOnly) {
      await assertNoLots();
      await useField('company');
      await field('company-search').fill('Entreprise introuvable');
      assert.equal(await field('company-option').count(), 0);
      await dismiss();
      await field('company-search').waitFor({ state: 'hidden' });
      assert.equal(await field('company').getAttribute('aria-expanded'), 'false');
    } else await field('lot').selectOption(edited.lotId);
    await selectCompany(edited.companyId, 'Atelier');
    if (companiesOnly) assert.match(await field('company').innerText(), /Choix manuel/);
    await typeField('responsible', edited.responsible, true);
    if (!companiesOnly) {
      await field('lot').selectOption('lot-1');
      await field('lot').selectOption(edited.lotId);
      assert.match(await field('company').innerText(), /Atelier du Bois/, 'a suggestion never overrides a chosen company');
      assert.equal(await field('responsible').inputValue(), edited.responsible);
    }
    await field('priority').selectOption(edited.priority);
    assert.match(await field('suggest-date').innerText(), /7 jours/);
    await useField('suggest-date');
    assert.match(await field('deadline').inputValue(), /^\d{4}-\d{2}-\d{2}$/);
    await field('deadline').fill('2000-01-05');
    await field('past-date').waitFor();
    await useField('clear-date');
    assert.equal(await field('deadline').inputValue(), '');
    await field('deadline').fill(edited.deadline);
    await shot('follow');
    await useField('next');
    await checkStep('tab-check');
    assert.equal(await field('tab-check').getAttribute('aria-current'), 'step');
    const summary = await field('editor').innerText();
    for (const value of [edited.zone, edited.title, edited.description, edited.action, edited.trade,
      companiesOnly ? 'Aucun lot configuré' : 'Portes', 'Atelier du Bois', edited.responsible, 'Haute', '19 avril 2032']) {
      assert.ok(summary.includes(value), 'missing from the review step: ' + value);
    }
    if (companiesOnly) await assertNoLots();
    await shot('check');
    assert.deepEqual(api.writes, [], 'changing tabs never saves or submits');
    await click('save');
    await field('editor').getByRole('status').filter({ hasText: /Brouillon enregistré/ }).waitFor();
    assert.deepEqual(api.writes, ['save']);
    const saved = api.detail.items[0];
    const expected = companiesOnly ? { ...edited, lotId: '' } : edited;
    for (const [key, value] of Object.entries(expected)) assert.equal(saved[key], value, key);
    for (const key of ['id', 'source', 'selected', 'at', 'x', 'y', 'evidence']) {
      assert.deepEqual(saved[key], previous[0][key], 'preserve ' + key);
    }
    assert.deepEqual(api.detail.items.slice(1), previous.slice(1), 'preserve unrelated drafts and rejections');
    if (ai) assert.equal(saved.decision, 'edited');
    if (companiesOnly) assert.doesNotMatch(saved.warnings.join(' '), /\blot\b/i);
    // Cancel must restore the latest successful save, not the initial snapshot.
    await useField('tab-finding');
    await cancelTitleChange('Modification abandonnée');
    assert.equal(await control('title').inputValue(), edited.title);
    await open();
    await launch();
    assert.equal(await field('zone').inputValue(), edited.zone);
    assert.equal(await field('point-check').isChecked(), true);
    await useField('tab-follow');
    if (companiesOnly) await assertNoLots();
    else assert.equal(await field('lot').inputValue(), edited.lotId);
    assert.match(await field('company').innerText(), /Atelier du Bois/);
    for (const key of ['responsible', 'priority', 'deadline']) assert.equal(await field(key).inputValue(), edited[key], key);
    await useField('tab-finding');
    for (const key of ['title', 'description', 'action', 'trade']) assert.equal(await field(key).inputValue(), edited[key], key);
    await useField('tab-place');
    assert.equal(await field('zone').inputValue(), edited.zone);
    await useField('tab-check');
    await press(footer.last());
    await field('editor').waitFor({ state: 'hidden' });
    assert.deepEqual(api.writes, ['save'], 'reopening and navigating are read-only');
    if (companiesOnly) {
      await click('accept');
      await click('recap');
      await click('verify');
      const create = dialog.getByRole('button', { name: /Valider et créer/ });
      await create.waitFor();
      await assertNoLots();
      assert.equal(await field('confirm-points').count(), 0, 'position already verified');
      await press(create);
      await control('card').filter({ hasText: '#413' }).waitFor();
      assert.deepEqual(api.writes, ['save', 'save', 'frame', 'commit']);
    }
  }
  async function compareDuplicate() {
    await click('accept');
    await control('ack').waitFor();
    assert.match(await dialog.innerText(), /#412/);
    assert.equal(await control('keep').isDisabled(), true);
    await shot('duplicate');
    await click('ack');
    assert.equal(await control('keep').isEnabled(), true);
    await click('keep');
  }
  async function open() {
    await page.goto('https://buildtrack.test/?lang=' + lang + (native ? '&native=1&id=' + id : ''));
    if (!native) {
      await page.locator('[data-inspection-button]').click();
      await page.locator('dialog article button').first().click();
    }
    if (api.detail.status === 'ready') {
      await click('add');
      assert.deepEqual(api.writes, [], 'opening a new recording must not clear the draft');
    }
    const ai = api.detail.status === 'review' && api.detail.items.some(item => item.source === 'ai');
    await (ai ? reader : control('title')).waitFor();
    if (ai) {
      assert.equal(await control('title').isVisible(), false);
      assert.equal(await visible('card').count(), 0, 'no partial checkbox from the next card');
      assert.equal(await visible('analyze').count(), 0, 'analysis retries belong in options');
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), true);
  }
  try {
    await open();
    if (fieldScenarios.includes(scenario)) return await testFields();
    const state = () => visible('evidence').getAttribute('data-decision');
    const original = reader.getByTestId('review-replay').locator('img');
    const currentTitle = () => control('title').inputValue();
    if (scenario === 'resume') {
      assert.equal(await currentTitle(), 'Constat 20', 'resume at the first unanswered proposal');
      assert.equal(await state(), 'pending');
      assert.equal(await control('recap').locator('b').innerText(), '11');
      assert.equal(await control('next').isDisabled(), true);
      assert.ok((await reader.locator('header').boundingBox()).height < 80);
      assert.equal(await control('body').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
      await shot('twenty');
      await click('prev');
      assert.equal(await state(), 'rejected');
      await editTitle('Constat corrigé');
      assert.equal(await state(), 'rejected', 'edits must not override a dismissal');
      assert.equal(await visible('accept').isDisabled(), true);
      await click('save');
      await reader.getByTestId('review-save').locator('span').filter({ hasText: /Brouillon enregistré/ }).waitFor({ state: 'attached' });
      assert.deepEqual(api.writes, ['save']);
      assert.equal(api.detail.items[18].title, 'Constat corrigé');
      assert.equal(api.detail.items[18].decision, 'rejected');
      await open();
      assert.equal(await currentTitle(), 'Constat 20');
      assert.deepEqual(api.writes, ['save']);
      return;
    }
    if (['layout', 'review', 'commit', 'frame-error'].includes(scenario)) {
      await checkChosenPhoto(original);
      assert.equal(await currentTitle(), api.detail.items[0].title);
      assert.match(await reader.innerText(), /#412/);
      assert.equal(await state(), 'pending');
      assert.equal(await control('prev').isDisabled(), true);
      const measurements = await reader.evaluate(root => {
        const get = key => root.querySelector('[data-testid="review-' + key + '"]');
        const body = get('body');
        const frame = body.getBoundingClientRect();
        const actions = get('actions').getBoundingClientRect();
        const cut = [root, body, get('actions')].some(el => el.scrollWidth > el.clientWidth + 1);
        const buttons = ['accept', 'reject', 'edit'].map(key => {
          const el = get(key);
          const r = el.getBoundingClientRect();
          return {
            key, size: Math.round(Math.min(r.width, r.height)), label: el.innerText.trim(),
            reachable: r.left >= 0 && r.right <= innerWidth + 1 && r.top >= 0 && r.bottom <= innerHeight + 1
              && el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)),
          };
        });
        const evidence = get('evidence').getBoundingClientRect();
        const title = get('evidence').querySelector('h3');
        return {
          buttons, cut, height: Math.round(frame.bottom - evidence.top), obscured: frame.bottom > actions.top + 1,
          bar: root.querySelector('header').getBoundingClientRect().height,
          titleVisible: title.getBoundingClientRect().bottom <= frame.bottom + 1,
          titleFocused: document.activeElement === title,
        };
      });
      assert.equal(measurements.cut, false, 'no horizontal overflow on the review page');
      assert.equal(measurements.obscured, false, 'the footer must not cover the last line');
      assert.equal(measurements.titleFocused, true, 'announce the active proposal on entry');
      if (native) assert.ok(measurements.bar < 80, 'the WebView toolbar must fit on one row');
      for (const button of measurements.buttons) {
        assert.ok(button.reachable && button.label && button.size >= 44, JSON.stringify(button));
      }
      if (width <= 600 && height >= 430) {
        assert.equal(measurements.titleVisible, true, 'show the finding without scrolling');
        assert.ok(measurements.height >= height - 220, 'reader provides space for the evidence and observation');
      }
      console.log('  reading area', measurements.height, 'px');
      await shot('reader');
      await click('accept');
      assert.equal(await control('keep').isDisabled(), true);
      await click('ack');
      await click('cancel');
      assert.equal(await state(), 'pending', 'closing the duplicate review never keeps an item');
      await compareDuplicate(); // Reopening must clear the previous acknowledgement.
      assert.equal(await state(), 'accepted');
      assert.deepEqual(api.writes, [], 'selecting an item does not create a reserve');
      if (scenario === 'layout') {
        const after = await reader.locator('header').boundingBox();
        assert.ok(Math.abs(after.height - measurements.bar) <= 1,
          'the toolbar must not wrap after a decision: ' + measurements.bar + ' → ' + after.height);
        assert.equal(await reader.getByTestId('review-save').isEnabled(), true);
        await click('next');
        assert.equal(await currentTitle(), api.detail.items[1].title);
        await click('prev');
        assert.equal(await currentTitle(), api.detail.items[0].title);
        assert.equal(await state(), 'accepted');
        assert.deepEqual(api.writes, []);
        return;
      }
      if (scenario === 'commit' || scenario === 'frame-error') {
        await click('recap');
        await click('verify');
        const create = page.getByRole('button', { name: /Valider et créer/ });
        await create.waitFor();
        assert.match(await dialog.innerText(), /Joint de porte discontinu/);
        assert.doesNotMatch(await dialog.innerText(), /Plinthe décalée|Passage de gaine/);
        assert.deepEqual(api.writes, [], 'the summary must be read only');
        assert.equal(await create.isDisabled(), true, 'explicitly acknowledge unchecked plan positions');
        await useField('confirm-points');
        assert.equal(await create.isEnabled(), true);
        const otherDrafts = structuredClone(api.detail.items.slice(1));
        await create.click();
        if (scenario === 'frame-error') {
          await dialog.getByRole('alert').waitFor();
          await shot('upload-error');
          assert.deepEqual(api.writes, ['save', 'frame'], 'a failed upload never commits or retries');
          assert.deepEqual(api.detail.created, []);
          assert.deepEqual(api.detail.items.slice(1), otherDrafts);
          await click('cancel');
          await visible('save').and(page.locator(':disabled')).waitFor();
          await dismiss();
          if (native) await page.waitForFunction(() => window.closedReview);
          else await control('title').waitFor({ state: 'detached' });
          await open();
          assert.equal(await control('recap').locator('b').innerText(), '1');
          for (const draft of otherDrafts) {
            assert.equal(await currentTitle(), draft.title);
            assert.equal(await state(), 'pending');
            if (draft !== otherDrafts.at(-1)) await click('next');
          }
          await click('prev');
          await click('prev');
          assert.equal(await currentTitle(), 'Joint de porte discontinu');
          assert.equal(await state(), 'accepted');
          await checkChosenPhoto(original);
          assert.deepEqual(api.writes, ['save', 'frame'], 'closing and resuming must not re-submit the saved draft');
          return;
        }
        await control('card').filter({ hasText: '#413' }).waitFor();
        assert.deepEqual(api.writes, ['save', 'frame', 'commit']);
        assert.equal(await control('title').isDisabled(), true);
        assert.equal(await reader.isVisible(), false);
        await shot('created');
        return;
      }
      await click('next');
      assert.equal(await currentTitle(), api.detail.items[1].title);
      await editTitle('Plinthe à reprendre', true);
      assert.equal(await state(), 'edited');
      assert.equal(await visible('evidence').getAttribute('data-selection'), 'pending');
      assert.equal(await visible('accept').getAttribute('aria-pressed'), 'false');
      assert.equal(await control('recap').locator('b').innerText(), '1', 'editing is not accepting');
      await click('options');
      assert.match(await dialog.innerText(), /Modifiées\s*1/);
      assert.match(await dialog.innerText(), /En attente\s*2/);
      await click('cancel');
      await click('reject');
      assert.equal(await state(), 'rejected');
      await click('next');
      assert.equal(await currentTitle(), api.detail.items[2].title);
      assert.equal(await control('next').isDisabled(), true);
      await click('zoom');
      await dialog.locator('img').first().waitFor();
      await dismiss();
      await click('plan');
      await page.locator('img[src^="data:image/svg+xml"]').waitFor();
      await click('return');
      assert.equal(await currentTitle(), api.detail.items[2].title);
      await click('accept');
      assert.equal(await state(), 'accepted');
      await click('recap');
      const summary = await dialog.innerText();
      assert.match(summary, /Joint de porte discontinu/);
      assert.match(summary, /Passage de gaine/);
      assert.doesNotMatch(summary, /Plinthe à reprendre/);
      assert.match(summary, /À compléter/);
      await shot('recap');
      await click('cancel');
      await click('prev');
      assert.equal(await state(), 'rejected');
      await click('recap');
      await click('verify');
      const company = field('company');
      await company.waitFor();
      assert.equal(await currentTitle(), 'Passage de gaine à vérifier');
      await page.waitForFunction(() => document.activeElement?.dataset.testid === 'finding-company');
      assert.doesNotMatch(await company.innerText(), /Entreprise témoin/);
      await page.getByRole('alert').filter({ hasText: /entreprise/i }).first().waitFor();
      await shot('missing-company');
      assert.deepEqual(api.writes, [], 'incomplete selections must not create reserves');
      await selectCompany('demo-co', 'témoin');
      await click('return');
      assert.equal(await state(), 'accepted', 'assigning a company preserves the decision');
      await click('recap');
      assert.match(await dialog.getByRole('button').filter({ hasText: 'Passage de gaine' }).innerText(), /Entreprise témoin/);
      await click('cancel');
      await click('list');
      await dialog.getByRole('button').filter({ hasText: 'Plinthe à reprendre' }).click();
      assert.equal(await currentTitle(), 'Plinthe à reprendre');
      assert.equal(await state(), 'rejected');
      assert.deepEqual(api.writes, [], 'navigation, edits and opening the selection never submit');
      // Another run should open the new finding, keeping all prior decisions.
      await click('options');
      await click('analyze');
      await control('ai-consent').waitFor();
      assert.deepEqual(api.writes, []);
      await click('ai-consent');
      await reader.getByRole('heading', { name: 'Porte à ajuster' }).waitFor();
      assert.deepEqual(api.writes, ['save', 'analyze']);
      assert.equal(await state(), 'pending');
      assert.equal(await control('recap').locator('b').innerText(), '2');
      await click('prev');
      assert.equal(await state(), 'accepted');
      await click('prev');
      assert.equal(await currentTitle(), 'Plinthe à reprendre');
      assert.equal(await state(), 'rejected');
      return;
    }
    if (scenario === 'evidence') {
      assert.equal(await state(), 'pending');
      await click('options');
      assert.match(await dialog.innerText(), /En attente\s*1/);
      await click('cancel');
      assert.match(await visible('replay').innerText(), /Image et commentaire/);
      assert.match(await visible('replay').innerText(), /Seconde lecture IA/);
      assert.match(await visible('replay').innerText(), /Séjour/);
      await checkChosenPhoto(original);
      await click('listen');
      await page.waitForFunction(() => !document.querySelector('video[controls]').paused);
      await click('return');
      await click('replay');
      await page.waitForFunction(() => {
        const v = document.querySelector('video[controls]');
        return v.paused && !v.seeking && Math.abs(v.currentTime - 1.25) < 0.05;
      });
      await click('return');
      await compareDuplicate();
      assert.equal(await state(), 'accepted');
      await click('accept');
      assert.equal(await state(), 'pending');
      await click('reject');
      assert.equal(await state(), 'rejected');
      await manual();
      await page.getByRole('button', { name: 'Sélectionner hors refus' }).click();
      await click('mode-ai');
      await click('proposals');
      assert.equal(await state(), 'rejected', 'bulk selection must preserve explicit rejections');
      await click('reject');
      assert.equal(await state(), 'pending');
      assert.match(await page.locator('body').innerText(), /#412/);
      await editTitle('Carrelage à reprendre');
      assert.equal(await state(), 'edited');
      assert.doesNotMatch(await reader.innerText(), /#412/);
      await click('replay');
      await page.waitForFunction(() => document.querySelector('video[controls]').readyState >= 2);
      await page.locator('video[controls]').evaluate(video => { video.currentTime = 2.25; });
      await page.waitForFunction(() => {
        const v = document.querySelector('video[controls]');
        return !v.seeking && Math.abs(v.currentTime - 2.25) < 0.05;
      });
      await page.getByRole('button', { name: 'Choisir cette image' }).click();
      await page.locator('figure img').waitFor();
      await click('return');
      await checkChosenPhoto(original);
      assert.match(await visible('replay').innerText(), /Séjour/);
      assert.equal(await visible('evidence').evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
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
      await click('options');
      assert.match(await dialog.innerText(), /Modifiées\s*1/);
      assert.match(await dialog.innerText(), /En attente\s*0/);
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
      await reader.waitFor();
      assert.equal(await currentTitle(), 'Plinthe décalée');
      await manual();
      await control('card').first().click();
      assert.equal(await control('title').inputValue(), title);
      assert.equal(await control('title').isEditable(), true);
      await checkChosenPhoto(originalPhoto);
      // The decoder must keep the manually chosen frame after a fresh
      // mount as well as after polling the interrupted session.
      await open();
      assert.equal(await currentTitle(), 'Plinthe décalée');
      await shot('resumed');
      await manual();
      await control('card').first().click();
      assert.equal(await control('title').inputValue(), title);
      await checkChosenPhoto(originalPhoto);
      await click('mode-ai');
      await checkBudget();
      await click('proposals');
      assert.equal(await control('title').inputValue(), 'Plinthe décalée');
      assert.equal(api.polls, 5);
      assert.deepEqual(api.writes, ['save', 'analyze'], 'reopening must only read the result');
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
    if (scenario === 'empty') {
      await visible('ai-result').waitFor();
      assert.match(await visible('ai-result').innerText(), /Aucune nouvelle proposition/);
      assert.equal(await reader.isVisible(), false);
      assert.equal(await currentTitle(), title);
      assert.equal(await control('title').isEditable(), true);
      assert.deepEqual(api.writes, ['save', 'analyze']);
      await checkBudget();
      return;
    }
    await reader.waitFor();
    assert.deepEqual(api.writes, ['save', 'analyze']);
    await shot('suggestions');
    assert.equal(await control('title').inputValue(), 'Plinthe décalée');
    await manual();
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
    if (native) await page.waitForFunction(() => window.closedReview);
    else await control('title').waitFor({ state: 'detached' });
    assert.deepEqual(api.writes, ['save', 'analyze', 'save']);
    await open();
    assert.equal(await currentTitle(), 'Plinthe décalée');
    await manual();
    await control('card').first().click();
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
    for (const [width, height, scenario, lang, native] of [
      ...[[320, 431], [360, 503], [390, 707], [412, 778], [740, 258], [1280, 720]]
        .flatMap(([w, h]) => fieldScenarios.map(name => [w, h, name, 'fr', w !== 1280])),
      [320, 431, 'layout'], [360, 503, 'layout'], [360, 603, 'layout'],
      [390, 707, 'layout'], [412, 778, 'layout'], [430, 795, 'layout'],
      [740, 258, 'layout', 'fr', true], [390, 740, 'layout', 'es', false],
      [1024, 768, 'layout', 'en'], [360, 640, 'layout', 'en'], [390, 844, 'layout', 'es'],
      [320, 431, 'resume'], [360, 503, 'resume'], [481, 780, 'resume'],
      [360, 640, 'review'], [1280, 720, 'review'],
      [390, 740, 'commit'], [1280, 720, 'commit'],
      [390, 707, 'frame-error'], [1280, 720, 'frame-error'],
      [390, 740, 'empty'],
      [320, 568, 'evidence'], [1280, 720, 'evidence'],
      [320, 568, 'success'], [1280, 720, 'success'], [390, 740, 'failed'], [390, 740, 'ready'],
      [1280, 720, 'save-error'], [360, 640, 'quota'], [1280, 720, 'attempts'], [390, 740, 'committed'],
      [320, 568, 'insufficient'], [390, 740, 'unmeasured'], [1280, 720, 'malformed'],
      [390, 740, 'interrupted'], [1280, 720, 'interrupted'],
    ]) {
      console.log(width, height, scenario, lang || 'fr');
      await check(browser, files, width, height, scenario, lang, native);
    }
  } finally { await browser.close(); }
}
run().catch(e => { console.error(e); process.exitCode = 1; });
