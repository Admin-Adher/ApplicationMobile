import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { it, expect } from 'vitest';
import { planChatSuggestions } from '../lib/copilot/planChat';
import { calculatePdfFitScale } from '../vercel-app/app/web/plan-reserve-workspace/plan-interaction';

const root = resolve(import.meta.dirname, '..');
const web = resolve(root, 'vercel-app/app/web');
const requireWeb = createRequire(resolve(root, 'vercel-app/package.json'));
const run = process.platform === 'linux' && (process.env.CI === 'true' || process.env.TEST_PLAN_LAYOUT === '1');

// The server owns the renderer dependencies. Keep them out of the Expo bundle.
async function webModule(name: string) {
  const url = pathToFileURL(requireWeb.resolve(name)).href;
  const mod = await import(/* @vite-ignore */ url);
  return mod.default ?? mod;
}

const sheets = [
  ['app-', 'WorkspaceChrome.module.css'],
  ['bar-', 'plan-reserve-workspace/WorkspaceChrome.module.css'],
  ['prw-', 'plan-reserve-workspace/PlanReserveWorkspace.module.css'],
  ['assistant-', 'copilot/Launcher.module.css'],
  ['actions-', 'PageActions.module.css'],
  ['panel-', 'copilot/Copilot.module.css'],
  ['chat-', 'copilot/SummaryThread.module.css'],
  ['', 'web.module.css'],
].map(([prefix, file]) => ({
  prefix,
  css: readFileSync(resolve(web, file), 'utf8').replace(/:global\(([^()]*)\)/g, '$1'),
}));

// Static replica of the selected PDF state. No application session or assets.
function layout(compact: boolean, libraryHidden: boolean, open: boolean) {
  const icon = '<svg width="18" height="18" aria-hidden="true"></svg>';
  return `<main class="app-shell">
    <aside class="app-sidebar">BuildTrack</aside>
    <section class="app-workspace app-workspaceContained workspacePlans" data-operational-mobile="true">
      <header class="app-topbar">
        <div class="app-headingRow"><button class="app-mobileMenu">☰</button><div class="app-heading"><p>Chantier</p><h1>Plans</h1></div></div>
        <div class="app-controls">
          <div class="app-projectPicker"><button class="app-projectTrigger"><span class="app-projectIndicator"></span>
            <span class="app-projectValue"><strong>Chantier de démonstration</strong><small>Chantier actif</small></span><span class="app-chevron"></span></button></div>
          <div class="app-actions">
            <button class="app-action" data-action="notification" aria-label="Notifications (203)">
              <span class="app-actionIcon">${icon}</span><span class="app-actionLabel">Notifications</span><span class="app-unread">203</span></button>
            <button class="app-action" data-action="reserve" aria-label="Nouvelle réserve">
              <span class="app-actionIcon">${icon}</span><span class="app-actionLabel">Nouvelle réserve</span></button>
            <button class="app-action" data-action="visit" aria-label="Nouvelle visite">
              <span class="app-actionIcon">${icon}</span><span class="app-actionLabel">Nouvelle visite</span></button>
            <button class="app-action" data-action="sync" aria-label="Synchroniser">
              <span class="app-actionIcon">${icon}</span><span class="app-actionLabel">Synchroniser</span></button>
          </div>
        </div>
      </header>
      <div class="twoCols plansLayout prw-planRoot" data-testid="web-plans-workspace" data-has-plan="true"
        data-library-hidden="${libraryHidden}" data-compact-detail="${compact}">
        <header class="bar-header" data-compact-detail="${compact}">
          <div class="bar-heading"><p>Documents d'exécution</p><h2>Plans du chantier</h2><span>Retrouvez un plan, inspectez ses réserves et intervenez directement au bon emplacement.</span></div>
          <dl class="bar-metrics"><div><dt>Plans</dt><dd>24</dd></div><div><dt>Bâtiments</dt><dd>3</dd></div><div><dt>Épingles</dt><dd>68</dd></div></dl>
          <div class="bar-actions">
            ${compact ? '' : `<button aria-expanded="${!libraryHidden}">${icon}<span>${libraryHidden ? 'Afficher la liste' : 'Masquer la liste'}</span></button>`}
            <button data-primary="true">${icon}<span>Nouveau plan</span></button>
          </div>
        </header>
        ${compact ? '' : `<section ${libraryHidden ? 'hidden' : ''} class="panel plansListPanel" data-prw-panel data-prw-plan-nav><div data-prw-plan-nav-header>Bibliothèque</div><div class="list plansList" data-prw-plan-list><button>RDC</button></div></section>`}
        <section class="panel plansPreviewPanel" data-prw-panel data-prw-plan-preview>
          ${compact ? `<button class="bar-backButton">${icon}<span>Retour à la bibliothèque</span></button>` : ''}
          <div class="sectionHeader planPreviewHeader" data-prw-plan-preview-header>
            <div class="planPreviewTitle"><h2>11.1.A05.01 • SPA</h2><span>Bâtiment A · RDC · R1</span></div>
            <div class="planHeaderActions" data-prw-plan-actions>
              <button class="planActionPrimary">${icon}<span>Avancement</span></button>
              <button class="planActionPrimary" data-prw-export>${icon}<span>PDF</span></button>
              <button class="planActionPrimary">${icon}<span>Créer une réserve</span></button>
              <button class="planActionSecondary" aria-pressed="false">${icon}<span>Placer</span></button>
              <a class="planActionSecondary" href="#">${icon}<span>Ouvrir</span></a>
              <div class="planActionMenuWrap"><button class="planActionMenuButton" data-prw-more-action>${icon}<span>Actions</span></button></div>
            </div>
          </div>
          <div class="planWorkArea ${open ? 'planWorkAreaWithReservePanel' : 'planWorkAreaReserveCollapsed'}" data-prw-plan-workarea data-reserves-open="${open}">
            <div class="planCanvas" data-prw-plan-canvas data-file-type="pdf">
              <div class="webPdfShell prw-reader">
                <div class="webPdfToolbar" data-web-pdf-toolbar><div class="webPdfToolbarPrimary" data-web-pdf-primary-actions>
                  <div class="webPdfZoomControls"><button>−</button><strong>100%</strong><button>+</button></div>
                  <button class="assistant-smart" data-task="plan" data-icon="true" aria-label="Lire le plan">${icon}</button>
                  <button class="assistant-smart" data-task="chat" data-icon="true" aria-label="Poser une question">${icon}</button>
                  ${open ? '<div class="webPdfZoomControls" role="group"><button>‹</button><strong>12/35</strong><button>›</button></div>' : ''}
                  <button aria-label="Adapter"><span aria-hidden="true">${icon}</span><span class="webPdfToolbarLabel">Adapter</span></button>
                  <button aria-label="Grand plan"><span aria-hidden="true">${icon}</span><span class="webPdfToolbarLabel">Grand plan</span></button>
                  <button class="webPdfToolbarDesktopAction">Annoter</button></div><div class="webPdfActionMenu"><button class="webPdfActionMenuButton" aria-haspopup="true" aria-label="Plus d’actions"><span aria-hidden="true">${icon}</span><span class="webPdfToolbarLabel">Plus d’actions</span></button></div>
                </div>
                <div class="webPdfViewport"><div class="webPdfPage" style="box-sizing:content-box"><canvas class="webPdfCanvas" width="160" height="100" data-visible="true"></canvas></div></div>
              </div>
            </div>
            ${open ? `<aside class="planReservePanel" data-prw-plan-reserves>
              <div class="planReserveHeader"><div><h3>Réserves <span class="planReserveCount">68</span></h3><span class="planReserveProgress">68 sur le plan</span></div>
                <div class="planReserveHeaderActions"><button aria-expanded="true"><span class="planReserveDisclosureIcon">${icon}</span></button></div></div>
              <div class="planReserveList">${'<button class="planReserveRow" data-prw-plan-reserve-row>Réserve du plan</button>'.repeat(8)}</div>
              <button class="planReserveLoadMore" data-prw-plan-reserve-load-more>Afficher la suite</button></aside>`
              : `<button class="planReserveCollapsedRail" data-prw-plan-reserve-rail aria-expanded="false"><span>Réserves</span><strong>68</strong><b>${icon}</b></button>`}
          </div>
        </section>
      </div>
    </section>
  </main>`;
}

it.runIf(run)('fits the PDF viewport and reserve controls inside the visible workspace', async () => {
  const puppeteer = await webModule('puppeteer-core');
  const bundled = await webModule('@sparticuz/chromium');
  const browser = await puppeteer.launch({
    executablePath: await bundled.executablePath(),
    args: [...bundled.args, '--disable-background-networking'],
    headless: 'shell',
  });
  try {
    const page = await browser.newPage();
    await page.setOfflineMode(true);
    await page.setContent(`<!doctype html><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
      <style>body{margin:0;--font-buildtrack-body:Arial;--font-buildtrack-display:Arial}button{font:inherit}</style><body></body>`);
    // Prefix class selectors only. CSSOM leaves decimal lengths, URLs and declarations intact.
    await page.evaluate((modules: typeof sheets) => {
      for (const { prefix, css } of modules) {
        const sheet = new CSSStyleSheet();
        sheet.replaceSync(css);
        if (prefix) {
          const pending = Array.from(sheet.cssRules);
          while (pending.length) {
            const rule = pending.pop()!;
            if (rule instanceof CSSGroupingRule) pending.push(...Array.from(rule.cssRules));
            if (rule instanceof CSSStyleRule) rule.selectorText = rule.selectorText.replace(/\.([a-zA-Z_][\w-]*)/g, '.' + prefix + '$1');
          }
        }
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
      }
    }, sheets);
    for (const [width, height] of [
      [1181, 600], [1280, 540], [1280, 650], [1366, 768], [1440, 900], [1920, 1080],
      [1024, 768], [921, 547], [844, 390], [740, 360], [568, 320], [390, 844], [320, 640],
    ]) {
      const compact = width <= 1180;
      await page.setViewport({ width, height });
      for (const libraryHidden of compact ? [false] : [false, true]) {
        for (const open of [false, true]) {
          const label = `${width}×${height}, library=${!compact && !libraryHidden}, reserves=${open}`;
          const boxes = await page.evaluate((html: string) => {
            document.body.innerHTML = html;
            const actions = Array.from(document.querySelectorAll<HTMLButtonElement>('.app-actions button'));
            for (const [index, button] of actions.entries()) {
              const box = button.getBoundingClientRect();
              const label = button.querySelector<HTMLElement>('.app-actionLabel')!;
              const previous = actions[index - 1]?.getBoundingClientRect();
              if (box.width < 44 || box.height < 44 || button.scrollWidth > button.clientWidth + 1
                || label.scrollWidth > label.clientWidth + 1 || box.right > innerWidth + 1
                || (previous && previous.bottom > box.top && previous.right > box.left + 1)
                || !button.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))) {
                throw new Error(`Overlapping or clipped ${button.dataset.action} at ${innerWidth}×${innerHeight}`);
              }
            }
            const selectors = [
              '.webPdfViewport', '.webPdfShell',
              '[data-prw-plan-reserve-rail], [data-prw-plan-reserves] button[aria-expanded]',
              '[data-prw-plan-actions] > button:first-child', '[data-prw-export]',
              '[data-prw-plan-actions] > button:nth-child(3)', '[data-prw-plan-actions] > button[aria-pressed]',
              '[data-prw-plan-actions] > a', '[data-prw-more-action]',
              '[data-task="plan"]', '[data-task="chat"]',
            ];
            if (document.querySelector('.bar-backButton')) selectors.push('.bar-backButton');
            const list = document.querySelector('.planReserveList');
            if (list && list.clientHeight < 44) throw new Error('The open list has no usable rows');
            const nav = document.querySelector('[data-prw-plan-nav]');
            if (nav && (nav.hasAttribute('hidden') !== !nav.getClientRects().length)) {
              throw new Error('The plan list did not honor its hidden state');
            }
            return selectors.map(selector => {
              const node = document.querySelector(selector)!;
              const { left, top, right, bottom, width, height } = node.getBoundingClientRect();
              const hit = document.elementFromPoint(left + width / 2, top + height / 2);
              // A clipped reader can still have a correct bounding box. Hit-test its corners too.
              if (selector === '.webPdfViewport') {
                for (const x of [left + 6, right - 6]) {
                  for (const y of [top + 6, bottom - 6]) {
                    if (!node.contains(document.elementFromPoint(x, y))) {
                      throw new Error(`The PDF is clipped at ${x},${y} in ${innerWidth}×${innerHeight}`);
                    }
                  }
                }
              }
              const workspace = document.querySelector('.workspacePlans')!;
              return { selector, left, top, right, bottom, width, height, reachable: !!hit && node.contains(hit),
                exportLabelWidth: node.matches('[data-prw-export]') ? node.querySelector('span')!.getBoundingClientRect().width : null,
                overflow: Math.max(document.documentElement.scrollWidth - innerWidth, workspace.scrollWidth - workspace.clientWidth) };
            });
          }, layout(compact, libraryHidden, open));
          // Apply the shared fit calculation to both orientations with the real box model.
          const space = await page.evaluate(() => {
            const viewport = document.querySelector<HTMLElement>('.webPdfViewport')!;
            const style = getComputedStyle(viewport);
            const sheet = getComputedStyle(document.querySelector('.webPdfPage')!);
            return {
              width: Math.floor(viewport.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
                - parseFloat(sheet.borderLeftWidth) - parseFloat(sheet.borderRightWidth)),
              height: Math.floor(viewport.clientHeight - parseFloat(style.paddingTop) - parseFloat(style.paddingBottom)
                - parseFloat(sheet.borderTopWidth) - parseFloat(sheet.borderBottomWidth)),
            };
          });
          for (const [w, h] of [[2800, 1867], [2480, 3508]]) {
            const scale = calculatePdfFitScale(space.width, w, space.height, h);
            const fits = await page.evaluate((size: { width: number; height: number }) => {
              const viewport = document.querySelector<HTMLElement>('.webPdfViewport')!;
              const sheet = document.querySelector<HTMLElement>('.webPdfPage')!;
              const canvas = sheet.querySelector('canvas')!;
              for (const element of [sheet, canvas]) {
                element.style.width = size.width + 'px';
                element.style.height = size.height + 'px';
              }
              const paper = sheet.getBoundingClientRect();
              const view = viewport.getBoundingClientRect();
              return paper.width > 0 && paper.height > 0 && paper.left >= view.left - 1 && paper.top >= view.top - 1
                && paper.right <= view.right + 1 && paper.bottom <= view.bottom + 1
                && viewport.scrollHeight <= viewport.clientHeight + 1 && viewport.scrollWidth <= viewport.clientWidth + 1;
            }, { width: w * scale, height: h * scale });
            expect(fits, label + ' sheet ' + w + '×' + h).toBe(true);
          }
          console.info(`[plans] ${label} → ${Math.round(boxes[0].width)}×${Math.round(boxes[0].height)} px`);
          expect(boxes[0].height, label).toBeGreaterThan(height / 4);
          expect(boxes[0].width, label).toBeGreaterThan(width / 4);
          for (const box of boxes) {
            const hint = `${label}: ${JSON.stringify(box)}`;
            expect(box.width, hint).toBeGreaterThan(0);
            expect(box.height, hint).toBeGreaterThan(0);
            expect(Math.min(box.top, box.left), hint).toBeGreaterThanOrEqual(-1);
            expect(box.right, hint).toBeLessThanOrEqual(width + 1);
            expect(box.bottom, hint).toBeLessThanOrEqual(height + 1);
            expect(box.overflow, hint).toBeLessThanOrEqual(1);
            expect(box.reachable, hint).toBe(true);
            if (box.exportLabelWidth !== null) expect(box.exportLabelWidth, hint).toBeGreaterThan(8);
          }
        }
      }
    }
    // The dashboard pair must adapt to its column, including with a sidebar.
    for (const width of [320, 390, 508, 840, 1440]) {
      await page.setViewport({ width, height: 600 });
      const pair = await page.evaluate(() => {
        document.body.innerHTML = '<div class="app-shell" style="display:block;padding:16px"><div class="actions-pair">' +
          [['summary', 'Synthèse du chantier', 'Analyse IA via Cloudflare'], ['chat', 'Poser une question', 'Plans, réserves et visites']]
            .map(([task, title, hint]) => `<button class="assistant-smart" data-task="${task}" data-site-shortcut>
              <span class="assistant-shortcutIcon"><svg width="22" height="22"></svg></span>
              <span>${title}<small class="assistant-notice">${hint}</small></span></button>`).join('') + '</div></div>';
        const [summary, chat] = Array.from(document.querySelectorAll('button'));
        const a = summary.getBoundingClientRect();
        const b = chat.getBoundingClientRect();
        return {
          aligned: a.width === b.width && a.height === b.height && a.height >= 44,
          readable: [summary, chat].every(button => button.scrollWidth <= button.clientWidth + 1
            && button.getBoundingClientRect().right <= innerWidth && button.querySelector('small')!.clientHeight > 0),
          separate: a.bottom < b.top || a.right < b.left,
          stacked: a.bottom < b.top,
        };
      });
      expect(pair, String(width)).toEqual({ aligned: true, readable: true, separate: true, stacked: width < 508 });
    }

    // The prompts must leave the composer visible on a narrow phone.
    await page.setViewport({ width: 320, height: 568 });
    for (const [lang, suggestions] of Object.entries(planChatSuggestions)) {
      const usable = await page.evaluate((items: typeof suggestions) => {
        document.body.innerHTML = '<dialog open class="panel-dialog"><header class="panel-header"><button>Fermer</button></header>' +
          '<div class="panel-main chat-main"><div class="chat-historyBar"><button>Historique</button></div>' +
          '<div class="panel-scroll chat-scroll"><div class="chat-chatIntro">Bâtiment B · RDC · Plan de niveau</div>' +
          '<div class="chat-suggestions"></div></div>' +
          '<footer class="chat-footer"><div class="chat-composer"><textarea rows="1"></textarea></div><small>Question privée</small></footer>' +
          '</div></dialog>';
        const group = document.querySelector<HTMLElement>('.chat-suggestions')!;
        for (const item of items) {
          const button = document.createElement('button');
          button.textContent = item.label;
          button.setAttribute('aria-label', item.question);
          group.append(button);
        }
        const reachable = (element: Element) => {
          const rect = element.getBoundingClientRect();
          return rect.height >= 44 && element.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2));
        };
        const field = document.querySelector('textarea')!;
        const buttons = Array.from(group.querySelectorAll('button'));
        if (group.clientHeight > 180 || group.scrollWidth > group.clientWidth || !buttons.every(reachable) || !reachable(field)) return false;
        const dialog = document.querySelector('dialog')!;
        field.focus();
        dialog.setAttribute('data-keyboard', '');
        dialog.style.setProperty('--visible-top', '0px');
        dialog.style.setProperty('--visible-height', '270px');
        return buttons.every(button => {
          button.scrollIntoView({ block: 'center' });
          return reachable(button) && reachable(field) && field.getBoundingClientRect().bottom <= 270;
        });
      }, suggestions);
      expect(usable, lang).toBe(true);
    }
  } finally {
    await browser.close();
  }
}, 60_000);
