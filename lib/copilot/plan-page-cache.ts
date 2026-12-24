import type { Input } from './contracts';

export type RenderedPage = Pick<Input, 'images' | 'pages' | 'pageCount' | 'analysis'>;
export type RasterNotice = (image: string, count: number) => void;

export function usableRaster(image: unknown, page: number, count: number): image is string {
  return typeof image === 'string' && image.startsWith('data:image/jpeg;base64,/9j/') &&
    image.length <= 1_400_000 && Number.isSafeInteger(page) && page >= 1 &&
    Number.isSafeInteger(count) && count >= page && count <= 9999;
}

// Call only after a fresh successful /file response. No authorization,
// signed URLs, pins, user edits, questions or answers belong in this cache.
// Legacy paths need a digest of the newly downloaded file instead of their URL.
export function pageKey(owner:string | undefined, input:Input, assetId:string, revision:unknown, page:number) {
  if (!owner || input.task !== 'plan' || !input.planId || !assetId || !input.projectId ||
      typeof revision !== 'string' || !revision || revision.length > 200 ||
      !Number.isSafeInteger(page) || page < 1 || page > 9999) return;
  return JSON.stringify([owner,input.projectId,input.planId,assetId,revision,page,input.lang]);
}

export function createPageCache() {
  type Entry = {page:RenderedPage; until:number; timer:ReturnType<typeof setTimeout>};
  const pages = new Map<string,Entry>();
  function remove(key:string) {
    const current=pages.get(key);
    if(current) clearTimeout(current.timer);
    pages.delete(key);
  }
  return {
    clear() { for (const key of pages.keys()) remove(key); },
    get(key:string|undefined) {
      if (!key) return;
      const item=pages.get(key);
      if (item && Date.now()<item.until) return item.page;
      remove(key);
    },
    put(key:string|undefined, pageNumber:number, source:RenderedPage) {
      const {images,pages:excerpts,pageCount,analysis}=source;
      if (!key || !pageCount || images?.length!==1 || !usableRaster(images[0],pageNumber,pageCount) ||
          !analysis || excerpts?.some(p=>p.page!==pageNumber)) return;
      remove(key);
      if (pages.size>=2) remove(pages.keys().next().value!);
      const ttl=120_000;
      const timer=setTimeout(()=>remove(key),ttl);
      pages.set(key,{page:{images,pages:excerpts,pageCount,analysis},until:Date.now()+ttl,timer});
    },
  };
}

export const recentPages = createPageCache();
