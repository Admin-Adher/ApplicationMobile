import React, { useContext, useEffect, useId, useState } from 'react';
import { AccessibilityInfo, AppState, Image, StyleSheet, Text, useWindowDimensions, View } from 'react-native';
import { initialWindowMetrics, SafeAreaInsetsContext } from 'react-native-safe-area-context';
import Animated, {
  cancelAnimation, Easing, useAnimatedProps, useAnimatedStyle, useDerivedValue,
  useReducedMotion, useSharedValue, withRepeat, withTiming, type DerivedValue,
} from 'react-native-reanimated';
import Svg, { ClipPath, Defs, G, Path, type PathProps } from 'react-native-svg';
import { useTranslation } from 'react-i18next';
import { DEFAULT_APP_LANGUAGE, normalizeAppLanguage } from '../constants/language';
import { firstFrame, LOOP_MS, reflectionsFrame, startupCopy, type ReflectionsFrame } from '../lib/startup-reflections';
import { scene, type Shape } from '../lib/startup-scene';

const AnimatedPath = Animated.createAnimatedComponent(Path);

function useStartupClock() {
  const clock = useSharedValue(0);
  const initiallyReduced = useReducedMotion();
  const [reduced, setReduced] = useState(initiallyReduced);
  const [active, setActive] = useState(AppState.currentState !== 'background');

  useEffect(() => {
    const state = AppState.addEventListener('change', value => setActive(value === 'active'));
    const motion = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    let mounted = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => {
      if (mounted) setReduced(value);
    }).catch(() => {});
    return () => {
      mounted = false;
      state.remove();
      motion?.remove();
    };
  }, []);

  useEffect(() => {
    clock.value = 0;
    if (active && !reduced) {
      clock.value = withRepeat(withTiming(LOOP_MS, { duration: LOOP_MS, easing: Easing.linear }), -1);
    }
    return () => cancelAnimation(clock);
  }, [active, clock, reduced]);
  return clock;
}

type Frame = DerivedValue<ReflectionsFrame>;

function MovingPath({ frame, part, ...props }: { frame: Frame; part: keyof ReflectionsFrame } & PathProps) {
  const animatedProps = useAnimatedProps(() => ({ d: frame.value[part] }), [frame, part]);
  return <AnimatedPath {...props} d={firstFrame[part]} animatedProps={animatedProps} />;
}

function paths(shapes: Shape[]) {
  return shapes.map((shape, index) => <Path key={index} {...shape} />);
}

function Construction({ frame }: { frame: Frame }) {
  const id = 'windows' + useId().replace(/[^a-zA-Z0-9]/g, '');
  return (
    <Svg width="100%" height="100%" viewBox="0 0 390 448" preserveAspectRatio="none" strokeLinejoin="round">
      <Defs>
        {scene.buildings.map(({ windows }, i) => (
          <ClipPath key={i} id={id + i}><Path d={windows} /></ClipPath>
        ))}
      </Defs>
      <G>{paths(scene.skyline)}</G>
      <G>{paths(scene.crane)}</G>
      <MovingPath frame={frame} part="cables" fill="none" stroke="#0a336c" strokeWidth={1.02} />
      <MovingPath frame={frame} part="trolley" fill="#073574" />
      <MovingPath frame={frame} part="block" fill="#ff8b21" />
      <MovingPath frame={frame} part="hook" fill="none" stroke="#052964" strokeWidth={1.65} strokeLinecap="round" />
      {scene.buildings.map(({ shapes }, i) => (
        <G key={i}>
          {paths(shapes)}
          <G clipPath={`url(#${id}${i})`}>
            <MovingPath frame={frame} part="silver" fill="#fff" opacity={0.62} />
            <MovingPath frame={frame} part="gold" fill="#ffe1a0" opacity={0.66} />
          </G>
        </G>
      ))}
      <MovingPath frame={frame} part="birds" fill="none" stroke="#12376b" strokeWidth={1.75} strokeLinecap="round" />
      <G>{paths(scene.base)}</G>
    </Svg>
  );
}

export default function LoadingScreen({ fontsLoaded = false }: { fontsLoaded?: boolean }) {
  const { i18n } = useTranslation();
  const copy = startupCopy[normalizeAppLanguage(i18n.language) ?? DEFAULT_APP_LANGUAGE];
  const { width, height, fontScale } = useWindowDimensions();
  const insets = useContext(SafeAreaInsetsContext) ?? initialWindowMetrics?.insets;
  const clock = useStartupClock();
  // A native SVG redraws its entire surface when a path changes. Limit the
  // illustration to 30 fps while the independent spinner stays smooth.
  const tick = useDerivedValue(() => Math.floor(clock.value * 30 / 1000), [clock]);
  const frame = useDerivedValue(() => reflectionsFrame(tick.value * 1000 / 30), [tick]);
  const spin = useAnimatedStyle(() => ({
    transform: [{ rotate: `${clock.value * 360 / 800}deg` }],
  }), [clock]);

  const wide = width >= height;
  const safeTop = (insets?.top ?? 0) + 10;
  const safeBottom = insets?.bottom ?? 0;
  const left = Math.max(width * 0.09, (insets?.left ?? 0) + 10);
  const scale = Math.min(1.35, Math.max(1, fontScale));
  const unit = wide ? Math.min(width * 0.0065, height * 0.009, 6.4)
    : Math.min(width * 0.01, height * 0.0056, 5.2);
  const logo = unit * (wide || width / height > 0.49 ? 14 : 15.4);
  const title = unit * (wide || width / height > 0.49 ? 10 : 10.85);
  const body = Math.max(14, unit * 4.13);
  const label = Math.max(14, unit * 3.9);
  const artHeight = wide ? Math.min(height * 0.94, width * 0.59) : height * 0.53;
  const loadY = (width / height > 0.55 ? 0.37 : 0.397) * height;
  const textHeight = logo + unit * 7.2 + title * 1.12 + (body + label) * 1.4 * scale;
  const start = wide ? (height - safeBottom - textHeight - unit * 8) / 2
    : Math.min(height * (width / height > 0.49 ? 0.12 : 0.1525), loadY - textHeight + label * 1.4 * scale - 14);
  const top = Math.max(safeTop, start);
  const gap = wide ? unit * 8 : Math.max(12, loadY - top - textHeight + label * 1.4 * scale);

  return (
    <View testID="startup-reflections" style={styles.root} accessible accessibilityRole="progressbar"
      accessibilityLabel={`BuildTrack. ${copy.tagline}. ${copy.loading}`} accessibilityLiveRegion="polite">
      <View pointerEvents="none" style={[styles.scene, { width: wide ? '49%' : '100%', height: artHeight }]}>
        <Construction frame={frame} />
      </View>
      <View style={{ marginTop: top, marginLeft: left, marginRight: wide ? width * 0.49 : left }}>
        <View style={[styles.mark, { width: logo, height: logo, borderRadius: logo * 0.245 }]}>
          <Image source={require('../assets/images/icon.png')} style={styles.icon} />
        </View>
        <Text allowFontScaling={false} style={[styles.word, {
          marginTop: unit * 5.35, fontSize: title, lineHeight: title * 1.12, letterSpacing: -title * 0.052,
        }, fontsLoaded ? { fontFamily: 'Inter_700Bold' } : { fontWeight: '700' }]}>BuildTrack</Text>
        <Text maxFontSizeMultiplier={1.35} style={[styles.tag, {
          marginTop: unit * 1.85, fontSize: body, lineHeight: body * 1.4,
        }, fontsLoaded && { fontFamily: 'Inter_400Regular' }]}>{copy.tagline}</Text>
        <View style={[styles.status, { marginTop: gap }]}>
          <Animated.View style={[styles.indicator, spin]} />
          <Text maxFontSizeMultiplier={1.35} style={[styles.label, {
            fontSize: label, lineHeight: label * 1.4,
          }, fontsLoaded ? { fontFamily: 'Inter_500Medium' } : { fontWeight: '500' }]}>{copy.loading}</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, overflow: 'hidden', backgroundColor: '#f4f7fb' },
  scene: { position: 'absolute', right: 0, bottom: 0 },
  mark: { overflow: 'hidden', alignItems: 'center', justifyContent: 'center', backgroundColor: '#122648' },
  icon: { width: '103%', height: '103%' },
  word: { color: '#071b3a', includeFontPadding: false },
  tag: { color: '#485d76', includeFontPadding: false },
  status: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  label: { flex: 1, color: '#12366a', includeFontPadding: false, paddingRight: 4 },
  indicator: {
    width: 18, height: 18, borderWidth: 2.5, borderColor: '#cfdff3',
    borderTopColor: '#ff8012', borderRadius: 9,
  },
});
