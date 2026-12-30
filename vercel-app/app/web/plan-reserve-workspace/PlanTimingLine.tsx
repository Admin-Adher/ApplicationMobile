import { useSyncExternalStore } from 'react';
import type { PlanTiming } from './plan-timing';

const labels = {
  fr: ['Hors synchro au clic', 'Synchro active au clic'],
  en: ['Sync idle at click', 'Sync active at click'],
  es: ['Sin sincronización al pulsar', 'Sincronización activa al pulsar'],
};

function duration(value?: number) {
  return value === undefined ? '…' : value + ' ms';
}

export function PlanTimingLine({ timing, lang }: { timing: PlanTiming; lang: keyof typeof labels }) {
  const sample = useSyncExternalStore(timing.subscribe, timing.snapshot, timing.snapshot);
  return <output data-plan-timing="" data-bt-i18n-skip="true"
    style={{ display: 'block', flex: 'none', minWidth: 0, overflowX: 'auto', whiteSpace: 'nowrap',
      padding: '4px 12px', fontSize: 12, fontVariantNumeric: 'tabular-nums' }}>
    R2 + KV · {labels[lang][sample.syncAtClick ? 1 : 0]}{sample.overlap?' (↔ HTTP)':''} · PDF {duration(sample.pdf)} · 3D {duration(sample.volume)} · Total {duration(sample.total)}
  </output>;
}
