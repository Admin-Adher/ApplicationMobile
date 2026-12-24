import type { PlanAnalysis } from './plan-intelligence';

// Only the drawing, technical marks and their geometry belong in the trial.
// Discard room data, text excerpts and raster fingerprints before crossing
// the WebView boundary. Keep the original result intact for ordinary use.
export function networkView(sheet: PlanAnalysis): PlanAnalysis {
  const {width, height, partial} = sheet;
  const features = sheet.features.filter(f => f.kind === 'network' || f.kind === 'equipment');
  const ids = new Set(features.map(f => f.id));
  const connections = sheet.connections?.filter(c => ids.has(c.from) && ids.has(c.to));
  const ink = sheet.ink?.filter(m => ids.has(m.id));
  return {width, height, partial, features, lines: [], connections, ink};
}
