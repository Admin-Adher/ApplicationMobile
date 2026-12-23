'use client';

import { useEffect, useId, useRef, useState } from 'react';
import { BuildTrackBrand } from '../_components/BuildTrackBrand';
import type { SupportedLang } from '../../lib/i18n';
import { firstFrame, reflectionsFrame, startupCopy, type ReflectionsFrame } from '../../../lib/startup-reflections';
import { scene, type Shape } from '../../../lib/startup-scene';
import styles from './ReflectionsSplash.module.css';

function paths(shapes: Shape[]) {
  return shapes.map((shape, index) => <path key={index} {...shape} />);
}

function Construction() {
  const svg = useRef<SVGSVGElement>(null);
  const id = 'windows' + useId().replace(/[^a-zA-Z0-9]/g, '');

  useEffect(() => {
    if (!svg.current) return;
    const elements = Array.from(svg.current.querySelectorAll<SVGPathElement>('[data-motion]'));
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
    let raf = 0;
    let start = 0;
    function draw(frame: ReflectionsFrame) {
      for (const element of elements) {
        element.setAttribute('d', frame[element.dataset.motion as keyof ReflectionsFrame]);
      }
    }
    function tick(time: number) {
      draw(reflectionsFrame(time - start));
      raf = requestAnimationFrame(tick);
    }
    function sync() {
      cancelAnimationFrame(raf);
      if (reduced.matches || document.hidden) {
        draw(firstFrame);
        return;
      }
      start = performance.now();
      raf = requestAnimationFrame(tick);
    }
    reduced.addEventListener('change', sync);
    document.addEventListener('visibilitychange', sync);
    sync();
    return () => {
      cancelAnimationFrame(raf);
      reduced.removeEventListener('change', sync);
      document.removeEventListener('visibilitychange', sync);
    };
  }, []);

  return (
    <svg ref={svg} className={styles.scene} aria-hidden="true" viewBox="0 0 390 448" preserveAspectRatio="none" strokeLinejoin="round">
      <defs>
        {scene.buildings.map(({ windows }, i) => (
          <clipPath key={i} id={id + i}><path d={windows} /></clipPath>
        ))}
      </defs>
      <g>{paths(scene.skyline)}</g>
      <g>{paths(scene.crane)}</g>
      <path data-motion="cables" d={firstFrame.cables} fill="none" stroke="#0a336c" strokeWidth="1.02" />
      <path data-motion="trolley" d={firstFrame.trolley} fill="#073574" />
      <path data-motion="block" d={firstFrame.block} fill="#ff8b21" />
      <path data-motion="hook" d={firstFrame.hook} fill="none" stroke="#052964" strokeWidth="1.65" strokeLinecap="round" />
      {scene.buildings.map(({ shapes }, i) => (
        <g key={i}>
          {paths(shapes)}
          <g clipPath={`url(#${id}${i})`}>
            <path data-motion="silver" d={firstFrame.silver} fill="#fff" opacity=".62" />
            <path data-motion="gold" d={firstFrame.gold} fill="#ffe1a0" opacity=".66" />
          </g>
        </g>
      ))}
      <path data-motion="birds" d={firstFrame.birds} fill="none" stroke="#12376b" strokeWidth="1.75" strokeLinecap="round" />
      <g>{paths(scene.base)}</g>
    </svg>
  );
}

export function ReflectionsSplash({ language }: { language: SupportedLang }) {
  // Before the profile preference is resolved, use the root language bootstrap.
  const [ready, setReady] = useState(false);
  useEffect(() => { setReady(true); }, []);
  const copy = (field: 'tagline' | 'loading') => ready ? startupCopy[language][field] : (
    <>
      <span className={styles.fr}>{startupCopy.fr[field]}</span>
      <span className={styles.en}>{startupCopy.en[field]}</span>
      <span className={styles.es}>{startupCopy.es[field]}</span>
    </>
  );

  return (
    <main className={styles.page} data-bt-startup="reflections" data-bt-i18n-skip="true">
      <Construction />
      <div className={styles.identity}>
        <div className={styles.logo} aria-hidden="true"><BuildTrackBrand variant="mark" size="lg" /></div>
        <h1 className={styles.word}>BuildTrack</h1>
        <p className={styles.tag}>{copy('tagline')}</p>
        <div className={styles.loading} role="status">
          <span className={styles.indicator} aria-hidden="true" />
          <span>{copy('loading')}</span>
        </div>
      </div>
    </main>
  );
}
