import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Linking, Platform, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { Camera, CameraView } from 'expo-camera';
import { randomUUID } from 'expo-crypto';
import { Ionicons } from '@expo/vector-icons';
import PdfPlanViewer from '@/components/PdfPlanViewer';
import type { Reserve, SitePlan } from '@/constants/types';
import {
  MAX_BYTES, MAX_SECONDS, MAX_ZONES, pin, zonesForClip,
  type InspectionZone, type InspectionLanguage,
} from '@/lib/videoInspection';
import { persistRecording } from '@/lib/videoInspectionQueue';
import { copyFor } from './copy';

type Icon = React.ComponentProps<typeof Ionicons>['name'];
export function Action({ icon, label, onPress, disabled = false, secondary = false, stop = false }:
  { icon: Icon; label: string; onPress: () => void; disabled?: boolean; secondary?: boolean; stop?: boolean }) {
  const color = secondary ? '#163979' : 'white';
  return (
    <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{ disabled }}
      onPress={onPress} style={({ pressed }) => [styles.button, secondary && styles.secondary, stop && styles.stop,
        { opacity: disabled ? 0.45 : pressed ? 0.75 : 1 }]}>
      <Ionicons name={icon} color={color} size={19} />
      <Text style={{ color, fontSize: 14, fontWeight: '700', flexShrink: 1 }}>{label}</Text>
    </Pressable>
  );
}

export function formatTime(s: number) {
  return Math.floor(s / 60) + ':' + String(Math.floor(s % 60)).padStart(2, '0');
}

type Shared = { plan: SitePlan; language: InspectionLanguage };
type PickerProps = Shared & {
  zoneNumber: number; onPick: (z: InspectionZone) => void; at: number;
  initial?: InspectionZone; cancel: () => void;
};

export function ZonePicker({ plan, language, zoneNumber, at, onPick, initial, cancel }: PickerProps) {
  const copy = copyFor(language);
  const [point, setPoint] = useState(initial);
  const [name, setName] = useState(initial?.label ?? '');
  // This pin is local UI state only. It never enters the app's reserve cache.
  const markers = useMemo<Reserve[]>(() => point ? [{
    id: 'preview', title: '', description: '', building: '', level: '', zone: '',
    createdAt: '', deadline: '', comments: [], history: [], status: 'open', priority: 'medium',
    planId: plan.id, planX: point.x, planY: point.y,
  }] : [], [plan.id, point]);
  const numbers = useMemo(() => new Map([['preview', zoneNumber]]), [zoneNumber]);
  return (
    <View style={styles.picker}>
      <Text style={styles.hint}>{copy.zone} {zoneNumber} · {point ? copy.move : copy.locate}</Text>
      <PdfPlanViewer
        planId={plan.id} planUri={plan.uri!} isImagePlan={plan.fileType === 'image'}
        annotations={plan.annotations} canCreate canMovePins={false} canAnnotate={false}
        onAnnotationsChange={() => {}} onReserveSelect={() => {}} reserves={markers} pinNumberMap={numbers}
        onPlanTap={(x, y) => setPoint(pin(x, y, at))} />
      <TextInput style={styles.input} placeholder={copy.label} placeholderTextColor="#657289"
        accessibilityLabel={copy.label} value={name} onChangeText={setName} maxLength={60} returnKeyType="done" />
      <View style={styles.row}>
        <Action icon="close" label={copy.cancel} onPress={cancel} secondary />
        <View style={{ flex: 1 }}>
          <Action icon={at ? 'location' : 'videocam'} label={at ? copy.use : copy.camera}
            disabled={!point} onPress={() => point && onPick(pin(point.x, point.y, at, name))} />
        </View>
      </View>
    </View>
  );
}

type CaptureProps = Shared & {
  owner: string; initial: InspectionZone; targetLanguage: InspectionLanguage;
  onSaved: () => void; onBack: () => void;
};

const Capture = React.forwardRef<{ back(): void }, CaptureProps>(function Capture(
  { owner, plan, language, targetLanguage, initial, onSaved, onBack }, ref,
) {
  const copy = copyFor(language);
  const camera = useRef<CameraView>(null);
  const mounted = useRef(true);
  const started = useRef(0);
  const zones = useRef([initial]);
  const [ready, setReady] = useState(false);
  const [permission, setPermission] = useState<'pending' | 'denied' | 'granted'>('pending');
  const [cameraError, setCameraError] = useState(false);
  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [newZoneTime, setNewZoneTime] = useState<number | null>(null);
  const [active, setActive] = useState(true);

  async function allowCamera() {
    try {
      const cam = await Camera.requestCameraPermissionsAsync();
      if (!mounted.current) return;
      const audio = cam.granted && await Camera.requestMicrophonePermissionsAsync();
      if (mounted.current) setPermission(audio && audio.granted ? 'granted' : 'denied');
    } catch { if (mounted.current) setPermission('denied'); }
  }

  useEffect(() => {
    mounted.current = true;
    void allowCamera();
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') setActive(true);
      else if (state === 'background') {
        if (started.current) camera.current?.stopRecording();
        setReady(false);
        setActive(false);
      }
    });
    return () => { mounted.current = false; sub.remove(); };
  }, []);

  useEffect(() => {
    if (!recording) return;
    const timer = setInterval(() => {
      setSeconds(Math.min(MAX_SECONDS, Math.floor((Date.now() - started.current) / 1000)));
    }, 250);
    return () => clearInterval(timer);
  }, [recording]);

  async function record() {
    const device = camera.current;
    if (!device || started.current || !ready || !active) return;
    started.current = Date.now();
    setSeconds(0);
    setRecording(true);
    try {
      const result = await device.recordAsync({
        maxDuration: MAX_SECONDS, maxFileSize: MAX_BYTES - 1024 * 512,
        ...(Platform.OS === 'ios' ? { codec: 'avc1' as const } : {}),
      });
      const duration = Math.max(1, Math.min(MAX_SECONDS, Math.ceil((Date.now() - started.current) / 1000)));
      if (!result?.uri) throw new Error('Empty video');
      if (mounted.current) { setSaving(true); setNewZoneTime(null); }
      await persistRecording(owner, result.uri, {
        id: randomUUID(), planId: plan.id, revision: String(plan.revisionCode?.trim() || plan.revisionNumber || ''),
        mime: /\.mov$/i.test(result.uri) ? 'video/quicktime' : 'video/mp4',
        zones: zonesForClip(zones.current, duration), duration, language: targetLanguage,
      });
      if (mounted.current) onSaved();
    } catch {
      zones.current = [initial];
      if (mounted.current) {
        setNewZoneTime(null);
        setSaving(false);
        setRecording(false);
        Alert.alert(copy.failedCapture);
      }
    } finally { started.current = 0; }
  }

  function stop() {
    if (!started.current || saving) return;
    setSaving(true);
    camera.current?.stopRecording();
  }
  function back() {
    if (saving) return;
    if (newZoneTime !== null) { setNewZoneTime(null); return; }
    if (!started.current) { onBack(); return; }
    Alert.alert(copy.finish, '', [
      { text: copy.cancel, style: 'cancel' },
      { text: copy.stop, onPress: stop },
    ]);
  }

  React.useImperativeHandle(ref, () => ({ back }));
  const last = zones.current[zones.current.length - 1];
  return (
    <View style={styles.capture}>
      <View style={styles.top}>
        <Pressable accessibilityRole="button" onPress={back} accessibilityLabel={copy.back} style={styles.back}>
          <Ionicons name="chevron-back" size={23} color="white" />
        </Pressable>
        <Text style={styles.light} numberOfLines={1}>{recording ? copy.recording : plan.name}</Text>
        <Text style={styles.clock}>{recording ? '● ' + formatTime(seconds) : copy.limit}</Text>
      </View>
      <View style={{ flex: 1 }}>
        {permission === 'granted' && !cameraError && (active || recording) && (
          <CameraView ref={camera} mode="video" facing="back" mute={false} videoQuality="720p"
            videoBitrate={2400000} style={StyleSheet.absoluteFill}
            onCameraReady={() => setReady(true)} onMountError={() => setCameraError(true)} />
        )}
        {permission === 'pending' && <ActivityIndicator color="white" />}
        {(permission === 'denied' || cameraError) && (
          <ScrollView contentContainerStyle={styles.error}>
            <Text style={styles.light}>{cameraError ? copy.retryCamera : copy.permission}</Text>
            {permission === 'denied' && <Action secondary icon="settings" label={copy.settings} onPress={() => void Linking.openSettings()} />}
            <Action icon="reload" label={copy.retry} onPress={() => { setCameraError(false); void allowCamera(); }} />
          </ScrollView>
        )}
      </View>
      <View style={styles.footer}>
        <Text style={styles.light} numberOfLines={2}>{saving ? copy.saving : recording
          ? copy.zone + ' ' + zones.current.length + (last.label ? ' · ' + last.label : '') : copy.speaking}</Text>
        {recording ? (
          <View style={styles.row}>
            <View style={{ flex: 1 }}>
              <Action secondary icon="location-outline" label={copy.next} onPress={() => setNewZoneTime(seconds)}
                disabled={saving || seconds <= last.at || seconds >= MAX_SECONDS || zones.current.length >= MAX_ZONES} />
            </View>
            <Action stop icon="stop" label={copy.stop} disabled={saving} onPress={stop} />
          </View>
        ) : (
          <Action stop icon="radio-button-on" label={copy.record} onPress={record} disabled={!ready || cameraError || !active} />
        )}
      </View>
      {newZoneTime !== null && !saving && (
        <View style={[StyleSheet.absoluteFill, { top: 54 }]}>
          <ZonePicker plan={plan} language={language} at={newZoneTime} zoneNumber={zones.current.length + 1}
            onPick={zone => { zones.current.push(zone); setNewZoneTime(null); }} cancel={() => setNewZoneTime(null)} />
        </View>
      )}
    </View>
  );
});
export default Capture;

const styles = StyleSheet.create({
  capture: { flex: 1, backgroundColor: '#0A1730' },
  top: { paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', height: 54, gap: 8 },
  back: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  light: { color: 'white', flexShrink: 1, fontSize: 15, fontWeight: '600' },
  clock: { color: '#FFD4CD', marginLeft: 'auto', fontSize: 13, fontVariant: ['tabular-nums'] },
  footer: { padding: 14, alignItems: 'stretch', gap: 12 },
  row: { flexDirection: 'row', gap: 8, alignItems: 'center' },
  button: { minHeight: 48, minWidth: 48, maxWidth: '100%', borderRadius: 12, paddingVertical: 10, paddingHorizontal: 12, gap: 8,
    alignItems: 'center', justifyContent: 'center', flexDirection: 'row', backgroundColor: '#163979' },
  secondary: { backgroundColor: '#E8EFFA' },
  stop: { backgroundColor: '#C52A30' },
  error: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 20, gap: 12 },
  picker: { flex: 1, backgroundColor: '#F6F8FD', gap: 8, padding: 12 },
  hint: { fontSize: 14, lineHeight: 20, fontWeight: '600', color: '#193768' },
  input: { paddingHorizontal: 12, minHeight: 48, borderColor: '#CCD8E8', borderWidth: 1, borderRadius: 10, backgroundColor: '#FFF', color: '#142342' },
});
