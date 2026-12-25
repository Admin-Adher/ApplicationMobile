'use client';

import { distinctLegs,neighbours,type Adjacent } from '../../../../lib/copilot/plan-connectivity';
import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Catalog, Lang, PlanPin, Result, Source } from '../../../../lib/copilot/contracts';
import { highlightsPin, pinLabels, pinsForPage, pinSize } from '../../../../lib/copilot/planPinView';
import { pinRange, type PlanFeature, type Point } from '../../../../lib/copilot/plan-intelligence';
import { withInitialReviews, type InitialReviews } from '../../../../lib/copilot/plan-initial-reviews';
import { usePlanTools } from '../../../../lib/copilot/usePlanTools';
import { axisKey, planFeatureView } from '../../../../lib/copilot/plan-axis-view';
import { beginReaderTurn } from '../../../lib/plan-read-priority';
import { callCopilot, loadPlanDocument, requestPlanMemory } from './client';
import { axisPair, axisTip, Comparison, Evidence, Explorer, RoomPanel, planLabels } from './PlanExplorer';
import { moveDraft, pagePosition, type DraftFeature } from './plan-layer';
import { canRun, makeInput, type Form } from './model';
import { errorLabel, translate, type Label } from './copy';
import { recentPages } from '../../../../lib/copilot/plan-page-cache';
import type { PlanDocument, PlanPreview, PlanFrame } from './read-file';
import { NetworkTrial, trialTitle } from './NetworkTrial';
import type { InkMark } from '../../../../lib/copilot/plan-ink-types';
import ResultCard from './ResultCard';
import SpeechButton from './SpeechButton';
import styles from './PlanReader.module.css';

type Props = {
  userId: string; projectId: string; lang: Lang; catalog: Catalog; form: Form;
  currentPage?: (page:number) => string | undefined;
  currentPdf?: () => Promise<Blob | undefined>;
  onAuthorized?: () => void;
  onCatalog?: (data?:Catalog) => void;
  loadingCatalog?: boolean; catalogError?: Label; retryCatalog?: () => void;
  patch: (change: Partial<Form>) => void;
  busy: boolean; perform: (action: (ctrl: AbortController) => Promise<void>) => Promise<void>;
  cancel: () => void; error?: Label; setError: (key?: Label) => void;
  onSource: (source: Source) => void; onDenied: (key: Label) => void; onBudget: (remaining: number) => void;
};

const icons = {
  spark: 'M10 5q1 7 8 8-7 1-8 9-1-8-8-9 7-1 8-8ZM19 2q0 3 3 4-3 0-3 3-1-3-4-3 3-1 4-4Z',
  door: 'M5 4l13-2v20L5 20ZM14 12h.2',
  ruler: 'M2 16 16 2l6 6L8 22Zm3-3 3 3m0-6 2 2m1-5 3 3m0-6 2 2',
  arrow: 'M5 19 19 5M6 5h13v13',
  send: 'M12 20V4m-7 7 7-7 7 7',
  expand: 'M3 9V3h6m6 0h6v6M3 15v6h6m6 0h6v-6',
  shrink: 'M9 3v6H3m12-6v6h6M3 15h6v6m6 0v-6h6',
  zoom: 'M17 17l5 5M19 11a8 8 0 1 1-16 0 8 8 0 1 1 16 0ZM8 11h6m-3-3v6',
  eye: 'M2 12Q12 -3 22 12Q12 27 2 12ZM15 12a3 3 0 1 0-6 0 3 3 0 1 0 6 0',
  hidden: 'M3 3l18 18M6 6Q3 9 2 12q6 9 14 6M10 5q6-2 12 7l-3 4M10 10q-2 5 4 4',
  layers: 'M12 3 2 8l10 5 10-5ZM2 12l10 5 10-5M2 16l10 5 10-5',
  compare: 'M12 2v20M9 5H3v14h6m6-14h6v14h-6',
  close: 'M6 6l12 12M6 18 18 6',
};
function Icon({name}: {name: keyof typeof icons}) {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.85" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icons[name]}/></svg>;
}

// Work in displayed pixels so the rings stay round on any sheet, and end
// the highlight at their rims to keep the printed characters readable.
function AxisHighlight({feature,width,height}: {feature:PlanFeature; width:number; height:number}) {
  const project = (p:Point) => ({x:p.x*width/100,y:p.y*height/100});
  const points = (axisPair(feature) ?? [feature]).map(project);
  const tip = axisTip(feature);
  const a = points[0], b = tip ? project(tip) : points[1];
  const r = 9 + Math.max(width,height)*.0085;
  const length = b ? Math.hypot(b.x-a.x,b.y-a.y) : 0;
  const inset = length ? r/length : 0;
  return <svg className={styles.axisOverlay} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
    {b && length>points.length*r && <line x1={a.x+(b.x-a.x)*inset} y1={a.y+(b.y-a.y)*inset}
      x2={tip ? b.x : b.x+(a.x-b.x)*inset} y2={tip ? b.y : b.y+(a.y-b.y)*inset} />}
    {points.map((point,index) => <circle key={index} cx={point.x} cy={point.y} r={r}/>)}
  </svg>;
}

function Drawing({ trialMark, preview, onDecodeError, title, zoom, marker, caption, items, current, reviewPin, focusPin, labels, locked, feature, connections, axisEnd, place, placeLabel }: {
  trialMark?: InkMark;
  reviewPin?: PlanPin;
  axisEnd?: 0|1;
  connections?: Adjacent[];
  feature?: PlanFeature; place?: (point:Point) => void; placeLabel?:string;
  onDecodeError:()=>void; preview: PlanFrame; title: string; zoom: number; marker: Result['marker']; caption: string;
  items: PlanPin[]; current?: PlanPin; focusPin(pin: PlanPin): void; labels: ReturnType<typeof pinLabels>; locked: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [dimensions, setDimensions] = useState<{width:number;height:number;frameWidth:number;frameHeight:number}>();
  const previous = useRef<{zoom:number; dimensions?:typeof dimensions} | null>(null);
  const placing = !!place;
  const axis = feature?.axis && feature.kind==='symbol' && !reviewPin ? feature : undefined;
  const pair = axisPair(axis);
  const focus = pair && axisEnd!==undefined ? pair[axisEnd] : feature;
  const range = reviewPin ? pinRange(reviewPin) : 0;
  const size = pinSize((dimensions?.width ?? 0)*zoom, (dimensions?.height ?? 0)*zoom, zoom > 1);
  useLayoutEffect(() => {
    const area = box.current!;
    const img = image.current!;
    const fit = () => {
      if (!img.naturalWidth || !area.clientWidth || !area.clientHeight) return;
      const frameWidth=area.clientWidth,frameHeight=area.clientHeight;
      const scale = Math.min(frameWidth/img.naturalWidth, frameHeight/img.naturalHeight);
      const width=Math.floor(scale*img.naturalWidth), height=Math.floor(scale*img.naturalHeight);
      // Initial fit, load and ResizeObserver can report the same box. Keep
      // it stable so a browser notification does not repaint every pin.
      setDimensions(old => old && old.width===width && old.height===height &&
        old.frameWidth===frameWidth && old.frameHeight===frameHeight
        ? old : {width,height,frameWidth,frameHeight});
    };
    const observer = new ResizeObserver(fit);
    observer.observe(area);
    img.addEventListener('load',fit);
    fit();
    return () => { observer.disconnect(); img.removeEventListener('load',fit); };
  },[preview]);
  useLayoutEffect(() => {
    const area = box.current!;
    // Keep a zoomed page still while placing consecutive vertices.
    if (placing && previous.current?.zoom === zoom && previous.current.dimensions === dimensions) return;
    previous.current = {zoom, dimensions};
    // Measure the actual image, not its scrollable container or labels.
    const target = reviewPin ?? current ?? focus ?? marker;
    const img = image.current!.getBoundingClientRect(), frame = area.getBoundingClientRect();
    area.scrollLeft += img.left - frame.left + img.width * (target?.x ?? 50)/100 - area.clientWidth/2;
    area.scrollTop += img.top - frame.top + img.height * (target?.y ?? 50)/100 - area.clientHeight/2;
  },[dimensions,zoom,marker,current,reviewPin,focus?.x,focus?.y,placing]);
  return <div ref={box} className={styles.viewport} role="region" aria-label={title} tabIndex={zoom > 1 ? 0 : -1}>
    <div className={styles.page} style={dimensions ? {width: dimensions.width * zoom, height: dimensions.height * zoom,
      // Allow centring even a pin at the edge, without moving the image overlays.
      margin: (reviewPin || axis) && zoom > 1 ? dimensions.frameHeight/2+'px '+dimensions.frameWidth/2+'px' : undefined,
    } : {visibility:'hidden'}}>
      {/* The temporary data URL is already a downscaled, authorized JPEG. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={image} src={preview.image} alt={title} onError={onDecodeError}/>
      {!!feature?.polygon?.length && <svg className={styles.contour} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <polyline vectorEffect="non-scaling-stroke" strokeWidth="3" stroke={reviewPin ? '#c95b04' : '#0851ba'} strokeLinejoin="round"
          points={[...feature.polygon,...(feature.kind === 'room' ? [feature.polygon[0]] : [])].map(p => p.x+','+p.y).join(' ')}
          fill={feature.kind === 'room' ? reviewPin ? '#ff980033' : '#1f7bd630' : 'none'}/>
      </svg>}
      {!!connections?.length && <svg className={styles.contour} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        {distinctLegs(connections).map(({item,link,via})=><g key={item.id}>
          {via?.map((leg,index)=><polyline key={index} vectorEffect="non-scaling-stroke" strokeWidth="2.5"
            stroke="#007566" strokeLinejoin="round" fill="none" points={leg.map(p=>p.x+','+p.y).join(' ')}/>)}
          {item.polygon && <polyline vectorEffect="non-scaling-stroke" strokeWidth="2.5" stroke="#007566" strokeLinejoin="round"
            points={item.polygon.map(p=>p.x+','+p.y).join(' ')} fill="none"/>}
          {link.path.length>1 ? <polyline vectorEffect="non-scaling-stroke" strokeWidth="3" stroke="#a34508" strokeLinejoin="round"
            points={link.path.map(p=>p.x+','+p.y).join(' ')} fill="none"/> :
            <circle cx={link.path[0].x} cy={link.path[0].y} r={.18} fill="none" stroke="#a34508" strokeWidth="3" vectorEffect="non-scaling-stroke"/>}
        </g>)}
      </svg>}
      {reviewPin && <>
        <svg className={styles.contour} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <rect x={reviewPin.x-range} y={reviewPin.y-range} width={range*2} height={range*2}
            fill="#005fd726" stroke="#0056bf" strokeWidth="2" vectorEffect="non-scaling-stroke"/>
        </svg>
        <span className={styles.reviewPin} role="img" aria-label={labels.label(reviewPin)}
          style={{left:reviewPin.x+'%',top:reviewPin.y+'%'}}>
          <b data-below={feature ? feature.y < reviewPin.y : reviewPin.y < 10}>#{reviewPin.number}</b>
        </span>
      </>}
      {axis && dimensions && <AxisHighlight feature={axis} width={dimensions.width*zoom} height={dimensions.height*zoom}/>}
      {trialMark && <>
        <svg className={styles.contour} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <line x1={trialMark.x} y1={trialMark.y} x2={trialMark.target.x} y2={trialMark.target.y}
            stroke="#a34508" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" strokeWidth="1.5"/>
        </svg>
        <span className={styles.target} data-outline="true" aria-hidden="true"
          style={{left:trialMark.x+'%',top:trialMark.y+'%',width:32,height:32,border:'2px solid #a34508',background:'transparent'}}/>
      </>}
      {feature && !axis && !reviewPin && (!trialMark || feature.x!==trialMark.x || feature.y!==trialMark.y) && <span className={styles.target} data-outline={feature.kind==='room' && !!feature.polygon?.length} style={{left:feature.x+'%',top:feature.y+'%'}} aria-hidden="true"/>}
      {place && <button className={styles.place} type="button" aria-label={placeLabel} disabled={locked}
        onClick={event => {
          const imageBox = image.current!.getBoundingClientRect();
          const point = event.detail ? pagePosition(imageBox,event.clientX,event.clientY) : {x:feature?.x ?? 50,y:feature?.y ?? 50};
          if (point) place(point);
        }}
        onKeyDown={event => {
          if (!['ArrowLeft','ArrowUp','ArrowRight','ArrowDown'].includes(event.key)) return;
          event.preventDefault();
          const step = event.shiftKey ? 1 : .1;
          const dx = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0;
          const dy = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0;
          place({x:(feature?.x ?? 50)+dx,y:(feature?.y ?? 50)+dy});
        }}/>}
      {items.map(pin => <button key={pin.number} type="button" className={styles.issue}
        aria-label={labels.label(pin)} title={labels.label(pin)} aria-pressed={current?.number === pin.number}
        disabled={locked || !!place} data-closed={pin.status === 'closed'} onClick={() => focusPin(pin)}
        style={{left:pin.x + '%', top:pin.y + '%', minHeight:size, minWidth:size, fontSize: Math.min(14,Math.round(size/2)+1)}}>{pin.number}</button>)}
      {marker && <span className={styles.pin} data-highlight={highlightsPin(marker,items)}
        style={{left: marker.x + '%', top: marker.y + '%'}}>
        <b data-below={marker.y < 42} data-side={marker.x < 30 ? 'right' : marker.x > 70 ? 'left' : ''}>{caption}</b>
      </span>}
    </div>
  </div>;
}

export default function PlanReader({ userId, projectId, lang, catalog, form, patch, busy, perform,
  cancel, error, setError, onSource, onDenied, onBudget, loadingCatalog, catalogError, retryCatalog, onCatalog, currentPage, currentPdf, onAuthorized }: Props) {
  const t = translate(lang);
  const page = Number(form.page);
  const planId = form.choice;
  const [count, setCount] = useState(0);
  const [interim, setInterim] = useState<PlanFrame>();
  const [asset,setAsset] = useState<string>();
  const [initial,setInitial] = useState<InitialReviews>();
  const [loaded, setLoaded] = useState<PlanPreview>();
  const [failure, setFailure] = useState<Label>();
  const [reload, setReload] = useState(0);
  const documentRef = useRef<PlanDocument | null>(null);
  const [trial, setTrial] = useState<{read:PlanDocument;page:number;assetId:string}>();
  const trialButton = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [hidden, setHidden] = useState(false);
  const [selected, setSelected] = useState<number>();
  const [listening, setListening] = useState(false);
  const transcript = useRef('');
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const outputRef = useRef<HTMLDivElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const preview = loaded?.page === page ? loaded : undefined;
  const frame = preview ?? (interim?.page===page ? interim : undefined);
  const layer = useMemo(() => pinsForPage(frame,page,count), [frame,page,count]);
  const labels = pinLabels(lang);
  const words = planLabels(lang);
  const [mode,setMode] = useState<'questions'|'explore'|'axes'|'compare'|'rooms'>('questions');
  const [axisEnd,setAxisEnd] = useState<0|1>();
  const [reviewNumber,setReviewNumber] = useState<number>();
  const [roomId,setRoomId] = useState('');
  const [target,setTarget] = useState<PlanFeature>();
  const [draft,setDraft] = useState<DraftFeature>();
  const scope = useMemo(() => asset && count>=page && page>=1 ? {planId,projectId,page,assetId:asset,lang} : undefined, [asset,count,planId,projectId,page,lang]);
  const request = useMemo(() => withInitialReviews(userId,initial,requestPlanMemory(userId)),[userId,initial]);
  const tools = usePlanTools(scope,preview?.analysis,layer.items,request,React);
  const view = useMemo(() => planFeatureView([...tools.features,...(tools.suggestions ?? [])]),
    [tools.features,tools.suggestions]);
  const choosingComparison = mode === 'compare';
  useEffect(() => {
    if (!choosingComparison) return;
    const turn = beginReaderTurn();
    turn.ready();
    return turn.close;
  }, [choosingComparison]);
  const inspecting = mode !== 'questions';
  const alternatives = useMemo(() => catalog.plans.filter(item => item.id !== planId),[catalog.plans,planId]);
  const reviewing = mode === 'rooms';
  const row = reviewing ? tools.pinRooms?.find(item => item.pin.number === reviewNumber) : undefined;
  const selectedRoom = row?.candidates.find(room => room.id === roomId);
  const roomPreview = selectedRoom ?? row?.room ?? row?.suggested ?? row?.candidates[0] ?? row?.sector;
  const picked = mode==='explore' || mode==='axes' ? target && (
    view.main.find(f=>f.id===target.id) ?? view.axes.find(f=>f.id===target.id ||
      (target.axis && axisKey(f.label)===axisKey(target.label) && axisPair(f)?.some(p=>p.x===target.x && p.y===target.y)))
  ) : undefined;
  const feature = reviewing ? roomPreview :
    draft ? (draft.placed || draft.feature.polygon?.length ? draft.feature : undefined) :
    mode==='explore' || mode==='axes' ? picked : target;
  function focusAxis(end?:0|1) {
    setSelected(undefined);
    setAxisEnd(end);
    setZoom(end===undefined ? 1 : 4);
  }
  const showFeature = useCallback((value?:PlanFeature) => {
    setSelected(undefined);
    setAxisEnd(undefined);
    setTarget(value);
    setZoom(!value || axisPair(value) || axisTip(value) || (value.axis && axisPair(picked)) ? 1 : 2);
    if (outputRef.current) outputRef.current.scrollTop = 0;
  },[picked]);
  function navigate(next:typeof mode) {
    setMode(next);
    setReviewNumber(undefined);
    setRoomId('');
    setDraft(undefined);
    showFeature();
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }
  function pickIssue(number?:number) {
    setReviewNumber(number);
    setRoomId('');
    setZoom(number === undefined ? 1 : 4);
    if (outputRef.current) {
      outputRef.current.scrollTop = 0;
      outputRef.current.focus({preventScroll:true});
    }
  }
  function back() {
    if (reviewing && reviewNumber !== undefined) pickIssue();
    else navigate(reviewing ? 'explore' : 'questions');
  }
  const current = layer.items.find(pin => pin.number === selected);
  const note = [layer.closed && labels.closed(layer.closed), layer.partial && labels.partial, layer.unpaged && labels.unpaged].filter(Boolean).join(' ');
  const answer = preview && form.planAnswer?.assetId === preview.assetId && form.planAnswer.page === page
    ? form.planAnswer : undefined;
  const proposed = answer?.result.marker;
  const marker = proposed && [proposed.x,proposed.y].every(n => Number.isFinite(n) && n >= 0 && n <= 100) ? proposed : undefined;
  const allowed = canRun('plan', catalog);
  const locked = busy || listening || (tools.busy && tools.ready);
  const ready = preview && !locked && allowed;
  const tooLong = form.question.trim().length > 4000;

  // The dialog remounts on changes of user, site, plan or language. Keep the
  // downloaded bytes scoped to it, and cancel a render if the page changes.
  useEffect(() => {
    const control = new AbortController();
    const turn = beginReaderTurn();
    const timeout = setTimeout(() => control.abort(), 210000);
    let active = true;
    const load = async () => {
      try {
        const image=currentPage?.(page);
        if (image && (image.startsWith('data:image/jpeg;base64,/9j/') || image.startsWith('blob:'+location.origin+'/'))) {
          setInterim({page,image});
        }
      } catch { /* a discarded canvas must not stop loading */ }
      try {
        const {signal} = control;
        const read = documentRef.current || await loadPlanDocument(userId,{task:'plan',planId,projectId,lang,page},signal,
          onCatalog ? data => { if (active && !signal.aborted) onCatalog(data); } : undefined,
          (assetId,pins,reviews) => {
            if (!active || signal.aborted) return;
            onAuthorized?.();
            setInitial(() => reviews);
            setAsset(assetId);
            setInterim(old=>old?.page===page ? {...old,...pins} : old);
          }, currentPdf);
        signal.throwIfAborted();
        documentRef.current = read;
        const item = await read(page, signal, n => { if (active && n <= 9999) setCount(n); },
          next => { if (active && !signal.aborted) setInterim(next); });
        signal.throwIfAborted();
        if (active) { turn.ready(); setInterim(undefined); setLoaded(item); }
      } catch (reason) {
        if (!active) return;
        turn.close();
        const code = control.signal.aborted ? 'TIMEOUT' : errorLabel(reason);
        if (code === 'SESSION' || code === 'FORBIDDEN') { recentPages.clear(); onDenied(code); }
        else setFailure(code);
      } finally { clearTimeout(timeout); }
    };
    // Let Strict Mode dispose a duplicate mount without delaying the
    // authorized request behind the next timer or a background refresh.
    queueMicrotask(() => { if (active) void load(); });
    return () => { active = false; turn.close(); clearTimeout(timeout); control.abort(); };
    // Parent callbacks are recreated when typing. They must not restart the PDF worker.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [page,planId,userId,projectId,lang,reload]);

  useLayoutEffect(() => {
    const area = inputRef.current;
    if (!area) return;
    area.style.height = 'auto';
    area.style.height = area.scrollHeight + 2 + 'px';
  }, [form.question,expanded,busy]);

  function changePage(next: number) {
    setTrial(undefined);
    navigate('questions');
    setSelected(undefined);
    setLoaded(undefined);
    setInterim(undefined);
    setFailure(undefined);
    setError();
    setZoom(1);
    patch({page:String(next), planAnswer:undefined});
  }
  function toggleExpanded(next: boolean, scale = 1, issue?: PlanPin) {
    setSelected(issue?.number);
    setZoom(scale);
    setExpanded(next);
    requestAnimationFrame(() => {
      if (bodyRef.current) bodyRef.current.scrollTop = 0;
      expandRef.current?.focus({preventScroll:true});
    });
  }
  function focusPin(pin: PlanPin) {
    if (locked) return;
    setHidden(false);
    toggleExpanded(true, 4, pin);
  }
  function ask(question: string, custom = false) {
    if (!preview || !ready || !question.trim()) return;
    const input = makeInput('plan',{...form,question},projectId,lang,catalog);
    if (!input || !input.question) return;
    const submitted = input.question;
    if (!window.confirm(t('planConfirm') + '\n' + words.consent + '\n\n' + t('page') + ' ' + page + ' · ' + submitted)) return;
    if (expanded) toggleExpanded(false);
    navigate('questions');
    inputRef.current?.blur();
    void perform(async control => {
      const result = await callCopilot<Result>(userId,input,control.signal,undefined,preview);
      control.signal.throwIfAborted();
      if (!result.text?.trim() || !Array.isArray(result.sources)) throw Error('MODEL');
      if (typeof result.remaining === 'number') onBudget(result.remaining);
      patch({planAnswer:{ assetId:preview.assetId,page,question:submitted,result }, ...(custom ? {question:''} : {})});
      requestAnimationFrame(() => {
        if (bodyRef.current) bodyRef.current.scrollTop = 0;
        const output = outputRef.current;
        if (!output) return;
        output.scrollTop = 0;
        output.focus({preventScroll:true});
        if (bodyRef.current?.clientHeight && output.offsetTop > bodyRef.current.clientHeight - 130) {
          output.scrollIntoView({block:'start'});
        }
      });
    });
  }
  const connections=useMemo(()=>draft||current?[]:neighbours(preview?.analysis,tools.features,picked,lang),
    [draft,current,preview,tools.features,picked,lang]);
  const planName = catalog.plans.find(item => item.id === planId)?.label;
  const title = [planName, t('page') + ' ' + page].filter(Boolean).join(' · ');
  if (trial && trial.page===page && trial.assetId===asset && preview?.assetId===asset) {
    return <NetworkTrial {...trial} lang={lang} title={title} onDenied={onDenied}
      onBack={() => {setTrial(undefined); requestAnimationFrame(() => trialButton.current?.focus());}}
      render={(image,focus,links,scale,fail,mark) => <Drawing preview={image} trialMark={mark}
        feature={focus} connections={links} title={title} zoom={scale} onDecodeError={fail}
        marker={undefined} caption="" items={[]} focusPin={() => {}} labels={labels} locked/>}/>;
  }
  return <div className={styles.reader} data-plan-expanded={expanded} data-inspecting={inspecting} onKeyDown={event => {
    if (event.key !== 'Escape') return;
    if (expanded) { event.preventDefault(); toggleExpanded(false, reviewing ? zoom : 1); }
    else if (inspecting) { event.preventDefault(); if (!locked) back(); }
  }}>
    <div className={styles.body} ref={bodyRef}>
      <section className={styles.viewer} aria-label={title} data-layer={!!layer.items.length || !!note}
        data-note={!!note} data-details={!!current}
        data-shift-page={marker && marker.x < 52 && marker.y < 42}
        data-shift-zoom={marker && marker.x > 60 && marker.y > 60}>
        {frame ? <Drawing preview={frame} connections={connections} onDecodeError={()=>{
          if (!preview) { setInterim(undefined); return; }
          recentPages.clear();
          setLoaded(undefined);
          setFailure('INPUT');
        }} title={title} zoom={zoom} marker={inspecting || feature ? undefined : marker}
          feature={current ? undefined : feature} axisEnd={axisEnd} place={draft && !locked ? point => setDraft(moveDraft(draft,point)) : undefined} placeLabel={words.place}
          items={hidden || reviewing ? [] : layer.items} current={current} reviewPin={row?.pin}
          focusPin={focusPin} labels={labels} locked={locked}
          caption={answer?.question === t('planEntry') ? t('planDoor') : t('planPin')}/> :
          failure ? <div className={styles.failure}>
            <p role="alert">{t(failure)}</p>
            <button type="button" onClick={() => {
              documentRef.current = null; setAsset(undefined); setCount(0); setFailure(undefined); setReload(n => n+1);
              if(catalogError) retryCatalog?.();
            }}>{t('retry')}</button>
          </div> : <div role="status">{t(count ? 'readingFile' : 'loadingFile')}</div>}
        {count > 0 && <div className={styles.layerTools}>
        <select className={styles.picker} aria-label={t('page')} value={page}
          disabled={locked || !!draft || (count === 1 && page === 1)} onChange={event => changePage(Number(event.target.value))}>
          {page > count && <option value={page} disabled>{t('page')} {page}</option>}
          {Array.from({ length:count },(_,i) => <option key={i} value={i+1}>{t('page')} {i+1}</option>)}
        </select>
        {!!layer.items.length && !reviewing && <div className={styles.issues}>
          <button type="button" aria-label={hidden ? labels.show : labels.hide} title={hidden ? labels.show : labels.hide}
            aria-pressed={!hidden} disabled={locked} onClick={() => {setSelected(undefined); setHidden(!hidden);}}>
            <Icon name={hidden ? 'hidden' : 'eye'}/>
          </button>
          <select aria-label={labels.list} value={current?.number ?? ''} disabled={locked || !!draft}
            onChange={event => {
              const pin = layer.items.find(item => item.number === Number(event.target.value));
              if (pin) focusPin(pin);
              else setSelected(undefined);
            }}>
            <option value="">{labels.count(layer.items.length)}</option>
            {layer.items.map(pin => <option key={pin.number} value={pin.number}>#{pin.number} · {pin.title} · {labels.status(pin)}</option>)}
          </select>
        </div>}
        {note && <small>{note}</small>}
        </div>}
        {current && <div className={styles.issueDetail}>
          <div aria-live="polite"><strong title={current.title}>#{current.number} · {current.title}</strong>
            <small>{labels.status(current)}</small></div>
          <button type="button" disabled={!ready} onClick={() => ask(labels.question(current.number))}>
            <Icon name="spark"/>{labels.ask}
          </button>
          <button type="button" aria-label={labels.close} onClick={() => setSelected(undefined)}><Icon name="close"/></button>
        </div>}
        {(frame || expanded) && <div className={styles.controls}>
          {(expanded || inspecting) && <>
            <button type="button" aria-label={t('zoomOut')} disabled={zoom <= 1} onClick={() => setZoom(zoom/2)}>−</button>
            <button type="button" title={t('fit')} aria-label={t('fit')} onClick={() => setZoom(1)}>{zoom*100}%</button>
            <button type="button" aria-label={t('zoom')} disabled={zoom >= 8} onClick={() => setZoom(zoom*2)}>+</button>
          </>}
          <button type="button" ref={expandRef} aria-expanded={expanded} disabled={locked}
            aria-label={t(expanded ? 'planShrink':'planExpand')} onClick={() => toggleExpanded(!expanded, inspecting ? zoom : 1)}>
            <Icon name={expanded ? 'shrink':'expand'}/>
          </button>
        </div>}
      </section>
      <div className={styles.panel} ref={outputRef} tabIndex={-1} aria-live={inspecting ? 'off' : 'polite'}>
        {frame && !preview && (failure ? <div className={styles.failure}>
          <p role="alert">{t(failure)}</p>
          <button type="button" onClick={()=>{
            documentRef.current=null; setAsset(undefined); setCount(0); setFailure(undefined); setReload(n=>n+1);
            if(catalogError) retryCatalog?.();
          }}>{t('retry')}</button>
        </div> : <p role="status">{t(count ? 'readingFile' : 'loadingFile')}</p>)}
        {inspecting && preview && scope ? <>
          <div className={styles.toolHeader}>
            <button type="button" disabled={locked} onClick={back}>‹ {t('back')}</button>
            <strong>{reviewing ? words.byRoom : mode === 'compare' ? words.compare : words.elements}</strong>
          </div>
          {mode==='explore' && !draft && !picked && preview.assetId===scope.assetId &&
            <div className={styles.toolbar} style={{marginTop:10}}>
              <button type="button" ref={trialButton} data-network-trial-open="" disabled={locked}
                onClick={() => {
                  const read = documentRef.current;
                  if (read) setTrial({read,page,assetId:preview.assetId});
                }}>{trialTitle(lang)}</button>
            </div>}
          {reviewing ?
            <RoomPanel lang={lang} tools={tools} writable={catalog.canCreate} item={row} preview={roomPreview}
              selected={selectedRoom} pick={pickIssue} choose={setRoomId} changed={() => {
                setRoomId('');
                patch({planAnswer:undefined});
                if (outputRef.current) outputRef.current.scrollTop = 0;
              }}/> : mode === 'explore' || mode === 'axes' ?
            <Explorer connections={connections} lang={lang} tools={tools} writable={catalog.canCreate} pins={layer.items} focusPin={focusPin}
              view={view} startWithAxes={mode==='axes'} axisEnd={axisEnd} focusAxis={focusAxis}
              partial={preview.analysis?.partial} target={picked} show={showFeature} draft={draft} edit={setDraft}
              openRooms={() => navigate('rooms')}
              ask={ready ? ask : undefined} /> :
            <Comparison userId={userId} scope={scope} request={request} alternatives={alternatives} tools={tools}
              partial={preview.analysis?.partial} highlight={showFeature} onDenied={onDenied}
              render={(other,caption,point,scale) => <Drawing preview={other} title={caption} zoom={scale}
                onDecodeError={()=>{ recentPages.clear(); navigate("questions"); setError("INPUT"); }}
                marker={undefined} caption="" items={[]} focusPin={focusPin} labels={labels} locked feature={point}/>}/>}
        </> : <>
        {preview && <div className={styles.toolbar}>
          <button type="button" disabled={locked} onClick={() => navigate('explore')}>
            <Icon name="layers"/>{words.elements} · {view.main.length}
          </button>
          {!!view.axes.length && <button type="button" disabled={locked} onClick={() => navigate('axes')}>
            {words.axes} · {view.axes.length}
          </button>}
          {!!alternatives.length && tools.features.some(f=>!f.axis) && <button type="button" disabled={locked} onClick={() => navigate('compare')}>
            <Icon name="compare"/>{words.compare}
          </button>}
        </div>}
        {answer ? <>
          <h3>{answer.question}</h3>
          <Evidence result={answer.result} lang={lang} disabled={locked} locate={item => {setTarget(item); toggleExpanded(true,4);}}/>
          <ResultCard lang={lang} result={answer.result} task="plan" form={form} patch={patch}
            canExport={catalog.canExport} project={catalog.project}
            onSource={source => { if (!locked) onSource(source); }}
            planTools={marker && <button className={styles.locate} type="button" disabled={locked}
              onClick={() => {setTarget(undefined); toggleExpanded(true, 4);}}><Icon name="zoom"/>{t('planZoom')}</button>}/>
          <button type="button" className={styles.reset} disabled={locked}
            onClick={() => { setTarget(undefined); patch({planAnswer:undefined}); setError(); }}>{t('planPresets')}</button>
        </> : <>
          <button className={styles.explain} type="button" disabled={!ready} onClick={() => ask(t('planExplain'))}>
            <Icon name="spark"/>{t('planExplain')}
          </button>
          <div className={styles.divider}>{t('planOr')}</div>
          <h3>{t('planFind')}</h3>
          {(['planEntry','planDims'] as const).map(key => <button key={key} type="button" className={styles.choice}
            disabled={!ready} onClick={() => ask(t(key))}>
            <Icon name={key === 'planEntry' ? 'door':'ruler'}/><span>{t(key)}</span><Icon name="arrow"/>
          </button>)}
          {layer.items.length > 1 && <button type="button" className={styles.choice} disabled={!ready}
            onClick={() => ask(labels.clusters)}>
            <Icon name="zoom"/><span>{labels.clusters}</span><Icon name="arrow"/>
          </button>}
        </>}
        </>}
      </div>
    </div>
    <footer className={styles.footer}>
      {busy ? <div className={styles.progress} role="status">
        {t('pending')}<button type="button" onClick={cancel}>{t('stop')}</button>
      </div> : <>
        {(error || tooLong || (preview && (catalogError || (!allowed && !loadingCatalog)))) && <div role="alert" className={styles.error}>
          {t(error || (tooLong ? 'shorten' : catalogError || 'restricted'))}
          {catalogError && <button type="button" onClick={retryCatalog}>{t('retry')}</button>}
        </div>}
        <div className={styles.composer}>
          <SpeechButton compact lang={lang} listening={listening} disabled={!allowed && !listening}
            onListening={value => {
              if (value) { transcript.current = form.question; setError(); }
              setListening(value);
            }}
            onText={text => {
              transcript.current = [transcript.current.trimEnd(),text].filter(Boolean).join(' ');
              patch({question:transcript.current});
            }}
            onFailure={() => setError('voiceFallback')} />
          <textarea aria-label={t('question')} ref={inputRef} rows={1}
            placeholder={t(answer ? 'planAgain' : 'planPrompt')} value={form.question} readOnly={listening}
            onChange={e => { patch({question:e.target.value}); setError(); }}
            onKeyDown={e => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault(); ask(form.question,true);
              }
            }}/>
          <button type="button" aria-label={t('summarySend')} className={styles.send}
            disabled={!ready || tooLong || !form.question.trim()} onClick={() => ask(form.question,true)}>
            <Icon name="send"/>
          </button>
        </div>
        <small role="status">{t(listening ? 'summaryListening':'planNotice')}</small>
      </>}
    </footer>
  </div>;
}
