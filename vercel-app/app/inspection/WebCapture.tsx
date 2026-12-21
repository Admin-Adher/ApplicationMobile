'use client';

import { useEffect, useRef, useState } from 'react';
import type { InspectionLanguage, InspectionZone } from '../../lib/inspection-types';
import PlanLocator from './PlanLocator';
import styles from './WebCapture.module.css';

type Point = { x: number; y: number };
type Marker = { at: number; point: Point | null; label: string };
type Clip = { file: Blob; duration: number; url: string };
type Phase = 'locate' | 'opening' | 'camera' | 'record' | 'verify' | 'preview';
type Props = {
  language: InspectionLanguage;
  planUrl: string;
  fileType: string;
  planName: string;
  initialPoint: Point | null;
  aiAvailable: boolean;
  onCancel: () => void;
  onCapture: (value: {
    file: Blob; zones: InspectionZone[]; duration: number; language: InspectionLanguage; allowAI: boolean;
  }) => Promise<void>;
};

const MAX_BYTES = 40 * 1024 * 1024;
const MAX_SECONDS = 90;
const MAX_MARKERS = 20;
const formats = ['video/mp4', 'video/webm', 'video/quicktime'];
const copy = {
  fr: {
    title: 'Inspection vidéo', cancel: 'Annuler', back: 'Retour au plan', first: 'Point de départ',
    help: 'Touchez le plan à l’endroit où vous commencez la visite.',
    camera: 'Ouvrir la caméra', upload: 'Importer une vidéo', limits: '90 s · 40 Mo max. · MP4, MOV ou WebM',
    room: 'Zone ou local (facultatif)', example: 'Ex. couloir du SPA', waiting: 'Autorisez la caméra et le micro…',
    cameraError: 'Caméra ou micro indisponible. Vérifiez les autorisations ou importez une vidéo.',
    formatError: 'Vidéo illisible. Choisissez un fichier MP4, MOV ou WebM compatible avec votre navigateur.',
    tooLong: 'La vidéo dépasse 90 secondes. Choisissez un extrait plus court.',
    tooLarge: 'Le fichier dépasse 40 Mo. Choisissez une vidéo plus légère.',
    record: 'Filmer', stop: 'Arrêter', marker: 'Nouveau repère', markers: 'Repères', remove: 'Retirer ce repère',
    advice: 'Décrivez les défauts à voix haute. À chaque changement de zone, ajoutez un repère.',
    markHint: 'Placez les nouveaux repères sur le plan après l’enregistrement.',
    checking: 'Vérification de la vidéo…', review: 'Vérifier la vidéo', replace: 'Recommencer',
    replaceConfirm: 'Effacer cette vidéo et ses nouveaux repères ?', leaveConfirm: 'Quitter et perdre la vidéo en cours ?',
    locate: 'À placer', locateNext: 'Placer le repère suivant', adjust: 'Appuyez sur le plan pour ajuster ce repère.',
    seek: 'Avancez la vidéo jusqu’au changement de zone, puis ajoutez un repère.',
    output: 'Langue des réserves', manual: 'Préparer les réserves', send: 'Analyser la vidéo', saving: 'Enregistrement…',
    consent: 'J’autorise Cloudflare Workers AI à analyser cette vidéo et le son.',
    offlineAI: 'Analyse IA indisponible. Vous pourrez créer les réserves à partir de la vidéo.',
    privacy: 'La vidéo sera enregistrée dans BuildTrack. Aucune réserve ne sera créée avant votre validation.',
    failed: 'Enregistrement impossible. Gardez cette fenêtre ouverte et réessayez.',
    limit: 'Nombre maximal de repères atteint.', already: 'Un repère existe déjà à cet instant.',
    recording: 'Enregistrement en cours', full: 'Limite atteinte. Vérifiez la fin de la vidéo.',
  },
  en: {
    title: 'Video inspection', cancel: 'Cancel', back: 'Back to plan', first: 'Starting point',
    help: 'Tap the plan where the inspection starts.',
    camera: 'Open camera', upload: 'Import video', limits: '90 s · 40 MB max · MP4, MOV or WebM',
    room: 'Area or room (optional)', example: 'E.g. spa corridor', waiting: 'Allow camera and microphone access…',
    cameraError: 'Camera or microphone unavailable. Check permissions or import a video.',
    formatError: 'Unable to play the video. Choose an MP4, MOV or WebM supported by this browser.',
    tooLong: 'This video is longer than 90 seconds. Choose a shorter clip.',
    tooLarge: 'The file exceeds 40 MB. Choose a smaller video.',
    record: 'Record', stop: 'Stop', marker: 'New pin', markers: 'Pins', remove: 'Remove pin',
    advice: 'Describe the issues aloud. Add a pin whenever you move to another area.',
    markHint: 'Place new pins on the plan after recording.',
    checking: 'Checking video…', review: 'Check the video', replace: 'Start over',
    replaceConfirm: 'Delete this video and its new pins?', leaveConfirm: 'Leave and discard this video?',
    locate: 'Place pin', locateNext: 'Place the next pin', adjust: 'Tap the plan to adjust this pin.',
    seek: 'Seek to the change of area in the video, then add a pin.',
    output: 'Issue language', manual: 'Prepare issues', send: 'Analyze video', saving: 'Saving…',
    consent: 'I allow Cloudflare Workers AI to analyze this video and its audio.',
    offlineAI: 'AI analysis unavailable. You can create issues manually from this video.',
    privacy: 'BuildTrack will save the video. No issues will be created before your approval.',
    failed: 'Could not save the video. Keep this window open and try again.',
    limit: 'Maximum number of pins reached.', already: 'There is already a pin at this time.',
    recording: 'Recording', full: 'Limit reached. Check the end of the video.',
  },
  es: {
    title: 'Inspección en vídeo', cancel: 'Cancelar', back: 'Volver al plano', first: 'Punto de partida',
    help: 'Toque el plano donde empieza la visita.',
    camera: 'Abrir cámara', upload: 'Importar vídeo', limits: '90 s · 40 MB máx. · MP4, MOV o WebM',
    room: 'Zona o local (opcional)', example: 'Ej. pasillo del spa', waiting: 'Permita el acceso a la cámara y al micrófono…',
    cameraError: 'Cámara o micrófono no disponible. Revise los permisos o importe un vídeo.',
    formatError: 'No se puede reproducir el vídeo. Elija un MP4, MOV o WebM compatible con el navegador.',
    tooLong: 'El vídeo dura más de 90 segundos. Elija un fragmento más corto.',
    tooLarge: 'El archivo supera los 40 MB. Elija un vídeo más ligero.',
    record: 'Grabar', stop: 'Detener', marker: 'Nuevo marcador', markers: 'Marcadores', remove: 'Quitar marcador',
    advice: 'Describa los defectos en voz alta. Añada un marcador al cambiar de zona.',
    markHint: 'Ubique los nuevos marcadores en el plano al terminar de grabar.',
    checking: 'Comprobando el vídeo…', review: 'Revisar el vídeo', replace: 'Empezar de nuevo',
    replaceConfirm: '¿Borrar este vídeo y sus nuevos marcadores?', leaveConfirm: '¿Salir y descartar el vídeo?',
    locate: 'Por ubicar', locateNext: 'Ubicar el siguiente marcador', adjust: 'Toque el plano para ajustar este marcador.',
    seek: 'Avance el vídeo hasta el cambio de zona y añada un marcador.',
    output: 'Idioma de las incidencias', manual: 'Preparar incidencias', send: 'Analizar vídeo', saving: 'Guardando…',
    consent: 'Autorizo a Cloudflare Workers AI a analizar este vídeo y el audio.',
    offlineAI: 'Análisis IA no disponible. Puede crear las incidencias manualmente a partir del vídeo.',
    privacy: 'El vídeo se guardará en BuildTrack. Las incidencias se crearán cuando las valide.',
    failed: 'No se pudo guardar el vídeo. Mantenga esta ventana abierta y vuelva a intentarlo.',
    limit: 'Se alcanzó el máximo de marcadores.', already: 'Ya hay un marcador en este momento.',
    recording: 'Grabando', full: 'Límite alcanzado. Compruebe el final del vídeo.',
  },
};

function clock(seconds: number) {
  return [Math.floor(seconds / 60), Math.floor(seconds % 60)].map(n => String(n).padStart(2, '0')).join(':');
}

function stopTracks(stream: MediaStream | null) {
  stream?.getTracks().forEach(track => track.stop());
}

function normalizedFile(source: Blob) {
  const format = source.type.toLowerCase().split(';')[0].trim();
  const fallback = source instanceof File && (!format || format === 'application/octet-stream')
    ? ({ mp4: formats[0], webm: formats[1], mov: formats[2] } as Record<string, string>)[source.name.split('.').pop()!.toLowerCase()]
    : '';
  const type = fallback || format;
  if (!formats.includes(type) || !source.size) return null;
  return type === source.type ? source : source.slice(0, source.size, type);
}

// Recorder WebM files can report Infinity until the decoder has reached the last frame.
// Probe the actual clip locally and reject unknown durations, even for imported files.
function durationOf(url: string, signal: AbortSignal): Promise<number> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  return new Promise((resolve, reject) => {
    const finish = (seconds = 0) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', failed);
      video.onerror = video.onloadeddata = video.onseeked = null;
      video.removeAttribute('src');
      video.load();
      if (Number.isFinite(seconds) && seconds > 0) resolve(seconds);
      else reject(new Error('video_metadata'));
    };
    const failed = () => finish();
    const timer = window.setTimeout(failed, 15_000);
    video.onloadeddata = () => {
      if (!video.videoWidth || !video.videoHeight) return failed();
      if (Number.isFinite(video.duration)) return finish(video.duration);
      video.onseeked = () => finish(video.duration);
      try { video.currentTime = MAX_SECONDS + 1; } catch { failed(); }
    };
    video.onerror = failed;
    signal.addEventListener('abort', failed, { once: true });
    video.src = url;
  });
}

export default function WebCapture({ language, planUrl, fileType, planName, initialPoint, aiAvailable, onCancel, onCapture }: Props) {
  const t = copy[language];
  const [phase, setPhase] = useState<Phase>('locate');
  const [markers, setMarkers] = useState<Marker[]>([{ at: 0, point: initialPoint, label: '' }]);
  const [activeAt, setActiveAt] = useState(0);
  const [clip, setClip] = useState<Clip | null>(null);
  const [elapsed, setElapsed] = useState(0);
  const [allowAI, setAllowAI] = useState(false);
  const [output, setOutput] = useState(language);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [limit, setLimit] = useState(false);
  const stream = useRef<MediaStream | null>(null);
  const live = useRef<HTMLVideoElement>(null);
  const mapping = useRef<HTMLDivElement>(null);
  const playback = useRef<HTMLVideoElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const recorder = useRef<MediaRecorder | null>(null);
  const started = useRef(0);
  const interval = useRef(0);
  const generation = useRef(0);
  const probe = useRef<AbortController | null>(null);
  const active = markers.find(m => m.at === activeAt) ?? markers[0];
  const missing = markers.find(m => m.point === null);
  const recording = phase === 'record';
  const camera = phase === 'camera' || recording;

  function releaseCamera() {
    generation.current++;
    window.clearInterval(interval.current);
    const rec = recorder.current;
    recorder.current = null;
    if (rec && rec.state !== 'inactive') rec.stop();
    stopTracks(stream.current);
    stream.current = null;
    if (live.current) live.current.srcObject = null;
  }

  useEffect(() => () => {
    releaseCamera();
    probe.current?.abort();
  }, []);

  useEffect(() => {
    if (!clip) return;
    return () => URL.revokeObjectURL(clip.url);
  }, [clip]);

  useEffect(() => {
    if (camera && live.current && stream.current) live.current.srcObject = stream.current;
  }, [camera]);

  useEffect(() => {
    if (!camera) return;
    const hide = () => {
      if (!document.hidden) return;
      if (recorder.current?.state === 'recording') recorder.current.stop();
      else if (!recorder.current) { releaseCamera(); setPhase('locate'); }
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [camera]);

  useEffect(() => {
    if (!recording && !clip && phase !== 'verify') return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = true; };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [recording, clip, phase]);

  function back() {
    releaseCamera();
    probe.current?.abort();
    setClip(null);
    setPhase('locate');
    setMarkers(current => current.slice(0, 1));
    setActiveAt(0);
    setAllowAI(false);
    setLimit(false);
    setError('');
  }

  async function inspect(source: Blob) {
    releaseCamera();
    setError('');
    const file = normalizedFile(source);
    if (!file || file.size > MAX_BYTES) {
      back();
      setError(!file ? t.formatError : t.tooLarge);
      return;
    }
    const controller = new AbortController();
    probe.current = controller;
    setPhase('verify');
    const url = URL.createObjectURL(file);
    try {
      const duration = await durationOf(url, controller.signal);
      if (controller.signal.aborted) { URL.revokeObjectURL(url); return; }
      if (duration > MAX_SECONDS) {
        URL.revokeObjectURL(url);
        back();
        setError(t.tooLong);
        return;
      }
      setClip({ file, duration, url });
      setMarkers(current => current.filter(m => m.at < duration));
      setActiveAt(0);
      setPhase('preview');
    } catch {
      URL.revokeObjectURL(url);
      if (!controller.signal.aborted) { back(); setError(t.formatError); }
    }
  }

  async function openCamera() {
    if (!markers[0].point) return;
    setError('');
    setElapsed(0);
    setPhase('opening');
    const request = ++generation.current;
    try {
      if (typeof MediaRecorder === 'undefined') throw new Error('no_recorder');
      const opened = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: true,
      });
      if (generation.current !== request || document.hidden) {
        stopTracks(opened);
        if (generation.current === request) setPhase('locate');
        return;
      }
      stream.current = opened;
      for (const track of opened.getTracks()) {
        track.onended = () => {
          if (generation.current !== request) return;
          if (recorder.current?.state === 'recording') recorder.current.stop();
          else if (!recorder.current) { back(); setError(t.cameraError); }
        };
      }
      setPhase('camera');
    } catch {
      if (generation.current === request) { back(); setError(t.cameraError); }
    }
  }

  function record() {
    if (!stream.current || recorder.current) return;
    const request = generation.current;
    try {
      const mimeType = ['video/mp4;codecs=avc1.42E01E,mp4a.40.2', 'video/webm;codecs=vp8,opus', 'video/mp4', 'video/webm']
        .find(type => MediaRecorder.isTypeSupported(type));
      const rec = new MediaRecorder(stream.current, { mimeType, videoBitsPerSecond: 2_000_000, audioBitsPerSecond: 96_000 });
      const chunks: Blob[] = [];
      let bytes = 0;
      rec.ondataavailable = ({ data }) => {
        if (generation.current !== request || !data.size) return;
        chunks.push(data);
        bytes += data.size;
        if (bytes >= MAX_BYTES - 2 * 1024 * 1024 && rec.state === 'recording') {
          setLimit(true);
          rec.stop();
        }
      };
      rec.onerror = () => {
        if (generation.current === request) { back(); setError(t.cameraError); }
      };
      rec.onstop = () => {
        if (generation.current !== request) return;
        void inspect(new Blob(chunks, { type: rec.mimeType || chunks[0]?.type || mimeType }));
      };
      recorder.current = rec;
      started.current = performance.now();
      rec.start(500);
      setElapsed(0);
      setPhase('record');
      interval.current = window.setInterval(() => {
        const seconds = (performance.now() - started.current) / 1000;
        setElapsed(Math.floor(seconds));
        if (seconds >= MAX_SECONDS - 0.5 && rec.state === 'recording') {
          setLimit(true);
          rec.stop();
        }
      }, 200);
    } catch { back(); setError(t.cameraError); }
  }

  function selectMarker(at: number) {
    setError('');
    setActiveAt(at);
    const video = playback.current;
    if (video) {
      video.pause();
      video.currentTime = at;
      window.requestAnimationFrame(() => {
        mapping.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
        if (window.matchMedia('(max-width: 760px)').matches) {
          mapping.current?.scrollIntoView({ block: 'start' });
        }
      });
    }
  }

  function addMarker() {
    const time = recording ? (performance.now() - started.current) / 1000 : playback.current?.currentTime ?? 0;
    const at = Math.floor(Math.min(time, (clip?.duration ?? MAX_SECONDS) - 0.05) * 100) / 100;
    if (markers.length >= MAX_MARKERS) { setError(t.limit); return; }
    if (!Number.isFinite(at) || at < 0 || markers.some(m => Math.abs(m.at - at) < 0.1)) { setError(t.already); return; }
    setMarkers(current => [...current, { at, point: null, label: '' }].sort((a, b) => a.at - b.at));
    selectMarker(at);
  }

  function editMarker(change: Partial<Pick<Marker, 'label' | 'point'>>) {
    setError('');
    setMarkers(current => current.map(m => m.at === active.at ? { ...m, ...change } : m));
  }

  async function submit() {
    if (!clip || missing || saving) return;
    playback.current?.pause();
    setSaving(true);
    setError('');
    try {
      await onCapture({
        file: clip.file, duration: clip.duration, language: output, allowAI: aiAvailable && allowAI,
        zones: markers.map(m => ({ at: m.at, x: m.point!.x, y: m.point!.y, label: m.label.trim() })),
      });
    } catch { setError(t.failed); }
    finally { setSaving(false); }
  }

  const locator = <>
    <PlanLocator
      language={language} planUrl={planUrl} fileType={fileType}
      value={active.point} onChange={point => editMarker({ point })} readOnly={saving}
      label={active.point ? t.adjust : phase === 'locate' ? t.help : t.locate}
    />
    <label className={styles.label}>
      {t.room}
      <input value={active.label} maxLength={100} disabled={saving} placeholder={t.example}
        onChange={event => editMarker({ label: event.target.value })} />
    </label>
  </>;

  return (
    <section className={styles.capture} aria-label={t.title}>
      <header className={styles.head}>
        <div>
          <h2>{t.title}</h2>
          <p title={planName}>{planName}</p>
        </div>
        <button type="button" className={styles.lite} disabled={saving} onClick={() => {
          if ((clip || recording || phase === 'verify') && !window.confirm(t.leaveConfirm)) return;
          back(); onCancel();
        }}>{t.cancel}</button>
      </header>

      <div key={camera ? 'camera' : phase} className={styles.body}>
        {phase === 'locate' && (
          <div className={styles.start}>
            <h3>{t.first}</h3>
            {locator}
            <p className={styles.dim}>{t.limits}</p>
          </div>
        )}
        {(phase === 'opening' || phase === 'verify') &&
          <p className={styles.waiting} role="status">{phase === 'opening' ? t.waiting : t.checking}</p>}
        {camera && (
          <div className={styles.camera}>
            <video ref={live} autoPlay muted playsInline aria-label={t.camera} />
            <p className={styles.counter} role="timer" aria-label={recording ? t.recording : t.camera} data-live={recording}>
              {clock(elapsed)} / 01:30
            </p>
            <p>{recording ? t.markHint : t.advice}</p>
            {recording && <strong aria-live="polite">{t.markers} · {markers.length}</strong>}
          </div>
        )}
        {clip && phase === 'preview' && (
          <div className={styles.review}>
            <div className={styles.clip}>
              <h3>{t.review} <span>{clock(clip.duration)}</span></h3>
              <video controls playsInline preload="auto" ref={playback} src={clip.url} aria-label={t.review} />
              {limit && <p role="status">{t.full}</p>}
              <button type="button" className={styles.secondary} disabled={saving} onClick={addMarker}>+ {t.marker}</button>
              <p className={styles.dim}>{t.seek}</p>
            </div>
            <div ref={mapping} className={styles.mapping}>
              <h3>{t.markers} <span>{markers.length}</span></h3>
              <div className={styles.markers}>
                {markers.map((m, i) => <button key={m.at} type="button" aria-pressed={active.at === m.at}
                  disabled={saving} data-missing={!m.point} onClick={() => selectMarker(m.at)}>
                  {i + 1} · {clock(m.at)}{!m.point ? ' · ' + t.locate : ''}
                </button>)}
              </div>
              {locator}
              {active.at > 0 && <button type="button" className={styles.remove} disabled={saving} onClick={() => {
                setMarkers(current => current.filter(m => m.at !== active.at)); selectMarker(0);
              }}>{t.remove}</button>}
            </div>
            <div className={styles.options}>
              <label className={styles.label}>
                {t.output}
                <select disabled={saving} value={output} onChange={e => setOutput(e.target.value as InspectionLanguage)}>
                  <option value="fr">Français</option><option value="es">Español</option><option value="en">English</option>
                </select>
              </label>
              <div>
                {!aiAvailable && <p>{t.offlineAI}</p>}
                <p className={styles.dim}>{t.privacy}</p>
              </div>
            </div>
          </div>
        )}
      </div>
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <footer className={styles.bar}>
        {phase === 'preview' && aiAvailable && !missing && (
          <label className={styles.consent}>
            <input type="checkbox" checked={allowAI} disabled={saving} onChange={e => setAllowAI(e.target.checked)} />
            {t.consent}
          </label>
        )}
        {phase === 'locate' && <>
          <input ref={input} hidden type="file" accept="video/mp4,video/webm,video/quicktime,.mov,.webm,.mp4"
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void inspect(file);
            }} />
          <button type="button" className={styles.secondary} onClick={() => input.current?.click()} disabled={!active.point}>{t.upload}</button>
          <button type="button" className={styles.primary} onClick={() => void openCamera()} disabled={!active.point}>
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="2" y="5" width="13" height="14" rx="3"/><path d="m15 10 7-4v12l-7-4Z"/>
            </svg>{t.camera}
          </button>
        </>}
        {(phase === 'opening' || phase === 'camera') &&
          <button type="button" className={styles.lite} onClick={back}>{t.back}</button>}
        {phase === 'camera' &&
          <button type="button" className={styles.record} onClick={record}>{t.record}</button>}
        {recording && <>
          <button type="button" className={styles.secondary} onClick={addMarker}>+ {t.marker}</button>
          <button type="button" className={styles.stop} onClick={() => {
            if (recorder.current?.state === 'recording') recorder.current.stop();
          }}>{t.stop}</button>
        </>}
        {phase === 'preview' && <>
          <button type="button" className={styles.lite} disabled={saving} onClick={() => {
            if (window.confirm(t.replaceConfirm)) back();
          }}>{t.replace}</button>
          {missing
            ? <button type="button" className={styles.primary} onClick={() => selectMarker(missing.at)}>{t.locateNext}</button>
            : <button type="button" className={styles.primary} disabled={saving} onClick={() => void submit()}>
              {saving ? t.saving : aiAvailable && allowAI ? t.send : t.manual}
            </button>}
        </>}
      </footer>
    </section>
  );
}
