import { useRef, useState } from 'react';
import { Keyboard, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { C } from '@/constants/colors';
import { useBottomNavigationInset } from '@/hooks/useBottomNavigationInset';

interface Props {
  canCreate: boolean;
  isSelectMode: boolean;
  showTrash: boolean;
  empty: boolean;
  hasPlans: boolean;
  onQuickPhoto: () => void;
  onFromPlan: () => void;
  onFullForm: () => void;
}

export default function ReserveCreateButton(props: Props) {
  if (!props.canCreate || props.isSelectMode || props.showTrash) return null;
  return <CreateMenu {...props} />;
}

function CreateMenu({ empty, hasPlans, onQuickPhoto, onFromPlan, onFullForm }: Props) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const bottom = useBottomNavigationInset();
  const [open, setOpen] = useState(false);
  const pending = useRef<(() => void) | null>(null);
  const title = t('reservesScreen.fab.createNew');
  const label = empty ? t('reservesScreen.empty.createFirst') : title;
  const close = () => setOpen(false);
  // On iOS wait until the native sheet has closed before presenting the camera.
  function choose(action: () => void) {
    close();
    if (Platform.OS === 'ios') pending.current = action;
    else action();
  }
  function finishDismissal() {
    const action = pending.current;
    pending.current = null;
    action?.();
  }
  const options = [
    { id: 'photo', label: t('reservesScreen.fab.quickPhoto'), icon: 'camera-outline', action: onQuickPhoto },
    { id: 'plan', label: t('reservesScreen.fab.fromPlan'), icon: 'map-outline', action: onFromPlan },
    { id: 'form', label: t('reservesScreen.fab.fullForm'), icon: 'create-outline', action: onFullForm },
  ] as const;
  return (
    <>
      <Pressable
        testID={empty ? 'reserve-create-first' : 'reserve-create'}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        onPress={() => { Keyboard.dismiss(); setOpen(true); }}
        style={({ pressed }) => [s.button, empty ? s.first : s.floating, pressed && s.pressed]}
      >
        <Ionicons name="add" size={empty ? 22 : 30} color="#fff" />
        {empty && <Text style={s.firstLabel}>{label}</Text>}
      </Pressable>
      <Modal visible={open} transparent animationType="slide" onDismiss={finishDismissal}
        statusBarTranslucent navigationBarTranslucent onRequestClose={close}>
        <View style={[s.scrim, { paddingTop: insets.top + 8, paddingLeft: insets.left, paddingRight: insets.right }]}>
          <Pressable accessible={false} style={StyleSheet.absoluteFill} onPress={close} />
          <View accessibilityViewIsModal style={[s.sheet, { paddingBottom: bottom + 12 }]}>
            <View style={s.header}>
              <Text accessibilityRole="header" style={s.title}>{title}</Text>
              <Pressable accessibilityRole="button" testID="reserve-create-close" style={s.close}
                accessibilityLabel={t('reservesScreen.fab.closeMenu')} onPress={close}>
                <Ionicons name="close" size={24} color={C.textSub} />
              </Pressable>
            </View>
            <ScrollView style={s.choices} keyboardShouldPersistTaps="handled">
              {options.map(option => option.id === 'plan' && !hasPlans ? null : (
                <Pressable key={option.id} accessibilityRole="button" accessibilityLabel={option.label}
                  testID={'reserve-create-' + option.id} onPress={() => choose(option.action)}
                  style={({ pressed }) => [s.option, pressed && s.optionPressed]}>
                  <View style={s.icon}><Ionicons name={option.icon} size={22} color={C.primary} /></View>
                  <Text style={s.label}>{option.label}</Text>
                  <Ionicons name="chevron-forward" size={18} color={C.textSub} />
                </Pressable>
              ))}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

// React Navigation already excludes the bottom tab bar from the list's bounds.
const s = StyleSheet.create({
  button: { alignItems: 'center', justifyContent: 'center', backgroundColor: '#003082' },
  floating: {
    position: 'absolute', right: 16, bottom: 16, width: 56, height: 56, borderRadius: 18, zIndex: 2,
    shadowColor: '#003082', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.25, shadowRadius: 8, elevation: 6,
  },
  pressed: { opacity: 0.82 },
  first: { flexDirection: 'row', gap: 6, minHeight: 52, borderRadius: 14, paddingHorizontal: 16, paddingVertical: 10 },
  firstLabel: { flexShrink: 1, color: '#fff', fontSize: 15, fontWeight: '700' },
  scrim: { flex: 1, justifyContent: 'flex-end', alignItems: 'center', backgroundColor: 'rgba(8,31,66,0.44)' },
  sheet: { width: '100%', maxWidth: 600, maxHeight: '100%', backgroundColor: C.surface, paddingTop: 8,
    paddingHorizontal: 16, borderTopLeftRadius: 22, borderTopRightRadius: 22 },
  header: { flexDirection: 'row', alignItems: 'center', paddingVertical: 4 },
  title: { flex: 1, fontSize: 18, color: C.text, fontWeight: '700' },
  close: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  choices: { flexGrow: 0 },
  option: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12, minHeight: 64,
    borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: C.border },
  optionPressed: { backgroundColor: C.surface2 },
  icon: { width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: C.primaryBg },
  label: { flex: 1, fontSize: 16, color: C.text, fontWeight: '600' },
});
