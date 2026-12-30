import React, { useRef, useState } from 'react';
import { ActivityIndicator, Alert, Keyboard, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { randomUUID } from 'expo-crypto';
import * as Clipboard from 'expo-clipboard';
import { HistoryBar, HistoryIssue, ThreadLabel, ThreadList } from './MobileHistory';
import { C } from '../../constants/colors';
import type { Input, Lang, Result, Source } from '../../lib/copilot/contracts';
import type { ConversationReply } from '../../lib/copilot/conversations';
import type { SummaryReport } from '../../lib/copilot/summary';
import { useSummaryThread } from '../../lib/copilot/useSummaryThread';
import { planChatSuggestions } from '../../lib/copilot/planChat';
import { newForm } from '../../lib/copilot/mobileModel';
import { callCopilot } from '../../lib/copilot/mobileService';
import DictationTextInput from '../DictationTextInput';
import { Answer, s } from './MobileControls';
import type { MobileCopy } from './mobileCopy';

export type ThreadActions = { back(): void; close(): void };
type Props = {
  actions: React.Ref<ThreadActions>; onClose(): void; onTitle(title: string): void;
  focus?: Input['focus']; contextLabel?: string; initialDraft?: string; unavailable?: string; planPage?: number; initialRemaining?: number;
  report?: SummaryReport; projectId: string; owner: string; lang: Lang; copy: MobileCopy;
  canExport: boolean; online: boolean; compact: boolean; tiny: boolean;
  onSource(source: Source): void; onDenied(reason: Error): void; onRefresh(): void;
};
type Brief = ReturnType<typeof useSummaryThread>['view'];

function Figures({ view, copy }: { view: Brief; copy: MobileCopy }) {
  return <View style={b.figures}>
    <View style={b.row}>
      <Text style={[s.strong, s.grow]} accessibilityRole="header">{view.heading} · {view.total}</Text>
      {view.percent !== null && <Text style={[s.sub, b.shrink]}>
        <Text style={b.percent}>{view.percent}{' % '}</Text>{copy.closed.toLowerCase()}
      </Text>}
    </View>
    {view.total > 0 ? <>
      <View style={b.chart} accessible={false}>
        {view.segments.map(item => item.count > 0 && <View key={item.key}
          style={{ backgroundColor: item.color, flex: item.count }} />)}
      </View>
      <View style={b.legend}>
        {view.segments.map(item => <View key={item.key} style={b.entry}>
          <View style={[b.dot, { backgroundColor: item.color }]} />
          <Text style={[s.sub, b.shrink]}><Text style={b.count}>{item.count} </Text>{item.label}</Text>
        </View>)}
      </View>
    </> : <Text style={s.sub}>{copy.briefEmpty}</Text>}
  </View>;
}

function ActionRow({ item, lang, onSource }: {
  item: Brief['priorities'][number]; lang: Lang; onSource: Props['onSource'];
}) {
  const { source, label, date, location } = item;
  const when = date && new Date(date + 'T12:00:00').toLocaleDateString(lang, {
    day: 'numeric', month: 'short', year: +date.slice(0, 4) === new Date().getFullYear() ? undefined : 'numeric',
  });
  const icon = source.kind === 'task' ? 'calendar-outline' : source.kind === 'visit' ? 'walk-outline' : 'flag-outline';
  return <TouchableOpacity style={[b.row, b.priority]} accessibilityRole="button" onPress={() => onSource(source)}>
    <View style={b.priorityIcon}><Ionicons name={icon} color={C.primary} size={17} /></View>
    <View style={s.grow}>
      <View style={b.row}>
        <Text style={[s.strong, s.grow, b.sm]}>{label}</Text>
        {!!when && <Text style={s.eyebrow}>{when}</Text>}
      </View>
      <Text style={s.sub} numberOfLines={2}>{source.label}</Text>
      {!!location && <Text style={b.location} numberOfLines={2}>{location}</Text>}
    </View>
    <Ionicons name="chevron-forward" color={C.primary} size={16} />
  </TouchableOpacity>;
}

function Reply({ result, copy, onSource, canExport }: {
  result: Result; copy: MobileCopy; onSource: Props['onSource']; canExport: boolean;
}) {
  const [links, setLinks] = useState(false);
  const [copied, setCopied] = useState(false);
  React.useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  async function copyReply() {
    try {
      if (!await Clipboard.setStringAsync(result.text)) throw new Error();
      setCopied(true);
    } catch { Alert.alert(copy.errorShare); }
  }
  return <View style={[s.panel, b.reply]}>
    <Text selectable accessibilityLiveRegion="polite" style={s.body}>{result.text}</Text>
    {!!result.warning && <Text style={s.warning}>{result.warning}</Text>}
    {(result.sources.length > 0 || canExport) && <>
      <View style={[b.row, s.border]}>
        {result.sources.length > 0 && <TouchableOpacity style={[b.row, b.link, s.grow]} accessibilityRole="button"
          accessibilityState={{ expanded: links }} onPress={() => setLinks(!links)}>
          <Ionicons name="link-outline" size={17} color={C.primary} />
          <Text style={b.sm}>{copy.sources} · {result.sources.length}</Text>
          <Ionicons name={links ? 'chevron-up' : 'chevron-down'} size={16} color={C.primary} />
        </TouchableOpacity>}
        {canExport && <TouchableOpacity style={b.copyButton} accessibilityRole="button"
          accessibilityLabel={copied ? copy.copied : copy.copy} onPress={copyReply}>
          <Ionicons name={copied ? 'checkmark' : 'copy-outline'} size={18} color={C.primary} />
        </TouchableOpacity>}
      </View>
      {links && result.sources.map((src, index) => <TouchableOpacity key={index} style={[b.row, b.link, s.border]}
        accessibilityRole="button" onPress={() => onSource(src)}>
        <Text style={[s.strong, s.grow, b.sm]}>{src.label}</Text>
        <Ionicons name="chevron-forward" size={16} color={C.primary} />
      </TouchableOpacity>)}
    </>}
  </View>;
}

export function MobileSummary({ report, copy, projectId, owner, lang, canExport, online, compact, tiny,
  onDenied, onRefresh, onSource, actions, onClose, onTitle, focus, contextLabel, initialDraft, unavailable: blocked, planPage, initialRemaining }: Props) {
  const { draft, setDraft, turns, busy, error, send, cancel, view, history, prompt, remaining: liveRemaining } = useSummaryThread({
    report, projectId, lang, focus, initialDraft, onDenied, planPage, newId: () => randomUUID(),
    request: (input, controller) => callCopilot<ConversationReply>(owner, input, controller),
  }, React);
  const remaining = liveRemaining ?? initialRemaining ?? report?.remaining;
  const unavailable = blocked ?? (remaining === 0 ? copy.errors.LIMIT : undefined);
  const { width, fontScale } = useWindowDimensions();
  React.useEffect(() => {
    onTitle(history.panel ? '' : history.selected?.title ?? '');
  }, [history.panel, history.selected?.title, onTitle]);
  const [details, setDetails] = useState(false);
  const [resumed, setResumed] = useState('');
  const [listening, setListening] = useState(false);
  const [height, setHeight] = useState(44);
  const field = useRef<TextInput>(null);
  const scroll = useRef<ScrollView>(null);
  const reveal = useRef(false);
  const revealDetails = useRef(false);
  const locked = busy || listening || history.loading;
  const stale = history.issue === 'conflict' || history.issue === 'missing';
  const disabled = !online || locked || stale || !!unavailable || !prompt.question || prompt.question.length > 4000;
  const maxHeight = tiny ? 54 : compact ? 86 : 114;
  const label = report && (!history.selected || history.selected.origin === 'summary') ? copy.briefAsk : copy.briefShort;
  const placeholder = (width - 140) / fontScale < 214 ? copy.briefShort : label;
  const suggest = !turns.length && !draft && !locked && online && !unavailable;
  const choose = (question: string) => { setDraft(question); field.current?.focus(); };
  const message = error && Object.prototype.hasOwnProperty.call(copy.errors, error.message)
    ? copy.errors[error.message] : copy.errors.NETWORK;

  function discardBefore(action: () => void) {
    Keyboard.dismiss();
    if (!draft.trim() || busy) return action();
    Alert.alert(copy.historyDiscard, copy.briefReplace, [
      { text: copy.keep, style: 'cancel' },
      { text: copy.historyDiscardAction, style: 'destructive', onPress: action },
    ]);
  }
  React.useImperativeHandle(actions, () => ({
    back() {
      if (history.panel) history.close();
      else if (busy) cancel();
      else discardBefore(onClose);
    },
    close: () => discardBefore(onClose),
  }));
  function openSource(source: Source) {
    if (!locked) discardBefore(() => onSource(source));
  }
  function fresh() {
    if (locked) return;
    discardBefore(() => {
      history.fresh();
      reveal.current = false;
      setResumed('');
      setHeight(44);
      setDetails(false);
      scroll.current?.scrollTo({ y: 0 });
      requestAnimationFrame(() => field.current?.focus());
    });
  }
  function submit() {
    if (disabled) return;
    Keyboard.dismiss();
    reveal.current = true;
    setHeight(44);
    void send();
  }
  const bar = <HistoryBar copy={copy} history={history} fresh={fresh} locked={locked} />;
  if (history.panel) return <>
    {bar}
    <ThreadList history={history} copy={copy} lang={lang} hasDraft={!!draft.trim()}
      resume={id => {
        reveal.current = true;
        setDetails(false);
        setResumed(id);
        history.resume(id);
      }} />
  </>;
  return <>
    {!tiny && bar}
    <ScrollView ref={scroll} style={[s.grow, { minHeight: 0 }]} keyboardShouldPersistTaps="handled"
      contentContainerStyle={[s.centered, b.content]}>
      {report ? <>
        {!!report.stats && <Figures view={view} copy={copy} />}
        <View style={[s.panel, b.card]}>
          <View style={b.row}>
            <Ionicons name={report.mode === 'model' ? 'sparkles-outline' : 'clipboard-outline'} size={18} color={C.primary} />
            <Text style={[s.strong, s.grow]} accessibilityRole="header">{report.mode === 'model' ? copy.summaryTitle : copy.rules}</Text>
            <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.refreshSummary} onPress={() => discardBefore(onRefresh)}
              style={[b.refresh, (!online || locked) && s.disabled]} disabled={!online || locked}>
              <Ionicons name="refresh-outline" size={19} color={C.primary} />
            </TouchableOpacity>
          </View>
          {!!view.highlight && <Text style={b.highlight} selectable>{view.highlight}</Text>}
          {!!report.warning && <Text style={s.warning}>{report.warning}</Text>}
          {!!report.stats?.lateTasks && <Text style={b.late}>{copy.countLateTasks} · {report.stats.lateTasks}</Text>}
          {!!view.priorities.length && <>
            <Text style={b.priorityLabel} accessibilityRole="header">{copy.briefPriorities}</Text>
            {view.priorities.map(item => <ActionRow key={item.source.kind + item.source.id} item={item}
              lang={lang} onSource={openSource} />)}
          </>}
          <TouchableOpacity style={[b.row, s.border, b.link]} accessibilityRole="button"
            accessibilityState={{ expanded: details }} onPress={() => {
              revealDetails.current = !details;
              setDetails(!details);
            }}>
            <Ionicons name="reader-outline" size={17} color={C.primary} />
            <Text style={[b.sm, s.grow]}>{copy.briefDetails}</Text>
            <Ionicons name={details ? 'chevron-up' : 'chevron-down'} size={16} color={C.primary} />
          </TouchableOpacity>
        </View>
        {details && <View onLayout={({ nativeEvent }) => {
          if (!revealDetails.current) return;
          revealDetails.current = false;
          scroll.current?.scrollTo({ y: Math.max(0, nativeEvent.layout.y - 60) });
        }}>
          <Answer task="summary" form={newForm()} result={{ ...report, warning: undefined }} copy={copy}
            siteName={report.siteName || ''} onChange={() => {}} onSource={openSource}
            canExport={canExport} attach={false} allowMarker={false} />
        </View>}
        {suggest && <View style={b.ideas}>
          {view.suggestions.map(question => <TouchableOpacity key={question} accessibilityRole="button"
            style={[b.idea, b.suggestion]} onPress={() => choose(question)}>
            <Text style={[b.sm, s.grow]}>{question}</Text>
            <Ionicons name="arrow-forward-outline" size={15} color={C.primary} />
          </TouchableOpacity>)}
        </View>}
      </> : !history.selected && !busy && <>
        {(focus || suggest) && <View style={[s.panel, b.topics]}>
          {focus && <View style={b.row}>
            <Ionicons name="link-outline" size={18} color={C.primary} />
            <Text style={[s.strong, s.grow]} numberOfLines={2}>{[copy.choices[focus.kind], prompt.pageLabel, contextLabel].filter(Boolean).join(' · ')}</Text>
          </View>}
          {suggest && <>
            <Text style={s.eyebrow}>{copy.suggestions}</Text>
            {focus?.kind === 'plan' ? <View style={b.ideas}>
              {planChatSuggestions[lang].map(({label, question}) =>
                <TouchableOpacity key={question} accessibilityRole="button" accessibilityLabel={question}
                  style={[b.idea, b.planSuggestion]} onPress={() => choose(question)}>
                  <Text style={[b.sm, s.grow]}>{label}</Text>
                </TouchableOpacity>)}
            </View> : [focus ? copy.contextQ : copy.hints.chat, copy.dueQ].map(question =>
              <TouchableOpacity key={question} accessibilityRole="button" style={[b.row, s.border, b.link]}
                onPress={() => choose(question)}>
                <Ionicons name="chatbubble-outline" size={16} color={C.primary} />
                <Text style={[b.sm, s.grow]}>{question}</Text>
                <Ionicons name="arrow-forward-outline" size={16} color={C.primary} />
              </TouchableOpacity>)}
          </>}
        </View>}
        {!draft && !history.issue && !locked && <TouchableOpacity accessibilityRole="button" style={[s.panel, b.resume]}
          onPress={() => { Keyboard.dismiss(); history.open(); }}>
          <Ionicons name="time-outline" size={21} color={C.primary} />
          <View style={s.grow}>
            <Text style={s.strong}>{copy.historyOpen}</Text>
            <Text style={s.sub}>{copy.historyPrivate}</Text>
          </View>
          <Ionicons name="chevron-forward" size={16} color={C.primary} />
        </TouchableOpacity>}
      </>}
      {history.selected && (resumed === history.selected.id || history.older) && <View style={s.stack}>
        <View style={b.row}><ThreadLabel item={history.selected} lang={lang} copy={copy} /></View>
        <Text style={s.sub}>{copy.historyPrior}</Text>
        {history.older && <TouchableOpacity style={b.idea} accessibilityRole="button"
          disabled={locked} onPress={() => history.previous()}>
          <Ionicons name="chevron-up" size={16} color={C.primary} />
          <Text style={b.sm}>{copy.historyEarlier}</Text>
        </TouchableOpacity>}
      </View>}
      {turns.map(({ question, result }, index) => <View key={String(history.selected?.id) + '-' +
        ((history.selected?.version ?? turns.length) - turns.length + index)} style={s.stack}
        onLayout={({ nativeEvent }) => {
          if (!reveal.current || index !== turns.length - 1 || busy || error) return;
          reveal.current = false;
          scroll.current?.scrollTo({ y: Math.max(0, nativeEvent.layout.y - 8), animated: false });
        }}>
        <Text selectable style={b.question}>{question}</Text>
        <Reply result={result} copy={copy} onSource={openSource} canExport={canExport} />
      </View>)}
      {!busy && typeof remaining === 'number' && <Text style={b.caption} accessibilityLiveRegion="polite">
        {remaining.toLocaleString(lang,{maximumFractionDigits:1})} {copy.neuronsLeft}
      </Text>}
      {busy && <View onLayout={() => scroll.current?.scrollToEnd()}>
        <Text style={b.question}>{prompt.question}</Text>
      </View>}
      {!!history.issue && <View onLayout={() => scroll.current?.scrollToEnd()}>
        <HistoryIssue history={history} copy={copy} locked={locked} />
      </View>}
      {!!error && !history.issue && <View style={s.stack} onLayout={() => scroll.current?.scrollToEnd()}>
        <Text accessibilityRole="alert" style={s.warning}>{message}</Text>
        <TouchableOpacity accessibilityRole="button" style={[b.idea, disabled && s.disabled]} disabled={disabled} onPress={submit}>
          <Ionicons name="reload" size={16} color={C.primary} /><Text style={b.sm}>{copy.retry}</Text>
        </TouchableOpacity>
      </View>}
    </ScrollView>
    <View style={[s.border, b.footer, tiny && { paddingVertical: 2 }]}>
      {unavailable ? <Text style={s.warning}>{unavailable}</Text> : busy ? <View style={b.row}>
        <ActivityIndicator color={C.primary} />
        <Text style={[s.sub, s.grow]} accessibilityLiveRegion="polite">{copy.wait}</Text>
        <TouchableOpacity style={b.idea} accessibilityRole="button" onPress={cancel}>
          <Text style={b.sm}>{copy.cancel}</Text>
        </TouchableOpacity>
      </View> : <>
        <View style={b.composer}>
          <DictationTextInput ref={field} value={draft} onChangeText={setDraft} maxLength={prompt.maxLength}
            compactControls multiline scrollEnabled dictationEnabled={!history.loading} composer={{ language: lang, onActive: setListening }}
            containerStyle={b.fieldBox} controlsStyle={b.mic} inputStyle={[b.field, { height: Math.min(maxHeight, Math.max(height, Math.ceil(fontScale * 21) + 22)) }]}
            placeholder={listening ? copy.briefListening : placeholder} placeholderTextColor="#51647c" accessibilityLabel={label}
            onContentSizeChange={({ nativeEvent }) => setHeight(Math.max(44, Math.ceil(nativeEvent.contentSize.height)))} />
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.briefSend}
            accessibilityState={{ disabled }} style={[b.send, disabled && b.inactive]} disabled={disabled} onPress={submit}>
            <Ionicons name="arrow-up" size={22} color={disabled ? '#647894' : 'white'} />
          </TouchableOpacity>
        </View>
        {!tiny && <Text accessibilityLiveRegion="polite" style={b.caption}>
          {listening ? copy.briefListening : online ? copy.briefNotice : copy.offline}
        </Text>}
      </>}
    </View>
  </>;
}

const b = StyleSheet.create({
  row: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  content: { padding: 12, paddingTop: 6, gap: 8 },
  topics: { paddingTop: 13, paddingBottom: 8, gap: 7 },
  resume: { flexDirection: 'row', paddingVertical: 13, gap: 8, alignItems: 'center' },
  copyButton: { width: 44, height: 44, marginRight: -8, alignItems: 'center', justifyContent: 'center' },
  shrink: { flexShrink: 1 },
  suggestion: { flex: 1, borderRadius: 13, paddingHorizontal: 10 },
  planSuggestion: { flexGrow: 1, flexBasis: '46%', paddingHorizontal: 7, borderRadius: 13 },
  figures: { borderWidth: 1, borderColor: C.border, padding: 13, borderRadius: 16, backgroundColor: 'white', gap: 10 },
  chart: { flexDirection: 'row', height: 10, borderRadius: 5, overflow: 'hidden' },
  legend: { flexDirection: 'row', flexWrap: 'wrap', rowGap: 5 },
  entry: { flexBasis: '50%', flexDirection: 'row', alignItems: 'center', gap: 7, paddingRight: 4 },
  dot: { height: 8, width: 8, borderRadius: 4 },
  count: { color: C.text, fontSize: 15, fontFamily: 'Inter_700Bold' },
  percent: { fontFamily: 'Inter_700Bold', fontSize: 16, color: '#007452' },
  card: { paddingHorizontal: 13 },
  refresh: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', marginRight: -10 },
  highlight: { ...s.body, fontSize: 14, lineHeight: 20, marginBottom: 8 },
  late: { ...s.eyebrow, color: '#ad3025', marginBottom: 6 },
  location: { ...s.sub, fontSize: 12, lineHeight: 17 },
  priorityLabel: { ...s.eyebrow, color: '#4c6080', marginTop: 4 },
  priority: { paddingVertical: 7, minHeight: 48 },
  priorityIcon: { width: 32, height: 32, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: C.surface2 },
  link: { minHeight: 44, paddingVertical: 6 },
  sm: { ...s.strong, fontSize: 13, lineHeight: 18 },
  ideas: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  idea: { flexDirection: 'row', flexShrink: 1, alignItems: 'center', minHeight: 44, justifyContent: 'center',
    paddingVertical: 5, paddingHorizontal: 12, borderWidth: 1, borderColor: '#cddbf0', backgroundColor: '#f6f9ff', borderRadius: 22, gap: 6 },
  reply: { paddingVertical: 12, gap: 8 },
  question: { ...s.body, alignSelf: 'flex-end', backgroundColor: C.primary, color: 'white', paddingHorizontal: 14,
    paddingVertical: 10, maxWidth: '90%', borderRadius: 16, borderBottomRightRadius: 5 },
  footer: { width: '100%', maxWidth: 680, alignSelf: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 6, backgroundColor: 'white' },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 5, backgroundColor: C.inputBg,
    borderColor: '#cbd7e8', borderWidth: 1, borderRadius: 23, padding: 3 },
  fieldBox: { flex: 1, width: 'auto', flexDirection: 'row-reverse', alignItems: 'flex-end', gap: 6 },
  field: { flex: 1, minWidth: 0, color: C.text, fontSize: 15, lineHeight: 21, paddingVertical: 10, paddingHorizontal: 3 },
  mic: { marginTop: 0 },
  send: { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center', backgroundColor: C.primary },
  inactive: { backgroundColor: '#e4ebf6' },
  caption: { ...s.sub, textAlign: 'center', fontSize: 11, lineHeight: 15 },
});
