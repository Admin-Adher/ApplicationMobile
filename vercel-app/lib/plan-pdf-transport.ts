// Keep the short-lived capability out of navigation URLs, referrers and caches.
// Only the existing S3 document grants qualify. Other providers keep their reader.
export function planPdfTransport(uri: string) {
  if (uri.length > 4096 || !/^https:\/\/[a-z\d]+\.r2\.cloudflarestorage\.com\/[^/]+\/documents\/[^?#]+\.pdf\?/i.test(uri)) return;
  const grant = new URL(uri);
  if (!grant.searchParams.has('X-Amz-Signature')) return;
  return {
    url: '/api/storage/plan-pdf',
    httpHeaders: { Authorization: 'PlanPDF ' + uri },
  };
}
