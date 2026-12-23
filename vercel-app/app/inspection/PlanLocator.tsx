'use client';

import { useEffect, useRef, useState } from 'react';
import type { InspectionLanguage } from '../../lib/inspection-types';
import styles from './PlanLocator.module.css';

type Point = { x: number; y: number };
type Size = { width: number; height: number };

export type PlanLocatorProps = {
  language: InspectionLanguage;
  planUrl: string;
  fileType: string;
  value: Point | null;
  origin?: Point;
  onChange: (point: Point) => void;
  readOnly?: boolean;
  label?: string;
};

const copy = {
  fr: {
    pin: 'Placer le repère sur le plan', move: 'Repère sur le plan', point: 'Touchez le plan ou utilisez les flèches.',
    fit: 'Adapter', less: 'Réduire', more: 'Agrandir', loading: 'Ouverture du plan…',
    unavailable: 'Plan indisponible. Rouvrez l’inspection pour actualiser le lien.',
  },
  es: {
    pin: 'Marcar la ubicación en el plano', move: 'Marcador en el plano', point: 'Toque el plano o use las flechas.',
    fit: 'Ajustar', less: 'Reducir', more: 'Ampliar', loading: 'Abriendo plano…',
    unavailable: 'El plano no está disponible. Vuelva a abrir la inspección para actualizar el enlace.',
  },
  en: {
    pin: 'Mark the location on the plan', move: 'Pin on the plan', point: 'Tap the plan or use the arrow keys.',
    fit: 'Fit', less: 'Zoom out', more: 'Zoom in', loading: 'Opening plan…',
    unavailable: 'Plan unavailable. Reopen the inspection to refresh the link.',
  },
};

function percent(n: number) {
  return Math.max(0, Math.min(100, Math.round(n * 100) / 100));
}

// Older WebViews lack Map.getOrInsertComputed. Pick the matching local worker
// before the compatibility build installs its polyfills, including on reopen.
const useCompatibilityBuild = !('getOrInsertComputed' in Map.prototype);

async function openPdf(planUrl: string) {
  const { createDedicatedPdfLoadingTask, configurePdfJsWorker, loadPdfJs } =
    await import('../web/plan-reserve-workspace/pdfjs-client');
  const pdfjs = useCompatibilityBuild
    ? configurePdfJsWorker(
        await import('pdfjs-dist/legacy/build/pdf.mjs'),
        new URL('pdfjs-dist/legacy/build/pdf.worker.min.mjs', import.meta.url).toString(),
      )
    : await loadPdfJs();
  return createDedicatedPdfLoadingTask(pdfjs, { url: planUrl, withCredentials: false });
}

// All current plan pins use page 1. Keep empty margins outside the hit target.
export default function PlanLocator({ language, planUrl, fileType, value, origin, onChange, readOnly, label }: PlanLocatorProps) {
  const t = copy[language];
  const viewport = useRef<HTMLDivElement>(null);
  const [area, setArea] = useState<Size>({ width: 0, height: 0 });
  const [sheet, setSheet] = useState<(Size & { forUrl: string; src: string }) | null>(null);
  const [failed, setFailed] = useState(false);
  const [zoom, setZoom] = useState(1);
  const sheetButton = useRef<HTMLButtonElement>(null);
  const lastSize = useRef<Size | null>(null);

  useEffect(() => {
    const node = viewport.current;
    if (!node) return;
    const measure = () => setArea({ width: node.clientWidth, height: node.clientHeight });
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    observer?.observe(node);
    if (!observer) window.addEventListener('resize', measure);
    measure();
    return () => {
      observer?.disconnect();
      if (!observer) window.removeEventListener('resize', measure);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    let disposePdf: (() => void) | undefined;
    let localUrl: string | undefined;
    setSheet(null);
    setFailed(false);
    setZoom(1);
    async function openSheet() {
      if (!planUrl || fileType === 'dxf') throw new Error('missing_plan');
      if (fileType === 'pdf' || fileType === 'application/pdf') {
        const session = await openPdf(planUrl);
        if (cancelled) {
          await session.destroy();
          return;
        }
        disposePdf = () => { void session.destroy().catch(() => undefined); };
        try {
          const pdf = await session.loadingTask.promise;
          const page = await pdf.getPage(1);
          if (cancelled) return;
          const original = page.getViewport({ scale: 1 });
          const scale = 2600 / Math.max(original.width, original.height);
          const view = page.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(view.width));
          canvas.height = Math.max(1, Math.round(view.height));
          const ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('no_canvas');
          await page.render({ canvasContext: ctx, viewport: view }).promise;
          if (cancelled) return;
          const image = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.92));
          if (!image || cancelled) throw new Error('missing_page');
          localUrl = URL.createObjectURL(image);
          setSheet({ forUrl: planUrl, src: localUrl, width: canvas.width, height: canvas.height });
          canvas.width = canvas.height = 0;
        } finally {
          disposePdf?.();
          disposePdf = undefined;
        }
      } else {
        const image = new Image();
        image.src = planUrl;
        await image.decode();
        if (!cancelled) setSheet({ forUrl: planUrl, src: planUrl, width: image.naturalWidth, height: image.naturalHeight });
      }
    }
    void openSheet().catch(() => { if (!cancelled) setFailed(true); });
    return () => {
      cancelled = true;
      disposePdf?.();
      disposePdf = undefined;
      if (localUrl) URL.revokeObjectURL(localUrl);
    };
  }, [planUrl, fileType]);

  const fit = sheet ? Math.min((area.width - 18) / sheet.width, (area.height - 18) / sheet.height) : 0;
  const width = sheet ? Math.floor(sheet.width * fit * zoom) : 0;
  const height = sheet ? Math.floor(sheet.height * fit * zoom) : 0;
  useEffect(() => {
    const node = viewport.current;
    const button = sheetButton.current;
    if (!node || !button) { lastSize.current = null; return; }
    const resized = lastSize.current?.width !== width || lastSize.current?.height !== height;
    lastSize.current = { width, height };
    const view = node.getBoundingClientRect();
    const bounds = button.getBoundingClientRect();
    const x = bounds.left - view.left + bounds.width * (value?.x ?? 50) / 100;
    const y = bounds.top - view.top + bounds.height * (value?.y ?? 50) / 100;
    // Keep an off-screen pin visible after choosing a recorded point at high zoom.
    // Moving a pin already inside the viewport should not shift the plan.
    if (resized || x < 10 || y < 10 || x > node.clientWidth - 10 || y > node.clientHeight - 10) {
      node.scrollLeft += x - node.clientWidth / 2;
      node.scrollTop += y - node.clientHeight / 2;
    }
  }, [width, height, value?.x, value?.y]);

  return (
    <section className={styles.locator} aria-label={label || t.pin}>
      <div className={styles.toolbar}>
        <span>{label || (readOnly ? t.move : t.point)}</span>
        <button type="button" disabled={zoom === 1} aria-label={t.less} onClick={() => setZoom(z => z / 2)}>−</button>
        <button type="button" onClick={() => setZoom(1)}>{t.fit}</button>
        <button type="button" disabled={zoom >= 8} aria-label={t.more} onClick={() => setZoom(z => z * 2)}>+</button>
      </div>
      <div className={styles.view} ref={viewport}>
        {failed ? <span role="alert">{t.unavailable}</span> : sheet && sheet.forUrl === planUrl && fit > 0 ? (
          <button type="button" ref={sheetButton} className={styles.sheet} style={{ width, height }}
            aria-label={label || t.pin} disabled={readOnly}
            onClick={event => {
              if (readOnly) return;
              const bounds = event.currentTarget.getBoundingClientRect();
              if (!event.detail) {
                if (!value) onChange({ x: 50, y: 50 });
                return;
              }
              onChange({
                x: percent(100 * (event.clientX - bounds.left) / bounds.width),
                y: percent(100 * (event.clientY - bounds.top) / bounds.height),
              });
            }}
            onKeyDown={event => {
              if (readOnly || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
              event.preventDefault();
              const step = event.shiftKey ? 1 : 0.1;
              const { x, y } = value ?? { x: 50, y: 50 };
              onChange({
                x: percent(x + (event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0)),
                y: percent(y + (event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0)),
              });
            }}>
            <img src={sheet.src} alt="" draggable={false} />
            {origin && (origin.x !== value?.x || origin.y !== value?.y) &&
              <span aria-hidden="true" data-plan-origin="" style={{ left: origin.x + '%', top: origin.y + '%' }} />}
            {value && <span className={styles.marker} style={{ left: value.x + '%', top: value.y + '%' }} />}
          </button>
        ) : <span role="status">{t.loading}</span>}
      </div>
    </section>
  );
}
