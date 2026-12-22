import React, { useRef, useState, useEffect } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, FlatList,
  Animated, TextInput, Platform, Keyboard, PanResponder,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { C } from '@/constants/colors';
import { Reserve } from '@/constants/types';
import StatusBadge from '@/components/StatusBadge';
import PriorityBadge from '@/components/PriorityBadge';
import { useTranslation } from 'react-i18next';
import { getReserveCompanyNames, getReservePinColor } from '@/lib/planPinColor';

interface Props {
  reserves: Reserve[];
  allReserves: Reserve[];
  pinNumberMap: Map<string, number>;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onReservePress: (r: Reserve) => void;
  onExport: () => void;
  canCreate: boolean;
  canExport: boolean;
  onAdd: () => void;
  highlightedReserveId: string | null;
  sheetHeight: number;
  companies: Array<{ name: string; color: string }>;
}

function getReserveCompanyLabel(r: Reserve | null | undefined): string {
  const names = getReserveCompanyNames(r);
  return names.length > 0 ? names.join(', ') : '—';
}

const PEEK_HEIGHT = 60;

export default function ReservesSheet({
  reserves, allReserves, pinNumberMap, searchQuery, onSearchChange,
  onReservePress, onExport, canCreate, canExport, onAdd,
  highlightedReserveId, sheetHeight, companies,
}: Props) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const animY = useRef(new Animated.Value(PEEK_HEIGHT)).current;

  const EXPANDED_H = Math.max(PEEK_HEIGHT, Math.min(sheetHeight * 0.85, 500));
  const addBottom = React.useMemo(() => Animated.add(animY, 16), [animY]);

  const expandedRef = useRef(false);
  const expandedHRef = useRef(EXPANDED_H);
  const baseHeightRef = useRef(PEEK_HEIGHT);

  useEffect(() => { expandedHRef.current = EXPANDED_H; }, [EXPANDED_H]);
  useEffect(() => { expandedRef.current = expanded; }, [expanded]);

  useEffect(() => {
    Animated.spring(animY, {
      toValue: expanded ? EXPANDED_H : PEEK_HEIGHT,
      useNativeDriver: false,
      tension: 60,
      friction: 12,
    }).start();
  }, [expanded, EXPANDED_H]);

  function snapTo(shouldExpand: boolean) {
    setExpanded(shouldExpand);
    if (!shouldExpand) Keyboard.dismiss();
    Animated.spring(animY, {
      toValue: shouldExpand ? expandedHRef.current : PEEK_HEIGHT,
      useNativeDriver: false,
      tension: 60,
      friction: 12,
    }).start();
  }

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gs) => Math.abs(gs.dy) > 6,
      onPanResponderGrant: () => {
        baseHeightRef.current = expandedRef.current
          ? expandedHRef.current
          : PEEK_HEIGHT;
      },
      onPanResponderMove: (_, gs) => {
        const EH = expandedHRef.current;
        const newH = Math.min(EH, Math.max(PEEK_HEIGHT, baseHeightRef.current - gs.dy));
        animY.setValue(newH);
      },
      onPanResponderRelease: (_, gs) => {
        const EH = expandedHRef.current;
        const isTap = Math.abs(gs.dx) < 8 && Math.abs(gs.dy) < 8;
        if (isTap) {
          snapTo(!expandedRef.current);
          return;
        }
        const currentH = Math.min(EH, Math.max(PEEK_HEIGHT, baseHeightRef.current - gs.dy));
        const midpoint = (PEEK_HEIGHT + EH) / 2;
        const shouldExpand =
          gs.vy < -0.4 ||
          (Math.abs(gs.vy) <= 0.4 && currentH > midpoint);
        snapTo(shouldExpand);
      },
      onPanResponderTerminate: (_, gs) => {
        const EH = expandedHRef.current;
        const currentH = Math.min(EH, Math.max(PEEK_HEIGHT, baseHeightRef.current - gs.dy));
        const midpoint = (PEEK_HEIGHT + EH) / 2;
        snapTo(currentH > midpoint);
      },
    })
  ).current;

  const filteredReserves = searchQuery.trim()
    ? reserves.filter(r => {
        const q = searchQuery.toLowerCase();
        const num = pinNumberMap.get(r.id);
        const companiesText = getReserveCompanyNames(r).join(' ').toLowerCase();
        return (
          r.title.toLowerCase().includes(q) ||
          companiesText.includes(q) ||
          (r.description ?? '').toLowerCase().includes(q) ||
          (num !== undefined && (q.startsWith('#') ? '#' + num === q : String(num).includes(q)))
        );
      })
    : reserves;

  // Keep the map layout fixed while dragging. The action and the drawer
  // are siblings of the map so Android receives touches outside the handle.
  const toggleLabel = expanded ? t('plansUi.reduceReserves') : t('plansUi.showReserves');
  return (
    <>
      <View style={{ height: PEEK_HEIGHT }} />
      {canCreate && !expanded && (
        <Animated.View style={[styles.addAnchor, { bottom: addBottom }]}>
          <TouchableOpacity style={styles.fab} onPress={onAdd} activeOpacity={0.85}
            accessibilityRole="button" accessibilityLabel={t('plansScreen.actions.createNewReserve')}>
            <Ionicons name="add" size={28} color="#fff" />
          </TouchableOpacity>
        </Animated.View>
      )}
      <Animated.View style={[styles.sheet, { height: animY }]}>
        <View style={styles.handleBar} />
        <View style={styles.handleContent}>
          <View
            style={styles.handle}
            {...panResponder.panHandlers}
            accessible
            accessibilityLabel={toggleLabel}
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            onAccessibilityTap={() => snapTo(!expanded)}
          >
            <Ionicons name={expanded ? 'chevron-down' : 'chevron-up'} size={18} color={C.primary} />
            <View style={{ flex: 1 }}>
              <Text style={styles.handleTitle} numberOfLines={1}>
                {reserves.length > 0 ? t('plansUi.reserves', { count: reserves.length }) : t('plansUi.reserves')}
              </Text>
              {allReserves.length > reserves.length && (
                <Text numberOfLines={1} style={styles.handleSub}>{t('plansUi.total', { count: allReserves.length })}</Text>
              )}
            </View>
          </View>
          {canExport && (
            <TouchableOpacity style={styles.exportBadge} onPress={onExport}
              accessibilityRole="button" accessibilityLabel={t('plansUi.exportPdf')}>
              <Ionicons name="document-text-outline" size={16} color={C.primary} />
              <Text style={styles.exportBadgeText}>PDF</Text>
            </TouchableOpacity>
          )}
          {expanded && canCreate && (
            <TouchableOpacity style={styles.addBtn} onPress={onAdd}
              accessibilityRole="button" accessibilityLabel={t('plansUi.addReserve')}>
              <Ionicons name="add" size={18} color="#fff" />
              <Text style={styles.addBtnText}>{t('common.add')}</Text>
            </TouchableOpacity>
          )}
        </View>

        {expanded && (
          <>
            <View style={styles.searchRow}>
              <View style={styles.searchBox}>
                <Ionicons name="search-outline" size={15} color={C.textMuted} />
                <TextInput
                  style={styles.searchInput}
                  placeholder={t('plansUi.searchReserve')}
                  placeholderTextColor={C.textMuted}
                  value={searchQuery}
                  onChangeText={onSearchChange}
                  returnKeyType="search"
                  accessibilityLabel={t('plansUi.searchInReserves')}
                />
                {searchQuery.length > 0 && (
                  <TouchableOpacity onPress={() => onSearchChange('')} accessibilityRole="button" accessibilityLabel={t('common.clear')} style={{ width: 48, height: 48, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="close-circle" size={16} color={C.textMuted} />
                  </TouchableOpacity>
                )}
              </View>
            </View>

            <FlatList
              data={filteredReserves}
              keyExtractor={r => r.id}
              contentContainerStyle={styles.list}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={
                <View style={styles.emptyBox}>
                  {searchQuery ? (
                    <>
                      <Ionicons name="search-outline" size={24} color={C.textMuted} />
                      <Text style={styles.emptyText}>{t('plansUi.noSearchResult', { query: searchQuery })}</Text>
                    </>
                  ) : (
                    <>
                      <Ionicons name="checkmark-circle-outline" size={28} color={C.closed} />
                      <Text style={styles.emptyText}>{t('plansUi.noReserveOnPlan')}</Text>
                    </>
                  )}
                </View>
              }
              renderItem={({ item: r }) => (
                <TouchableOpacity
                  style={[styles.row, highlightedReserveId === r.id && styles.rowHighlighted]}
                  onPress={() => onReservePress(r)}
                  activeOpacity={0.75}
                  accessibilityLabel={t('plansUi.reserveAccessibility', { title: r.title })}
                  accessibilityRole="button"
                >
                  <View style={[styles.pinBadge, { backgroundColor: getReservePinColor(r, companies) }]}>
                    <Text style={styles.pinText}>{pinNumberMap.get(r.id) ?? '…'}</Text>
                  </View>
                  <View style={styles.info}>
                    <Text style={styles.title} numberOfLines={1}>{r.title}</Text>
                    <Text style={styles.meta} numberOfLines={1}>{getReserveCompanyLabel(r)}{r.level ? ` · ${r.level}` : ''}</Text>
                  </View>
                  <View style={styles.badges}>
                    <StatusBadge status={r.status} small />
                    <PriorityBadge priority={r.priority} small />
                  </View>
                </TouchableOpacity>
              )}
            />
          </>
        )}
      </Animated.View>
    </>
  );
}

const styles = StyleSheet.create({
  addAnchor: { position: 'absolute', right: 16, zIndex: 45 },
  fab: {
    width: 56, height: 56, borderRadius: 28, backgroundColor: C.primary,
    alignItems: 'center', justifyContent: 'center',
    shadowColor: C.primary, shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.28, shadowRadius: 8, elevation: 8,
  },
  sheet: {
    position: 'absolute', left: 0, right: 0, bottom: 0, zIndex: 44,
    backgroundColor: C.surface,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: C.border,
    overflow: 'hidden',
    ...Platform.select({
      default: { shadowColor: '#000', shadowOffset: { width: 0, height: -3 }, shadowOpacity: 0.12, shadowRadius: 8, elevation: 12 },
      web: { boxShadow: '0 -3px 12px rgba(0,0,0,0.1)' } as any,
    }),
  },
  handle: { flex: 1, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 6, cursor: 'grab' as any },
  handleBar: { width: 36, height: 4, borderRadius: 2, backgroundColor: C.border, alignSelf: 'center', marginTop: 4 },
  handleContent: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingBottom: 4 },
  handleTitle: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: C.text },
  handleSub: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textMuted },
  exportBadge: { minHeight: 48, minWidth: 48, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8, backgroundColor: C.primaryBg, borderWidth: 1, borderColor: C.primary + '40' },
  exportBadgeText: { fontSize: 11, fontFamily: 'Inter_600SemiBold', color: C.primary },
  searchRow: { paddingHorizontal: 12, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: C.border },
  searchBox: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: C.surface2, borderRadius: 10, borderWidth: 1, borderColor: C.border, paddingHorizontal: 10, paddingVertical: 8 },
  searchInput: { flex: 1, fontSize: 14, fontFamily: 'Inter_400Regular', color: C.text },
  list: { paddingHorizontal: 10, paddingVertical: 8, gap: 6, paddingBottom: 20 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: C.surface, borderRadius: 10, padding: 10, borderWidth: 1, borderColor: C.border },
  rowHighlighted: { backgroundColor: C.primaryBg, borderColor: C.primary + '60' },
  pinBadge: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  pinText: { fontSize: 10, fontFamily: 'Inter_700Bold', color: '#fff' },
  info: { flex: 1 },
  title: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: C.text },
  meta: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textMuted, marginTop: 1 },
  badges: { gap: 3, alignItems: 'flex-end' },
  emptyBox: { alignItems: 'center', justifyContent: 'center', gap: 10, paddingVertical: 24 },
  emptyText: { fontSize: 13, fontFamily: 'Inter_500Medium', color: C.textSub, textAlign: 'center' },
  addBtn: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, borderRadius: 10, backgroundColor: C.primary },
  addBtnText: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: '#fff' },
});
