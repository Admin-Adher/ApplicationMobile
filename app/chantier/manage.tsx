import { useBottomNavigationInset } from '@/hooks/useBottomNavigationInset';
import { ChoiceSheet } from '@/components/FieldActions';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, Platform,
  Modal, KeyboardAvoidingView, TextInput,
} from 'react-native';
import { showAlert } from '@/lib/appAlert';
import PageContainer from '@/components/PageContainer';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { C } from '@/constants/colors';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import Header from '@/components/Header';
import LocationTreeEditor from '@/components/LocationTreeEditor';
import DateInput from '@/components/DateInput';
import CompanySelector from '@/components/CompanySelector';
import { Chantier, ChantierBuilding, ChantierStatus } from '@/constants/types';

const STATUS_OPTIONS: { value: ChantierStatus; color: string; icon: string }[] = [
  { value: 'active',    color: C.closed,  icon: 'play-circle-outline' },
  { value: 'paused',    color: C.medium,  icon: 'pause-circle-outline' },
  { value: 'completed', color: C.primary, icon: 'checkmark-circle-outline' },
];

const STATUS_LABELS: Record<string, { color: string; icon: string }> = {
  active:    { color: C.closed,  icon: 'play-circle-outline' },
  completed: { color: C.primary, icon: 'checkmark-circle-outline' },
  paused:    { color: C.medium,  icon: 'pause-circle-outline' },
};

interface EditState {
  chantier: Chantier;
  name: string;
  address: string;
  description: string;
  startDate: string;
  endDate: string;
  status: ChantierStatus;
  selectedCompanyIds: string[];
}

export default function ManageChantiersScreen() {
  const bottomInset = useBottomNavigationInset();
  const router = useRouter();
  const { t } = useTranslation();
  const { chantiers, sitePlans, reserves, activeChantierId, deleteChantier, updateChantier, companies } = useApp();
  const { permissions } = useAuth();

  const [structureModal, setStructureModal] = useState<{ chantier: Chantier; buildings: ChantierBuilding[] } | null>(null);
  const [moreSite, setMoreSite] = useState<Chantier | null>(null);
  const [editModal, setEditModal] = useState<EditState | null>(null);

  function handleDelete(id: string, name: string) {
    const planCount = sitePlans.filter(p => p.chantierId === id).length;
    const reserveCount = reserves.filter(r => r.chantierId === id).length;
    showAlert(
      t('manageSitesScreen.deleteTitle'),
      t('manageSitesScreen.deleteMessage', { name, plans: planCount, reserves: reserveCount }),
      [
        { text: t('common.cancel'), style: 'cancel' },
        { text: t('common.delete'), style: 'destructive', onPress: () => deleteChantier(id) },
      ]
    );
  }

  function openStructureModal(chantier: Chantier) {
    setStructureModal({ chantier, buildings: chantier.buildings ? [...chantier.buildings] : [] });
  }

  function saveStructure() {
    if (!structureModal) return;
    updateChantier({ ...structureModal.chantier, buildings: structureModal.buildings.length > 0 ? structureModal.buildings : undefined });
    setStructureModal(null);
  }

  function openEditModal(chantier: Chantier) {
    setEditModal({
      chantier,
      name: chantier.name,
      address: chantier.address ?? '',
      description: chantier.description ?? '',
      startDate: chantier.startDate ?? '',
      endDate: chantier.endDate ?? '',
      status: chantier.status,
      selectedCompanyIds: chantier.companyIds ? [...chantier.companyIds] : [],
    });
  }

  function saveEdit() {
    if (!editModal) return;
    if (!editModal.name.trim()) {
      showAlert(t('manageSitesScreen.requiredField'), t('manageSitesScreen.nameRequired'));
      return;
    }
    updateChantier({
      ...editModal.chantier,
      name: editModal.name.trim(),
      address: editModal.address.trim() || undefined,
      description: editModal.description.trim() || undefined,
      startDate: editModal.startDate || undefined,
      endDate: editModal.endDate || undefined,
      status: editModal.status,
      companyIds: editModal.selectedCompanyIds.length > 0 ? editModal.selectedCompanyIds : undefined,
    });
    setEditModal(null);
  }

  function toggleEditCompany(id: string) {
    setEditModal(prev => {
      if (!prev) return null;
      const already = prev.selectedCompanyIds.includes(id);
      return {
        ...prev,
        selectedCompanyIds: already
          ? prev.selectedCompanyIds.filter(x => x !== id)
          : [...prev.selectedCompanyIds, id],
      };
    });
  }

  return (
    <View style={styles.container}>
      <Header title={t('manageSitesScreen.title')} showBack />
      <PageContainer maxWidth={800}>
      <ScrollView contentContainerStyle={[styles.content, { paddingBottom: bottomInset + 20 }]} showsVerticalScrollIndicator={false}>

        {chantiers.length === 0 ? (
          <View style={styles.emptyState}>
            <Ionicons name="business-outline" size={52} color={C.textMuted} />
            <Text style={styles.emptyTitle}>{t('manageSitesScreen.emptyTitle')}</Text>
            <Text style={styles.emptySubtitle}>{t('manageSitesScreen.emptySubtitle')}</Text>
            {permissions.canCreate && (
              <TouchableOpacity
                style={styles.emptyBtn}
                onPress={() => router.push('/chantier/new' as any)}
              >
                <Ionicons name="add-circle-outline" size={16} color="#fff" />
                <Text style={styles.emptyBtnText}>{t('manageSitesScreen.newSite')}</Text>
              </TouchableOpacity>
            )}
          </View>
        ) : (
          <>
            {permissions.canCreate && (
              <TouchableOpacity
                style={styles.addBtn}
                onPress={() => router.push('/chantier/new' as any)}
              >
                <Ionicons name="add-circle-outline" size={18} color={C.primary} />
                <Text style={styles.addBtnText}>{t('manageSitesScreen.addSite')}</Text>
              </TouchableOpacity>
            )}
            {chantiers.map(chantier => {
              const isActive = chantier.id === activeChantierId;
              const planCount = sitePlans.filter(p => p.chantierId === chantier.id).length;
              const reserveCount = reserves.filter(r => r.chantierId === chantier.id).length;
              const buildingCount = chantier.buildings?.length ?? 0;
              const statusCfg = STATUS_LABELS[chantier.status] ?? STATUS_LABELS.active;

              return (
                <View key={chantier.id} style={[styles.chantierCard, isActive && styles.chantierCardActive]}>
                  <View style={styles.chantierHeader}>
                    <View style={[styles.chantierIconWrap, { backgroundColor: isActive ? C.primary + '20' : C.surface2 }]}>
                      <Ionicons name="business" size={22} color={isActive ? C.primary : C.textSub} />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.chantierName}>{chantier.name}</Text>
                      {chantier.address ? (
                        <Text style={styles.chantierAddress} numberOfLines={1}>{chantier.address}</Text>
                      ) : null}
                    </View>
                    <View style={[styles.statusBadge, { backgroundColor: statusCfg.color + '20' }]}>
                      <Ionicons name={statusCfg.icon as any} size={11} color={statusCfg.color} />
                      <Text style={[styles.statusBadgeText, { color: statusCfg.color }]}>{t(`manageSitesScreen.status.${chantier.status}`)}</Text>
                    </View>
                  </View>

                  <View style={styles.chantierStats}>
                    <View style={styles.statItem}>
                      <Ionicons name="map-outline" size={13} color={C.textMuted} />
                      <Text style={styles.statText}>{t('manageSitesScreen.plans', { count: planCount })}</Text>
                    </View>
                    <View style={styles.statDivider} />
                    <View style={styles.statItem}>
                      <Ionicons name="warning-outline" size={13} color={C.textMuted} />
                      <Text style={styles.statText}>{t('manageSitesScreen.reserves', { count: reserveCount })}</Text>
                    </View>
                    <View style={styles.statDivider} />
                    <View style={styles.statItem}>
                      <Ionicons name="business-outline" size={13} color={buildingCount > 0 ? C.primary : C.textMuted} />
                      <Text style={[styles.statText, buildingCount > 0 && { color: C.primary }]}>
                        {buildingCount > 0
                          ? t('manageSitesScreen.buildingsShort', { count: buildingCount })
                          : t('manageSitesScreen.noBuildingShort')}
                      </Text>
                    </View>
                    {chantier.startDate && (
                      <>
                        <View style={styles.statDivider} />
                        <View style={styles.statItem}>
                          <Ionicons name="calendar-outline" size={13} color={C.textMuted} />
                          <Text style={styles.statText}>{chantier.startDate}</Text>
                        </View>
                      </>
                    )}
                  </View>

                  {chantier.description ? (
                    <Text style={styles.chantierDesc} numberOfLines={2}>{chantier.description}</Text>
                  ) : null}

                  {chantier.companyIds && chantier.companyIds.length > 0 && (
                    <View style={styles.companyPillsRow}>
                      {chantier.companyIds.map(cid => {
                        const co = companies.find(c => c.id === cid);
                        if (!co) return null;
                        return (
                          <View key={cid} style={[styles.companyPill, { backgroundColor: co.color + '20', borderColor: co.color + '60' }]}>
                            <View style={[styles.companyPillDot, { backgroundColor: co.color }]} />
                            <Text style={[styles.companyPillText, { color: co.color }]}>{co.shortName}</Text>
                          </View>
                        );
                      })}
                    </View>
                  )}

                  <View style={styles.chantierActions}>
                    {permissions.canEditChantier && (
                      <TouchableOpacity
                        style={[styles.actionBtn, { borderColor: '#6366F1' + '50' }]}
                        onPress={() => openEditModal(chantier)}
                      >
                        <Ionicons name="pencil-outline" size={14} color="#6366F1" />
                        <Text style={[styles.actionBtnText, { color: '#6366F1' }]}>{t('manageSitesScreen.edit')}</Text>
                      </TouchableOpacity>
                    )}
                    {permissions.canCreate && (
                      <TouchableOpacity
                        style={[styles.actionBtn, { borderColor: C.primary + '50' }]}
                        onPress={() => openStructureModal(chantier)}
                      >
                        <Ionicons name="git-network-outline" size={14} color={C.primary} />
                        <Text style={[styles.actionBtnText, { color: C.primary }]}>{t('manageSitesScreen.structure')}</Text>
                      </TouchableOpacity>
                    )}
                    {permissions.canDelete && (
                    <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('controls.actions')}
                      style={styles.actionBtn} onPress={() => setMoreSite(chantier)}>
                      <Ionicons name="ellipsis-horizontal" size={20} color={C.textSub} />
                    </TouchableOpacity>
                    )}
                  </View>
                </View>
              );
            })}

          </>
        )}
      </ScrollView>
      <ChoiceSheet visible={!!moreSite && permissions.canDelete} title={moreSite?.name ?? ''} onClose={() => setMoreSite(null)}
        choices={moreSite ? [
          { icon: 'trash-outline', label: t('common.delete'), destructive: true, onPress: () => handleDelete(moreSite.id, moreSite.name) },
        ] : []} />
      </PageContainer>

      {/* ─── MODAL STRUCTURE ─── */}
      <Modal
        visible={structureModal !== null}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setStructureModal(null)}
      >
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
          <View style={styles.modalContainer}>
            <PageContainer maxWidth={800}>
            <View style={styles.modalHeader}>
              <TouchableOpacity onPress={() => setStructureModal(null)} style={styles.modalCloseBtn}>
                <Ionicons name="close" size={22} color={C.text} />
              </TouchableOpacity>
              <View style={{ flex: 1 }}>
                <Text style={styles.modalTitle}>{t('manageSitesScreen.structureTitle')}</Text>
                {structureModal && (
                  <Text style={styles.modalSubtitle} numberOfLines={1}>{structureModal.chantier.name}</Text>
                )}
              </View>
              <TouchableOpacity style={styles.modalSaveBtn} onPress={saveStructure}>
                <Ionicons name="checkmark" size={16} color="#fff" />
                <Text style={styles.modalSaveBtnText}>{t('manageSitesScreen.save')}</Text>
              </TouchableOpacity>
            </View>

            <ScrollView
              contentContainerStyle={[styles.modalContent, { paddingBottom: bottomInset + 20 }]}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
            >
              <View style={styles.modalHintBox}>
                <Ionicons name="information-circle-outline" size={14} color={C.primary} />
                <Text style={styles.modalHintText}>
                  {t('manageSitesScreen.structureHint')}
                </Text>
              </View>

              {structureModal && (
                <LocationTreeEditor
                  buildings={structureModal.buildings}
                  onChange={buildings => setStructureModal(prev => prev ? { ...prev, buildings } : null)}
                />
              )}
            </ScrollView>
            </PageContainer>
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {/* ─── MODAL ÉDITION CHANTIER ─── */}
      <Modal
        visible={editModal !== null}
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={() => setEditModal(null)}
      >
        <View style={{ flex: 1, backgroundColor: C.bg }}>
          <PageContainer maxWidth={800}>
          <View style={styles.modalHeader}>
            <TouchableOpacity onPress={() => setEditModal(null)} style={styles.modalCloseBtn}>
              <Ionicons name="close" size={22} color={C.text} />
            </TouchableOpacity>
            <View style={{ flex: 1 }}>
              <Text style={styles.modalTitle}>{t('manageSitesScreen.editTitle')}</Text>
              {editModal && (
                <Text style={styles.modalSubtitle} numberOfLines={1}>{editModal.chantier.name}</Text>
              )}
            </View>
            <TouchableOpacity style={styles.modalSaveBtn} onPress={saveEdit}>
              <Ionicons name="checkmark" size={16} color="#fff" />
              <Text style={styles.modalSaveBtnText}>{t('manageSitesScreen.save')}</Text>
            </TouchableOpacity>
          </View>

          {editModal && (
            <ScrollView
              style={{ flex: 1 }}
              contentContainerStyle={[styles.modalContent, { flexGrow: 1 }]}
              showsVerticalScrollIndicator={true}
              keyboardShouldPersistTaps="handled"
              bounces={true}
            >
                {/* Nom */}
                <View style={styles.editCard}>
                  <View style={styles.editFieldGroup}>
                    <Text style={styles.editLabel}>{t('manageSitesScreen.nameLabel')} *</Text>
                    <TextInput
                      style={styles.editInput}
                      value={editModal.name}
                      onChangeText={v => setEditModal(prev => prev ? { ...prev, name: v } : null)}
                      placeholder={t('manageSitesScreen.namePlaceholder')}
                      placeholderTextColor={C.textMuted}
                    />
                  </View>
                  <View style={styles.editFieldGroup}>
                    <Text style={styles.editLabel}>{t('manageSitesScreen.addressLabel')}</Text>
                    <TextInput
                      style={styles.editInput}
                      value={editModal.address}
                      onChangeText={v => setEditModal(prev => prev ? { ...prev, address: v } : null)}
                      placeholder={t('manageSitesScreen.addressPlaceholder')}
                      placeholderTextColor={C.textMuted}
                    />
                  </View>
                  <View style={[styles.editFieldGroup, { marginBottom: 0 }]}>
                    <Text style={styles.editLabel}>{t('manageSitesScreen.descriptionLabel')}</Text>
                    <TextInput
                      style={[styles.editInput, styles.editTextArea]}
                      value={editModal.description}
                      onChangeText={v => setEditModal(prev => prev ? { ...prev, description: v } : null)}
                      placeholder={t('manageSitesScreen.descriptionPlaceholder')}
                      placeholderTextColor={C.textMuted}
                      multiline
                      numberOfLines={3}
                    />
                  </View>
                </View>

                {/* Statut */}
                <View style={styles.editCard}>
                  <Text style={styles.editLabel}>{t('manageSitesScreen.statusLabel')}</Text>
                  <View style={styles.statusRow}>
                    {STATUS_OPTIONS.map(opt => {
                      const sel = editModal.status === opt.value;
                      return (
                        <TouchableOpacity
                          key={opt.value}
                          style={[
                            styles.statusChip,
                            sel && { borderColor: opt.color, backgroundColor: opt.color + '18' },
                          ]}
                          onPress={() => setEditModal(prev => prev ? { ...prev, status: opt.value } : null)}
                          activeOpacity={0.7}
                        >
                          <Ionicons name={opt.icon as any} size={14} color={sel ? opt.color : C.textMuted} />
                          <Text style={[styles.statusChipText, sel && { color: opt.color, fontFamily: 'Inter_600SemiBold' }]}>
                            {t(`manageSitesScreen.status.${opt.value}`)}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </View>

                {/* Dates */}
                <View style={styles.editCard}>
                  <View style={styles.editDateRow}>
                    <View style={{ flex: 1 }}>
                      <DateInput
                        label={t('manageSitesScreen.startDate')}
                        value={editModal.startDate}
                        onChange={v => setEditModal(prev => prev ? { ...prev, startDate: v } : null)}
                        optional
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <DateInput
                        label={t('manageSitesScreen.endDate')}
                        value={editModal.endDate}
                        onChange={v => setEditModal(prev => prev ? { ...prev, endDate: v } : null)}
                        optional
                      />
                    </View>
                  </View>
                </View>

                {/* Entreprises */}
                {companies.length > 0 && (
                  <View style={styles.editCard}>
                    <Text style={styles.editLabel}>{t('manageSitesScreen.associatedCompanies')}</Text>
                    <CompanySelector
                      mode="multi"
                      identifier="id"
                      companies={companies}
                      value={editModal.selectedCompanyIds}
                      onChange={(next) => {
                        const cur = editModal.selectedCompanyIds;
                        const toAdd = next.filter(id => !cur.includes(id));
                        const toRemove = cur.filter(id => !next.includes(id));
                        toAdd.forEach(id => toggleEditCompany(id));
                        toRemove.forEach(id => toggleEditCompany(id));
                      }}
                    />
                  </View>
                )}
            </ScrollView>
          )}
          </PageContainer>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.bg },
  content: { padding: 16, paddingBottom: 48 },
  emptyState: { alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 },
  emptyTitle: { fontSize: 18, fontFamily: 'Inter_600SemiBold', color: C.text },
  emptySubtitle: { fontSize: 14, fontFamily: 'Inter_400Regular', color: C.textMuted, textAlign: 'center' },
  emptyBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: C.primary, borderRadius: 12, paddingHorizontal: 20, paddingVertical: 12, marginTop: 8 },
  emptyBtnText: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: '#fff' },
  chantierCard: { backgroundColor: C.surface, borderRadius: 16, padding: 16, marginBottom: 14, borderWidth: 1, borderColor: C.border },
  chantierCardActive: { borderColor: C.primary + '60', backgroundColor: C.primaryBg + '40' },
  chantierHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 12 },
  chantierIconWrap: { width: 44, height: 44, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  chantierName: { fontSize: 16, fontFamily: 'Inter_700Bold', color: C.text },
  chantierAddress: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textMuted, marginTop: 2 },
  statusBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, borderRadius: 8 },
  statusBadgeText: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  chantierStats: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 10, marginBottom: 10 },
  statItem: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  statText: { fontSize: 12, fontFamily: 'Inter_500Medium', color: C.textMuted },
  statDivider: { width: 1, height: 12, backgroundColor: C.border },
  chantierDesc: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textSub, lineHeight: 17, marginBottom: 8 },
  companyPillsRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 12 },
  companyPill: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 4, borderRadius: 12, borderWidth: 1 },
  companyPillDot: { width: 6, height: 6, borderRadius: 3 },
  companyPillText: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  chantierActions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  actionBtn: { justifyContent: 'center', minWidth: 48, minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, borderWidth: 1, borderColor: C.border },
  actionBtnText: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.primary },
  addBtn: { marginBottom: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, paddingVertical: 16, borderRadius: 14, backgroundColor: C.primaryBg, borderWidth: 1.5, borderColor: C.primary + '40', borderStyle: 'dashed' },
  addBtnText: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: C.primary },

  modalContainer: { flex: 1, backgroundColor: C.bg },
  modalHeader: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: C.border, backgroundColor: C.surface },
  modalCloseBtn: { padding: 4 },
  modalTitle: { fontSize: 16, fontFamily: 'Inter_700Bold', color: C.text },
  modalSubtitle: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textMuted, marginTop: 1 },
  modalSaveBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: C.primary, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8 },
  modalSaveBtnText: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: '#fff' },
  modalContent: { padding: 16, paddingBottom: 48 },
  modalHintBox: { flexDirection: 'row', alignItems: 'flex-start', gap: 8, backgroundColor: C.primaryBg, borderRadius: 10, padding: 12, marginBottom: 16, borderWidth: 1, borderColor: C.primary + '30' },
  modalHintText: { flex: 1, fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textSub, lineHeight: 17 },

  editCard: { backgroundColor: C.surface, borderRadius: 14, padding: 16, marginBottom: 14, borderWidth: 1, borderColor: C.border, gap: 0 },
  editFieldGroup: { marginBottom: 14 },
  editLabel: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.textSub, textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 8 },
  editInput: { backgroundColor: C.surface2, borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, color: C.text, fontFamily: 'Inter_400Regular', fontSize: 14, borderWidth: 1, borderColor: C.border },
  editTextArea: { minHeight: 80, textAlignVertical: 'top' },
  editDateRow: { flexDirection: 'row', gap: 12 },

  statusRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 },
  statusChip: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, borderWidth: 1.5, borderColor: C.border, backgroundColor: C.surface },
  statusChipText: { fontSize: 13, fontFamily: 'Inter_500Medium', color: C.textSub },

  coRow: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, paddingHorizontal: 10, borderRadius: 10, borderWidth: 1, borderColor: C.border, backgroundColor: C.surface2, marginBottom: 6 },
  coDot: { width: 10, height: 10, borderRadius: 5, flexShrink: 0 },
  coName: { fontSize: 13, fontFamily: 'Inter_500Medium', color: C.text },
  coShort: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textMuted, marginTop: 1 },
  coCheck: { width: 20, height: 20, borderRadius: 5, borderWidth: 1.5, borderColor: C.border, backgroundColor: C.surface, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
});
