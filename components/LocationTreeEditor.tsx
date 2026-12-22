import React, { useState } from 'react';
import {
  View, Text, StyleSheet, ScrollView, TextInput, TouchableOpacity,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { showAlert } from '@/lib/appAlert';
import { useTranslation } from 'react-i18next';
import { C } from '@/constants/colors';
import { ChantierBuilding, ChantierLevel, ChantierZone } from '@/constants/types';
import { genId } from '@/lib/utils';

function generateLevels(basements: number, floors: number): ChantierLevel[] {
  const levels: ChantierLevel[] = [];
  for (let i = basements; i >= 1; i--) {
    levels.push({ id: genId(), name: `SS${i}`, zones: [] });
  }
  levels.push({ id: genId(), name: 'RDC', zones: [] });
  for (let i = 1; i <= floors; i++) {
    levels.push({ id: genId(), name: `R+${i}`, zones: [] });
  }
  return levels;
}

interface Props {
  buildings: ChantierBuilding[];
  onChange: (buildings: ChantierBuilding[]) => void;
}

export default function LocationTreeEditor({ buildings, onChange }: Props) {
  const { t } = useTranslation();
  const [basements, setBasements] = useState(1);
  const [floors, setFloors] = useState(3);
  const [expandedBuildingId, setExpandedBuildingId] = useState<string | null>(null);
  const [newBuildingName, setNewBuildingName] = useState('');
  const [newLevelName, setNewLevelName] = useState<Record<string, string>>({});
  const [newZoneName, setNewZoneName] = useState<Record<string, string>>({});

  function addBuilding() {
    const name = newBuildingName.trim();
    if (!name) return;
    const exists = buildings.some(b => b.name.toLowerCase() === name.toLowerCase());
    if (exists) { showAlert(t('locationTreeEditor.duplicateTitle'), t('locationTreeEditor.buildingExists')); return; }
    const newBuilding: ChantierBuilding = {
      id: genId(), name,
      levels: generateLevels(basements, floors),
    };
    onChange([...buildings, newBuilding]);
    setNewBuildingName('');
    setExpandedBuildingId(newBuilding.id);
  }

  function removeBuilding(id: string) {
    showAlert(t('locationTreeEditor.deleteTitle'), t('locationTreeEditor.deleteBuildingMessage'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('common.delete'), style: 'destructive', onPress: () => {
        onChange(buildings.filter(b => b.id !== id));
        if (expandedBuildingId === id) setExpandedBuildingId(null);
      }},
    ]);
  }

  function renameBuildingLevel(bId: string, lId: string, newName: string) {
    onChange(buildings.map(b => b.id !== bId ? b : {
      ...b,
      levels: b.levels.map(l => l.id !== lId ? l : { ...l, name: newName }),
    }));
  }

  function renameBuilding(bId: string, newName: string) {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const current = buildings.find(b => b.id === bId);
    if (!current) return;
    if (current.name === trimmed) return;
    const exists = buildings.some(b => b.id !== bId && b.name.toLowerCase() === trimmed.toLowerCase());
    if (exists) {
      showAlert(t('locationTreeEditor.duplicateTitle'), t('locationTreeEditor.otherBuildingExists'));
      return;
    }
    onChange(buildings.map(b => b.id !== bId ? b : { ...b, name: trimmed }));
  }

  function removeLevel(bId: string, lId: string) {
    onChange(buildings.map(b => b.id !== bId ? b : {
      ...b,
      levels: b.levels.filter(l => l.id !== lId),
    }));
  }

  function addLevel(bId: string) {
    const name = (newLevelName[bId] ?? '').trim();
    if (!name) return;
    const building = buildings.find(b => b.id === bId);
    if (!building) return;
    if (building.levels.some(l => l.name.toLowerCase() === name.toLowerCase())) {
      showAlert(t('locationTreeEditor.duplicateTitle'), t('locationTreeEditor.levelExists'));
      return;
    }
    const newLevel: ChantierLevel = { id: genId(), name, zones: [] };
    onChange(buildings.map(b => b.id !== bId ? b : { ...b, levels: [...b.levels, newLevel] }));
    setNewLevelName(prev => ({ ...prev, [bId]: '' }));
  }

  function addZone(bId: string, lId: string) {
    const key = `${bId}_${lId}`;
    const name = (newZoneName[key] ?? '').trim();
    if (!name) return;
    const building = buildings.find(b => b.id === bId);
    const level = building?.levels.find(l => l.id === lId);
    if (!level) return;
    if (level.zones.some(z => z.name.toLowerCase() === name.toLowerCase())) {
      showAlert(t('locationTreeEditor.duplicateTitle'), t('locationTreeEditor.zoneExists'));
      return;
    }
    const newZone: ChantierZone = { id: genId(), name };
    onChange(buildings.map(b => b.id !== bId ? b : {
      ...b,
      levels: b.levels.map(l => l.id !== lId ? l : { ...l, zones: [...l.zones, newZone] }),
    }));
    setNewZoneName(prev => ({ ...prev, [key]: '' }));
  }

  function removeZone(bId: string, lId: string, zId: string) {
    onChange(buildings.map(b => b.id !== bId ? b : {
      ...b,
      levels: b.levels.map(l => l.id !== lId ? l : {
        ...l, zones: l.zones.filter(z => z.id !== zId),
      }),
    }));
  }

  function renameZone(bId: string, lId: string, zId: string, newName: string) {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const building = buildings.find(b => b.id === bId);
    const level = building?.levels.find(l => l.id === lId);
    if (!level) return;
    const current = level.zones.find(z => z.id === zId);
    if (!current || current.name === trimmed) return;
    if (level.zones.some(z => z.id !== zId && z.name.toLowerCase() === trimmed.toLowerCase())) {
      showAlert(t('locationTreeEditor.duplicateTitle'), t('locationTreeEditor.otherZoneExists'));
      return;
    }
    onChange(buildings.map(b => b.id !== bId ? b : {
      ...b,
      levels: b.levels.map(l => l.id !== lId ? l : {
        ...l, zones: l.zones.map(z => z.id !== zId ? z : { ...z, name: trimmed }),
      }),
    }));
  }

  function applyGenerator(bId: string) {
    const generatedLevels = generateLevels(basements, floors);
    onChange(buildings.map(b => b.id !== bId ? b : { ...b, levels: generatedLevels }));
  }

  function moveItem<T>(arr: T[], index: number, dir: -1 | 1): T[] {
    const next = [...arr];
    const target = index + dir;
    if (target < 0 || target >= next.length) return next;
    [next[index], next[target]] = [next[target], next[index]];
    return next;
  }

  function moveBuilding(bId: string, dir: -1 | 1) {
    const idx = buildings.findIndex(b => b.id === bId);
    if (idx < 0) return;
    onChange(moveItem(buildings, idx, dir));
  }

  function moveLevel(bId: string, lId: string, dir: -1 | 1) {
    onChange(buildings.map(b => {
      if (b.id !== bId) return b;
      const idx = b.levels.findIndex(l => l.id === lId);
      if (idx < 0) return b;
      return { ...b, levels: moveItem(b.levels, idx, dir) };
    }));
  }

  function moveZone(bId: string, lId: string, zId: string, dir: -1 | 1) {
    onChange(buildings.map(b => {
      if (b.id !== bId) return b;
      return {
        ...b,
        levels: b.levels.map(l => {
          if (l.id !== lId) return l;
          const idx = l.zones.findIndex(z => z.id === zId);
          if (idx < 0) return l;
          return { ...l, zones: moveItem(l.zones, idx, dir) };
        }),
      };
    }));
  }

  const previewLevels = [
    ...(basements > 0 ? Array.from({ length: basements }, (_, i) => `SS${basements - i}`) : []),
    'RDC',
    ...(floors > 0
      ? [
          ...Array.from({ length: Math.min(floors, 5) }, (_, i) => `R+${i + 1}`),
          ...(floors > 5 ? [`... R+${floors}`] : []),
        ]
      : []),
  ].join(', ');

  return (
    <View>
      <View style={styles.generatorCard}>
        <View style={styles.generatorHeader}>
          <Ionicons name="flash-outline" size={14} color={C.primary} />
          <Text style={styles.generatorTitle}>{t('locationTreeEditor.quickGenerator')}</Text>
        </View>
        <View style={styles.generatorRow}>
          <View style={styles.counterGroup}>
            <Text style={styles.counterLabel}>{t('locationTreeEditor.basements')}</Text>
            <View style={styles.counterRow}>
              <TouchableOpacity
                accessibilityRole="button" accessibilityLabel={t('locationTreeEditor.basements') + ' · ' + t('controls.less')}
                style={[styles.counterBtn]}
                onPress={() => setBasements(Math.max(0, basements - 1))}
              >
                <Ionicons name="remove" size={14} color={C.text} />
              </TouchableOpacity>
              <Text style={styles.counterValue}>{basements}</Text>
              <TouchableOpacity
                accessibilityRole="button" accessibilityLabel={t('locationTreeEditor.basements') + ' · ' + t('controls.more')}
                style={[styles.counterBtn]}
                onPress={() => setBasements(basements + 1)}
              >
                <Ionicons name="add" size={14} color={C.text} />
              </TouchableOpacity>
            </View>
          </View>
          
          <View style={styles.counterGroup}>
            <Text style={styles.counterLabel}>{t('locationTreeEditor.floors')}</Text>
            <View style={styles.counterRow}>
              <TouchableOpacity
                accessibilityRole="button" accessibilityLabel={t('locationTreeEditor.floors') + ' · ' + t('controls.less')}
                style={[styles.counterBtn]}
                onPress={() => setFloors(Math.max(0, floors - 1))}
              >
                <Ionicons name="remove" size={14} color={C.text} />
              </TouchableOpacity>
              <Text style={styles.counterValue}>{floors}</Text>
              <TouchableOpacity
                accessibilityRole="button" accessibilityLabel={t('locationTreeEditor.floors') + ' · ' + t('controls.more')}
                style={[styles.counterBtn]}
                onPress={() => setFloors(floors + 1)}
              >
                <Ionicons name="add" size={14} color={C.text} />
              </TouchableOpacity>
            </View>
          </View>
        </View>
        <Text style={styles.generatorPreview}>
          {t('locationTreeEditor.generates', { levels: previewLevels })}
        </Text>
        <Text style={styles.generatorHint}>
          {t('locationTreeEditor.generatorHint')}
        </Text>
      </View>

      {buildings.map((building, bIdx) => (
        <View key={building.id} style={styles.buildingCard}>
          <BuildingHeader
            building={building}
            expanded={expandedBuildingId === building.id}
            canMoveUp={bIdx > 0}
            canMoveDown={bIdx < buildings.length - 1}
            onMoveUp={() => moveBuilding(building.id, -1)}
            onMoveDown={() => moveBuilding(building.id, 1)}
            onToggle={() => setExpandedBuildingId(
              expandedBuildingId === building.id ? null : building.id
            )}
            onRename={(name) => renameBuilding(building.id, name)}
            onRemove={() => removeBuilding(building.id)}
          />

          {expandedBuildingId === building.id && (
            <View style={styles.buildingBody}>
              {/* Réinitialiser niveaux */}
              <TouchableOpacity
                style={styles.resetLevelsBtn}
                onPress={() => {
                  showAlert(
                    t('locationTreeEditor.resetLevelsTitle'),
                    t('locationTreeEditor.resetLevelsMessage', { building: building.name, basements, floors }),
                    [
                      { text: t('common.cancel'), style: 'cancel' },
                      { text: t('locationTreeEditor.apply'), onPress: () => applyGenerator(building.id) },
                    ]
                  );
                }}
                activeOpacity={0.7}
              >
                <Ionicons name="refresh-outline" size={13} color={C.primary} />
                <Text style={styles.resetLevelsBtnText}>{t('locationTreeEditor.resetWithGenerator')}</Text>
              </TouchableOpacity>

              {building.levels.length === 0 && (
                <Text style={styles.emptyHint}>{t('locationTreeEditor.noLevels')}</Text>
              )}
              {building.levels.map((level, idx) => (
                <LevelRow
                  key={level.id}
                  level={level}
                  buildingId={building.id}
                  newZoneName={newZoneName}
                  setNewZoneName={setNewZoneName}
                  canMoveUp={idx > 0}
                  canMoveDown={idx < building.levels.length - 1}
                  onMoveUp={() => moveLevel(building.id, level.id, -1)}
                  onMoveDown={() => moveLevel(building.id, level.id, 1)}
                  onRename={(name) => renameBuildingLevel(building.id, level.id, name)}
                  onRemove={() => removeLevel(building.id, level.id)}
                  onAddZone={() => addZone(building.id, level.id)}
                  onRemoveZone={(zId) => removeZone(building.id, level.id, zId)}
                  onRenameZone={(zId, name) => renameZone(building.id, level.id, zId, name)}
                  onMoveZone={(zId, dir) => moveZone(building.id, level.id, zId, dir)}
                />
              ))}

              <View style={styles.addRow}>
                <TextInput
                  style={styles.addInput}
                  placeholder={t('locationTreeEditor.newLevelPlaceholder')}
                  placeholderTextColor={C.textMuted}
                  value={newLevelName[building.id] ?? ''}
                  onChangeText={v => setNewLevelName(prev => ({ ...prev, [building.id]: v }))}
                  onSubmitEditing={() => addLevel(building.id)}
                  returnKeyType="done"
                />
                <TouchableOpacity
                  accessibilityRole="button" accessibilityLabel={t('common.add')} style={[styles.addBtn, !(newLevelName[building.id] ?? '').trim() && styles.addBtnDisabled]}
                  onPress={() => addLevel(building.id)}
                  disabled={!(newLevelName[building.id] ?? '').trim()}
                >
                  <Ionicons name="add" size={16} color="#fff" />
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      ))}

      <View style={styles.addBuildingRow}>
        <TextInput
          style={styles.addBuildingInput}
          placeholder={t('locationTreeEditor.buildingPlaceholder')}
          placeholderTextColor={C.textMuted}
          value={newBuildingName}
          onChangeText={setNewBuildingName}
          onSubmitEditing={addBuilding}
          returnKeyType="done"
        />
        <TouchableOpacity
          style={[styles.addBuildingBtn, !newBuildingName.trim() && styles.addBtnDisabled]}
          onPress={addBuilding}
          disabled={!newBuildingName.trim()}
        >
          <Ionicons name="add" size={16} color="#fff" />
          <Text style={styles.addBuildingBtnText}>{t('locationTreeEditor.add')}</Text>
        </TouchableOpacity>
      </View>

      {buildings.length === 0 && (
        <View style={styles.emptyState}>
          <Ionicons name="business-outline" size={32} color={C.textMuted} />
          <Text style={styles.emptyStateText}>{t('locationTreeEditor.emptyBuildings')}</Text>
        </View>
      )}
    </View>
  );
}

function BuildingHeader({
  building,
  expanded,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onToggle,
  onRename,
  onRemove,
}: {
  building: ChantierBuilding;
  expanded: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onToggle: () => void;
  onRename: (name: string) => void;
  onRemove: () => void;
}) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(building.name);

  function commit() {
    const next = editName.trim();
    if (next && next !== building.name) {
      onRename(next);
    } else {
      setEditName(building.name);
    }
    setEditing(false);
  }

  return (
    <View style={styles.buildingHeader}>
      <TouchableOpacity
        onPress={onToggle}
        activeOpacity={0.8}
        accessibilityRole="button" accessibilityLabel={building.name} style={styles.buildingIconWrap}
      >
        <Ionicons name="business-outline" size={16} color={C.primary} />
      </TouchableOpacity>
      <View style={{ flex: 1 }}>
        {editing ? (
          <TextInput
            style={styles.buildingNameInput}
            value={editName}
            onChangeText={setEditName}
            autoFocus
            onBlur={commit}
            onSubmitEditing={commit}
            returnKeyType="done"
            selectTextOnFocus
          />
        ) : (
          <TouchableOpacity
            onPress={() => { setEditName(building.name); setEditing(true); }}
            activeOpacity={0.7}
          >
            <View style={styles.buildingNameRow}>
              <Text style={styles.buildingName}>{building.name}</Text>
              <Ionicons name="pencil-outline" size={12} color={C.textMuted} />
            </View>
          </TouchableOpacity>
        )}
        <TouchableOpacity onPress={onToggle} activeOpacity={0.8}>
          <Text style={styles.buildingMeta}>
            {t('locationTreeEditor.levelsCount', { count: building.levels.length })}
            {building.levels.length > 0
              ? t('locationTreeEditor.levelRange', {
                  first: building.levels[0].name,
                  last: building.levels[building.levels.length - 1].name,
                })
              : ''}
          </Text>
        </TouchableOpacity>
      </View>
      <View style={styles.reorderColumn}>
        <TouchableOpacity
          onPress={onMoveUp}
          disabled={!canMoveUp}
          hitSlop={6}
          style={styles.reorderBtn}
        >
          <Ionicons name="chevron-up" size={14} color={canMoveUp ? C.text : C.border} />
        </TouchableOpacity>
        <TouchableOpacity
          onPress={onMoveDown}
          disabled={!canMoveDown}
          hitSlop={6}
          style={styles.reorderBtn}
        >
          <Ionicons name="chevron-down" size={14} color={canMoveDown ? C.text : C.border} />
        </TouchableOpacity>
      </View>
      <TouchableOpacity
        onPress={onRemove}
        hitSlop={10}
        style={styles.buildingDeleteBtn}
      >
        <Ionicons name="trash-outline" size={15} color={C.critical} />
      </TouchableOpacity>
      <TouchableOpacity onPress={onToggle} hitSlop={8}>
        <Ionicons
          name={expanded ? 'chevron-up' : 'chevron-down'}
          size={16}
          color={C.textMuted}
        />
      </TouchableOpacity>
    </View>
  );
}

function LevelRow({
  level,
  buildingId,
  newZoneName,
  setNewZoneName,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onRename,
  onRemove,
  onAddZone,
  onRemoveZone,
  onRenameZone,
  onMoveZone,
}: {
  level: ChantierLevel;
  buildingId: string;
  newZoneName: Record<string, string>;
  setNewZoneName: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRename: (name: string) => void;
  onRemove: () => void;
  onAddZone: () => void;
  onRemoveZone: (zId: string) => void;
  onRenameZone: (zId: string, name: string) => void;
  onMoveZone: (zId: string, dir: -1 | 1) => void;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(level.name);
  const key = `${buildingId}_${level.id}`;

  return (
    <View style={styles.levelRow}>
      <View style={styles.levelHeader}>
        <View style={styles.levelDot} />
        {editing ? (
          <TextInput
            style={styles.levelEditInput}
            value={editName}
            onChangeText={setEditName}
            autoFocus
            onBlur={() => {
              if (editName.trim()) onRename(editName.trim());
              else setEditName(level.name);
              setEditing(false);
            }}
            returnKeyType="done"
            onSubmitEditing={() => {
              if (editName.trim()) onRename(editName.trim());
              else setEditName(level.name);
              setEditing(false);
            }}
          />
        ) : (
          <TouchableOpacity onPress={() => setEditing(true)} style={{ flex: 1 }}>
            <Text style={styles.levelName}>{level.name}</Text>
          </TouchableOpacity>
        )}
        <TouchableOpacity
          onPress={() => setExpanded(!expanded)}
          hitSlop={8}
          style={styles.levelZoneBtn}
        >
          <Ionicons name="layers-outline" size={13} color={C.textMuted} />
          {level.zones.length > 0 && (
            <Text style={styles.levelZoneCount}>{level.zones.length}</Text>
          )}
        </TouchableOpacity>
        <TouchableOpacity
          onPress={onMoveUp}
          disabled={!canMoveUp}
          hitSlop={6}
          style={styles.levelMoveBtn}
        >
          <Ionicons name="chevron-up" size={12} color={canMoveUp ? C.textSub : C.border} />
        </TouchableOpacity>
        <TouchableOpacity
          onPress={onMoveDown}
          disabled={!canMoveDown}
          hitSlop={6}
          style={styles.levelMoveBtn}
        >
          <Ionicons name="chevron-down" size={12} color={canMoveDown ? C.textSub : C.border} />
        </TouchableOpacity>
        <TouchableOpacity onPress={onRemove} hitSlop={8} style={styles.levelDeleteBtn}>
          <Ionicons name="close" size={13} color={C.textMuted} />
        </TouchableOpacity>
      </View>

      {expanded && (
        <View style={styles.zoneContainer}>
          {level.zones.map((zone, zIdx) => (
            <ZoneRow
              key={zone.id}
              zone={zone}
              canMoveUp={zIdx > 0}
              canMoveDown={zIdx < level.zones.length - 1}
              onMoveUp={() => onMoveZone(zone.id, -1)}
              onMoveDown={() => onMoveZone(zone.id, 1)}
              onRename={(name) => onRenameZone(zone.id, name)}
              onRemove={() => onRemoveZone(zone.id)}
            />
          ))}
          <View style={styles.zoneAddRow}>
            <TextInput
              style={styles.zoneInput}
              placeholder={t('locationTreeEditor.zonePlaceholder')}
              placeholderTextColor={C.textMuted}
              value={newZoneName[key] ?? ''}
              onChangeText={v => setNewZoneName(prev => ({ ...prev, [key]: v }))}
              onSubmitEditing={onAddZone}
              returnKeyType="done"
            />
            <TouchableOpacity
              accessibilityRole="button" accessibilityLabel={t('common.add')} style={[styles.zoneAddBtn, !(newZoneName[key] ?? '').trim() && styles.addBtnDisabled]}
              onPress={onAddZone}
              disabled={!(newZoneName[key] ?? '').trim()}
            >
              <Ionicons name="add" size={13} color="#fff" />
            </TouchableOpacity>
          </View>
        </View>
      )}
    </View>
  );
}

function ZoneRow({
  zone,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onRename,
  onRemove,
}: {
  zone: ChantierZone;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRename: (name: string) => void;
  onRemove: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [editName, setEditName] = useState(zone.name);

  function commit() {
    const next = editName.trim();
    if (next && next !== zone.name) {
      onRename(next);
    } else {
      setEditName(zone.name);
    }
    setEditing(false);
  }

  return (
    <View style={styles.zoneRow}>
      <Ionicons name="navigate-circle-outline" size={11} color={C.textMuted} />
      {editing ? (
        <TextInput
          style={styles.zoneEditInput}
          value={editName}
          onChangeText={setEditName}
          autoFocus
          onBlur={commit}
          onSubmitEditing={commit}
          returnKeyType="done"
          selectTextOnFocus
        />
      ) : (
        <TouchableOpacity
          onPress={() => { setEditName(zone.name); setEditing(true); }}
          activeOpacity={0.7}
          style={{ flex: 1 }}
        >
          <Text style={styles.zoneName}>{zone.name}</Text>
        </TouchableOpacity>
      )}
      <TouchableOpacity onPress={onMoveUp} disabled={!canMoveUp} hitSlop={6} style={styles.zoneMoveBtn}>
        <Ionicons name="chevron-up" size={11} color={canMoveUp ? C.textSub : C.border} />
      </TouchableOpacity>
      <TouchableOpacity onPress={onMoveDown} disabled={!canMoveDown} hitSlop={6} style={styles.zoneMoveBtn}>
        <Ionicons name="chevron-down" size={11} color={canMoveDown ? C.textSub : C.border} />
      </TouchableOpacity>
      <TouchableOpacity onPress={onRemove} hitSlop={8}>
        <Ionicons name="close" size={11} color={C.textMuted} />
      </TouchableOpacity>
    </View>
  );
}

const styles = StyleSheet.create({
  generatorCard: {
    backgroundColor: C.primaryBg, borderRadius: 12, padding: 14,
    borderWidth: 1, borderColor: C.primary + '30', marginBottom: 16,
  },
  generatorHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 12 },
  generatorTitle: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: C.primary },
  generatorRow: { gap: 10, flexWrap: 'wrap', flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
  counterGroup: { minWidth: 154, flex: 1, alignItems: 'center' },
  counterLabel: { fontSize: 11, fontFamily: 'Inter_500Medium', color: C.textSub, marginBottom: 6 },
  counterRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  counterBtn: {
    width: 48, height: 48, borderRadius: 14, backgroundColor: C.surface,
    borderWidth: 1, borderColor: C.border, alignItems: 'center', justifyContent: 'center',
  },
  counterValue: { fontSize: 20, fontFamily: 'Inter_700Bold', color: C.text, minWidth: 32, textAlign: 'center' },
  counterSep: { width: 1, height: 40, backgroundColor: C.border, marginHorizontal: 12 },
  generatorPreview: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textSub, lineHeight: 15, marginBottom: 4 },
  generatorHint: { fontSize: 10, fontFamily: 'Inter_400Regular', color: C.textMuted, lineHeight: 14 },

  buildingCard: {
    backgroundColor: C.surface, borderRadius: 12, borderWidth: 1,
    borderColor: C.border, marginBottom: 10, overflow: 'hidden',
  },
  buildingHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 10, padding: 14,
  },
  buildingIconWrap: {
    width: 48, height: 48, borderRadius: 14,
    backgroundColor: C.primaryBg, alignItems: 'center', justifyContent: 'center',
  },
  buildingNameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  buildingName: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: C.text },
  buildingNameInput: {
    fontSize: 14, fontFamily: 'Inter_600SemiBold', color: C.text,
    borderBottomWidth: 1, borderBottomColor: C.primary, paddingVertical: 2, paddingHorizontal: 0,
  },
  buildingMeta: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textMuted, marginTop: 1 },
  buildingDeleteBtn: { padding: 6 },
  reorderColumn: { flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 2, marginRight: 2 },
  reorderBtn: {
    width: 22, height: 18, borderRadius: 5, backgroundColor: C.inputBg,
    borderWidth: 1, borderColor: C.border, alignItems: 'center', justifyContent: 'center',
  },
  levelMoveBtn: { paddingHorizontal: 4, paddingVertical: 2 },
  zoneMoveBtn: { paddingHorizontal: 3, paddingVertical: 2 },
  buildingBody: { borderTopWidth: 1, borderTopColor: C.border, padding: 14, paddingTop: 12 },

  resetLevelsBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 8,
    paddingHorizontal: 12, backgroundColor: C.primaryBg, borderRadius: 8,
    borderWidth: 1, borderColor: C.primary + '30', marginBottom: 12,
    alignSelf: 'flex-start',
  },
  resetLevelsBtnText: { fontSize: 12, fontFamily: 'Inter_500Medium', color: C.primary },

  emptyHint: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textMuted, textAlign: 'center', paddingVertical: 8 },

  levelRow: { marginBottom: 2 },
  levelHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 6 },
  levelDot: { width: 6, height: 6, borderRadius: 3, backgroundColor: C.primary + '60' },
  levelName: { fontSize: 13, fontFamily: 'Inter_400Regular', color: C.text },
  levelEditInput: {
    flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular', color: C.text,
    borderBottomWidth: 1, borderBottomColor: C.primary, paddingBottom: 2,
  },
  levelZoneBtn: { flexDirection: 'row', alignItems: 'center', gap: 3, padding: 4 },
  levelZoneCount: { fontSize: 10, fontFamily: 'Inter_600SemiBold', color: C.textMuted },
  levelDeleteBtn: { padding: 4 },

  zoneContainer: { paddingLeft: 18, marginBottom: 6 },
  zoneRow: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4 },
  zoneName: { flex: 1, fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textSub },
  zoneEditInput: {
    flex: 1, fontSize: 12, fontFamily: 'Inter_400Regular', color: C.text,
    borderBottomWidth: 1, borderBottomColor: C.primary, paddingVertical: 1, paddingHorizontal: 0,
  },
  zoneAddRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  zoneInput: {
    flex: 1, fontSize: 12, fontFamily: 'Inter_400Regular', color: C.text,
    backgroundColor: C.inputBg, borderWidth: 1, borderColor: C.border,
    borderRadius: 8, paddingHorizontal: 10, paddingVertical: 6,
  },
  zoneAddBtn: {
    width: 48, height: 48, borderRadius: 14,
    backgroundColor: C.primary, alignItems: 'center', justifyContent: 'center',
  },

  addRow: { flexDirection: 'row', gap: 8, marginTop: 8 },
  addInput: {
    flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular', color: C.text,
    backgroundColor: C.inputBg, borderWidth: 1, borderColor: C.border,
    borderRadius: 10, paddingHorizontal: 12, paddingVertical: 8,
  },
  addBtn: {
    width: 48, height: 48, borderRadius: 14,
    backgroundColor: C.primary, alignItems: 'center', justifyContent: 'center',
  },
  addBtnDisabled: { backgroundColor: C.border },

  addBuildingRow: { flexDirection: 'row', gap: 8, marginTop: 4 },
  addBuildingInput: {
    flex: 1, fontSize: 13, fontFamily: 'Inter_400Regular', color: C.text,
    backgroundColor: C.inputBg, borderWidth: 1, borderColor: C.border,
    borderRadius: 10, paddingHorizontal: 14, paddingVertical: 10,
  },
  addBuildingBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 14,
    paddingVertical: 10, borderRadius: 10, backgroundColor: C.primary,
  },
  addBuildingBtnText: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: '#fff' },

  emptyState: { alignItems: 'center', paddingVertical: 24, gap: 10 },
  emptyStateText: {
    fontSize: 13, fontFamily: 'Inter_400Regular', color: C.textMuted,
    textAlign: 'center', lineHeight: 18,
  },
});
