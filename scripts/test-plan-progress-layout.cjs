/* CI only. Render the distributed editor with synthetic host data and a blank
 * document. No account, external PDF, credentials or application writes. */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { chromium } = require('playwright-core');

const source = fs.readFileSync('assets/plan-progress/editor.html.txt', 'utf8');
assert.equal(source, fs.readFileSync('vercel-app/public/plan-progress/editor.html', 'utf8'));
const boot = {
  nonce: 'fixture', projectName: 'Chantier de test', syncText: 'Données fictives',
  plan: { id: 'p', name: 'Plan de test', pages: 1, building: 'Villa', level: 'RDC' },
  document: { elements: [], billed: {}, calibrations: { 'p:1': 1 } },
  permissions: { edit: true, delete: true, export: true },
  groups: [{ id: '["c","l"]', companyId: 'c', name: 'Plomberie', company: 'Test', price: 0, unit: 'm', icon: 'building' }],
  people: [], userId: 'demo', pdfSource: 'data:application/pdf;base64,QQ==',
  pdfjs: {
    workerSource: '',
    moduleSource: `
      export const GlobalWorkerOptions = {};
      export function getDocument() {
        const page = {
          getViewport: ({ scale }) => ({ width: 1000 * scale, height: 700 * scale }),
          render: () => ({ promise: Promise.resolve(), cancel() {} })
        };
        return { promise: Promise.resolve({ numPages: 1, getPage: async () => page }) };
      }
    `,
  },
};
const html = source.replace('/* BUILDTRACK_BOOT */', () => `
  window.BT_BOOT = ${JSON.stringify(boot)};
  window.ReactNativeWebView = { postMessage(raw) {
    const { channel, nonce, id, type } = JSON.parse(raw);
    if (type === 'save') throw Error('A layout test must never submit a record.');
    const payload = type === 'mepLayerPlans' ? [{ id: 'other', name: 'Réseaux' }] : {};
    queueMicrotask(() => window.dispatchEvent(new MessageEvent('message', { data: { channel, nonce, id, payload } })));
  }};
`);

const sizes = [[320, 480], [360, 630], [390, 715], [430, 770], [520, 296], [700, 320], [820, 900], [1280, 720]];
async function run() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_BIN, headless: true });
  const errors = [];
  try {
    const page = await browser.newPage({ hasTouch: true });
    page.setDefaultTimeout(6000);
    page.on('pageerror', error => { errors.push(error.message); console.error(error.message); });
    await page.route('**/*', route => route.request().url() === 'https://buildtrack.test/'
      ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: html })
      : route.abort());
    const click = selector => page.locator(selector).click();
    const cancel = '#aimCancel';
    const check = async selectors => {
      const result = await page.evaluate(list => list.map(selector => {
        const el = document.querySelector(selector);
        const box = el.getBoundingClientRect();
        const atCenter = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
        return {
          selector, width: box.width, height: box.height,
          inside: box.left >= -1 && box.top >= -1 && box.right <= innerWidth + 1 && box.bottom <= innerHeight + 1,
          accessible: el.disabled || el.contains(atCenter),
        };
      }), selectors);
      for (const item of result) {
        assert(item.inside && item.accessible && item.width >= 47 && item.height >= 47,
          JSON.stringify({ viewport: page.viewportSize(), item }));
      }
    };
    for (const [width, height] of sizes) {
      const capture = state => page.screenshot({ path: '/tmp/ux-mep-' + width + '-' + state + '.png' });
      await page.setViewportSize({ width, height });
      await page.goto('https://buildtrack.test/');
      await page.waitForSelector('#pdfCanvas[data-rendered-page="1"]', { state: 'attached' });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      await capture('navigation');
      await check(['#planMenuButton', '#zoomOut', '#zoomIn', '#fitButton', '#leavePlan']);
      for(const kind of ['point','line','area']){
        const selector = '#inspector [data-add-kind="' + kind + '"]';
        await page.locator(selector).scrollIntoViewIfNeeded();
        await check([selector]);
      }
      await click('#planMenuButton');
      await page.locator('#layersShortcut').scrollIntoViewIfNeeded();
      await check(['#layersShortcut']);
      await click('#layersShortcut');
      await page.waitForSelector('#mepLayerPlan option[value="other"]', { state: 'attached' });
      await capture('calques');
      await click('#mepLayersDialog [data-mep-layer-close] >> nth=0');
      await click('#inspector [data-add-kind="line"]');
      await page.waitForSelector('body.is-drawing');
      await capture('trace');
      assert(!await page.locator('#layersShortcut').isVisible());
      assert(await page.locator('#aimFinish').isDisabled());
      await check([cancel, '#aimFinish', '#aimUndo', '#aimPlace', '#aimFine']);
      await page.selectOption('#aimAlign','square');
      assert.equal(await page.locator('#aimAlign').inputValue(), 'square');
      const center = await page.locator('#planViewport').boundingBox();
      await page.touchscreen.tap(center.x+center.width/2,center.y+center.height/2);
      assert.equal(await page.locator('.draft-point').count(),0);
      await click('#aimPlace');
      await click('#aimLength');
      await page.fill('#aimMeters','2,50');
      await click('#aimApplyLength');
      assert.equal(await page.locator('#aimSegment').textContent(),'2,5 m');
      await click('#aimPlace');
      assert.equal(await page.locator('#aimTotal').textContent(),'2,5 m');
      assert.equal(await page.locator('.draft-point').count(),2);
      assert.equal((await page.locator('#planViewport').boundingBox()).height,center.height);
      assert(await page.locator('#aimFinish').isEnabled());
      await click('#aimUndo');await click('#aimUndo');
      await click(cancel);
      await page.waitForSelector('body:not(.is-drawing)');
      await click('#inspector [data-add-kind="area"]');
      await check([cancel, '#aimFinish', '#aimUndo', '#aimPlace', '#aimFine']);
      await page.selectOption('#aimVariant','rotated');
      assert(await page.locator('#aimFinish').isDisabled());
      await click(cancel);
      await page.waitForSelector('body:not(.is-drawing)');
      console.log('MEP layout passed', width, height);
    }
    assert.deepEqual(errors, []);
  } finally { await browser.close(); }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
