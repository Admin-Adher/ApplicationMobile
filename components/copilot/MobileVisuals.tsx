import React, { useEffect, useState } from 'react';
import { Image, Pressable, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { MediaImage } from '../MediaImage';
import { C } from '../../constants/colors';
import type { Result } from '../../lib/copilot/contracts';
import type { MobileCopy } from './mobileCopy';
import { Action, s } from './MobileControls';

type Point = { x: number; y: number };
const bound = (x: number, max = 100) => Math.max(0, Math.min(x, max));

export function Breakdown({ stats, copy, onPress }: {
  stats: NonNullable<Result['stats']>; copy: MobileCopy; onPress?: (index: number) => void;
}) {
  const values = [stats.closed, Math.max(0, stats.active - stats.overdue), stats.overdue];
  const colors = [C.closed, C.inProgress, C.open];
  const labels = [copy.closed, copy.open, copy.late];
  const total = stats.active + stats.closed;
  const ring = 2 * Math.PI * 42;
  return <View style={[s.wrap, { gap: 12 }]}>
    <View style={{ alignItems: 'center', justifyContent: 'center', width: 104, height: 104 }}>
      <Svg width={104} height={104} viewBox="0 0 100 100">
        <Circle cx={50} cy={50} r={42} stroke={C.border} strokeWidth={9} fill="none" />
        {values.map((n, i) => n > 0 && <Circle key={i} cx={50} cy={50} r={42} fill="none" stroke={colors[i]}
          strokeWidth={9} strokeDasharray={[ring * n / total, ring]} strokeDashoffset={-ring * values.slice(0, i).reduce((a, b) => a + b, 0) / total}
          transform="rotate(-90 50 50)" />)}
      </Svg>
      <View style={{ position: 'absolute', alignItems: 'center' }}>
        <Text style={[s.heading, { fontSize: total > 999 ? 16 : 21 }]}>{total}</Text>
        <Text style={[s.sub, { fontSize: 11 }]}>{total === 1 ? copy.choices.reserve : copy.issues}</Text>
      </View>
    </View>
    <View style={{ flexGrow: 1, flexBasis: 134 }}>
      {values.map((n, i) => <TouchableOpacity key={i} style={[s.item, { minHeight: 42, paddingVertical: 7, gap: 7 }]}
        accessible accessibilityRole={onPress ? 'button' : 'text'} disabled={!onPress} onPress={() => onPress?.(i)}>
        <View style={{ backgroundColor: colors[i], width: 9, height: 9, borderRadius: 3 }} />
        <Text style={[s.sub, s.grow]}>{labels[i]}</Text><Text style={s.strong}>{n}</Text>
        {onPress && <Ionicons name="chevron-forward" size={14} color={C.textSub} />}
      </TouchableOpacity>)}
    </View>
  </View>;
}

export function PhotoComparison({ before, after, copy }: { before: string; after: string; copy: MobileCopy }) {
  const [cut, setCut] = useState(.5);
  const [width, setWidth] = useState(0);
  const screen = useWindowDimensions();
  const height = bound(Math.max(174, screen.height * .34), 340);
  const offset = Math.round(width * cut);
  const choose = (x: number) => { if (width > 0) setCut(bound(x / width, 1)); };
  return <View style={s.stack}>
    <View style={{ height, overflow: 'hidden', borderRadius: 15, backgroundColor: C.primaryDark }}
      onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
      accessible accessibilityRole="adjustable" accessibilityLabel={copy.compare}
      accessibilityValue={{ min: 0, max: 100, now: Math.round(100 * cut) }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={e => setCut(bound(cut + (e.nativeEvent.actionName === 'increment' ? .1 : -.1), 1))}
      onStartShouldSetResponder={() => true} onResponderTerminationRequest={() => false}
      onResponderGrant={e => choose(e.nativeEvent.locationX)} onResponderMove={e => choose(e.nativeEvent.locationX)}>
      {width > 0 && <View pointerEvents="none">
        <MediaImage source={{ uri: after }} style={{ width, height }} resizeMode="contain" />
        <View style={{ position: 'absolute', left: 0, top: 0, width: offset, height, overflow: 'hidden', backgroundColor: C.primaryDark }}>
          <MediaImage source={{ uri: before }} style={{ width, height }} resizeMode="contain" />
        </View>
        {[copy.before, copy.after].map((label, i) => (i ? cut < 1 : cut > 0) && <Text key={i} style={[s.eyebrow, s.white,
        { position: 'absolute', top: 10, left: i ? undefined : 10, right: i ? 10 : undefined, backgroundColor: '#091c38dd', padding: 6, borderRadius: 8 }]}>{label}</Text>)}
        {cut > 0 && cut < 1 && <View style={{ position: 'absolute', top: 0, left: offset - 1, width: 2, height, backgroundColor: 'white', justifyContent: 'center', alignItems: 'center' }}>
          <View style={[s.icon, { borderRadius: 25, backgroundColor: 'white' }]}><Ionicons name="resize" style={{ transform: [{ rotate: '45deg' }] }} size={20} color={C.primary} /></View>
        </View>}
      </View>}
    </View>
    <View style={[s.wrap, { gap: 5 }]}>
      {[copy.before, copy.compare, copy.after].map((title, i) => {
        const selected = i === 0 ? cut === 1 : i === 2 ? cut === 0 : cut > 0 && cut < 1;
        return <TouchableOpacity key={i} accessibilityRole="button" accessibilityState={{ selected }}
          onPress={() => setCut(1 - i * .5)} style={[s.action, { flexGrow: 1, paddingHorizontal: 7 }, selected && s.primary]}>
          <Text style={[s.eyebrow, selected && s.white]}>{title}</Text>
        </TouchableOpacity>;
      })}
    </View>
  </View>;
}

// The preview is the same JPEG sent for analysis. Fit the full image and place
// the marker in its content rectangle rather than in the letterboxed frame.
export function PointView({ uri, marker: point, copy, edit }: {
  uri: string; marker?: Point; copy: MobileCopy; edit?: (point: Point) => void;
}) {
  const [width, measure] = useState(0);
  const [aspect, setAspect] = useState(0);
  const editable = !!edit;
  const [zoom, setZoom] = useState(false);
  const screen = useWindowDimensions();
  useEffect(() => {
    let live = true;
    Image.getSize(uri).then(size => { if (live && size.height) setAspect(size.width / size.height); }).catch(() => { });
    return () => { live = false; };
  }, [uri]);
  const maxH = bound(Math.max(225, screen.height * .39), 390);
  const w = aspect ? Math.min(width, aspect * maxH) : width, h = aspect ? w / aspect : maxH;
  const x = w * (point?.x ?? 50) / 100, y = h * (point?.y ?? 50) / 100;
  const dx = zoom ? -bound(x * 2 - w / 2, w) : 0, dy = zoom ? -bound(y * 2 - h / 2, h) : 0;
  const scale = zoom ? 2 : 1;
  return <View style={s.stack}>
    <View onLayout={e => measure(e.nativeEvent.layout.width)} style={{ alignItems: 'center', borderRadius: 13, overflow: 'hidden', backgroundColor: C.surface2 }}>
      <Pressable disabled={!aspect} accessibilityRole="button" accessibilityLabel={editable ? copy.pin : zoom ? copy.shrink : copy.enlarge}
        onPress={e => {
          if (edit) edit({ x: bound((e.nativeEvent.locationX - dx) * 100 / (w * scale)), y: bound((e.nativeEvent.locationY - dy) * 100 / (h * scale)) });
          else setZoom(!zoom);
        }} style={{ width: w, height: h, overflow: 'hidden' }}>
        <View pointerEvents="none" style={{ left: dx, top: dy, position: 'absolute', width: w * scale, height: h * scale }}>
          <Image source={{ uri }} resizeMode="contain" style={{ width: '100%', height: '100%' }} />
          {!!aspect && !!point && <View style={{            
position: 'absolute', left: x * scale - 13, top: y * scale - 13, width: 26, height: 26, borderRadius: 13,
            borderWidth: 3, borderColor: '#ff922b', backgroundColor: '#ff922b44', alignItems: 'center', justifyContent: 'center'          
}}>
            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: '#ff922b' }} />
          </View>}
        </View>
      </Pressable>
    </View>
    {(point || editable) && <Text style={s.sub}>{editable ? point ? copy.zone : copy.pin : copy.marker + ' · ' + copy.human}</Text>}
    <Action title={zoom ? copy.shrink : copy.enlarge} icon={zoom ? 'contract' : 'expand'} onPress={() => setZoom(!zoom)} />
  </View>;
}
