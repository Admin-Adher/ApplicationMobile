import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import type { ReservePhoto } from '@/constants/types';
import { C } from '@/constants/colors';
import { MediaImage } from '@/components/MediaImage';

interface Props {
  photos: ReservePhoto[];
  onChange: (photos: ReservePhoto[]) => void;
  renderPreview?: (photo: ReservePhoto) => ReactNode;
  onToggleKind?: (id: string) => void;
  onAnnotate?: (photo: ReservePhoto) => void;
  disabled?: boolean;
  limit?: number;
}

// Removal changes only the form. Keep each complete photo (including local URI
// and annotations) until the form closes, so several removals can be undone.
export default function DraftPhotoControls({ photos, onChange, renderPreview, onToggleKind, onAnnotate, disabled, limit = 6 }: Props) {
  const { t } = useTranslation();
  const [removed, setRemoved] = useState<{ index: number; photo: ReservePhoto }[]>([]);

  function remove(index: number) {
    const photo = photos[index];
    if (disabled || !photo) return;
    setRemoved(prev => [...prev, { index, photo }]);
    onChange(photos.filter((_, i) => i !== index));
  }

  function undo() {
    const last = removed[removed.length - 1];
    if (disabled || !last || photos.length >= limit) return;
    setRemoved(prev => prev.slice(0, -1));
    if (photos.some(p => p.id === last.photo.id)) return;
    const next = photos.slice();
    next.splice(last.index, 0, last.photo);
    onChange(next);
  }

  return (
    <>
      {photos.length > 0 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
          style={{ flexGrow: 0 }} contentContainerStyle={s.list}>
          {photos.map((photo, index) => {
            const defect = photo.kind === 'defect';
            const kind = defect ? t('reserveNew.photoDefect') : t('reserveNew.photoResolved');
            const preview = (
              <>
                {renderPreview ? renderPreview(photo) : <MediaImage source={{ uri: photo.uri }} style={s.image} resizeMode="cover" />}
                <View style={[s.badge, { backgroundColor: defect ? '#9F2424' : '#116740' }]}>
                  <Text style={s.badgeText}>{kind}</Text>
                </View>
              </>
            );
            return (
              <View key={photo.id} style={s.card}>
                {onToggleKind ? (
                  <TouchableOpacity accessibilityRole="button" disabled={disabled}
                    accessibilityLabel={kind + ' ' + (index + 1)} accessibilityHint={t('reserveNew.photoToggleHint')}
                    onPress={() => onToggleKind(photo.id)}>
                    {preview}
                  </TouchableOpacity>
                ) : <View>{preview}</View>}
                <View style={s.tools}>
                  {onAnnotate && (
                    <TouchableOpacity style={s.action} accessibilityRole="button" disabled={disabled}
                      accessibilityLabel={t('photoAnnotator.titleEdit') + ' ' + (index + 1)}
                      onPress={() => onAnnotate(photo)}>
                      <Ionicons name="pencil-outline" size={18} color={C.primary} />
                      {!!photo.annotations?.length && <Text style={s.count}>{photo.annotations.length}</Text>}
                    </TouchableOpacity>
                  )}
                  <TouchableOpacity style={s.action} accessibilityRole="button" disabled={disabled}
                    accessibilityLabel={t('reserveNew.remove') + ' · ' + t('reserveNew.photo') + ' ' + (index + 1)}
                    testID={'draft-photo-remove-' + index} onPress={() => remove(index)}>
                    <Ionicons name="trash-outline" size={18} color={C.open} />
                  </TouchableOpacity>
                </View>
              </View>
            );
          })}
        </ScrollView>
      )}
      {removed.length > 0 && photos.length < limit && (
        <TouchableOpacity testID="draft-photo-undo" style={s.undo} disabled={disabled} onPress={undo}
          accessibilityRole="button" accessibilityLiveRegion="polite">
          <Ionicons name="arrow-undo-outline" size={18} color={C.primary} />
          <Text style={s.undoText}>{t('reserveNew.undoPhotoRemoval')}</Text>
        </TouchableOpacity>
      )}
    </>
  );
}

const s = StyleSheet.create({
  list: { gap: 8, paddingBottom: 8 },
  card: { width: 110, borderRadius: 12, overflow: 'hidden', backgroundColor: C.surface, borderWidth: 1, borderColor: C.border },
  image: { width: '100%', height: 84 },
  badge: { position: 'absolute', bottom: 0, left: 0, right: 0, paddingVertical: 3, alignItems: 'center' },
  badgeText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  tools: { flexDirection: 'row', gap: 4, paddingHorizontal: 2 },
  action: { flex: 1, minWidth: 48, minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 3 },
  count: { color: C.primary, fontSize: 11, fontWeight: '700' },
  undo: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', minHeight: 48, gap: 8,
    backgroundColor: C.primaryBg, borderRadius: 12, paddingHorizontal: 12, marginBottom: 8 },
  undoText: { color: C.primary, fontWeight: '600', flexShrink: 1 },
});
