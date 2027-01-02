// Keep the short-lived capability out of navigation URLs, referrers and caches.
// Only the existing S3 document grants qualify. Other providers keep their reader.
export function isDocumentPath(path:string) {
  return path.startsWith('/documents/') || /^\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/document\/[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}\/plan_[a-z0-9_.-]+\.pdf$/i.test(path);
}

export function planPdfTransport(uri: string) {
  if (uri.length > 4096 || !/^https:\/\/[a-z\d]+\.r2\.cloudflarestorage\.com\/[^/]+\/[^?#]+\.pdf\?/i.test(uri)) return;
  let grant:URL;
  try { grant = new URL(uri); } catch { return; }
  if(grant.href!==uri || /[\s\\#]/.test(uri) || /%2f|%5c|%00/i.test(grant.pathname) ||
    !isDocumentPath(grant.pathname.slice(grant.pathname.indexOf('/',1))))return;
  if (!grant.searchParams.has('X-Amz-Signature')) return;
  return {
    url: '/api/storage/plan-pdf',
    httpHeaders: { Authorization: 'PlanPDF ' + uri },
  };
}
