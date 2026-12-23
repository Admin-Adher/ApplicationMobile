import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { C } from '../../constants/colors';
import { PLAN_TOOL_MAX_WIDTH } from './toolbarLayout';

type Props = {
  title: string;
  icon: React.ComponentProps<typeof Ionicons>['name'];
  onPress(): void;
  accessibilityLabel?: string;
  iconOnly?: boolean;
  disabled?: boolean;
  pending?: number;
};

/** Keep the hit area independent of the visible chip. Both named tools use
 * the same zero basis, even when their launchers also own a native Modal. */
export default function PlanToolButton({ title, icon, onPress, iconOnly, disabled, pending, accessibilityLabel }: Props) {
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.target, iconOnly ? styles.icon : styles.named,
        (disabled || pressed) && styles.dim]}>
      <View style={[styles.face, !iconOnly && styles.tinted]}>
        <Ionicons name={icon} size={iconOnly ? 20 : 17} color={C.primary} />
        {!iconOnly && (
          <Text style={styles.label} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.9}>
            {title}
          </Text>
        )}
      </View>
      {!!pending && <View style={styles.badge}>
        <Text style={styles.count} maxFontSizeMultiplier={1.2}>{pending > 99 ? '99+' : pending}</Text>
      </View>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  target: { minHeight: 48, justifyContent: 'center' },
  named: { flex: 1, minWidth: 48, maxWidth: PLAN_TOOL_MAX_WIDTH },
  icon: { width: 48 },
  dim: { opacity: 0.55 },
  face: { minHeight: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 },
  tinted: { paddingHorizontal: 5, borderRadius: 9, backgroundColor: C.primaryBg },
  label: { flexShrink: 1, fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.primary },
  badge: { position: 'absolute', top: 0, right: 0, minWidth: 16, paddingHorizontal: 3, borderRadius: 8,
    alignItems: 'center', backgroundColor: C.accent },
  count: { fontSize: 9, lineHeight: 14, fontFamily: 'Inter_700Bold', color: C.primaryDark },
});
