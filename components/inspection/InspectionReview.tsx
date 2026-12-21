import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import WebView from 'react-native-webview';
import { useQueryClient } from '@tanstack/react-query';
import { parseReviewMessage, reviewUrl, type InspectionLanguage } from '@/lib/videoInspection';
import { inspectionApi, InspectionError, inspectionOrigin } from '@/lib/videoInspectionQueue';
import { copyFor } from './copy';

type Props = { id: string; planId: string; owner: string; language: InspectionLanguage; close: () => void };

export default function InspectionReview({ id, planId, owner, language, close }: Props) {
  const view = useRef<WebView>(null);
  const target = reviewUrl(inspectionOrigin(), id, language);
  const copy = copyFor(language);
  const [failed, setFailed] = useState(false);
  const query = useQueryClient();
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const invalidate = () => void query.invalidateQueries({ queryKey: ['reserves'] });

  async function receive(url: string, raw: string) {
    const message = parseReviewMessage(url, target, raw, id);
    if (!active.current || !message) return;
    if (message.type === 'inspection.close') {
      if (message.committed) invalidate();
      close();
      return;
    }
    const { requestId, body } = message;
    const respond = (ok: boolean, data: unknown) => {
      if (!active.current) return;
      const detail = JSON.stringify({ requestId, ok, data }).replace(/[<\u2028\u2029]/g, c =>
        '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
      view.current?.injectJavaScript(
        'if(location.href===' + JSON.stringify(target)
        + '){window.dispatchEvent(new CustomEvent("inspection.response",{detail:' + detail + '}));}true;',
      );
    };
    try {
      const result = await inspectionApi<Record<string, unknown>>(owner, body);
      if (body.action === 'get' && (result.id !== id || result.planId !== planId)) {
        respond(false, { error: copy.denied });
        return;
      }
      if (body.action === 'commit') invalidate();
      respond(true, result);
    } catch (error) {
      respond(false, error instanceof InspectionError && error.data.code ? error.data : { error: copy.unavailable });
    }
  }

  if (failed) return (
    <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
      <Text>{copy.unavailable}</Text>
      <Pressable onPress={() => setFailed(false)} style={{ padding: 16 }}><Text>{copy.retry}</Text></Pressable>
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
        if (event.nativeEvent.url !== target) {
          view.current?.stopLoading();
          setFailed(true);
        }
      }}
      onMessage={event => { void receive(event.nativeEvent.url, event.nativeEvent.data); }}
      onError={() => setFailed(true)}
      onHttpError={event => { if (event.nativeEvent.url === target) setFailed(true); }}
      startInLoadingState
      renderLoading={() => <ActivityIndicator style={{ flex: 1 }} />}
    />
  );
}
