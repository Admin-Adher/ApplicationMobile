import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Keyboard, KeyboardAvoidingView, Modal, Platform, ScrollView, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { randomUUID } from 'expo-crypto';
import { useRouter } from 'expo-router';
import { useApp } from '../../context/AppContext';
import { useAuth } from '../../context/AuthContext';
import { useLanguage } from '../../context/LanguageContext';
import { useNetwork } from '../../context/NetworkContext';
import { C } from '../../constants/colors';
import type { ReservePhoto } from '../../constants/types';
import type { Catalog, Lang, Result, Source, Task } from '../../lib/copilot/contracts';
import { available, choices, evidence, missing, newForm, offerProposal, requestFor, type Form, type Proposal } from '../../lib/copilot/mobileModel';
import { callCopilot } from '../../lib/copilot/mobileService';
import DictationTextInput from '../DictationTextInput';
import CopilotReader, { type ReaderHandle } from './CopilotReader';
import { Action, Answer, Menu, Options, PhotoField, s } from './MobileControls';
import { mobileCopy } from './mobileCopy';

type Props = {
  projectId: string;
  draftNote?: string;
  photos?: ReservePhoto[];
  reserveId?: string;
  apply?: (proposal: Proposal) => void;
  disabled?: boolean;
};

function errorText(errors: Record<string, string>, code: string) {
  return Object.prototype.hasOwnProperty.call(errors, code) ? errors[code] : errors.NETWORK;
}

export default function MobileCopilot(props: Props) {
  const { user, isSessionValidationPending, permissions } = useAuth();
  const { effectiveLanguage: lang } = useLanguage();
  const { activeChantierId } = useApp();
  const [visible, setVisible] = useState(false);
  const [opened, setOpened] = useState(false);
  if (!user?.organizationId || isSessionValidationPending || activeChantierId !== props.projectId ||
    ((props.apply || props.reserveId) && !permissions.canCreate) ||
    !['admin', 'conducteur', 'chef_equipe', 'super_admin'].includes(user.role)) return null;

  const scope = [user.id, user.organizationId, props.projectId].join('/');
  const copy = mobileCopy(lang);
  const title = props.apply ? copy.assist : props.reserveId ? copy.titles.verify : copy.home;
  return (
    <>
      <TouchableOpacity style={[s.panel, s.item, { marginBottom: 12 }, props.disabled && s.disabled]}
        accessibilityRole="button" disabled={props.disabled} onPress={() => { setOpened(true); setVisible(true); }}>
        <View style={[s.icon, { backgroundColor: C.primaryDark }]}>
          <Ionicons name="sparkles" size={18} color="#ff9d35" />
        </View>
        <View style={s.grow}>
          <Text style={s.strong}>{title}</Text>
          {!props.apply && !props.reserveId && <Text style={s.sub}>{copy.intro}</Text>}
        </View>
        <Ionicons name="chevron-forward" size={17} color={C.primary} />
      </TouchableOpacity>
      {opened && (
        <Workspace key={[scope, lang, props.reserveId, user.role].join('|')} {...props}
          visible={visible} close={() => setVisible(false)} lang={lang} scope={scope} owner={user.id} />
      )}
    </>
  );
}

function Workspace({ projectId, owner, scope, visible, close, lang, photos, reserveId, apply, draftNote }: Props & {
  visible: boolean; close(): void; lang: Lang; scope: string; owner: string;
}) {
  const { reserves, lots } = useApp();
  const { permissions } = useAuth();
  const { isOnline } = useNetwork();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const copy = useMemo(() => mobileCopy(lang), [lang]);
  const [catalog, setCatalog] = useState<Catalog>();
  const [task, setTask] = useState<Task | null>(reserveId ? 'verify' : null);
  const [forms, setForms] = useState<Partial<Record<Task, Form>>>({});
  const [choosing, setChoosing] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const request = useRef<AbortController | null>(null);
  const scroll = useRef<ScrollView>(null);
  const reader = useRef<ReaderHandle>(null);
  const reveal = useRef(false);

  function cancel() {
    request.current?.abort();
    request.current = null;
    setBusy(false);
  }
  function finish() {
    cancel();
    setChoosing(false);
    setCatalog(undefined);
    setError('');
    close();
  }
  function back() {
    if (busy) { cancel(); return; }
    if (choosing) { setChoosing(false); return; }
    if (task && !reserveId) { setTask(null); setError(''); return; }
    finish();
  }

  useEffect(() => {
    if (!visible) return;
    const controller = new AbortController();
    let current = true;
    setError('');
    callCopilot<Catalog>(owner, { projectId, task: 'catalog', lang }, controller).then(data => {
      if (current) setCatalog(data);
    }, reason => {
      if (!current) return;
      setError(errorText(copy.errors, reason?.message));
      if (reason?.message === 'SESSION' || reason?.message === 'FORBIDDEN') setForms({});
    });
    return () => {
      current = false;
      controller.abort();
      request.current?.abort();
      request.current = null;
    };
  }, [visible, refresh, copy, lang, owner, projectId]);

  function start(next: Task): Form {
    if (next === 'verify' && reserveId) return { ...newForm(), choice: reserveId, ...evidence(photos) };
    if (apply && ['dictate', 'photo', 'duplicates'].includes(next)) {
      return { ...newForm(), note: (draftNote ?? '').slice(0, 4000), before: evidence(photos).before };
    }
    return newForm();
  }
  function open(next: Task) {
    setError('');
    setTask(next);
    if (!forms[next]) setForms(prev => ({ ...prev, [next]: start(next) }));
  }

  if (!visible) return null;
  const form = task ? forms[task] ?? start(task) : newForm();
  const options = task && catalog ? choices(task, catalog) : undefined;
  const chosen = options?.find(item => item.id === form.choice);
  const optionalLabel = task === 'search' ? copy.files : task === 'duplicates' ? copy.all : undefined;
  const kind = task === 'search' ? 'document' : task === 'reminder' ? 'company' :
    task === 'plan' || task === 'visit' ? task : 'reserve';
  const remote = !!catalog?.enabled && catalog.remaining !== 0;
  const canCreate = !!catalog?.canCreate && permissions.canCreate;
  const unavailable = task && !available(task, canCreate, remote);
  const required = task && catalog ? missing(task, form, catalog) : undefined;
  const selectedReserve = task === 'verify' && form.choice
    ? reserves.find(row => row.id === form.choice && row.chantierId === projectId) : undefined;
  const existing = (reserveId || task === 'photo' ? photos : selectedReserve?.photos) ?? [];

  function update(patch: Partial<Form>) {
    if (!task || busy) return;
    setForms(prev => ({ ...prev, [task]: { ...form, ...patch } }));
    setError('');
  }
  function edit(patch: Partial<Form>) {
    update({ result: task === 'chat' ? form.result : undefined, edited: undefined, ...patch });
  }
  function pick(id: string) {
    if (task === 'verify' && form.choice !== id) {
      const row = reserves.find(r => r.id === id && r.chantierId === projectId);
      edit({ choice: id, ...evidence(row?.photos, row?.photoUri) });
    } else if (form.choice !== id) edit({ choice: id, page: '1' });
    setChoosing(false);
  }
  function reset() {
    if (!task) return;
    Alert.alert(copy.reset, copy.resetHint, [
      { text: copy.keep, style: 'cancel' },
      { text: copy.reset, style: 'destructive', onPress: () => {
        setForms(prev => ({ ...prev, [task]: start(task) }));
        setError('');
        scroll.current?.scrollTo({ y: 0 });
      } },
    ]);
  }
  function navigate(source: Source) {
    const id = source.id;
    finish();
    if (source.kind === 'company') router.navigate({ pathname: '/(tabs)/reserves', params: { company: source.label } } as any);
    if (source.kind === 'reserve') router.push({ pathname: '/reserve/[id]', params: { id } } as any);
    if (source.kind === 'visit') router.push({ pathname: '/visite/[id]', params: { id } } as any);
    if (source.kind === 'task') router.push({ pathname: '/task/[id]', params: { id } } as any);
    if (source.kind === 'document') router.push({ pathname: '/documents', params: { focusDocumentId: id } } as any);
    if (source.kind === 'plan') router.push({ pathname: '/(tabs)/plans', params: { focusPlanId: id, focusPlanRequest: randomUUID() } } as any);
  }
  function review() {
    if (!form.result?.draft || !canCreate || busy) return;
    const proposal = { draft: form.result.draft, photoUri: task === 'photo' ? form.before : undefined };
    finish();
    if (apply) { apply(proposal); return; }
    const token = randomUUID();
    offerProposal(token, scope, proposal);
    router.push({ pathname: '/reserve/new', params: { copilotDraft: token, chantierId: projectId } } as any);
  }

  async function submit() {
    if (!task || !catalog || unavailable || required || request.current) return;
    Keyboard.dismiss();
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const input = requestFor(task, form, projectId, lang);
      const images = task === 'photo' ? [form.before!] : task === 'verify' ? [form.before!, form.after!] : [];
      const result = await callCopilot<Result>(owner, input, controller, images, reader.current?.prepare);
      if (request.current !== controller) return;
      if (!result.text || !Array.isArray(result.sources)) throw new Error('MODEL');
      const next = { ...form, edited: undefined, result };
      if (task === 'chat') {
        next.chat = [...form.chat, { question: form.note, answer: result.text }].slice(-10);
        next.note = '';
      }
      reveal.current = true;
      setForms(prev => ({ ...prev, [task]: next }));
      if (result.remaining !== undefined) setCatalog({ ...catalog, remaining: result.remaining });
    } catch (reason) {
      if (request.current !== controller) return;
      const code = reason instanceof Error ? reason.message : '';
      if (code === 'FORBIDDEN' || code === 'SESSION') {
        setForms({});
        setCatalog(undefined);
      }
      setError(errorText(copy.errors, code));
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  const visibleTasks = (...items: Task[]) => items.filter(item => available(item, canCreate, remote));
  const groups: [string, Task[]][] = apply
    ? [[copy.assist, visibleTasks('dictate', 'photo', 'duplicates')]]
    : [
      [copy.field, visibleTasks('dictate', 'photo', 'duplicates', 'verify')],
      [copy.manage, visibleTasks('summary', 'visit', 'delays', 'reminder')],
      [copy.resources, visibleTasks('plan', 'search')],
    ];
  const output = task && form.result && catalog && (
    <View onLayout={event => {
      if (!reveal.current) return;
      reveal.current = false;
      scroll.current?.scrollTo({ y: Math.max(0, event.nativeEvent.layout.y - 12) });
    }}>
      <Answer task={task} form={form} result={form.result} copy={copy} siteName={catalog.project}
        lotName={lots.find(l => l.id === form.result?.draft?.lotId)?.name}
        onEdit={edited => update({ edited })} onSource={navigate} canExport={catalog.canExport && permissions.canExport}
        inline={!!apply} onApply={form.result.draft && canCreate ? review : undefined} />
    </View>
  );
  return (
    <Modal visible animationType="slide" onRequestClose={back} supportedOrientations={['portrait', 'landscape']}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={[s.root,
        { paddingTop: insets.top, paddingBottom: insets.bottom, paddingLeft: insets.left, paddingRight: insets.right }]}>
        <View style={{ backgroundColor: 'white', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 8, gap: 6 }}>
          {(choosing || (task && !reserveId)) && <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.back}
            style={[s.action, { width: 46 }]} onPress={back}><Ionicons name="arrow-back" size={20} color={C.primary} /></TouchableOpacity>}
          <View style={s.grow}>
            <Text style={s.heading} accessibilityRole="header">{choosing ? copy.select : task ? copy.titles[task] : copy.home}</Text>
            {catalog && <Text style={s.sub} numberOfLines={1}>{catalog.project}</Text>}
          </View>
          <TouchableOpacity accessibilityRole="button" accessibilityLabel={copy.close} style={[s.action, { width: 46 }]}
            onPress={finish}><Ionicons name="close" size={22} color={C.primary} /></TouchableOpacity>
        </View>
        <CopilotReader ref={reader} />
        {!catalog ? (
          <View style={s.spacing}>
            {error ? <>
              <Text accessibilityRole="alert" style={s.warning}>{!isOnline ? copy.offline : error}</Text>
              <Action title={copy.retry} onPress={() => setRefresh(n => n + 1)} icon="reload" />
            </> : <ActivityIndicator size="large" color={C.primary} />}
          </View>
        ) : choosing && options ? (
          <Options copy={copy} options={options} selected={form.choice} pick={pick} empty={optionalLabel} />
        ) : (
          <ScrollView key={task ?? 'home'} ref={scroll} keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag" contentContainerStyle={s.centered}>
            {!isOnline && <Text style={s.warning}>{copy.offline}</Text>}
            {!remote && <Text style={s.warning}>{copy.disabled}</Text>}
            {!task ? (
              <>
                {!apply && remote && <Action title={copy.titles.chat} primary icon="chatbubbles-outline" onPress={() => open('chat')} />}
                <Menu groups={groups} copy={copy} onChoose={open} />
                {catalog.remaining != null && <Text style={s.sub}>{Math.floor(catalog.remaining)} / {catalog.limit} {copy.quota}</Text>}
              </>
            ) : (
              <>
                {task === 'chat' && form.chat.map((turn, i) => <View key={i} style={s.stack}>
                  <View style={s.inset}><Text style={s.strong}>{turn.question}</Text></View>
                  {i < form.chat.length - 1 && <Text selectable style={s.body}>{turn.answer}</Text>}
                </View>)}
                {task === 'chat' && !busy && output}
                {unavailable && remote && <Text style={s.warning}>{copy.errors.FORBIDDEN}</Text>}
                {!unavailable && <View style={[s.panel, s.spacing]} pointerEvents={busy || form.edited != null ? 'none' : 'auto'}>
                  {options && <View style={s.stack}>
                    <Text style={s.strong}>{copy.choices[kind]}</Text>
                    {reserveId ? <Text style={s.body}>{chosen?.label ?? copy.noResults}</Text> :
                      <Action title={chosen?.label ?? optionalLabel ?? (options.length ? copy.select : copy.noResults)}
                        icon="chevron-down" disabled={!options.length || form.edited != null} onPress={() => setChoosing(true)} />}
                    {chosen?.detail && <Text style={s.sub}>{chosen.detail}</Text>}
                  </View>}
                  {task === 'search' && <Text style={s.sub}>{copy.scan}</Text>}
                  {(task === 'plan' || (task === 'search' && !!form.choice)) && (
                    <View style={s.stack}>
                      <Text style={s.strong}>{copy.page}</Text>
                      <TextInput value={form.page} onChangeText={page => edit({ page })} keyboardType="number-pad"
                        maxLength={4} style={s.input} accessibilityLabel={copy.page} />
                      {required === 'page' && <Text style={s.warning}>{copy.invalidPage}</Text>}
                    </View>
                  )}
                  {(task === 'photo' || (task === 'verify' && chosen)) && (
                    <PhotoField copy={copy} uri={form.before} label={task === 'photo' ? copy.titles.photo : copy.before}
                      onChange={before => edit({ before })} existing={existing.filter(p => p.kind === 'defect').map(p => p.uri)} />
                  )}
                  {task === 'verify' && chosen && <>
                    <PhotoField copy={copy} uri={form.after} label={copy.after} onChange={after => edit({ after })}
                      existing={existing.filter(p => p.kind === 'resolution').map(p => p.uri)} />
                    {form.before && form.before === form.after && <Text style={s.warning}>{copy.samePhoto}</Text>}
                  </>}
                  {!(task === 'duplicates' && chosen) && <>
                    <Text style={s.strong}>{copy.note}{!['dictate', 'chat', 'search'].includes(task) ? ' · ' + copy.optional : ''}</Text>
                    <DictationTextInput key={task} value={form.note} onChangeText={note => edit({ note })}
                      placeholder={copy.hints[task]} placeholderTextColor={C.textSub} accessibilityLabel={copy.note}
                      multiline maxLength={4000} inputStyle={[s.input, { minHeight: 108 }]} compactControls editable={!busy && form.edited == null} />
                  </>}
                  {remote && task !== 'duplicates' && form.edited == null && <Text style={s.sub}>{copy.consent}</Text>}
                  {!busy && form.edited == null && <Action primary title={task === 'chat' ? copy.ask : copy.confirm} icon="sparkles"
                    disabled={!!required || !isOnline} onPress={submit} />}
                </View>}
                {busy && <View style={s.stack}>
                  <ActivityIndicator color={C.primary} /><Text style={s.sub} accessibilityLiveRegion="polite">{copy.wait}</Text>
                  <Action icon="close" title={copy.cancel} onPress={cancel} />
                </View>}
                {!!error && <Text accessibilityRole="alert" style={s.warning}>{error}</Text>}
                {task !== 'chat' && !busy && output}
                {!busy && (form.note || form.result || form.choice || form.before) ?
                  <Action title={copy.reset} icon="refresh-outline" onPress={reset} /> : null}
              </>
            )}
          </ScrollView>
        )}
      </KeyboardAvoidingView>
    </Modal>
  );
}
