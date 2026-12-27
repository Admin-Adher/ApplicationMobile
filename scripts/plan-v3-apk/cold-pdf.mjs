// Source transformation for the isolated synthetic test only. Keep the
// existing grant checks, manifest invalidation, cleanup and transfer queue.
// The caller owns an in-memory copy, never the application's source file.
export function coldPilotSource(source) {
  function once(marker, replacement) {
    const index = source.indexOf(marker);
    if (index < 0 || index !== source.lastIndexOf(marker)) {
      throw Error('Pilot cache entry point changed. Do not certify a cold read.');
    }
    source = source.replace(marker, replacement);
  }
  once('const cached = entry.assetId === grant.assetId && old;',
       'const cached = background && entry.assetId === grant.assetId && old;');
  once('const localUri = await pilotBatch(owner,[plan],online,current,false);',
       "if (!online) throw Error('Network required for cold measurements.');\n" +
       '    const localUri = await pilotBatch(owner,[plan],online,current,false);');
  return source;
}
