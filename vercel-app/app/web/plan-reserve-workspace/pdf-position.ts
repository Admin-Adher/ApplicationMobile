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
  viewport: HTMLElement, sheet: HTMLElement) {
  let timer: number | undefined;
  let pending = '';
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
    if (!sheet.clientWidth || !sheet.clientHeight || !viewport.clientWidth || !viewport.clientHeight) return;
    const { x, y } = pdfCenter(viewport, sheet);
    pending = JSON.stringify({ id, page, scale, x, y });
    if (timer === undefined) timer = window.setTimeout(flush, 200);
  };
  capture();
  viewport.addEventListener('scroll', capture, { passive: true });
  window.addEventListener('pagehide', flush);
  return () => {
    viewport.removeEventListener('scroll', capture);
    window.removeEventListener('pagehide', flush);
    flush();
  };
}
