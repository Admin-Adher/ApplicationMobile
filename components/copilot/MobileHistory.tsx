import React from 'react';
import { ActivityIndicator, Alert, FlatList, Keyboard, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { C } from '../../constants/colors';
import type { Lang } from '../../lib/copilot/contracts';
import type { useSummaryThread } from '../../lib/copilot/useSummaryThread';
import { s } from './MobileControls';
import type { MobileCopy } from './mobileCopy';

type History = ReturnType<typeof useSummaryThread>['history'];
type Item = History['items'][number];
type Props = { history: History; copy: MobileCopy };

function dateLabel(value: string, lang: Lang) {
  const date = new Date(value);
  return date.toLocaleString(lang, {
    day: 'numeric', month: 'short',
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

export function HistoryBar({ copy, history, locked, fresh }: Props & { locked: boolean; fresh(): void }) {
  const { width, fontScale } = useWindowDimensions();
  const narrow = width < 304 * fontScale;
  return <View style={h.bar}>
    <TouchableOpacity style={[h.action, locked && s.disabled]} accessibilityRole="button"
      disabled={locked} onPress={() => {
        Keyboard.dismiss();
        if (history.panel) history.close();
        else history.open();
      }}>
      <Ionicons name={history.panel ? 'arrow-back' : 'time-outline'} size={18} color={C.primary} />
      <Text style={h.label}>{history.panel ? copy.back : copy.history}</Text>
    </TouchableOpacity>
    {!!history.loading && <ActivityIndicator size="small" color={C.primary} />}
    <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.historyNew}
      style={[h.action, locked && s.disabled]} disabled={locked} onPress={fresh}>
      <Ionicons name="create-outline" size={18} color={C.primary} />
      {(!narrow || history.panel) && <Text style={h.label}>{copy.historyNew}</Text>}
    </TouchableOpacity>
  </View>;
}

export function HistoryIssue({ history, copy, locked }: Props & { locked?: boolean }) {
  if (!history.issue) return null;
  return <View style={h.issue}>
    <Text accessibilityRole="alert" style={s.warning}>{copy.historyIssue[history.issue]}</Text>
    <TouchableOpacity accessibilityRole="button" style={h.action} disabled={history.loading || locked}
      onPress={() => { Keyboard.dismiss(); history.open(); }}>
      <Ionicons name="refresh-outline" size={17} color={C.primary} />
      <Text style={h.label}>{history.panel ? copy.retry : copy.history}</Text>
    </TouchableOpacity>
  </View>;
}

export function ThreadLabel({ copy, lang, item }: { copy: MobileCopy; lang: Lang; item: Item }) {
  return <View style={s.grow}>
    <Text style={h.title} numberOfLines={2}>{item.title}</Text>
    <Text style={h.meta}>{copy.historyTypes[item.origin]} · {dateLabel(item.updatedAt, lang)}</Text>
  </View>;
}

export function ThreadList({ history, copy, lang, hasDraft, resume }: Props & {
  lang: Lang; hasDraft: boolean; resume(id: string): void;
}) {
  function confirmDelete(item: Item) {
    Alert.alert(copy.historyRemove, [item.title, copy.historyRemoveHint].join('\n\n'), [
      { text: copy.cancel, style: 'cancel' },
      { text: copy.historyRemove, style: 'destructive', onPress: () => history.remove(item.id) },
    ]);
  }
  return <FlatList style={s.grow} contentContainerStyle={[s.centered, { gap: 8 }]}
    data={history.items} keyExtractor={item => item.id} keyboardShouldPersistTaps="handled"
    ListHeaderComponent={<View style={s.stack}>
      <Text style={s.strong} accessibilityRole="header">{copy.historyPrivate}</Text>
      {hasDraft && <Text style={s.sub}>{copy.historyDraft}</Text>}
      <HistoryIssue history={history} copy={copy} />
    </View>}
    ListEmptyComponent={!history.loading && !history.issue ? <Text style={s.sub}>{copy.historyEmpty}</Text> : null}
    ListFooterComponent={history.more ? <TouchableOpacity accessibilityRole="button"
      style={h.action} disabled={history.loading} onPress={history.next}>
      <Ionicons name="chevron-down" size={16} color={C.primary} />
      <Text style={h.label}>{copy.historyMore}</Text>
    </TouchableOpacity> : null}
    renderItem={({ item }) => {
      const current = item.id === history.selected?.id;
      return <View style={[s.panel, h.item, current && h.current]}>
        <TouchableOpacity style={[s.grow, h.thread]} accessibilityRole="button"
          accessibilityState={{ selected: current, disabled: history.loading }}
          disabled={history.loading} onPress={() => resume(item.id)}>
          <Ionicons name={current ? 'checkmark-circle' : 'chatbubble-outline'}
            color={current ? C.primary : C.textSub} size={18} />
          <ThreadLabel copy={copy} lang={lang} item={item} />
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.historyRemove + ' · ' + item.title}
          style={h.trash} onPress={() => confirmDelete(item)} disabled={history.loading}>
          <Ionicons name="trash-outline" size={18} color="#A32D39" />
        </TouchableOpacity>
      </View>;
    }} />;
}

const h = StyleSheet.create({
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 8,
    backgroundColor: 'white', borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: C.border },
  action: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', minHeight: 44,
    minWidth: 44, flexShrink: 1, paddingHorizontal: 6, gap: 6 },
  label: { ...s.strong, fontSize: 13, lineHeight: 18 },
  item: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 4, paddingLeft: 12, borderRadius: 12 },
  current: { backgroundColor: C.surface2, borderColor: '#93afd8' },
  thread: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 11 },
  title: { ...s.strong, fontSize: 14, lineHeight: 20, color: C.text },
  meta: { ...s.sub, fontSize: 12, lineHeight: 17, marginTop: 3 },
  trash: { width: 44, height: 48, alignItems: 'center', justifyContent: 'center' },
  issue: { backgroundColor: '#fff5e7', borderRadius: 10 },
});
