import { recentPages } from '../../lib/copilot/plan-page-cache';
import type { PlanPinLayer } from '../../lib/copilot/planPinView';
import { passages } from '../../lib/copilot/retrieval';
import { forQuestion } from '../../lib/copilot/plan-intelligence';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Keyboard, ScrollView, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { C } from '../../constants/colors';
import type { Catalog, Choice, Lang, PlanPin, Result, Source } from '../../lib/copilot/contracts';
import { pinsForPage, pinLabels, previewSummary } from '../../lib/copilot/planPinView';
import type { Form } from '../../lib/copilot/mobileModel';
import { callCopilot, previewPlanPage, type ReaderPage } from '../../lib/copilot/mobileService';
import DictationTextInput from '../DictationTextInput';
import type { ReaderHandle } from './CopilotReader';
import { Action, s } from './MobileControls';
import { PageChooser, PinChooser, PlanDrawing } from './MobilePlanPreview';
import { MobilePlanTools, planLabels, usePageTools, type PlanToolActions } from './MobilePlanTools';
import type { ThreadActions } from './MobileSummary';
import type { MobileCopy } from './mobileCopy';

type Props = {
  owner: string; projectId: string; plans: Choice[]; canEdit: boolean; lang: Lang; copy: MobileCopy; form: Form;
  height: number; compact: boolean; tiny: boolean; online: boolean; unavailable?: string; canExport: boolean;
  reader: React.RefObject<ReaderHandle | null>; actions: React.Ref<ThreadActions>;
  onChange(patch: Partial<Form>): void; onClose(): void; onSource(source: Source): void;
  loadingCatalog?: boolean; retryCatalog?: () => void;
  currentPage?: () => {image:string;planPins:PlanPin[]} | undefined;
  onCatalog?: (data?:Catalog) => void;
  onAuthorized?(): void;
  onDenied(code: string): void; onRemaining(remaining: number): void;
};
type Preview = Awaited<ReturnType<typeof previewPlanPage>>;
type Evidence = NonNullable<Result['evidence']>[number];
type Answer = NonNullable<Form['planAnswer']>;

function PlanAnswer({ copy, answer, onSource, canExport, zoom, reset, lang, focus }: Pick<Props, 'lang' | 'copy' | 'onSource' | 'canExport'> & {
  answer: Answer; focus(point: Evidence): void; zoom(): void; reset(): void;
}) {
  const { question, result, page } = answer;
  const labels = planLabels(lang);
  const [copied, setCopied] = useState(false);
  const [sources, setSources] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const id = setTimeout(() => setCopied(false), 1800);
    return () => clearTimeout(id);
  }, [copied]);
  async function share() {
    try {
      if (!await Clipboard.setStringAsync(result.text)) throw Error();
      setCopied(true);
    } catch { Alert.alert(copy.errorShare); }
  }
  return <>
    <Text selectable style={s.heading} accessibilityRole="header">{question}</Text>
    <View style={p.row}>
      <Ionicons name="sparkles-outline" size={18} color={C.primary} />
      <Text style={s.strong}>{result.mode === 'model' ? copy.plan.answer : copy.rules} · {copy.page} {page}</Text>
    </View>
    {!!result.reliability && <Text style={result.reliability === 'anchored' ? s.strong : s.warning}>
      {labels[result.reliability]}
    </Text>}
    <Text style={s.body} selectable accessibilityLiveRegion="polite">{result.text}</Text>
    {!!result.warning && <Text style={s.warning}>{result.warning}</Text>}
    <Text style={s.sub}>{result.marker ? copy.plan.verify : copy.human}</Text>
    {!!result.marker && <TouchableOpacity style={[s.action, p.zoom]} accessibilityRole="button" onPress={zoom}>
      <Ionicons name="search-outline" size={19} color={C.primary} />
      <Text style={s.strong}>{question === copy.plan.entry ? copy.plan.zoomEntry : copy.plan.zoom}</Text>
    </TouchableOpacity>}
    {result.evidence?.map((e, i) => <TouchableOpacity key={i} style={[p.row, s.border, p.prompt]}
      accessibilityRole="button" onPress={() => focus(e)}>
      <Ionicons name="locate-outline" size={18} color={C.primary} />
      <Text style={[p.sm, s.grow]}>{e.label}</Text>
      <Ionicons name="chevron-forward" size={18} color={C.primary} />
    </TouchableOpacity>)}
    <View style={[s.wrap, s.border]}>
      {result.sources.length > 0 && <TouchableOpacity accessibilityRole="button" style={[p.tool, s.grow]}
        accessibilityState={{ expanded: sources }} onPress={() => setSources(!sources)}>
        <Text style={p.sm}>{copy.sources} · {result.sources.length}</Text>
        <Ionicons name={sources ? 'chevron-up' : 'chevron-down'} size={15} color={C.primary} />
      </TouchableOpacity>}
      {canExport && <TouchableOpacity accessibilityRole="button" style={p.tool}
        accessibilityLabel={copied ? copy.copied : copy.copy} onPress={share}>
        <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={18} color={C.primary} />
      </TouchableOpacity>}
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.suggestions} style={p.tool} onPress={reset}>
        <Ionicons name="chatbubbles-outline" size={19} color={C.primary} />
      </TouchableOpacity>
    </View>
    {sources && result.sources.map((src, index) =>
      <TouchableOpacity key={index} accessibilityRole="button" style={[s.item, s.border]} onPress={() => onSource(src)}>
        <View style={s.grow}>
          <Text style={p.sm}>{src.label}{src.page ? ' · ' + copy.page + ' ' + src.page : ''}</Text>
          {!!src.detail && <Text style={s.sub}>{src.detail}</Text>}
        </View>
        <Ionicons name="chevron-forward" size={16} color={C.primary} />
      </TouchableOpacity>)}
  </>;
}

export function MobilePlan(props: Props) {
  const { projectId, owner, lang, copy, form, reader, actions, onClose, onSource, onChange,
    onRemaining, height, compact, tiny, online, canExport, unavailable } = props;
  const planId = form.choice, page = Number(form.page);
  const { width, fontScale } = useWindowDimensions();
  const [rendered, setRendered] = useState<Preview>();
  const [early, setEarly] = useState<ReaderPage>();
  const [local, setLocal] = useState<PlanPinLayer & {image:string;page?:number}>();
  const [slow, setSlow] = useState(false);
  const stopRead = useRef<(() => void) | null>(null);
  const localSource = useRef(props.currentPage);
  const onCatalog = useRef(props.onCatalog);
  localSource.current = props.currentPage;
  onCatalog.current = props.onCatalog;
  const [decoded, setDecoded] = useState<string>();
  const [readError, setReadError] = useState('');
  const [reload, retry] = useState(0);
  const [evidence, setEvidence] = useState<Evidence>();
  const [exploring, setExploring] = useState(false);
  const [indexed, setIndexed] = useState<Preview>();
  const toolActions = useRef<PlanToolActions>(null);
  const [choosing, setChoosing] = useState(false);
  const [choosingPin, setChoosingPin] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [selected, setSelected] = useState<number>();
  const [expanded, setExpanded] = useState<'page' | 'marker'>();
  const [fieldHeight, setFieldHeight] = useState(44);
  const [listening, setListening] = useState(false);
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState('');
  const [count, setCount] = useState(1);
  const scroll = useRef<ScrollView>(null);
  const request = useRef<AbortController | null>(null);
  const active = useRef(false);
  const denied = useRef(props.onDenied);
  denied.current = props.onDenied;
  const preview = rendered?.planId === planId && rendered.page === page ? rendered : undefined;
  // The reader and Explorer share one live review scope for this opening.
  // Do not drop its one-use reviews on Back or refetch them on every tap.
  // Wait for the authorized image to paint before indexing its geometry.
  const ready = !!preview && preview.images[0] === decoded;
  const pageForTools = !readError && ready && indexed === preview ? preview : undefined;
  const earlyPage = early && early.planId===planId && early.page===page ? early : undefined;
  const tools = usePageTools(props, pageForTools, readError ? undefined : preview ?? earlyPage);
  useEffect(() => {
    if (!ready || !preview || readError || indexed===preview) return;
    const timer=setTimeout(() => setIndexed(preview), 40);
    return () => clearTimeout(timer);
  }, [ready, preview, readError, indexed]);
  useEffect(() => {
    if (tools.error==='SESSION' || tools.error==='FORBIDDEN') denied.current(tools.error);
  }, [tools.error]);
  // A mounted first sheet is display-only. Never put its raster or pins in
  // rendered, sourceRef, a model request, an export or a saved correction.
  const fallback = !preview && (local?.page ?? 1) === page ? local : undefined;
  // Once denied, retries must obtain both a real page and a fresh picker
  // before this sheet can be shown locally again.
  useEffect(() => {
    if (preview && !props.loadingCatalog && !props.retryCatalog) props.onAuthorized?.();
  }, [preview, props.loadingCatalog, props.retryCatalog, props.onAuthorized]);
  const layer = useMemo(() => pinsForPage(preview?.layer ?? fallback, page, count), [preview, fallback, page, count]);
  const pins = useMemo(() => pinLabels(lang), [lang]);
  const current = layer.items.find(pin => pin.number === selected);
  const sourceRef = useRef(preview);
  sourceRef.current = preview;
  const answer = preview && form.planAnswer?.assetId === preview.assetId && form.planAnswer.page === page
    ? form.planAnswer : undefined;
  const locked = sending || listening;
  // The reader can send the exact final pixels before extraction completes.
  // Never unlock exploration based on a frame alone, or a mounted screenshot.
  const blocked = !!props.loadingCatalog || locked || !online || !!unavailable || !preview || !ready || !!readError;
  const heading = copy.page + ' ' + page;
  const split = width >= 530 && height < 490 && !tiny;
  const short = height < 520;
  const controlsHeight = short ? 298 : height < 620 ? 357 : 385;
  const previewHeight = Math.max(layer.items.length ? 220 : 156, Math.min(524, height - controlsHeight - (fontScale - 1) * 90));

  // The reader is unmounted offline. Only restart an unfinished sheet
  // when its handle returns. Keep a completed page and the current draft.
  const waitingForNetwork = !online && !preview;
  useEffect(() => {
    active.current = true;
    let live = true;
    const controller = new AbortController();
    setReadError('');
    setEarly(undefined);
    setDecoded(undefined);
    setIndexed(undefined);
    setRendered(undefined);
    setSlow(false);
    const shot = page === 1 ? localSource.current?.() : undefined;
    const attached = !!shot?.image.startsWith('data:image/jpeg;base64,/9j/');
    setLocal(attached ? shot : undefined);
    if (waitingForNetwork) {
      setReadError(copy.offline);
      return () => { live = false; active.current = false; controller.abort(); };
    }
    const delay = setTimeout(() => { if (live) setSlow(true); }, 4000);
    let readStopped = false;
    stopRead.current = () => {
      if (!live || controller.signal.aborted) return;
      clearTimeout(delay);
      readStopped = true;
      controller.abort();
      setReadError(copy.plan.stopped);
      setEarly(undefined);
    };
    const receive = onCatalog.current;
    previewPlanPage(owner, { projectId, planId, page, lang }, controller, reader,
      receive ? value => { if (live && !controller.signal.aborted) receive(value); } : undefined,
      (image,total,pins) => {
        if (!live || controller.signal.aborted) return;
        setCount(total);
        setLocal({...pins,image,page});
      }, undefined, target => { if (live && !controller.signal.aborted) setEarly(target); },
      attached ? 'viewingLocal' : undefined,
    ).then(data => {
      clearTimeout(delay);
      if (live && !controller.signal.aborted) {
        setRendered(data);
        setLocal(undefined);
        setSelected(undefined);
        setCount(data.pageCount);
      }
    }, reason => {
      clearTimeout(delay);
      if (!live || readStopped) return;
      const code = reason instanceof Error ? reason.message : 'NETWORK';
      if (code === 'SESSION' || code === 'FORBIDDEN') denied.current(code);
      else setReadError(Object.prototype.hasOwnProperty.call(copy.errors, code) ? copy.errors[code] : copy.errors.INPUT);
    });
    return () => {
      active.current = false;
      stopRead.current = null;
      clearTimeout(delay);
      live = false;
      controller.abort();
      request.current?.abort();
      request.current = null;
    };
  }, [owner, projectId, planId, page, lang, reader, reload, copy, waitingForNetwork]);

  function cancel() {
    request.current?.abort();
    request.current = null;
    setSending(false);
  }
  React.useImperativeHandle(actions, () => ({
    back() {
      if (exploring) toolActions.current?.back();
      else if (choosingPin) setChoosingPin(false);
      else if (choosing) setChoosing(false);
      else if (expanded) { setSelected(undefined); setExpanded(undefined); }
      else if (sending) cancel();
      else onClose();
    },
    close() {
      cancel();
      onClose();
    },
  }));

  async function submit(question: string, fromDraft: boolean, source: Preview) {
    if (!active.current || request.current || sourceRef.current !== source) return;
    const controller = new AbortController();
    request.current = controller;
    setExploring(false);
    setSending(true);
    setFailure('');
    scroll.current?.scrollTo({ y: 0 });
    try {
      // The exact raster displayed to the user is submitted. The server
      // checks the asset still belongs to this plan before model inference.
      const { planId, page, assetId, pageCount, images, pages, analysis } = source;
      setSelected(undefined);
      setExpanded(undefined);
      const result = await callCopilot<Result>(owner, { task: 'plan', projectId, lang, question,
        planId, page, assetId, pageCount, images, analysis: forQuestion(analysis),
        // Prepared sheets keep the complete page locally until the question
        // is known. Send only the relevant bounded excerpt, as on web.
        pages: passages(pages ?? [],question,page) }, controller);
      if (request.current !== controller) return;
      if (!result.text?.trim() || !Array.isArray(result.sources)) throw Error('MODEL');
      onChange({ planAnswer: { question, page, assetId: source.assetId, result }, ...(fromDraft ? { note: '' } : {}) });
      if (fromDraft) setFieldHeight(44);
      if (result.remaining !== undefined) onRemaining(result.remaining);
    } catch (reason) {
      if (request.current !== controller) return;
      const code = reason instanceof Error ? reason.message : 'NETWORK';
      if (code === 'SESSION' || code === 'FORBIDDEN') denied.current(code);
      else setFailure(Object.prototype.hasOwnProperty.call(copy.errors, code) ? copy.errors[code] : copy.errors.NETWORK);
    } finally {
      if (request.current === controller) {
        request.current = null;
        setSending(false);
      }
    }
  }

  function confirm(question: string, fromDraft = false) {
    if (blocked || !preview || !question.trim()) return;
    Keyboard.dismiss();
    Alert.alert(heading + ' · ' + question.trim().slice(0, 130), copy.plan.consent, [
      { text: copy.cancel, style: 'cancel' },
      { text: copy.plan.send, onPress: () => void submit(question.trim(), fromDraft, preview) },
    ]);
  }
  function select() {
    if (locked) return;
    Keyboard.dismiss();
    setChoosing(true);
  }
  function expand(mode?: 'page' | 'marker', source?: Evidence) {
    if (locked) return;
    Keyboard.dismiss();
    setSelected(undefined);
    setEvidence(source);
    setExpanded(mode);
  }
  function focusPin(pin: PlanPin) {
    if (locked) return;
    Keyboard.dismiss();
    setHidden(false);
    setSelected(pin.number);
    setChoosingPin(false);
    setExpanded('page');
  }
  if (exploring && pageForTools) return <MobilePlanTools online={online} tools={tools} actions={toolActions} preview={pageForTools} owner={owner}
    projectId={projectId} plans={props.plans} canEdit={props.canEdit} lang={lang} copy={copy} reader={reader}
    ask={blocked ? undefined : confirm} pins={layer.items} exit={() => setExploring(false)} focusPin={pin => { setExploring(false); focusPin(pin); }}
    onDenied={props.onDenied} onChanged={() => onChange({ planAnswer: undefined })} />;
  if (choosingPin) return <PinChooser copy={copy} labels={pins} items={layer.items} choose={focusPin}
    selected={selected} back={() => setChoosingPin(false)} />;
  if (choosing) return <PageChooser copy={copy} page={page} count={count} choose={next => {
    setChoosing(false);
    if (next === page) return;
    setSelected(undefined);
    setExpanded(undefined);
    setFailure('');
    onChange({ page: String(next), planAnswer: undefined });
  }} />;
  function retryRead() {
    if (props.retryCatalog) props.retryCatalog();
    retry(n => n + 1);
  }
  const image = preview?.images[0] ?? fallback?.image;
  const drawing = readError && !fallback ? <View style={p.status}>
    <Text style={s.warning} accessibilityRole="alert">{online ? readError : copy.plan.reconnect}</Text>
    <View style={s.wrap}>
      <Action title={copy.retry} onPress={retryRead} icon="reload" disabled={!online} />
      {(count > 1 || page > 1) && <Action title={copy.plan.select} onPress={select} icon="documents-outline" />}
    </View>
  </View> : image ? <PlanDrawing key={page + '-' + (fallback && !fallback.page ? 'local' : 'remote') + (expanded || '')} uri={image} page={page}
    layer={layer} labels={pins} hidden={hidden} current={current} focusPin={focusPin}
    closePin={() => setSelected(undefined)} toggle={() => { setSelected(undefined); setHidden(!hidden); }}
    list={() => { Keyboard.dismiss(); setChoosingPin(true); }} canAsk={!blocked}
    ask={pin => confirm(pins.question(pin.number))}
    count={count} marker={expanded === 'marker' && evidence ? evidence : answer?.result.marker}
    label={expanded === 'marker' && evidence ? evidence.label : answer?.question === copy.plan.entry ? copy.plan.entrance : copy.marker}
    copy={copy} expanded={expanded} select={select} locked={locked} expand={() => expand(expanded ? undefined : 'page')}
    onLoad={() => { if (preview || fallback?.page === page) setDecoded(image); }} onError={() => {
      setDecoded(undefined);
      setExpanded(undefined);
      if (fallback) setLocal(old=>old?.image===image?undefined:old);
      else { recentPages.clear(); setReadError(copy.errors.INPUT); }
    }} />
    : <View style={p.status}>
      <ActivityIndicator color={C.primary} />
      <Text style={s.sub} accessibilityLiveRegion="polite">{slow ? copy.plan.waiting : copy.plan.preview}</Text>
    </View>;
  if (expanded) return drawing;

  const canSend = !blocked && !!form.note.trim();
  return <>
    <View style={[s.grow, { minHeight: 0 }, split && { flexDirection: 'row' }]}>
      {split && <View style={{ width: '44%' }}>{drawing}</View>}
      <ScrollView ref={scroll} style={[s.grow, { minHeight: 0 }]} keyboardShouldPersistTaps="handled"
        contentContainerStyle={[s.centered, p.content]}>
        {!split && <View style={readError && !fallback ? { minHeight: 135 } : { height: previewHeight }}>{drawing}</View>}
        <View style={[p.card, short && p.short]}>
          {!!preview && !readError && !sending && <Action title={planLabels(lang).explore} icon="layers-outline"
            disabled={locked || !ready} onPress={() => { Keyboard.dismiss(); setIndexed(preview); setExploring(true); }} />}
          {!!failure && <Text accessibilityRole="alert" style={s.warning}>{failure}</Text>}
          {!!fallback && <Text accessibilityLiveRegion="polite" style={readError ? s.warning : s.sub}>
            {readError ? (online ? copy.plan.syncFailed + ' ' + readError : copy.plan.reconnect) : fallback.page ? copy.plan.analyzing : slow ? copy.plan.slow : copy.plan.current}
          </Text>}
          {fallback && !hidden && layer.items.length > 0 && <TouchableOpacity
            accessibilityRole="button" disabled={locked} style={[p.row, p.prompt]}
            onPress={() => { Keyboard.dismiss(); setChoosingPin(true); }}>
            <Ionicons name="location-outline" color={C.primary} size={20} />
            <View style={s.grow}>
              <Text style={s.strong}>{copy.plan.localPins}</Text>
              <Text style={s.sub}>{previewSummary(layer.items,lang)}{layer.partial ? ' · '+pins.partial : ''}</Text>
            </View>
            <Ionicons name="chevron-forward" color={C.primary} size={18} />
          </TouchableOpacity>}
          {fallback && slow && !readError && !fallback.page &&
            <Action title={copy.plan.stopRead} onPress={() => stopRead.current?.()} icon="close" />}
          {fallback && !!readError && <Action title={copy.retry} onPress={retryRead} icon="reload" disabled={!online} />}
          {!!preview && !readError && !!unavailable && <Text style={s.warning}>{unavailable}</Text>}
          {!!preview && !readError && props.retryCatalog && <Action title={copy.retry} onPress={props.retryCatalog} icon="reload" />}
          {sending ? <View style={p.status}>
            <ActivityIndicator color={C.primary} />
            <Text style={s.strong} accessibilityLiveRegion="polite">{copy.wait}</Text>
          </View> : answer ?
            <PlanAnswer lang={lang} focus={point => expand('marker', point)} key={answer.question} copy={copy} answer={answer} canExport={canExport}
              onSource={src => { if (!locked) onSource(src); }} zoom={() => expand('marker')}
              reset={() => { onChange({ planAnswer: undefined }); setFailure(''); }} />
            : <>
              <Action title={copy.launch.plan} icon="sparkles-outline" primary disabled={blocked}
                onPress={() => confirm(copy.launch.plan)} />
              {height >= 620 && <View style={p.row}>
                <View style={[s.grow, s.border]} /><Text style={s.sub}>{copy.plan.or}</Text><View style={[s.grow, s.border]} />
              </View>}
              {!short && <Text style={s.heading} accessibilityRole="header">{copy.plan.title}</Text>}
              <View>
                {[copy.plan.entry, copy.plan.dimensions, ...(layer.items.length > 1 ? [pins.clusters] : [])].map((question, i) =>
                  <TouchableOpacity key={question} accessibilityRole="button" disabled={blocked}
                    style={[s.border, p.row, p.prompt, short && { minHeight: 44, paddingVertical: 5 }, blocked && s.disabled]} onPress={() => confirm(question)}>
                    <Ionicons name={i === 2 ? 'location-outline' : i ? 'resize-outline' : 'enter-outline'} color={C.primary} size={21} />
                    <Text style={[s.strong, s.grow, short && p.sm, { color: C.primaryDark }]}>{question}</Text>
                    <Ionicons name="arrow-up-outline" style={{ transform: [{ rotate: '45deg' }] }} color={C.primary} size={18} />
                  </TouchableOpacity>)}
              </View>
            </>}
        </View>
      </ScrollView>
    </View>
    <View style={[s.border, p.footer, tiny && { paddingVertical: 2 }]}>
      {sending ? <Action title={copy.cancel} icon="close" onPress={cancel} /> : <>
        <View style={p.composer}>
          <DictationTextInput compactControls multiline scrollEnabled maxLength={4000} value={form.note}
            composer={{ language: lang, onActive: setListening }} accessibilityLabel={copy.pageQuestion}
            onChangeText={note => { setFailure(''); onChange({ note }); }} containerStyle={p.fieldBox}
            controlsStyle={{ marginTop: 0 }} placeholder={listening ? copy.briefListening : answer ? copy.plan.next : copy.briefShort}
            placeholderTextColor="#51647c" inputStyle={[p.field, { height: Math.min(tiny ? 52 : compact ? 78 : 110,
              Math.max(fieldHeight, Math.ceil(fontScale * 21) + 22)) }]}
            onContentSizeChange={({ nativeEvent }) => setFieldHeight(Math.max(44, Math.ceil(nativeEvent.contentSize.height)))} />
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.briefSend}
            accessibilityState={{ disabled: !canSend }} disabled={!canSend} onPress={() => confirm(form.note, true)}
            style={[p.send, !canSend && { backgroundColor: C.surface2 }]}>
            <Ionicons name="arrow-up" size={22} color={canSend ? 'white' : C.textSub} />
          </TouchableOpacity>
        </View>
        {!tiny && <Text style={p.notice} accessibilityLiveRegion="polite">
          {listening ? copy.briefListening : online ? copy.plan.notice : copy.offline}
        </Text>}
      </>}
    </View>
  </>;
}

const p = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  prompt: { minHeight: 50, paddingVertical: 9 },
  status: { flex: 1, padding: 14, gap: 12, justifyContent: 'center', alignItems: 'center' },
  sm: { ...s.strong, fontSize: 13, lineHeight: 18 },
  content: { padding: 0, gap: 0 },
  card: { backgroundColor: 'white', paddingHorizontal: 15, paddingTop: 16, paddingBottom: 8, gap: 9,
    flexGrow: 1, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderWidth: 1, borderColor: C.border },
  short: { paddingHorizontal: 10, paddingTop: 7, paddingBottom: 7, gap: 6 },
  tool: { flexDirection: 'row', gap: 6, alignItems: 'center', justifyContent: 'center', minWidth: 44, minHeight: 44 },
  zoom: { borderWidth: 1.5, borderColor: C.primary, backgroundColor: 'white' },
  footer: { width: '100%', maxWidth: 680, alignSelf: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: 'white' },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 5, borderColor: '#cbd7e8', borderWidth: 1, borderRadius: 14, padding: 3 },
  fieldBox: { flex: 1, width: 'auto', flexDirection: 'row-reverse', alignItems: 'flex-end', gap: 6 },
  field: { flex: 1, minWidth: 0, color: C.text, fontSize: 15, lineHeight: 21, paddingVertical: 10, paddingHorizontal: 3 },
  send: { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center', backgroundColor: C.primary },
  notice: { ...s.sub, textAlign: 'center', fontSize: 11, lineHeight: 15 },
});
