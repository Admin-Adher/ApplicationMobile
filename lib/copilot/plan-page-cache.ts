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

export function createPageCache(capacity: 2 | 4 = 2) {
  type Entry = {page:RenderedPage; until:number; timer:ReturnType<typeof setTimeout>};
  const pages = new Map<string,Entry>();
  function remove(key:string) {
    const current=pages.get(key);
    if(current) clearTimeout(current.timer);
    pages.delete(key);
  }
  return {
    clear() { for (const key of pages.keys()) remove(key); },
    // Only skip redundant speculative work. A hit never returns any data
    // and access to a page still requires the exact authorized version.
    hasSelection(owner:string,input:Input,page:number) {
      const prefix=JSON.stringify([owner,input.projectId,input.planId]).slice(0,-1)+',';
      const suffix=','+JSON.stringify([page,input.lang]).slice(1);
      for (const [key,item] of pages) {
        if (Date.now()<item.until && key.startsWith(prefix) && key.endsWith(suffix)) return true;
      }
      return false;
    },
    get(key:string|undefined) {
      if (!key) return;
      const item=pages.get(key);
      if (item && Date.now()<item.until) {
        // Keep recently compared sheets without extending the original expiry.
        pages.delete(key);
        pages.set(key,item);
        return item.page;
      }
      remove(key);
    },
    put(key:string|undefined, pageNumber:number, source:RenderedPage) {
      const {images,pages:excerpts,pageCount,analysis}=source;
      if (!key || !pageCount || images?.length!==1 || !usableRaster(images[0],pageNumber,pageCount) ||
          !analysis || excerpts?.some(p=>p.page!==pageNumber)) return;
      remove(key);
      if (pages.size>=capacity) remove(pages.keys().next().value!);
      const ttl=120_000;
      const timer=setTimeout(()=>remove(key),ttl);
      pages.set(key,{page:{images,pages:excerpts,pageCount,analysis},until:Date.now()+ttl,timer});
    },
  };
}

// A reference sheet plus up to three recently compared sheets.
export const recentPages = createPageCache(4);
