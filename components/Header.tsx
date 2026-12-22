import React, { useEffect, useRef } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Platform, Animated } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { C } from '@/constants/colors';
import { useNetwork } from '@/context/NetworkContext';

interface Props {
  title: string;
  subtitle?: string;
  showBack?: boolean;
  onBack?: () => void;
  /** Destination de repli quand aucune page précédente n'existe (web : URL directe / refresh). */
  backFallback?: string;
  rightIcon?: string;
  onRightPress?: () => void;
  rightLabel?: string;
  rightElement?: React.ReactNode;
  rightActions?: React.ReactNode;
  showSearch?: boolean;
  onSearchPress?: () => void;
}

export default function Header({
  title, subtitle, showBack, onBack, backFallback = '/(tabs)/', rightIcon, onRightPress,
  rightLabel, rightElement, rightActions, showSearch, onSearchPress,
}: Props) {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const topPad = insets.top;
  const { isOnline, queueCount, stuckCount, attentionCount } = useNetwork();

  const pulseAnim = useRef(new Animated.Value(1)).current;
  const pulseLoop = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    if (stuckCount > 0) {
      pulseLoop.current = Animated.loop(
        Animated.sequence([
          Animated.timing(pulseAnim, { toValue: 0.25, duration: 650, useNativeDriver: true }),
          Animated.timing(pulseAnim, { toValue: 1, duration: 650, useNativeDriver: true }),
        ])
      );
      pulseLoop.current.start();
    } else {
      pulseLoop.current?.stop();
      pulseAnim.setValue(1);
    }
  }, [pulseAnim, stuckCount]);

  function handleBack() {
    if (onBack) { onBack(); return; }
    // Sur web, router.back() est un no-op quand l'historique de navigation est
    // vide (URL ouverte directement, rafraîchissement, lien partagé) : le bouton
    // retour paraissait mort. On retombe alors sur une destination sûre.
    if (router.canGoBack()) router.back();
    else router.navigate(backFallback as any);
  }

  function handleSearch() {
    if (onSearchPress) onSearchPress();
    else router.push('/search' as any);
  }

  const hasAttention = attentionCount > 0;
  const dotInteractive = hasAttention || (!isOnline && queueCount > 0);
  const dotColor = !isOnline
    ? '#EF4444'
    : hasAttention
    ? '#F59E0B'
    : '#22C55E';
  const dotExpanded = (!isOnline && queueCount > 0) || hasAttention;
  const dotCount = hasAttention ? attentionCount : queueCount;
  const showDotCount = dotExpanded && dotCount > 0;

  const dotContent = (
    <Animated.View
      style={[
        styles.networkDot,
        { backgroundColor: dotColor },
        dotExpanded && styles.networkDotExpanded,
        stuckCount > 0 && { opacity: pulseAnim },
      ]}
    >
      {showDotCount && (
        <Text style={styles.networkDotText}>{dotCount > 9 ? '9+' : dotCount}</Text>
      )}
    </Animated.View>
  );

  return (
    <View style={[styles.container, { paddingTop: topPad + 8 }]}>
      <View style={styles.row}>
        {(showBack || onBack) && (
          <TouchableOpacity onPress={handleBack} accessibilityRole="button" accessibilityLabel={t('common.back')} style={styles.backBtn}>
            <Ionicons name="chevron-back" size={22} color={C.text} />
          </TouchableOpacity>
        )}
        <View style={styles.titleWrap}>
          <View style={styles.titleRow}>
            <Text style={styles.title}>{title}</Text>
            {dotInteractive ? (
              <TouchableOpacity
                onPress={() => router.push('/settings' as any)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={
                  hasAttention
                    ? t('accessibility.attentionQueue', { count: attentionCount })
                    : t('accessibility.offlineQueue', { count: queueCount })
                }
              >
                {dotContent}
              </TouchableOpacity>
            ) : (
              dotContent
            )}
          </View>
          {subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}
        </View>
        <View style={styles.rightActions}>
          {showSearch && (
            <TouchableOpacity onPress={handleSearch} accessibilityRole="button" accessibilityLabel={t('controls.search')} style={styles.iconBtn}>
              <Ionicons name="search-outline" size={20} color={C.primary} />
            </TouchableOpacity>
          )}
          {rightActions ?? rightElement ?? ((rightIcon || rightLabel) ? (
            <TouchableOpacity onPress={onRightPress} style={rightLabel ? styles.rightPillBtn : styles.rightBtn}
              accessibilityRole="button" accessibilityLabel={rightLabel || t(
                rightIcon === 'camera-outline' ? 'controls.takePhoto' :
                rightIcon === 'download-outline' ? 'reservesScreen.exportPdfAction' :
                rightIcon === 'settings-outline' ? 'common.settings' :
                rightIcon === 'checkmark-circle-outline' ? 'notifications.markAllRead' :
                rightIcon === 'hourglass-outline' ? 'common.loading' : 'common.add')}>
              {rightLabel ? (
                <Text style={styles.rightPillText}>{rightLabel}</Text>
              ) : (
                <Ionicons name={rightIcon as any} size={22} color={C.primary} />
              )}
            </TouchableOpacity>
          ) : null)}
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: C.surface,
    paddingLeft: 24,
    paddingRight: 16,
    paddingBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 40,
  },
  backBtn: {
    width: 48,
    height: 48,
    marginRight: 4,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleWrap: {
    flex: 1,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  title: {
    fontSize: 20,
    fontFamily: 'Inter_700Bold',
    color: C.text,
  },
  networkDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginTop: 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  networkDotExpanded: {
    width: 'auto',
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 5,
  },
  networkDotText: {
    fontSize: 9,
    fontFamily: 'Inter_700Bold',
    color: '#fff',
  },
  subtitle: {
    fontSize: 12,
    fontFamily: 'Inter_400Regular',
    color: C.textSub,
    marginTop: 2,
  },
  rightActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginLeft: 8,
  },
  iconBtn: { minHeight: 48, justifyContent: 'center', alignItems: 'center', borderRadius: 14, height: 48, width: 48,
    padding: 4,
  },
  rightBtn: { minHeight: 48, justifyContent: 'center', alignItems: 'center', borderRadius: 14, height: 48, width: 48,
    padding: 4,
  },
  rightPillBtn: { minHeight: 48, justifyContent: 'center', alignItems: 'center',
    backgroundColor: C.primary,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  rightPillText: {
    fontSize: 13,
    fontFamily: 'Inter_600SemiBold',
    color: '#fff',
  },
  rightLabel: {
    fontSize: 14,
    fontFamily: 'Inter_600SemiBold',
    color: C.primary,
  },
});
