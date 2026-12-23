import { useRef, useState } from 'react';
import type { Lang, Result } from '../../../../lib/copilot/contracts';
import { translate } from './copy';
import styles from './Copilot.module.css';

export function Comparison({ before, after, lang }: { before: string; after: string; lang: Lang }) {
  const [split, setSplit] = useState(50);
  const t = translate(lang);
  return <section className={styles.media}>
    <div className={styles.compare}>
      <img src={after} alt={t('after')} />
      <img src={before} alt={t('before')} style={{ clipPath: 'inset(0 ' + (100 - split) + '% 0 0)' }} />
      {split > 18 && <span>{t('before')}</span>}
      {split < 82 && <span className={styles.after}>{t('after')}</span>}
      {split > 0 && split < 100 && <div className={styles.divider} style={{ left: split + '%' }} aria-hidden="true"><i>↔</i></div>}
      <input type="range" min="0" max="100" step="1" value={split} aria-label={t('split')}
        onChange={event => setSplit(event.target.valueAsNumber)} />
    </div>
    <div className={styles.segment}>
      {([100,50,0] as const).map(n => <button key={n} type="button" aria-pressed={split === n}
        onClick={() => setSplit(n)}>{t(n === 100 ? 'before' : n === 50 ? 'compare' : 'after')}</button>)}
    </div>
    <small>{t('compareHint')}</small>
  </section>;
}

type Pin = NonNullable<Result['marker']>;
const bound = (x: number) => Math.round(Math.max(0, Math.min(100, x)) * 10) / 10;
const offsets: Record<string, [number, number]> = {
  ArrowLeft: [-1,0], ArrowRight: [1,0], ArrowUp: [0,-1], ArrowDown: [0,1],
};

export function MarkedImage({ lang, src, plan, suggested, marker, onMark, accepted, onAccept }: {
  lang: Lang; src: string; plan: boolean; suggested?: Pin; marker?: Pin | null;
  accepted?: boolean; onAccept?: (value:boolean) => void;
  onMark: (pin?: Pin | null) => void;
}) {
  const [zoom, setZoom] = useState(false);
  const [ratio,setRatio] = useState<number>();
  const scroll = useRef<HTMLDivElement>(null);
  const t = translate(lang);
  const point = marker === undefined ? suggested : marker;
  function changeZoom() {
    setZoom(!zoom);
    requestAnimationFrame(() => {
      const area = scroll.current;
      if (!area) return;
      area.scrollLeft = area.scrollWidth * (point?.x ?? 50) / 100 - area.clientWidth / 2;
      area.scrollTop = area.scrollHeight * (point?.y ?? 50) / 100 - area.clientHeight / 2;
    });
  }
  return <section className={styles.media}>
    <div className={styles.viewport} ref={scroll}>
      <button type="button" className={styles.markable} aria-label={t('place')} data-zoom={zoom}
        style={!zoom && ratio ? {maxWidth:'calc(var(--image-height) * ' + ratio + ')'} : undefined}
        onClick={e => {
          const r = e.currentTarget.getBoundingClientRect();
          if (!e.detail) { onMark({ x:50,y:50 }); return; }
          onMark({ x:bound(100*(e.clientX-r.left)/r.width), y:bound(100*(e.clientY-r.top)/r.height) });
        }}
        onKeyDown={e => {
          const step = offsets[e.key];
          if (!step) return;
          e.preventDefault();
          onMark({x:bound((point?.x ?? 50)+step[0]),y:bound((point?.y ?? 50)+step[1])});
        }}>
        <img src={src} onLoad={event => {
          const image = event.currentTarget;
          if (image.naturalHeight) setRatio(image.naturalWidth/image.naturalHeight);
        }} draggable={false} alt={t(plan ? 'plans' : 'photoLabel')}/>
        {point && <span className={plan ? styles.pin : styles.outline}
          style={{ left: point.x + '%', top: point.y + '%' }} aria-hidden="true" />}
      </button>
    </div>
    <div className={styles.tools}>
      <button type="button" onClick={changeZoom}>{t(zoom ? 'fit' : 'zoom')}</button>
      {point && <button type="button" onClick={() => onMark(null)}>{t('clearPin')}</button>}
      {suggested && marker !== undefined && <button type="button" onClick={() => onMark()}>{t('restorePin')}</button>}
    </div>
    <small>{point && <strong>{t('focus')} · {point.x}% / {point.y}% · </strong>}{t('place')} {!onAccept && t('localPin')}</small>
    {onAccept && point && <label className={styles.check + ' ' + styles.markChoice}>
      <input type="checkbox" checked={!!accepted} onChange={event => onAccept(event.target.checked)} />
      {t('acceptPin')}
    </label>}
  </section>;
}
