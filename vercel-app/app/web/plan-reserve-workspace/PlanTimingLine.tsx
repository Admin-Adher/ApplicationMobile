import { useSyncExternalStore } from 'react';
import type { PlanTiming } from './plan-timing';

const labels = {
  fr: ['Hors synchro au clic', 'Synchro active au clic'],
  en: ['Sync idle at click', 'Sync active at click'],
  es: ['Sin sincronización al pulsar', 'Sincronización activa al pulsar'],
};
const metrics = {
  fr: { auth: 'auth.', plan: 'plan', resolver: 'résolution', visibility: 'visibilité', sign: 'signature', cfprojection: 'projection CF' },
  en: { auth: 'auth', plan: 'plan', resolver: 'resolver', visibility: 'visibility', sign: 'sign', cfprojection: 'CF projection' },
  es: { auth: 'aut.', plan: 'plano', resolver: 'resolución', visibility: 'visibilidad', sign: 'firma', cfprojection: 'proyección CF' },
};

function duration(value?: number) {
  return value === undefined ? '…' : value + ' ms';
}

export function PlanTimingLine({ timing, lang }: { timing: PlanTiming; lang: keyof typeof labels }) {
  const sample = useSyncExternalStore(timing.subscribe, timing.snapshot, timing.snapshot);
  const server = Object.entries(sample.server ?? {}).map(([key, ms]) =>
    metrics[lang][key as keyof typeof metrics.fr] + ' ' + ms);
  return <output data-plan-timing="" data-bt-i18n-skip="true"
    style={{ display: 'block', flex: 'none', minWidth: 0, overflowX: 'auto', whiteSpace: 'nowrap',
      padding: '4px 12px', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
    R2 + KV · {labels[lang][sample.syncAtClick ? 1 : 0]}{sample.overlap?' (↔ HTTP)':''} · PDF {duration(sample.pdf)} · 3D {duration(sample.volume)} · Total {duration(sample.total)}
    {sample.api !== undefined && <> · API {duration(sample.api)}{server.length ? ' (' + server.join(', ') + ' ms)' : ''}</>}
    {sample.r2 !== undefined && <> · R2 {duration(sample.r2)} · R2 → PDF {duration(sample.pdfAfterR2)}</>}
    {sample.volumeAfterApi !== undefined && <> · API → 3D {duration(sample.volumeAfterApi)}</>}
  </output>;
}
