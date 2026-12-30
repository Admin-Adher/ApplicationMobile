import type { PlanSelection } from '../../lib/copilot/planSelection';
import { recentPages } from '../../lib/copilot/plan-page-cache';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Keyboard, Modal, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SheetFocus, useSheetKeyboard } from './useSheetKeyboard';
import { loadSummary, summaryInput, type SummaryReport } from '../../lib/copilot/summary';
import { Ionicons } from '@expo/vector-icons';
import { randomUUID } from 'expo-crypto';
import { useRouter } from 'expo-router';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useNetwork } from '../../context/NetworkContext';
import { C } from '../../constants/colors';
import type { ReservePhoto } from '../../constants/types';
import type { Catalog, Input, Lang, PlanPin, Result, Source, Task } from '../../lib/copilot/contracts';
import { available, choices, evidence, missing, newForm, requestFor, type Form, type Proposal } from '../../lib/copilot/mobileModel';
import { catalogInput, openingPlan } from '../../lib/copilot/catalog';
import { callCopilot } from '../../lib/copilot/mobileService';
import PlanToolButton from '../plans/PlanToolButton';
import DictationTextInput from '../DictationTextInput';
import CopilotReader, { type ReaderHandle } from './CopilotReader';
import { Action, Answer, icons, Options, PhotoField, s } from './MobileControls';
import { mobileCopy } from './mobileCopy';
import { MobileSummary, type ThreadActions } from './MobileSummary';
import { MobilePlan } from './MobilePlan';
import type { PdfPlanViewerHandle } from '../PdfPlanViewer';

import { linkContext, restoreChoice, tones, type Defaults, type DraftKey, type Tone } from '../../lib/copilot/mobileContext';
import { PhotoComparison, PointView } from './MobileVisuals';

type Props = {
  task: Task;
  targetId?: string;
  focus?: Input['focus'];
  defaults?: Defaults;
  contextLabel?: string;
  iconOnly?: boolean;
  planTool?: boolean;
  pickerExit?: () => void;
  selection?: PlanSelection;
  viewerRef?: React.RefObject<PdfPlanViewerHandle | null>;
  currentPage?: () => {image:string;planPins:PlanPin[]} | undefined;
  accent?: boolean;
  projectId: string;
  draftNote?: string;
  photos?: ReservePhoto[];
  apply?: (proposal: Proposal) => void;
  disabled?: boolean;
};

function errorText(errors: Record<string, string>, code: string) {
  return Object.prototype.hasOwnProperty.call(errors, code) ? errors[code] : errors.UNAVAILABLE;
}

export function useSiteAccess(projectId: string) {
  const { user, isSessionValidationPending, permissions } = useAuth();
  const { activeChantierId } = useApp();
  if (!user?.organizationId || isSessionValidationPending || activeChantierId !== projectId ||
    !['admin', 'conducteur', 'chef_equipe', 'super_admin'].includes(user.role)) return;
  return { user, permissions };
}

// A responsive toolbar can unmount while its original canvas stays live.
// Keep only denied scope keys, never page bytes or positive permissions.
const revoked = new Set<string>();

// Preserve the native WebView when catalog or modal state changes. Its own
// jobs continue to render and changing the owner still remounts the sheet.
const StableReader = React.memo(CopilotReader);

export default function SiteAction(props: Props) {
  const access = useSiteAccess(props.projectId);
  const { effectiveLanguage: lang } = useLanguage();
  const [visible, setVisible] = useState(false);
  const [opened, setOpened] = useState<{ scope: string; page?: number }>();
  const close = React.useCallback(() => setVisible(false), []);
  if (!access || !available(props.task, access.permissions.canCreate, true)) return null;

  const { user } = access;
  const { task, targetId, focus, accent, iconOnly } = props;
  const scope = [user.id, user.organizationId, user.role, lang, props.projectId, task, targetId, focus?.kind, focus?.id].join('|');
  const snapshotKey = JSON.stringify([user.id, user.organizationId, props.projectId, targetId]);
  const copy = mobileCopy(lang);
  const title = task === 'search' && targetId ? copy.fileSearch : task === 'dictate' ? copy.quick : copy.titles[task];
  const open = () => {
    const page = task === 'chat' && focus?.kind === 'plan' ? props.viewerRef?.current?.currentSheetPage?.(focus.id) : undefined;
    setOpened({ scope, page });
    setVisible(true);
  };
  const accessibilityLabel = [title, props.contextLabel].filter(Boolean).join(' · ');
  const planLabel = lang === 'es' ? 'Leer plano' : lang === 'en' ? 'Read plan' : 'Lire le plan';
  return <>
    {props.planTool ? (
      <PlanToolButton title={task === 'plan' ? planLabel : title} icon={icons[task]}
        accessibilityLabel={accessibilityLabel} onPress={open} iconOnly={iconOnly} disabled={props.disabled} />
    ) : (
      <TouchableOpacity style={[s.action, { backgroundColor: C.primaryBg, paddingHorizontal: 10 },
        iconOnly ? { width: 46 } : { flexGrow: 1, flexBasis: 120 }, accent && s.primary, props.disabled && s.disabled]}
        accessibilityRole="button" disabled={props.disabled} accessibilityState={{ disabled: props.disabled }}
        accessibilityLabel={accessibilityLabel} onPress={open}>
        <Ionicons name={icons[task]} size={20} color={accent ? '#ffae55' : C.primary} />
        {!iconOnly && <Text style={[s.strong, { fontSize: 14, lineHeight: 19 }, accent && s.white]}>{title}</Text>}
      </TouchableOpacity>
    )}
    {opened?.scope === scope && <ActionSheet key={JSON.stringify([scope, opened.page])} {...props} planPage={opened.page}
      snapshotKey={snapshotKey} visible={visible} close={close} lang={lang} owner={user.id} />}
  </>;
}

type SheetProps = Props & {
  snapshotKey: string;
  planPage?: number;
  visible: boolean; close(): void; lang: Lang; owner: string;
};

// Keep the sheet outside virtualized rows. Opening it never mounts a second
// full PDF viewer or borrows the canvas of the plan underneath the picker.
export function PickerPlanSheet({ projectId, targetId, name, selection, close, leave }: {
  projectId: string; targetId: string; name: string; selection: PlanSelection;
  close: () => void; leave: () => void;
}) {
  const access = useSiteAccess(projectId);
  const { effectiveLanguage: lang } = useLanguage();
  if (!access || !available('plan', access.permissions.canCreate, true)) return null;
  const { user } = access;
  const snapshotKey = JSON.stringify([user.id, user.organizationId, projectId, targetId]);
  return <ActionSheet key={JSON.stringify([snapshotKey, lang, user.role])} task="plan"
    projectId={projectId} targetId={targetId} contextLabel={name} selection={selection}
    owner={user.id} snapshotKey={snapshotKey} visible lang={lang} close={close} pickerExit={leave} />;
}

// Queue progress and other projects' activity do not affect the current page.
// Keep access checks live in SiteAction and permissions live in the sheet.
function ActionSheet(props: SheetProps) {
  const { lots } = useApp();
  const { isOnline } = useNetwork();
  return <SheetBody {...props} isOnline={isOnline} lots={props.task === 'plan' ? undefined : lots} />;
}

const SheetBody = React.memo(function SheetBody({
  projectId, task, targetId, currentPage, viewerRef, selection, snapshotKey, focus, contextLabel, defaults, owner, visible, close, lang, photos, apply, draftNote, disabled, isOnline, lots, pickerExit, planPage,
}: SheetProps & { isOnline: boolean; lots?: ReturnType<typeof useApp>['lots'] }) {
  const { permissions } = useAuth();
  const keyboard = useSheetKeyboard(visible);
  // Pause the covered canvas in this commit, before passive reader
  // effects start the authorized request or a late PDF URI can boot it.
  React.useLayoutEffect(() => {
    if (!visible || task !== 'plan') return;
    const viewer = viewerRef?.current;
    viewer?.setReaderForeground?.(true);
    // Also resume on access loss, scope changes and unmount. Never target a
    // replacement viewer using the previous sheet's reference during cleanup.
    return () => viewer?.setReaderForeground?.(false);
  }, [visible, task, viewerRef]);
  const thread = useRef<ThreadActions>(null);
  const [threadTitle, setThreadTitle] = useState('');
  const noteField = useRef<TextInput>(null);
  const pageField = useRef<TextInput>(null);
  const [report, setReport] = useState<SummaryReport>();
  const router = useRouter();
  const copy = useMemo(() => mobileCopy(lang), [lang]);
  const [loaded, setCatalog] = useState<Catalog>();
  const [denied, setDenied] = useState(false);
  const [catalogError, setCatalogError] = useState('');
  const [legacy, setLegacy] = useState(false);
  const combined = task === 'plan' && !!targetId && (!!currentPage || !!pickerExit) && !legacy;
  const pendingCatalog = useRef<AbortController | null>(null);
  const [tone, setTone] = useState<Tone>('warm');
  const [forms, setForms] = useState<Partial<Record<Tone, Form>>>({});
  const [changePhotos, setChangePhotos] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const request = useRef<AbortController | null>(null);
  const { scroll } = keyboard;
  const reader = useRef<ReaderHandle>(null);
  const reveal = useRef(false);

  function cancel() {
    request.current?.abort();
    request.current = null;
    setBusy(false);
  }
  function finish() {
    Keyboard.dismiss();
    setThreadTitle('');
    setReport(undefined);
    setLegacy(false);
    cancel();
    setChoosing(false);
    setCatalog(undefined);
    setError('');
    close();
  }
  function closeSheet() {
    if (thread.current) thread.current.close();
    else finish();
  }
  function back() {
    if (thread.current) { thread.current.back(); return; }
    if (busy) { cancel(); return; }
    if (choosing) { setChoosing(false); return; }
    finish();
  }

  useEffect(() => {
    if (!visible) return;
    setError('');
    setDenied(false);
    setCatalogError('');
    if (task === 'summary') {
      setReport(undefined);
      return loadSummary(
        controller => callCopilot<SummaryReport>(owner, summaryInput(projectId, lang), controller),
        setReport, reason => setError(errorText(copy.errors, reason instanceof Error ? reason.message : 'NETWORK')),
      );
    }
    // The selected plan can return its picker and permissions in /file.
    // Avoid a second authentication chain unless the server is older.
    if (combined) return;
    const controller = new AbortController();
    pendingCatalog.current = controller;
    callCopilot<Catalog>(owner, catalogInput(projectId, lang, task), controller).then(data => {
      if (pendingCatalog.current === controller) setCatalog(data);
    }, reason => {
      if (pendingCatalog.current !== controller) return;
      const message = errorText(copy.errors, reason?.message);
      setError(message);
      setCatalogError(message);
      if (reason?.message === 'SESSION' || reason?.message === 'FORBIDDEN') {
        if (task === 'plan') recentPages.clear();
        if (task === 'plan' && targetId) revoked.add(snapshotKey);
        setDenied(true);
        setCatalog(undefined);
        setForms({});
      }
    });
    return () => {
      pendingCatalog.current = null;
      controller.abort();
      request.current?.abort();
      request.current = null;
    };
  }, [visible, refresh, copy, lang, owner, projectId, task, combined, snapshotKey, targetId]);

  function start(): Form {
    const form = { ...newForm(), choice: restoreChoice(task, targetId), note: (draftNote || '').slice(0, 4000) };
    if (task === 'verify') return { ...form, ...evidence(photos) };
    if (task === 'photo') return { ...form, before: evidence(photos).before };
    return form;
  }

  if (!visible) return null;
  const form = forms[tone] ?? start();
  const catalog = denied ? undefined : loaded ?? openingPlan(task, form.choice, contextLabel);
  const options = catalog ? choices(task, catalog) : undefined;
  const chosen = options?.find(item => item.id === form.choice);
  const subtitle = task === 'plan' && chosen ? [chosen.label, chosen.detail].filter(Boolean).join(' · ')
    : threadTitle || (task === 'chat' ? undefined : contextLabel);
  const optionalLabel = task === 'search' ? copy.files : task === 'duplicates' ? copy.all : undefined;
  const kind = task === 'search' ? 'document' : task === 'reminder' ? 'company' :
    task === 'plan' || task === 'visit' ? task : 'reserve';
  const remote = !!catalog?.enabled && catalog.remaining !== 0;
  const canCreate = !!catalog?.canCreate && permissions.canCreate;
  const unavailable = !available(task, canCreate, remote);
  const required = catalog ? missing(task, form, catalog) : undefined;
  const existing = photos ?? [];
  const attach = task === 'photo' && !!form.before && !existing.some(p => p.uri === form.before) && existing.length < 6;
  const allowMarker = task === 'photo' && !!form.marker && ((attach && !form.omitPhoto) || existing.some(p => p.uri === form.before));
  const compare = task === 'verify' && chosen && form.before && form.after && form.before !== form.after;
  const invalidTarget = !!targetId && !!options && !chosen;
  const showForm = !form.result;

  function update(patch: Partial<Form>) {
    if (busy) return;
    setForms(prev => ({ ...prev, [tone]: { ...form, ...patch } }));
    setError('');
  }
  function edit(patch: Partial<Form>) {
    update({ result: undefined, edited: undefined, ...patch });
  }
  function pick(id: string) {
    if (form.choice !== id) edit({ choice: id, page: '1', planAnswer: undefined });
    setChoosing(false);
  }
  function changeTone(next: Tone) {
    if (next === tone || busy) return;
    setForms(prev => ({ ...prev, [tone]: form, [next]: prev[next] ?? { ...start(), note: form.note } }));
    setTone(next);
    setError('');
    scroll.current?.scrollTo({ y: 0 });
  }
  function reset() {
    Alert.alert(copy.reset, copy.resetHint, [
      { text: copy.keep, style: 'cancel' },
      {
        text: copy.reset, style: 'destructive', onPress: () => {
          setForms(prev => ({ ...prev, [tone]: start() }));
          setChangePhotos(false);
          setError('');
          scroll.current?.scrollTo({ y: 0 });
        }
      },
    ]);
  }
  function navigate(source: Source) {
    const id = source.id;
    finish();
    pickerExit?.();
    if (source.kind === 'company') router.navigate({ pathname: '/(tabs)/reserves', params: { company: source.label } } as any);
    if (source.kind === 'reserve') router.push({ pathname: '/reserve/[id]', params: { id } } as any);
    if (source.kind === 'visit') router.push({ pathname: '/visite/[id]', params: { id } } as any);
    if (source.kind === 'task') router.push({ pathname: '/task/[id]', params: { id } } as any);
    if (source.kind === 'document') router.push({ pathname: '/documents', params: { focusDocumentId: id } } as any);
    if (source.kind === 'plan') router.push({ pathname: '/(tabs)/plans', params: { focusPlanId: id, focusPlanRequest: randomUUID() } } as any);
  }
  function review(fields: DraftKey[]) {
    if (!form.result?.draft || !apply || !canCreate || busy || disabled) return;
    const marker = allowMarker && form.useMarker ? form.marker : undefined;
    const proposal = { draft: form.result.draft, fields, marker, photoUri: (marker || (attach && !form.omitPhoto)) ? form.before : undefined };
    setForms({});
    finish();
    apply(proposal);
  }

  async function submit() {
    if (invalidTarget || !catalog || unavailable || required || request.current) return;
    Keyboard.dismiss();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const input = linkContext(requestFor(task, form, projectId, lang), focus, tone);
      let preview: string | undefined;
      const images = task === 'photo' ? [form.before!] : task === 'verify' ? [form.before!, form.after!] : [];
      const result = await callCopilot<Result>(owner, input, controller, images, reader.current?.prepare, uri => { preview = uri; });
      if (request.current !== controller) return;
      if (!result.text || !Array.isArray(result.sources)) throw new Error('MODEL');
      const next = { ...form, edited: undefined, result, preview, marker: result.marker, useMarker: false };
      reveal.current = true;
      setForms(prev => ({ ...prev, [tone]: next }));
      if (result.remaining !== undefined) setCatalog({ ...catalog, remaining: result.remaining });
    } catch (reason) {
      if (request.current !== controller) return;
      const code = reason instanceof Error ? reason.message : '';
      if (code === 'FORBIDDEN' || code === 'SESSION') {
        setForms({});
        setCatalog(undefined);
      }
      setError(errorText(copy.errors, code));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  const comparison = compare && <PhotoComparison copy={copy} before={form.before!} after={form.after!} />;
  const output = form.result && catalog && (
    <View style={s.stack} onLayout={event => {
      if (!reveal.current) return;
      reveal.current = false;
      scroll.current?.scrollTo({ y: Math.max(0, event.nativeEvent.layout.y - 12) });
    }}>
      {comparison}
      {form.preview && <PointView uri={form.preview} marker={form.marker} copy={copy}
        edit={task === 'photo' ? marker => update({ marker, useMarker: true }) : undefined} />}
      {task === 'search' && form.preview && <Text style={s.sub}>{copy.actualPage} · {form.page}</Text>}
      <Answer task={task} form={form} result={form.result} copy={copy} siteName={catalog.project}
        lotName={lots?.find(l => l.id === form.result?.draft?.lotId)?.name}
        onChange={update} onSource={navigate} canExport={catalog.canExport && permissions.canExport}
        defaults={defaults} attach={attach} allowMarker={allowMarker} onApply={form.result.draft && canCreate && apply && !disabled ? review : undefined} />
    </View>
  );
  return (
    <Modal visible transparent statusBarTranslucent navigationBarTranslucent
      animationType={pickerExit ? 'none' : 'slide'}
      onRequestClose={back} supportedOrientations={['portrait', 'landscape']}>
      <View collapsable={false} onLayout={e => keyboard.setWindowHeight(e.nativeEvent.layout.height)}
        style={{ flex: 1, backgroundColor: '#091c3877', justifyContent: 'flex-end',
          paddingTop: keyboard.top, paddingBottom: keyboard.bottom, paddingLeft: keyboard.left, paddingRight: keyboard.right }}>
        <View style={[s.root, { minHeight: 0, maxWidth: 760, width: '100%', alignSelf: 'center',
          borderTopLeftRadius: 20, borderTopRightRadius: 20, overflow: 'hidden' }]}>
          <View style={{ backgroundColor: 'white', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, paddingVertical: keyboard.compact ? 2 : task === 'summary' || task === 'chat' || task === 'plan' ? 5 : 10, gap: 6 }}>
            {!choosing && task === 'plan' && !!loaded && !targetId && !!chosen &&
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.choices.plan}
                style={[s.action, { width: 46 }]} onPress={() => setChoosing(true)}>
                <Ionicons name="chevron-down" size={20} color={C.primary} />
              </TouchableOpacity>}
            {choosing && <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.back}
              style={[s.action, { width: 46 }]} onPress={back}><Ionicons name="arrow-back" size={20} color={C.primary} /></TouchableOpacity>}
            <View style={s.grow}>
              <Text style={s.heading} numberOfLines={keyboard.compact ? 1 : 2} accessibilityRole="header">{choosing ? copy.select : copy.titles[task]}</Text>
              {!keyboard.compact && (catalog || report?.siteName) && <Text style={s.sub} numberOfLines={1}>
                {[report?.siteName || catalog?.project, subtitle].filter(Boolean).join(' · ')}
              </Text>}
            </View>
            {keyboard.editing && <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.hideKeyboard}
              style={[s.action, { width: 46 }]} onPress={() => Keyboard.dismiss()}>
              <Ionicons name="chevron-down" size={22} color={C.primary} />
            </TouchableOpacity>}
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.close} style={[s.action, { width: 46 }]}
              onPress={closeSheet}><Ionicons name="close" size={22} color={C.primary} /></TouchableOpacity>
          </View>
          {(task === 'search' || (task === 'plan' && isOnline)) && <StableReader ref={reader} selection={selection} />}
          {(task === 'summary' && report) || (task === 'chat' && catalog) ? (
            <MobileSummary key={refresh} report={report} initialRemaining={catalog?.remaining} projectId={projectId} lang={lang} actions={thread}
              owner={owner} copy={copy} online={isOnline} focus={focus} contextLabel={contextLabel} initialDraft={draftNote} planPage={planPage}
              canExport={!!(report?.canExport ?? catalog?.canExport) && permissions.canExport}
              unavailable={task === 'chat' && !remote ? catalog?.remaining === 0 ? copy.errors.LIMIT : copy.disabled : undefined}
              compact={keyboard.compact} tiny={keyboard.tiny} onSource={navigate} onClose={finish} onTitle={setThreadTitle}
              onRefresh={() => { setThreadTitle(''); setReport(undefined); setRefresh(n => n + 1); }}
              onDenied={reason => {
                setThreadTitle('');
                setReport(undefined);
                setCatalog(undefined);
                setError(errorText(copy.errors, reason.message));
              }} />
          ) : task === 'summary' ? (
            <ScrollView key={refresh} style={s.grow} contentContainerStyle={[s.centered, { gap: 12 }]}>
              {error ? <>
                <Text accessibilityRole="alert" style={s.warning}>{!isOnline ? copy.summaryOffline : error}</Text>
                <Action title={copy.retry} onPress={() => setRefresh(n => n + 1)} icon="reload" />
              </> : <View style={[s.panel, s.spacing, { paddingVertical: 28, alignItems: 'center' }]}>
                <ActivityIndicator size="large" color={C.primary} />
                <Text accessibilityLiveRegion="polite" style={s.strong}>{copy.generating}</Text>
                <Text style={[s.sub, { textAlign: 'center' }]}>{copy.summaryDetail}</Text>
              </View>}
            </ScrollView>
          ) : !catalog ? (
            <View style={s.spacing}>
              {error ? <>
                <Text accessibilityRole="alert" style={s.warning}>{!isOnline ? copy.offline : error}</Text>
                <Action title={copy.retry} onPress={() => setRefresh(n => n + 1)} icon="reload" />
              </> : <ActivityIndicator size="large" color={C.primary} />}
            </View>
          ) : choosing && options ? (
            <Options copy={copy} options={options} selected={form.choice} pick={pick} empty={optionalLabel} />
          ) : task === 'plan' ? (
            chosen ? <MobilePlan canEdit={canCreate} plans={catalog.plans} key={chosen.id} projectId={projectId} owner={owner} lang={lang} copy={copy} form={form}
              reader={reader} actions={thread} onClose={finish} onChange={update} onSource={navigate} online={isOnline}
              canExport={catalog.canExport && permissions.canExport} compact={keyboard.compact} tiny={keyboard.tiny}
              height={keyboard.height} loadingCatalog={!loaded && !catalogError}
              currentPage={targetId === chosen.id && !revoked.has(snapshotKey) ? currentPage : undefined}
              onAuthorized={() => { if (targetId === chosen.id) revoked.delete(snapshotKey); }}
              onCatalog={combined && !loaded ? data => {
                if (data) setCatalog(data);
                else setLegacy(true);
              } : undefined}
              retryCatalog={!loaded && catalogError ? () => setRefresh(n => n + 1) : undefined}
              unavailable={!loaded ? catalogError : unavailable || disabled ? catalog.remaining === 0 ? copy.errors.LIMIT : copy.disabled : undefined}
              onRemaining={remaining => setCatalog({ ...catalog, remaining })}
              onDenied={code => {
                recentPages.clear();
                const pending = pendingCatalog.current;
                pendingCatalog.current = null;
                pending?.abort();
                if (targetId) revoked.add(snapshotKey);
                setDenied(true);
                setForms({});
                setCatalog(undefined);
                setError(errorText(copy.errors, code));
              }} />
            : invalidTarget ? <Text style={s.warning}>{copy.unavailableSource}</Text>
            : <Options copy={copy} options={options ?? []} selected={form.choice} pick={pick} />
          ) : (
            <>
              <SheetFocus.Provider value={{ focus: keyboard.focus, maxHeight: Math.max(66,
                Math.min(360, keyboard.height - (keyboard.tiny ? 78 : 150))) }}>
              <View ref={keyboard.viewport} collapsable={false} style={s.grow}>
              <ScrollView ref={scroll} style={s.grow} keyboardShouldPersistTaps="handled"
                onScroll={e => { keyboard.offset.current = e.nativeEvent.contentOffset.y; }}
                scrollEventThrottle={16} onLayout={keyboard.reveal}
                onContentSizeChange={keyboard.editing ? keyboard.reveal : undefined}
                keyboardDismissMode="none" contentContainerStyle={[s.centered, { gap: 12 }]}>
                {!isOnline && <Text style={s.warning}>{copy.offline}</Text>}
                {!remote && task !== 'duplicates' && <Text style={s.warning}>{copy.disabled}</Text>}
                {invalidTarget && <Text style={s.warning}>{copy.unavailableSource}</Text>}
                {task === 'reminder' && !invalidTarget && <View style={[s.panel, s.spacing]}>
                  <Text style={s.strong}>{copy.tone}</Text>
                  <View style={[s.wrap, { gap: 5 }]}>
                    {tones.map(value => <TouchableOpacity key={value} disabled={busy} onPress={() => changeTone(value)}
                      accessibilityRole="button" accessibilityState={{ selected: tone === value, disabled: busy }}
                      style={[s.action, { paddingHorizontal: 8, flexGrow: 1 }, value === tone && s.primary]}>
                      <Text style={[s.strong, value === tone && s.white]}>{copy.tones[value]}</Text>
                    </TouchableOpacity>)}
                  </View>
                  <Text style={s.sub}>{copy.saveTone}</Text>
                </View>}
                {unavailable && remote && <Text style={s.warning}>{copy.errors.FORBIDDEN}</Text>}
                {!invalidTarget && !unavailable && showForm && <View style={[s.panel, s.spacing]} pointerEvents={busy ? 'none' : 'auto'}>
                  {options && <View style={s.stack}>
                    <Text style={s.strong}>{copy.choices[kind]}</Text>
                    {targetId ? <Text style={s.body}>{chosen?.label ?? copy.noResults}</Text> :
                      <Action title={chosen?.label ?? optionalLabel ?? (options.length ? copy.select : copy.noResults)}
                        icon="chevron-down" disabled={!options.length || form.edited != null} onPress={() => setChoosing(true)} />}
                    {chosen?.detail && <Text style={s.sub}>{chosen.detail}</Text>}
                  </View>}
                  {task === 'search' && <Text style={s.sub}>{copy.scan}</Text>}
                  {task === 'search' && !!form.choice && (
                    <View style={s.stack}>
                      <Text style={s.strong}>{copy.page}</Text>
                      <TextInput ref={pageField} onFocus={() => keyboard.focus(pageField.current)} onBlur={() => keyboard.focus(null)}
                        value={form.page} onChangeText={page => edit({ page })} keyboardType="number-pad"
                        maxLength={4} style={s.input} accessibilityLabel={copy.page} />
                      {required === 'page' && <Text style={s.warning}>{copy.invalidPage}</Text>}
                    </View>
                  )}
                  {compare && !changePhotos && comparison}
                  {compare && <Action title={changePhotos ? copy.confirmViews : copy.changeChoice} icon="images-outline" onPress={() => setChangePhotos(!changePhotos)} />}
                  {(task === 'photo' || (task === 'verify' && chosen && (!compare || changePhotos))) && (
                    <PhotoField copy={copy} uri={form.before} label={task === 'photo' ? copy.titles.photo : copy.before}
                      onChange={before => edit({ before })} existing={existing.filter(p => p.kind === 'defect').map(p => p.uri)} />
                  )}
                  {task === 'verify' && chosen && (!compare || changePhotos) && <>
                    <PhotoField copy={copy} uri={form.after} label={copy.after} onChange={after => edit({ after })}
                      existing={existing.filter(p => p.kind === 'resolution').map(p => p.uri)} />
                    {form.before && form.before === form.after && <Text style={s.warning}>{copy.samePhoto}</Text>}
                  </>}
                  {!(task === 'duplicates' && chosen) && <>
                    <Text style={s.strong}>{task === 'search' ? copy.prompt : copy.note}{!['dictate', 'search'].includes(task) ? ' · ' + copy.optional : ''}</Text>
                    <DictationTextInput key={task} ref={noteField}
                      onFocus={() => keyboard.focus(noteField.current)} onBlur={() => keyboard.focus(null)} value={form.note} onChangeText={note => edit({ note })}
                      placeholder={copy.hints[task]} placeholderTextColor={C.textSub} accessibilityLabel={copy.note}
                      multiline scrollEnabled maxLength={4000} inputStyle={[s.input, { minHeight: keyboard.compact ? 64 : 108, maxHeight: Math.max(80, Math.min(196, keyboard.height - 155)) }]} compactControls editable={!busy && form.edited == null} />
                  </>}
                </View>}
                {!!error && <Text accessibilityRole="alert" style={s.warning}>{error}</Text>}
                {!busy && !invalidTarget && output}
                {!busy && !showForm && form.edited == null && <Action title={copy.noteSheet} icon="create-outline"
                  onPress={() => edit({ preview: undefined, parts: undefined, skipped: undefined })} />}
                {!busy && (form.note || form.result || form.choice || form.before) ?
                  <Action title={copy.reset} icon="refresh-outline" onPress={reset} /> : null}
              </ScrollView>
              </View>
              </SheetFocus.Provider>
              {!unavailable && !invalidTarget && showForm && !keyboard.tiny &&
                <View style={[s.border, { backgroundColor: 'white', padding: keyboard.compact ? 6 : 10 }]}>
                  {busy ? <View style={s.wrap}>
                    <ActivityIndicator color={C.primary} /><Text style={[s.sub, s.grow]} accessibilityLiveRegion="polite">{copy.wait}</Text>
                    <Action icon="close" title={copy.cancel} onPress={cancel} />
                  </View> : <>
                    {remote && !keyboard.compact && task !== 'duplicates' && <Text style={[s.sub, { fontSize: 12, lineHeight: 16, textAlign: 'center', marginBottom: 6 }]}>
                      {copy.submitNotice}
                    </Text>}
                    <Action primary title={copy.launch[task]} icon={icons[task]}
                      disabled={!!required || !isOnline || disabled} onPress={submit} />
                  </>}
                </View>}
            </>
          )}
        </View>
      </View>
    </Modal>
  );
});
