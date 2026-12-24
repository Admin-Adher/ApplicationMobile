import { preparedPart, type PreparedPart } from '../../lib/copilot/prepared-plan';

// A job owns a fresh browser. No storage credentials, app session, project
// data or signed URL reach it. Only public, fixed-origin reader assets load.
// The synthetic PDF is fulfilled directly from the authorized byte buffer.
const origin = 'https://buildtrack-mobile.vercel.app';
const reader = origin + '/copilot-reader';
const source = origin + '/__plan_source.pdf';
const maxBytes = 48 * 1024 * 1024;

export function planRenderRequest(method: string, url: string): 'public' | 'source' | 'deny' {
  if (method !== 'GET') return 'deny';
  if (url === source) return 'source';
  if (url === reader) return 'public';
  try {
    const u = new URL(url);
    if (u.origin === origin && !u.username && !u.password &&
        u.pathname.startsWith('/_next/static/') &&
        /\.(?:m?js|wasm|css|woff2?)$/.test(u.pathname)) return 'public';
  } catch { /* Deny invalid destinations. */ }
  return 'deny';
}

type RenderWindow = Window & {
  ReactNativeWebView?: {postMessage: (message: string) => void};
  preparedSheet?: Promise<string>;
};

// Runs before hydration. Keep this browser function self-contained. The
// WebView API sends one complete result without pins or personal edits.
function installReader(url: string) {
  if (window !== window.top) return;
  const host = window as RenderWindow;
  host.preparedSheet = new Promise<string>(resolve => {
    let started = false;
    host.ReactNativeWebView = {postMessage(message) {
      if (message === 'ready') {
        if (started) return;
        started = true;
        window.dispatchEvent(new CustomEvent('buildtrack.read',{detail:{
          id:'prepare',url,options:{page:1,plan:true,question:'',selectedPageText:true},
        }}));
      } else if (started) {
        resolve(typeof message === 'string' && message.length <= 1_700_000 ? message : '');
      }
    }};
  });
}

export async function preparePage(bytes: Uint8Array): Promise<PreparedPart> {
  if (!bytes?.length || bytes.length > maxBytes ||
      !new TextDecoder().decode(bytes.subarray(0,1024)).includes('%PDF-')) throw Error('INPUT');

  const [{default:chromium},{default:puppeteer}] = await Promise.all([
    import('@sparticuz/chromium'),import('puppeteer-core'),
  ]);
  const signal = AbortSignal.timeout(40_000);
  const executablePath = await chromium.executablePath();
  signal.throwIfAborted();
  const aws = process.platform === 'linux' && (process.env.VERCEL || process.env.AWS_EXECUTION_ENV);
  const browser = await puppeteer.launch({
    executablePath, headless:'shell', timeout:12_000, protocolTimeout:30_000, signal, pipe:true,
    args:[...chromium.args.filter(a => a !== '--disable-web-security' &&
      a !== '--allow-running-insecure-content' && a !== '--disable-site-isolation-trials'),
      '--disable-dev-shm-usage','--disable-gpu','--disable-background-networking'],
    env:{
      PATH:process.env.PATH, LANG:'en_US.UTF-8', HOME:'/tmp', TMPDIR:'/tmp',
      FONTCONFIG_PATH:aws ? '/tmp/fonts' : process.env.FONTCONFIG_PATH,
      LD_LIBRARY_PATH:[aws && '/tmp/al2023/lib',process.env.LD_LIBRARY_PATH].filter(Boolean).join(':'),
    },
  });
  try {
    const page = await browser.newPage();
    await page.setBypassServiceWorker(true);
    await page.setCacheEnabled(false);
    await page.setRequestInterception(true);
    let supplied = false;
    page.on('request', request => {
      const mode = planRenderRequest(request.method(),request.url());
      if (mode === 'source' && !supplied && request.frame() === page.mainFrame() &&
          !request.isNavigationRequest() && page.url() === reader) {
        supplied = true;
        void request.respond({status:200,contentType:'application/pdf',body:bytes,
          headers:{'Cache-Control':'private, no-store'}}).catch(()=>{});
      } else if (mode === 'public' && !request.redirectChain().length) {
        void request.continue().catch(()=>{});
      } else {
        void request.abort().catch(()=>{});
      }
    });
    await page.evaluateOnNewDocument(installReader,source);
    const response = await page.goto(reader,{waitUntil:'domcontentloaded',timeout:12_000});
    if (page.url() !== reader || !response?.ok()) throw Error('UNAVAILABLE');
    const message = await page.evaluate(() => (window as RenderWindow).preparedSheet);
    if (!supplied || !message || message.length > 1_700_000) throw Error('UNAVAILABLE');
    const result = JSON.parse(message);
    if (result?.id !== 'prepare' || result.code) throw Error('INPUT');
    // Validate shape only. The queue checks the original file version and
    // associates the output with its real asset before publishing it.
    const part = preparedPart({version:1,planId:'job',assetId:'job',page:1,part:result.part},'job','job',1);
    if (!part) throw Error('INPUT');
    return part;
  } finally {
    await browser.close().catch(()=>{});
  }
}
