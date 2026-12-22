import React, { useRef } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, ScrollView, Modal, PanResponder, Pressable,
} from 'react-native';
import { SafeAreaProvider, SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useBottomNavigationInset } from '@/hooks/useBottomNavigationInset';
import { Ionicons } from '@expo/vector-icons';
import { C } from '@/constants/colors';
import { Company } from '@/constants/types';
import {
  RESERVE_STATUS_COLORS,
  RESERVE_STATUS_LABELS,
} from '@/lib/reserveLabels';
import { useTranslation } from 'react-i18next';

const STATUSES = [
  { key: 'all',          label: 'Tout',                               color: '#003082' },
  { key: 'open',         label: RESERVE_STATUS_LABELS.open,           color: RESERVE_STATUS_COLORS.open },
  { key: 'in_progress',  label: RESERVE_STATUS_LABELS.in_progress,    color: RESERVE_STATUS_COLORS.in_progress },
  { key: 'waiting',      label: RESERVE_STATUS_LABELS.waiting,        color: RESERVE_STATUS_COLORS.waiting },
  { key: 'verification', label: RESERVE_STATUS_LABELS.verification,   color: RESERVE_STATUS_COLORS.verification },
  { key: 'closed',       label: RESERVE_STATUS_LABELS.closed,         color: RESERVE_STATUS_COLORS.closed },
] as const;

interface FiltersSheetProps {
  visible: boolean;
  onClose: () => void;
  onApply?: () => void;
  buildingLabel?: (id: string) => string;
  levelLabel?: (id: string) => string;
  statusFilter: string;
  onStatusFilterChange: (s: string) => void;
  buildings: string[];
  selectedBuilding: string;
  onBuildingChange: (b: string) => void;
  planLevels: string[];
  selectedLevel: string;
  onLevelChange: (l: string) => void;
  companies: Company[];
  companyFilter: string;
  onCompanyChange: (c: string) => void;
  reserveLevels: string[];
  levelFilter: string;
  onLevelFilterChange: (l: string) => void;
  dxfLayers: string[];
  visibleLayers: string[];
  onLayersChange: (layers: string[]) => void;
  onReset: () => void;
  activeFiltersCount: number;
}

// The modal has its own native window. Measure inside it, not in the tabs.
function FilterFooter({ label, onApply }: { label: string; onApply: () => void }) {
  const { bottom } = useSafeAreaInsets();
  const fallback = useBottomNavigationInset();
  // Honour the smaller gesture inset. Some edge-to-edge Android builds
  // report zero even in three-button mode; use the app fallback in that case.
  const navigation = bottom > 0 ? bottom : fallback;
  return (
    <View style={[styles.footer, { paddingBottom: navigation + 12 }]}>
      <TouchableOpacity style={styles.applyBtn} onPress={onApply} accessibilityRole="button" accessibilityLabel={label}>
        <Text style={styles.applyBtnText}>{label}</Text>
      </TouchableOpacity>
    </View>
  );
}

export default function FiltersSheet({
  visible, onClose, onApply = onClose, buildingLabel = id => id, levelLabel = id => id,
  statusFilter, onStatusFilterChange,
  buildings, selectedBuilding, onBuildingChange,
  planLevels, selectedLevel, onLevelChange,
  companies, companyFilter, onCompanyChange,
  reserveLevels, levelFilter, onLevelFilterChange,
  dxfLayers, visibleLayers, onLayersChange,
  onReset, activeFiltersCount,
}: FiltersSheetProps) {
  const { t, i18n } = useTranslation();
  const hasFilters = activeFiltersCount > 0;
  const lang = i18n.language?.startsWith('en') ? 'en' : i18n.language?.startsWith('es') ? 'es' : 'fr';
  const statusLabels = {
    all: t('plansUi.all'),
    open: lang === 'en' ? 'Open' : lang === 'es' ? 'Abierta' : RESERVE_STATUS_LABELS.open,
    in_progress: lang === 'en' ? 'In progress' : lang === 'es' ? 'En curso' : RESERVE_STATUS_LABELS.in_progress,
    waiting: lang === 'en' ? 'Pending' : lang === 'es' ? 'En espera' : RESERVE_STATUS_LABELS.waiting,
    verification: lang === 'en' ? 'Verification' : lang === 'es' ? 'Verificación' : RESERVE_STATUS_LABELS.verification,
    closed: lang === 'en' ? 'Closed' : lang === 'es' ? 'Cerrada' : RESERVE_STATUS_LABELS.closed,
  };

  const handlePan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_, g) => g.dy > 8 && g.dy > Math.abs(g.dx),
      onPanResponderRelease: (_, g) => {
        if (g.dy > 60 || g.vy > 0.5) onClose();
      },
    })
  ).current;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <SafeAreaProvider style={styles.overlay}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessible={false} />
        <SafeAreaView edges={['left', 'right']} style={styles.sheet}>
          <View style={styles.handleHitArea} {...handlePan.panHandlers}>
            <View style={styles.handle} />
          </View>

          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <Ionicons name="options-outline" size={18} color={C.primary} />
              <Text style={styles.title}>{t('plansUi.filters')}</Text>
              {hasFilters && (
                <View style={styles.activeBadge}>
                  <Text style={styles.activeBadgeText}>{activeFiltersCount}</Text>
                </View>
              )}
            </View>
            <View style={styles.headerRight}>
              {hasFilters && (
                <TouchableOpacity style={styles.resetBtn} onPress={onReset} accessibilityRole="button">
                  <Ionicons name="refresh-outline" size={14} color={C.textSub} />
                  <Text style={styles.resetText}>{t('plansUi.reset')}</Text>
                </TouchableOpacity>
              )}
              <TouchableOpacity style={styles.closeBtn} onPress={onClose} accessibilityRole="button" accessibilityLabel={t('common.close')}>
                <Ionicons name="close" size={20} color={C.textMuted} />
              </TouchableOpacity>
            </View>
          </View>

          <ScrollView style={styles.body} contentContainerStyle={styles.content}>

            {/* Status filter — always visible */}
            <View style={styles.section}>
              <View style={styles.sectionHeader}>
                <Ionicons name="flag-outline" size={13} color={C.textSub} />
                <Text style={styles.sectionTitle}>{t('plansUi.status')}</Text>
              </View>
              <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                <View style={styles.chipRow}>
                  {STATUSES.map(s => {
                    const isActive = statusFilter === s.key;
                    return (
                      <TouchableOpacity
                        key={s.key}
                        style={[
                          styles.chip,
                          isActive && { backgroundColor: s.color + '20', borderColor: s.color },
                        ]}
                        accessibilityRole="button"
                        onPress={() => onStatusFilterChange(s.key)}
                        accessibilityLabel={`${t('plansUi.status')} : ${statusLabels[s.key]}`}
                        accessibilityState={{ selected: isActive }}
                      >
                        <View style={[styles.statusDot, { backgroundColor: s.color }]} />
                        <Text style={[styles.chipText, isActive && styles.tintedTextActive]}>
                          {statusLabels[s.key]}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </ScrollView>
            </View>

            {buildings.length >= 2 && (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Ionicons name="business-outline" size={13} color={C.textSub} />
                  <Text style={styles.sectionTitle}>{t('plansUi.building')}</Text>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  <View style={styles.chipRow}>
                    <TouchableOpacity
                      style={[styles.chip, selectedBuilding === 'all' && styles.chipActive]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: selectedBuilding === 'all' }}
                      onPress={() => onBuildingChange('all')}
                      accessibilityLabel={`${t('plansUi.building')} · ${t('plansUi.all')}`}
                    >
                      <Ionicons name="grid-outline" size={12} color={selectedBuilding === 'all' ? '#fff' : C.textSub} />
                      <Text style={[styles.chipText, selectedBuilding === 'all' && styles.chipTextActive]}>{t('plansUi.all')}</Text>
                    </TouchableOpacity>
                    {buildings.map(b => (
                      <TouchableOpacity
                        key={b}
                        style={[styles.chip, selectedBuilding === b && styles.chipActive]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: selectedBuilding === b }}
                        onPress={() => onBuildingChange(b)}
                        accessibilityLabel={`${t('plansUi.building')} · ${buildingLabel(b)}`}
                      >
                        <Ionicons name="business-outline" size={12} color={selectedBuilding === b ? '#fff' : C.textSub} />
                        <Text style={[styles.chipText, selectedBuilding === b && styles.chipTextActive]} numberOfLines={1}>{buildingLabel(b)}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </ScrollView>
              </View>
            )}

            {(planLevels.length >= 2 || selectedLevel !== 'all') && (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Ionicons name="layers-outline" size={13} color={C.textSub} />
                  <Text style={styles.sectionTitle}>{t('plansUi.planLevel')}</Text>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  <View style={styles.chipRow}>
                    <TouchableOpacity
                      style={[styles.chip, styles.levelChip, selectedLevel === 'all' && styles.levelChipActive]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: selectedLevel === 'all' }}
                      onPress={() => onLevelChange('all')}
                    >
                      <Text style={[styles.chipText, selectedLevel === 'all' && styles.tintedTextActive]}>{t('plansUi.all')}</Text>
                    </TouchableOpacity>
                    {planLevels.map(lvl => (
                      <TouchableOpacity
                        key={lvl}
                        style={[styles.chip, styles.levelChip, selectedLevel === lvl && styles.levelChipActive]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: selectedLevel === lvl }}
                        onPress={() => onLevelChange(lvl)}
                      >
                        <Text style={[styles.chipText, selectedLevel === lvl && styles.tintedTextActive]}>{levelLabel(lvl)}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </ScrollView>
              </View>
            )}

            {companies.length > 0 && (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Ionicons name="construct-outline" size={13} color={C.textSub} />
                  <Text style={styles.sectionTitle}>{t('plansUi.company')}</Text>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  <View style={styles.chipRow}>
                    <TouchableOpacity
                      style={[styles.chip, companyFilter === 'all' && styles.chipActive]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: companyFilter === 'all' }}
                      onPress={() => onCompanyChange('all')}
                    >
                      <Text style={[styles.chipText, companyFilter === 'all' && styles.chipTextActive]}>{t('plansUi.allFem')}</Text>
                    </TouchableOpacity>
                    {companies.map(c => (
                      <TouchableOpacity
                        key={c.id}
                        style={[styles.chip, companyFilter === c.name && { backgroundColor: c.color + '20', borderColor: c.color }]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: companyFilter === c.name }}
                        onPress={() => onCompanyChange(companyFilter === c.name ? 'all' : c.name)}
                        accessibilityLabel={c.name}
                      >
                        <View style={[styles.dot, { backgroundColor: c.color }]} />
                        <Text style={[styles.chipText, companyFilter === c.name && styles.tintedTextActive]}>{c.shortName}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </ScrollView>
              </View>
            )}

            {reserveLevels.length > 0 && (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Ionicons name="albums-outline" size={13} color={C.textSub} />
                  <Text style={styles.sectionTitle}>{t('plansUi.reserveLevel')}</Text>
                </View>
                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                  <View style={styles.chipRow}>
                    <TouchableOpacity
                      style={[styles.chip, styles.levelChip, levelFilter === 'all' && styles.levelChipActive]}
                      accessibilityRole="button"
                      accessibilityState={{ selected: levelFilter === 'all' }}
                      onPress={() => onLevelFilterChange('all')}
                    >
                      <Text style={[styles.chipText, levelFilter === 'all' && styles.tintedTextActive]}>{t('plansUi.all')}</Text>
                    </TouchableOpacity>
                    {reserveLevels.map(lvl => (
                      <TouchableOpacity
                        key={lvl}
                        style={[styles.chip, styles.levelChip, levelFilter === lvl && styles.levelChipActive]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: levelFilter === lvl }}
                        onPress={() => onLevelFilterChange(levelFilter === lvl ? 'all' : lvl)}
                      >
                        <Text style={[styles.chipText, levelFilter === lvl && styles.tintedTextActive]}>{lvl}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                </ScrollView>
              </View>
            )}

            {dxfLayers.length > 0 && (
              <View style={styles.section}>
                <View style={styles.sectionHeader}>
                  <Ionicons name="layers" size={13} color={C.primary} />
                  <Text style={styles.sectionTitle}>{t('plansUi.dxfLayers')}</Text>
                  <Text style={styles.sectionCount}>{t('plansUi.layer', { count: dxfLayers.length })}</Text>
                </View>
                <View style={styles.layerGrid}>
                  <TouchableOpacity
                    style={[styles.layerChip, visibleLayers.length === 0 && styles.layerChipActive]}
                    accessibilityRole="button"
                    accessibilityState={{ selected: visibleLayers.length === 0 }}
                    onPress={() => onLayersChange([])}
                  >
                    <Text style={[styles.chipText, visibleLayers.length === 0 && styles.chipTextActive]}>{t('plansUi.all')}</Text>
                  </TouchableOpacity>
                  {dxfLayers.map(layer => {
                    const isActive = visibleLayers.includes(layer);
                    return (
                      <TouchableOpacity
                        key={layer}
                        style={[styles.layerChip, isActive && styles.layerChipActive]}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isActive }}
                        onPress={() => {
                          const next = isActive ? visibleLayers.filter(l => l !== layer) : [...visibleLayers, layer];
                          onLayersChange(next);
                        }}
                      >
                        <View style={[styles.layerDot, { backgroundColor: isActive ? C.surface : C.textMuted }]} />
                        <Text style={[styles.chipText, isActive && styles.chipTextActive]} numberOfLines={1}>{layer || t('plansUi.defaultLayer')}</Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            )}

          </ScrollView>

          <FilterFooter label={t('plansUi.apply')} onApply={onApply} />
        </SafeAreaView>
      </SafeAreaProvider>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: C.surface,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    maxHeight: '85%',
    flexShrink: 1,
  },
  handleHitArea: { alignSelf: 'stretch', alignItems: 'center', paddingVertical: 10 },
  handle: { width: 40, height: 4, borderRadius: 2, backgroundColor: C.border, alignSelf: 'center' },
  header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 16, paddingRight: 4, paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: C.border },
  headerLeft: { flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  headerRight: { marginLeft: 'auto', maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 8 },
  title: { flexShrink: 1, fontSize: 16, fontFamily: 'Inter_700Bold', color: C.text },
  activeBadge: { backgroundColor: C.primary, borderRadius: 10, width: 20, height: 20, alignItems: 'center', justifyContent: 'center' },
  activeBadgeText: { fontSize: 11, fontFamily: 'Inter_700Bold', color: '#fff' },
  resetBtn: { flexShrink: 1, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: C.surface2, borderWidth: 1, borderColor: C.border },
  resetText: { flexShrink: 1, fontSize: 12, fontFamily: 'Inter_500Medium', color: C.textSub },
  closeBtn: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  body: { flexShrink: 1, minHeight: 0 },
  footer: { flexShrink: 0, paddingHorizontal: 16, paddingTop: 12 },
  content: { padding: 16, gap: 20, paddingBottom: 8 },
  section: { gap: 10 },
  sectionHeader: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  sectionTitle: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: C.text, flex: 1 },
  sectionCount: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textMuted },
  chipRow: { flexDirection: 'row', gap: 6 },
  chip: { minWidth: 48, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 20, backgroundColor: C.surface2, borderWidth: 1.5, borderColor: C.border },
  chipActive: { backgroundColor: C.primary, borderColor: C.primary },
  chipText: { flexShrink: 1, fontSize: 13, fontFamily: 'Inter_500Medium', color: C.textSub },
  tintedTextActive: { color: C.primaryDark, fontFamily: 'Inter_600SemiBold' },
  chipTextActive: { color: '#fff', fontFamily: 'Inter_600SemiBold' },
  levelChip: { backgroundColor: C.surface2, borderColor: C.border },
  levelChipActive: { backgroundColor: '#8B5CF620', borderColor: '#8B5CF6' },
  dot: { width: 8, height: 8, borderRadius: 4 },
  statusDot: { width: 7, height: 7, borderRadius: 4 },
  layerGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  layerChip: { maxWidth: '100%', minWidth: 48, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 16, backgroundColor: C.surface2, borderWidth: 1, borderColor: C.border },
  layerChipActive: { backgroundColor: C.primary, borderColor: C.primary },
  layerDot: { width: 7, height: 7, borderRadius: 4 },
  applyBtn: { minHeight: 48, justifyContent: 'center', backgroundColor: C.primary, borderRadius: 14, paddingVertical: 14, alignItems: 'center' },
  applyBtnText: { fontSize: 15, fontFamily: 'Inter_600SemiBold', color: '#fff' },
});
