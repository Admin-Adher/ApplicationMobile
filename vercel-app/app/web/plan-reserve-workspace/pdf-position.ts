// One bookmark per workspace. The reader supplies the live PDF's page count
// and identity only after opening it through its normal access checks.
type Position = { page: number; scale: number | null; x: number; y: number };

export function pdfSheetId(plan: string, version: string, fingerprints?: readonly (string | null)[]) {
  // Revision labels can be arbitrary text. Compare them without serializing
  // them to storage. This non-security tag is only used to invalidate a view.
  const source = JSON.stringify([plan, version, fingerprints]);
  let value = 2166136261;
  for (let i = 0; i < source.length; i++) value = Math.imul(value ^ source.charCodeAt(i), 16777619);
  return (value >>> 0).toString(36);
}

export function readPdfPosition(owner: string | null, id: string, pages: number): Position | null {
  if (!owner || !Number.isSafeInteger(pages) || pages < 1) return null;
  try {
    const raw = window.localStorage.getItem(owner + ':pdf');
    if (!raw || raw.length > 256) return null;
    const value = JSON.parse(raw);
    if (!value || value.id !== id) return null;
    const { page, scale, x, y } = value;
    if (!Number.isSafeInteger(page) || page < 1 || page > pages ||
        (scale !== null && (!Number.isFinite(scale) || scale < 0.000001 || scale > 3)) ||
        !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || x > 1 || y < 0 || y > 1) return null;
    return { page, scale, x, y };
  } catch { return null; }
}

export function pdfCenter(viewport: HTMLElement, sheet: HTMLElement) {
  const box = viewport.getBoundingClientRect();
  const rect = sheet.getBoundingClientRect();
  const cx = box.left + viewport.clientLeft + viewport.clientWidth / 2 - rect.left - sheet.clientLeft;
  const cy = box.top + viewport.clientTop + viewport.clientHeight / 2 - rect.top - sheet.clientTop;
  return {
    x: Math.max(0, Math.min(1, cx / sheet.clientWidth)),
    y: Math.max(0, Math.min(1, cy / sheet.clientHeight)),
  };
}

export function trackPdfPosition(owner: string, id: string, page: number, scale: number | null,
  viewport: HTMLElement, sheet: HTMLElement, initial?: Pick<Position, 'x' | 'y'>) {
  let timer: number | undefined;
  let pending = '';
  let center = initial;
  let restoring = !!initial;
  let visibleTab = typeof document === 'undefined' || !document.hidden;
  let width = 0, height = 0;
  const flush = () => {
    window.clearTimeout(timer);
    timer = undefined;
    if (!pending) return;
    try {
      if (window.localStorage.getItem(owner)) window.localStorage.setItem(owner + ':pdf', pending);
    } catch { /* The reader also works without persistent storage. */ }
    pending = '';
  };
  const capture = () => {
    if (!visibleTab || !sheet.clientWidth || !sheet.clientHeight || !viewport.clientWidth || !viewport.clientHeight ||
        viewport.isConnected === false || viewport.closest?.('[inert]')) return;
    const resized = width !== viewport.clientWidth || height !== viewport.clientHeight;
    width = viewport.clientWidth;
    height = viewport.clientHeight;
    const visible = pdfCenter(viewport, sheet);
    // The split panel can settle after PDF.js has painted. Keep the intended
    // point through a temporary fit or a late browser scroll restoration.
    // A real interaction inside the PDF takes precedence immediately.
    if (scale !== null && center && (restoring || resized)) {
      const dx = (center.x - visible.x) * sheet.clientWidth;
      const dy = (center.y - visible.y) * sheet.clientHeight;
      if (Math.abs(dx) >= .5) viewport.scrollLeft += dx;
      if (Math.abs(dy) >= .5) viewport.scrollTop += dy;
    } else {
      center = visible;
    }
    const next = JSON.stringify({ id, page, scale, x: center.x, y: center.y });
    if (next === pending) return;
    pending = next;
    if (timer === undefined) timer = window.setTimeout(flush, 200);
  };
  const takeControl = () => { restoring = false; };
  const input = ['pointerdown', 'wheel', 'touchstart', 'keydown'];
  const leave = () => {
    // A drag followed by a reload may precede the browser's last scroll event.
    capture();
    flush();
  };
  const visibility = () => {
    if (document.hidden) leave();
    visibleTab = !document.hidden;
    if (visibleTab) capture();
  };
  capture();
  const observer = scale !== null && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(capture) : null;
  observer?.observe(viewport);
  if (initial) for (const event of input) viewport.addEventListener(event, takeControl, { capture: true, passive: true });
  viewport.addEventListener('scroll', capture, { passive: true });
  window.addEventListener('pagehide', leave);
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', visibility);
  return () => {
    observer?.disconnect();
    if (initial) for (const event of input) viewport.removeEventListener(event, takeControl, true);
    viewport.removeEventListener('scroll', capture);
    window.removeEventListener('pagehide', leave);
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', visibility);
    flush();
  };
}
