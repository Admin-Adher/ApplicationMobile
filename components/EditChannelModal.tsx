import { useBottomNavigationInset } from '@/hooks/useBottomNavigationInset';
import { View, Text, StyleSheet, Modal, TouchableOpacity, TextInput, ScrollView, Alert, Platform } from 'react-native';
import { useState, useEffect } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { C } from '@/constants/colors';
import { Channel } from '@/constants/types';

const ICONS = [
  'chatbubbles', 'megaphone', 'construct', 'hammer', 'shield-checkmark',
  'star', 'flash', 'flag', 'ribbon', 'layers',
  'clipboard', 'briefcase', 'document-text', 'camera', 'people',
  'alert-circle', 'checkmark-circle', 'information-circle', 'time', 'settings',
];

const COLORS = [
  '#0A84FF', '#7C3AED', '#059669', '#D97706', '#EC4899',
  '#EA580C', '#0891B2', '#65A30D', '#DC2626', '#6366F1',
];

interface Props {
  visible: boolean;
  channel: Channel | null;
  onClose: () => void;
  onSave: (id: string, updates: { name: string; description: string; icon: string; color: string }) => void;
}

export default function EditChannelModal({ visible, channel, onClose, onSave }: Props) {
  const insets = useSafeAreaInsets();
  const bottomInset = useBottomNavigationInset();
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [selectedIcon, setSelectedIcon] = useState('chatbubbles');
  const [selectedColor, setSelectedColor] = useState('#0A84FF');

  useEffect(() => {
    if (channel) {
      setName(channel.name);
      setDescription(channel.description ?? '');
      setSelectedIcon(channel.icon ?? 'chatbubbles');
      setSelectedColor(channel.color ?? '#0A84FF');
    }
  }, [channel]);

  function handleSave() {
    const trimmed = name.trim();
    if (!trimmed) {
      Alert.alert(t('conversationModals.channelRequiredTitle'), t('conversationModals.channelRequiredText'));
      return;
    }
    if (channel) {
      onSave(channel.id, { name: trimmed, description: description.trim(), icon: selectedIcon, color: selectedColor });
    }
    onClose();
  }

  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={onClose}>
      <View style={styles.container}>
        <View style={[styles.header, Platform.OS === 'android' && { paddingTop: insets.top + 14 }]}>
          <TouchableOpacity onPress={onClose} style={styles.cancelBtn}>
            <Text style={styles.cancelText}>{t('common.cancel')}</Text>
          </TouchableOpacity>
          <Text style={styles.title}>{t('conversationModals.editChannel')}</Text>
          <TouchableOpacity onPress={handleSave} style={[styles.saveBtn, { backgroundColor: selectedColor }]}>
            <Text style={styles.saveText}>{t('common.save')}</Text>
          </TouchableOpacity>
        </View>

        <ScrollView contentContainerStyle={[styles.content, { paddingBottom: bottomInset + 20 }]} showsVerticalScrollIndicator={false}>
          <View style={[styles.preview, { backgroundColor: selectedColor + '15', borderColor: selectedColor + '40' }]}>
            <View style={[styles.previewIcon, { backgroundColor: selectedColor + '25' }]}>
              <Ionicons name={selectedIcon as any} size={30} color={selectedColor} />
            </View>
            <Text style={[styles.previewName, { color: selectedColor }]}>{name || t('conversationModals.channelNamePreview')}</Text>
          </View>

          <Text style={styles.label}>{t('conversationModals.channelName')}</Text>
          <TextInput
            style={styles.input}
            placeholder={t('conversationModals.channelNamePlaceholder')}
            placeholderTextColor={C.textMuted}
            value={name}
            onChangeText={setName}
            autoCapitalize="sentences"
            maxLength={40}
          />

          <Text style={styles.label}>{t('conversationModals.descriptionOptional')}</Text>
          <TextInput
            style={[styles.input, styles.inputMulti]}
            placeholder={t('conversationModals.descriptionPlaceholder')}
            placeholderTextColor={C.textMuted}
            value={description}
            onChangeText={setDescription}
            multiline
            numberOfLines={2}
            maxLength={120}
          />

          <Text style={styles.label}>{t('conversationModals.color')}</Text>
          <View style={styles.colorRow}>
            {COLORS.map(col => (
              <TouchableOpacity
                key={col}
                accessibilityRole="radio" accessibilityLabel={col} accessibilityState={{ selected: selectedColor === col }} style={[styles.colorDot, { backgroundColor: col }, selectedColor === col && styles.colorDotSelected]}
                onPress={() => setSelectedColor(col)}
                activeOpacity={0.8}
              >
                {selectedColor === col && <Ionicons name="checkmark" size={14} color="#fff" />}
              </TouchableOpacity>
            ))}
          </View>

          <Text style={styles.label}>{t('conversationModals.icon')}</Text>
          <View style={styles.iconGrid}>
            {ICONS.map(icon => (
              <TouchableOpacity
                key={icon}
                style={[styles.iconBtn, selectedIcon === icon && { backgroundColor: selectedColor + '25', borderColor: selectedColor }]}
                onPress={() => setSelectedIcon(icon)}
                activeOpacity={0.75}
              >
                <Ionicons name={icon as any} size={22} color={selectedIcon === icon ? selectedColor : C.textSub} />
              </TouchableOpacity>
            ))}
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.bg },
  header: {
    flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between',
    paddingHorizontal: 16, paddingVertical: 14,
    borderBottomWidth: 1, borderBottomColor: C.border,
    backgroundColor: C.surface,
  },
  cancelBtn: { paddingVertical: 6, paddingHorizontal: 4 },
  cancelText: { fontSize: 15, fontFamily: 'Inter_400Regular', color: C.textSub },
  title: { fontSize: 16, fontFamily: 'Inter_700Bold', color: C.text },
  saveBtn: { paddingHorizontal: 16, paddingVertical: 7, borderRadius: 20 },
  saveText: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: '#fff' },
  content: { padding: 20, paddingBottom: 40 },
  preview: {
    flexDirection: 'row', alignItems: 'center', gap: 14,
    padding: 16, borderRadius: 16, borderWidth: 1,
    marginBottom: 24,
  },
  previewIcon: { width: 52, height: 52, borderRadius: 14, alignItems: 'center', justifyContent: 'center' },
  previewName: { fontSize: 18, fontFamily: 'Inter_700Bold', flex: 1 },
  label: {
    fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.textSub,
    textTransform: 'uppercase', letterSpacing: 0.6, marginBottom: 10, marginTop: 4,
  },
  input: {
    backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border,
    paddingHorizontal: 14, paddingVertical: 12, fontSize: 15, fontFamily: 'Inter_400Regular',
    color: C.text, marginBottom: 20,
  },
  inputMulti: { minHeight: 72, textAlignVertical: 'top' },
  colorRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginBottom: 24 },
  colorDot: {
    width: 48, height: 48, borderRadius: 24,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 3, borderColor: 'transparent',
  },
  colorDotSelected: { borderColor: C.text },
  iconGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 10, marginBottom: 20 },
  iconBtn: {
    width: 48, height: 48, borderRadius: 12,
    alignItems: 'center', justifyContent: 'center',
    backgroundColor: C.surface, borderWidth: 1, borderColor: C.border,
  },
});
