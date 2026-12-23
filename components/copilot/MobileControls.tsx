import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, FlatList, Platform, ScrollView, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as ImagePicker from 'expo-image-picker';
import { useTranslation } from 'react-i18next';
import { MediaImage } from '../MediaImage';
import { C } from '../../constants/colors';
import { excerpts, firstLine, type Defaults, type DraftKey } from '../../lib/copilot/mobileContext';
import type { Choice, Result, Source, Task } from '../../lib/copilot/contracts';
import type { Form } from '../../lib/copilot/mobileModel';
import { exportCopilotPdf } from '../../lib/copilot/mobileService';
import { SheetFocus } from './useSheetKeyboard';
import { summarySections } from '../../lib/copilot/summary';
import type { MobileCopy } from './mobileCopy';

type Icon = React.ComponentProps<typeof Ionicons>['name'];
export const icons: Record<Task, Icon> = {
  chat: 'chatbubbles-outline', dictate: 'mic-outline', photo: 'camera-outline', visit: 'clipboard-outline',
  verify: 'git-compare-outline', duplicates: 'copy-outline', summary: 'stats-chart-outline',
  delays: 'time-outline', reminder: 'mail-outline', plan: 'map-outline', search: 'documents-outline',
};

export function Action({ title, icon, onPress, primary, disabled, busy }: {
  title: string; icon: Icon; onPress(): void; primary?: boolean; disabled?: boolean; busy?: boolean;
}) {
  return (
    <TouchableOpacity style={[s.action, primary && s.primary, (disabled || busy) && s.disabled]}
      accessibilityRole="button" disabled={disabled || busy} accessibilityState={{ disabled, busy }} onPress={onPress}>
      {busy ? <ActivityIndicator color={primary ? 'white' : C.primary} /> :
        <Ionicons name={icon} size={19} color={primary ? 'white' : C.primary} />}
      <Text style={[s.strong, primary && s.white]}>{title}</Text>
    </TouchableOpacity>
  );
}

function fold(value: string) {
  return value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

export function Options({ copy, options, selected, pick, empty }: {
  copy: MobileCopy; options: Choice[]; selected: string; pick(id: string): void; empty?: string;
}) {
  const [query, setQuery] = useState('');
  const needle = fold(query.trim());
  const rows = options.filter(row => fold(row.label + ' ' + (row.detail ?? '')).includes(needle));
  return (
    <View style={[s.grow, s.spacing]}>
      <TextInput autoFocus={options.length > 10} style={s.input} value={query} onChangeText={setQuery}
        placeholder={copy.filter} placeholderTextColor={C.textSub} accessibilityLabel={copy.filter} />
      <FlatList keyboardShouldPersistTaps="handled" data={rows} keyExtractor={row => row.id}
        ListHeaderComponent={empty ? <Action title={empty} icon="apps-outline" onPress={() => pick('')} /> : null}
        ListEmptyComponent={<Text style={s.sub}>{copy.noResults}</Text>}
        renderItem={({ item }) => (
          <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: selected === item.id }}
            style={[s.item, s.border]} onPress={() => pick(item.id)}>
            <View style={s.grow}>
              <Text style={s.strong}>{item.label}</Text>
              {!!item.detail && <Text style={s.sub}>{item.detail}</Text>}
            </View>
            <Ionicons name={selected === item.id ? 'checkmark-circle' : 'ellipse-outline'} size={21} color={C.primary} />
          </TouchableOpacity>
        )} />
    </View>
  );
}

export function PhotoField({ copy, uri, label, onChange, existing }: {
  copy: MobileCopy; uri?: string; label: string; onChange(uri: string): void; existing: string[];
}) {
  const [busy, setBusy] = useState(false);
  async function pick(camera: boolean) {
    if (busy) return;
    setBusy(true);
    try {
      if (camera && !(await ImagePicker.requestCameraPermissionsAsync()).granted) {
        Alert.alert(copy.permission);
        return;
      }
      const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.9, exif: false };
      const result = await (camera ? ImagePicker.launchCameraAsync(options) : ImagePicker.launchImageLibraryAsync(options));
      if (!result.canceled && result.assets[0]?.uri) onChange(result.assets[0].uri);
    } catch { Alert.alert(copy.errors.INPUT); }
    finally { setBusy(false); }
  }
  return (
    <View style={s.stack}>
      <Text style={s.strong}>{label}</Text>
      {!!uri && <MediaImage accessibilityLabel={label} source={{ uri }} resizeMode="contain" style={s.image} />}
      {existing.some(src => src !== uri) && (
        <ScrollView horizontal contentContainerStyle={s.wrapPhotos}>
          {existing.map((src, i) => <TouchableOpacity key={i} onPress={() => onChange(src)}
            accessibilityLabel={label + ' ' + (i + 1)} accessibilityRole="button" accessibilityState={{ selected: src === uri }}>
            <MediaImage source={{ uri: src }} style={[s.thumb, src === uri && s.selected]} />
          </TouchableOpacity>)}
        </ScrollView>
      )}
      <View style={s.wrap}>
        {Platform.OS !== 'web' && <Action title={copy.camera} icon="camera-outline" onPress={() => pick(true)} disabled={busy} />}
        <Action title={copy.gallery} icon="images-outline" onPress={() => pick(false)} disabled={busy} />
      </View>
    </View>
  );
}

function Field({ checked, disabled, label, title, onChange }: {
  checked: boolean; disabled?: boolean; label: string; title?: string; onChange(): void;
}) {
  return <TouchableOpacity style={[s.item, s.border]} accessibilityRole="checkbox" disabled={disabled}
    accessibilityState={{ checked, disabled }} onPress={onChange}>
    <Ionicons name={disabled ? 'lock-closed-outline' : checked ? 'checkbox' : 'square-outline'} size={22} color={disabled ? C.textSub : C.primary} />
    <View style={s.grow}>
      <Text style={s.eyebrow}>{label}</Text>
      {!!title && <Text style={s.body}>{title}</Text>}
    </View>
  </TouchableOpacity>;
}

function DraftInput({ label, subject, value, onChange }: {
  label: string; subject: boolean; value: string; onChange(value: string): void;
}) {
  const field = React.useRef<TextInput>(null);
  const { focus, maxHeight } = React.useContext(SheetFocus);
  const [height, setHeight] = useState(80);
  const measure = React.useCallback<NonNullable<React.ComponentProps<typeof TextInput>['onContentSizeChange']>>(event => {
    const next = Math.min(360, Math.ceil(event.nativeEvent.contentSize.height));
    setHeight(previous => Math.max(previous, next));
  }, []);
  return <TextInput ref={field} onFocus={() => focus(field.current)} onBlur={() => focus(null)}
    style={[s.input, !subject && { minHeight: 60, height: Math.min(maxHeight, height), lineHeight: 23 }]}
    textAlignVertical="top" accessibilityLabel={label} multiline={!subject} value={value}
    onChangeText={onChange} scrollEnabled={subject || height >= maxHeight}
    onContentSizeChange={measure} />;
}

function SummaryFigures({ stats, copy }: { stats: NonNullable<Result['stats']>; copy: MobileCopy }) {
  const values = [
    [copy.countOpen, stats.active, C.primary],
    [copy.closed, stats.closed, C.closed],
    [copy.late, stats.overdue, stats.overdue ? '#ad3025' : C.primary],
    [copy.countCheck, stats.verification, C.primary],
  ] as const;
  return <View style={s.stack}>
    <View style={s.wrap}>
      {values.map(([label, count, color]) => (
        <View key={label} style={{ backgroundColor: C.surface2, padding: 10, borderRadius: 12, flexBasis: 105, flexGrow: 1 }}>
          <Text style={[s.heading, { color }]}>{count}</Text>
          <Text style={s.sub}>{label}</Text>
        </View>
      ))}
    </View>
    {stats.lateTasks > 0 && <Text style={s.strong}>{copy.countLateTasks} · {stats.lateTasks}</Text>}
  </View>;
}

export function Answer({ task, result, form, copy, siteName, lotName, onChange, onSource, onApply, canExport, defaults, attach, allowMarker }: {
  task: Task; result: Result; form: Form; copy: MobileCopy; siteName: string; lotName?: string;
  onChange(patch: Partial<Form>): void; onSource(source: Source): void; onApply?(fields: DraftKey[]): void;
  canExport: boolean; defaults?: Defaults; attach: boolean; allowMarker: boolean;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState(false);
  const [limit, setLimit] = useState(6);
  const draft = result.draft;
  const content = form.edited ?? result.text;
  const editable = task === 'visit' || task === 'reminder';
  const mail = firstLine(result.text);
  const parts = form.parts ?? (task === 'reminder' ? [mail.subject, mail.body] : result.text.split(/\n\s*\n/));
  function edit(index: number, value: string) {
    const next = parts.map((p, i) => i === index ? value : p);
    const edited = task === 'reminder' ? (next[0] ? copy.subject + ' : ' + next[0] + '\n\n' : '') + next[1] : next.join('\n\n');
    onChange({ parts: next, edited });
  }
  const labels: Record<DraftKey, string> = {
    title: copy.title, description: copy.description, priority: copy.priority, lotId: copy.lot,
    building: copy.building, level: copy.floor, zone: copy.zoneLabel, company: copy.choices.company, deadline: copy.deadline,
  };
  const skipped = form.skipped ?? [];
  const fields = (Object.keys(labels) as DraftKey[]).filter(key => draft?.[key]);
  const chosen = fields.filter(key => !defaults?.[key]?.trim() && !skipped.includes(key));
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);
  async function exportResult(pdf: boolean) {
    setBusy(true);
    try {
      if (pdf) await exportCopilotPdf(siteName, copy.titles[task], content, copy.human);
      else {
        const ok = await Clipboard.setStringAsync(content);
        if (!ok) throw new Error();
        setCopied(true);
      }
    } catch { Alert.alert(copy.errorShare); }
    finally { setBusy(false); }
  }
  return (
    <View style={[s.panel, s.spacing]}>
      <Text accessibilityLiveRegion="polite" style={s.eyebrow}>{result.mode === 'model' ? (task === 'summary' ? copy.summaryTitle : copy.ai) : copy.rules}</Text>
      {!!result.verdict && <Text style={s.heading}>{copy.verdict[result.verdict]}</Text>}
      {editable ? <>
        <View style={s.wrap}>
          <Text style={[s.strong, { flexBasis: 154, flexGrow: 1 }]}>{task === 'visit' ? copy.visitEditor : copy.edit}</Text>
          <Action icon={preview ? 'create-outline' : 'eye-outline'} title={preview ? copy.change : copy.reviewText} onPress={() => setPreview(!preview)} />
        </View>
        {preview ? <Text selectable style={s.body}>{content}</Text> : parts.map((value, i) => {
          const subject = task === 'reminder' && i === 0;
          const label = task === 'reminder' ? (subject ? copy.subject : copy.message) : copy.edit + ' ' + (i + 1);
          return <View style={s.stack} key={i}>
            {task === 'reminder' && <Text style={s.eyebrow}>{label}</Text>}
            <DraftInput label={label} subject={subject} value={value} onChange={v => edit(i, v)} />
          </View>;
        })}
        {task === 'reminder' && <Text style={s.sub}>{copy.noSend}</Text>}
      </> : task === 'summary' ? summarySections(result.text).map(({ title, body }, i) => (
        <View key={i} style={[s.stack, i > 0 && s.border, { paddingTop: i ? 12 : 0 }]}>
          {!!title && <Text accessibilityRole="header" style={s.strong}>{title}</Text>}
          <Text selectable style={s.body}>{body}</Text>
          {i === 0 && result.stats && <SummaryFigures stats={result.stats} copy={copy} />}
        </View>
      )) : <Text selectable style={s.body}>{result.text}</Text>}
      {!!draft && (
        <View style={s.inset}>
          <Text style={s.strong}>{copy.choose}</Text>
          {fields.map(key => {
            const locked = !!defaults?.[key]?.trim();
            const title = key === 'priority' ? t('reserveLabels.priority.' + draft.priority) : key === 'lotId' ? lotName : draft[key];
            return <Field key={key} label={labels[key]} checked={chosen.includes(key)} disabled={locked}
              title={locked ? copy.protected : title} onChange={() => onChange({                
skipped: skipped.includes(key)
                  ? skipped.filter(k => k !== key) : [...skipped, key]              
})} />;
          })}
          {attach && <Field label={copy.attach} checked={!form.omitPhoto} onChange={() => onChange({ omitPhoto: !form.omitPhoto })} />}
          {allowMarker && <Field label={copy.keepMarker} checked={!!form.useMarker}
            onChange={() => onChange({ useMarker: !form.useMarker })} />}
        </View>
      )}
      {task === 'verify' && <Text style={s.warning}>{copy.proceed}</Text>}
      {task === 'delays' && result.sources.some(src => src.expected != null) && <Text style={s.sub}>{copy.riskHint}</Text>}
      {!!result.warning && <Text style={s.warning}>{result.warning}</Text>}
      {(draft || task === 'verify' || task === 'plan') && <Text style={s.sub}>{copy.human}</Text>}
      {canExport && (
        <View style={s.wrap}>
          <Action icon={copied ? 'checkmark' : 'copy-outline'} title={copied ? copy.copied : copy.copy}
            onPress={() => exportResult(false)} disabled={busy || !content.trim()} />
          {(task === 'visit' || task === 'summary' || task === 'delays') &&
            <Action icon="document-text-outline" title={copy.pdf} onPress={() => exportResult(true)}
              disabled={busy || !content.trim()} />}
        </View>
      )}
      {result.sources.length > 0 && (
        <View>
          <Text style={s.strong}>{draft || task === 'duplicates' ? copy.matches : copy.sources}</Text>
          {result.sources.slice(0, limit).map((src, i) => (
            <TouchableOpacity key={i} style={[s.item, s.border]} accessibilityRole="button" onPress={() => onSource(src)}>
              <View style={s.grow}>
                <Text style={s.eyebrow}>{copy.choices[src.kind]}{src.page ? ' · ' + copy.page + ' ' + src.page : ''}</Text>
                <Text style={s.strong}>{src.label}</Text>
                {src.score != null && src.kind === 'reserve' && (draft || task === 'duplicates') &&
                  <Text style={s.sub}>{copy.similarity} · {src.score} / 100</Text>}
                {!!src.detail && (src.kind === 'document' ? <View style={s.inset}>
                  {!!src.page && <Text style={s.eyebrow}>{copy.quote}</Text>}
                  <Text style={s.body}>{excerpts(src, form.note).map(({ part, mark }, idx) => mark
                    ? <Text key={idx} style={{ backgroundColor: '#ffe4b9' }}>{part}</Text> : part)}</Text>
                </View> : <Text style={s.sub}>{src.detail}</Text>)}
                {src.kind === 'task' && src.progress != null && <View style={[s.stack, { marginTop: 8 }]}>
                  <View style={{ backgroundColor: C.border, borderRadius: 6, height: 8 }}>
                    <View style={{ backgroundColor: src.progress < (src.expected ?? 0) ? '#ba5400' : C.closed, height: 8, borderRadius: 6, width: `${src.progress}%` }} />
                    {src.expected != null && <View style={{ position: 'absolute', top: -3, height: 14, width: 2, backgroundColor: C.primary, left: `${src.expected}%` }} />}
                  </View>
                  <Text style={s.sub}>{copy.progress} {src.progress}%{src.expected != null ? ' · ' + copy.expected + ' ' + src.expected + '%' : ''}</Text>
                </View>}
              </View>
              <Ionicons name="chevron-forward" color={C.primary} size={18} />
            </TouchableOpacity>
          ))}
          {limit < result.sources.length && <Action title={copy.more} icon="add-outline" onPress={() => setLimit(limit + 8)} />}
        </View>
      )}
      {onApply && <Action title={copy.fill} primary icon="create-outline"
        disabled={!chosen.length && !(attach && !form.omitPhoto) && !(allowMarker && form.useMarker)} onPress={() => onApply(chosen)} />}
    </View>
  );
}

export const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: C.bg },
  grow: { flex: 1, minWidth: 0 },
  stack: { gap: 8 },
  panel: { backgroundColor: 'white', borderRadius: 16, borderWidth: 1, borderColor: C.border, paddingHorizontal: 14 },
  spacing: { gap: 12, padding: 14 },
  centered: { width: '100%', maxWidth: 680, alignSelf: 'center', flexGrow: 1, padding: 14, gap: 20 },
  inset: { backgroundColor: C.surface2, padding: 12, borderRadius: 12, gap: 6 },
  border: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border },
  heading: { color: C.primaryDark, fontFamily: 'Inter_700Bold', fontSize: 18, lineHeight: 24 },
  strong: { flexShrink: 1, color: C.primary, fontFamily: 'Inter_600SemiBold', fontSize: 15, lineHeight: 21 },
  body: { color: C.text, fontSize: 15, lineHeight: 23, fontFamily: 'Inter_400Regular' },
  sub: { color: '#475e79', fontSize: 13, lineHeight: 19, fontFamily: 'Inter_400Regular' },
  eyebrow: { color: C.primary, fontSize: 12, lineHeight: 18, fontFamily: 'Inter_700Bold' },
  warning: { color: '#844603', backgroundColor: '#fff5e7', padding: 10, borderRadius: 10, fontSize: 14, lineHeight: 20 },
  action: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minHeight: 46, gap: 8, paddingVertical: 10,
    backgroundColor: C.surface2, paddingHorizontal: 12, borderRadius: 12, flexShrink: 1
  },
  primary: { backgroundColor: C.primary },
  disabled: { opacity: 0.52 },
  white: { color: 'white' },
  input: {
    fontSize: 16, color: C.text, backgroundColor: C.inputBg, borderWidth: 1, borderColor: C.border,
    paddingHorizontal: 12, paddingVertical: 10, borderRadius: 12, minHeight: 48, textAlignVertical: 'top'
  },
  icon: { width: 36, height: 36, borderRadius: 11, backgroundColor: C.primaryBg, alignItems: 'center', justifyContent: 'center' },
  item: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 13, minHeight: 52 },
  wrap: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  image: { width: '100%', height: 170, backgroundColor: C.primaryDark, borderRadius: 12 },
  thumb: { height: 64, width: 64, borderRadius: 10 },
  wrapPhotos: { gap: 8 },
  selected: { borderWidth: 3, borderColor: C.primary },
});
