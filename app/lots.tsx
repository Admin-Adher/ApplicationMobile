import { View, Text, StyleSheet, ScrollView, TouchableOpacity, Alert, TextInput, KeyboardAvoidingView, Platform } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useState, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { C } from '@/constants/colors';
import { useApp, STANDARD_LOTS } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { Lot } from '@/constants/types';
import Header from '@/components/Header';
import BottomNavBar from '@/components/BottomNavBar';
import { genEntityId } from '@/lib/utils';

const LOT_COLORS = [
  '#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899',
  '#06B6D4', '#F97316', '#6366F1', '#14B8A6', '#78716C', '#22C55E',
];

function LotCard({ lot, count, onDelete, canDelete }: { lot: Lot; count: number; onDelete: () => void; canDelete: boolean }) {
  const { t } = useTranslation();
  const isStandard = !!STANDARD_LOTS.find(l => l.id === lot.id);
  return (
    <View style={[styles.lotCard, { borderLeftColor: lot.color }]}>
      <View style={styles.lotInfo}>
        <View style={[styles.lotCode, { backgroundColor: lot.color + '20' }]}>
          <Text style={[styles.lotCodeText, { color: lot.color }]}>{lot.code}</Text>
        </View>
        <View style={{ flex: 1 }}>
          <View style={styles.lotNameRow}>
            <Text style={styles.lotName}>{lot.name}</Text>
            {isStandard && (
              <View style={styles.cctpBadge}>
                <Ionicons name="document-text-outline" size={10} color={C.primary} />
                <Text style={styles.cctpBadgeText}>CCTP</Text>
              </View>
            )}
          </View>
          {(lot as any).cctpRef ? (
            <Text style={styles.lotCctpRef} numberOfLines={1}>{(lot as any).cctpRef}</Text>
          ) : null}
          <Text style={styles.lotCount}>{t('lotsScreen.reserveCount', { count })}</Text>
        </View>
      </View>
      {canDelete && !isStandard && (
        <TouchableOpacity onPress={onDelete} hitSlop={8}>
          <Ionicons name="trash-outline" size={15} color={C.textMuted} />
        </TouchableOpacity>
      )}
    </View>
  );
}

export default function LotsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const { lots, reserves, addLot, deleteLot } = useApp();
  const { permissions } = useAuth();

  const [showForm, setShowForm] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState(LOT_COLORS[0]);

  const lotStats = useMemo(() => {
    const map: Record<string, number> = {};
    reserves.forEach(r => { if (r.lotId) map[r.lotId] = (map[r.lotId] ?? 0) + 1; });
    return map;
  }, [reserves]);

  const assignedLots = lots.filter(l => (lotStats[l.id] ?? 0) > 0);
  const unassignedLots = lots.filter(l => (lotStats[l.id] ?? 0) === 0);

  function handleAdd() {
    if (!newCode.trim() || !newName.trim()) {
      Alert.alert(t('lotsScreen.requiredTitle'), t('lotsScreen.requiredText'));
      return;
    }
    const lot: Lot = {
      id: genEntityId('lot-custom'),
      code: newCode.trim().toUpperCase(),
      name: newName.trim(),
      color: newColor,
    };
    addLot(lot);
    setNewCode('');
    setNewName('');
    setShowForm(false);
  }

  function handleDelete(lot: Lot) {
    Alert.alert(t('lotsScreen.deleteTitle'), t('lotsScreen.deleteText', { name: lot.name }), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.delete'), style: 'destructive', onPress: () => deleteLot(lot.id) },
    ]);
  }

  return (
    <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <Header
        title={t('lotsScreen.title')}
        subtitle={t('lotsScreen.subtitle', { count: lots.length })}
        showBack
        rightIcon={permissions.canCreate ? 'add-circle-outline' : undefined}
        onRightPress={permissions.canCreate ? () => setShowForm(v => !v) : undefined}
      />

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        {showForm && (
          <View style={styles.formCard}>
            <Text style={styles.formTitle}>{t('lotsScreen.newCustomLot')}</Text>
            <View style={styles.formRow}>
              <View style={[styles.formField, { flex: 0.3 }]}>
                <Text style={styles.label}>{t('lotsScreen.code')}</Text>
                <TextInput
                  style={styles.input}
                  placeholder="Ex: 16"
                  placeholderTextColor={C.textMuted}
                  value={newCode}
                  onChangeText={setNewCode}
                  maxLength={4}
                  autoCapitalize="characters"
                />
              </View>
              <View style={[styles.formField, { flex: 1 }]}>
                <Text style={styles.label}>{t('lotsScreen.name')}</Text>
                <TextInput
                  style={styles.input}
                  placeholder={t('lotsScreen.namePlaceholder')}
                  placeholderTextColor={C.textMuted}
                  value={newName}
                  onChangeText={setNewName}
                />
              </View>
            </View>
            <Text style={styles.label}>{t('lotsScreen.color')}</Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
              <View style={styles.colorRow}>
                {LOT_COLORS.map(col => (
                  <TouchableOpacity
                    key={col}
                    accessibilityRole="radio" accessibilityLabel={col} accessibilityState={{ selected: newColor === col }} style={[styles.colorDot, { backgroundColor: col }, newColor === col && styles.colorDotSelected]}
                    onPress={() => setNewColor(col)}
                  />
                ))}
              </View>
            </ScrollView>
            <View style={styles.formActions}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setShowForm(false)}>
                <Text style={styles.cancelBtnText}>{t('common.cancel')}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.addBtn} onPress={handleAdd}>
                <Ionicons name="add" size={16} color="#fff" />
                <Text style={styles.addBtnText}>{t('lotsScreen.add')}</Text>
              </TouchableOpacity>
            </View>
          </View>
        )}

        <View style={styles.infoCard}>
          <Ionicons name="information-circle-outline" size={16} color={C.primary} />
          <Text style={styles.infoText}>
            {t('lotsScreen.info')}
          </Text>
        </View>

        {assignedLots.length > 0 && (
          <>
            <Text style={styles.sectionLabel}>{t('lotsScreen.assignedSection', { count: assignedLots.length }).toUpperCase()}</Text>
            {assignedLots.map(lot => (
              <LotCard
                key={lot.id}
                lot={lot}
                count={lotStats[lot.id] ?? 0}
                onDelete={() => handleDelete(lot)}
                canDelete={permissions.canDelete}
              />
            ))}
          </>
        )}

        <Text style={styles.sectionLabel}>
          {assignedLots.length > 0 ? t('lotsScreen.allLotsSection', { count: unassignedLots.length }).toUpperCase() : t('lotsScreen.standardSection', { count: lots.length }).toUpperCase()}
        </Text>
        {unassignedLots.map(lot => (
          <LotCard
            key={lot.id}
            lot={lot}
            count={0}
            onDelete={() => handleDelete(lot)}
            canDelete={permissions.canDelete}
          />
        ))}

        {permissions.canCreate && !showForm && (
          <TouchableOpacity style={styles.newLotBtn} onPress={() => setShowForm(true)}>
            <Ionicons name="add-circle-outline" size={18} color={C.primary} />
            <Text style={styles.newLotBtnText}>{t('lotsScreen.addCustomLot')}</Text>
          </TouchableOpacity>
        )}
      </ScrollView>

      <BottomNavBar />
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.bg },
  content: { padding: 16, paddingBottom: 100 },

  formCard: {
    backgroundColor: C.surface, borderRadius: 14, padding: 16,
    borderWidth: 1, borderColor: C.border, marginBottom: 16,
  },
  formTitle: { fontSize: 15, fontFamily: 'Inter_600SemiBold', color: C.text, marginBottom: 12 },
  formRow: { flexDirection: 'row', gap: 10 },
  formField: {},
  label: { fontSize: 12, fontFamily: 'Inter_500Medium', color: C.textSub, marginBottom: 6 },
  input: {
    backgroundColor: C.inputBg, borderWidth: 1, borderColor: C.border,
    borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10,
    fontSize: 14, fontFamily: 'Inter_400Regular', color: C.text, marginBottom: 10,
  },
  colorRow: { flexWrap: 'wrap', flexDirection: 'row', gap: 10, paddingVertical: 4 },
  colorDot: { width: 48, height: 48, borderRadius: 24},
  colorDotSelected: { borderWidth: 3, borderColor: '#fff', transform: [{ scale: 1.15 }] },
  formActions: { flexDirection: 'row', gap: 10, marginTop: 6 },
  cancelBtn: { flex: 1, alignItems: 'center', paddingVertical: 11, borderRadius: 10, borderWidth: 1, borderColor: C.border },
  cancelBtnText: { fontSize: 14, fontFamily: 'Inter_500Medium', color: C.textSub },
  addBtn: { flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: C.primary, paddingVertical: 11, borderRadius: 10 },
  addBtnText: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: '#fff' },

  infoCard: {
    flexDirection: 'row', alignItems: 'flex-start', gap: 8,
    backgroundColor: C.primary + '10', borderRadius: 10, padding: 12,
    borderWidth: 1, borderColor: C.primary + '20', marginBottom: 16,
  },
  infoText: { flex: 1, fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textSub, lineHeight: 18 },

  sectionLabel: {
    fontSize: 11, fontFamily: 'Inter_600SemiBold', color: C.textSub,
    textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 10, marginTop: 4,
  },

  lotCard: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: C.surface, borderRadius: 12, padding: 12,
    borderWidth: 1, borderColor: C.border, borderLeftWidth: 4, marginBottom: 8,
  },
  lotInfo: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
  lotCode: { width: 38, height: 38, borderRadius: 10, alignItems: 'center', justifyContent: 'center' },
  lotCodeText: { fontSize: 13, fontFamily: 'Inter_700Bold' },
  lotNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' },
  lotName: { fontSize: 14, fontFamily: 'Inter_500Medium', color: C.text },
  cctpBadge: {
    flexDirection: 'row', alignItems: 'center', gap: 3,
    backgroundColor: C.primaryBg, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 6,
    borderWidth: 1, borderColor: C.primary + '30',
  },
  cctpBadgeText: { fontSize: 9, fontFamily: 'Inter_600SemiBold', color: C.primary },
  lotCctpRef: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textMuted, marginTop: 1, marginBottom: 2 },
  lotCount: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textMuted },

  newLotBtn: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    paddingVertical: 14, borderRadius: 14, borderWidth: 1, borderColor: C.primary + '30',
    backgroundColor: C.primary + '08', marginTop: 8,
  },
  newLotBtnText: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: C.primary },
});
