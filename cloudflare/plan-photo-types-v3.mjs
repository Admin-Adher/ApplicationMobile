export const id=s=>typeof s==='string' && s.length>0 && s.length<=255 && s.trim()===s &&
  !/[\x00-\x1f\x7f\ud800-\udfff]/u.test(s) && s!=='*';
export const uuid=s=>typeof s==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s);
export const ref=s=>typeof s==='string' && s.length>0 && s.length<=4096 && s.trim()===s &&
  !/[\\?#\x00-\x1f\x7f\ud800-\udfff]/u.test(s);
// Detect device references before URL validation. Asset-library and content
// URIs may have local query parameters. They are never keys or fetch targets.
export const localFile=s=>typeof s==='string'&&/^(?:file|content|ph|assets-library|btlocal|blob|data):/i.test(s.trimStart());
export const safeKey=s=>ref(s)&&!s.includes('://')&&s.split('/').every(k=>k&&k!=='.'&&k!=='..');
export const okSize=n=>Number.isSafeInteger(n)&&n>=12&&n<=4194304;
export const formats=['image/jpeg','image/png','image/webp','application/octet-stream'];
export const validTag=s=>typeof s==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(s);
export const validDate=s=>id(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toUTCString()===s;
export function metadata(o) {
  const format=o?.contentType?.toLowerCase()??'application/octet-stream';
  if(o?.ok!==true||!validDate(o.lastModified)||!validTag(o.etag)||!okSize(o.size)||
    o.contentEncoding||!formats.includes(format))return;
  return {modified:o.lastModified,etag:o.etag,bytes:o.size,format};
}
