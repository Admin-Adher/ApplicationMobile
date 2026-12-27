import * as Haptics from 'expo-haptics';
import { scanInput, scanWithTimeout, type DuctCandidates } from '@/lib/plan-progress/detection';
import { callCopilot } from '@/lib/copilot/mobileService';
import { useBottomNavigationInset } from '@/hooks/useBottomNavigationInset';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, BackHandler, Pressable, Text, View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { Asset } from 'expo-asset';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import * as Crypto from 'expo-crypto';
import * as ImagePicker from 'expo-image-picker';
import * as Print from 'expo-print';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { useNetwork } from '@/context/NetworkContext';
import { nativePlanMediaV3 } from '@/lib/nativePlanMediaV3';
import { ensurePlanCached, getCachedPlanUri, openPilotPdf } from '@/lib/planCache';
import { nativePlanWriteScopeV3, nativePlanWritesV3, validNativePlanCommand } from '@/lib/nativePlanCommandsV3';
import { legacySheet, pendingSheet, progressIntent, readNativeSheetProgress } from '@/lib/nativePlanSheetsV3';
import { loadFileAsDataUrl } from '@/lib/pdfBase';
import { loadBundledPdfJsSources } from '@/lib/pdfjsAsset';
import { readNativeProgress } from '@/lib/plan-progress/native-read';
import { canTrackPdfPlan, editorHtml, emptyProgress, progressGroups, progressRpc, progressScope, type ProgressOperation } from '@/lib/plan-progress/core';
import { ProgressSession } from '@/lib/plan-progress/session';
import {storeMepNativePhoto,resolveMepNativePhotos} from '@/lib/plan-progress/native-photos';
import {validateMepReportHtml} from '@/lib/plan-progress/print-contract';
import {supabaseRestRpc} from '@/lib/supabaseRest';

export default function PlanProgressScreen() {
  const { planId } = useLocalSearchParams<{ planId: string }>();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const bottomInset = useBottomNavigationInset();
  const app = useApp();
  const auth = useAuth();
  const network = useNetwork();
  const plan = app.sitePlans.find(row => row.id === planId);
  const project = app.chantiers.find(row => row.id === plan?.chantierId);
  const web = useRef<WebView>(null);
  const latest = useRef({ auth, network, plan });
  latest.current = { auth, network, plan };
  const mediaScope = nativePlanMediaV3(auth.user) ? JSON.stringify([
    auth.user?.id,auth.user?.organizationId,auth.user?.role,auth.user?.companyId,auth.isSessionValidationPending,
    plan?.id,plan?.chantierId,plan?.uri,plan?.fileType,plan?.revisionCode,plan?.revisionNumber,plan?.uploadedAt,
    plan?.isLatestRevision,plan?.replacedByPlanId,plan?.deletedAt,plan?.fileDeletedAt,
  ]) : '';
  const shownFor = useRef('');
  const [documentHtml, setHtml] = useState('');
  const html = shownFor.current === mediaScope ? documentHtml : '';
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [closing, setClosing] = useState(false);
  const ready = useRef(false);
  const [editorReady, setEditorReady] = useState(false);
  const close = useRef(() => router.back());
  close.current = () => {
    if (!html || !ready.current || !bridge.current) { router.back(); return; }
    if (closing) return;
    setClosing(true);
    web.current?.injectJavaScript('window.dispatchEvent(new MessageEvent("message",{data:' + JSON.stringify({ channel:'bt-plan-progress',nonce:bridge.current.nonce,type:'closeEditor' }) + '}));true;');
  };
  useFocusEffect(useCallback(() => {
    const listener = BackHandler.addEventListener('hardwareBackPress',() => { close.current(); return true; });
    return () => listener.remove();
  },[]));
  useEffect(() => {
    if (!closing) return;
    const timer = setTimeout(() => { setClosing(false); Alert.alert('Enregistrement','La fermeture n’a pas pu être confirmée. Les données restent affichées ; réessayez.'); },45_000);
    return () => clearTimeout(timer);
  },[closing]);
  const pilot = nativePlanWriteScopeV3(auth.user);
  const permissions = JSON.stringify({ edit: auth.permissions.canCreate && auth.permissions.canEdit,
    editOwn: auth.permissions.canEditOwn, delete: !pilot && auth.permissions.canDelete,
    export: !pilot && auth.permissions.canExport,companyId:auth.user?.companyId??null });
  const bridge = useRef<{ nonce: string; receive: (message: any) => Promise<unknown> } | null>(null);

  useEffect(() => {
    let active = true;
    bridge.current = null;
    ready.current = false;
    setEditorReady(false);
    setHtml(''); setError('');
    const user = auth.user;
    if (!network.queueLoaded || !user?.organizationId || !plan?.uri) return;
    const mediaPilot = nativePlanMediaV3(user);
    if ((pilot || mediaPilot) && auth.isSessionValidationPending) return;
    if (pilot && !nativePlanWritesV3(user)) {
      setError('Avancement indisponible. Vérifiez le compte et la configuration de la synchronisation.');
      return;
    }
    const source = plan.uri;
    const org = user.organizationId;
    const controller = new AbortController();
    const owned = () => active && latest.current.auth.user?.id === user.id &&
      latest.current.auth.user?.organizationId === user.organizationId && latest.current.auth.user?.companyId===user.companyId &&
      (!mediaPilot || (!latest.current.auth.isSessionValidationPending && latest.current.auth.user?.role === user.role &&
        latest.current.plan?.revisionNumber === plan.revisionNumber && latest.current.plan?.uploadedAt === plan.uploadedAt &&
        latest.current.plan?.revisionCode === plan.revisionCode && !latest.current.plan?.deletedAt && !latest.current.plan?.fileDeletedAt)) &&
      latest.current.plan?.uri === source && latest.current.plan?.id === plan.id &&
      latest.current.plan?.chantierId === plan.chantierId && (!pilot || (!latest.current.auth.isSessionValidationPending &&
        nativePlanWritesV3(latest.current.auth.user) && latest.current.auth.user?.role === user.role));
    const key = progressScope(user.id, user.organizationId, plan.id, source) + ':' + permissions;
    const drawingKey = `bt-progress-drawing-mode-v1:${user.id}:${user.organizationId}`;
    const projectKey=key+':mep-project';
    const photoScope=user.id+':'+user.organizationId;
    const pending = async () => {
      const queue = latest.current.network.queue;
      const sheetRows = queue.filter(row => pendingSheet(row, plan.id, 'progress'));
      if ((!pilot && sheetRows.length) || (pilot && queue.some(row => legacySheet(row, plan.id)))) {
        throw Error('Vérifiez les anciennes modifications de ce plan avant de le rouvrir.');
      }
      if (pilot) return sheetRows.map(row => {
        const command = row.planCommand;
        if (row.terminal || command?.kind !== 'progress' || command.sourceRef !== source ||
            command.site !== plan.chantierId || !validNativePlanCommand(row, user)) {
          throw Error('Vérifiez les modifications d’avancement en attente avant de continuer.');
        }
        return { id: command.operation, planId: command.plan, sourceRef: source, changes: command.changes };
      });
      return queue.filter(row => row.rpc?.fn === 'apply_plan_progress' &&
        row.rpc.args?.p_plan_id === plan.id && row.rpc.args?.p_source_ref === source).map(row => ({
          id: row.rpc!.args!.p_operation_id, planId: plan.id, sourceRef: source, changes: row.rpc!.args!.p_changes,
        } as ProgressOperation));
    };
    const session = new ProgressSession({
      planId: plan.id, sourceRef: source, owned, online: () => latest.current.network.isOnline, newId: () => Crypto.randomUUID(),
      actor:{id:user.id,name:user.name||'Utilisateur de cet appareil'},
      cacheRead: () => pilot ? Promise.resolve(null) : AsyncStorage.getItem(key),
      cacheWrite: value => pilot ? Promise.resolve() :
        owned() ? AsyncStorage.setItem(key,value) : Promise.reject(new Error('Compte modifié.')),
      pending,
      read: async () => {
        if (pilot) {
          if (!latest.current.network.isOnline) throw Error('Ouvrez l’avancement en ligne avant de modifier ce plan.');
          return readNativeSheetProgress(user, plan.chantierId, plan.id, source, owned, controller.signal);
        }
        if (!latest.current.network.isOnline) return emptyProgress();
        return readNativeProgress(plan.id, source);
      },
      enqueue: async operation => {
        if (!owned()) throw new Error('Compte modifié.');
        if (pilot) {
          if (operation.planId !== plan.id || operation.sourceRef !== source) throw Error('Plan modifié.');
          await latest.current.network.enqueueOperationDurable({
            table: 'site_plan_progress', op: 'rpc', planCommand: {
              owner: user.id, org, site: plan.chantierId, operation: operation.id,
              state: 'queued', ...progressIntent(operation),
            },
          });
          return;
        }
        if (latest.current.network.queue.some(row => pendingSheet(row, plan.id, 'progress'))) {
          throw Error('Une modification d’avancement reste à rapprocher.');
        }
        await latest.current.network.enqueueOperationDurable({ table: 'site_plan_progress', op: 'rpc', rpc: { fn: 'apply_plan_progress', args: progressRpc(operation) } });
      },
    });
    void (async () => {
      if (!canTrackPdfPlan(plan)) throw new Error('Choisissez un PDF dont l’import est synchronisé depuis Plans.');
      const opening = session.open();
      const file = mediaPilot ? opening.then(() => openPilotPdf(user,plan,latest.current.network.isOnline,owned))
        : pilot ? opening.then(async () => {
        if (!owned()) throw Error('Le compte a changé.');
        const localUri = await getCachedPlanUri(source);
        if (!localUri || !owned()) throw Error('Ouvrez d’abord le PDF dans Plans pour le conserver sur cet appareil.');
        return { localUri };
      }) : ensurePlanCached(source);
      const [document, cached, pdfjs] = await Promise.all([opening, file, loadBundledPdfJsSources()]);
      const info = await FileSystem.getInfoAsync(cached.localUri);
      if (info.exists && info.size > 25 * 1024 * 1024) throw new Error('Ce PDF dépasse 25 Mo. Utilisez une version optimisée pour le suivi.');
      if (!pdfjs.moduleSource || !pdfjs.workerSource) throw new Error('Le lecteur PDF n’est pas disponible. Réessayez en ligne.');
      const pdfSource = await loadFileAsDataUrl(cached.localUri, 'pdf');
      if (!pdfSource.startsWith('data:application/pdf')) throw new Error('Le PDF n’a pas pu être lu.');
      const asset = Asset.fromModule(require('../assets/plan-progress/editor.html.txt'));
      await asset.downloadAsync();
      const template = await FileSystem.readAsStringAsync(asset.localUri ?? asset.uri);
      if (!owned()) return;
      const groups = progressGroups(app.companies.filter(company => (!company.organizationId || company.organizationId === user.organizationId) &&
        (!project?.companyIds?.length || project.companyIds.includes(company.id))),
        app.lots.filter(lot => session.assignableLotIds.includes(lot.id) && (!lot.chantierId || lot.chantierId === plan.chantierId)),plan.chantierId);
      const nonce = Crypto.randomUUID();
      let lastFeedback=0;
      bridge.current = { nonce, receive: async message => {
        if (!owned()) throw new Error('La session a changé. Rouvrez le plan.');
        if (message.type === 'ready') { ready.current = true; setEditorReady(true); return {}; }
        if (message.type === 'closureFeedback') {
          if (Date.now()-lastFeedback > 250) {
            lastFeedback=Date.now();
            void Haptics.selectionAsync().catch(()=>{});
          }
          return {};
        }
        if (message.type === 'drawingPreference') {
          const value = message.payload?.value;
          if (value !== 'free' && value !== 'right_angles') throw new Error('Réglage de tracé invalide.');
          await AsyncStorage.setItem(drawingKey, value);
          return {};
        }
        if (message.type === 'exit') {
          setClosing(false);
          if (message.payload?.unconfirmed) Alert.alert('Enregistrement à vérifier','Revenir aux plans pour contrôler la file de synchronisation ?',[
            { text:'Rester',style:'cancel' },{ text:'Revenir aux plans',onPress:() => router.back() },
          ]); else router.back();
          return {};
        }
        if (message.type === 'closeError') { setClosing(false); Alert.alert('Avancement',String(message.payload?.message ?? 'Enregistrement en cours.')); return {}; }
        if (message.type === 'save') {
          await session.save(message.payload);
          return { text: 'Enregistré sur cet appareil · synchronisation en attente',history:session.history,elementActivity:session.elementActivity };
        }
        if (message.type === 'reload') return await session.refresh() ?? {};
        if (pilot) throw Error('Action indisponible pour le suivi de ce plan.');
        if(message.type==='detectDucts'){
          if (!JSON.parse(permissions).edit) throw Error('FORBIDDEN');
          if (!latest.current.network.isOnline) throw Error('NETWORK');
          const input=scanInput(plan.chantierId,plan.id,source,message.payload);
          return scanWithTimeout(controller=>callCopilot<DuctCandidates>(user.id,input,controller));
        }
        if(message.type==='projectMep'){
          if(!latest.current.network.isOnline){const cached=await AsyncStorage.getItem(projectKey);if(!cached)throw Error('Ouvrez la synthèse en ligne avant de la consulter hors connexion.');return {...JSON.parse(cached),offline:true};}
          const result=await supabaseRestRpc('read_project_mep',{p_plan_id:plan.id,p_source_ref:source});
          if(result.error)throw Error(result.error.message);if(!owned())throw Error('Le compte a changé.');if(result.data?.length!==1)throw Error('Synthèse MEP indisponible.');
          await AsyncStorage.setItem(projectKey,JSON.stringify(result.data[0])).catch(()=>{});return result.data[0];
        }
        if(message.type==='markMepNotificationsRead'){const result=await supabaseRestRpc('mark_mep_notifications_read',{p_plan_id:plan.id,p_source_ref:source});if(result.error)throw Error(result.error.message);return result.data?.[0]??{};}
        if(message.type==='mepLayerPlans')return app.sitePlans.filter(p=>p.chantierId===plan.chantierId&&p.id!==plan.id&&canTrackPdfPlan(p)&&!p.deletedAt&&!p.fileDeletedAt).map(p=>({id:p.id,name:p.name,pages:p.pdfPageCount||1,building:p.building||'',level:p.level||'',revision:p.revisionCode||''}));
        if(message.type==='mepLayerPdf'){
          const target=app.sitePlans.find(p=>p.id===message.payload?.planId&&p.chantierId===plan.chantierId&&canTrackPdfPlan(p)&&!p.deletedAt&&!p.fileDeletedAt);if(!target?.uri)throw Error('Plan de calque inaccessible.');
          const cached = mediaPilot ? await openPilotPdf(user,target,latest.current.network.isOnline,owned) : await ensurePlanCached(target.uri);
          const info=await FileSystem.getInfoAsync(cached.localUri);if(!info.exists||info.size>25*1024*1024)throw Error('PDF de calque manquant ou supérieur à 25 Mo.');
          const pdfSource=await loadFileAsDataUrl(cached.localUri,'pdf');return {source:pdfSource,pages:target.pdfPageCount||1,id:target.id,name:target.name,revision:target.revisionCode||''};
        }
        if(message.type==='pickMepPhotos'&&((auth.permissions.canCreate&&auth.permissions.canEdit)||auth.permissions.canEditOwn)){
          const choice=await new Promise<'camera'|'gallery'|'cancel'>(resolve=>Alert.alert('Photo du point bloquant','Prendre une photo ou choisir une preuve existante.',[{text:'Annuler',style:'cancel',onPress:()=>resolve('cancel')},{text:'Galerie',onPress:()=>resolve('gallery')},{text:'Appareil photo',onPress:()=>resolve('camera')}],{cancelable:true,onDismiss:()=>resolve('cancel')}));
          if(choice==='cancel')return {refs:[]};if(!owned())throw Error('Le compte a changé.');
          if(choice==='camera'){const permission=await ImagePicker.requestCameraPermissionsAsync();if(!permission.granted)throw Error('Autorisez l’appareil photo pour prendre une preuve.');}
          const result=choice==='camera'?await ImagePicker.launchCameraAsync({mediaTypes:['images'],quality:.75}):await ImagePicker.launchImageLibraryAsync({mediaTypes:['images'],quality:.75,allowsMultipleSelection:true,selectionLimit:10});
          const refs:string[]=[];if(!result.canceled)for(const photo of result.assets){if(!owned())throw Error('Le compte a changé.');refs.push(await storeMepNativePhoto(photoScope,photo.uri,()=>Crypto.randomUUID(),photo));}return {refs};
        }
        if(message.type==='resolveMepPhotos')return await resolveMepNativePhotos(photoScope,message.payload?.refs);
        if(message.type==='mepPdf'&&auth.permissions.canExport){
          const html=validateMepReportHtml(message.payload?.html);const file=await Print.printToFileAsync({html,base64:false});
          if(!owned())throw Error('Le compte a changé.');if(!await Sharing.isAvailableAsync())throw Error('Le partage PDF est indisponible.');
          await Sharing.shareAsync(file.uri,{mimeType:'application/pdf',UTI:'com.adobe.pdf'});return {};
        }
        if (message.type === 'download' && auth.permissions.canExport) {
          const base64 = message.payload?.base64;
          if (typeof base64 !== 'string' || base64.length > 20_000_000 || !/^[A-Za-z0-9+/=]+$/.test(base64)) throw new Error('Export invalide.');
          if (!await Sharing.isAvailableAsync()) throw new Error('Le partage de fichiers est indisponible.');
          const format=message.payload?.format==='csv'?'csv':'xlsx';
          const uri = FileSystem.cacheDirectory + 'BuildTrack-avancement-' + Date.now() + '.'+format;
          await FileSystem.writeAsStringAsync(uri,base64,{ encoding: FileSystem.EncodingType.Base64 });
          await Sharing.shareAsync(uri,{ mimeType: format==='csv'?'text/csv':'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', UTI: format==='csv'?'public.comma-separated-values-text':'org.openxmlformats.spreadsheetml.sheet' });
          return {};
        }
        throw new Error('Action non autorisée.');
      } };
      const drawingPreference = await AsyncStorage.getItem(drawingKey).catch(() => null);
      const hasPending = (await pending()).length > 0;
      if (!owned()) return;
      shownFor.current = mediaScope;
      setHtml(editorHtml(template, { nonce, document, drawingPreference, history: session.history, elementActivity:session.elementActivity, plan: { id: plan.id, name: plan.name, pages: plan.pdfPageCount ?? 1,building:plan.building||'',level:plan.level||'',revision:plan.revisionCode||'' },people:auth.users.map(p=>({id:p.id,name:p.name,companyId:p.companyId})),
        projectName: project?.name ?? 'Chantier', groups, companyId: user.companyId,userId:user.id, permissions: JSON.parse(permissions), pdfSource, pdfjs,
        syncText: hasPending ? 'Modifications en attente de synchronisation' : session.fresh ? 'Suivi chargé · synchronisé' : 'Données locales · actualisation à la connexion' }));
    })().catch(cause => { if (active) setError(cause instanceof Error ? cause.message : 'Impossible de charger l’avancement.'); });
    return () => { active = false; controller.abort(); bridge.current = null; };
    // The queue is read through a ref; a replay must not reload an active drawing.
  }, [auth.user?.id, auth.user?.organizationId, auth.user?.role, pilot, (pilot || nativePlanMediaV3(auth.user)) && auth.isSessionValidationPending,
    mediaScope,
    plan?.id, plan?.chantierId, plan?.uri, network.queueLoaded, permissions, attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!bridge.current || !html) return;
    const rows = network.queue.filter(row => pendingSheet(row, planId, 'progress') ||
      (row.rpc?.fn === 'apply_plan_progress' && row.rpc.args?.p_plan_id === planId && row.rpc.args?.p_source_ref === plan?.uri));
    const text = rows.some(row => row.lastError) ? 'Synchronisation à vérifier dans Paramètres → Compte' : rows.length ? `${rows.length} modification(s) en attente de synchronisation` : network.isOnline ? 'File d’attente vide · actualisation du suivi' : 'Hors ligne · enregistré sur cet appareil';
    web.current?.injectJavaScript('window.dispatchEvent(new MessageEvent("message",{data:' + JSON.stringify({ channel: 'bt-plan-progress', nonce: bridge.current.nonce, type: 'status', text }) + '}));true;');
    if (!rows.length && network.isOnline) web.current?.injectJavaScript('window.dispatchEvent(new MessageEvent("message",{data:' + JSON.stringify({ channel:'bt-plan-progress',nonce:bridge.current.nonce,type:'refreshAvailable' }) + '}));true;');
  }, [network.queue, network.isOnline, html, planId, plan?.uri]);

  return <View style={{ flex: 1, backgroundColor: '#fff', paddingTop: insets.top, paddingBottom: bottomInset }}>
    <Stack.Screen options={{ headerShown: false }} />
    {(!editorReady || !!error || !html) && <View style={{ minHeight: 48, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 12, gap: 12 }}>
      <Pressable accessibilityRole="button" disabled={closing} onPress={() => close.current()} style={{ minHeight: 48, justifyContent: 'center', paddingHorizontal: 12 }}><Text style={{ color: '#003582', fontWeight: '700' }}>‹ Plans</Text></Pressable>
      <Text numberOfLines={1} style={{ flex: 1, fontWeight: '600' }}>{plan?.name ?? 'Avancement'}</Text>
    </View>}
    {error ? <View style={{ padding: 24, gap: 16 }}><Text accessibilityRole="alert">{error}</Text><Pressable onPress={() => setAttempt(value => value + 1)} style={{ minHeight: 48 }}><Text>Réessayer</Text></Pressable></View>
      : html ? <WebView ref={web} source={{ html, baseUrl: 'https://buildtrack.local/' }} style={{ flex: 1 }} originWhitelist={['https://buildtrack.local', 'about:blank']}
        allowFileAccess={false} domStorageEnabled={false} setSupportMultipleWindows={false}
        onShouldStartLoadWithRequest={request => request.url === 'about:blank' || request.url === 'https://buildtrack.local/'}
        onMessage={event => {
          let message: any; try { if (event.nativeEvent.data.length > 21_000_000) return; message = JSON.parse(event.nativeEvent.data); } catch { return; }
          const host = bridge.current;
          if (!host || message?.channel !== 'bt-plan-progress' || message.nonce !== host.nonce || typeof message.id !== 'string') return;
          void host.receive(message).then(payload => ({ payload })).catch(cause => ({ error: cause instanceof Error ? cause.message : 'Action impossible.', uncertain: cause?.code === 'LOCAL_SAVE_UNCONFIRMED' })).then(result => {
            if (bridge.current !== host) return;
            web.current?.injectJavaScript('window.dispatchEvent(new MessageEvent("message",{data:' + JSON.stringify({ channel: 'bt-plan-progress', nonce: host.nonce, id: message.id, ...result }).replace(/</g, '\\u003c') + '}));true;');
          });
        }} onError={() => setError('Le lecteur du plan a été interrompu. Rouvrez le plan.')} />
        : <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}><ActivityIndicator /><Text>Chargement du plan et de son avancement…</Text></View>}
  </View>;
}
