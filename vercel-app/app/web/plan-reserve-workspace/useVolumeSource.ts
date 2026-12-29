'use client';

import { useEffect, useMemo, useState } from 'react';
import { supabaseBrowser } from '../../../lib/supabase-browser';
import type { Lang } from '../../../../lib/copilot/contracts';
import {
  acceptsSource, adjacentSheets, combineLevels, sheetGeometry, visibleLevel,
  type SheetGeometry, type VolumeInput, type VolumeSheet,
} from './volume-source';

type Ticket = VolumeSheet & { userId:string; lang:Lang; pilotUrl?:string; page:number };
type Receipt = { ticket:Ticket; result?:SheetGeometry; error?:string };

async function sessionFor(owner: string, signal: AbortSignal) {
  const { data:{session}, error } = await supabaseBrowser.auth.getSession();
  signal.throwIfAborted();
  if (error || !session?.access_token || session.user.id !== owner || session.user.is_anonymous) throw Error('SESSION');
  return session;
}

export async function readVolumeSheet(ticket:Ticket, signal:AbortSignal):Promise<SheetGeometry> {
  const { userId, projectId, planId, page, lang, pilotUrl } = ticket;
  signal.throwIfAborted();
  if (!projectId || !userId || !planId || !ticket.revision || !Number.isSafeInteger(page) ||
      page < 1 || page > 9999) throw Error('FORBIDDEN');
  const session = await sessionFor(userId,signal);
  let result: SheetGeometry;
  if (pilotUrl !== undefined) {
    // openWebPdf owns the grant and revocation. Read the mounted bytes
    // locally only; never obtain a substitute URL through the legacy path.
    if (!pilotUrl.startsWith('blob:' + location.origin + '/') || ticket.currentUrl !== pilotUrl) throw Error('FORBIDDEN');
    const response = await fetch(pilotUrl,{signal,credentials:'omit',cache:'no-store',redirect:'error'});
    if (response.status !== 200 || response.redirected) throw Error('FORBIDDEN');
    const pdf = await response.blob();
    if (pdf.type !== 'application/pdf' || pdf.size > 48*1024*1024 ||
        (await pdf.slice(0,5).text()) !== '%PDF-') throw Error('INPUT');
    signal.throwIfAborted();
    const { readBlob } = await import('../copilot/read-file');
    signal.throwIfAborted();
    const part = await readBlob(pdf,{page,plan:true,question:'',selectedPageText:true},signal);
    signal.throwIfAborted();
    result = await sheetGeometry(ticket,part.analysis,{version:0,revisions:[]},[],lang);
  } else {
    const [{ requestPlanFile },{ preparedPart },{ initialReviews }] = await Promise.all([
      import('../copilot/plan-file-client'),import('../../../../lib/copilot/prepared-plan'),
      import('../../../../lib/copilot/plan-initial-reviews'),
    ]);
    signal.throwIfAborted();
    const file = await requestPlanFile({task:'plan',projectId,planId,page,lang},{
      Authorization:'Bearer ' + session.access_token, 'X-BuildTrack-Client':'web',
      'X-BuildTrack-Client-Version':'web-current','X-BuildTrack-Media-Protocol':'1',
    },signal,false);
    signal.throwIfAborted();
    if (!acceptsSource(ticket,file)) throw Error('FORBIDDEN');
    const {assetId} = file;
    const scope = { projectId,planId,lang,page,assetId,pinLinks:true,roomExamples:true } as const;
    const reviews = initialReviews(userId,scope,file.reviews);
    const memory = reviews?.(userId,scope) ?? await (await import('../copilot/client')).requestPlanMemory(userId)(scope,signal);
    signal.throwIfAborted();
    const prepared = preparedPart(file.prepared,planId,assetId,page);
    const part = prepared ?? await (await import('../copilot/read-file')).readSource(file.url,{plan:true,page,question:''},signal);
    signal.throwIfAborted();
    result = await sheetGeometry(ticket,part.analysis,memory,file.planPins ?? [],lang,assetId);
  }
  if ((await sessionFor(userId,signal)).access_token !== session.access_token) throw Error('SESSION');
  return result;
}

function useSheet(input: VolumeInput, sheet: VolumeSheet | undefined, attempt: number, extra: boolean) {
  const { userId, lang } = input;
  const {projectId,planId,label,revision,version,building,currentUrl,page=1} = sheet ?? {};
  const pilotUrl = extra ? undefined : input.pilotUrl;
  const enabled = input.enabled && !!sheet;
  // Include primary identity in the comparison scope, so a late second
  // floor cannot follow the user into a different building or revision.
  const owner = extra ? JSON.stringify([input.planId,input.revision,input.version,input.page]) : '';
  const ticket = useMemo<Ticket|undefined>(() => enabled && userId && projectId && planId && revision
    ? {userId,lang,projectId,planId,label:label ?? '',revision,version,building,currentUrl,pilotUrl,page}
    : undefined,[enabled,userId,lang,projectId,planId,label,revision,version,building,currentUrl,pilotUrl,page,owner,attempt]);
  const [last,setLast] = useState<Receipt>();
  useEffect(() => {
    setLast(undefined);
    if (!ticket) return;
    const control = new AbortController();
    const {signal} = control;
    const deny = () => {
      if (signal.aborted) return;
      control.abort();
      setLast({ticket,error:'FORBIDDEN'});
    };
    const hide = () => { if (document.hidden) deny(); };
    const {data:{subscription}} = supabaseBrowser.auth.onAuthStateChange((event,session) => {
      if (event === 'SIGNED_OUT' || event === 'USER_UPDATED' || event === 'PASSWORD_RECOVERY' ||
          !session || session.user.id !== userId || session.user.is_anonymous) deny();
    });
    window.addEventListener('pagehide',deny);
    document.addEventListener('visibilitychange',hide);
    const expires = setTimeout(deny,180_000);
    hide();
    queueMicrotask(() => {
      if (signal.aborted) return;
      void readVolumeSheet(ticket,signal).then(result => {
        if (!signal.aborted) setLast({ticket,result});
      }).catch(e => {
        if (!signal.aborted) setLast({ticket,error:e instanceof Error ? e.message : 'UNAVAILABLE'});
      });
    });
    return () => {
      clearTimeout(expires);
      control.abort();
      subscription.unsubscribe();
      window.removeEventListener('pagehide',deny);
      document.removeEventListener('visibilitychange',hide);
    };
  },[ticket,userId]);
  if (!ticket) return {loading:false,error:enabled ? 'FORBIDDEN' : undefined};
  if (last?.ticket !== ticket) return {loading:true};
  return {loading:false,result:last.result,error:last.error};
}

export function useVolumeSource(input:VolumeInput) {
  const {lang,other,pins,page=1,enabled} = input;
  const [attempt,setAttempt] = useState(0);
  const primary = useSheet(input,input,attempt,false);
  const pair = other && primary.result && input.pilotUrl === undefined && adjacentSheets(input,other)
    ? other : undefined;
  const secondary = useSheet(input,pair,attempt,true);
  const t = (fr:string,en:string,es:string) => lang === 'en' ? en : lang === 'es' ? es : fr;
  const base = useMemo(() => primary.result && visibleLevel(primary.result,pins,page),[primary.result,pins,page]);
  const extra = useMemo(() => secondary.result && visibleLevel(secondary.result,other?.pins ?? [],other?.page ?? 1),
    [secondary.result,other?.pins,other?.page]);
  const levels = useMemo(() => base ? combineLevels(base,extra) : [],[base,extra]);
  const error = !enabled || !primary.error ? undefined :
    primary.error === 'EMPTY' ? t('Aucun contour de pièce exploitable. Consultez le plan.',
      'No usable room outlines. Open the plan.','No hay contornos utilizables. Consulte el plano.') :
    ['SESSION','FORBIDDEN'].includes(primary.error) ? t('Accès au plan à vérifier. Rouvrez la feuille.',
      'Check access by reopening the sheet.','Compruebe el acceso abriendo el plano de nuevo.') :
    t('Lecture 3D indisponible.','3D view unavailable.','Vista 3D no disponible.');
  const warning = !base ? undefined :
    other && levels.length < 2 && !secondary.loading ? t('Second niveau non vérifié ou mal aligné. Seul le niveau actif est affiché.',
      'Second level unavailable or unaligned. Showing the active level only.',
      'Segundo nivel no disponible o desalineado. Solo se muestra el nivel activo.') :
    base.uncertain || (levels.length > 1 && extra?.uncertain) ? t('Contours partiels ou à vérifier.',
      'Partial or unverified outlines.','Contornos parciales o por verificar.') : undefined;
  return {levels, loading:primary.loading || secondary.loading, error, warning, retry:() => setAttempt((n:number) => n+1)};
}
