import React, { useRef, useState } from 'react';
import { ActivityIndicator, Alert, Keyboard, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { C } from '../../constants/colors';
import type { Lang, Result, Source } from '../../lib/copilot/contracts';
import type { SummaryReport } from '../../lib/copilot/summary';
import { useSummaryThread } from '../../lib/copilot/useSummaryThread';
import { newForm } from '../../lib/copilot/mobileModel';
import { callCopilot } from '../../lib/copilot/mobileService';
import DictationTextInput from '../DictationTextInput';
import { Answer, s } from './MobileControls';
import type { MobileCopy } from './mobileCopy';

type Props = {
  report: SummaryReport; projectId: string; owner: string; lang: Lang; copy: MobileCopy;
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

function Reply({ result, copy, onSource }: { result: Result; copy: MobileCopy; onSource: Props['onSource'] }) {
  const [links, setLinks] = useState(false);
  return <View style={[s.panel, b.reply]}>
    <Text selectable accessibilityLiveRegion="polite" style={s.body}>{result.text}</Text>
    {!!result.warning && <Text style={s.warning}>{result.warning}</Text>}
    {result.sources.length > 0 && <>
      <TouchableOpacity style={[b.row, s.border, b.link]} accessibilityRole="button"
        accessibilityState={{ expanded: links }} onPress={() => setLinks(!links)}>
        <Ionicons name="link-outline" size={17} color={C.primary} />
        <Text style={[s.strong, s.grow, b.sm]}>{copy.sources} · {result.sources.length}</Text>
        <Ionicons name={links ? 'chevron-up' : 'chevron-down'} size={16} color={C.primary} />
      </TouchableOpacity>
      {links && result.sources.map((src, index) => <TouchableOpacity key={index} style={[b.row, b.link, s.border]}
        accessibilityRole="button" onPress={() => onSource(src)}>
        <Text style={[s.strong, s.grow, b.sm]}>{src.label}</Text>
        <Ionicons name="chevron-forward" size={16} color={C.primary} />
      </TouchableOpacity>)}
    </>}
  </View>;
}

export function MobileSummary({ report, copy, projectId, owner, lang, canExport, online, compact, tiny,
  onDenied, onRefresh, onSource }: Props) {
  const { draft, setDraft, turns, busy, error, send, cancel, view } = useSummaryThread({
    report, projectId, lang, onDenied, request: (input, controller) => callCopilot<Result>(owner, input, controller),
  }, React);
  const { width, fontScale } = useWindowDimensions();
  const [details, setDetails] = useState(false);
  const [listening, setListening] = useState(false);
  const [height, setHeight] = useState(44);
  const field = useRef<TextInput>(null);
  const scroll = useRef<ScrollView>(null);
  const reveal = useRef(false);
  const revealDetails = useRef(false);
  const disabled = !online || busy || listening || !draft.trim();
  const maxHeight = tiny ? 54 : compact ? 86 : 114;
  const placeholder = (width - 140) / fontScale < 214 ? copy.briefShort : copy.briefAsk;
  const message = error && Object.prototype.hasOwnProperty.call(copy.errors, error.message)
    ? copy.errors[error.message] : copy.errors.NETWORK;

  function refresh() {
    if (busy || listening || !online) return;
    Keyboard.dismiss();
    if (!draft.trim() && !turns.length) return onRefresh();
    Alert.alert(copy.refreshSummary, copy.briefReplace, [
      { text: copy.keep, style: 'cancel' },
      { text: copy.refreshSummary, style: 'destructive', onPress: onRefresh },
    ]);
  }
  function submit() {
    if (disabled) return;
    Keyboard.dismiss();
    reveal.current = true;
    setHeight(44);
    void send();
  }
  return <>
    <ScrollView ref={scroll} style={[s.grow, { minHeight: 0 }]} keyboardShouldPersistTaps="handled"
      contentContainerStyle={[s.centered, b.content]}>
      {!!report.stats && <Figures view={view} copy={copy} />}
      <View style={[s.panel, b.card]}>
        <View style={b.row}>
          <Ionicons name={report.mode === 'model' ? 'sparkles-outline' : 'clipboard-outline'} size={18} color={C.primary} />
          <Text style={[s.strong, s.grow]} accessibilityRole="header">{report.mode === 'model' ? copy.summaryTitle : copy.rules}</Text>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.refreshSummary} onPress={refresh}
            style={[b.refresh, (!online || busy || listening) && s.disabled]} disabled={!online || busy || listening}>
            <Ionicons name="refresh-outline" size={19} color={C.primary} />
          </TouchableOpacity>
        </View>
        {!!view.highlight && <Text style={b.highlight} selectable>{view.highlight}</Text>}
        {!!report.warning && <Text style={s.warning}>{report.warning}</Text>}
        {!!report.stats?.lateTasks && <Text style={b.late}>{copy.countLateTasks} · {report.stats.lateTasks}</Text>}
        {!!view.priorities.length && <>
          <Text style={b.priorityLabel} accessibilityRole="header">{copy.briefPriorities}</Text>
          {view.priorities.map(item => <ActionRow key={item.source.kind + item.source.id} item={item}
            lang={lang} onSource={onSource} />)}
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
          siteName={report.siteName || ''} onChange={() => {}} onSource={onSource}
          canExport={canExport} attach={false} allowMarker={false} />
      </View>}
      {!turns.length && !draft && !busy && !listening && online && <View style={b.ideas}>
        {view.suggestions.map(question => <TouchableOpacity key={question} accessibilityRole="button"
          style={[b.idea, b.suggestion]} onPress={() => { setDraft(question); field.current?.focus(); }}>
          <Text style={[b.sm, s.grow]}>{question}</Text>
          <Ionicons name="arrow-forward-outline" size={15} color={C.primary} />
        </TouchableOpacity>)}
      </View>}
      {turns.map(({ question, result }, index) => <View key={index} style={s.stack}
        onLayout={({ nativeEvent }) => {
          if (!reveal.current || index !== turns.length - 1 || busy || error) return;
          reveal.current = false;
          scroll.current?.scrollTo({ y: Math.max(0, nativeEvent.layout.y - 8) });
        }}>
        <Text selectable style={b.question}>{question}</Text>
        <Reply result={result} copy={copy} onSource={onSource} />
      </View>)}
      {busy && <View onLayout={() => scroll.current?.scrollToEnd()}>
        <Text style={b.question}>{draft.trim()}</Text>
      </View>}
      {!!error && <View style={s.stack} onLayout={() => scroll.current?.scrollToEnd()}>
        <Text accessibilityRole="alert" style={s.warning}>{message}</Text>
        <TouchableOpacity accessibilityRole="button" style={[b.idea, disabled && s.disabled]} disabled={disabled} onPress={submit}>
          <Ionicons name="reload" size={16} color={C.primary} /><Text style={b.sm}>{copy.retry}</Text>
        </TouchableOpacity>
      </View>}
    </ScrollView>
    <View style={[s.border, b.footer, tiny && { paddingVertical: 2 }]}>
      {busy ? <View style={b.row}>
        <ActivityIndicator color={C.primary} />
        <Text style={[s.sub, s.grow]} accessibilityLiveRegion="polite">{copy.wait}</Text>
        <TouchableOpacity style={b.idea} accessibilityRole="button" onPress={cancel}>
          <Text style={b.sm}>{copy.cancel}</Text>
        </TouchableOpacity>
      </View> : <>
        <View style={b.composer}>
          <DictationTextInput ref={field} value={draft} onChangeText={setDraft} maxLength={4000}
            compactControls multiline scrollEnabled composer={{ language: lang, onActive: setListening }}
            containerStyle={b.fieldBox} controlsStyle={b.mic} inputStyle={[b.field, { height: Math.min(maxHeight, Math.max(height, Math.ceil(fontScale * 21) + 22)) }]}
            placeholder={listening ? copy.briefListening : placeholder} placeholderTextColor="#51647c" accessibilityLabel={copy.briefAsk}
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
  content: { padding: 12, gap: 10 },
  shrink: { flexShrink: 1 },
  suggestion: { flex: 1, borderRadius: 13, paddingHorizontal: 10 },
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
  footer: { width: '100%', maxWidth: 680, alignSelf: 'center', gap: 4, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: 'white' },
  composer: { flexDirection: 'row', alignItems: 'flex-end', gap: 5, backgroundColor: C.inputBg,
    borderColor: '#cbd7e8', borderWidth: 1, borderRadius: 23, padding: 3 },
  fieldBox: { flex: 1, width: 'auto', flexDirection: 'row-reverse', alignItems: 'flex-end', gap: 6 },
  field: { flex: 1, minWidth: 0, color: C.text, fontSize: 15, lineHeight: 21, paddingVertical: 10, paddingHorizontal: 3 },
  mic: { marginTop: 0 },
  send: { width: 44, height: 44, borderRadius: 22, justifyContent: 'center', alignItems: 'center', backgroundColor: C.primary },
  inactive: { backgroundColor: '#e4ebf6' },
  caption: { ...s.sub, textAlign: 'center', fontSize: 11, lineHeight: 15 },
});
