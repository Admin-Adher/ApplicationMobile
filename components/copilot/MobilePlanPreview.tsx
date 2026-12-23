import React, { useRef, useState } from 'react';
import { FlatList, Image, Pressable, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { C } from '../../constants/colors';
import type { Result } from '../../lib/copilot/contracts';
import type { MobileCopy } from './mobileCopy';
import { s } from './MobileControls';

type Point = NonNullable<Result['marker']>;
type Page = { copy: MobileCopy; page: number; count: number };
type Camera = Point & { scale: number };
const fit: Camera = { x: .5, y: .5, scale: 1 };
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export function PageChooser({ page, count, copy, choose }: Page & { choose(value: number): void }) {
  const { fontScale } = useWindowDimensions();
  const height = Math.max(50, Math.ceil(21 * fontScale) + 24);
  return <>
    <View style={p.bar}>
      <TouchableOpacity style={p.control} accessibilityRole="button" accessibilityLabel={copy.back} onPress={() => choose(page)}>
        <Ionicons name="arrow-back" size={20} color={C.primary} />
      </TouchableOpacity>
      <Text style={[s.strong, s.grow]} accessibilityRole="header">{copy.plan.select}</Text>
    </View>
    <FlatList style={s.grow} data={Array.from({ length: count }, (_, i) => i + 1)}
      initialScrollIndex={clamp(page - 1, 0, count - 1)} keyExtractor={String}
      getItemLayout={(_, index) => ({ index, length: height, offset: height * index })}
      renderItem={({ item }) =>
        <TouchableOpacity accessibilityRole="button" accessibilityState={{ selected: item === page }}
          style={[p.bar, s.border, { height, paddingHorizontal: 20 }, item === page && { backgroundColor: C.primaryBg }]}
          onPress={() => choose(item)}>
          <Text style={[s.strong, s.grow]}>{copy.page} {item}</Text>
          {item === page && <Ionicons name="checkmark" size={21} color={C.primary} />}
        </TouchableOpacity>} />
  </>;
}

type Props = Page & {
  uri: string; marker?: Point; label: string; expanded?: 'page' | 'marker'; locked: boolean;
  onLoad(): void; onError(): void; select(): void; expand(): void;
};

// Measure the actual image inside its fitted rectangle. Keep the point in
// page coordinates while panning, zooming and rotating the device.
export function PlanDrawing({ copy, uri, page, count, marker, label, expanded, locked, select, expand, onLoad, onError }: Props) {
  const [aspect, setAspect] = useState(0);
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const [camera, setCamera] = useState<Camera>(() => marker && expanded === 'marker'
    ? { x: marker.x / 100, y: marker.y / 100, scale: 2.5 } : fit);
  const last = useRef<(Point & { distance: number }) | null>(null);
  const { scale } = camera;
  const w = aspect ? Math.min(frame.width, frame.height * aspect) * scale : frame.width;
  const h = aspect ? w / aspect : frame.height;
  const left = w <= frame.width ? (frame.width - w) / 2 : clamp(frame.width / 2 - camera.x * w, frame.width - w, 0);
  const top = h <= frame.height ? (frame.height - h) / 2 : clamp(frame.height / 2 - camera.y * h, frame.height - h, 0);
  const x = left + w * (marker?.x ?? 50) / 100, y = top + h * (marker?.y ?? 50) / 100;
  const adjustable = !!expanded && !!aspect;
  function zoom(next: number) {
    setCamera(prev => next <= 1 ? fit : { ...prev, scale: Math.min(next, 5) });
  }
  function drag(event: GestureResponderEvent) {
    if (!adjustable || !w || !h) return;
    const [a, b] = event.nativeEvent.touches;
    if (!a) { last.current = null; return; }
    const now = b ? { x: (a.pageX + b.pageX) / 2, y: (a.pageY + b.pageY) / 2,
      distance: Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY) } : { x: a.pageX, y: a.pageY, distance: 0 };
    const prev = last.current;
    last.current = now;
    if (!prev || !!prev.distance !== !!now.distance) return;
    const next = prev.distance ? clamp(scale * now.distance / prev.distance, 1, 5) : scale;
    setCamera(next === 1 ? fit : {
      x: clamp((frame.width / 2 - left + prev.x - now.x) / w, 0, 1),
      y: clamp((frame.height / 2 - top + prev.y - now.y) / h, 0, 1),
      scale: next,
    });
  }
  return <View style={[s.grow, { backgroundColor: 'white' }]}>
    <View style={p.bar}>
      <TouchableOpacity style={p.selector} disabled={locked || count < 2}
        accessibilityRole={count > 1 ? 'button' : 'text'} accessibilityHint={count > 1 ? copy.plan.select : undefined}
        onPress={select}>
        <Text style={p.label}>{copy.page} {page}{count > 1 ? ' / ' + count : ''}</Text>
        {count > 1 && <Ionicons name="chevron-down" size={16} color={C.primary} />}
      </TouchableOpacity>
      <TouchableOpacity style={p.control} accessibilityRole="button" accessibilityLabel={expanded ? copy.shrink : copy.enlarge}
        onPress={expand} disabled={locked}>
        <Ionicons name={expanded ? 'contract-outline' : 'expand-outline'} size={21} color={C.primary} />
      </TouchableOpacity>
    </View>
    <View style={p.frame} onLayout={({ nativeEvent: { layout } }) => setFrame({ width: layout.width, height: layout.height })}
      onStartShouldSetResponder={() => adjustable}
      onResponderGrant={e => { last.current = null; drag(e); }} onResponderMove={drag}>
      {w > 0 && h > 0 && <Image source={{ uri }} resizeMode="contain" accessibilityLabel={copy.page + ' ' + page}
        style={{ position: 'absolute', width: w, height: h, left, top }}
        onLoad={({ nativeEvent: { source } }) => {
          if (!source?.height || !source.width) return onError();
          setAspect(source.width / source.height);
          onLoad();
        }} onError={onError} />}
      {!!marker && !!aspect && <>
        <View pointerEvents="none" style={[p.ring, { left: x - 14, top: y - 14 }]}><View style={p.pin} /></View>
        {x >= 0 && x <= frame.width && y >= 0 && y <= frame.height && frame.height >= 80 &&
          <View pointerEvents="none" style={[p.tag, { left: clamp(x - 43, 2, frame.width - 88), top: y >= 49 ? y - 45 : y + 15 }]}>
            <Text style={p.label} numberOfLines={1}>{label}</Text>
          </View>}
      </>}
      {!expanded && <Pressable style={StyleSheet.absoluteFill} onPress={expand} disabled={locked} accessible={false} />}
    </View>
    {expanded && <View style={[p.bar, s.border, { justifyContent: 'center', gap: 12 }]}>
      <TouchableOpacity style={p.control} accessibilityRole="button" accessibilityLabel={copy.plan.zoomOut}
        onPress={() => zoom(scale - .5)} disabled={scale <= 1}>
        <Ionicons name="remove" size={21} color={scale <= 1 ? C.textSub : C.primary} />
      </TouchableOpacity>
      <TouchableOpacity style={p.selector} accessibilityRole="button" accessibilityLabel={copy.plan.fit} onPress={() => setCamera(fit)}>
        <Ionicons name="scan-outline" size={17} color={C.primary} />
        <Text style={p.label}>{Math.round(scale * 100)} %</Text>
      </TouchableOpacity>
      <TouchableOpacity style={p.control} accessibilityRole="button" accessibilityLabel={copy.plan.zoomIn}
        onPress={() => zoom(scale + .5)} disabled={scale >= 5}>
        <Ionicons name="add" size={21} color={scale >= 5 ? C.textSub : C.primary} />
      </TouchableOpacity>
    </View>}
  </View>;
}

const p = StyleSheet.create({
  frame: { flex: 1, overflow: 'hidden', marginHorizontal: 8, marginBottom: 6 },
  bar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 6,
    paddingHorizontal: 10, backgroundColor: 'white' },
  selector: { flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 6, gap: 6, flexShrink: 1 },
  control: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  label: { ...s.strong, fontSize: 13, lineHeight: 18, color: C.primaryDark },
  ring: { position: 'absolute', width: 28, height: 28, borderRadius: 14, borderWidth: 3, borderColor: '#f37b09',
    alignItems: 'center', justifyContent: 'center', backgroundColor: '#ff98003b' },
  pin: { width: 8, height: 8, borderRadius: 4, backgroundColor: '#ed7100' },
  tag: { position: 'absolute', width: 86, borderRadius: 8, borderWidth: 1.5, borderColor: '#f37b09',
    backgroundColor: 'white', alignItems: 'center', paddingVertical: 3 },
});
