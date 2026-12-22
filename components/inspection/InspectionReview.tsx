import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Platform, Text, View } from 'react-native';
import { randomUUID } from 'expo-crypto';
import WebView from 'react-native-webview';
import { useQueryClient } from '@tanstack/react-query';
import { parseReviewMessage, reviewResponseScript, reviewUrl, type InspectionLanguage } from '@/lib/videoInspection';
import { inspectionApi, InspectionError, inspectionOrigin } from '@/lib/videoInspectionQueue';
import { copyFor } from './copy';
import { Action } from './Capture';

type Props = { id: string; planId: string; owner: string; language: InspectionLanguage; close: () => void };

export default function InspectionReview({ id, planId, owner, language, close }: Props) {
  const view = useRef<WebView>(null);
  const target = reviewUrl(inspectionOrigin(), id, language);
  const copy = copyFor(language);
  const [failed, setFailed] = useState(false);
  const [androidProof, setAndroidProof] = useState(() => Platform.OS === 'android' ? randomUUID() : undefined);
  const loading = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const query = useQueryClient();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; clearTimeout(loading.current); };
  }, []);
  const invalidate = () => void query.invalidateQueries({ queryKey: ['reserves'] });

  async function receive(url: string, raw: string) {
    const message = parseReviewMessage(url, target, raw, id, androidProof);
    if (!active.current || !message) return;
    if (message.type === 'inspection.challenge') {
      view.current?.injectJavaScript(reviewResponseScript(target, { requestId: message.requestId, challenge: androidProof }));
      return;
    }
    if (message.type === 'inspection.close') {
      if (message.committed) invalidate();
      close();
      return;
    }
    const { requestId, body } = message;
    const sender = view.current;
    const respond = (ok: boolean, data: unknown) => {
      if (!active.current || sender !== view.current) return;
      sender?.injectJavaScript(reviewResponseScript(target, { requestId, ok, data }));
    };
    try {
      const result = await inspectionApi<Record<string, unknown>>(owner, { ...body, owner });
      if (body.action === 'get' && (result.id !== id || result.planId !== planId)) {
        respond(false, { code: 'FORBIDDEN' });
        return;
      }
      if (body.action === 'commit') invalidate();
      respond(true, result);
    } catch (error) {
      const code = error instanceof InspectionError
        ? error.data.code || (error.status === 401 ? 'SESSION' : error.status ? 'UNAVAILABLE' : 'NETWORK')
        : 'NETWORK';
      respond(false, { code });
    }
  }

  if (failed) return (
    <View style={{ flex: 1, justifyContent: 'center', gap: 12, padding: 20 }}>
      <Text accessibilityRole="alert" style={{ textAlign: 'center', color: '#0A2042' }}>{copy.unavailable}</Text>
      <Action icon="reload" label={copy.retry} onPress={() => {
        clearTimeout(loading.current);
        if (Platform.OS === 'android') setAndroidProof(randomUUID());
        setFailed(false);
      }} />
      <Action secondary icon="chevron-back" label={copy.back} onPress={close} />
    </View>
  );
  return (
    <WebView
      ref={view}
      source={{ uri: target }}
      incognito
      cacheEnabled={false}
      sharedCookiesEnabled={false}
      thirdPartyCookiesEnabled={false}
      allowFileAccess={false}
      allowUniversalAccessFromFileURLs={false}
      allowsInlineMediaPlayback
      mixedContentMode="never"
      javaScriptCanOpenWindowsAutomatically={false}
      onOpenWindow={() => {}}
      // Intercept all schemes locally. The WebView's default whitelist otherwise
      // forwards rejected schemes to Linking.openURL before our check.
      originWhitelist={['*']}
      onShouldStartLoadWithRequest={request => request.url === target}
      onLoadStart={event => {
        clearTimeout(loading.current);
        if (event.nativeEvent.url !== target) {
          view.current?.stopLoading();
          setFailed(true);
          return;
        }
        loading.current = setTimeout(() => setFailed(true), 30_000);
      }}
      onLoadEnd={() => clearTimeout(loading.current)}
      onMessage={event => { void receive(event.nativeEvent.url, event.nativeEvent.data); }}
      onError={() => setFailed(true)}
      onHttpError={event => { if (event.nativeEvent.url === target) setFailed(true); }}
      startInLoadingState
      renderLoading={() => <ActivityIndicator style={{ flex: 1 }} />}
    />
  );
}
