import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AppState, FlatList, Image, Keyboard, Platform, Pressable, StyleSheet, Text, TextInput, View, type ViewToken } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { C } from '@/constants/colors';
import { useAuth } from '@/context/AuthContext';
import { peekPickerPlan } from '@/lib/planCache';
import type { SitePlan } from '@/constants/types';
import { MediaImage } from '@/components/MediaImage';
import { PickerPlanSheet } from '../copilot/MobileCopilot';
import { mobileCopy } from '../copilot/mobileCopy';
import { observePlanChoice } from '../../lib/planReadPriority';
import { selectedPlanReader } from '../../lib/copilot/mobileService';
import type { Lang } from '../../lib/copilot/contracts';
import { mayReadFromPicker, pickerReaderKey } from '../../lib/copilot/planSelection';
import PdfPlanViewer, { type PdfPlanViewerHandle } from '@/components/PdfPlanViewer';
import { matchesPlan, planTabName, type planCopy, type planPosition } from './planControls';

type Copy = ReturnType<typeof planCopy>;
type Position = ReturnType<typeof planPosition<SitePlan>>;

export function PlanNavigation({ copy, position, onSelect, onOpen, disabled }: {
  copy: Copy; position: Position; onSelect: (id: string) => void; onOpen: () => void; disabled: boolean;
}) {
  const { current, previous, next, count } = position;
  const name = current ? planTabName(current.name) : '';
  const progress = position.position + '/' + count;
  const title = current ? copy.plan + ' ' + name : copy.choose;
  const arrow = (back: boolean, to?: SitePlan) => (
    <Pressable accessibilityRole="button" accessibilityLabel={back ? copy.previous : copy.next}
      disabled={!to || disabled} accessibilityState={{ disabled: !to || disabled }}
      onPress={() => to && onSelect(to.id)}
      style={({ pressed }) => [s.arrow, pressed && s.pressed, (!to || disabled) && s.dim]}>
      <Ionicons name={back ? 'chevron-back' : 'chevron-forward'} size={21} color={C.primary} />
    </Pressable>
  );
  return <View style={s.nav}>
    {count > 1 && arrow(true, previous)}
    <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled }}
      accessibilityLabel={current ? [copy.choose, title, progress].join(' · ') : title}
      onPress={onOpen} style={({ pressed }) => [s.target, pressed && s.pressed, disabled && s.dim]}>
      <View style={s.title}>
        <View style={s.textColumn}>
          <Text style={s.name} numberOfLines={1} ellipsizeMode="middle" maxFontSizeMultiplier={1.5}>{title}</Text>
          {!!current && <Text style={s.index} numberOfLines={1} maxFontSizeMultiplier={1.4}
            accessibilityLiveRegion="polite">{progress}{current.level ? ' · ' + current.level : ''}</Text>}
        </View>
        <Ionicons name="chevron-down" size={16} color={C.primary} />
      </View>
    </Pressable>
    {count > 1 && arrow(false, next)}
  </View>;
}

const pdf = (p: SitePlan) => !!p.uri && !p.fileDeletedAt && (
  p.fileType === 'pdf' || (!p.fileType && /\.pdf\b|application\/pdf/i.test(p.uri)));
const identity = (p: SitePlan) => JSON.stringify([p.id, p.uri, p.revisionCode, p.revisionNumber]);
const ignore = () => {};

const thumbnailVisibility = { minimumViewTime: 180, itemVisiblePercentThreshold: 5 };

// A native picker never authorizes or downloads a PDF. Render thumbnails
// only from a file in this user's private plan store. Selection still opens
// the real plan in its regular viewer, with all the usual access checks.
function ThumbnailJob({ plan, done }: { plan: SitePlan; done: (key: string, value: string | null) => void }) {
  const ref = useRef<PdfPlanViewerHandle>(null);
  const owner = useAuth().user?.id;
  const [local, setLocal] = useState<string>();
  const started = useRef(false);
  const key = identity(plan);
  const alive = useRef(false);
  useEffect(() => {
    alive.current = true;
    const timeout = setTimeout(() => {
      alive.current = false;
      done(key, null);
    }, 12000);
    if (Platform.OS !== 'web') {
      void peekPickerPlan(plan.uri!, owner).then(uri => {
        if (!alive.current) return;
        if (uri) setLocal(uri);
        else done(key, null);
      });
    }
    return () => { alive.current = false; clearTimeout(timeout); };
  }, [key, done, plan.uri, owner]);
  async function ready() {
    if (started.current || !alive.current) return;
    started.current = true;
    const data = await ref.current?.captureImageDataUrl().catch(() => null);
    if (alive.current) done(key, data && data.length < 300000 ? data : null);
  }
  const source = Platform.OS === 'web' ? plan.uri : local;
  if (!source) return null;
  return <View pointerEvents="none" style={s.hidden} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
    <PdfPlanViewer ref={ref} planId={'thumb:' + plan.id} planUri={source} onReady={ready}
      reserves={[]} pinNumberMap={new Map()} canCreate={false} canMovePins={false} canAnnotate={false}
      onPlanTap={ignore} onAnnotationsChange={ignore} onReserveSelect={ignore} />
  </View>;
}

export function PlanPicker(props: React.ComponentProps<typeof ScopedPlanPicker>) {
  const { user } = useAuth();
  return <ScopedPlanPicker key={JSON.stringify([user?.id, user?.organizationId, user?.role, props.reader?.projectId, props.reader?.lang])} {...props} />;
}

function ScopedPlanPicker({ copy, plans, all, scopeTitle, currentId, counts, choose, short, reader }: {
  copy: Copy; plans: SitePlan[]; all: SitePlan[]; scopeTitle?: string; currentId: string | null;
  counts: Map<string, number>; choose(plan: SitePlan, site: boolean): void; short: boolean;
  reader?: { projectId: string; lang: Lang; leave(): void };
}) {
  const owner = useAuth().user?.id;
  const project = reader?.projectId, lang = reader?.lang;
  const selection = useMemo(() => owner && project && lang
    ? selectedPlanReader(owner, project, lang) : undefined, [owner, project, lang]);
  const [picked, setPicked] = useState<string>();
  const chosen = picked && project ? all.find(p => mayReadFromPicker(p, project) && pickerReaderKey(p) === picked) : undefined;
  const title = useMemo(() => lang && mobileCopy(lang).titles.plan, [lang]);
  const close = useCallback(() => { selection?.cancel(); setPicked(undefined); }, [selection]);
  useEffect(() => {
    if (!selection) return;
    const sub = AppState.addEventListener('change', state => { if (state !== 'active') selection.cancel(); });
    return () => { sub.remove(); selection.cancel(); };
  }, [selection]);
  useEffect(() => {
    if (!selection || picked) return;
    return observePlanChoice(onState => AppState.addEventListener('change', onState));
  }, [selection, picked]);
  useEffect(() => { if (picked && !chosen) close(); }, [picked, chosen, close]);
  function read(plan: SitePlan) {
    if (picked || !selection || !project || !mayReadFromPicker(plan, project) || AppState.currentState !== 'active') return;
    Keyboard.dismiss();
    selection.select(plan);
    setPicked(pickerReaderKey(plan));
  }
  const [wholeSite, setWholeSite] = useState(false);
  const [query, setQuery] = useState('');
  const [previews, setPreviews] = useState(() => new Map<string, string | null>());
  const [visible, setVisible] = useState<string[]>([]);
  const list = useRef<FlatList<SitePlan>>(null);
  const results = useMemo(() => (wholeSite ? all : plans).filter(plan => matchesPlan(plan, query)),
    [wholeSite, all, plans, query]);
  const viewable = useCallback(({ viewableItems }: { viewableItems: ViewToken<SitePlan>[] }) => {
    const ids = viewableItems.map(row => row.item.id);
    setVisible(old => old.length === ids.length && old.every((id, i) => ids[i] === id) ? old : ids);
  }, []);
  const save = useCallback((key: string, data: string | null) => {
    setPreviews(old => {
      const updated = new Map(old);
      updated.set(key, data);
      if (updated.size > 24) updated.delete(updated.keys().next().value!);
      return updated;
    });
  }, []);
  const job = results.find(plan => visible.includes(plan.id) && pdf(plan) && !previews.has(identity(plan)));
  function scope(label: string, count: number, site: boolean) {
    const active = site === wholeSite;
    return <Pressable accessibilityRole="button" accessibilityState={{ selected: active }}
      onPress={() => { setWholeSite(site); list.current?.scrollToOffset({ offset: 0, animated: false }); }}
      style={[s.segment, active && s.active]}>
      <Text style={[s.segmentText, active && s.chosen]} maxFontSizeMultiplier={1.3}
        numberOfLines={2}>{label} ({count})</Text>
    </Pressable>;
  }
  return <>
    {!!scopeTitle && <View style={s.segments}>
      {scope(scopeTitle, plans.length, false)}{scope(copy.site, all.length, true)}
    </View>}
    <View style={s.search}>
      <Ionicons name="search-outline" size={18} color={C.textSub} />
      <TextInput value={query} onChangeText={value => {
        setQuery(value);
        list.current?.scrollToOffset({ offset: 0, animated: false });
      }} style={s.input} placeholder={copy.search} placeholderTextColor={C.textSub}
        autoCapitalize="none" autoCorrect={false} accessibilityLabel={copy.search} clearButtonMode="while-editing" />
    </View>
    <FlatList ref={list} data={results} keyExtractor={plan => plan.id} style={s.list}
      keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" initialNumToRender={6}
      onViewableItemsChanged={viewable} viewabilityConfig={thumbnailVisibility} windowSize={3} extraData={previews}
      ListEmptyComponent={<Text style={s.detail}>{copy.empty}</Text>}
      renderItem={({ item: plan }) => {
        const selected = plan.id === currentId;
        const count = counts.get(plan.id) ?? 0;
        const preview = previews.get(identity(plan));
        const subtitle = [plan.building, plan.level, plan.revisionCode].filter(Boolean).join(' · ');
        const direct = selection && title && project && mayReadFromPicker(plan, project);
        const label = [plan.name, subtitle].filter(Boolean).join(', ');
        return <View style={s.row}>
          <Pressable accessibilityRole="button" accessibilityState={{ selected }}
          accessibilityLabel={[plan.name, subtitle, copy.open(count)].filter(Boolean).join(', ')}
          onPress={() => choose(plan, wholeSite)}
          style={({ pressed }) => [s.item, selected && s.active, pressed && s.pressed, short && s.tight]}>
          <View style={s.preview}>
            {preview ? <Image source={{ uri: preview }} style={s.image} resizeMode="contain" /> :
              plan.uri && !plan.fileDeletedAt && !pdf(plan) && plan.fileType !== 'dxf' &&
                (Platform.OS === 'web' || plan.fileType === 'image' || /\.(?:png|jpe?g|webp|gif|bmp)(?:$|[?#])/i.test(plan.uri))
              ? <MediaImage key={identity(plan)} source={{ uri: plan.uri }} style={s.image} resizeMode="contain" />
              : <Ionicons name={pdf(plan) ? 'document-outline' : 'map-outline'} size={21} color={C.textSub} />}
          </View>
          <View style={s.textColumn}>
            <Text style={[s.itemTitle, selected && s.chosen]} numberOfLines={2} ellipsizeMode="middle">{plan.name}</Text>
            {!!subtitle && <Text style={s.detail} numberOfLines={1}>{subtitle}</Text>}
            <Text style={s.count} numberOfLines={2}>{copy.open(count)}</Text>
          </View>
          {selected && <Ionicons name="checkmark-circle" size={20} color={C.primary} />}
          </Pressable>
          {direct && <Pressable accessibilityRole="button" accessibilityLabel={[title, label].join(' · ')}
            onPress={() => read(plan)} style={({ pressed }) => [s.reader, pressed && s.pressed]}>
            <Ionicons name="book-outline" size={18} color={C.primary} />
            <Text style={s.readText} maxFontSizeMultiplier={1.3}>{lang === 'es' ? 'Leer' : lang === 'en' ? 'Read' : 'Lire'}</Text>
          </Pressable>}
        </View>;
      }} />
    {!chosen && !!job && <ThumbnailJob key={identity(job)} plan={job} done={save} />}
    {chosen && reader && selection && <PickerPlanSheet projectId={reader.projectId} targetId={chosen.id}
      name={chosen.name} selection={selection} close={close} leave={reader.leave} />}
  </>;
}

const s = StyleSheet.create({
  nav: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center' },
  arrow: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center', borderRadius: 12 },
  target: { flex: 1, minWidth: 0, minHeight: 48, justifyContent: 'center', borderRadius: 10 },
  title: { flexDirection: 'row', alignItems: 'center', backgroundColor: C.primaryBg, gap: 5,
    borderRadius: 10, paddingHorizontal: 9, paddingVertical: 4 },
  textColumn: { flex: 1, minWidth: 0 },
  name: { fontSize: 14, fontFamily: 'Inter_700Bold', color: C.primary },
  index: { fontSize: 11, fontFamily: 'Inter_500Medium', color: C.textSub },
  pressed: { opacity: 0.62 },
  dim: { opacity: 0.34 },
  list: { flex: 1, minHeight: 0 },
  segments: { flexDirection: 'row', alignItems: 'stretch', gap: 4 },
  segment: { flex: 1, minWidth: 0, minHeight: 48, paddingHorizontal: 4, justifyContent: 'center',
    borderWidth: 1, borderRadius: 10, borderColor: C.border, backgroundColor: C.surface },
  segmentText: { fontSize: 12, fontFamily: 'Inter_600SemiBold', textAlign: 'center', color: C.textSub },
  active: { backgroundColor: C.primaryBg, borderColor: C.primary + '70' },
  chosen: { color: C.primary },
  search: { backgroundColor: C.surface2, paddingHorizontal: 10, borderRadius: 10, gap: 8,
    flexDirection: 'row', alignItems: 'center' },
  input: { flex: 1, minWidth: 0, minHeight: 48, fontSize: 14, color: C.text },
  row: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  reader: { minWidth: 48, minHeight: 52, borderRadius: 12, padding: 5, justifyContent: 'center',
    alignItems: 'center', gap: 2, backgroundColor: C.primaryBg },
  readText: { fontSize: 11, color: C.primary, fontFamily: 'Inter_600SemiBold' },
  item: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 10, padding: 9, borderRadius: 12,
    borderWidth: 1, borderColor: 'transparent', marginBottom: 3, minHeight: 70 },
  tight: { paddingVertical: 4, minHeight: 58 },
  itemTitle: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: C.text },
  detail: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textSub },
  count: { fontSize: 11, fontFamily: 'Inter_500Medium', color: C.primary, marginTop: 2 },
  preview: { width: 60, height: 44, overflow: 'hidden', justifyContent: 'center', alignItems: 'center',
    backgroundColor: '#fff', borderRadius: 6, borderWidth: 1, borderColor: C.border },
  image: { width: 58, height: 42 },
  hidden: { position: 'absolute', width: 160, height: 198, opacity: 0, left: -1000 },
});
