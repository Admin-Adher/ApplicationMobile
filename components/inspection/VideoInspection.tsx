import React, { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useBottomNavigationInset } from '@/hooks/useBottomNavigationInset';
import type { SitePlan } from '@/constants/types';
import { pin, type InspectionLanguage, type InspectionZone } from '@/lib/videoInspection';
import { isSending, queueRecording, removeLocalRecording, transferState } from '@/lib/videoInspectionQueue';
import { useInspections } from './useInspections';
import { copyFor, languageFor } from './copy';
import Capture, { Action, formatTime, ZonePicker } from './Capture';
import InspectionReview, { type ReviewHandle } from './InspectionReview';

export type InspectionHandle = { choose: (x: number, y: number) => boolean };
type Props = {
  owner: string; plan: SitePlan; locale: string; iconOnly?: boolean;
  onReserve: (x: number, y: number) => void; onProgress?: () => void;
};
type Screen = 'choice' | 'library' | 'locate' | 'camera' | 'review' | null;
const languages = { fr: 'Français', en: 'English', es: 'Español' };

function TransferStatus({ onRetry, id, online, c }: {
  onRetry: (id: string) => void; id: string; online: boolean; c: ReturnType<typeof copyFor>;
}) {
  const transfer = transferState(id);
  const phase = transfer?.phase;
  const percent = phase === 'sending' && typeof transfer?.percent === 'number'
    ? Math.max(0, Math.min(100, Math.round(transfer.percent))) : null;
  const error = online && phase === 'error';
  const status = !online ? c.waiting
    : error ? c.transferError[transfer?.reason ?? 'server']
    : phase === 'checking' || phase === 'confirming' || phase === 'queued' ? c[phase]
    : phase === 'sending' || isSending(id) ? c.uploading : c.pending;

  function retry() {
    // Double taps can arrive before the first queue event has been rendered.
    if (!online || isSending(id) || transferState(id)?.phase === 'queued') return;
    onRetry(id);
  }
  return (
    <>
      <Text style={error ? styles.warn : styles.item}>{status}{online && percent !== null ? ' ' + percent + ' %' : ''}</Text>
      {online && percent !== null && (
        <View accessibilityRole="progressbar" accessibilityLabel={c.uploading}
          accessibilityValue={{ min: 0, max: 100, now: percent }} style={styles.track}>
          <View style={[styles.fill, { width: `${percent}%` }]} />
        </View>
      )}
      {online && !isSending(id) && phase !== 'queued' && <Action secondary icon="reload" label={c.retry} onPress={retry} />}
    </>
  );
}

export const VideoInspection = forwardRef<InspectionHandle, Props>(function VideoInspection(
  { owner, plan, locale, onReserve, onProgress, iconOnly }, ref,
) {
  const language = languageFor(locale);
  const c = copyFor(language);
  const [targetLanguage, setTargetLanguage] = useState<InspectionLanguage>(language);
  const [screen, setScreen] = useState<Screen>(null);
  const [initial, setInitial] = useState<InspectionZone>();
  const [review, setReview] = useState('');
  const [busy, setBusy] = useState(false);
  const camera = useRef<{ back(): void }>(null);
  const reader = useRef<ReviewHandle>(null);
  const { top, left, right } = useSafeAreaInsets();
  const bottom = useBottomNavigationInset();
  const catalog = useInspections(owner, plan.id, screen === 'library');
  const { enabled, aiAvailable, local, remote, isOnline, refresh, refreshing } = catalog;
  const inspectionLabel = aiAvailable ? c.inspect : c.video;
  const revision = String(plan.revisionCode?.trim() || plan.revisionNumber || '');
  const openCount = remote.filter(r => ['ready', 'review', 'failed'].includes(r.status)).length;
  const languageChoice = (
    <View style={{ gap: 8 }}>
      <Text style={styles.sub}>{c.language}</Text>
      <View style={styles.languages}>
        {(['fr', 'es', 'en'] as const).map(tag => (
          <Pressable key={tag} accessibilityRole="radio" accessibilityState={{ checked: targetLanguage === tag }}
            onPress={() => setTargetLanguage(tag)} style={[styles.lang, targetLanguage === tag && styles.selected]}>
            <Text style={styles.langText}>{languages[tag]}</Text>
          </Pressable>
        ))}
      </View>
    </View>
  );

  useImperativeHandle(ref, () => ({
    choose(x, y) {
      if (!enabled) return false;
      setInitial(pin(x, y, 0));
      setScreen('choice');
      return true;
    },
  }), [enabled]);

  function back() {
    if (screen === 'camera') { camera.current?.back(); return; }
    if (screen === 'review') { reader.current?.back(); return; }
    if (screen === 'locate') { setScreen('library'); return; }
    setScreen(null);
  }
  async function send(id: string, allowAI: boolean) {
    if (busy) return;
    setBusy(true);
    try { await queueRecording(owner, id, allowAI); }
    catch { Alert.alert(c.error); }
    finally { setBusy(false); }
  }
  function analyze(id: string) {
    Alert.alert(c.ai, c.aiNotice, [
      { text: c.cancel, style: 'cancel' },
      { text: c.send, onPress: () => void send(id, true) },
    ]);
  }
  function remove(id: string) {
    Alert.alert(c.deleteLocal, c.deleteNotice, [
      { text: c.cancel, style: 'cancel' },
      { text: c.delete, style: 'destructive', onPress: () => {
        void removeLocalRecording(owner, id).catch(() => Alert.alert(c.error));
      } },
    ]);
  }
  function timestamp(value: number | string) {
    return new Date(value).toLocaleString(language, {
      day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
    });
  }

  return (
    <>
      {enabled && (
        <Pressable accessibilityRole="button" accessibilityLabel={inspectionLabel + (openCount ? ' · ' + openCount : '')}
          onPress={() => { setInitial(undefined); setScreen('library'); }}
          style={({ pressed }) => [styles.trigger, iconOnly ? styles.triggerIcon : styles.triggerFull, pressed && { opacity: 0.75 }]}>
          <Ionicons name="videocam-outline" color="white" size={18} />
          {!iconOnly && <Text style={styles.triggerLabel}>{inspectionLabel}{openCount ? ' · ' + openCount : ''}</Text>}
          {iconOnly && openCount > 0 && <View style={styles.triggerPending} />}
        </Pressable>
      )}
      <Modal visible={!!screen} animationType="slide" onRequestClose={back}
        supportedOrientations={['portrait', 'landscape']}>
        <KeyboardAvoidingView style={styles.root} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={[styles.root, { paddingTop: top, paddingBottom: bottom, paddingLeft: left, paddingRight: right }]}>
          {screen !== 'camera' && (
            <View style={styles.heading}>
              <Pressable accessibilityRole="button" accessibilityLabel={c.back} style={styles.icon} onPress={back}>
                <Ionicons name={screen === 'library' || screen === 'choice' ? 'close' : 'chevron-back'} size={23} color="#153568" />
              </Pressable>
              <View style={{ flex: 1 }}>
                <Text style={styles.title} numberOfLines={1}>{screen === 'choice' ? c.actions : c.title}</Text>
                <Text style={styles.sub} numberOfLines={1}>{[plan.name, plan.level, revision].filter(Boolean).join(' · ')}</Text>
              </View>
              {screen === 'library' && <Pressable style={styles.icon} accessibilityRole="button" accessibilityLabel={c.refresh}
                disabled={refreshing} accessibilityState={{ busy: refreshing }} onPress={() => void refresh()}>
                {refreshing ? <ActivityIndicator color="#153568" /> : <Ionicons name="refresh" color="#153568" size={21} />}
              </Pressable>}
            </View>
          )}
          {screen === 'choice' && initial && (
            <ScrollView contentContainerStyle={styles.content}>
              <View style={styles.card}>
                <Action icon="add" label={c.reserve} onPress={() => {
                  setScreen(null); onReserve(initial.x, initial.y);
                }} />
                <Action icon="videocam-outline" label={inspectionLabel} secondary onPress={() => setScreen('camera')} />
                {onProgress && <Action secondary icon="stats-chart-outline" label={c.progress}
                  onPress={() => { setScreen(null); onProgress(); }} />}
              </View>
              <Text style={styles.sub}>{c.speaking} {c.limit}</Text>
              {!aiAvailable && <Text style={styles.warn}>{c.noAI}</Text>}
              {languageChoice}
            </ScrollView>
          )}
          {screen === 'library' && (
            <ScrollView contentContainerStyle={styles.content}>
              {!isOnline && <Text style={styles.warn}>{c.offline}</Text>}
              {catalog.issue && isOnline && <Text style={styles.warn}>{c.catalogError[catalog.issue]}</Text>}
              {catalog.localFailed && <Text style={styles.warn}>{c.localFailed}</Text>}
              <View style={styles.card}>
                {languageChoice}
                <Action icon="location-outline" label={c.start} disabled={!enabled}
                  onPress={() => { setInitial(undefined); setScreen('locate'); }} />
                <Text style={styles.sub}>{c.speaking} {c.limit}</Text>
                {!aiAvailable && <Text style={styles.warn}>{c.noAI}</Text>}
              </View>
              {local.length > 0 && <Text style={styles.section}>{c.local}</Text>}
              {local.map(({ start, capturedAt, queued }) => (
                <View key={start.id} style={styles.card}>
                  <View style={styles.row}>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.item}>{timestamp(capturedAt)} · {formatTime(start.duration)}</Text>
                      <Text style={styles.sub}>{languages[start.language]} · {c.zone} × {start.zones.length} · {(start.size / 1048576).toFixed(1)} MB</Text>
                    </View>
                    {!isSending(start.id) && transferState(start.id)?.phase !== 'queued' && <Pressable style={styles.icon} accessibilityRole="button" accessibilityLabel={c.deleteLocal}
                      onPress={() => remove(start.id)}><Ionicons name="trash-outline" size={20} color="#A32E3B" /></Pressable>}
                  </View>
                  {queued ? (
                    <TransferStatus id={start.id} onRetry={catalog.retry} online={isOnline} c={c} />
                  ) : (
                    <>
                      <Text style={styles.sub}>{c.saved} · {c.notice}</Text>
                      {aiAvailable && <Action icon="sparkles-outline" disabled={busy || !enabled} label={c.ai} onPress={() => analyze(start.id)} />}
                      <Action secondary={aiAvailable} icon="cloud-upload-outline" disabled={busy || !enabled}
                        label={c.manual} onPress={() => void send(start.id, false)} />
                      {aiAvailable && <Text style={styles.sub}>{c.switchLater}</Text>}
                    </>
                  )}
                </View>
              ))}
              <Text style={styles.section}>{c.remote}</Text>
              {!isOnline && <Text style={styles.sub}>{c.connect}</Text>}
              {isOnline && !catalog.issue && !remote.length && !local.length && !catalog.localFailed && <Text style={styles.sub}>{c.empty}</Text>}
              {remote.map(row => (
                <Pressable key={row.id} style={({ pressed }) => [styles.card, styles.row, pressed && styles.selected]} accessibilityRole="button"
                  accessibilityState={{ disabled: !isOnline || row.status === 'uploading' }}
                  disabled={!isOnline || row.status === 'uploading'} onPress={() => { setReview(row.id); setScreen('review'); }}>
                  <Ionicons name={row.status === 'committed' ? 'checkmark-circle' : 'play-circle-outline'} size={26} color="#153568" />
                  <View style={{ flex: 1, gap: 3 }}>
                    <Text style={styles.item}>{row.aiQuota ? c.ready : c[row.status]}{row.count ? ' · ' + row.count + ' ' + (row.count === 1 ? c.one : c.count) : ''}</Text>
                    <Text style={styles.sub}>{timestamp(row.createdAt)} · {formatTime(row.duration)} · {row.revision}</Text>
                    {catalog.copies.has(row.id) && <Text style={styles.sub}>{c.localCopy}</Text>}
                    {catalog.copies.has(row.id) && transferState(row.id)?.phase === 'error' &&
                      <Text style={styles.warn}>{c.transferError[transferState(row.id)?.reason ?? 'server']}</Text>}
                    {row.aiQuota && <Text style={styles.warn}>{c.aiQuota}</Text>}
                    {isOnline && row.status !== 'uploading' && (
                      <Text style={styles.resume}>{row.status === 'committed' ? c.readOnly
                        : row.status === 'analyzing' ? c.follow
                        : aiAvailable && !row.aiQuota ? c.resumeHybrid : c.resumeManual}</Text>
                    )}
                  </View>
                  {row.status !== 'uploading' && <Ionicons name="chevron-forward" size={19} color="#41577D" />}
                </Pressable>
              ))}
            </ScrollView>
          )}
          {screen === 'locate' && <ZonePicker plan={plan} language={language} zoneNumber={1} at={0} cancel={back}
            onPick={point => { setInitial(point); setScreen('camera'); }} />}
          {screen === 'camera' && initial && <Capture ref={camera} owner={owner} plan={plan} language={language}
            targetLanguage={targetLanguage} initial={initial} onSaved={() => setScreen('library')} onBack={() => setScreen('library')} />}
          {screen === 'review' && review && <InspectionReview ref={reader} key={owner + '/' + plan.id + '/' + review} id={review} planId={plan.id} language={language}
            owner={owner} close={() => setScreen('library')} />}
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </>
  );
});

const styles = StyleSheet.create({
  trigger: { minHeight: 48, borderRadius: 10, paddingHorizontal: 7, backgroundColor: '#153975',
    flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7 },
  triggerIcon: { width: 48 },
  triggerFull: { flexGrow: 1, flexShrink: 1, flexBasis: 120, alignSelf: 'stretch' },
  triggerPending: { position: 'absolute', top: 6, right: 6, width: 7, height: 7, borderRadius: 4, backgroundColor: '#FFAE55' },
  triggerLabel: { flexShrink: 1, textAlign: 'center', fontWeight: '700', fontSize: 13, color: 'white' },
  root: { flex: 1, backgroundColor: '#F3F6FB' },
  heading: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 8, gap: 8,
    backgroundColor: 'white', borderBottomWidth: 1, borderColor: '#DAE2F0' },
  title: { fontWeight: '800', fontSize: 18, color: '#0A2042' },
  section: { fontWeight: '800', fontSize: 16, color: '#153568', marginTop: 6 },
  item: { fontWeight: '700', fontSize: 15, color: '#0B244A' },
  resume: { fontWeight: '700', fontSize: 14, lineHeight: 20, color: '#153975', marginTop: 4 },
  sub: { fontSize: 13, lineHeight: 19, color: '#52647D' },
  warn: { padding: 10, borderRadius: 10, fontSize: 13, lineHeight: 19, color: '#794011', backgroundColor: '#FFF2D4' },
  track: { height: 6, backgroundColor: '#E4ECFA', borderRadius: 3, overflow: 'hidden' },
  fill: { height: 6, backgroundColor: '#2053AA', borderRadius: 3 },
  icon: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  content: { padding: 16, gap: 12, maxWidth: 710, width: '100%', alignSelf: 'center', paddingBottom: 20 },
  card: { padding: 14, gap: 11, backgroundColor: 'white', borderRadius: 15, borderWidth: 1, borderColor: '#DDE6F4' },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  languages: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  lang: { flexGrow: 1, flexBasis: 78, alignItems: 'center', justifyContent: 'center', minHeight: 48, borderRadius: 10,
    backgroundColor: '#F6F8FD', borderWidth: 1, borderColor: '#DAE2F0' },
  selected: { backgroundColor: '#E8F0FF', borderColor: '#204B8F' },
  langText: { fontSize: 13, fontWeight: '600', color: '#17386E' },
});
