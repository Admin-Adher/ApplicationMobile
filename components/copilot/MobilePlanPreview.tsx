import React, { useEffect, useRef, useState } from 'react';
import { FlatList, Image, Platform, Pressable, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import Svg, { Polygon, Polyline } from 'react-native-svg';
import { distinctLegs,type Adjacent } from '../../lib/copilot/plan-connectivity';
import type { PlanFeature } from '../../lib/copilot/plan-intelligence';
import { Ionicons } from '@expo/vector-icons';
import { C } from '../../constants/colors';
import type { PlanPin, Result } from '../../lib/copilot/contracts';
import { highlightsPin, pinSize, type pinLabels, type pinsForPage } from '../../lib/copilot/planPinView';
import type { MobileCopy } from './mobileCopy';
import { s } from './MobileControls';
import { planImageLayout } from '../../lib/copilot/plan-image-layout';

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

type Labels = ReturnType<typeof pinLabels>;

// The list also reaches stacked markers and those outside the zoomed viewport.
export function PinChooser({ copy, labels, items, selected, back, choose }: {
  copy: MobileCopy; labels: Labels; items: PlanPin[]; selected?: number;
  back(): void; choose(pin: PlanPin): void;
}) {
  return <>
    <View style={p.bar}>
      <TouchableOpacity style={p.control} accessibilityRole="button" accessibilityLabel={copy.back} onPress={back}>
        <Ionicons name="arrow-back" size={20} color={C.primary} />
      </TouchableOpacity>
      <Text style={[s.strong, s.grow]} accessibilityRole="header">{labels.count(items.length)}</Text>
    </View>
    <FlatList style={s.grow} data={items} keyExtractor={pin => String(pin.number)}
      renderItem={({item}) => <TouchableOpacity accessibilityRole="button" accessibilityLabel={labels.label(item)}
        accessibilityState={{ selected: item.number === selected }} onPress={() => choose(item)}
        style={[p.bar, s.border, { paddingVertical: 9 }, item.number === selected && { backgroundColor: C.primaryBg }]}>
        <Text style={p.index}>#{item.number}</Text>
        <View style={s.grow}><Text style={s.strong}>{item.title}</Text>
          <Text style={s.sub}>{labels.status(item)}</Text></View>
        <Ionicons name="locate-outline" size={20} color={C.primary} />
      </TouchableOpacity>} />
  </>;
}

type Props = Page & {
  feature?: PlanFeature;
  connections?: Adjacent[];
  inspection?: { pin: PlanPin; range: number; full: boolean };
  // In placement mode the crosshair stays fixed while the plan moves.
  locator?: { title: string; apply(point: Point): void; trace?: {
    points: Point[]; undo: string; finish: string; ready: boolean; remove(): void; done(): void;
  } };
  uri: string; marker?: Point; label: string; expanded?: 'page' | 'marker'; locked: boolean;
  onLoad(): void; onError(): void; select(): void; expand(): void;
  labels: Labels; layer: ReturnType<typeof pinsForPage>; hidden: boolean; current?: PlanPin; canAsk: boolean;
  toggle(): void; list(): void; focusPin(pin: PlanPin): void; closePin(): void; ask(pin: PlanPin): void;
};

// Measure the actual image inside its fitted rectangle. Keep the point in
// page coordinates while panning, zooming and rotating the device.
export function PlanDrawing({ copy, uri, page, count, marker, label, expanded, locked, select, expand, onLoad, onError, inspection,
  feature, connections, locator, layer, labels, hidden, current, toggle, list, focusPin, closePin, canAsk, ask }: Props) {
  const { width, fontScale } = useWindowDimensions();
  const [aspect, setAspect] = useState(0);
  const [frame, setFrame] = useState({ width: 0, height: 0 });
  const [camera, setCamera] = useState<Camera>(() => marker && expanded === 'marker'
    ? { x: marker.x / 100, y: marker.y / 100, scale: inspection ? 4 : feature?.kind==='room' && feature.polygon &&
        Math.max(...feature.polygon.map(pt=>Math.hypot(pt.x-marker.x,pt.y-marker.y)))<12 ? 4 : 2.5 } : fit);
  const last = useRef<(Point & { distance: number }) | null>(null);
  useEffect(() => {
    if (current) setCamera({ x: current.x / 100, y: current.y / 100, scale: 3 });
  }, [current]);
  const { scale } = camera;
  const w = aspect ? Math.min(frame.width, frame.height * aspect) * scale : frame.width;
  const h = aspect ? w / aspect : frame.height;
  const diameter = pinSize(w,h,!!expanded);
  const highlight = !hidden && highlightsPin(marker, layer.items);
  const left = locator ? frame.width / 2 - camera.x * w : w <= frame.width ? (frame.width - w) / 2 : clamp(frame.width / 2 - camera.x * w, frame.width - w, 0);
  const top = locator ? frame.height / 2 - camera.y * h : h <= frame.height ? (frame.height - h) / 2 : clamp(frame.height / 2 - camera.y * h, frame.height - h, 0);
  // The reader can receive a new catalog, review state and pins during one
  // decode. Keep the image element stable while those controls change.
  const imageSource = React.useMemo(() => ({ uri }), [uri]);
  const [size] = useState(planImageLayout);
  // Start native decoding with the initial layout. Keep the same fitted
  // rectangle and require both measurements for the current source.
  const parallel = process.env.EXPO_PUBLIC_PLAN_READER_V2 === '1' && Platform.OS === 'android' &&
    !expanded && !feature && !locator && !inspection;
  const callbacks = useRef({ imageSource, onLoad, onError });
  React.useLayoutEffect(() => {
    if (callbacks.current.imageSource !== imageSource) size.clear();
    callbacks.current = { imageSource, onLoad, onError };
  }, [imageSource, onLoad, onError, size]);
  // At 1x Android already centres the unzoomed image inside its frame.
  // Keep the native view and source stable through layout and decode. The
  // measured rectangle still positions the pins and drives every zoom.
  const imageStyle = React.useMemo(() => {
    if (!parallel && !(w > 0 && h > 0)) return null;
    if (parallel && (scale === 1 || !(w > 0 && h > 0))) return StyleSheet.absoluteFill;
    return { position: 'absolute' as const, width: w, height: h, left, top };
  }, [parallel, scale, w, h, left, top]);
  const bitmap = React.useMemo(() => {
    if (imageStyle === null) return null;
    return <Image source={imageSource} fadeDuration={parallel ? 0 : undefined} resizeMode="contain" accessibilityLabel={copy.page + ' ' + page}
      style={imageStyle}
      onLoad={({ nativeEvent: { source } }) => {
        const live = callbacks.current;
        if (live.imageSource !== imageSource) return;
        const ratio = size.decoded(imageSource, source?.width ?? 0, source?.height ?? 0);
        if (ratio === null) return live.onError();
        if (ratio === undefined) return;
        setAspect(ratio);
        live.onLoad();
      }} onError={() => {
        if (callbacks.current.imageSource === imageSource) {
          size.clear();
          callbacks.current.onError();
        }
      }} />;
  }, [imageSource, copy.page, page, imageStyle, parallel, size]);
  const x = locator ? frame.width / 2 : left + w * (marker?.x ?? 50) / 100;
  const y = locator ? frame.height / 2 : top + h * (marker?.y ?? 50) / 100;
  const adjustable = !!expanded && !!aspect;
  const trace = locator?.trace;
  const cursor = { x: camera.x * 100, y: camera.y * 100 };
  const path = locator ? trace?.points : feature?.polygon;
  // Clip the highlight at the edge of each clear ring. Keep the ink
  // inside the marker visible at any zoom, even for an inclined axis.
  const grid = !locator && !inspection && feature?.axis ? feature : undefined;
  const tips = grid ? (grid.axisEnds ?? [grid]).map(pt=>({
    x:left+w*pt.x/100, y:top+h*pt.y/100,
  })) : [];
  const radius=Math.max(13,Math.min(40,w*.012));
  const from=tips[0];
  const tip=grid?.axisTip;
  const to=tips[1] ?? (tip && {x:left+w*tip.x/100,y:top+h*tip.y/100});
  const span=from && to ? Math.hypot(to.x-from.x,to.y-from.y) : 0;
  const segment=to && span>(tips.length===2 ? 2*radius : radius+2) ?
    [from,to].map((pt,i)=>{
      const dest=i?from:to;
      const offset=i && tips.length===1 ? 0 : radius/span;
      return (pt.x+(dest.x-pt.x)*offset)+','+(pt.y+(dest.y-pt.y)*offset);
    }).join(' ') : undefined;
  const compactTarget = !locator && feature?.kind==='room' && (path?.length ?? 0)>=3;
  const screenPoint = (pt: Point) => (left + w * pt.x / 100) + ',' + (top + h * pt.y / 100);
  // The range is relative to each page dimension, not a screen radius.
  // Only the number badge is offset. The centre stays at the original pin.
  const range = inspection && [[-1,-1],[1,-1],[1,1],[-1,1]].map(([dx,dy]) => screenPoint({
    x: clamp(inspection.pin.x + dx * inspection.range, 0, 100),
    y: clamp(inspection.pin.y + dy * inspection.range, 0, 100),
  })).join(' ');
  const badgeBelow = y < 40 || (inspection && feature && feature.y < inspection.pin.y && frame.height - y > 40);
  const disabled = !aspect || !!trace && (trace.points.length >= 128 ||
    trace.points.some(pt => Math.hypot(pt.x - cursor.x, pt.y - cursor.y) < .001));
  function zoom(next: number) {
    setCamera(prev => next <= 1 && !locator ? fit : inspection && prev.scale === 1
      ? { x: inspection.pin.x / 100, y: inspection.pin.y / 100, scale: next }
      : { ...prev, scale: clamp(next, 1, 5) });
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
    setCamera(next === 1 && !locator ? fit : {
      x: clamp((frame.width / 2 - left + prev.x - now.x) / w, 0, 1),
      y: clamp((frame.height / 2 - top + prev.y - now.y) / h, 0, 1),
      scale: next,
    });
  }
  return <View style={[s.grow, { backgroundColor: 'white' }]}>
    {!feature && !locator && !inspection && <View style={p.bar}>
      <TouchableOpacity style={p.selector} disabled={locked || count < 2}
        accessibilityRole={count > 1 ? 'button' : 'text'} accessibilityHint={count > 1 ? copy.plan.select : undefined}
        onPress={select}>
        <Text style={p.label} numberOfLines={1}>{copy.page} {page}{count > 1 ? ' / ' + count : ''}</Text>
        {count > 1 && <Ionicons name="chevron-down" size={16} color={C.primary} />}
      </TouchableOpacity>
      {!!layer.items.length && <View style={p.tools}>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={hidden ? labels.show : labels.hide}
          style={p.control} disabled={locked} onPress={toggle}>
          <Ionicons name={hidden ? 'eye-off-outline' : 'eye-outline'} size={20} color={C.primary} />
        </TouchableOpacity>
        <TouchableOpacity accessibilityRole="button" accessibilityLabel={labels.list} style={p.selector}
          onPress={list} disabled={locked}>
          <Text style={p.index} numberOfLines={1}>{width / fontScale < (count > 1 ? 348 : 304) || (!expanded && width >= 530 && frame.width < 340)
            ? layer.items.length : labels.count(layer.items.length)}</Text>
          <Ionicons name="chevron-down" size={15} color={C.primary} />
        </TouchableOpacity>
      </View>}
      <TouchableOpacity style={p.control} accessibilityRole="button" accessibilityLabel={expanded ? copy.shrink : copy.enlarge}
        onPress={expand} disabled={locked}>
        <Ionicons name={expanded ? 'contract-outline' : 'expand-outline'} size={21} color={C.primary} />
      </TouchableOpacity>
    </View>}
    {(layer.unpaged || layer.partial || layer.closed > 0) && <Text style={p.note}>
      {[layer.closed && labels.closed(layer.closed), layer.unpaged && labels.unpaged, layer.partial && labels.partial].filter(Boolean).join(' ')}
    </Text>}
    <View style={p.frame} onLayout={({ nativeEvent: { layout: { width, height } } }) => {
      setFrame(old => old.width === width && old.height === height ? old : { width, height });
      const live = callbacks.current;
      const ratio = size.layout(live.imageSource, width, height);
      if (ratio !== undefined) {
        setAspect(ratio);
        live.onLoad();
      }
    }}
      onStartShouldSetResponder={() => adjustable}
      onMoveShouldSetResponderCapture={e => adjustable && e.nativeEvent.touches.length > 1}
      onResponderGrant={e => { last.current = null; drag(e); }} onResponderMove={drag}>
      {bitmap}
      {!expanded && <Pressable style={StyleSheet.absoluteFill} onPress={expand} disabled={locked} accessible={false} />}
      {!!aspect && !hidden && layer.items.map(pin => {
        const px = left + w * pin.x / 100, py = top + h * pin.y / 100;
        const size = diameter + Math.max(0, String(pin.number).length - 2) * 4;
        if (px < 0 || py < 0 || px > frame.width || py > frame.height) return null;
        const active = current?.number === pin.number;
        return <Pressable key={pin.number} accessibilityRole="button" accessibilityLabel={labels.label(pin)}
          accessibilityState={{ selected: active }} disabled={locked} hitSlop={3} onPress={() => focusPin(pin)}
          style={[p.issue, { width: size, height: size, left: px - size/2, top: py - size/2 },
            pin.status === 'closed' && { backgroundColor: '#52647a' }, active && p.selected]}>
          <Text numberOfLines={1} adjustsFontSizeToFit maxFontSizeMultiplier={1}
            style={[p.number, { fontSize: Math.min(14, Math.round(size / 2) + 1), lineHeight: size - 3 }]}>{pin.number}</Text>
        </Pressable>;
      })}
      {!!aspect && !!path?.length && !!feature && <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Svg width={frame.width} height={frame.height}>
          {path.length >= 2 && React.createElement(feature.kind === 'room' && path.length > 2 ? Polygon : Polyline, {
            points: path.map(screenPoint).join(' '),
            stroke: '#c95b04', strokeWidth: compactTarget && !expanded ? 2 : 3, fill: feature.kind === 'room' ? 'rgba(255,152,0,0.2)' : 'none',
          })}
          {!!trace && !disabled && <Polyline points={[path[path.length - 1], cursor].map(screenPoint).join(' ')}
            stroke="#003082" strokeDasharray="5 4" strokeWidth={2} fill="none" />}
        </Svg>
      </View>}
      {!!aspect && !locator && !!connections?.length && <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        <Svg width={frame.width} height={frame.height}>
          {distinctLegs(connections).map(({item,link,via})=>{
            const p=link.path[0],cx=left+w*p.x/100,cy=top+h*p.y/100;
            const points=link.path.length>1 ? link.path.map(screenPoint).join(' ') :
              [[0,-4],[4,0],[0,4],[-4,0],[0,-4]].map(([dx,dy])=>(cx+dx)+','+(cy+dy)).join(' ');
            return <React.Fragment key={item.id}>
              {via?.map((leg,index)=><Polyline key={index} points={leg.map(screenPoint).join(' ')}
                stroke="#007566" strokeWidth={2.5} fill="none" />)}
              {!!item.polygon && <Polyline points={item.polygon.map(screenPoint).join(' ')} stroke="#007566" strokeWidth={2.5} fill="none" />}
              <Polyline points={points} stroke="#134bb5" strokeWidth={2.5} fill="none"/>
            </React.Fragment>;
          })}
        </Svg>
      </View>}
      {!!aspect && !!inspection && <View pointerEvents="none" style={StyleSheet.absoluteFill}
        accessible accessibilityLabel={labels.label(inspection.pin)}>
        <Svg width={frame.width} height={frame.height}>
          <Polygon points={range} stroke="#0056bf" strokeWidth={2} fill="rgba(0,95,215,0.2)" />
        </Svg>
        <View style={[p.fixedPin, { left: x - 4, top: y - 4 }]} />
        {x >= 0 && x <= frame.width && y >= 0 && y <= frame.height &&
          <View style={[p.pinBadge, { left: clamp(x - 24, 0, frame.width - 48), top: badgeBelow ? y + 12 : y - 36 }]}>
            <Text style={p.number} numberOfLines={1} adjustsFontSizeToFit>#{inspection.pin.number}</Text>
          </View>}
      </View>}
      {!!aspect && !!grid && <View pointerEvents="none" style={StyleSheet.absoluteFill}>
        {segment && <Svg width={frame.width} height={frame.height}>
          <Polyline points={segment} stroke="#0056bf" strokeWidth={2.5} fill="none" />
        </Svg>}
        {tips.map((tip,i)=><View key={i} style={[p.ring,{
          borderWidth:2,borderColor:Math.hypot(tip.x-x,tip.y-y)<1?'#0047ad':'#3982d5',
          left:tip.x-radius,top:tip.y-radius,width:radius*2,height:radius*2,
          backgroundColor:'transparent',borderRadius:radius,
        }]}/>)}
      </View>}
      {!!marker && !!aspect && !inspection && !grid && <>
        <View pointerEvents="none" style={[p.ring, { left: x - 14, top: y - 14 }, compactTarget && {
          left:x-3,top:y-3,width:6,height:6,borderWidth:1,borderColor:'#fff',backgroundColor:'#ba4900',
        }, highlight && {
          left: x - diameter/2 - 3, top: y - diameter/2 - 3, width: diameter + 6, height: diameter + 6, backgroundColor: 'transparent',
        }]}>{!highlight && !compactTarget && <View style={p.pin} />}</View>
        {!locator && !feature && x >= 0 && x <= frame.width && y >= 0 && y <= frame.height && frame.height >= 80 &&
          <View pointerEvents="none" style={[p.tag, { left: clamp(x - 43, 2, frame.width - 88), top: y >= 49 ? y - 45 : y + 15 }]}>
            <Text style={p.label} numberOfLines={1} adjustsFontSizeToFit>{label}</Text>
          </View>}
      </>}
    </View>
    {!!current && <View style={[p.bar, s.border]}>
      <View style={s.grow}>
        <Text style={p.label} numberOfLines={1} accessibilityLiveRegion="polite">#{current.number} · {current.title}</Text>
        <Text style={p.note} numberOfLines={1}>{labels.status(current)}</Text>
      </View>
      <TouchableOpacity accessibilityRole="button" disabled={!canAsk} onPress={() => ask(current)}
        style={[p.selector, !canAsk && s.disabled]}>
        <Ionicons name="sparkles-outline" size={17} color={C.primary} /><Text style={p.label}>{labels.ask}</Text>
      </TouchableOpacity>
      <TouchableOpacity accessibilityRole="button" accessibilityLabel={labels.close} style={p.control} onPress={closePin}>
        <Ionicons name="close" size={20} color={C.primary} />
      </TouchableOpacity>
    </View>}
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
      {inspection && <TouchableOpacity style={p.control} accessibilityRole="button"
        accessibilityLabel={inspection.full ? copy.shrink : copy.enlarge} onPress={expand}>
        <Ionicons name={inspection.full ? 'contract-outline' : 'expand-outline'} size={20} color={C.primary} />
      </TouchableOpacity>}
    </View>}
    {!!locator && <View style={[p.bar, { paddingVertical: 4 }]}>
      {!!trace && <TouchableOpacity accessibilityRole="button" accessibilityLabel={trace.undo}
        style={[p.control, !trace.points.length && s.disabled]} disabled={!trace.points.length} onPress={trace.remove}>
        <Ionicons name="arrow-undo-outline" size={20} color={C.primary} />
      </TouchableOpacity>}
      <TouchableOpacity style={[s.action, s.grow, s.primary, disabled && s.disabled]} accessibilityRole="button"
        disabled={disabled} onPress={() => locator.apply(cursor)}>
        <Text style={[s.strong, s.white]}>{locator.title}</Text>
      </TouchableOpacity>
      {!!trace && <TouchableOpacity accessibilityRole="button" accessibilityLabel={trace.finish}
        style={[s.action, !trace.ready && s.disabled]} disabled={!trace.ready} onPress={trace.done}>
        <Ionicons name="checkmark" size={20} color={C.primary} />
      </TouchableOpacity>}
    </View>}
  </View>;
}

const p = StyleSheet.create({
  tools: { flexDirection: 'row', alignItems: 'center', backgroundColor: '#e8f6f1', borderRadius: 12, paddingRight: 4 },
  index: { ...s.strong, fontSize: 13, lineHeight: 18, color: '#08624f' },
  note: { ...s.sub, fontSize: 11, lineHeight: 15, paddingHorizontal: 10 },
  issue: { position: 'absolute', backgroundColor: '#087862', borderRadius: 30, borderWidth: 1.5,
    borderColor: 'white', alignItems: 'center', justifyContent: 'center' },
  selected: { backgroundColor: '#003c7e', zIndex: 1 },
  fixedPin: { position: 'absolute', width: 8, height: 8, backgroundColor: '#003082',
    borderRadius: 4, borderWidth: 1, borderColor: 'white' },
  pinBadge: { position: 'absolute', width: 48, height: 22, justifyContent: 'center', backgroundColor: '#003082',
    borderRadius: 11, borderWidth: 1, borderColor: 'white' },
  number: { color: 'white', fontSize: 11, fontFamily: 'Inter_700Bold', textAlign: 'center' },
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

