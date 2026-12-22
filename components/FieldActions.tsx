import type { ComponentProps } from 'react';
import { useRef } from 'react';
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { useBottomNavigationInset } from '@/hooks/useBottomNavigationInset';
import { C } from '@/constants/colors';

export function FieldAction({ label, onPress }: { label: string; onPress: () => void }) {
  const { width } = useWindowDimensions();
  const inset = useBottomNavigationInset();
  // On phones the tab navigator already excludes the bottom bar.
  const bottom = 16 + (width >= 768 ? inset : 0);
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
      style={({ pressed }) => [styles.primary, { bottom }, pressed && styles.pressed]}>
      <Ionicons name="add" size={25} color="#fff" />
      <Text style={styles.label}>{label}</Text>
    </Pressable>
  );
}

interface Choice {
  label: string;
  icon: ComponentProps<typeof Ionicons>['name'];
  onPress: () => void;
  destructive?: boolean;
}

export function ChoiceSheet({ visible, title, onClose, choices }: {
  visible: boolean; title: string; onClose: () => void; choices: Choice[];
}) {
  const { t } = useTranslation();
  const { top, left, right } = useSafeAreaInsets();
  const bottom = useBottomNavigationInset();
  const pending = useRef<null | (() => void)>(null);
  const finish = () => {
    const action = pending.current;
    pending.current = null;
    action?.();
  };
  function choose(action: () => void) {
    if (pending.current) return;
    pending.current = action;
    onClose();
    // iOS must dismiss the current controller before presenting the next one.
    if (Platform.OS !== 'ios') requestAnimationFrame(finish);
  }
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}
      onDismiss={finish} statusBarTranslucent navigationBarTranslucent>
      <View style={[styles.overlay, { paddingTop: top + 8, paddingLeft: left, paddingRight: right }]}>
        <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={onClose} />
        <View accessibilityViewIsModal style={[styles.sheet, { paddingBottom: bottom + 12 }]}>
          <View style={styles.heading}>
            <Text accessibilityRole="header" style={styles.title}>{title}</Text>
            <Pressable style={styles.close} accessibilityRole="button" accessibilityLabel={t('common.close')} onPress={onClose}>
              <Ionicons name="close" size={24} color={C.text} />
            </Pressable>
          </View>
          <ScrollView bounces={false} keyboardShouldPersistTaps="handled">
            {choices.map(({ label, icon, onPress, destructive }) => (
              <Pressable key={label} accessibilityRole="button" onPress={() => choose(onPress)}
                style={({ pressed }) => [styles.choice, destructive && styles.destructive, pressed && styles.pressed]}>
                <Ionicons name={icon} size={23} color={destructive ? C.open : C.primary} />
                <Text style={[styles.choiceText, destructive && { color: C.open }]}>{label}</Text>
                <Ionicons name="chevron-forward" size={17} color={C.textSub} />
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  primary: {
    position: 'absolute', right: 16, zIndex: 100, maxWidth: '90%', minHeight: 56,
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
    backgroundColor: C.primary, paddingHorizontal: 18, paddingVertical: 12, borderRadius: 18,
    elevation: 5, shadowColor: C.primaryDark, shadowOffset: { width: 0, height: 4 }, shadowOpacity: .2, shadowRadius: 8,
  },
  label: { flexShrink: 1, fontSize: 15, fontFamily: 'Inter_700Bold', color: '#fff' },
  pressed: { opacity: .73 },
  overlay: { flex: 1, backgroundColor: 'rgba(8,21,43,.42)', justifyContent: 'flex-end' },
  sheet: { paddingHorizontal: 16, paddingTop: 10, width: '100%', maxWidth: 560, maxHeight: '100%', alignSelf: 'center', backgroundColor: C.surface, borderTopLeftRadius: 22, borderTopRightRadius: 22 },
  heading: { flexDirection: 'row', alignItems: 'center', marginBottom: 8 },
  close: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, paddingLeft: 8, color: C.text, fontSize: 19, fontFamily: 'Inter_700Bold' },
  choice: { flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 56, borderRadius: 14, padding: 14, backgroundColor: C.surface2, marginBottom: 8 },
  destructive: { marginTop: 10, backgroundColor: C.openBg },
  choiceText: { flex: 1, fontSize: 16, fontFamily: 'Inter_600SemiBold', color: C.text },
});
