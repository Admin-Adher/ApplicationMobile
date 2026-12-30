import { useNetwork } from '@/context/NetworkContext';
import { selectedPlanReader } from '@/lib/copilot/mobileService';
import { planChatContext } from '@/lib/copilot/planChat';
import SiteAction from '@/components/copilot/MobileCopilot';
import { planPercent, planPoint } from '@/lib/planCoordinates';
import type { ReportSelection } from '@/lib/nativeReportSelection';
import { getPdfCompanyPalette, getPdfReservePinColor, renderPdfCompanyLabel, renderPdfReserveCompanies } from '@/lib/pdfCompanyColors';
import React, { useState, useRef, useMemo, useEffect, useCallback } from 'react';
import {
  View, Text, StyleSheet, TouchableOpacity, ScrollView, FlatList, Platform,
  Modal, PanResponder, Animated, Image, KeyboardAvoidingView, Keyboard,
  ActivityIndicator, Alert, AppState, BackHandler, TextInput, useWindowDimensions, Pressable,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';
import * as Print from 'expo-print';
import * as FileSystem from 'expo-file-system/legacy';
import * as Sharing from 'expo-sharing';
import { TABLET_RESERVE_PANEL_W } from '@/lib/useTablet';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useRouter, useLocalSearchParams, useFocusEffect } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { useTranslation } from 'react-i18next';
import { C } from '@/constants/colors';
import { MediaImage } from '@/components/MediaImage';
import { useApp } from '@/context/AppContext';
import { VideoInspection, type InspectionHandle } from '@/components/inspection/VideoInspection';
import { useInspectionOwner } from '@/components/inspection/InspectionQueueWorker';
import { canTrackPdfPlan } from '@/lib/plan-progress/core';
import { useAuth } from '@/context/AuthContext';
import { useNativePlanWriteScopeV3 } from '@/lib/useNativePlanWriteScopeV3';
import { useNativePlanReportsV3 } from '@/lib/useNativePlanReportsV3';
import { useLanguage } from '@/context/LanguageContext';
import ReportPicker from '@/components/ReportPicker';
import type { PickerProps, ReportSnapshot } from '@/lib/reportPicker';
import { Reserve, SitePlan, ReserveStatus } from '@/constants/types';
import StatusBadge from '@/components/StatusBadge';
import { STATUS_CONFIG } from '@/components/StatusBadge';
import PriorityBadge from '@/components/PriorityBadge';
import { uploadDocumentDetailed, isLocalUri } from '@/lib/storage';
import { currentMediaCacheUserId, isManagedMediaRef, resolveMediaRef } from '@/lib/media';
import { planWarmup } from '@/lib/planReadPriority';
import { genId, formatDateFR } from '@/lib/utils';
import { loadFileAsDataUrl, loadPhotoAsDataUrl, loadPhotoAsDataUrlForPdf, preRenderPdfPageToDataUrl, preRenderPlanImageWithAnnotationsToDataUrl, exportPDF as exportPDFHelper, printPDF as printPDFHelper, escapeHtml } from '@/lib/pdfBase';
import { generateAndSendPdfReport } from '@/lib/email/client';
import { compareLevels } from '@/lib/reserveUtils';
import { nativePlanNumbers, nativeReportNumbers, numberAfterPlacement, hasPendingPlanNumbers, pendingPlanNumberMessage } from '@/lib/nativeReportPins';
import { parseDxf, DxfParseResult } from '@/lib/dxfParser';
import { openChantierSwitcher } from '@/components/ChantierSwitcherSheet';
import QRCodeDisplay from '@/components/QRCodeDisplay';
import PdfPlanViewer, { type PdfPlanViewerHandle } from '@/components/PdfPlanViewer';
import DxfCanvasOverlay from '@/components/plans/DxfCanvasOverlay';
import { clearedFilters, confirmedPoint, countFilters, comparePlans, countOpenByPlan, planPosition, plansInScope, scopeForPlan, planCopy, planTabName, switchScope, type PlanFilters } from '@/components/plans/planControls';
import FiltersSheet from '@/components/plans/FiltersSheet';
import PlanToolButton from '@/components/plans/PlanToolButton';
import { PlanNavigation, PlanPicker } from '@/components/plans/PlanNavigation';
import { PLAN_INLINE_TITLE_WIDTH, planToolbarLayout } from '@/components/plans/toolbarLayout';
import ReservesSheet from '@/components/plans/ReservesSheet';
import BuildingPickerSheet, { type BuildingItem } from '@/components/BuildingPickerSheet';
import LevelPickerSheet, { type LevelItem } from '@/components/LevelPickerSheet';
import { nativePlanMediaV3 } from '@/lib/nativePlanMediaV3';
import { ensurePlanCached, syncPilotPdfs, syncPlansForOffline } from '@/lib/planCache';
import { getExportTranslator, localeForExportLanguage } from '@/lib/exportLanguage';
import {
  buildReservePhotoStackHtml,
  countLocalOnlyReservePhotos,
  enrichReservesForPdf as enrichReserveListForPdf,
  getRemoteReservePhotosForPdf,
  getReservePdfPhotos,
  isRemotePdfAssetUri,
} from '@/lib/pdfReserveHelpers';
import { buildPdfFilename } from '@/lib/pdfFilename';
import {
  RESERVE_PRIORITY_COLORS,
  RESERVE_PRIORITY_LABELS,
  RESERVE_STATUS_COLORS,
  RESERVE_STATUS_LABELS,
} from '@/lib/reserveLabels';
import { getReserveDescriptionText } from '@/lib/reserveDescription';
import {
  getCompanyPinColor,
  getReserveCompanyNames,
  getReservePinColor,
  normalizeCompanyName,
} from '@/lib/planPinColor';
import { sanitizePlanDrawings } from '@/lib/plan-annotations/model';
import { requireAnnotatedPlanCapture } from '@/lib/plan-annotations/report-capture';

const DRAFT_PIN_ID = '__draft_reserve_pin__';
const HINT_KEY = 'plans_hint_seen';
const PIN_SIZE_KEY = 'plans_pin_size_scale';
const PIN_SIZES_KEY = 'plans_pin_sizes_v2';
const RECENT_BUILDINGS_KEY = 'plans_recent_buildings_v1';
const RECENT_LEVELS_KEY = 'plans_recent_levels_v1';
const RECENT_FAMILY_KEY = 'plans_recent_family_v1';
const LAST_VIEW_KEY = 'plans_last_view_v1';
type PlansLastView = { planId: string | null; buildingId: string; levelId: string };
const HYBRID_PICKER_THRESHOLD = 5;
const HYBRID_LEVEL_THRESHOLD = 6;
const VISIBLE_RECENT_CHIPS = 3;
const VISIBLE_RECENT_LEVEL_CHIPS = 3;

const STATUS_ORDER: ReserveStatus[] = ['open', 'in_progress', 'waiting', 'verification', 'closed'];
type TFunc = (key: string, options?: Record<string, any>) => string;
type BuildingRailItem = {
  id: string;
  kind: 'building' | 'orphans';
  name: string;
  planCount: number;
  reserveCount: number;
};

interface PinCluster {
  cx: number; cy: number;
  items: Reserve[];
  dominantStatus: string;
  dominantCompany: string;
  number: number | '…';
}

function computeClusters(reserves: Reserve[], scale: number, numberMap: Map<string, number>, focusedId?: string | null): PinCluster[] {
  const threshold = 8.33 / Math.max(scale, 0.3);
  const allPins = reserves.filter(r => r.planX != null && r.planY != null);
  if (allPins.length === 0) return [];
  const focusedPin = focusedId ? allPins.find(r => r.id === focusedId) : undefined;
  const pins = focusedPin ? allPins.filter(r => r.id !== focusedPin.id) : allPins;
  const cellSize = threshold;
  const grid = new Map<string, Reserve[]>();
  const cellKey = (gx: number, gy: number) => `${gx},${gy}`;
  for (const r of pins) {
    const gx = Math.floor(r.planX! / cellSize);
    const gy = Math.floor(r.planY! / cellSize);
    const k = cellKey(gx, gy);
    if (!grid.has(k)) grid.set(k, []);
    grid.get(k)?.push(r);
  }
  const assigned = new Set<string>();
  const clusters: PinCluster[] = [];
  const STO: Record<string, number> = { open: 0, in_progress: 1, waiting: 2, verification: 3, closed: 4 };
  if (pins.length > 0) {
    for (const r of pins) {
      if (assigned.has(r.id)) continue;
      const group: Reserve[] = [];
      const queue: Reserve[] = [r];
      while (queue.length > 0) {
        const cur = queue.pop()!;
        if (assigned.has(cur.id)) continue;
        assigned.add(cur.id);
        group.push(cur);
        const gx = Math.floor(cur.planX! / cellSize);
        const gy = Math.floor(cur.planY! / cellSize);
        for (let dx = -1; dx <= 1; dx++) {
          for (let dy = -1; dy <= 1; dy++) {
            const neighbors = grid.get(cellKey(gx + dx, gy + dy));
            if (!neighbors) continue;
            for (const n of neighbors) {
              if (assigned.has(n.id)) continue;
              const d = Math.sqrt(Math.pow(cur.planX! - n.planX!, 2) + Math.pow(cur.planY! - n.planY!, 2));
              if (d < threshold) queue.push(n);
            }
          }
        }
      }
      const cx = group.reduce((s, g) => s + g.planX!, 0) / group.length;
      const cy = group.reduce((s, g) => s + g.planY!, 0) / group.length;
      const dominant = group.reduce((prev, cur) =>
        (STO[cur.status] ?? 9) < (STO[prev.status] ?? 9) ? cur : prev
      );
      const dominantCompany = getClusterCompanyKey(group);
      clusters.push({ cx, cy, items: group, dominantStatus: dominant.status, dominantCompany, number: numberMap.get(r.id) ?? '…' });
    }
  }
  if (focusedPin) {
    clusters.push({
      cx: focusedPin.planX!,
      cy: focusedPin.planY!,
      items: [focusedPin],
      dominantStatus: focusedPin.status,
      dominantCompany: getClusterCompanyKey([focusedPin]),
      number: numberMap.get(focusedPin.id) ?? '…',
    });
  }
  return clusters;
}

function getPlanPinDensityScale(pinCount: number): number {
  if (pinCount >= 160) return 0.62;
  if (pinCount >= 100) return 0.72;
  if (pinCount >= 60) return 0.82;
  if (pinCount >= 35) return 0.9;
  return 1;
}

function getReserveCompanyLabel(r: Reserve | null | undefined): string {
  const names = getReserveCompanyNames(r);
  return names.length > 0 ? names.join(', ') : '—';
}

function reserveMatchesCompany(r: Reserve, filter: string | null | undefined): boolean {
  if (!filter || filter === 'all') return true;
  const names = getReserveCompanyNames(r);
  if (filter === '—') return names.length === 0;
  return names.some(name => normalizeCompanyName(name) === normalizeCompanyName(filter));
}

function getClusterCompanyKey(group: Reserve[]): string {
  const names = new Set<string>();
  for (const r of group) getReserveCompanyNames(r).forEach(name => names.add(normalizeCompanyName(name)));
  if (names.size === 0) return '';
  if (names.size === 1) return Array.from(names)[0];
  return '__mixed__';
}

function isPdf(uri?: string | null): boolean {
  if (!uri) return false;
  return uri.toLowerCase().includes('.pdf') || uri.includes('application/pdf');
}

function isPlanPdf(plan?: SitePlan | null): boolean {
  if (!plan) return false;
  if (plan.fileType === 'pdf') return true;
  return isPdf(plan.uri);
}

function isImage(name: string): boolean {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return ['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp'].includes(ext);
}

function formatSize(bytes: number | undefined): string {
  if (!bytes) return '?';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
}

function localeFromLanguage(language?: string): string {
  if (language?.startsWith('es')) return 'es-ES';
  if (language?.startsWith('en')) return 'en-US';
  return 'fr-FR';
}

function tOr(t: TFunc | undefined, key: string, fallback: string, options?: Record<string, any>): string {
  const applyFallback = () => Object.entries(options ?? {}).reduce(
    (text, [name, value]) => text.replace(new RegExp(`{{\\s*${name}\\s*}}`, 'g'), String(value)),
    fallback,
  );
  if (!t) return applyFallback();
  const translated = t(key, options);
  return translated && translated !== key ? translated : applyFallback();
}

function reserveStatusLabelForPdf(status: string, t?: TFunc): string {
  return tOr(t, `reserveLabels.status.${status}`, RESERVE_STATUS_LABELS[status as keyof typeof RESERVE_STATUS_LABELS] ?? status);
}

function reservePriorityLabelForPdf(priority: string, t?: TFunc): string {
  return tOr(t, `reserveLabels.priority.${priority}`, RESERVE_PRIORITY_LABELS[priority as keyof typeof RESERVE_PRIORITY_LABELS] ?? priority);
}

function countLabel(t: TFunc | undefined, key: string, count: number, fallbackSingular: string, fallbackPlural: string): string {
  return tOr(t, key, `${count} ${count === 1 ? fallbackSingular : fallbackPlural}`, { count });
}

async function fetchAsDataUrl(uri: string): Promise<string> {
  try {
    const resp = await fetch(uri);
    if (!resp.ok) throw new Error('fetch failed');
    const blob = await resp.blob();
    return await new Promise<string>((res, rej) => {
      const reader = new FileReader();
      reader.onloadend = () => res(reader.result as string);
      reader.onerror = rej;
      reader.readAsDataURL(blob);
    });
  } catch {
    return uri;
  }
}

async function exportPlanPDF(
  reportAllowed: () => boolean,
  planName: string,
  chantierName: string,
  planBuilding: string | null | undefined,
  planLevel: string | null | undefined,
  reserves: Reserve[],
  numberMap: Map<string, number>,
  planUri?: string | null,
  fileType?: 'pdf' | 'image' | 'dxf' | null,
  pinSizeScale: number = 1.0,
  companiesForColor: Array<{ name: string; color: string }> = [],
  captureRef?: React.RefObject<PdfPlanViewerHandle | null> | null,
  action: 'share' | 'print' = 'share',
  t?: TFunc,
  locale: string = 'fr-FR',
  planAnnotations: SitePlan['annotations'] = [],
) {
  if (!reportAllowed()) return;
  const companyPalette = getPdfCompanyPalette(companiesForColor);
  const languageCode = locale.split('-')[0].toUpperCase();
  const displayBuilding = planBuilding || reserves.find(r => !!r.building)?.building || '';
  const displayLevel = planLevel || reserves.find(r => !!r.level)?.level || '';
  const planLocationParts = [
    displayBuilding ? `${escapeHtml(tOr(t, 'plansScreen.pdfReport.building', 'Building'))}: <strong>${escapeHtml(displayBuilding)}</strong>` : '',
    displayLevel ? `${escapeHtml(tOr(t, 'plansScreen.pdfReport.level', 'Level'))}: <strong>${escapeHtml(displayLevel)}</strong>` : '',
  ].filter(Boolean);
  const planLocationHtml = planLocationParts.length > 0
    ? `<div class="meta plan-location">${planLocationParts.join(' &nbsp;&middot;&nbsp; ')}</div>`
    : `<div class="meta plan-location">${escapeHtml(tOr(t, 'plansScreen.pdfReport.planLocation', 'Plan location'))}: <strong>${escapeHtml(tOr(t, 'plansScreen.pdfReport.notProvided', 'Not provided'))}</strong></div>`;
  const pinsWithCoords = reserves.filter(r => r.planX != null && r.planY != null);

  // Pass raw percentages so canvas script can apply them to the actual rendered dimensions
  const pinData = pinsWithCoords.map(r => ({
    pctX: r.planX!,
    pctY: r.planY!,
    n: numberMap.get(r.id) ?? '…',
    color: getPdfReservePinColor(r, companyPalette),
  }));

  // Photos embarquées façon « rapport de pendientes » : empilées dans la
  // colonne Observation de chaque ligne (≤150 au total, max 3 par réserve).
  const MAX_TOTAL_PHOTOS = 150;
  const maxPhotosPerReserve = reserves.length === 0
    ? 0
    : Math.min(3, Math.floor(MAX_TOTAL_PHOTOS / reserves.length));

  const tableReserves = [...reserves].sort((a, b) => (numberMap.get(a.id) ?? Infinity) - (numberMap.get(b.id) ?? Infinity));
  const rowsAndPhotos = await Promise.all(tableReserves.map(async (r) => {
    const n = numberMap.get(r.id) ?? '…';
    const color = getPdfReservePinColor(r, companyPalette);
    const companyLabel = renderPdfReserveCompanies(r, companyPalette);
    const rawPhotos = getReservePdfPhotos(r);
    const photosToShow = rawPhotos.slice(0, maxPhotosPerReserve);
    const resolvedSrcs = await Promise.all(photosToShow.map(p => loadPhotoAsDataUrlForPdf(p.uri)));
    const photoStack = buildReservePhotoStackHtml(
      photosToShow.map((p, idx) => ({ src: resolvedSrcs[idx] ?? p.uri, kind: p.kind, annotations: p.annotations })),
      {
        omittedNote: rawPhotos.length > photosToShow.length
          ? `+${rawPhotos.length - photosToShow.length} ${tOr(t, 'plansScreen.pdfReport.photos', 'Photos').toLowerCase()}`
          : null,
        resolvedLabel: tOr(t, 'plansScreen.pdfReport.resolvedPhoto', 'Resolved'),
      },
    );
    const row = `<tr class="obs-row">
      <td style="text-align:center;"><span style="display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:${color};color:#fff;font-weight:700;font-size:11px;">${n}</span></td>
      <td style="min-width:150px;"><div style="font-weight:600;">${escapeHtml(r.title)}</div>${photoStack}</td>
      <td>${companyLabel}</td>
      <td>${escapeHtml(r.building || displayBuilding || '-')}</td>
      <td>${escapeHtml(r.level || displayLevel || '-')}</td>
      <td><span style="color:${color};font-weight:600;">${escapeHtml(reserveStatusLabelForPdf(r.status, t))}</span></td>
      <td>${escapeHtml(reservePriorityLabelForPdf(r.priority, t))}</td>
      <td>${escapeHtml(r.deadline || '-')}</td>
    </tr>`;
    return { row, rawPhotoCount: rawPhotos.length, shownPhotoCount: photosToShow.length };
  }));
  const rows = rowsAndPhotos.map(rp => rp.row).join('');
  const rawPhotoCount = rowsAndPhotos.reduce((sum, rp) => sum + rp.rawPhotoCount, 0);
  const shownPhotoCount = rowsAndPhotos.reduce((sum, rp) => sum + rp.shownPhotoCount, 0);
  // Notice résiduelle sous le tableau : photos omises (budget dépassé) ou aucune photo.
  const photosBlock = shownPhotoCount === 0 && rawPhotoCount > 0
    ? `<div style="margin-top:12px;padding:12px 16px;border:1px dashed #DDE4EE;border-radius:8px;background:#F8FAFC;color:#64748B;font-size:11px;">${escapeHtml(tOr(t, 'plansScreen.pdfReport.photosOmitted', '{{count}} linked photo(s) were not included in this export to keep the PDF lightweight.', { count: rawPhotoCount }))}</div>`
    : rawPhotoCount === 0
      ? `<div style="margin-top:12px;padding:12px 16px;border:1px dashed #DDE4EE;border-radius:8px;background:#F8FAFC;color:#64748B;font-size:11px;">${escapeHtml(tOr(t, 'plansScreen.pdfReport.noPhotos', 'No photo linked to the issues on this plan.'))}</div>`
      : '';

  // Convert plan URI to a data URL on all platforms.
  // On mobile, file:// paths are inaccessible from Print.printAsync's sandboxed WebView,
  // so we must read and base64-encode the file first (expo-file-system).
  // On web, we fetch via XHR/FileReader as before.
  if (!reportAllowed()) return;
  let exportUri = planUri ?? null;
  if (planUri) {
    exportUri = await loadFileAsDataUrl(planUri, fileType);
    if (!reportAllowed()) return;
  }

  const hasPins = pinsWithCoords.length > 0;
  const hasPlan = !!exportUri;
  const isPdf = fileType === 'pdf';
  const RENDER_W = 720;
  // Pin radius and font scale with the user's chosen pinSizeScale (base radius = 10px at 720px wide)
  const PIN_R = Math.max(3, Math.round(10 * pinSizeScale));
  const PIN_FONT = Math.max(5, Math.round(9 * pinSizeScale));

  // ── Pre-render PDF page to JPEG data URL ─────────────────────────────────
  // On web: use PDF.js directly (has DOM access). On native: capture the
  // already-rendered WebView canvas via captureRef — avoids CDN PDF.js call
  // which is blocked in Print.printAsync's sandboxed WebView (→ dark rectangle).
  let preRenderedPdfDataUrl: string | null = null;
  let preRenderedImageDataUrl: string | null = null;
  if (hasPlan && isPdf && exportUri) {
    if (Platform.OS === 'web') {
      preRenderedPdfDataUrl = await preRenderPdfPageToDataUrl(exportUri, RENDER_W, planAnnotations ?? []);
    } else if (captureRef?.current) {
      preRenderedPdfDataUrl = await captureRef.current.captureImageDataUrl();
    }
  } else if (hasPlan && exportUri && (planAnnotations?.length ?? 0) > 0) {
    if (Platform.OS === 'web') {
      preRenderedImageDataUrl = await preRenderPlanImageWithAnnotationsToDataUrl(
        exportUri,
        RENDER_W,
        planAnnotations ?? [],
      );
    } else if (captureRef?.current) {
      preRenderedImageDataUrl = await captureRef.current.captureImageDataUrl();
    }
  }

  if (Platform.OS !== 'web') {
    if (isPdf) {
      preRenderedPdfDataUrl = requireAnnotatedPlanCapture(preRenderedPdfDataUrl, planAnnotations ?? []);
    } else {
      preRenderedImageDataUrl = requireAnnotatedPlanCapture(preRenderedImageDataUrl, planAnnotations ?? []);
    }
  }

  // ── Build plan image section HTML ─────────────────────────────────────────
  // For image plans and pre-rendered PDF plans, use a static <img> + SVG pin
  // overlay so everything is synchronous — no timing issues in the WebView.
  // For PDF plans that could not be pre-rendered (native), fall back to the
  // canvas + pdfjs script approach.
  const buildSvgPins = (imgDataUrl: string): string => {
    const safeImgDataUrl = escapeHtml(imgDataUrl);
    if (!hasPins) return `<img src="${safeImgDataUrl}" style="width:100%;height:auto;display:block;border-radius:8px;border:1px solid #e5e7eb" />`;
    const circles = pinData.map(p =>
      `<circle cx="${p.pctX}%" cy="${p.pctY}%" r="${PIN_R}" fill="${p.color}" stroke="rgba(255,255,255,0.85)" stroke-width="${Math.max(1, PIN_R * 0.18)}"/>` +
      `<text x="${p.pctX}%" y="${p.pctY}%" text-anchor="middle" dominant-baseline="central" fill="#fff" font-size="${PIN_FONT}" font-weight="bold" font-family="Arial,sans-serif">${p.n}</text>`
    ).join('');
    return `<div style="position:relative;width:100%">` +
      `<img src="${safeImgDataUrl}" style="width:100%;height:auto;display:block;border-radius:8px;border:1px solid #e5e7eb" />` +
      `<svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;top:0;left:0;width:100%;height:100%;overflow:visible">${circles}</svg>` +
      `</div>`;
  };

  const useStaticImg = hasPlan && (!isPdf || !!preRenderedPdfDataUrl);
  const staticImgSrc = isPdf
    ? (preRenderedPdfDataUrl ?? '')
    : (preRenderedImageDataUrl ?? exportUri ?? '');

  // Fallback canvas+script for native PDF plans that couldn't pre-render
  const fallbackCanvasScript = (!useStaticImg && hasPins) ? `(function(){
var canvas=document.getElementById('plan-canvas');
var ctx=canvas.getContext('2d');
var RENDER_W=${RENDER_W};
var planUri=${hasPlan ? JSON.stringify(exportUri) : 'null'};
var pins=${JSON.stringify(pinData)};
var PIN_R=${PIN_R};
var PIN_FONT=${PIN_FONT};
function drawPins(W,H){
  pins.forEach(function(p){
    var x=(p.pctX/100)*W,y=(p.pctY/100)*H;
    ctx.beginPath();ctx.arc(x,y,PIN_R,0,Math.PI*2);
    ctx.fillStyle=p.color;ctx.fill();
    ctx.strokeStyle='rgba(255,255,255,0.85)';ctx.lineWidth=Math.max(1,PIN_R*0.18);ctx.stroke();
    ctx.fillStyle='#fff';ctx.font='bold '+PIN_FONT+'px Arial';
    ctx.textAlign='center';ctx.textBaseline='middle';
    ctx.fillText(String(p.n),x,y);
  });
}
function drawFallback(){
  ctx.fillStyle='#1E3A5F';ctx.fillRect(0,0,canvas.width,canvas.height);
  drawPins(canvas.width,canvas.height);
}
if(!planUri){drawFallback();return;}
function renderWithPdfjs(pdfjsLib){
  var docSrc=planUri.startsWith('data:')?{data:atob(planUri.split(',')[1])}:{url:planUri,withCredentials:false};
  pdfjsLib.getDocument(docSrc).promise.then(function(doc){
    doc.getPage(1).then(function(page){
      var vp1=page.getViewport({scale:1});
      var scale=RENDER_W/vp1.width;
      var vp=page.getViewport({scale:scale});
      canvas.width=Math.round(vp.width);canvas.height=Math.round(vp.height);
      page.render({canvasContext:ctx,viewport:vp}).promise.then(function(){drawPins(canvas.width,canvas.height);});
    });
  }).catch(drawFallback);
}
var s=document.createElement('script');
s.type='module';
s.textContent="import * as pdfjsLib from 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/pdf.min.mjs'; pdfjsLib.GlobalWorkerOptions.workerSrc='https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/pdf.worker.min.mjs'; window.__btPdfjs=pdfjsLib; window.dispatchEvent(new Event('bt-pdfjs-ready'));";
window.addEventListener('bt-pdfjs-ready',function(){renderWithPdfjs(window.__btPdfjs);},{once:true});
s.onerror=drawFallback;
document.head.appendChild(s);
})();` : '';

  const planAnnotatedSection = (hasPins || hasPlan) ? `
<div class="sec">
  <div class="stitle">${escapeHtml(tOr(t, 'plansScreen.pdfReport.annotatedPlan', 'Annotated plan'))}${displayBuilding || displayLevel ? ` - ${escapeHtml([displayBuilding, displayLevel].filter(Boolean).join(' - '))}` : ''}</div>
  ${useStaticImg && staticImgSrc
    ? buildSvgPins(staticImgSrc)
    : `<canvas id="plan-canvas" width="${RENDER_W}" height="${Math.round(RENDER_W * 0.6)}" style="width:100%;height:auto;border-radius:8px;display:block;border:1px solid #e5e7eb;background:#1E3A5F"></canvas>`
  }
  <div class="leg">${escapeHtml(tOr(t, 'plansScreen.pdfReport.legend', 'Numbers match the issues in the table below.'))}</div>
</div>` : '';

  const safePlanName = escapeHtml(planName);
  const safeChantierName = escapeHtml(chantierName);
  const html = `<!DOCTYPE html>
<html lang="${locale.split('-')[0]}"><head><meta charset="UTF-8"><title>${escapeHtml(tOr(t, 'plansScreen.pdfReport.planTitle', 'Plan'))}: ${safePlanName}</title>
<style>*{box-sizing:border-box;margin:0;padding:0;}body{font-family:Arial,sans-serif;padding:28px;color:#111;background:#fff;}.hdr{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:20px;}.hdr-l h1{color:#003082;font-size:20px;margin-bottom:4px;}.hdr-l .meta{color:#666;font-size:12px;}.hdr-r{text-align:right;font-size:11px;color:#999;}.sec{margin-bottom:24px;}.leg{font-size:11px;color:#888;margin-top:6px;}table{width:100%;border-collapse:collapse;font-size:12px;}th{background:#003082;color:#fff;padding:8px 10px;text-align:left;font-size:11px;text-transform:uppercase;letter-spacing:0.5px;}td{padding:7px 10px;border-bottom:1px solid #f0f0f0;vertical-align:top;}tr:nth-child(even) td{background:#f8fafc;}.obs-row{page-break-inside:auto;}.stitle{font-size:13px;font-weight:700;color:#003082;text-transform:uppercase;letter-spacing:0.5px;margin-bottom:10px;border-bottom:2px solid #003082;padding-bottom:4px;}.footer{margin-top:28px;font-size:10px;color:#bbb;text-align:center;border-top:1px solid #eee;padding-top:12px;}@media print{body{padding:0;}@page{margin:16mm;}}</style>
</head><body>
<div class="hdr"><div class="hdr-l"><h1>${escapeHtml(tOr(t, 'plansScreen.pdfReport.planTitle', 'Plan'))}: ${safePlanName}</h1><div class="meta">${escapeHtml(tOr(t, 'plansScreen.pdfReport.project', 'Project'))}: <strong>${safeChantierName}</strong> &nbsp;&middot;&nbsp; ${escapeHtml(countLabel(t, 'plansScreen.pdfReport.reserveCount', reserves.length, 'issue', 'issues'))}</div>${planLocationHtml}</div>
<div class="hdr-r">${escapeHtml(tOr(t, 'plansScreen.pdfReport.exportedOn', 'Exported on {{date}}', { date: new Date().toLocaleDateString(locale) }))}<br>BuildTrack</div></div>
${planAnnotatedSection}
<div class="stitle">${escapeHtml(tOr(t, 'plansScreen.pdfReport.reserveList', 'Issue list'))}</div>
<table><thead><tr><th>#</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.observation', 'Observation'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.company', 'Company'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.building', 'Building'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.level', 'Level'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.status', 'Status'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.priority', 'Priority'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.deadline', 'Due date'))}</th></tr></thead>
<tbody>${rows || `<tr><td colspan="8" style="text-align:center;color:#999;padding:20px;">${escapeHtml(tOr(t, 'plansScreen.pdfReport.noReserveOnPlan', 'No issue on this plan'))}</td></tr>`}</tbody></table>
${photosBlock}
<div class="footer">BuildTrack - ${escapeHtml(tOr(t, 'plansScreen.pdfReport.tagline', 'Digital construction management'))} - ${new Date().toLocaleDateString(locale)}</div>
${fallbackCanvasScript ? `<script>${fallbackCanvasScript}<\/script>` : ''}
</body></html>`;

  if (!reportAllowed()) return;
  if (Platform.OS === 'web') {
    const win = window.open('', '_blank');
    if (win) {
      win.document.open(); win.document.write(html); win.document.close();
      if (action === 'print') {
        // Open the browser's print dialog so the user can save as PDF.
        setTimeout(() => { try { win.print(); } catch {} }, (!useStaticImg && isPdf) ? 2500 : 600);
      }
      // 'share' on web simply opens the document in a new tab.
    }
  } else {
    try {
      if (action === 'print') {
        // Native: open the OS print/save dialog (no share sheet).
        await printPDFHelper(html, buildPdfFilename('Plan', [planLevel, planName, planBuilding, chantierName, languageCode]));
      } else {
        // Native: open the OS share sheet (WhatsApp, Mail, Drive, etc.).
        await exportPDFHelper(html, buildPdfFilename('Plan', [planLevel, planName, planBuilding, chantierName, languageCode]));
      }
    } catch {
      Alert.alert(t?.('common.error') ?? 'Error', t?.('plansScreen.alerts.pdfFailed') ?? 'Unable to generate the PDF.');
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Global chantier report — all buildings × all plans for a selected company
// ─────────────────────────────────────────────────────────────────────────────
async function exportGlobalReport(
  reportAllowed: () => boolean,
  chantierName: string,
  chantierPlans: SitePlan[],
  filteredReserves: Reserve[],
  numberMap: ReadonlyMap<string, number>,
  companyFilter: string | null,
  companiesForColor: Array<{ name: string; color: string }>,
  action: 'share' | 'print' = 'share',
  onProgress?: (current: number, total: number, planName: string) => void,
  statusFilter: ReportSelection = null,
  preRenderedImages?: Map<string, string>,
  t?: TFunc,
  locale: string = 'fr-FR',
): Promise<void> {
  const STATUS_COLORS = RESERVE_STATUS_COLORS as Record<string, string>;
  const PRIORITY_COLORS = RESERVE_PRIORITY_COLORS as Record<string, string>;

  if (!reportAllowed()) return;
  const companyPalette = getPdfCompanyPalette(companiesForColor);

  // The dialog already applied the filters and manual selection. Use exactly the rows in the preview.
  if (!filteredReserves.length) return;

  // Photos are now compressed via loadPhotoAsDataUrlForPdf (800px / JPEG 0.55)
  // before being embedded → ~40–80 KB each instead of 500 KB–2 MB.
  // Target at most 150 compressed photos total (≈ 6–12 MB HTML, safe on all devices).
  //   1–50 reserves   → 3 photos each  (total ≤ 150)
  //   51–75 reserves  → 2 photos each  (total ≤ 150)
  //   76–150 reserves → 1 photo each   (total ≤ 150)
  //   151+ reserves   → 0 photos       (plan pin-overlay images still identify reserves)
  const MAX_TOTAL_PHOTOS = 150;
  const maxPhotosPerReserve = filteredReserves.length === 0
    ? 0
    : Math.min(3, Math.floor(MAX_TOTAL_PHOTOS / filteredReserves.length));

  // 2. Group reserves by planId — reserves with no planId are "orphans"
  const reservesByPlan = new Map<string, Reserve[]>();
  const orphanReserves: Reserve[] = [];
  const knownPlans = new Set(chantierPlans.map(plan => plan.id));
  for (const r of filteredReserves) {
    if (!r.planId || !knownPlans.has(r.planId)) {
      orphanReserves.push(r);
      continue;
    }
    if (!reservesByPlan.has(r.planId)) reservesByPlan.set(r.planId, []);
    reservesByPlan.get(r.planId)!.push(r);
  }

  // 3. Keep only plans that have at least one filtered reserve, then derive buildings
  const activePlanIds = new Set(reservesByPlan.keys());
  const plansWithReserves = chantierPlans.filter(p => activePlanIds.has(p.id));

  const buildingNames = Array.from(
    new Set(plansWithReserves.map(p => p.building ?? ''))
  ).sort((a, b) => {
    if (!a && !b) return 0;
    if (!a) return 1;
    if (!b) return -1;
    return a.localeCompare(b, 'fr');
  });

  // 4. Build one HTML section per building — skip buildings and plans with 0 reserves
  const totalPdfPlans = plansWithReserves.filter(
    p => isPlanPdf(p) && p.uri
  ).length;
  let processedPdfPlans = 0;
  const buildingSections: string[] = [];

  for (const building of buildingNames) {
    const buildingPlans = plansWithReserves.filter(p => (p.building ?? '') === building);
    const buildingLabel = building || tOr(t, 'plansUi.noBuilding', 'No building');
    let buildingReserveCount = 0;
    const planBlocks: string[] = [];

    for (const plan of buildingPlans) {
      const planReserves = reservesByPlan.get(plan.id) ?? [];

      // Skip plans with no reserves after filtering
      if (planReserves.length === 0) continue;

      buildingReserveCount += planReserves.length;

      // Build plan image HTML with SVG pin overlay (supports both image and PDF plans)
      const PIN_R_G = 10;
      const PIN_FONT_G = 9;
      const buildGlobalPlanImg = (imgDataUrl: string): string => {
        const pinsWithCoords = planReserves.filter(r => r.planX != null && r.planY != null);
        const circles = pinsWithCoords.map(r => {
          const color = getPdfReservePinColor(r, companyPalette);
          const n = numberMap.get(r.id) ?? '…';
          return (
            `<circle cx="${r.planX}%" cy="${r.planY}%" r="${PIN_R_G}" fill="${color}" stroke="rgba(255,255,255,0.85)" stroke-width="1.5"/>` +
            `<text x="${r.planX}%" y="${r.planY}%" text-anchor="middle" dominant-baseline="central" fill="#fff" font-size="${PIN_FONT_G}" font-weight="bold" font-family="Arial,sans-serif">${n}</text>`
          );
        }).join('');
        return (
          `<div class="plan-image-wrap"><div style="position:relative;width:100%">` +
          `<img src="${imgDataUrl}" style="width:100%;height:auto;display:block;border-radius:6px;border:1px solid #e2e8f0"/>` +
          (circles
            ? `<svg xmlns="http://www.w3.org/2000/svg" style="position:absolute;top:0;left:0;width:100%;height:100%;overflow:visible">${circles}</svg>`
            : '') +
          `</div></div>`
        );
      };

      if (!reportAllowed()) return;
      let planImgHtml = '';
      if (plan.uri) {
        // Use isPlanPdf() so plans without an explicit fileType (fileType===undefined,
        // which happens when the DB column is NULL for older records) are still handled.
        // Without this, both branches below would be skipped and no image would appear.
        const planIsPdf = isPlanPdf(plan);
        const planIsImage = !planIsPdf && plan.fileType !== 'dxf';
        const nativePreview = preRenderedImages?.get(plan.id);

        if (planIsImage) {
          if (nativePreview) {
            planImgHtml = buildGlobalPlanImg(nativePreview);
          } else try {
            const dataUrl = await loadFileAsDataUrl(plan.uri, 'image');
            if (dataUrl) {
              const annotatedDataUrl = Platform.OS === 'web' && (plan.annotations?.length ?? 0) > 0
                ? await preRenderPlanImageWithAnnotationsToDataUrl(dataUrl, 720, plan.annotations ?? [])
                : null;
              planImgHtml = buildGlobalPlanImg(annotatedDataUrl ?? dataUrl);
            }
          } catch (error) {
            // Never publish a report that silently drops visible annotations.
            if ((plan.annotations?.length ?? 0) > 0) throw error;
          }
        } else if (planIsPdf) {
          processedPdfPlans++;
          onProgress?.(processedPdfPlans, totalPdfPlans, plan.name);
          // On native: use pre-rendered JPEG captured from the hidden PdfPlanViewer.
          // On web: render the first PDF page via PDF.js (has DOM + canvas access).
          if (nativePreview) {
            planImgHtml = buildGlobalPlanImg(nativePreview);
          } else if (Platform.OS === 'web') {
            try {
              const pdfDataUrl = await loadFileAsDataUrl(plan.uri, 'pdf');
              if (pdfDataUrl) {
                const preRendered = await preRenderPdfPageToDataUrl(pdfDataUrl, 720, plan.annotations ?? []);
                if (preRendered) {
                  planImgHtml = buildGlobalPlanImg(preRendered);
                }
              }
            } catch (error) {
              // A raw PDF fallback cannot reproduce the annotation layer.
              if ((plan.annotations?.length ?? 0) > 0) throw error;
            }
          }
        }
      }

      // Keep gaps from the filters, without changing the pin drawing order.
      const MAX_PHOTOS_GLOBAL = maxPhotosPerReserve;
      const tableReserves = [...planReserves].sort((a, b) => (numberMap.get(a.id) ?? Infinity) - (numberMap.get(b.id) ?? Infinity));
      const rows = (await Promise.all(tableReserves.map(async r => {
        const n = numberMap.get(r.id) ?? '…';
        const color = getPdfReservePinColor(r, companyPalette);
        const statusColor = STATUS_COLORS[r.status] ?? '#6b7280';
        const priorityColor = PRIORITY_COLORS[r.priority] ?? '#6b7280';
        const companyLabel = renderPdfReserveCompanies(r, companyPalette);
        const rawPhotos = getReservePdfPhotos(r);
        const photosToShow = rawPhotos.slice(0, MAX_PHOTOS_GLOBAL);
        const resolvedSrcs = await Promise.all(photosToShow.map(p => loadPhotoAsDataUrlForPdf(p.uri)));
        const photoStack = buildReservePhotoStackHtml(
          photosToShow.map((p, idx) => ({ src: resolvedSrcs[idx] ?? p.uri, kind: p.kind, annotations: p.annotations })),
          {
            omittedNote: rawPhotos.length > photosToShow.length
              ? `+${rawPhotos.length - photosToShow.length} ${tOr(t, 'plansScreen.pdfReport.photos', 'Photos').toLowerCase()}`
              : null,
            resolvedLabel: tOr(t, 'plansScreen.pdfReport.resolvedPhoto', 'Resolved'),
          },
        );
        return `<tr class="obs-row">
          <td style="text-align:center;width:36px;"><span style="display:inline-flex;align-items:center;justify-content:center;width:22px;height:22px;border-radius:50%;background:${color};color:#fff;font-weight:700;font-size:11px;">${n}</span></td>
          <td style="min-width:150px;"><div style="font-weight:600;">${escapeHtml(r.title)}</div>${photoStack}</td>
          <td>${companyLabel}</td>
          <td>${escapeHtml(r.level || '-')}</td>
          <td><span style="color:${statusColor};font-weight:600;">${escapeHtml(reserveStatusLabelForPdf(r.status, t))}</span></td>
          <td><span style="color:${priorityColor};font-weight:600;">${escapeHtml(reservePriorityLabelForPdf(r.priority, t))}</span></td>
          <td>${escapeHtml(r.deadline || '-')}</td>
        </tr>`;
      }))).join('');

      const levelBadge = plan.level
        ? `<span style="font-size:11px;font-weight:600;background:#e2e8f0;color:#64748b;padding:2px 8px;border-radius:10px;margin-left:6px;">${plan.level}</span>`
        : '';

      planBlocks.push(`
        <div class="plan-section">
          <div class="plan-header">${escapeHtml(plan.name)}${levelBadge}<span style="margin-left:auto;font-size:11px;color:#94a3b8;">${escapeHtml(countLabel(t, 'plansScreen.pdfReport.reserveCount', planReserves.length, 'issue', 'issues'))}</span></div>
          ${planImgHtml}
          <table><thead><tr><th>#</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.observation', 'Observation'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.company', 'Company'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.level', 'Level'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.status', 'Status'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.priority', 'Priority'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.deadline', 'Due date'))}</th></tr></thead><tbody>${rows}</tbody></table>
        </div>`);
    }

    // Skip buildings where all plans ended up empty after filtering
    if (buildingReserveCount === 0) continue;

    buildingSections.push(`
      <div class="building-section">
        <div class="building-header">
          <span style="font-size:22px;">🏗️</span>
          ${buildingLabel}
          <span class="building-reserve-count">${escapeHtml(tOr(t, 'plansUi.buildingReserveCount', 'issues', { count: buildingReserveCount }))}</span>
        </div>
        ${planBlocks.join('')}
      </div>`);
  }

  // 4b. "Réserves hors plan" section — reserves not placed on any plan
  let orphanSectionHtml = '';
  if (orphanReserves.length > 0) {
    const MAX_PHOTOS_ORPHAN = maxPhotosPerReserve;
    const orphanRows = (await Promise.all(orphanReserves.map(async r => {
      const statusColor = STATUS_COLORS[r.status] ?? '#6b7280';
      const priorityColor = PRIORITY_COLORS[r.priority] ?? '#6b7280';
      const companyLabel = renderPdfReserveCompanies(r, companyPalette);
      const rawPhotos = getReservePdfPhotos(r);
      const photosToShow = rawPhotos.slice(0, MAX_PHOTOS_ORPHAN);
      const resolvedSrcs = await Promise.all(photosToShow.map(p => loadPhotoAsDataUrlForPdf(p.uri)));
      const photoStack = buildReservePhotoStackHtml(
        photosToShow.map((p, idx) => ({ src: resolvedSrcs[idx] ?? p.uri, kind: p.kind, annotations: p.annotations })),
        {
          omittedNote: rawPhotos.length > photosToShow.length
            ? `+${rawPhotos.length - photosToShow.length} ${tOr(t, 'plansScreen.pdfReport.photos', 'Photos').toLowerCase()}`
            : null,
          resolvedLabel: tOr(t, 'plansScreen.pdfReport.resolvedPhoto', 'Resolved'),
        },
      );
      return `<tr class="obs-row">
        <td style="text-align:center;font-weight:700;">${escapeHtml(r.id)}</td>
        <td style="min-width:150px;"><div style="font-weight:600;">${escapeHtml(r.title)}</div>${photoStack}</td>
        <td>${companyLabel}</td>
        <td>${escapeHtml(r.building || '-')}</td>
        <td>${escapeHtml(r.level || '-')}</td>
        <td><span style="color:${statusColor};font-weight:600;">${escapeHtml(reserveStatusLabelForPdf(r.status, t))}</span></td>
        <td><span style="color:${priorityColor};font-weight:600;">${escapeHtml(reservePriorityLabelForPdf(r.priority, t))}</span></td>
        <td>${escapeHtml(r.deadline || '-')}</td>
      </tr>`;
    }))).join('');
    orphanSectionHtml = `
      <div class="building-section">
        <div class="building-header" style="background:linear-gradient(135deg,#475569 0%,#64748b 100%);">
          <span style="font-size:22px;">📍</span>
          ${escapeHtml(tOr(t, 'plansScreen.pdfReport.orphanTitle', 'Issues without plan'))}
          <span class="building-reserve-count">${escapeHtml(countLabel(t, 'plansScreen.pdfReport.orphanCount', orphanReserves.length, 'issue without location', 'issues without location'))}</span>
        </div>
        <div class="plan-section" style="border-radius:0 0 8px 8px;">
          <div class="plan-header" style="color:#64748b;font-style:italic;">${escapeHtml(tOr(t, 'plansScreen.pdfReport.orphanHint', 'These issues are not positioned on a plan'))}</div>
          <table><thead><tr><th>#</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.observation', 'Observation'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.company', 'Company'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.building', 'Building'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.level', 'Level'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.status', 'Status'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.priority', 'Priority'))}</th><th>${escapeHtml(tOr(t, 'reservesScreen.report.deadline', 'Due date'))}</th></tr></thead><tbody>${orphanRows}</tbody></table>
        </div>
      </div>`;
  }

  // 5. Summary table grouped by status
  const totalReserves = filteredReserves.length;
  const byStatus = new Map<string, Reserve[]>();
  for (const r of filteredReserves) {
    if (!byStatus.has(r.status)) byStatus.set(r.status, []);
    byStatus.get(r.status)!.push(r);
  }
  const statusOrder = ['open', 'in_progress', 'waiting', 'verification', 'closed'];
  const summaryRows = statusOrder.map(s => {
    const rs = byStatus.get(s) ?? [];
    if (rs.length === 0) return '';
    const color = STATUS_COLORS[s] ?? '#6b7280';
    const pct = totalReserves > 0 ? Math.round((rs.length / totalReserves) * 100) : 0;
    return `<tr>
      <td><span style="color:${color};font-weight:600;">${escapeHtml(reserveStatusLabelForPdf(s, t))}</span></td>
      <td style="text-align:right;font-weight:700;">${rs.length}</td>
      <td style="text-align:right;color:#94a3b8;">${pct}%</td>
      <td><div style="background:#e2e8f0;border-radius:4px;height:8px;width:100%;overflow:hidden;"><div style="background:${color};height:8px;width:${pct}%;border-radius:4px;"></div></div></td>
    </tr>`;
  }).join('');

  const dateStr = new Date().toLocaleDateString(locale, { day: '2-digit', month: 'long', year: 'numeric' });
  const companyLabel = companyFilter ?? tOr(t, 'plansScreen.pdf.allCompanies', 'All companies');
  const statusLabel = statusFilter === null
    ? null
    : Array.from(statusFilter).map(s => reserveStatusLabelForPdf(s, t)).join(', ');
  // Cover stats: only count buildings/plans that actually contain reserves
  // buildingSections is already populated (only sections with reserves were pushed)
  const totalBuildings = buildingSections.length;
  const totalPlans = plansWithReserves.filter(p => (reservesByPlan.get(p.id) ?? []).length > 0).length;
  const totalOrphans = orphanReserves.length;

  const html = `<!DOCTYPE html>
<html lang="${locale.split('-')[0]}">
<head><meta charset="UTF-8"/>
<title>${escapeHtml(tOr(t, 'plansScreen.pdfReport.globalTitle', 'Issues report'))} - ${escapeHtml(chantierName)}</title>
<style>
*{box-sizing:border-box;margin:0;padding:0;font-family:Arial,Helvetica,sans-serif;}
body{background:#fff;color:#1a1a2e;}
.cover-page{display:flex;flex-direction:column;align-items:center;justify-content:center;min-height:90vh;padding:60px 40px;text-align:center;page-break-after:always;break-after:page;}
.cover-logo{font-size:64px;margin-bottom:32px;}
.cover-title{font-size:36px;font-weight:800;color:#1E3A5F;margin-bottom:16px;letter-spacing:-0.5px;}
.cover-chantier{font-size:22px;font-weight:600;color:#334155;margin-bottom:12px;}
.cover-company{font-size:15px;color:#64748b;background:#f1f5f9;padding:7px 22px;border-radius:20px;display:inline-block;}
.cover-divider{width:80px;height:4px;background:#1E3A5F;margin:28px auto;border-radius:2px;}
.cover-stats{display:flex;gap:48px;justify-content:center;margin-top:36px;}
.stat-block{text-align:center;}
.stat-num{display:block;font-size:42px;font-weight:800;color:#1E3A5F;line-height:1;}
.stat-lbl{font-size:11px;color:#64748b;text-transform:uppercase;letter-spacing:1.2px;margin-top:5px;display:block;}
.cover-date{font-size:12px;color:#94a3b8;margin-top:52px;}
.building-section{page-break-before:always;break-before:page;padding-bottom:4px;}
.building-header{background:linear-gradient(135deg,#1E3A5F 0%,#2d5282 100%);color:#fff;padding:18px 24px;font-size:20px;font-weight:700;border-radius:8px 8px 0 0;display:flex;align-items:center;gap:12px;}
.building-reserve-count{font-size:13px;font-weight:400;opacity:0.65;margin-left:auto;}
.plan-section{border:1px solid #e2e8f0;border-top:none;background:#fafafa;}
.plan-section:last-child{border-radius:0 0 8px 8px;}
.plan-header{background:#f1f5f9;padding:10px 18px;font-size:13px;font-weight:600;color:#475569;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;gap:6px;}
.plan-image-wrap{padding:12px 16px;background:#fff;border-bottom:1px solid #e2e8f0;}
.plan-no-image{padding:12px 16px;text-align:center;color:#94a3b8;font-size:12px;background:#fff;border-bottom:1px solid #e2e8f0;}
.no-reserves{padding:14px 16px;text-align:center;color:#b0b8c8;font-size:12px;}
table{width:100%;border-collapse:collapse;font-size:12px;}
thead th{background:#f8fafc;color:#475569;font-weight:600;text-align:left;padding:8px 10px;border-bottom:2px solid #e2e8f0;font-size:11px;text-transform:uppercase;letter-spacing:0.4px;}
tbody tr{border-bottom:1px solid #f1f5f9;}
tbody td{padding:7px 10px;vertical-align:top;}
.obs-row{page-break-inside:auto;}
.summary-section{page-break-before:always;break-before:page;padding:36px 28px;}
.summary-title{font-size:22px;font-weight:700;color:#1E3A5F;margin-bottom:24px;padding-bottom:12px;border-bottom:2px solid #e2e8f0;}
.summary-table thead th{font-size:11px;}
.summary-table tbody td{font-size:13px;padding:10px;}
.footer{margin-top:28px;font-size:10px;color:#bbb;text-align:center;border-top:1px solid #eee;padding-top:12px;}
@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact;}@page{margin:14mm;}}
</style>
</head>
<body>
<div class="cover-page">
  <div class="cover-logo">📋</div>
  <div class="cover-title">${escapeHtml(tOr(t, 'plansScreen.pdfReport.globalTitle', 'Issues report'))}</div>
  <div class="cover-chantier">${escapeHtml(chantierName)}</div>
  <div class="cover-divider"></div>
  <div class="cover-company">🏢 ${renderPdfCompanyLabel(companyLabel, companyPalette)}</div>
  ${statusLabel ? `<div style="font-size:13px;color:#1E3A5F;background:#e8f0fe;padding:5px 18px;border-radius:16px;display:inline-block;margin-top:8px;">${escapeHtml(tOr(t, 'plansScreen.pdfReport.statuses', 'Statuses'))}: ${escapeHtml(statusLabel)}</div>` : ''}
  <div class="cover-stats">
    <div class="stat-block"><span class="stat-num">${totalReserves}</span><span class="stat-lbl">${escapeHtml(tOr(t, 'plansScreen.pdfReport.reservesStat', 'issues'))}</span></div>
    <div class="stat-block"><span class="stat-num">${totalBuildings}</span><span class="stat-lbl">${escapeHtml(tOr(t, 'plansScreen.pdfReport.buildingsStat', 'buildings'))}</span></div>
    <div class="stat-block"><span class="stat-num">${totalPlans}</span><span class="stat-lbl">${escapeHtml(tOr(t, 'plansScreen.pdfReport.plansStat', 'plans'))}</span></div>
    ${totalOrphans > 0 ? `<div class="stat-block"><span class="stat-num" style="color:#64748b;">${totalOrphans}</span><span class="stat-lbl">${escapeHtml(tOr(t, 'plansScreen.pdfReport.offPlanStat', 'off plan'))}</span></div>` : ''}
  </div>
  <div class="cover-date">${escapeHtml(tOr(t, 'reservesScreen.report.generatedOn', 'Generated on {{date}}', { date: dateStr }))} - BuildTrack</div>
</div>
${buildingSections.join('\n')}
${orphanSectionHtml}
<div class="summary-section">
  <div class="summary-title">${escapeHtml(tOr(t, 'plansScreen.pdfReport.summaryTitle', 'Summary table'))}</div>
  <table class="summary-table">
    <thead><tr><th>${escapeHtml(tOr(t, 'reservesScreen.report.status', 'Status'))}</th><th style="text-align:right;">${escapeHtml(tOr(t, 'plansScreen.pdfReport.count', 'Count'))}</th><th style="text-align:right;">%</th><th>${escapeHtml(tOr(t, 'plansScreen.pdfReport.distribution', 'Distribution'))}</th></tr></thead>
    <tbody>${summaryRows || `<tr><td colspan="4" style="text-align:center;color:#94a3b8;padding:20px;">${escapeHtml(tOr(t, 'reservesScreen.empty.noReserve', 'No issue'))}</td></tr>`}</tbody>
  </table>
  <div class="footer">BuildTrack - ${escapeHtml(tOr(t, 'plansScreen.pdfReport.tagline', 'Digital construction management'))} - ${dateStr}</div>
</div>
</body>
</html>`;

  if (!reportAllowed()) return;
  if (Platform.OS === 'web') {
    const win = window.open('', '_blank');
    if (win) {
      win.document.open(); win.document.write(html); win.document.close();
      if (action === 'print') {
        setTimeout(() => { try { win.print(); } catch {} }, 800);
      }
    }
  } else {
    if (action === 'print') {
      await printPDFHelper(html, buildPdfFilename('Rapport_Plans', [chantierName, locale.split('-')[0].toUpperCase()]));
    } else {
      await exportPDFHelper(html, buildPdfFilename('Rapport_Plans', [chantierName, locale.split('-')[0].toUpperCase()]));
    }
  }
}

// Messages, badges and other unrelated updates to AppContext can arrive in
// bursts during sync. Keep the mounted canvas and its controls out of that path.
function usePlanInputs() {
  const { isOnline } = useNetwork();
  const {
    reserves, companies, sitePlans, photos, activeChantierId, activeChantier, isLoading,
    addSitePlan, updateSitePlan, deleteSitePlan, addSitePlanVersion, migrateReservesToPlan,
    updateReserveStatus, updateReserveFields,
  } = useApp();
  return {
    isOnline, reserves, companies, sitePlans, photos, activeChantierId, activeChantier, isLoading,
    addSitePlan, updateSitePlan, deleteSitePlan, addSitePlanVersion, migrateReservesToPlan,
    updateReserveStatus, updateReserveFields,
  };
}

export default function PlansScreen() {
  const inputs = usePlanInputs();
  return <PlansContent {...inputs} />;
}

const PlansContent = React.memo(function PlansContent({
  isOnline, reserves, companies, sitePlans, photos, activeChantierId, activeChantier, isLoading,
  addSitePlan, updateSitePlan, deleteSitePlan, addSitePlanVersion, migrateReservesToPlan,
  updateReserveStatus, updateReserveFields,
}: ReturnType<typeof usePlanInputs>) {
  const { t, i18n } = useTranslation();
  const copy = planCopy(i18n.resolvedLanguage ?? i18n.language ?? 'fr');
  const { effectiveLanguage, exportLanguage, setExportLanguage } = useLanguage();
  const exportT = useMemo(() => getExportTranslator(exportLanguage) as unknown as TFunc, [exportLanguage]);
  const pdfLocale = useMemo(() => localeForExportLanguage(exportLanguage), [exportLanguage]);
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const {
    focusPlanId: focusPlanIdParam,
    focusReserveId: focusReserveIdParam,
    focusPlanRequest: focusPlanRequestParam,
    placeReserveId: placeReserveIdParam,
    placePlanId: placePlanIdParam,
    placeNonce: placeNonceParam,
    createReserve,
  } = useLocalSearchParams<{ focusPlanId?: string; focusReserveId?: string; focusPlanRequest?: string; placeReserveId?: string; placePlanId?: string; placeNonce?: string; createReserve?: string }>();
  const { permissions, user, isSessionValidationPending } = useAuth();
  const planSqlBlocked = useNativePlanWriteScopeV3(user);
  const inspectionOwner = useInspectionOwner();
  const inspection = useRef<InspectionHandle>(null);
  const canMovePins: boolean = Object.prototype.hasOwnProperty.call(permissions, 'canMovePins')
    ? (permissions as any).canMovePins
    : true;
  const { width: screenWidth, height: screenHeight, fontScale } = useWindowDimensions();
  const [availableWidth, setAvailableWidth] = useState(screenWidth - insets.left - insets.right);
  const [availableHeight, setAvailableHeight] = useState(screenHeight);
  const planLayout = planToolbarLayout(availableWidth, availableHeight - insets.top, fontScale,
    TABLET_RESERVE_PANEL_W, 260);
  const isTablet = planLayout.tablet;
  const topPad = insets.top;
  const commonPlanText = useCallback(
    (count: number) => t(count === 1 ? 'plansUi.plan_one' : 'plansUi.plan_other', { count }),
    [t]
  );
  const commonReserveText = useCallback(
    (count: number) => t(count === 1 ? 'plansUi.reserves_one' : 'plansUi.reserves_other', { count }),
    [t]
  );
  const getStatusLabel = useCallback(
    (status: string) => t(`reserveLabels.status.${status}`, { defaultValue: RESERVE_STATUS_LABELS[status as ReserveStatus] ?? status }),
    [t]
  );

  const chantierPlans = useMemo(
    () => sitePlans.filter(p => p.chantierId === activeChantierId && !p.deletedAt),
    [sitePlans, activeChantierId]
  );
  const [activePlanId, setActivePlanId] = useState<string | null>(null);
  const [selectedBuilding, setSelectedBuilding] = useState<string>('all');
  const [selectedLevel, setSelectedLevel] = useState<string>('all');
  const [selected, setSelected] = useState<Reserve | null>(null);
  // ── Mode « placement de pastille » ──────────────────────────────────────────
  // Réserve existante SANS pin en cours de localisation : l'utilisateur touche
  // le plan pour poser une pastille provisoire, la déplace en re-touchant,
  // puis valide (updateReserveFields) ou annule. Déclenché par la puce « Plan »
  // des cartes de réserves (params placeReserveId/placePlanId) ou par le bouton
  // « Épingler sur ce plan » de la fiche réserve.
  const [placementReserveId, setPlacementReserveId] = useState<string | null>(null);
  // La position provisoire mémorise AUSSI le plan sur lequel elle a été posée :
  // si le plan affiché change (chips bâtiment/niveau, deep-link…), la pastille
  // provisoire ne doit ni se téléporter ni être validable sur le mauvais plan.
  const [placementDraft, setPlacementDraft] = useState<{ x: number; y: number; planId: string } | null>(null);
  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [companyFilter, setCompanyFilter] = useState<string>('all');
  const [levelFilter, setLevelFilter] = useState<string>('all');
  const [importing, setImporting] = useState(false);
  const [filtersDraft, setFiltersDraft] = useState<PlanFilters | null>(null);
  const showFilters = filtersDraft !== null;
  const [pickerOpen, setPickerOpen] = useState(false);
  // A background sync must not change the reader's navigation callback.
  const leavePlanPicker = useCallback(() => setPickerOpen(false), []);
  const [showPlanActions, setShowPlanActions] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  const placingNew = placementReserveId === DRAFT_PIN_ID;
  const [dxfData, setDxfData] = useState<Record<string, DxfParseResult>>({});
  const [visibleLayers, setVisibleLayers] = useState<Record<string, string[]>>({});
  const [showQRModal, setShowQRModal] = useState<{ x: number; y: number } | null>(null);
  const [displayScale, setDisplayScale] = useState(1);
  const [newPlanModal, setNewPlanModal] = useState<{
    visible: boolean; name: string; building: string; level: string;
    buildingId?: string; levelId?: string;
    uri?: string; size?: string; fileType?: 'pdf' | 'image' | 'dxf'; uploading?: boolean;
  }>({ visible: false, name: '', building: '', level: '' });
  const [kbHeight, setKbHeight] = useState(0);
  const [showVersionHistory, setShowVersionHistory] = useState(false);
  const [revisionModal, setRevisionModal] = useState<{ visible: boolean; code: string; note: string }>({ visible: false, code: '', note: '' });
  const [highlightedReserveId, setHighlightedReserveId] = useState<string | null>(null);
  const [panelView, setPanelView] = useState<'list' | 'detail'>('list');
  const [pdfZoomPct, setPdfZoomPct] = useState<number>(100);
  const [fullscreen, setFullscreen] = useState(false);
  const [hintSeen, setHintSeen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [planDimensions, setPlanDimensions] = useState({ width: 320, height: 240 });
  const [pinSizeScale, setPinSizeScale] = useState(1.0);

  // PDF export modal state
  const [pdfModalVisible, setPdfModalVisible] = useState(false);
  const submittingReport = useRef(false);
  const reportSelection = useRef<ReportSnapshot | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false);
  const [globalReportProgress, setGlobalReportProgress] = useState<{ current: number; total: number; planName: string } | null>(null);
  const [pinSizes, setPinSizes] = useState<Record<string, number>>({});
  const [focusedPinId, setFocusedPinId] = useState<string | null>(null);
  const [draggingPinId, setDraggingPinId] = useState<string | null>(null);
  const draggingAnimX = useRef(new Animated.Value(0)).current;
  const draggingAnimY = useRef(new Animated.Value(0)).current;
  const draggingAnimSzHalf = useRef(12);
  const draggingFirstMoveRef = useRef(false);
  const [dxfLoading, setDxfLoading] = useState(false);
  const [buildingPickerOpen, setBuildingPickerOpen] = useState(false);
  const [buildingRailQuery, setBuildingRailQuery] = useState('');
  const [recentBuildingsByChantier, setRecentBuildingsByChantier] = useState<Record<string, string[]>>({});
  const [levelPickerOpen, setLevelPickerOpen] = useState(false);
  const [recentLevelsByBuilding, setRecentLevelsByBuilding] = useState<Record<string, string[]>>({});
  // Mémorise la dernière famille de bâtiments choisie dans le picker, par chantier.
  // Permet de retomber directement sur la bonne catégorie à la réouverture.
  const [recentFamilyByChantier, setRecentFamilyByChantier] = useState<Record<string, string>>({});

  const pdfViewerRef = useRef<PdfPlanViewerHandle>(null);
  const reserveListRef = useRef<FlatList<Reserve> | null>(null);

  // Hidden PDF viewer for pre-rendering plan images in the global report on native.
  // On web, preRenderPdfPageToDataUrl() handles this directly.
  const preRenderRef = useRef<PdfPlanViewerHandle>(null);
  const [preRenderState, setPreRenderState] = useState<{ uri: string; planId: string; isImagePlan: boolean } | null>(null);
  const preRenderReadyRef = useRef<(() => void) | null>(null);

  const onPreRenderReady = useCallback(() => {
    preRenderReadyRef.current?.();
    preRenderReadyRef.current = null;
  }, []);

  const capturePreRenderPlan = useCallback(
    (planUri: string, planId: string, isImagePlan = false): Promise<string | null> => {
      if (Platform.OS === 'web') return Promise.resolve(null);
      return new Promise<string | null>((resolve) => {
        const done = (dataUrl: string | null) => {
          preRenderReadyRef.current = null;
          setPreRenderState(null);
          resolve(dataUrl);
        };
        const timeout = setTimeout(() => done(null), 30000);
        preRenderReadyRef.current = async () => {
          clearTimeout(timeout);
          try {
            const dataUrl = await preRenderRef.current?.captureImageDataUrl() ?? null;
            done(dataUrl);
          } catch {
            done(null);
          }
        };
        setPreRenderState({ uri: planUri, planId, isImagePlan });
      });
    },
    []
  );

  // Declared early so it can be used as a proper dependency in the effect below.
  // (Babel transpiles const→var; declaring after the useEffect would leave the
  //  deps array capturing `undefined` at evaluation time.)
  const chantierHierarchyBuildingsEarly = useMemo(
    () => activeChantier?.buildings ?? [],
    [activeChantier]
  );

  // Ref used by the unified chantier/building effect below
  const prevChantierIdRef = useRef<string | null | undefined>(undefined);
  const hasAutoSelectedBuildingRef = useRef(false);

  // Last view persistence (selected plan / building / level per chantier)
  const [lastViewByChantier, setLastViewByChantier] = useState<Record<string, PlansLastView>>({});
  const lastViewLoadedRef = useRef(false);
  const [lastViewHydrated, setLastViewHydrated] = useState(false);

  useEffect(() => {
    AsyncStorage.getItem(HINT_KEY).then(v => { if (v === '1') setHintSeen(true); });
    AsyncStorage.getItem(PIN_SIZE_KEY).then(v => { if (v) { const n = parseFloat(v); if (!isNaN(n)) setPinSizeScale(n); } });
    AsyncStorage.getItem(PIN_SIZES_KEY).then(v => { if (v) { try { setPinSizes(JSON.parse(v)); } catch {} } });
    AsyncStorage.getItem(RECENT_BUILDINGS_KEY).then(v => {
      if (v) { try { setRecentBuildingsByChantier(JSON.parse(v)); } catch {} }
    });
    AsyncStorage.getItem(RECENT_LEVELS_KEY).then(v => {
      if (v) { try { setRecentLevelsByBuilding(JSON.parse(v)); } catch {} }
    });
    AsyncStorage.getItem(RECENT_FAMILY_KEY).then(v => {
      if (v) { try { setRecentFamilyByChantier(JSON.parse(v)); } catch {} }
    });
    AsyncStorage.getItem(LAST_VIEW_KEY).then(v => {
      let parsed: Record<string, PlansLastView> = {};
      if (v) { try { parsed = JSON.parse(v); } catch {} }
      lastViewLoadedRef.current = true;
      setLastViewByChantier(parsed);
      setLastViewHydrated(true);
    }).catch(() => {
      lastViewLoadedRef.current = true;
      setLastViewHydrated(true);
    });
  }, []);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, e => setKbHeight(e.endCoordinates.height));
    const hideSub = Keyboard.addListener(hideEvent, () => setKbHeight(0));
    return () => { showSub.remove(); hideSub.remove(); };
  }, []);

  // Unified effect: resets/restores state on chantier change AND auto-selects
  // the first building as soon as hierarchy data is available.
  // On cold start (or when re-visiting a chantier), restore the previously
  // selected plan / building / level from persisted storage.
  useEffect(() => {
    if (!lastViewHydrated) return; // wait for persisted view to load
    const isNewChantier = prevChantierIdRef.current !== activeChantierId;
    prevChantierIdRef.current = activeChantierId ?? null;
    const saved = activeChantierId ? lastViewByChantier[activeChantierId] : null;

    if (isNewChantier) {
      setPlacementReserveId(null);
      setPlacementDraft(null);
      setFiltersDraft(null);
      setPickerOpen(false);
      setShowPlanActions(false);
      hasAutoSelectedBuildingRef.current = false;
      setStatusFilter('all');
      setCompanyFilter('all');
      setLevelFilter('all');
      if (saved) {
        // Restore previous plan / building / level for this chantier
        setActivePlanId(saved.planId ?? null);
        setSelectedBuilding(saved.buildingId ?? 'all');
        setSelectedLevel(saved.levelId ?? 'all');
        // Don't auto-override the restored building selection
        hasAutoSelectedBuildingRef.current = true;
      } else {
        setActivePlanId(null);
        setSelectedBuilding('all');
        setSelectedLevel('all');
      }
    }

    // Auto-select the first building once hierarchy data is available.
    // Only runs for first-time chantier visits (no saved view).
    if (!hasAutoSelectedBuildingRef.current && chantierHierarchyBuildingsEarly.length > 0) {
      hasAutoSelectedBuildingRef.current = true;
      setSelectedBuilding(chantierHierarchyBuildingsEarly[0].id);
    }
  }, [activeChantierId, chantierHierarchyBuildingsEarly, lastViewHydrated, lastViewByChantier]);

  // Persist the current view (plan / building / level) for the active chantier
  // so a cold restart returns the user to where they were.
  useEffect(() => {
    if (!activeChantierId || !lastViewLoadedRef.current) return;
    // Don't save until after the initial restore for this chantier has run
    if (prevChantierIdRef.current !== activeChantierId) return;
    const cur = lastViewByChantier[activeChantierId];
    if (
      cur
      && cur.planId === activePlanId
      && cur.buildingId === selectedBuilding
      && cur.levelId === selectedLevel
    ) {
      return; // unchanged
    }
    const next: Record<string, PlansLastView> = {
      ...lastViewByChantier,
      [activeChantierId]: {
        planId: activePlanId,
        buildingId: selectedBuilding,
        levelId: selectedLevel,
      },
    };
    setLastViewByChantier(next);
    AsyncStorage.setItem(LAST_VIEW_KEY, JSON.stringify(next)).catch(() => {});
  }, [activePlanId, selectedBuilding, selectedLevel, activeChantierId, lastViewByChantier]);

  function dismissHint() {
    setHintSeen(true);
    AsyncStorage.setItem(HINT_KEY, '1');
  }

  function changePinSize(delta: number) {
    // Use ref to always read the latest focusedPinId — avoids stale closure when called immediately after long-press
    const pinId = focusedPinIdRef.current;
    if (pinId) {
      setPinSizes(prev => {
        const current = prev[pinId] ?? 1.0;
        const next = Math.min(3.0, Math.max(0.25, parseFloat((current + delta).toFixed(2))));
        const updated = { ...prev, [pinId]: next };
        AsyncStorage.setItem(PIN_SIZES_KEY, JSON.stringify(updated));
        return updated;
      });
      if (focusedPinTimerRef.current) clearTimeout(focusedPinTimerRef.current);
      focusedPinTimerRef.current = setTimeout(() => setFocusedPinIdRef.current(null), 5000);
    } else {
      setPinSizeScale(prev => {
        const next = Math.min(2.5, Math.max(0.25, parseFloat((prev + delta).toFixed(2))));
        AsyncStorage.setItem(PIN_SIZE_KEY, String(next));
        return next;
      });
    }
  }

  function getPinDisplaySize(id: string, base: number): number {
    const individualScale = pinSizes[id] ?? 1.0;
    const zoom = Math.max(displayScale, 1);
    const densityScale = getPlanPinDensityScale(pinNumberMap.size);
    const desiredScreenSize = base * individualScale * densityScale;
    const minScreenSize = isTablet ? 5 : 4;
    return parseFloat((Math.max(minScreenSize, desiredScreenSize) / zoom).toFixed(2));
  }

  function getPinLabelSize(size: number): number {
    const zoom = Math.max(displayScale, 1);
    const screenSize = size * zoom;
    const targetScreenSize = Math.max(5, Math.min(isTablet ? 10 : 9, Math.round(screenSize * 0.48)));
    return Math.max(1, parseFloat((targetScreenSize / zoom).toFixed(2)));
  }

  function getClusterDisplaySize(base: number): number {
    const zoom = Math.max(displayScale, 1);
    const densityScale = getPlanPinDensityScale(pinNumberMap.size);
    const desiredScreenSize = base * densityScale * 0.95;
    const minScreenSize = isTablet ? 7 : 6;
    return parseFloat((Math.max(minScreenSize, desiredScreenSize) / zoom).toFixed(2));
  }

  const buildings = useMemo(() => {
    const b = Array.from(new Set(chantierPlans.map(p => p.building).filter(Boolean))) as string[];
    return b.sort();
  }, [chantierPlans]);

  // Alias to the early declaration — all downstream code uses this name.
  const chantierHierarchyBuildings = chantierHierarchyBuildingsEarly;

  // Renvoie le dernier niveau visité pour ce bâtiment s'il existe encore
  // dans la hiérarchie. Sinon, retombe sur 'all'. On utilise la 1ère entrée
  // de `recentLevelsByBuilding` qui est toujours le plus récent (cf. effet
  // qui maintient cette liste).
  const pickInitialLevelForBuilding = (buildingId: string): string => {
    const building = chantierHierarchyBuildings.find(b => b.id === buildingId);
    if (!building || !building.levels?.length) return 'all';
    const recents = recentLevelsByBuilding[buildingId];
    if (!recents?.length) return 'all';
    const lastVisited = recents[0];
    if (building.levels.some(l => l.id === lastVisited)) return lastVisited;
    return 'all';
  };

  const orphanPlans = useMemo(
    () => chantierPlans.filter(p => !p.buildingId && !p.building),
    [chantierPlans]
  );
  const hasOrphanPlans = orphanPlans.length > 0;

  const showBuildingChips = chantierHierarchyBuildings.length > 1 || hasOrphanPlans;
  const useHybridPicker = chantierHierarchyBuildings.length >= HYBRID_PICKER_THRESHOLD;
  const showBuildingRail = showBuildingChips && useHybridPicker && planLayout.rail && !fullscreen && !placementReserveId;

  const handleSelectAllBuildings = () => {
    setSelectedBuilding('all');
    setSelectedLevel('all');
    setActivePlanId(null);
  };

  const handleSelectBuilding = (id: string) => {
    setSelectedBuilding(id);
    setSelectedLevel(pickInitialLevelForBuilding(id));
    setActivePlanId(null);
  };

  const handleSelectOrphanPlans = () => {
    setSelectedBuilding('__none__');
    setSelectedLevel('all');
    setActivePlanId(null);
  };

  const isSousTraitant = user?.role === 'sous_traitant';
  const sousTraitantCompanyName = isSousTraitant && user?.companyId
    ? companies.find(c => c.id === user.companyId)?.name ?? null
    : null;

  // Exports include closed rows even when the map hides their pins.
  const chantierReserves = useMemo(
    () => (activeChantierId && (!isSousTraitant || sousTraitantCompanyName)
      ? reserves.filter(r => r.chantierId === activeChantierId && !r.archivedAt && !r.deletedAt
          && (!sousTraitantCompanyName || getReserveCompanyNames(r).some(name =>
            normalizeCompanyName(name) === normalizeCompanyName(sousTraitantCompanyName))))
      : []),
    [reserves, activeChantierId, isSousTraitant, sousTraitantCompanyName],
  );

  // The chooser uses the same authorized rows as this project, excluding closed issues.
  const reserveCountByPlanId = useMemo(() => countOpenByPlan(chantierReserves), [chantierReserves]);

  const openIssues = useMemo(
    () => chantierReserves.filter(r => r.kind !== 'observation' && r.status !== 'closed'),
    [chantierReserves],
  );

  const buildingCounters = useMemo(() => {
    const planById = new Map<string, number>();
    const planByName = new Map<string, number>();
    const reserveById = new Map<string, number>();
    const reserveByName = new Map<string, number>();

    chantierPlans.forEach(plan => {
      if (plan.buildingId) {
        planById.set(plan.buildingId, (planById.get(plan.buildingId) ?? 0) + 1);
      } else if (plan.building) {
        planByName.set(plan.building, (planByName.get(plan.building) ?? 0) + 1);
      }
    });

    openIssues.forEach(reserve => {
      if (reserve.buildingId) {
        reserveById.set(reserve.buildingId, (reserveById.get(reserve.buildingId) ?? 0) + 1);
      } else if (reserve.building) {
        reserveByName.set(reserve.building, (reserveByName.get(reserve.building) ?? 0) + 1);
      }
    });

    return { planById, planByName, reserveById, reserveByName };
  }, [chantierPlans, openIssues]);

  const buildingItems = useMemo<BuildingItem[]>(() => {
    return chantierHierarchyBuildings.map(b => {
      const planCount = (buildingCounters.planById.get(b.id) ?? 0) + (buildingCounters.planByName.get(b.name) ?? 0);
      const reserveCount = (buildingCounters.reserveById.get(b.id) ?? 0) + (buildingCounters.reserveByName.get(b.name) ?? 0);
      return { id: b.id, name: b.name, planCount, reserveCount };
    });
  }, [chantierHierarchyBuildings, buildingCounters]);

  const activeReserveCountForRail = openIssues.length;
  const orphanReserveCountForRail = useMemo(
    () => openIssues.filter(r => !r.buildingId && !r.building).length, [openIssues]
  );

  const buildingRailItems = useMemo<BuildingRailItem[]>(() => {
    const items: BuildingRailItem[] = [];
    if (hasOrphanPlans) {
      items.push({
        id: '__none__',
        kind: 'orphans',
        name: t('plansScreen.general'),
        planCount: orphanPlans.length,
        reserveCount: orphanReserveCountForRail,
      });
    }
    return [
      ...items,
      ...buildingItems.map(b => ({ ...b, kind: 'building' as const })),
    ];
  }, [buildingItems, hasOrphanPlans, orphanPlans.length, orphanReserveCountForRail, t]);

  const filteredBuildingRailItems = useMemo(() => {
    const query = buildingRailQuery.trim().toLowerCase();
    if (!query) return buildingRailItems;
    return buildingRailItems.filter(item => item.name.toLowerCase().includes(query));
  }, [buildingRailItems, buildingRailQuery]);

  const recentBuildingIds = useMemo(
    () => (activeChantierId ? recentBuildingsByChantier[activeChantierId] ?? [] : []),
    [recentBuildingsByChantier, activeChantierId]
  );

  // Track recently consulted buildings (per chantier) — most recent first, max 8.
  useEffect(() => {
    if (!activeChantierId) return;
    if (selectedBuilding === 'all' || selectedBuilding === '__none__') return;
    if (!chantierHierarchyBuildings.some(b => b.id === selectedBuilding)) return;
    setRecentBuildingsByChantier(prev => {
      const current = prev[activeChantierId] ?? [];
      if (current[0] === selectedBuilding) return prev;
      const next = [selectedBuilding, ...current.filter(id => id !== selectedBuilding)].slice(0, 8);
      const updated = { ...prev, [activeChantierId]: next };
      AsyncStorage.setItem(RECENT_BUILDINGS_KEY, JSON.stringify(updated)).catch(() => {});
      return updated;
    });
  }, [selectedBuilding, activeChantierId, chantierHierarchyBuildings]);

  // Visible chips for hybrid mode: always include the active building, then fill with recents.
  const visibleRecentChips = useMemo<BuildingItem[]>(() => {
    if (!useHybridPicker) return [];
    const order: string[] = [];
    if (
      selectedBuilding !== 'all' &&
      selectedBuilding !== '__none__' &&
      chantierHierarchyBuildings.some(b => b.id === selectedBuilding)
    ) {
      order.push(selectedBuilding);
    }
    for (const id of recentBuildingIds) {
      if (!order.includes(id)) order.push(id);
      if (order.length >= VISIBLE_RECENT_CHIPS) break;
    }
    if (order.length < VISIBLE_RECENT_CHIPS) {
      for (const b of chantierHierarchyBuildings) {
        if (!order.includes(b.id)) order.push(b.id);
        if (order.length >= VISIBLE_RECENT_CHIPS) break;
      }
    }
    const map = new Map(buildingItems.map(b => [b.id, b]));
    return order.map(id => map.get(id)).filter(Boolean) as BuildingItem[];
  }, [useHybridPicker, selectedBuilding, recentBuildingIds, chantierHierarchyBuildings, buildingItems]);

  // ----- Level picker (per active building) -----
  const activeBuildingForLevels = useMemo(() => {
    if (selectedBuilding === 'all' || selectedBuilding === '__none__') return null;
    return chantierHierarchyBuildings.find(b => b.id === selectedBuilding) ?? null;
  }, [chantierHierarchyBuildings, selectedBuilding]);

  const levelItems = useMemo<LevelItem[]>(() => {
    if (!activeBuildingForLevels) return [];
    const bldg = activeBuildingForLevels;
    const planByLevelId = new Map<string, number>();
    const planByLevelName = new Map<string, number>();
    const reserveByLevelId = new Map<string, number>();
    const reserveByLevelName = new Map<string, number>();

    chantierPlans.forEach(plan => {
      const matchesBuilding =
        plan.buildingId === bldg.id ||
        (!plan.buildingId && plan.building === bldg.name);
      if (!matchesBuilding) return;
      if (plan.levelId) {
        planByLevelId.set(plan.levelId, (planByLevelId.get(plan.levelId) ?? 0) + 1);
      } else if (plan.level) {
        planByLevelName.set(plan.level, (planByLevelName.get(plan.level) ?? 0) + 1);
      }
    });

    openIssues.forEach(reserve => {
      const matchesBuilding =
        (reserve.buildingId && reserve.buildingId === bldg.id) ||
        (!reserve.buildingId && reserve.building === bldg.name);
      if (!matchesBuilding) return;
      if (reserve.levelId) {
        reserveByLevelId.set(reserve.levelId, (reserveByLevelId.get(reserve.levelId) ?? 0) + 1);
      } else if (reserve.level) {
        reserveByLevelName.set(reserve.level, (reserveByLevelName.get(reserve.level) ?? 0) + 1);
      }
    });

    return bldg.levels.map(l => {
      const planCount = (planByLevelId.get(l.id) ?? 0) + (planByLevelName.get(l.name) ?? 0);
      const reserveCount = (reserveByLevelId.get(l.id) ?? 0) + (reserveByLevelName.get(l.name) ?? 0);
      return { id: l.id, name: l.name, planCount, reserveCount };
    });
  }, [activeBuildingForLevels, chantierPlans, openIssues]);

  const useHybridLevelPicker = levelItems.length >= HYBRID_LEVEL_THRESHOLD;

  const recentLevelIds = useMemo(
    () => (activeBuildingForLevels ? recentLevelsByBuilding[activeBuildingForLevels.id] ?? [] : []),
    [recentLevelsByBuilding, activeBuildingForLevels]
  );

  // Track recently consulted levels per building.
  useEffect(() => {
    if (!activeBuildingForLevels) return;
    if (selectedLevel === 'all') return;
    if (!activeBuildingForLevels.levels.some(l => l.id === selectedLevel)) return;
    const bid = activeBuildingForLevels.id;
    setRecentLevelsByBuilding(prev => {
      const current = prev[bid] ?? [];
      if (current[0] === selectedLevel) return prev;
      const next = [selectedLevel, ...current.filter(id => id !== selectedLevel)].slice(0, 8);
      const updated = { ...prev, [bid]: next };
      AsyncStorage.setItem(RECENT_LEVELS_KEY, JSON.stringify(updated)).catch(() => {});
      return updated;
    });
  }, [selectedLevel, activeBuildingForLevels]);

  const visibleRecentLevelChips = useMemo<LevelItem[]>(() => {
    if (!useHybridLevelPicker || !activeBuildingForLevels) return [];
    const order: string[] = [];
    if (selectedLevel !== 'all' && activeBuildingForLevels.levels.some(l => l.id === selectedLevel)) {
      order.push(selectedLevel);
    }
    for (const id of recentLevelIds) {
      if (!order.includes(id)) order.push(id);
      if (order.length >= VISIBLE_RECENT_LEVEL_CHIPS) break;
    }
    if (order.length < VISIBLE_RECENT_LEVEL_CHIPS) {
      for (const l of activeBuildingForLevels.levels) {
        if (!order.includes(l.id)) order.push(l.id);
        if (order.length >= VISIBLE_RECENT_LEVEL_CHIPS) break;
      }
    }
    const map = new Map(levelItems.map(l => [l.id, l]));
    return order.map(id => map.get(id)).filter(Boolean) as LevelItem[];
  }, [useHybridLevelPicker, activeBuildingForLevels, selectedLevel, recentLevelIds, levelItems]);

  const levelsForNewPlanBuilding = useMemo(() => {
    if (!newPlanModal.buildingId && !newPlanModal.building) return [];
    const bldg = chantierHierarchyBuildings.find(b =>
      newPlanModal.buildingId ? b.id === newPlanModal.buildingId : b.name === newPlanModal.building
    );
    return bldg?.levels ?? [];
  }, [chantierHierarchyBuildings, newPlanModal.building, newPlanModal.buildingId]);

  const planLevelsForBuilding = useMemo(() => {
    const scope = selectedBuilding === 'all' ? chantierPlans : chantierPlans.filter(p => (p.building ?? '') === selectedBuilding);
    const lvls = Array.from(new Set(scope.map(p => p.level).filter(Boolean))) as string[];
    return lvls.sort(compareLevels);
  }, [chantierPlans, selectedBuilding]);

  const orderedPlans = useMemo(() => [...chantierPlans].sort(comparePlans), [chantierPlans]);
  const filteredPlans = useMemo(
    () => plansInScope(orderedPlans, chantierHierarchyBuildings, selectedBuilding, selectedLevel),
    [orderedPlans, chantierHierarchyBuildings, selectedBuilding, selectedLevel],
  );
  const hasActiveHierarchyFilter = selectedBuilding !== 'all' || selectedLevel !== 'all';
  const position = useMemo(() => planPosition(filteredPlans, activePlanId), [filteredPlans, activePlanId]);
  const currentPlan = position.current ?? null;
  const currentPlanId = currentPlan?.id ?? null;
  const planChat = currentPlan && planChatContext(currentPlan);

  // Explicit picker actions only. Never fetch the default sheet, neighbours,
  // deep links or a restored selection on mount or after a background refresh.
  const selection = useMemo(() => {
    if (!(process.env.EXPO_PUBLIC_PLAN_READER_V2 === '1') || Platform.OS === 'web' ||
        !isOnline || isSessionValidationPending || !user?.id || !user.organizationId || !activeChantierId ||
        !['admin', 'conducteur', 'chef_equipe', 'super_admin'].includes(user.role)) return;
    return selectedPlanReader(user.id, activeChantierId, effectiveLanguage);
  }, [user, activeChantierId, effectiveLanguage, isOnline, isSessionValidationPending]);
  React.useLayoutEffect(() => {
    selection?.retain(currentPlan);
  }, [selection, currentPlan]);
  React.useLayoutEffect(() => () => selection?.cancel(), [selection]);
  useFocusEffect(useCallback(() => {
    if (!selection) return;
    const stop = AppState.addEventListener('change', state => {
      if (state !== 'active') selection.cancel();
    });
    return () => { stop.remove(); selection.cancel(); };
  }, [selection]));

  function selectPlanScope(plan?: SitePlan | null) {
    const scope = scopeForPlan(plan, chantierHierarchyBuildings);
    setSelectedBuilding(scope.building);
    setSelectedLevel(scope.level);
  }

  useEffect(() => {
    if (Platform.OS === 'web' || !user?.id || isSessionValidationPending || !activeChantierId ||
      !currentPlan?.uri || currentPlan.chantierId !== activeChantierId || !isPlanPdf(currentPlan)) return;
    if (process.env.EXPO_PUBLIC_PLAN_MEDIA_V3_ORG && !user.organizationId) return;
    const isResolvable = (uri: string) => isManagedMediaRef(uri) || /^https?:\/\//i.test(uri);
    if (!isResolvable(currentPlan.uri)) return;
    const activePlan = currentPlan;
    const activePlanUri = currentPlan.uri;

    const currentIndex = filteredPlans.findIndex(plan => plan.id === activePlan.id);
    const adjacentPlans = [filteredPlans[currentIndex - 1], filteredPlans[currentIndex + 1]];
    const warmup = planWarmup(user.id, currentMediaCacheUserId);

    async function waitForActivePlanReady(): Promise<void> {
      const deadline = Date.now() + 15_000;
      while (!warmup.cancelled && readyPlanIdRef.current !== activePlan.id && Date.now() < deadline) {
        await new Promise<void>(resolve => setTimeout(resolve, 100));
      }
    }

    // Let the viewer win the network while it renders the active plan. Only
    // after planReady (or a bounded fallback) do durable downloads start, one
    // at a time: active plan first, then its neighbours.
    void (async () => {
      await waitForActivePlanReady();
      if (nativePlanMediaV3(user)) {
        // The foreground viewer already downloaded the selected PDF. Never
        // retry a failed foreground grant from this speculative pass.
        if (!user || !isOnline || readyPlanIdRef.current !== activePlan.id) return;
        const neighbours = adjacentPlans.filter(plan => plan?.uri && plan.chantierId === activeChantierId && isPlanPdf(plan));
        await warmup.run(() => syncPilotPdfs(user, neighbours, warmup.active).catch(() => {}));
        return;
      }
      if (process.env.EXPO_PUBLIC_PLAN_READER_V2 === '1') {
        // The viewer already has its authorized URL. One scoped batch covers
        // missing durable copies instead of up to three independent grants.
        const refs = [activePlanUri];
        for (const plan of adjacentPlans) {
          if (plan?.uri && plan.chantierId === activeChantierId && isPlanPdf(plan) && isResolvable(plan.uri))
            refs.push(plan.uri);
        }
        await warmup.run(() => syncPlansForOffline(refs, { concurrency: 1, current: warmup.active }).catch(() => {}));
        return;
      }
      await warmup.run(async () => {
        await ensurePlanCached(activePlanUri).catch(() => {});
      });
      for (const plan of adjacentPlans) {
        if (!warmup.active()) return;
        if (plan?.uri && plan.chantierId === activeChantierId && isPlanPdf(plan) && isResolvable(plan.uri)) {
          const uri = plan.uri;
          await warmup.run(() => ensurePlanCached(uri).catch(() => {}));
        }
      }
    })();

    return warmup.cancel;
  }, [currentPlan?.id, currentPlan?.uri, currentPlan?.fileType, currentPlan?.chantierId,
    filteredPlans, activeChantierId, user?.id, user?.organizationId, user?.role, user?.companyId, isSessionValidationPending, nativePlanMediaV3(user) && isOnline]);

  const allPlanReserves = useMemo(() => {
    // Filtres systématiques du plan :
    //  - réserves archivées (archivedAt non null) : masquées,
    //    sauf lorsqu'une navigation directe demande explicitement leur pin
    //  - réserves clôturées (statut 'closed') : masquées par défaut, mais
    //    affichées si l'utilisateur sélectionne explicitement le filtre
    //    "Clôturé" ou lorsqu'un focus direct cible cette réserve
    //  - réserves supprimées : écartées dès la mise à la corbeille
    let list = reserves.filter(r => r.planId === currentPlanId && r.kind !== 'observation' && !r.deletedAt
      && r.chantierId === activeChantierId && (!r.archivedAt || r.id === focusedPinId));
    if (isSousTraitant && !sousTraitantCompanyName) return [];
    if (statusFilter !== 'closed') {
      list = list.filter(r => r.status !== 'closed' || r.id === focusedPinId);
    }
    if (isSousTraitant && sousTraitantCompanyName) {
      list = list.filter(r => {
        const names = getReserveCompanyNames(r);
        return names.some(name => normalizeCompanyName(name) === normalizeCompanyName(sousTraitantCompanyName));
      });
    }
    return list;
  }, [reserves, currentPlanId, isSousTraitant, sousTraitantCompanyName, statusFilter, focusedPinId, activeChantierId]);
  const pinNumberMap = useMemo(() => nativePlanNumbers(allPlanReserves), [allPlanReserves]);

  const planReserves = useMemo(() => {
    let list = allPlanReserves;
    if (statusFilter !== 'all') list = list.filter(r => r.status === statusFilter || r.id === focusedPinId);
    if (companyFilter !== 'all') list = list.filter(r => reserveMatchesCompany(r, companyFilter) || r.id === focusedPinId);
    if (levelFilter !== 'all') list = list.filter(r => r.level === levelFilter || r.id === focusedPinId);
    return list;
  }, [allPlanReserves, statusFilter, companyFilter, levelFilter, focusedPinId]);

  const currentPage = useCallback(() => {
    if (!currentPlan) return;
    const image = pdfViewerRef.current?.currentSheetImage?.(currentPlan.id,currentPlan.uri ?? '');
    if (!image) return;
    const planPins = planReserves.flatMap(r => {
      const number = pinNumberMap.get(r.id);
      if (!number || r.planX == null || r.planY == null || r.archivedAt) return [];
      return [{number,x:r.planX,y:r.planY,title:r.title || '',status:r.status}];
    });
    return { image, planPins };
  }, [currentPlan, planReserves, pinNumberMap]);

  // ── Pastille provisoire du mode placement ───────────────────────────────────
  // Only for the viewer. No reserve ID or plan number is allocated before the form is saved.
  const placementReserve = useMemo<Reserve | null>(() => {
    if (!placingNew) return placementReserveId
      ? reserves.find(r => r.id === placementReserveId && r.chantierId === activeChantierId) ?? null
      : null;
    if (!permissions.canCreate || !activeChantierId || !currentPlan) return null;
    return {
      id: DRAFT_PIN_ID, kind: 'reserve', title: t('reserveNew.draftReserveTitle'),
      description: '', building: currentPlan.building ?? '', level: currentPlan.level ?? '',
      zone: '', companies: [], company: '', priority: 'medium', status: 'open',
      createdAt: new Date().toISOString().slice(0, 10), deadline: '—', comments: [], history: [],
      chantierId: activeChantierId, planId: currentPlan.id, planNumber: null,
    };
  }, [placingNew, placementReserveId, permissions.canCreate, activeChantierId, currentPlan, reserves, t]);
  // Position provisoire valable pour le plan actuellement affiché uniquement.
  const placementDraftOnPlan = placementDraft && currentPlanId && placementDraft.planId === currentPlanId
    ? placementDraft
    : null;
  // Liste de pins affichée par les viewers : en mode placement avec une position
  // provisoire posée sur CE plan, on injecte la réserve à localiser comme si
  // elle était épinglée — elle suit chaque tap.
  const planReservesForViewer = useMemo(() => {
    if (!placementReserve || !placementDraftOnPlan || !currentPlanId) return planReserves;
    const draftPin: Reserve = {
      ...placementReserve,
      planId: currentPlanId,
      planNumber: placingNew ? null : numberAfterPlacement(placementReserve, currentPlanId),
      planX: placementDraftOnPlan.x,
      planY: placementDraftOnPlan.y,
    };
    return [...planReserves.filter(r => r.id !== placementReserve.id), draftPin];
  }, [planReserves, placementReserve, placementDraftOnPlan, currentPlanId, placingNew]);

  // Pilot exports require a new report grant. A plan viewer grant never
  // authorizes legacy generation, hidden rendering, printing or email.
  const reports = useNativePlanReportsV3(activeChantierId, reserves, exportLanguage, currentPlanId);
  const unknownMediaOwner = Platform.OS !== 'web' && !!process.env.EXPO_PUBLIC_PLAN_MEDIA_V3_ORG &&
    !user?.organizationId;
  const legacyReports = permissions.canExport && !unknownMediaOwner && !nativePlanMediaV3(user) && !reports.pilot;
  const canExportReports = legacyReports || reports.allowed;
  const reportScopeKey = JSON.stringify([user?.id, user?.organizationId, user?.role, user?.companyId,
    activeChantierId, currentPlanId, reports.pilot]);
  const reportAccess = useMemo(() => canExportReports ? Symbol(reportScopeKey) : null,
    [canExportReports, reportScopeKey]);
  const activeReportAccess = useRef<symbol | null>(null);
  React.useLayoutEffect(() => {
    activeReportAccess.current = reportAccess;
    if (!canExportReports) {
      setPdfModalVisible(false);
      reportSelection.current = null;
    }
    return () => { activeReportAccess.current = null; };
  }, [reportAccess, canExportReports]);
  const reportAllowed = () => !!reportAccess && activeReportAccess.current === reportAccess;
  const reportRows = useMemo(
    () => canExportReports && pdfModalVisible
      ? reports.pilot ? chantierReserves.filter(r => !r.deletedAt && !r.archivedAt) : enrichReserveListForPdf(chantierReserves, photos)
      : [],
    [canExportReports, pdfModalVisible, chantierReserves, photos, reports.pilot],
  );
  function openPdfModal() {
    if (!reportAllowed()) {
      Alert.alert(t('common.error'), t('common.accessDenied', { defaultValue:
        i18n.language.startsWith('es') ? 'Exportación no autorizada.' :
          i18n.language.startsWith('en') ? 'You cannot export reports.' : 'Export non autorisé.',
      }));
      return;
    }
    if (currentPlan && !submittingReport.current) setPdfModalVisible(true);
  }

  const submitPlanReport: PickerProps<Reserve>['onSubmit'] = async (rows, scope, action, email, meta) => {
    if (!reportAllowed() || !currentPlan || submittingReport.current || !rows.length || scope === 'list') return;
    const available = new Set(reportRows);
    if (rows.some(row => !available.has(row) || (scope === 'plan' && row.planId !== currentPlan.id))) return;
    if (reports.pilot ? (action !== 'share' || email || !reports.allowed) : !reports.legacy()) return;
    if (action === 'email' && scope !== 'global') return;
    submittingReport.current = true;
    setPdfLoading(true);
    try {
      if (reports.pilot) {
        await reports.share('global_reserves', rows);
        setPdfModalVisible(false);
        return;
      }
      if (action === 'email') {
        await handleEmailReport(rows, email, meta.company);
        return;
      }
      const output = action === 'print' ? 'print' : 'share';
      const numbers = nativeReportNumbers(rows);
      if (scope === 'global') {
        // ── Native: pre-render each PDF plan image using the hidden PdfPlanViewer ──
        // On web, PDF.js renders plans directly inside exportGlobalReport.
        // On native, preRenderPdfPageToDataUrl() returns null (no DOM), so we must
        // pre-render each plan in a hidden WebView and capture it as a JPEG.
        const preRenderedImages = new Map<string, string>();
        if (Platform.OS !== 'web') {
          const reservedPlanIds = new Set(rows.map(r => r.planId));
          const plansToCapture = chantierPlans.filter(
            p => !!p.uri
              && reservedPlanIds.has(p.id)
              && (
                isPlanPdf(p)
                || (p.fileType !== 'dxf' && (p.annotations?.length ?? 0) > 0)
              )
          );
          for (let i = 0; i < plansToCapture.length; i++) {
            if (!reportAllowed()) return;
            const plan = plansToCapture[i];
            const imagePlan = !isPlanPdf(plan);
            setGlobalReportProgress({ current: i + 1, total: plansToCapture.length, planName: plan.name });
            const dataUrl = await capturePreRenderPlan(plan.uri!, plan.id, imagePlan);
            const safeDataUrl = requireAnnotatedPlanCapture(dataUrl, plan.annotations ?? []);
            if (safeDataUrl) preRenderedImages.set(plan.id, safeDataUrl);
          }
          setGlobalReportProgress(null);
        }

        await exportGlobalReport(
          reportAllowed,
          activeChantier?.name ?? '',
          chantierPlans,
          rows,
          numbers,
          meta.company,
          companies,
          output,
          (current, total, planName) => setGlobalReportProgress({ current, total, planName }),
          meta.statuses,
          preRenderedImages,
          exportT,
          pdfLocale,
        );
      } else {
        await exportPlanPDF(
          reportAllowed,
          currentPlan.name ?? 'Plan',
          activeChantier?.name ?? '',
          currentPlan.building ?? null,
          currentPlan.level ?? null,
          rows,
          numbers,
          currentPlan.uri ?? null,
          currentPlan.fileType ?? null,
          pinSizeScale,
          companies,
          pdfViewerRef,
          output,
          exportT,
          pdfLocale,
          currentPlan?.annotations ?? [],
        );
      }
      setPdfModalVisible(false);
    } catch {
      Alert.alert(t('common.error'), scope === 'global' ? t('plansScreen.alerts.globalPdfFailed') : t('plansScreen.alerts.pdfFailed'));
    } finally {
      submittingReport.current = false;
      setPdfLoading(false);
      setGlobalReportProgress(null);
    }
  };

  async function handleEmailReport(filteredReserves: Reserve[], recipients: string, company: string | null) {
    if (!reportAllowed() || !reports.legacy()) return;
    const emails = recipients.split(/[,;\s]+/).map(e => e.trim().toLowerCase()).filter(Boolean);
    if (!emails.length || emails.some(e => !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e))) {
      Alert.alert(t('plansScreen.alerts.emailRequiredTitle'), t('plansScreen.alerts.emailRequired'));
      return;
    }

    try {
      if (hasPendingPlanNumbers(filteredReserves)) {
        Alert.alert(t('plansScreen.alerts.unsyncedItemsTitle'), pendingPlanNumberMessage(i18n.resolvedLanguage ?? i18n.language));
        return;
      }
      const includedPlans = new Set(filteredReserves.map(row => row.planId));
      const reportPlans = chantierPlans.filter(plan => includedPlans.has(plan.id));
      const localOnlyPhotoCount = countLocalOnlyReservePhotos(filteredReserves);
      const localOnlyPlanCount = reportPlans.filter(p => p.uri && !isRemotePdfAssetUri(p.uri)).length;
      if (localOnlyPhotoCount > 0 || localOnlyPlanCount > 0) {
        const shouldContinue = await new Promise<boolean>((resolve) => {
          Alert.alert(
            t('plansScreen.alerts.unsyncedItemsTitle'),
            [
              localOnlyPhotoCount > 0 ? t(localOnlyPhotoCount === 1 ? 'plansScreen.alerts.localPhoto_one' : 'plansScreen.alerts.localPhoto_other', { count: localOnlyPhotoCount }) : null,
              localOnlyPlanCount > 0 ? t(localOnlyPlanCount === 1 ? 'plansScreen.alerts.localPlan_one' : 'plansScreen.alerts.localPlan_other', { count: localOnlyPlanCount }) : null,
            ].filter(Boolean).join(` ${t('common.and')} `) + t('plansScreen.alerts.unsyncedEmailSuffix'),
            [
              { text: t('plansScreen.alerts.waitSync'), style: 'cancel', onPress: () => resolve(false) },
              { text: t('plansScreen.alerts.sendAnyway'), onPress: () => resolve(true) },
            ],
          );
        });
        if (!shouldContinue) return;
      }

      const numbers = nativeReportNumbers(filteredReserves);
      const reservesPayload = filteredReserves.map(r => {
        const remotePhotos = getRemoteReservePhotosForPdf(r, 2);
        return {
          id: r.id,
          num: r.planId ? numbers.get(r.id)! : 0,
          planNumber: r.planId ? numbers.get(r.id) : undefined,
          title: r.title,
          company: r.company ?? '',
          companies: r.companies,
          building: r.building ?? undefined,
          level: r.level ?? undefined,
          status: r.status,
          priority: r.priority,
          deadline: r.deadline ?? undefined,
          description: getReserveDescriptionText(r.description, r.title, ''),
          planId: r.planId ?? undefined,
          planX: r.planX ?? undefined,
          planY: r.planY ?? undefined,
          photos: remotePhotos.photos.map(p => ({ uri: p.uri, kind: p.kind, annotations: p.annotations })),
        };
      });

      const plansPayload = reportPlans.map(p => ({
        id: p.id,
        name: p.name,
        building: p.building ?? undefined,
        level: p.level ?? undefined,
        uri: isRemotePdfAssetUri(p.uri) ? p.uri : undefined,
        fileType: (p as any).fileType ?? undefined,
      }));

      if (!reportAllowed()) return;
      const result = await generateAndSendPdfReport({
        usePlanPinNumbers: true,
        chantierName: activeChantier?.name ?? '',
        companyFilter: company,
        generatedAt: new Date().toISOString(),
        language: exportLanguage,
        plans: plansPayload,
        companies: companies.map(({ name, color }) => ({ name, color })),
        reserves: reservesPayload,
        recipients: emails,
        sendByEmail: true,
      });

      if (!reportAllowed()) return;
      if (!result.success) {
        Alert.alert(t('plansScreen.alerts.sendErrorTitle'), result.error ?? t('plansScreen.alerts.sendReportFailed'));
        return;
      }

      const count = filteredReserves.length;
      const filename = buildPdfFilename('Rapport_Plans', [activeChantier?.name ?? 'rapport', exportLanguage.toUpperCase()]);

      if (result.pdfBase64) {
        try {
          const fileUri = (FileSystem.cacheDirectory ?? '') + filename;
          await FileSystem.writeAsStringAsync(fileUri, result.pdfBase64, {
            encoding: FileSystem.EncodingType.Base64,
          });
          const canShare = await Sharing.isAvailableAsync();
          if (canShare && reportAllowed()) {
            setPdfModalVisible(false);
            await Sharing.shareAsync(fileUri, {
              mimeType: 'application/pdf',
              dialogTitle: t('plansScreen.pdf.shareDialogTitle', { chantier: activeChantier?.name ?? '' }),
              UTI: 'com.adobe.pdf',
            });
            return;
          }
        } catch (saveErr) {
          console.warn('[Email Report] Erreur sauvegarde locale:', saveErr);
        }
      }

      Alert.alert(
        t('plansScreen.alerts.reportSentTitle'),
        t('plansScreen.alerts.reportSentMessage', { count, reserveText: commonReserveText(count), emails: emails.join('\n') })
      );
      setPdfModalVisible(false);
    } catch (err: any) {
      Alert.alert(t('common.error'), err?.message ?? t('plansScreen.alerts.sendReportFailed'));
    }
  }

  const pinSize = Math.max(isTablet ? 11 : 9, Math.min(isTablet ? 18 : 14, Math.round((isTablet ? 15 : 11) * pinSizeScale)));
  const clusterSize = Math.max(isTablet ? 18 : 15, Math.min(isTablet ? 28 : 22, Math.round((isTablet ? 23 : 18) * pinSizeScale)));
  const dynW = planDimensions.width;
  const dynH = planDimensions.height;

  const pinClusters = useMemo(
    () => computeClusters(planReservesForViewer, displayScale, pinNumberMap, placementReserveId ?? focusedPinId),
    [planReservesForViewer, displayScale, pinNumberMap, placementReserveId, focusedPinId]
  );
  const ghostReserves = useMemo(() => {
    const activeIds = new Set(planReserves.map(r => r.id));
    return allPlanReserves.filter(r => !activeIds.has(r.id));
  }, [allPlanReserves, planReserves]);
  const ghostClusters = useMemo(
    () => computeClusters(ghostReserves, displayScale, pinNumberMap),
    [ghostReserves, displayScale, pinNumberMap]
  );
  const hasPlanPins = useMemo(
    () => allPlanReserves.some(r => r.planX != null && r.planY != null),
    [allPlanReserves]
  );
  const miniMapPins = useMemo(
    () => allPlanReserves
      .filter(r => r.planX != null && r.planY != null)
      .map(r => ({
        id: r.id,
        x: r.planX!,
        y: r.planY!,
        color: getReservePinColor(r, companies),
      })),
    [allPlanReserves, companies]
  );

  const planLevels = useMemo(() => {
    const lvls = reserves.filter(r => r.planId === currentPlanId).map(r => r.level);
    return Array.from(new Set(lvls)).filter(Boolean).sort(compareLevels) as string[];
  }, [reserves, currentPlanId]);

  const currentDxfLayers = currentPlanId && dxfData[currentPlanId]
    ? dxfData[currentPlanId].layers : [];
  const currentVisibleLayers = currentPlanId ? (visibleLayers[currentPlanId] ?? []) : [];

  const hierarchy = chantierHierarchyBuildings.length > 0;
  const filterBuildings = hierarchy
    ? [...chantierHierarchyBuildings.map(b => b.id), ...(hasOrphanPlans ? ['__none__'] : [])]
    : buildings;
  const appliedFilters: PlanFilters = {
    building: selectedBuilding, planLevel: selectedLevel, status: statusFilter,
    company: companyFilter, reserveLevel: levelFilter, layers: currentVisibleLayers,
  };
  const draft = filtersDraft ?? appliedFilters;
  const draftBuilding = chantierHierarchyBuildings.find(b => b.id === draft.building);
  const filterLevels = useMemo(() => {
    if (hierarchy) return draftBuilding?.levels.map(level => level.id) ?? [];
    if (draft.building === selectedBuilding) return planLevelsForBuilding;
    const plans = chantierPlans.filter(p => draft.building === 'all' || p.building === draft.building);
    return Array.from(new Set(plans.map(p => p.level).filter(Boolean) as string[])).sort(compareLevels);
  }, [hierarchy, draftBuilding, draft.building, selectedBuilding, chantierPlans, planLevelsForBuilding]);
  const scopeChanged = draft.building !== selectedBuilding || draft.planLevel !== selectedLevel;
  const activeFilters = countFilters(appliedFilters, filterBuildings.length > 1, true);
  function editFilters(patch: Partial<PlanFilters>) {
    setFiltersDraft(prev => prev && { ...prev, ...patch });
  }
  function applyFilters() {
    if (!filtersDraft) return;
    setStatusFilter(draft.status);
    setCompanyFilter(draft.company);
    setLevelFilter(draft.reserveLevel);
    if (scopeChanged) {
      setSelectedBuilding(draft.building);
      setSelectedLevel(draft.planLevel);
      // Resetting the scope must not jump to a different file.
      setActivePlanId(draft.building === 'all' && draft.planLevel === 'all' ? currentPlanId : null);
    }
    if (currentPlanId && (draft.layers.length || currentVisibleLayers.length)) {
      setVisibleLayers(prev => ({ ...prev, [currentPlanId]: draft.layers }));
    }
    setFiltersDraft(null);
  }

  const scale = useRef(new Animated.Value(1)).current;
  const translateX = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(0)).current;
  const lastScale = useRef(1);
  const committedTX = useRef(0);
  const committedTY = useRef(0);
  const touchStartXRef = useRef(0);
  const touchStartYRef = useRef(0);
  const isDraggingRef = useRef(false);
  const suppressNextPlanTapRef = useRef(false);
  const suppressPlanTapUntilRef = useRef<number>(0);
  const isPinchingRef = useRef(false);
  const pinchStartDistRef = useRef(0);
  const pinchStartScaleRef = useRef(1);

  const draggingPinIdRef = useRef<string | null>(null);
  const draggingPinStartRef = useRef<{ cx: number; cy: number } | null>(null);
  const draggingPinPosRef = useRef<{ x: number; y: number } | null>(null);
  const draggingPinMovedRef = useRef(false);
  const longPressTimeRef = useRef<number>(0);
  const dynWRef = useRef(320);
  const dynHRef = useRef(240);
  const reservesRef = useRef(reserves);
  const updateReserveFieldsRef = useRef(updateReserveFields);
  const focusedPinTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingPlanFocusRef = useRef<{ planId: string; reserveId: string } | null>(null);
  const readyPlanIdRef = useRef<string | null>(null);
  const setDraggingPinIdRef = useRef(setDraggingPinId);
  const setFocusedPinIdRef = useRef(setFocusedPinId);
  const setPinSizesRef = useRef(setPinSizes);
  const pinSizesRef = useRef(pinSizes);
  // Always-current mirror of focusedPinId state — used inside callbacks to avoid stale closures
  const focusedPinIdRef = useRef<string | null>(null);

  React.useEffect(() => { reservesRef.current = reserves; }, [reserves]);
  React.useEffect(() => { updateReserveFieldsRef.current = updateReserveFields; }, [updateReserveFields]);
  React.useEffect(() => { pinSizesRef.current = pinSizes; }, [pinSizes]);
  React.useEffect(() => { focusedPinIdRef.current = focusedPinId; }, [focusedPinId]);
  React.useEffect(() => {
    readyPlanIdRef.current = null;
  }, [currentPlanId, currentPlan?.uri]);

  // Clear the focused-pin auto-dismiss timer on unmount to avoid state updates on unmounted component
  React.useEffect(() => {
    return () => {
      if (focusedPinTimerRef.current) clearTimeout(focusedPinTimerRef.current);
    };
  }, []);

  const startFocusedPinTimer = useCallback((reserveId: string, durationMs = 5000) => {
    setFocusedPinIdRef.current(reserveId);
    if (focusedPinTimerRef.current) clearTimeout(focusedPinTimerRef.current);
    focusedPinTimerRef.current = setTimeout(() => {
      setFocusedPinIdRef.current(null);
    }, durationMs);
  }, []);

  const holdFocusedPinUntilPlanReady = useCallback((planId: string, reserveId: string) => {
    pendingPlanFocusRef.current = { planId, reserveId };
    setFocusedPinIdRef.current(reserveId);
    if (focusedPinTimerRef.current) {
      clearTimeout(focusedPinTimerRef.current);
      focusedPinTimerRef.current = null;
    }
  }, []);

  const releaseFocusedPinWhenPlanReady = useCallback((planId: string | null) => {
    const pending = pendingPlanFocusRef.current;
    if (!pending || !planId || pending.planId !== planId) return;
    pendingPlanFocusRef.current = null;
    startFocusedPinTimer(pending.reserveId, 6000);
  }, [startFocusedPinTimer]);

  function focusReserveOnPlanFromModal(reserve: Reserve) {
    if (!reserve.planId || reserve.planX == null || reserve.planY == null) {
      Alert.alert(
        t('plansScreen.alerts.missingPinTitle'),
        t('plansScreen.alerts.missingPin')
      );
      return;
    }

    const targetPlan = chantierPlans.find(p => p.id === reserve.planId);
    const targetNeedsViewerReady = !!targetPlan?.uri && targetPlan.fileType !== 'dxf';
    setSelected(null);
    setActivePlanId(reserve.planId);
    setCompanyFilter('all');
    setLevelFilter('all');
    setStatusFilter(reserve.status === 'closed' ? 'closed' : 'all');
    setHighlightedReserveId(reserve.id);

    selectPlanScope(targetPlan);

    if (focusedPinTimerRef.current) clearTimeout(focusedPinTimerRef.current);
    holdFocusedPinUntilPlanReady(reserve.planId, reserve.id);
    if (!targetNeedsViewerReady || readyPlanIdRef.current === reserve.planId) {
      const delay = reserve.planId === currentPlanId ? 80 : 450;
      setTimeout(() => releaseFocusedPinWhenPlanReady(reserve.planId!), delay);
    }
  }

  // Handle deep-link navigation from the Reserves tab:
  // When the user taps the "Plan" chip on a reserve card, we receive
  // focusPlanId (which plan to open) and focusReserveId (which pin to highlight).
  // We track the last handled pair to avoid re-firing on unrelated re-renders.
  const handledFocusParamsRef = useRef<string>('');
  React.useEffect(() => {
    if (!focusPlanIdParam) return;
    const key = `${focusPlanIdParam}|${focusReserveIdParam ?? ''}|${focusPlanRequestParam ?? ''}`;
    if (handledFocusParamsRef.current === key) return;
    if (focusReserveIdParam && reserves.length === 0) return;

    // Wait until plans are loaded before trying to resolve building/level
    const targetPlan = chantierPlans.find(p => p.id === focusPlanIdParam);
    if (chantierPlans.length === 0) return; // not yet loaded, wait for next render

    // If the target plan has building info, also wait for hierarchy to load so we
    // can resolve buildingId → building chip.  Marking the key as handled too early
    // (before hierarchy is ready) caused the restoration effect to override
    // selectedBuilding with the last-viewed building (e.g. GuestBlock 1).
    const planNeedsBuilding = targetPlan && (targetPlan.buildingId || targetPlan.building);
    if (planNeedsBuilding && chantierHierarchyBuildingsEarly.length === 0) return;

    handledFocusParamsRef.current = key;

    // Un deep-link de focus supplante un éventuel mode placement en cours :
    // l'utilisateur est reparti consulter une autre réserve.
    setPlacementReserveId(null);
    setPlacementDraft(null);

    // Switch to the target plan
    setActivePlanId(focusPlanIdParam);
    setCompanyFilter('all');
    setLevelFilter('all');

    const targetReserve = focusReserveIdParam
      ? reserves.find(r => r.id === focusReserveIdParam)
      : null;
    setStatusFilter(targetReserve?.status === 'closed' ? 'closed' : 'all');

    selectPlanScope(targetPlan);

    // Highlight the target pin after a short delay to let the plan render
    if (focusReserveIdParam) {
      const pinId = focusReserveIdParam;
      setHighlightedReserveId(pinId);
      holdFocusedPinUntilPlanReady(focusPlanIdParam, pinId);
      const targetNeedsViewerReady = !!targetPlan?.uri && targetPlan.fileType !== 'dxf';
      if (!targetNeedsViewerReady || readyPlanIdRef.current === focusPlanIdParam) {
        setTimeout(() => releaseFocusedPinWhenPlanReady(focusPlanIdParam), 400);
      }
    }
  }, [focusPlanIdParam, focusReserveIdParam, focusPlanRequestParam, chantierPlans, chantierHierarchyBuildingsEarly, reserves, holdFocusedPinUntilPlanReady, releaseFocusedPinWhenPlanReady]);

  // Deep-link « placement de pastille » depuis l'onglet Réserves :
  // placeReserveId (réserve à localiser) + placePlanId (plan choisi dans la
  // feuille « Localiser sur un plan »). On ouvre le plan cible puis on active
  // le mode placement — le prochain tap sur le plan pose la pastille provisoire.
  const handledPlaceParamsRef = useRef<string>('');
  React.useEffect(() => {
    if (!placeReserveIdParam || !permissions.canEdit || !canMovePins) return;
    const key = `${placeReserveIdParam}|${placePlanIdParam ?? ''}|${placeNonceParam ?? ''}`;
    if (handledPlaceParamsRef.current === key) return;
    if (reserves.length === 0) return; // pas encore chargé
    const targetReserve = reserves.find(r => r.id === placeReserveIdParam);
    if (!targetReserve) return;

    const targetPlan = placePlanIdParam ? chantierPlans.find(p => p.id === placePlanIdParam) : null;
    if (placePlanIdParam) {
      if (chantierPlans.length === 0) return; // plans pas encore chargés (ou changement de chantier en cours)
      // Le plan cible n'est pas (encore) dans le chantier actif : la feuille
      // « Localiser sur un plan » vient peut-être de déclencher un changement de
      // chantier — on attend que chantierPlans se rafraîchisse avant d'activer.
      if (!targetPlan) return;
      const planNeedsBuilding = targetPlan.buildingId || targetPlan.building;
      if (planNeedsBuilding && chantierHierarchyBuildingsEarly.length === 0) return;
    }

    handledPlaceParamsRef.current = key;

    if (placePlanIdParam) {
      setActivePlanId(placePlanIdParam);
      setCompanyFilter('all');
      setLevelFilter('all');
      setStatusFilter('all');

      selectPlanScope(targetPlan);
    }

    setSelected(null);
    setPlacementDraft(null);
    setPlacementReserveId(placeReserveIdParam);
  }, [placeReserveIdParam, placePlanIdParam, placeNonceParam, chantierPlans, chantierHierarchyBuildingsEarly, reserves, permissions.canEdit, canMovePins]);

  const startNewPlacement = useCallback(() => {
    if (!permissions.canCreate || !activeChantierId) return;
    Keyboard.dismiss();
    setSelected(null);
    setShowVersionHistory(false);
    setFiltersDraft(null);
    setShowPlanActions(false);
    setFocusedPinId(null);
    setPlacementDraft(null);
    setPlacementReserveId(DRAFT_PIN_ID);
  }, [permissions.canCreate, activeChantierId]);

  // A new request from Réserves is consumed once, even if the screen stays mounted.
  const consumedCreate = useRef(false);
  useEffect(() => {
    if (createReserve !== '1') { consumedCreate.current = false; return; }
    if (consumedCreate.current || isLoading || !lastViewHydrated) return;
    consumedCreate.current = true;
    router.setParams({ createReserve: '' });
    if (!permissions.canCreate || !activeChantierId) return;
    if (!chantierPlans.length) {
      Alert.alert(t('plansScreen.actions.newReserve'), copy.noPlan, [
        { text: t('common.cancel'), style: 'cancel' },
        { text: copy.without, onPress: () => router.push({
          pathname: '/reserve/new', params: { chantierId: activeChantierId },
        }) },
      ]);
      return;
    }
    if (!currentPlan) {
      setSelectedBuilding('all');
      setSelectedLevel('all');
      setActivePlanId(chantierPlans[0].id);
    }
    setFullscreen(false);
    startNewPlacement();
  }, [createReserve, isLoading, lastViewHydrated, permissions.canCreate, activeChantierId, chantierPlans,
      currentPlan, router, startNewPlacement, t, copy.noPlan, copy.without]);

  useEffect(() => {
    if (placementReserveId && (placingNew ? !permissions.canCreate : !permissions.canEdit || !canMovePins)) {
      setPlacementReserveId(null);
      setPlacementDraft(null);
    }
  }, [placementReserveId, placingNew, permissions.canCreate, permissions.canEdit, canMovePins]);

  useFocusEffect(useCallback(() => {
    if (!placementReserveId || Platform.OS !== 'android') return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setPlacementReserveId(null);
      setPlacementDraft(null);
      setFocusedPinId(null);
      return true;
    });
    return () => subscription.remove();
  }, [placementReserveId]));

  // Auto-load DXF when plan has fileType=dxf and is not yet parsed in memory
  React.useEffect(() => {
    if (!currentPlanId || !currentPlan?.uri || currentPlan.fileType !== 'dxf') return;
    if (dxfData[currentPlanId]) return;
    const controller = new AbortController();
    setDxfLoading(true);
    resolveMediaRef(currentPlan.uri, { cacheDisk: false })
      .then(uri => {
        if (!uri) throw new Error('DXF access denied or unavailable');
        return fetch(uri, { signal: controller.signal });
      })
      .then(r => r.text())
      .then(text => {
        const parsed = parseDxf(text);
        if (parsed.entities.length > 0) {
          setDxfData(prev => ({ ...prev, [currentPlanId]: parsed }));
        }
      })
      .catch(err => { if (err?.name !== 'AbortError') console.warn('[DXF] fetch error:', err); })
      .finally(() => setDxfLoading(false));
    return () => { controller.abort(); };
  }, [currentPlanId, currentPlan?.uri, currentPlan?.fileType]);

  function getPinchDist(touches: any[]) {
    const dx = touches[0].pageX - touches[1].pageX;
    const dy = touches[0].pageY - touches[1].pageY;
    return Math.sqrt(dx * dx + dy * dy);
  }

  const panResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      // Capture phase: fires before children, lets parent steal drag after long-press on Android
      onMoveShouldSetPanResponderCapture: (e, gs) => {
        if (draggingPinIdRef.current) {
          const age = Date.now() - longPressTimeRef.current;
          if (age > 3000) {
            draggingPinIdRef.current = null;
            draggingPinPosRef.current = null;
            draggingPinMovedRef.current = false;
            return false;
          }
          const dist = Math.abs(gs.dx) + Math.abs(gs.dy);
          return dist > 4;
        }
        return false;
      },
      onMoveShouldSetPanResponder: (e, gs) => {
        if (draggingPinIdRef.current) {
          // Expire stale drag state (long-press fired but user released without moving)
          if (Date.now() - longPressTimeRef.current > 3000) {
            draggingPinIdRef.current = null;
            draggingPinPosRef.current = null;
            draggingPinMovedRef.current = false;
          } else {
            return true;
          }
        }
        if (e.nativeEvent.touches.length === 2) return true;
        return Math.abs(gs.dx) + Math.abs(gs.dy) > 4;
      },
      onPanResponderGrant: (e) => {
        touchStartXRef.current = e.nativeEvent.pageX;
        touchStartYRef.current = e.nativeEvent.pageY;
        isDraggingRef.current = false;
        isPinchingRef.current = false;
        pinchStartDistRef.current = 0;
        draggingPinMovedRef.current = false;
      },
      onPanResponderMove: (e, gs) => {
        if (draggingPinIdRef.current) {
          // Require at least 10px of movement before treating as a real drag
          const dragDist = Math.sqrt(gs.dx * gs.dx + gs.dy * gs.dy);
          if (dragDist > 10) {
            draggingPinMovedRef.current = true;
          }
          if (draggingPinMovedRef.current && draggingPinStartRef.current) {
            isDraggingRef.current = true;
            const s = lastScale.current;
            const newX = Math.min(100, Math.max(0, draggingPinStartRef.current.cx + (gs.dx / dynWRef.current / s) * 100));
            const newY = Math.min(100, Math.max(0, draggingPinStartRef.current.cy + (gs.dy / dynHRef.current / s) * 100));
            draggingPinPosRef.current = { x: newX, y: newY };
            draggingAnimX.setValue((newX / 100) * dynWRef.current);
            draggingAnimY.setValue((newY / 100) * dynHRef.current);
            if (!draggingFirstMoveRef.current) {
              draggingFirstMoveRef.current = true;
              setDraggingPinIdRef.current(draggingPinIdRef.current);
            }
          }
          return;
        }
        const touches = e.nativeEvent.touches;
        if (touches.length === 2) {
          isPinchingRef.current = true;
          isDraggingRef.current = true;
          const dist = getPinchDist(touches);
          if (pinchStartDistRef.current === 0) { pinchStartDistRef.current = dist; pinchStartScaleRef.current = lastScale.current; return; }
          const rawScale = (dist / pinchStartDistRef.current) * pinchStartScaleRef.current;
          const clamped = Math.min(4, Math.max(0.4, rawScale));
          lastScale.current = clamped; scale.setValue(clamped); return;
        }
        pinchStartDistRef.current = 0;
        if (Math.abs(gs.dx) + Math.abs(gs.dy) > 6) isDraggingRef.current = true;
        translateX.setValue(committedTX.current + gs.dx);
        translateY.setValue(committedTY.current + gs.dy);
      },
      onPanResponderRelease: (_, gs) => {
        if (draggingPinIdRef.current) {
          const pinId = draggingPinIdRef.current;
          const moved = draggingPinMovedRef.current;
          const finalPos = draggingPinPosRef.current;
          draggingPinIdRef.current = null;
          draggingPinPosRef.current = null;
          draggingPinMovedRef.current = false;
          draggingFirstMoveRef.current = false;
          setDraggingPinIdRef.current(null);
          // Clear timestamp suppress so regular taps work immediately after drag
          suppressPlanTapUntilRef.current = 0;
          if (moved && finalPos) {
            const reserve = reservesRef.current.find(r => r.id === pinId);
            if (reserve) {
              updateReserveFieldsRef.current({ ...reserve, planX: planPercent(finalPos.x), planY: planPercent(finalPos.y) }, 'placement');
            }
          } else {
            setFocusedPinIdRef.current(pinId);
            if (focusedPinTimerRef.current) clearTimeout(focusedPinTimerRef.current);
            focusedPinTimerRef.current = setTimeout(() => { setFocusedPinIdRef.current(null); }, 5000);
          }
          setTimeout(() => { isDraggingRef.current = false; }, 80);
          return;
        }
        if (isPinchingRef.current) {
          pinchStartDistRef.current = 0; isPinchingRef.current = false;
          setDisplayScale(lastScale.current);
          setTimeout(() => { isDraggingRef.current = false; }, 80); return;
        }
        committedTX.current = committedTX.current + gs.dx;
        committedTY.current = committedTY.current + gs.dy;
        setTimeout(() => { isDraggingRef.current = false; }, 50);
      },
      // System cancelled the gesture (incoming call, notification, etc.) — always clean up
      onPanResponderTerminate: () => {
        if (draggingPinIdRef.current) {
          draggingPinIdRef.current = null;
          draggingPinPosRef.current = null;
          draggingPinMovedRef.current = false;
          draggingFirstMoveRef.current = false;
          setDraggingPinIdRef.current(null);
          suppressPlanTapUntilRef.current = 0;
        }
        isPinchingRef.current = false;
        pinchStartDistRef.current = 0;
        isDraggingRef.current = false;
      },
      onPanResponderTerminationRequest: () => true,
    })
  ).current;

  function zoomIn() {
    const next = Math.min(lastScale.current * 1.3, 4);
    lastScale.current = next; setDisplayScale(next);
    Animated.spring(scale, { toValue: next, useNativeDriver: true }).start();
  }
  function zoomOut() {
    const next = Math.max(lastScale.current / 1.3, 0.5);
    lastScale.current = next; setDisplayScale(next);
    Animated.spring(scale, { toValue: next, useNativeDriver: true }).start();
  }
  function resetView() {
    lastScale.current = 1; committedTX.current = 0; committedTY.current = 0;
    setDisplayScale(1);
    Animated.parallel([
      Animated.spring(scale, { toValue: 1, useNativeDriver: true }),
      Animated.spring(translateX, { toValue: 0, useNativeDriver: true }),
      Animated.spring(translateY, { toValue: 0, useNativeDriver: true }),
    ]).start();
  }

  // ── Mode placement : pose / déplacement / validation de la pastille ────────
  // Un tap pose (ou déplace) la pastille provisoire ; « Valider » l'enregistre.
  // NB : on n'utilise PAS le mécanisme focusedPinId pour la pastille provisoire —
  // les viewers interceptent le tap suivant pour « défocaliser » (un tap sur
  // deux serait avalé pendant l'ajustement).
  function handlePlacementTap(px: number, py: number) {
    const point = planPoint(px, py);
    if (!currentPlanId || !point) return;
    setPlacementDraft({ ...point, planId: currentPlanId });
    if (Platform.OS !== 'web') Haptics.selectionAsync().catch(() => {});
  }

  function confirmPlacement() {
    const point = confirmedPoint(placementDraft, currentPlanId, placingNew, permissions, canMovePins);
    if (!point || !placementReserve || !currentPlan) return;
    if (placingNew) {
      cancelPlacement();
      createAtPoint(point.x, point.y);
      return;
    }
    updateReserveFields({
      ...placementReserve,
      planId: point.planId,
      planNumber: numberAfterPlacement(placementReserve, point.planId),
      planX: point.x,
      planY: point.y,
    }, 'placement');
    const placedId = placementReserve.id;
    setPlacementReserveId(null);
    setPlacementDraft(null);
    setHighlightedReserveId(placedId);
    startFocusedPinTimer(placedId, 6000);
    if (Platform.OS !== 'web') {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
    }
  }

  function cancelPlacement() {
    setPlacementReserveId(null);
    setPlacementDraft(null);
    setFocusedPinId(null);
  }

  function createAtPoint(x: number, y: number) {
    const point = planPoint(x, y);
    if (!permissions.canCreate || !point) return;
    router.push({
      pathname: '/reserve/new',
      params: {
        planId: currentPlanId ?? '', chantierId: activeChantierId ?? '',
        planX: String(point.x), planY: String(point.y),
        building: currentPlan?.building ?? '', level: currentPlan?.level ?? '',
        buildingId: currentPlan?.buildingId ?? '', levelId: currentPlan?.levelId ?? '',
      },
    } as any);
  }

  function handlePlanTap(e: any) {
    if (suppressNextPlanTapRef.current) { suppressNextPlanTapRef.current = false; return; }
    if (Date.now() < suppressPlanTapUntilRef.current) return;
    if (isDraggingRef.current) return;
    const { locationX, locationY, pageX, pageY } = e.nativeEvent;
    const totalMove = Math.abs((pageX ?? 0) - touchStartXRef.current) + Math.abs((pageY ?? 0) - touchStartYRef.current);
    if (totalMove > 8) return;
    if (locationX === undefined || locationY === undefined) return;
    if (dynW <= 0 || dynH <= 0) return;
    const px = planPercent((locationX / dynW) * 100);
    const py = planPercent((locationY / dynH) * 100);
    // Mode placement : le tap pose la pastille provisoire au lieu de créer une réserve.
    if (placementReserveId) { handlePlacementTap(px, py); return; }
    if (focusedPinId) { setFocusedPinId(null); return; }
    if (!permissions.canCreate) return;
    router.push({
      pathname: '/reserve/new',
      params: { planId: currentPlanId ?? '', chantierId: activeChantierId ?? '', planX: String(px), planY: String(py), building: currentPlan?.building ?? '', level: currentPlan?.level ?? '', buildingId: currentPlan?.buildingId ?? '', levelId: currentPlan?.levelId ?? '' },
    } as any);
  }

  function handleWebPlanClick(e: any) {
    if (suppressNextPlanTapRef.current) { suppressNextPlanTapRef.current = false; return; }
    if (Date.now() < suppressPlanTapUntilRef.current) return;
    if (isDraggingRef.current) return;
    const rect = e.currentTarget?.getBoundingClientRect?.();
    if (!rect) return;
    const locationX = e.clientX - rect.left;
    const locationY = e.clientY - rect.top;
    if (rect.width <= 0 || rect.height <= 0) return;
    const px = planPercent((locationX / rect.width) * 100);
    const py = planPercent((locationY / rect.height) * 100);
    // Mode placement : le clic pose la pastille provisoire au lieu de créer une réserve.
    if (placementReserveId) { handlePlacementTap(px, py); return; }
    if (focusedPinId) { setFocusedPinId(null); return; }
    if (!permissions.canCreate) return;
    router.push({
      pathname: '/reserve/new',
      params: { planId: currentPlanId ?? '', chantierId: activeChantierId ?? '', planX: String(px), planY: String(py), building: currentPlan?.building ?? '', level: currentPlan?.level ?? '', buildingId: currentPlan?.buildingId ?? '', levelId: currentPlan?.levelId ?? '' },
    } as any);
  }

  function handleSelectPlan(planId: string) {
    if (!placementReserveId && !annotating && !importing && AppState.currentState === 'active') {
      selection?.select(chantierPlans.find(plan => plan.id === planId));
    }
    if (planId === currentPlanId) return;
    setSelected(null);
    setPanelView('list');
    setHighlightedReserveId(null);
    setShowVersionHistory(false);
    setPdfZoomPct(100);
    setAnnotating(false);
    pendingPlanFocusRef.current = null;
    readyPlanIdRef.current = null;
    if (focusedPinTimerRef.current) {
      clearTimeout(focusedPinTimerRef.current);
      focusedPinTimerRef.current = null;
    }
    setFocusedPinId(null);
    // Changement de plan pendant le placement : le mode reste actif (l'utilisateur
    // peut préférer un autre niveau) mais la position provisoire repart de zéro.
    setPlacementDraft(null);
    setActivePlanId(planId);
    setDisplayScale(1);
    lastScale.current = 1;
    committedTX.current = 0; committedTY.current = 0;
    scale.setValue(1); translateX.setValue(0); translateY.setValue(0);
    setCompanyFilter('all'); setLevelFilter('all'); setStatusFilter('all');
  }

  // File uploads happen before the mutation hook. Do not upload a file that
  // cannot be attached to a plan, including after a change of organization.
  function blockLegacyFileChange() {
    if (!planSqlBlocked()) return false;
    Alert.alert('Modification suspendue', 'Les changements de fichiers et de versions ne sont pas disponibles sur ce chantier.');
    return true;
  }

  async function handleImportPlan() {
    if (blockLegacyFileChange()) return;
    if (!currentPlanId || !currentPlan) return;
    setImporting(true);
    try {
      const result = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true, multiple: false,
        type: ['image/*', 'application/pdf', '*/*'],
      });
      if (!result.canceled && result.assets[0]) {
        const asset = result.assets[0];
        const docName = asset.name;
        const docExt = docName.split('.').pop()?.toLowerCase() ?? '';
        const isImg = isImage(docName);
        const isPdfFile = docExt === 'pdf';
        const isDxf = docExt === 'dxf';
        if (!isImg && !isPdfFile && !isDxf) {
          Alert.alert(t('plansScreen.alerts.unsupportedFormatTitle'), t('plansScreen.alerts.unsupportedImportFormat'));
          return;
        }
        if (isDxf) {
          const dxfResp = await fetch(asset.uri);
          const dxfText = await dxfResp.text();
          const parsed = parseDxf(dxfText);
          if (parsed.entities.length === 0) {
            Alert.alert(t('plansScreen.alerts.emptyDxfTitle'), t('plansScreen.alerts.emptyDxf'));
            return;
          }
          if (blockLegacyFileChange()) return;
          const { url: dxfStorageUrl, error: dxfUploadError } = await uploadDocumentDetailed(asset.uri, `plan_dxf_${currentPlanId}_${docName}`, 'application/octet-stream');
          const dxfUri = dxfStorageUrl ?? asset.uri;
          setDxfData(prev => ({ ...prev, [currentPlanId]: parsed }));
          updateSitePlan({ ...currentPlan, uri: dxfUri, fileType: 'dxf', dxfName: docName, size: formatSize(asset.size) });
          if (dxfStorageUrl) {
            Alert.alert(t('plansScreen.alerts.dxfImportedTitle'), t('plansScreen.alerts.dxfImported', { count: parsed.entities.length, name: docName }));
          } else {
            Alert.alert(
              t('plansScreen.alerts.dxfImportedLocalTitle'),
              t('plansScreen.alerts.dxfImportedLocal', { count: parsed.entities.length, name: docName, error: dxfUploadError ?? t('common.unknown') }),
              [{ text: t('common.ok') }]
            );
          }
          return;
        }
        if (blockLegacyFileChange()) return;
        const { url: storageUrl, error: uploadError } = await uploadDocumentDetailed(asset.uri, `plan_${currentPlanId}_${docName}`, asset.mimeType ?? undefined);
        const finalUri = storageUrl ?? asset.uri;
        setDxfData(prev => {
          const next = { ...prev };
          delete next[currentPlanId];
          return next;
        });
        updateSitePlan({ ...currentPlan, uri: finalUri, fileType: isPdfFile ? 'pdf' : 'image', size: formatSize(asset.size) });
        if (storageUrl) {
          Alert.alert(t('plansScreen.alerts.planImportedTitle'), t('plansScreen.alerts.planImported'));
        } else {
          Alert.alert(
            t('plansScreen.alerts.planImportedLocalTitle'),
            t('plansScreen.alerts.planImportedLocal', { error: uploadError ?? t('common.unknown') }),
            [{ text: t('common.ok') }]
          );
        }
      }
    } catch {
      Alert.alert(t('common.error'), t('plansScreen.alerts.importPlanFailed'));
    } finally {
      setImporting(false);
    }
  }

  function handleRemovePlan() {
    if (!currentPlan?.uri) return;
    Alert.alert(t('plansScreen.alerts.replacePlanTitle'), t('plansScreen.alerts.replacePlanMessage'), [
      { text: t('common.cancel'), style: 'cancel' },
      { text: t('plansScreen.actions.replace'), style: 'destructive', onPress: handleImportPlan },
    ]);
  }

  function openRevisionModal() {
    if (blockLegacyFileChange()) return;
    if (!currentPlan) return;
    const siblings = chantierPlans.filter(p => p.id === currentPlan.id || p.parentPlanId === currentPlan.id || currentPlan.parentPlanId === p.id);
    const nextCode = `R${String(siblings.length + 1).padStart(2, '0')}`;
    setRevisionModal({ visible: true, code: nextCode, note: '' });
    setShowVersionHistory(false);
  }

  async function handleCreateRevision() {
    if (blockLegacyFileChange()) return;
    if (!currentPlan || !revisionModal.code.trim()) return;
    setImporting(true);
    setRevisionModal(prev => ({ ...prev, visible: false }));
    try {
      const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false, type: ['image/*', 'application/pdf', '*/*'] });
      if (!result.canceled && result.assets[0]) {
        const asset = result.assets[0];
        const docExt = asset.name.split('.').pop()?.toLowerCase() ?? '';
        if (!isImage(asset.name) && docExt !== 'pdf' && docExt !== 'dxf') {
          Alert.alert(t('plansScreen.alerts.unsupportedFormatTitle'), t('plansScreen.alerts.unsupportedRevisionFormat'));
          return;
        }
        const revDocExt = asset.name.split('.').pop()?.toLowerCase() ?? '';
        if (blockLegacyFileChange()) return;
        const { url: storageUrl, error: revUploadError } = await uploadDocumentDetailed(
          asset.uri,
          `plan_rev_${genId()}_${asset.name}`,
          revDocExt === 'dxf' ? 'application/octet-stream' : asset.mimeType ?? undefined,
        );
        if (!storageUrl) {
          Alert.alert(
            t('plansScreen.alerts.localStorageTitle'),
            t('plansScreen.alerts.revisionLocalOnly', { error: revUploadError ?? t('common.unknown') }),
            [{ text: t('common.continue') }]
          );
        }
        const finalUri = storageUrl ?? asset.uri;
        const newPlan: SitePlan = {
          id: genId(), chantierId: currentPlan.chantierId,
          name: `${currentPlan.name} — ${revisionModal.code.trim()}`,
          building: currentPlan.building, level: currentPlan.level,
          buildingId: currentPlan.buildingId, levelId: currentPlan.levelId,
          uri: finalUri, fileType: revDocExt === 'pdf' ? 'pdf' : isImage(asset.name) ? 'image' : 'dxf',
          size: formatSize(asset.size), uploadedAt: formatDateFR(new Date()),
          revisionCode: revisionModal.code.trim(),
          revisionNote: revisionModal.note.trim() || undefined,
          parentPlanId: currentPlan.id, isLatestRevision: true,
        };
        addSitePlanVersion(currentPlan.id, newPlan);
        setActivePlanId(newPlan.id);
        const openMarkersCount = reserves.filter(r => r.planId === currentPlan.id && r.status !== 'closed').length;
        if (openMarkersCount > 0) {
          Alert.alert(t('plansScreen.alerts.revisionCreatedTitle'), t('plansScreen.alerts.revisionCreatedWithMarkers', { code: revisionModal.code.trim(), count: openMarkersCount }), [
            { text: t('plansScreen.actions.ignore'), style: 'cancel' },
            { text: t('plansScreen.actions.migrateCount', { count: openMarkersCount }), onPress: () => {
              const count = migrateReservesToPlan(currentPlan.id, newPlan.id);
              Alert.alert(t('plansScreen.alerts.migrationDoneTitle'), t('plansScreen.alerts.migrationDone', { count }));
            }},
          ]);
        } else {
          Alert.alert(t('plansScreen.alerts.revisionCreatedTitle'), t('plansScreen.alerts.revisionCreated', { code: revisionModal.code.trim() }));
        }
      }
    } catch { Alert.alert(t('common.error'), t('plansScreen.alerts.createRevisionFailed')); }
    finally { setImporting(false); }
  }

  function handleAddPlan() {
    if (blockLegacyFileChange()) return;
    if (!activeChantierId) return;
    const bldg = chantierHierarchyBuildings.find(b => b.id === selectedBuilding);
    const lvl = bldg?.levels.find(l => l.id === selectedLevel);
    setNewPlanModal({
      visible: true, name: '',
      building: bldg?.name ?? '',
      buildingId: bldg?.id,
      level: lvl?.name ?? '',
      levelId: lvl?.id,
    });
  }

  function handleDeletePlanFile() {
    if (blockLegacyFileChange()) return;
    if (!currentPlan?.uri) return;
    Alert.alert(
      t('plansScreen.alerts.removeFileTitle'),
      t('plansScreen.alerts.removeFileMessage'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('plansScreen.actions.remove'),
          style: 'destructive',
          onPress: () => {
            setDxfData(prev => {
              const next = { ...prev };
              delete next[currentPlan!.id];
              return next;
            });
            updateSitePlan({
              ...currentPlan!,
              uri: undefined,
              fileType: undefined,
              dxfName: undefined,
              size: undefined,
            });
          },
        },
      ]
    );
  }

  function handleDeletePlan() {
    if (blockLegacyFileChange()) return;
    if (!currentPlanId || !currentPlan) return;
    const linkedReserves = reserves.filter(r => r.planId === currentPlanId);
    const msg = linkedReserves.length > 0
      ? t('plansScreen.alerts.deletePlanWithReserves', { name: currentPlan.name, count: linkedReserves.length })
      : t('plansScreen.alerts.deletePlanMessage', { name: currentPlan.name });
    Alert.alert(t('plansScreen.alerts.deletePlanTitle'), msg, [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'),
        style: 'destructive',
        onPress: () => {
          linkedReserves.forEach(r => {
            updateReserveFields({ ...r, planId: undefined, planNumber: null, planX: undefined, planY: undefined }, 'placement');
          });
          deleteSitePlan(currentPlanId);
          setDxfData(prev => {
            const next = { ...prev };
            delete next[currentPlanId];
            return next;
          });
          setActivePlanId(null);
          setSelected(null);
        },
      },
    ]);
  }

  async function importFileForNewPlan() {
    if (blockLegacyFileChange()) return;
    setNewPlanModal(p => ({ ...p, uploading: true }));
    try {
      const result = await DocumentPicker.getDocumentAsync({
        copyToCacheDirectory: true, multiple: false,
        type: ['image/*', 'application/pdf', '*/*'],
      });
      if (!result.canceled && result.assets[0]) {
        const asset = result.assets[0];
        const docName = asset.name ?? `plan_${genId()}`;
        const ext = docName.split('.').pop()?.toLowerCase() ?? '';
        const isDxf = ext === 'dxf';
        const isPdfFile = ext === 'pdf' || asset.mimeType === 'application/pdf';
        const fileType: 'pdf' | 'image' | 'dxf' = isDxf ? 'dxf' : isPdfFile ? 'pdf' : 'image';
        const mimeType = isDxf ? 'application/octet-stream' : (asset.mimeType ?? undefined);
        if (blockLegacyFileChange()) {
          setNewPlanModal(p => ({ ...p, uploading: false }));
          return;
        }
        const { url: storageUrl } = await uploadDocumentDetailed(asset.uri, `plan_new_${genId()}_${docName}`, mimeType);
        const finalUri = storageUrl ?? asset.uri;
        const autoName = docName.replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').trim();
        setNewPlanModal(p => ({
          ...p, uploading: false,
          uri: finalUri, size: formatSize(asset.size), fileType,
          name: p.name.trim() ? p.name : autoName,
        }));
      } else {
        setNewPlanModal(p => ({ ...p, uploading: false }));
      }
    } catch {
      setNewPlanModal(p => ({ ...p, uploading: false }));
      Alert.alert(t('common.error'), t('plansScreen.alerts.importFileFailed'));
    }
  }

  function handleConfirmNewPlan() {
    if (blockLegacyFileChange()) return;
    if (!activeChantierId || !newPlanModal.name.trim() || !newPlanModal.uri) return;
    const newPlan: SitePlan = {
      id: genId(), chantierId: activeChantierId,
      name: newPlanModal.name.trim(),
      building: newPlanModal.building.trim() || undefined,
      level: newPlanModal.level.trim() || undefined,
      buildingId: newPlanModal.buildingId || undefined,
      levelId: newPlanModal.levelId || undefined,
      uploadedAt: formatDateFR(new Date()),
      uri: newPlanModal.uri,
      size: newPlanModal.size,
      fileType: newPlanModal.fileType,
    };
    addSitePlan(newPlan);
    setActivePlanId(newPlan.id);
    selectPlanScope(newPlan);
    setNewPlanModal({ visible: false, name: '', building: '', level: '' });
  }

  const isPlanFile = !!(currentPlan?.uri) && currentPlan?.fileType !== 'dxf';
  const isPlanPdfPlan = isPlanPdf(currentPlan);
  const isImagePlan = currentPlan?.fileType === 'image' || (!!currentPlan?.uri && !isPlanPdfPlan && currentPlan?.fileType !== 'dxf' && isImage(currentPlan.uri!));
  const hasDxf = !!(currentPlanId && dxfData[currentPlanId]);
  const currentZoomPct = isPlanFile ? `${pdfZoomPct}%` : `${Math.round(displayScale * 100)}%`;

  useEffect(() => {
    if (isPlanFile || !focusedPinId) return;
    const target = planReserves.find(r => r.id === focusedPinId && r.planX != null && r.planY != null);
    if (!target) return;
    const nextScale = Math.min(4, Math.max(lastScale.current, 2));
    const targetTX = dynW * (0.5 - target.planX! / 100) * nextScale;
    const targetTY = dynH * (0.5 - target.planY! / 100) * nextScale;
    lastScale.current = nextScale;
    committedTX.current = targetTX;
    committedTY.current = targetTY;
    setDisplayScale(nextScale);
    Animated.parallel([
      Animated.spring(scale, { toValue: nextScale, useNativeDriver: true }),
      Animated.spring(translateX, { toValue: targetTX, useNativeDriver: true }),
      Animated.spring(translateY, { toValue: targetTY, useNativeDriver: true }),
    ]).start();
  }, [dynH, dynW, focusedPinId, isPlanFile, planReserves, scale, translateX, translateY]);

  function doZoom(type: 'in' | 'out' | 'reset') {
    if (isPlanFile) {
      if (type === 'in') pdfViewerRef.current?.zoomIn();
      else if (type === 'out') pdfViewerRef.current?.zoomOut();
      else pdfViewerRef.current?.resetView();
    } else {
      if (type === 'in') zoomIn();
      else if (type === 'out') zoomOut();
      else resetView();
    }
  }

  const allVersions = useMemo(() => {
    if (!currentPlan) return [];
    // Walk up to find the root of this version family
    let root = currentPlan;
    const visited = new Set<string>();
    while (root.parentPlanId && !visited.has(root.id)) {
      visited.add(root.id);
      const parent = chantierPlans.find(p => p.id === root.parentPlanId);
      if (!parent) break;
      root = parent;
    }
    // BFS from root to collect every version in the tree
    const family: typeof chantierPlans = [];
    const queue = [root.id];
    const seen = new Set<string>();
    while (queue.length > 0) {
      const id = queue.shift()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const plan = chantierPlans.find(p => p.id === id);
      if (plan) {
        family.push(plan);
        chantierPlans.filter(p => p.parentPlanId === id).forEach(child => queue.push(child.id));
      }
    }
    return family.sort((a, b) => (b.revisionNumber ?? 0) - (a.revisionNumber ?? 0));
  }, [currentPlan, chantierPlans]);

  if (isLoading && (!activeChantierId || chantierPlans.length === 0)) {
    return (
      <View style={[styles.container, { alignItems: 'center', justifyContent: 'center' }]}>
        <ActivityIndicator size="large" color={C.primary} />
      </View>
    );
  }

  if (!activeChantierId || chantierPlans.length === 0) {
    const noChantier = !activeChantierId;
    const hasStructure = chantierHierarchyBuildings.length > 0;

    const newPlanModalJSX = (
      <Modal visible={newPlanModal.visible} transparent animationType="fade" onRequestClose={() => setNewPlanModal({ visible: false, name: '', building: '', level: '' })}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setNewPlanModal({ visible: false, name: '', building: '', level: '' })}>
          <TouchableOpacity activeOpacity={1} style={[styles.modalCard, { marginBottom: kbHeight }]} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <View style={[styles.modalPin, { backgroundColor: C.primary }]}><Ionicons name="map-outline" size={14} color="#fff" /></View>
              <View style={{ flex: 1 }}><Text style={styles.modalTitle}>{t('plansScreen.newPlan.title')}</Text><Text style={styles.modalMeta}>{t('plansScreen.newPlan.subtitle')}</Text></View>
              <TouchableOpacity onPress={() => setNewPlanModal({ visible: false, name: '', building: '', level: '' })}><Ionicons name="close" size={20} color={C.textMuted} /></TouchableOpacity>
            </View>

            {/* Import en premier — B1 */}
            {newPlanModal.uri ? (
              <View style={styles.newPlanFileChip}>
                <View style={styles.newPlanFileChipIcon}>
                  <Ionicons
                    name={newPlanModal.fileType === 'pdf' ? 'document-text-outline' : newPlanModal.fileType === 'dxf' ? 'cube-outline' : 'image-outline'}
                    size={18} color={C.closed}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.newPlanFileChipName}>
                    {newPlanModal.fileType === 'pdf' ? 'PDF' : newPlanModal.fileType === 'dxf' ? 'DXF' : t('plansScreen.fileTypes.image')} {t('plansScreen.newPlan.imported')}{newPlanModal.size ? ` · ${newPlanModal.size}` : ''}
                  </Text>
                  <Text style={styles.newPlanFileChipSub}>{t('plansScreen.newPlan.tapToChange')}</Text>
                </View>
                <TouchableOpacity onPress={importFileForNewPlan}>
                  <Ionicons name="swap-horizontal-outline" size={18} color={C.textMuted} />
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity style={styles.newPlanImportBtn} onPress={importFileForNewPlan} disabled={!!newPlanModal.uploading}>
                {newPlanModal.uploading ? (
                  <ActivityIndicator size="small" color={C.primary} />
                ) : (
                  <>
                    <Ionicons name="cloud-upload-outline" size={22} color={C.primary} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.newPlanImportBtnText}>{t('plansScreen.newPlan.importTypes')}</Text>
                      <Text style={styles.newPlanImportBtnSub}>{t('plansScreen.newPlan.importRequiredHint')}</Text>
                    </View>
                    <View style={styles.newPlanImportRequired}><Text style={styles.newPlanImportRequiredText}>{t('plansScreen.newPlan.required')}</Text></View>
                  </>
                )}
              </TouchableOpacity>
            )}

            <View style={styles.newPlanField}>
              <Text style={styles.newPlanLabel}>{t('plansScreen.newPlan.nameLabel')}</Text>
              <TextInput style={styles.newPlanInput} placeholder={t('plansScreen.newPlan.namePlaceholder')} placeholderTextColor={C.textMuted} value={newPlanModal.name} onChangeText={v => setNewPlanModal(p => ({ ...p, name: v }))} />
            </View>

            {chantierHierarchyBuildings.length > 0 ? (
              <>
                <View style={styles.newPlanField}>
                  <Text style={styles.newPlanLabel}>{t('plansUi.building')}</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                    <View style={{ flexDirection: 'row', gap: 8, paddingVertical: 4 }}>
                      {chantierHierarchyBuildings.map(b => (
                        <TouchableOpacity
                          key={b.id}
                          style={[styles.newPlanChip, newPlanModal.building === b.name && styles.newPlanChipActive]}
                          onPress={() => setNewPlanModal(p => ({ ...p, building: b.name, buildingId: b.id, level: '', levelId: undefined }))}
                        >
                          <Text style={[styles.newPlanChipText, newPlanModal.building === b.name && styles.newPlanChipTextActive]}>{b.name}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </ScrollView>
                </View>
                {levelsForNewPlanBuilding.length > 0 && (
                  <View style={styles.newPlanField}>
                    <Text style={styles.newPlanLabel}>{t('plansUi.planLevel')}</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                      <View style={{ flexDirection: 'row', gap: 8, paddingVertical: 4 }}>
                        {levelsForNewPlanBuilding.map(l => (
                          <TouchableOpacity
                            key={l.id}
                            style={[styles.newPlanChip, newPlanModal.level === l.name && styles.newPlanChipActive]}
                            onPress={() => setNewPlanModal(p => ({ ...p, level: l.name, levelId: l.id }))}
                          >
                            <Text style={[styles.newPlanChipText, newPlanModal.level === l.name && styles.newPlanChipTextActive]}>{l.name}</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    </ScrollView>
                  </View>
                )}
              </>
            ) : (
              <View style={styles.newPlanRow}>
                <View style={[styles.newPlanField, { flex: 1 }]}>
                  <Text style={styles.newPlanLabel}>{t('plansUi.building')}</Text>
                  <TextInput style={styles.newPlanInput} placeholder={t('plansScreen.newPlan.buildingPlaceholder')} placeholderTextColor={C.textMuted} value={newPlanModal.building} onChangeText={v => setNewPlanModal(p => ({ ...p, building: v }))} />
                </View>
                <View style={[styles.newPlanField, { flex: 1 }]}>
                  <Text style={styles.newPlanLabel}>{t('plansUi.planLevel')}</Text>
                  <TextInput style={styles.newPlanInput} placeholder={t('plansScreen.newPlan.levelPlaceholder')} placeholderTextColor={C.textMuted} value={newPlanModal.level} onChangeText={v => setNewPlanModal(p => ({ ...p, level: v }))} />
                </View>
              </View>
            )}

            <TouchableOpacity
              style={[styles.modalOpenBtn, (!newPlanModal.name.trim() || !newPlanModal.uri) && { opacity: 0.5 }]}
              onPress={handleConfirmNewPlan}
              disabled={!newPlanModal.name.trim() || !newPlanModal.uri || !!newPlanModal.uploading}
            >
              <Ionicons name="add-circle-outline" size={16} color={C.primary} />
              <Text style={styles.modalOpenText}>{t('plansScreen.actions.createPlan')}</Text>
            </TouchableOpacity>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>
    );

    // ── Cas 1 : Aucun chantier actif → écran marketing ──────────────────────
    if (noChantier) {
      return (
        <View style={styles.container}>
          <View style={[styles.header, { paddingTop: topPad + 12, paddingLeft: 24, paddingRight: 16, paddingBottom: 6 }]}>
            <Text style={styles.title}>{t('tabs.plans')}</Text>
          </View>
          <ScrollView contentContainerStyle={styles.emptyState} showsVerticalScrollIndicator={false}>
            <View style={styles.emptyIconWrap}>
              <Ionicons name="business-outline" size={44} color={C.primary} />
            </View>
            <Text style={styles.emptyTitle}>{t('plansScreen.empty.noChantierTitle')}</Text>
            <Text style={styles.emptySubtitle}>{t('plansScreen.empty.noChantierSubtitle')}</Text>
            <View style={styles.emptyFeatures}>
              <View style={styles.emptyFeatureRow}>
                <View style={[styles.emptyFeatureDot, { backgroundColor: '#003082' }]}><Ionicons name="map-outline" size={14} color="#fff" /></View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.emptyFeatureTitle}>{t('plansScreen.empty.visualizeTitle')}</Text>
                  <Text style={styles.emptyFeatureDesc}>{t('plansScreen.empty.visualizeDesc')}</Text>
                </View>
              </View>
              <View style={styles.emptyFeatureRow}>
                <View style={[styles.emptyFeatureDot, { backgroundColor: '#059669' }]}><Ionicons name="layers-outline" size={14} color="#fff" /></View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.emptyFeatureTitle}>{t('plansScreen.empty.hierarchyTitle')}</Text>
                  <Text style={styles.emptyFeatureDesc}>{t('plansScreen.empty.hierarchyDesc')}</Text>
                </View>
              </View>
              <View style={styles.emptyFeatureRow}>
                <View style={[styles.emptyFeatureDot, { backgroundColor: '#7C3AED' }]}><Ionicons name="print-outline" size={14} color="#fff" /></View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.emptyFeatureTitle}>{t('plansScreen.empty.exportTitle')}</Text>
                  <Text style={styles.emptyFeatureDesc}>{t('plansScreen.empty.exportDesc')}</Text>
                </View>
              </View>
            </View>
            <TouchableOpacity style={styles.emptyBtn} onPress={() => router.push('/chantier/new' as any)}>
              <Ionicons name="add-circle-outline" size={16} color="#fff" />
              <Text style={styles.emptyBtnText}>{t('plansScreen.actions.createChantier')}</Text>
            </TouchableOpacity>
          </ScrollView>
        </View>
      );
    }

    // ── Cas 2 : Chantier actif + structure définie + 0 plans → arborescence ─
    if (hasStructure) {
      return (
        <View style={styles.container}>
          <View style={[styles.header, { paddingTop: topPad + 8 }]}>
            <View style={styles.headerTop}>
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>{t('tabs.plans')}</Text>
                {activeChantier && (
                  <TouchableOpacity style={styles.chantierLabelRow} onPress={openChantierSwitcher} activeOpacity={0.7}>
                    <Text style={styles.chantierLabel} numberOfLines={1}>{activeChantier.name}</Text>
                    <Ionicons name="chevron-down" size={11} color={C.textMuted} />
                  </TouchableOpacity>
                )}
              </View>
              {permissions.canCreate && (
                <TouchableOpacity style={styles.structureHeaderAddBtn} onPress={handleAddPlan}>
                  <Ionicons name="add" size={15} color={C.primary} />
                  <Text style={styles.structureHeaderAddText}>{t('plansScreen.actions.addPlan')}</Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
          <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }} showsVerticalScrollIndicator={false}>
            <Text style={styles.structureHint}>
              {t('plansScreen.empty.structureHint')}
            </Text>
            {chantierHierarchyBuildings.map(b => (
              <View key={b.id} style={styles.structureBuilding}>
                <View style={styles.structureBuildingHeader}>
                  <Ionicons name="business-outline" size={15} color={C.text} />
                  <Text style={styles.structureBuildingName}>{b.name}</Text>
                </View>
                {b.levels.map(l => (
                  <View key={l.id} style={styles.structureLevelRow}>
                    <Ionicons name="layers-outline" size={13} color={C.textSub} />
                    <Text style={styles.structureLevelName}>{l.name}</Text>
                    {permissions.canCreate && (
                      <TouchableOpacity
                        style={styles.structureLevelAddBtn}
                        onPress={() => setNewPlanModal({ visible: true, name: '', building: b.name, buildingId: b.id, level: l.name, levelId: l.id })}
                      >
                        <Ionicons name="add" size={14} color={C.primary} />
                        <Text style={styles.structureLevelAddText}>{t('plansScreen.actions.addPlanHere')}</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                ))}
              </View>
            ))}
          </ScrollView>
          {newPlanModalJSX}
        </View>
      );
    }

    // ── Cas 3 : Chantier actif + pas de structure + 0 plans → configurer ────
    return (
      <View style={styles.container}>
        <View style={[styles.header, { paddingTop: topPad + 12, paddingLeft: 24, paddingRight: 16, paddingBottom: 6 }]}>
          <Text style={styles.title}>{t('tabs.plans')}</Text>
          {activeChantier && (
            <TouchableOpacity style={styles.chantierLabelRow} onPress={openChantierSwitcher} activeOpacity={0.7}>
              <Text style={styles.chantierLabel} numberOfLines={1}>{activeChantier.name}</Text>
              <Ionicons name="chevron-down" size={11} color={C.textMuted} />
            </TouchableOpacity>
          )}
        </View>
        <ScrollView contentContainerStyle={styles.emptyState} showsVerticalScrollIndicator={false}>
          <View style={styles.emptyIconWrap}>
            <Ionicons name="business-outline" size={44} color={C.primary} />
          </View>
          <Text style={styles.emptyTitle}>{t('plansScreen.empty.configureStructureTitle')}</Text>
          <Text style={styles.emptySubtitle}>
            {t('plansScreen.empty.configureStructureSubtitle')}
          </Text>
          <View style={styles.emptyFeatures}>
            <View style={styles.emptyFeatureRow}>
              <View style={[styles.emptyFeatureDot, { backgroundColor: '#003082' }]}><Ionicons name="git-branch-outline" size={14} color="#fff" /></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.emptyFeatureTitle}>{t('plansScreen.empty.structureFeatureTitle')}</Text>
                <Text style={styles.emptyFeatureDesc}>{t('plansScreen.empty.structureFeatureDesc')}</Text>
              </View>
            </View>
            <View style={styles.emptyFeatureRow}>
              <View style={[styles.emptyFeatureDot, { backgroundColor: '#059669' }]}><Ionicons name="map-outline" size={14} color="#fff" /></View>
              <View style={{ flex: 1 }}>
                <Text style={styles.emptyFeatureTitle}>{t('plansScreen.empty.locationTitle')}</Text>
                <Text style={styles.emptyFeatureDesc}>{t('plansScreen.empty.locationDesc')}</Text>
              </View>
            </View>
          </View>
          <TouchableOpacity style={styles.emptyBtn} onPress={() => router.push('/settings' as any)}>
            <Ionicons name="settings-outline" size={16} color="#fff" />
            <Text style={styles.emptyBtnText}>{t('plansScreen.actions.configureSettings')}</Text>
          </TouchableOpacity>
        </ScrollView>
        {newPlanModalJSX}
      </View>
    );
  }

  const hasVersions = allVersions.length > 0 || currentPlan?.revisionCode;
  const canAddOnPlan = permissions.canCreate && !!currentPlan && !placementReserveId && !annotating;
  const { compact, landscape, inline, showLabels, progressInMenu, showProgressLabel } = planLayout;
  const usePicker = planLayout.usePicker || filteredPlans.length * 230 + 200 > availableWidth;
  const showProgress = !!(currentPlan?.uri && canTrackPdfPlan(currentPlan));
  const pinControlsInline = planLayout.pinControlsInline;
  const hasPlanActions = !!((hasPlanPins && !pinControlsInline) || hasVersions || (currentPlanId && (permissions.canCreate || permissions.canDelete))
    || (showProgress && progressInMenu));
  const openProgress = () => {
    if (!currentPlan) return;
    setShowPlanActions(false);
    router.push({ pathname: '/plan-progress', params: { planId: currentPlan.id } });
  };
  const openPlans = () => setPickerOpen(true);
  function selectFromAllPlans(plan: SitePlan, site: boolean) {
    if (site) selectPlanScope(plan);
    handleSelectPlan(plan.id);
    setPickerOpen(false);
    setShowVersionHistory(false);
  }
  const pinSizeControls = hasPlanPins ? (
    <View style={styles.pinSizeRow}>
      {focusedPinId && (
        <Text style={{ maxWidth: 44, fontSize: 10, color: C.primary, fontFamily: 'Inter_600SemiBold', marginRight: 2 }}>
          #{pinNumberMap.get(focusedPinId) ?? '…'}
        </Text>
      )}
      {(() => {
        const indivScale = focusedPinId ? (pinSizes[focusedPinId] ?? 1.0) : null;
        const minusDisabled = focusedPinId ? (indivScale! <= 0.25) : pinSizeScale <= 0.25;
        const plusDisabled  = focusedPinId ? (indivScale! >= 3.0) : pinSizeScale >= 2.5;
        return (
          <>
            <TouchableOpacity
              style={[styles.pinSizeBtn, minusDisabled && { opacity: 0.35 }]}
              onPress={() => changePinSize(-0.25)}
              accessibilityRole="button" disabled={minusDisabled}
              accessibilityLabel={focusedPinId ? t('plansScreen.a11y.decreasePin') : t('plansScreen.a11y.decreasePins')}
            >
              <Ionicons name="remove-circle-outline" size={18} color={focusedPinId ? '#FBBF24' : C.textSub} />
            </TouchableOpacity>
            <Ionicons name="ellipse" size={9} color={focusedPinId ? '#FBBF24' : C.primary} />
            <TouchableOpacity
              style={[styles.pinSizeBtn, plusDisabled && { opacity: 0.35 }]}
              onPress={() => changePinSize(0.25)}
              accessibilityRole="button" disabled={plusDisabled}
              accessibilityLabel={focusedPinId ? t('plansScreen.a11y.increasePin') : t('plansScreen.a11y.increasePins')}
            >
              <Ionicons name="add-circle-outline" size={18} color={focusedPinId ? '#FBBF24' : C.textSub} />
            </TouchableOpacity>
          </>
        );
      })()}
    </View>
  ) : null;

  return (
    <View style={[styles.container, { marginLeft: insets.left, marginRight: insets.right }]}
      onLayout={({ nativeEvent: { layout } }) => {
        if (layout.width > 0) setAvailableWidth(layout.width);
        if (layout.height > 0) setAvailableHeight(layout.height);
      }}>
      {!fullscreen && !placementReserveId && !landscape && (
        <View style={[styles.header, { paddingTop: topPad + 4 }]}>
          <View style={styles.headerTop}>
            <View style={[styles.pageIdentity, fontScale > 1.4 && styles.stackedIdentity]}>
              <Text style={styles.title} accessibilityRole="header">{t('tabs.plans')}</Text>
              {activeChantier && (
                <TouchableOpacity style={styles.chantierLabelRow} onPress={openChantierSwitcher} activeOpacity={0.7}
                  accessibilityRole="button" accessibilityLabel={t('plansScreen.a11y.activeChantier', { name: activeChantier.name })}>
                  <Text style={styles.chantierLabel} numberOfLines={1}>{activeChantier.name}</Text>
                  <Ionicons name="chevron-down" size={12} color={C.primary} />
                </TouchableOpacity>
              )}
            </View>
            <TouchableOpacity style={styles.filterBtn}
              accessibilityRole="button"
              onPress={() => setFiltersDraft({ ...appliedFilters, layers: [...currentVisibleLayers] })}
              accessibilityLabel={t('plansScreen.a11y.filters', { count: activeFilters })}>
              <View style={[styles.filterFace, (showFilters || activeFilters > 0) && styles.filterBtnActive]}>
                <Ionicons name="options-outline" size={16} color={C.primary} />
                {fontScale <= 1.4 && <Text style={styles.filterBtnText}>{t('plansUi.filters')}</Text>}
                {activeFilters > 0 && (
                  <View style={styles.filterBadge}><Text style={styles.filterBadgeText}>{activeFilters}</Text></View>
                )}
              </View>
            </TouchableOpacity>
          </View>
          {!compact && usePicker && ((showBuildingChips && !showBuildingRail) || !!activeBuildingForLevels?.levels.length) && (
            <View style={styles.scopePickers}>
              {showBuildingChips && !showBuildingRail && (
                <TouchableOpacity style={styles.scopePicker} accessibilityRole="button"
                  accessibilityLabel={t('plansScreen.a11y.viewAllBuildings', { count: chantierHierarchyBuildings.length })}
                  onPress={() => setBuildingPickerOpen(true)}>
                  <View style={styles.scopeFace}>
                    <Ionicons name="business-outline" size={16} color={C.primary} />
                    <Text style={styles.scopePickerText} numberOfLines={1}>
                      {selectedBuilding === '__none__' ? t('plansScreen.general')
                        : activeBuildingForLevels?.name ?? t('plansScreen.buildingRail.allBuildings')}
                    </Text>
                    <Ionicons name="chevron-down" size={14} color={C.primary} />
                  </View>
                </TouchableOpacity>
              )}
              {activeBuildingForLevels && activeBuildingForLevels.levels.length > 0 && (
                <TouchableOpacity style={styles.scopePicker} accessibilityRole="button"
                  accessibilityLabel={t('plansScreen.a11y.viewAllLevels', { count: activeBuildingForLevels.levels.length })}
                  onPress={() => setLevelPickerOpen(true)}>
                  <View style={styles.scopeFace}>
                    <Ionicons name="layers-outline" size={16} color={C.primary} />
                    <Text style={styles.scopePickerText} numberOfLines={1}>
                      {activeBuildingForLevels.levels.find(l => l.id === selectedLevel)?.name ?? t('levelPicker.allLevels')}
                    </Text>
                    <Ionicons name="chevron-down" size={14} color={C.primary} />
                  </View>
                </TouchableOpacity>
              )}
            </View>
          )}
          {!compact && !usePicker && <>
          {/* Hierarchy navigation — building chips (masqué si 1 seul bâtiment et aucun plan orphelin) */}
          {showBuildingChips && !showBuildingRail && !useHybridPicker && (
            <View style={styles.hierarchyRow}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hierarchyChips}>
                {chantierHierarchyBuildings.map(b => (
                  <TouchableOpacity
                    key={b.id}
                    style={[styles.hierarchyChip, selectedBuilding === b.id && styles.hierarchyChipActive]}
                    onPress={() => handleSelectBuilding(b.id)}
                  >
                    <Ionicons name="business-outline" size={11} color={selectedBuilding === b.id ? C.primary : C.textSub} />
                    <Text style={[styles.hierarchyChipText, selectedBuilding === b.id && styles.hierarchyChipTextActive]}>{b.name}</Text>
                  </TouchableOpacity>
                ))}
                {hasOrphanPlans && (
                  <TouchableOpacity
                    style={[styles.hierarchyChip, selectedBuilding === '__none__' && styles.hierarchyChipActive]}
                    onPress={handleSelectOrphanPlans}
                  >
                    <Ionicons name="layers-outline" size={11} color={selectedBuilding === '__none__' ? C.primary : C.textSub} />
                    <Text style={[styles.hierarchyChipText, selectedBuilding === '__none__' && styles.hierarchyChipTextActive]}>{t('plansScreen.general')}</Text>
                  </TouchableOpacity>
                )}
              </ScrollView>
            </View>
          )}

          {/* Hierarchy navigation — hybrid (récents + Tous · N) pour chantiers à plusieurs bâtiments */}
          {showBuildingChips && !showBuildingRail && useHybridPicker && (
            <View style={styles.hierarchyRow}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hierarchyChips}>
                {visibleRecentChips.map(b => {
                  const isActive = selectedBuilding === b.id;
                  return (
                    <TouchableOpacity
                      key={b.id}
                      style={[styles.hierarchyChip, isActive && styles.hierarchyChipActive]}
                      onPress={() => handleSelectBuilding(b.id)}
                    >
                      <Ionicons name="business-outline" size={11} color={isActive ? C.primary : C.textSub} />
                      <Text
                        style={[styles.hierarchyChipText, isActive && styles.hierarchyChipTextActive]}
                        numberOfLines={1}
                      >
                        {b.name}
                      </Text>
                      {b.reserveCount > 0 && (
                        <View style={styles.hierarchyChipBadge}>
                          <Text style={styles.hierarchyChipBadgeText}>{b.reserveCount}</Text>
                        </View>
                      )}
                    </TouchableOpacity>
                  );
                })}
                {hasOrphanPlans && (
                  <TouchableOpacity
                    style={[styles.hierarchyChip, selectedBuilding === '__none__' && styles.hierarchyChipActive]}
                    onPress={handleSelectOrphanPlans}
                  >
                    <Ionicons name="layers-outline" size={11} color={selectedBuilding === '__none__' ? C.primary : C.textSub} />
                    <Text style={[styles.hierarchyChipText, selectedBuilding === '__none__' && styles.hierarchyChipTextActive]}>{t('plansScreen.general')}</Text>
                  </TouchableOpacity>
                )}
                <TouchableOpacity
                  style={[styles.hierarchyChipAll, selectedBuilding === 'all' && styles.hierarchyChipAllActive]}
                  onPress={() => setBuildingPickerOpen(true)}
                  accessibilityLabel={t('plansScreen.a11y.viewAllBuildings', { count: chantierHierarchyBuildings.length })}
                >
                  <Text style={styles.hierarchyChipAllText}>
                    {t('plansScreen.allCount', { count: chantierHierarchyBuildings.length })}
                  </Text>
                  <Ionicons name="chevron-down" size={12} color="#fff" />
                </TouchableOpacity>
              </ScrollView>
            </View>
          )}
          {/* Hierarchy navigation — level chips (uniquement si un bâtiment réel est sélectionné) */}
          {activeBuildingForLevels && activeBuildingForLevels.levels.length > 0 && !useHybridLevelPicker && (
            <View style={styles.hierarchyRowLevel}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hierarchyChipsLevel}>
                <TouchableOpacity
                  style={[styles.hierarchyChipLevel, selectedLevel === 'all' && styles.hierarchyChipLevelActive]}
                  onPress={() => { setSelectedLevel('all'); setActivePlanId(null); }}
                >
                  <Text style={[styles.hierarchyChipLevelText, selectedLevel === 'all' && { color: C.primary, fontFamily: 'Inter_600SemiBold' }]}>{t('plansUi.allLevels', { defaultValue: t('levelPicker.allLevels') })}</Text>
                </TouchableOpacity>
                {activeBuildingForLevels.levels.map(l => (
                  <TouchableOpacity
                    key={l.id}
                    style={[styles.hierarchyChipLevel, selectedLevel === l.id && styles.hierarchyChipLevelActive]}
                    onPress={() => { setSelectedLevel(l.id); setActivePlanId(null); }}
                  >
                    <Text style={[styles.hierarchyChipLevelText, selectedLevel === l.id && { color: C.primary, fontFamily: 'Inter_600SemiBold' }]}>{l.name}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>
          )}

          {/* Hierarchy navigation — level chips hybrides (récents + Tous · N) pour bâtiments avec ≥6 niveaux */}
          {activeBuildingForLevels && useHybridLevelPicker && (
            <View style={styles.hierarchyRowLevel}>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.hierarchyChipsLevel}>
                <TouchableOpacity
                  style={[styles.hierarchyChipLevel, selectedLevel === 'all' && styles.hierarchyChipLevelActive]}
                  onPress={() => { setSelectedLevel('all'); setActivePlanId(null); }}
                >
                  <Text style={[styles.hierarchyChipLevelText, selectedLevel === 'all' && { color: C.primary, fontFamily: 'Inter_600SemiBold' }]}>{t('plansUi.allLevels', { defaultValue: t('levelPicker.allLevels') })}</Text>
                </TouchableOpacity>
                {visibleRecentLevelChips.map(l => {
                  const isActive = selectedLevel === l.id;
                  return (
                    <TouchableOpacity
                      key={l.id}
                      style={[styles.hierarchyChipLevel, isActive && styles.hierarchyChipLevelActive]}
                      onPress={() => { setSelectedLevel(l.id); setActivePlanId(null); }}
                    >
                      <Text
                        style={[styles.hierarchyChipLevelText, isActive && { color: C.primary, fontFamily: 'Inter_600SemiBold' }]}
                        numberOfLines={1}
                      >
                        {l.name}
                      </Text>
                      {l.reserveCount > 0 && (
                        <View style={styles.hierarchyChipBadge}>
                          <Text style={styles.hierarchyChipBadgeText}>{l.reserveCount}</Text>
                        </View>
                      )}
                    </TouchableOpacity>
                  );
                })}
                <TouchableOpacity
                  style={styles.hierarchyChipAll}
                  onPress={() => setLevelPickerOpen(true)}
                  accessibilityLabel={t('plansScreen.a11y.viewAllLevels', { count: activeBuildingForLevels.levels.length })}
                >
                  <Text style={styles.hierarchyChipAllText}>
                    {t('plansScreen.allCount', { count: activeBuildingForLevels.levels.length })}
                  </Text>
                  <Ionicons name="chevron-down" size={12} color="#fff" />
                </TouchableOpacity>
              </ScrollView>
            </View>
          )}

          </>}
          {/* Row 2: Plan tabs with thumbnails */}
          {!usePicker && <View style={styles.planTabsBar}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flex: 1 }}>
              <View style={styles.planTabsRow}>
                {filteredPlans.length === 0 ? (
                  <View style={styles.planTabsEmpty}>
                    <Ionicons name="map-outline" size={13} color={C.textMuted} />
                    <Text style={styles.planTabsEmptyText}>{t('plansScreen.empty.noPlanForLevel')}</Text>
                  </View>
                ) : filteredPlans.map(plan => {
                  const isActive = currentPlanId === plan.id;
                  const planReserveCount = reserveCountByPlanId.get(plan.id) ?? 0;
                  const isUnsynced = !!(plan.uri && isLocalUri(plan.uri));
                  return (
                    <TouchableOpacity
                      key={plan.id}
                      style={[styles.planTab, isActive && styles.planTabActive, { position: 'relative' }]}
                      accessibilityRole="tab"
                      onPress={() => handleSelectPlan(plan.id)}
                      accessibilityLabel={t('plansScreen.a11y.planTab', { name: plan.name, reserves: planReserveCount > 0 ? commonReserveText(planReserveCount) : '', unsynced: isUnsynced ? t('plansScreen.a11y.unsynced') : '' })}
                      accessibilityState={{ selected: isActive }}
                    >
                      <View style={styles.planTabThumb}>
                        {plan.fileType === 'image' || (plan.uri && plan.fileType !== 'dxf' && isImage(plan.uri)) ? (
                          <MediaImage source={{ uri: plan.uri }} style={styles.planTabThumbImg} resizeMode="cover" />
                        ) : plan.fileType === 'dxf' || dxfData[plan.id] ? (
                          <Ionicons name="grid-outline" size={13} color={isActive ? C.primary : C.textMuted} />
                        ) : plan.fileType === 'pdf' || plan.uri ? (
                          <Ionicons name="document-text-outline" size={13} color={isActive ? C.primary : C.textMuted} />
                        ) : (
                          <Ionicons name="map-outline" size={13} color={isActive ? C.primary : C.textMuted} />
                        )}
                      </View>
                      {isUnsynced && (
                        <View style={styles.planTabSyncDot} accessibilityLabel={t('plansScreen.a11y.fileNotSynced')}>
                          <Ionicons name="cloud-offline" size={9} color="#fff" />
                        </View>
                      )}
                      <View style={{ minWidth: 68, flexShrink: 1 }}>
                        <Text style={[styles.planTabText, isActive && styles.planTabTextActive]} numberOfLines={1} ellipsizeMode="middle">
                          {planTabName(plan.name) || t('plansScreen.plan')}
                        </Text>
                        {plan.level && selectedLevel === 'all' && (
                          <Text style={styles.planTabLevelBadge} numberOfLines={1}>{plan.level}</Text>
                        )}
                      </View>
                      {planReserveCount > 0 && (
                        <View style={[styles.planTabBadge, isActive && { backgroundColor: C.primary }]}>
                          <Text style={[styles.planTabBadgeText, isActive && { color: '#fff' }]}>{planReserveCount}</Text>
                        </View>
                      )}
                    </TouchableOpacity>
                  );
                })}
              </View>
            </ScrollView>

            <View style={styles.planActions}>
              <TouchableOpacity style={styles.iconTarget} accessibilityRole="button"
                accessibilityLabel={copy.choose} onPress={openPlans}>
                <Ionicons name="search-outline" size={21} color={C.primary} />
              </TouchableOpacity>
              {permissions.canCreate && !currentPlan?.uri && (
                <TouchableOpacity style={[styles.importBtn, importing && { opacity: 0.5 }]} onPress={handleImportPlan} disabled={importing || !currentPlanId} accessibilityLabel={t('plansScreen.actions.importPlan')}>
                  {importing ? <ActivityIndicator size="small" color={C.primary} /> : (
                    <><Ionicons name="cloud-upload-outline" size={14} color={C.primary} /><Text style={styles.importBtnText}>{t('plansScreen.actions.import')}</Text></>
                  )}
                </TouchableOpacity>
              )}
            </View>
          </View>}
        </View>
      )}

      <View style={isTablet ? styles.tabletBodyRow : { flex: 1 }}>
        {showBuildingRail && (
          <View style={styles.buildingRail}>
            <View style={styles.buildingRailHeader}>
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.buildingRailTitle}>{t('plansScreen.buildingRail.title')}</Text>
                <Text style={styles.buildingRailSubtitle}>
                  {t('plansScreen.buildingRail.fixedHint')}
                </Text>
              </View>
              <TouchableOpacity
                accessibilityRole="button" style={styles.buildingRailPickerBtn}
                onPress={() => setBuildingPickerOpen(true)}
                accessibilityLabel={t('plansScreen.a11y.viewAllBuildings', { count: chantierHierarchyBuildings.length })}
              >
                <Ionicons name="search-outline" size={15} color={C.primary} />
              </TouchableOpacity>
            </View>

            <View style={styles.buildingRailSearch}>
              <Ionicons name="search-outline" size={14} color={C.textMuted} />
              <TextInput
                style={styles.buildingRailSearchInput}
                placeholder={t('plansScreen.buildingRail.search')}
                placeholderTextColor={C.textMuted}
                value={buildingRailQuery}
                onChangeText={setBuildingRailQuery}
                returnKeyType="search"
              />
              {buildingRailQuery.length > 0 && (
                <TouchableOpacity onPress={() => setBuildingRailQuery('')} hitSlop={8}>
                  <Ionicons name="close-circle" size={15} color={C.textMuted} />
                </TouchableOpacity>
              )}
            </View>

            <TouchableOpacity
              style={[styles.buildingRailAllRow, selectedBuilding === 'all' && styles.buildingRailRowActive]}
              onPress={handleSelectAllBuildings}
              accessibilityState={{ selected: selectedBuilding === 'all' }}
            >
              <View style={[styles.buildingRailIcon, selectedBuilding === 'all' && styles.buildingRailIconActive]}>
                <Ionicons name="grid-outline" size={16} color={selectedBuilding === 'all' ? '#fff' : C.primary} />
              </View>
              <View style={styles.buildingRailTextWrap}>
                <Text style={[styles.buildingRailName, selectedBuilding === 'all' && styles.buildingRailNameActive]} numberOfLines={1}>
                  {t('plansScreen.buildingRail.allBuildings')}
                </Text>
                <Text style={styles.buildingRailMeta} numberOfLines={1}>
                  {commonPlanText(chantierPlans.length)} · {commonReserveText(activeReserveCountForRail)}
                </Text>
              </View>
            </TouchableOpacity>

            <FlatList
              data={filteredBuildingRailItems}
              keyExtractor={item => item.id}
              style={styles.buildingRailList}
              contentContainerStyle={styles.buildingRailListContent}
              showsVerticalScrollIndicator
              keyboardShouldPersistTaps="handled"
              ListEmptyComponent={
                <View style={styles.buildingRailEmpty}>
                  <Ionicons name="search-outline" size={18} color={C.textMuted} />
                  <Text style={styles.buildingRailEmptyText}>{t('plansScreen.buildingRail.empty')}</Text>
                </View>
              }
              renderItem={({ item }) => {
                const isActive = selectedBuilding === item.id;
                const isOrphan = item.kind === 'orphans';
                return (
                  <TouchableOpacity
                    style={[styles.buildingRailRow, isActive && styles.buildingRailRowActive]}
                    onPress={isOrphan ? handleSelectOrphanPlans : () => handleSelectBuilding(item.id)}
                    activeOpacity={0.78}
                    accessibilityState={{ selected: isActive }}
                  >
                    <View style={[styles.buildingRailIcon, isActive && styles.buildingRailIconActive]}>
                      <Ionicons name={isOrphan ? 'layers-outline' : 'business-outline'} size={16} color={isActive ? '#fff' : C.textSub} />
                    </View>
                    <View style={styles.buildingRailTextWrap}>
                      <Text style={[styles.buildingRailName, isActive && styles.buildingRailNameActive]} numberOfLines={2}>
                        {item.name}
                      </Text>
                      <Text style={styles.buildingRailMeta} numberOfLines={1}>
                        {commonPlanText(item.planCount)} · {commonReserveText(item.reserveCount)}
                      </Text>
                    </View>
                    {item.reserveCount > 0 && (
                      <View style={[styles.buildingRailBadge, isActive && styles.buildingRailBadgeActive]}>
                        <Text style={[styles.buildingRailBadgeText, isActive && styles.buildingRailBadgeTextActive]}>{item.reserveCount}</Text>
                      </View>
                    )}
                  </TouchableOpacity>
                );
              }}
            />
          </View>
        )}
        <View style={{ flex: 1 }}>
          {!fullscreen && !placementReserveId && (
            <>
            <View style={[styles.planTitleRow, landscape && { paddingTop: topPad + 4, paddingHorizontal: 6 }, inline && { flexDirection: 'row', alignItems: 'center', gap: 6 }]}>
              <View style={[styles.planTitleTopRow, inline && { width: PLAN_INLINE_TITLE_WIDTH }]}>
                <PlanNavigation copy={copy} position={position} onOpen={openPlans}
                  onSelect={handleSelectPlan} disabled={importing || annotating} />
                {landscape && (
                  <TouchableOpacity style={styles.iconTarget} accessibilityRole="button"
                    accessibilityLabel={t('plansScreen.a11y.filters', { count: activeFilters })}
                    onPress={() => setFiltersDraft({ ...appliedFilters, layers: [...currentVisibleLayers] })}>
                    <Ionicons name="options-outline" size={20} color={C.primary} />
                  </TouchableOpacity>
                )}
                {currentPlan?.uri && isPlanFile && currentPlan.chantierId === activeChantierId && !inline && planChat && (
                  <SiteAction task="chat" planTool iconOnly projectId={currentPlan.chantierId}
                    focus={planChat.focus} contextLabel={planChat.label} viewerRef={pdfViewerRef}/>
                )}
                {pinControlsInline && pinSizeControls}
              </View>
              {((currentPlan?.uri && isPlanFile) || showProgress || hasPlanActions) && (
                <View style={[styles.planActionsRow, inline && { flex: 1 }]}>
                  {currentPlan?.uri && isPlanFile && currentPlan.chantierId === activeChantierId && <>
                    <SiteAction task="plan" planTool iconOnly={!showLabels} projectId={currentPlan.chantierId}
                      targetId={currentPlan.id} contextLabel={currentPlan.name}
                      currentPage={currentPage} viewerRef={pdfViewerRef} selection={selection}/>
                    {inline && planChat && <SiteAction task="chat" planTool iconOnly projectId={currentPlan.chantierId}
                      focus={planChat.focus} contextLabel={planChat.label} viewerRef={pdfViewerRef}/>}
                  </>}
                  {inspectionOwner && currentPlan?.uri && isPlanFile ? (
                    <VideoInspection
                      key={inspectionOwner + '/' + currentPlan.id + '/' + (currentPlan.revisionCode || currentPlan.revisionNumber || '')}
                      ref={inspection} owner={inspectionOwner} plan={currentPlan} locale={i18n.language}
                      iconOnly={!showLabels} onReserve={createAtPoint}
                      onProgress={showProgress ? openProgress : undefined}
                    />
                  ) : null}
                  {showProgress && !progressInMenu && (
                    <PlanToolButton title={copy.progress} accessibilityLabel={copy.followWork} icon="stats-chart-outline" iconOnly={!showProgressLabel}
                      onPress={openProgress} />
                  )}
                  {hasPlanActions && (
                    <TouchableOpacity style={styles.iconTarget} accessibilityRole="button"
                      accessibilityLabel={copy.options} onPress={() => setShowPlanActions(true)}>
                      <Ionicons name="ellipsis-horizontal" size={22} color={C.text} />
                    </TouchableOpacity>
                  )}
                </View>
              )}
            </View>

            {showVersionHistory && currentPlan && (
              <View style={styles.versionPanel}>
                <View style={styles.versionPanelHeader}>
                  <Ionicons name="time-outline" size={13} color={C.textSub} />
                  <Text style={styles.versionPanelTitle} numberOfLines={1} ellipsizeMode="tail">{t('plansScreen.revisions.title', { name: currentPlan.name })}</Text>
                  <TouchableOpacity onPress={() => setShowVersionHistory(false)} hitSlop={8}>
                    <Ionicons name="close" size={16} color={C.textMuted} />
                  </TouchableOpacity>
                </View>
                {allVersions.length === 0 ? (
                  <Text style={styles.versionEmpty}>{permissions.canCreate ? t('plansScreen.revisions.emptyCanCreate') : t('plansScreen.revisions.empty')}</Text>
                ) : allVersions.map(ver => (
                  <TouchableOpacity key={ver.id} style={[styles.versionRow, ver.id === currentPlanId && styles.versionRowActive]} onPress={() => { handleSelectPlan(ver.id); setShowVersionHistory(false); }}>
                    <View style={[styles.versionBadge, ver.isLatestRevision && styles.versionBadgeLatest]}>
                      <Text style={[styles.versionBadgeText, ver.isLatestRevision && styles.versionBadgeTextLatest]}>{ver.revisionCode ?? 'R01'}</Text>
                    </View>
                    <View style={{ flex: 1 }}>
                      <Text style={styles.versionName}>{ver.name}</Text>
                      <Text style={styles.versionDate}>{ver.uploadedAt}{ver.revisionNote ? ' · ' + ver.revisionNote : ''}</Text>
                    </View>
                    {ver.isLatestRevision && <View style={styles.latestChip}><Text style={styles.latestChipText}>{t('plansScreen.revisions.current')}</Text></View>}
                  </TouchableOpacity>
                ))}
                {permissions.canCreate && (
                  <TouchableOpacity style={styles.newVersionBtn} onPress={openRevisionModal}>
                    <Ionicons name="cloud-upload-outline" size={13} color={C.primary} />
                    <Text style={styles.newVersionBtnText}>{t('plansScreen.actions.createRevision')}</Text>
                  </TouchableOpacity>
                )}
              </View>
            )}
            </>
          )}

          {placementReserveId && (
            <View style={[styles.placementBanner, { paddingTop: topPad + 4 }]}>
              <TouchableOpacity style={{ flex: 1, minHeight: 48, justifyContent: 'center' }}
                accessibilityRole="button" accessibilityLabel={copy.choose} onPress={openPlans}>
                <Text style={styles.placementTitle} numberOfLines={1}>
                  {placingNew ? t('plansScreen.actions.newReserve') : placementReserve?.title ?? t('plansScreen.placement.fallbackTitle')}
                </Text>
                <Text style={styles.placementHint} numberOfLines={1}>{currentPlan?.name ?? copy.all} ▾</Text>
              </TouchableOpacity>
              <Text style={[styles.placementHint, { flex: 1 }]} accessibilityLiveRegion="polite">
                {placementDraftOnPlan ? t('plansScreen.placement.draftHint') : t('plansScreen.placement.tapHint')}
              </Text>
            </View>
          )}
          {/* Plan viewport — takes all remaining space */}
          <View
            style={{ flex: 1, overflow: 'hidden' as any }}
            onLayout={e => {
              const { width, height } = e.nativeEvent.layout;
              if (width > 0 && height > 0) {
                setPlanDimensions({ width, height });
                dynWRef.current = width;
                dynHRef.current = height;
              }
            }}
          >
            {filteredPlans.length === 0 && hasActiveHierarchyFilter ? (
              <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 16, padding: 32 }}>
                <View style={{ width: 72, height: 72, borderRadius: 20, backgroundColor: '#0D2045', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#1E3A5F' }}>
                  <Ionicons name="layers-outline" size={36} color="#3B6FCC" />
                </View>
                <View style={{ alignItems: 'center', gap: 6 }}>
                  <Text style={{ color: '#94A3B8', fontFamily: 'Inter_600SemiBold', fontSize: 15 }}>
                    {selectedLevel === 'all' ? t('plansScreen.empty.noPlanForBuilding') : t('plansScreen.empty.noPlanForLevel')}
                  </Text>
                  <Text style={{ color: '#475569', fontFamily: 'Inter_400Regular', fontSize: 12, textAlign: 'center', lineHeight: 18 }}>
                    {selectedLevel === 'all' && chantierHierarchyBuildings.length > 0
                      ? t('plansScreen.empty.selectLevelToAdd')
                      : t('plansScreen.empty.levelNoPlan')}
                  </Text>
                </View>
                {permissions.canCreate && selectedLevel !== 'all' && (
                  <TouchableOpacity
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#003082', borderRadius: 12, paddingVertical: 12, paddingHorizontal: 20 }}
                    onPress={handleAddPlan}
                    accessibilityLabel={t('plansScreen.actions.addPlanForLevel')}
                    accessibilityRole="button"
                  >
                    <Ionicons name="add-circle-outline" size={16} color="#fff" />
                    <Text style={{ color: '#fff', fontFamily: 'Inter_600SemiBold', fontSize: 14 }}>{t('plansScreen.actions.addPlan')}</Text>
                  </TouchableOpacity>
                )}
              </View>
            ) : isPlanFile ? (
              <PdfPlanViewer
                key={currentPlanId}
                ref={pdfViewerRef}
                mediaPlan={currentPlan!}
                selectionDisplay={selection?.display}
                planUri={currentPlan!.uri!}
                planId={currentPlanId!}
                isImagePlan={isImagePlan}
                annotations={currentPlan!.annotations ?? []}
                onAnnotationsChange={(drawings) => {
                  // The WebView bridge is untrusted input. Permission is checked
                  // again here so a forged message cannot mutate a read-only plan.
                  if (!permissions.canCreate || !currentPlan) return;
                  const canonicalDrawings = sanitizePlanDrawings(drawings);
                  if (canonicalDrawings.length !== drawings.length) return;
                  updateSitePlan({ ...currentPlan, annotations: canonicalDrawings });
                }}
                reserves={planReservesForViewer}
                ghostReserves={ghostReserves}
                pinNumberMap={pinNumberMap}
                onReserveSelect={(r) => {
                  // En mode placement, un tap sur la pastille provisoire ne doit
                  // pas ouvrir la fiche — la position se règle par tap sur le plan.
                  if (placementReserveId) return;
                  if (isTablet) { setHighlightedReserveId(r.id); setPanelView('detail'); }
                  else { setSelected(r); }
                }}
                onPlanTap={(px, py) => {
                  if (placementReserveId) {
                    handlePlacementTap(px, py);
                    return;
                  }
                  if (focusedPinId) { setFocusedPinId(null); return; }
                  if (!permissions.canCreate) return;
                  // The inspection sheet is absent when the feature is not available.
                  if (!inspection.current?.choose(px, py)) createAtPoint(px, py);
                }}
                onPinMove={(reserveId, planX, planY) => {
                  const point = planPoint(planX, planY);
                  if (!point) return;
                  // Pastille provisoire : le glisser ajuste la position candidate,
                  // sans rien enregistrer tant que l'utilisateur n'a pas validé.
                  if (placementReserveId && reserveId === placementReserveId) {
                    if (!currentPlanId) return;
                    setPlacementDraft({
                      ...point,
                      planId: currentPlanId,
                    });
                    return;
                  }
                  if (placementReserveId || reserveId === DRAFT_PIN_ID) return;
                  const reserve = reservesRef.current.find(r => r.id === reserveId);
                  if (reserve) updateReserveFieldsRef.current({ ...reserve, planX: point.x, planY: point.y }, 'placement');
                }}
                onPinFocus={(reserveId) => {
                  if (placementReserveId) return;
                  setFocusedPinIdRef.current(reserveId);
                  if (focusedPinTimerRef.current) clearTimeout(focusedPinTimerRef.current);
                  if (reserveId) {
                    focusedPinTimerRef.current = setTimeout(() => setFocusedPinIdRef.current(null), 5000);
                  }
                }}
                pinSizes={pinSizes}
                focusedPinId={focusedPinId}
                onAnnotatingChange={setAnnotating}
                placing={!!placementReserveId}
                canAnnotate={permissions.canCreate}
                // En mode placement, les taps doivent traverser le viewer même
                // pour les profils sans droit de création (le placement est
                // gouverné par canEdit/canMovePins, pas par canCreate).
                canCreate={permissions.canCreate || !!placementReserveId}
                canMovePins={canMovePins}
                pinSize={pinSize}
                onZoomChange={(z) => setPdfZoomPct(Math.round(z * 100))}
                onReady={() => {
                  if (currentPlanId) {
                    readyPlanIdRef.current = currentPlanId;
                    releaseFocusedPinWhenPlanReady(currentPlanId);
                  }
                }}
                companies={companies}
              />
            ) : (
              <Animated.View
                style={[{ flex: 1, alignItems: 'center', justifyContent: 'center' }, { transform: [{ scale }, { translateX }, { translateY }] }]}
                {...panResponder.panHandlers}
              >
                <View
                  style={{ width: dynW, height: dynH, position: 'relative', borderRadius: 8, overflow: 'hidden', backgroundColor: '#0F1117' }}
                  onTouchEnd={handlePlanTap}
                  {...(Platform.OS === 'web' ? { onClick: handleWebPlanClick } : {})}
                >
                  {[1, 2, 3, 4].map(i => (
                    <View key={`h${i}`} style={{ position: 'absolute', left: 0, right: 0, top: `${i * 20}%` as any, height: 1, backgroundColor: '#1E293B', opacity: 0.6 }} />
                  ))}
                  {[1, 2, 3, 4].map(i => (
                    <View key={`v${i}`} style={{ position: 'absolute', top: 0, bottom: 0, left: `${i * 20}%` as any, width: 1, backgroundColor: '#1E293B', opacity: 0.6 }} />
                  ))}

                  {!hasDxf && (
                    <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', gap: 16, paddingHorizontal: 32 }}>
                      <View style={{ width: 72, height: 72, borderRadius: 20, backgroundColor: '#0D2045', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#1E3A5F' }}>
                        <Ionicons name="map-outline" size={36} color="#3B6FCC" />
                      </View>
                      <View style={{ alignItems: 'center', gap: 6 }}>
                        <Text style={{ color: '#94A3B8', fontFamily: 'Inter_600SemiBold', fontSize: 15 }}>{t('plansScreen.empty.noImportedPlan')}</Text>
                        <Text style={{ color: '#475569', fontFamily: 'Inter_400Regular', fontSize: 12, textAlign: 'center', lineHeight: 18 }}>
                          {t('plansScreen.empty.importPlanHelp')}
                        </Text>
                      </View>
                      {permissions.canCreate && (
                        <TouchableOpacity
                          style={{ flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: '#003082', borderRadius: 12, paddingVertical: 12, paddingHorizontal: 20 }}
                          onPress={handleImportPlan}
                          disabled={importing}
                          accessibilityLabel={t('plansScreen.actions.importPlan')}
                          accessibilityRole="button"
                        >
                          <Ionicons name="cloud-upload-outline" size={16} color="#fff" />
                          <Text style={{ color: '#fff', fontFamily: 'Inter_600SemiBold', fontSize: 14 }}>{t('plansScreen.actions.importPlan')}</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  )}

                  {hasDxf && (
                    <DxfCanvasOverlay
                      dxf={dxfData[currentPlanId!]}
                      planW={dynW} planH={dynH}
                      visibleLayers={currentVisibleLayers}
                    />
                  )}

                  {dxfLoading && (
                    <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(15,17,23,0.75)' }}>
                      <ActivityIndicator size="large" color={C.primary} />
                      <Text style={{ color: C.textMuted, fontFamily: 'Inter_400Regular', fontSize: 13, marginTop: 12 }}>{t('plansScreen.loadingDxf')}</Text>
                    </View>
                  )}

                  {ghostClusters.map((cluster, ci) => {
                    const isCluster = cluster.items.length > 1;
                    const baseId = cluster.items[0]?.id ?? '';
                    const sz = isCluster ? getClusterDisplaySize(clusterSize) : getPinDisplaySize(baseId, pinSize);
                    const color = getCompanyPinColor(cluster.dominantCompany, companies);
                    return (
                      <View key={`ghost-${ci}`} style={{
                        position: 'absolute', left: `${cluster.cx}%` as any, top: `${cluster.cy}%` as any,
                        backgroundColor: color, width: sz, height: sz, borderRadius: sz / 2,
                        transform: [{ translateX: -(sz / 2) }, { translateY: -(sz / 2) }],
                        opacity: 0.2, pointerEvents: 'none' as any, alignItems: 'center', justifyContent: 'center',
                        borderWidth: 2, borderColor: 'rgba(255,255,255,0.35)',
                      }}>
                        <Text style={{ fontSize: getPinLabelSize(sz), fontFamily: 'Inter_700Bold', color: '#fff' }}>{isCluster ? cluster.items.length : cluster.number}</Text>
                      </View>
                    );
                  })}

                  {pinClusters.map((cluster, ci) => {
                    const isCluster = cluster.items.length > 1;
                    const pinId = cluster.items[0]?.id ?? '';
                    const color = getCompanyPinColor(cluster.dominantCompany, companies);
                    const isHighlighted = !isCluster && highlightedReserveId === pinId;
                    const isFocused = !isCluster && focusedPinId === pinId;
                    const baseSz = isCluster ? getClusterDisplaySize(clusterSize) : getPinDisplaySize(pinId, pinSize);
                    const sz = isFocused ? Math.round(baseSz * 1.1) : baseSz;
                    const isDraggingThis = draggingPinId === pinId;
                    return (
                      <TouchableOpacity
                        key={`cl-${ci}`}
                        hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                        style={{
                          position: 'absolute', left: `${cluster.cx}%` as any, top: `${cluster.cy}%` as any,
                          backgroundColor: color, width: sz, height: sz, borderRadius: sz / 2,
                          transform: [{ translateX: -(sz / 2) }, { translateY: -(sz / 2) }],
                          borderWidth: isFocused ? 2 : isHighlighted ? 2 : 1.5,
                          borderColor: isFocused ? '#FBBF24' : isHighlighted ? '#fff' : 'rgba(255,255,255,0.35)',
                          shadowColor: isFocused ? '#FBBF24' : '#000',
                          shadowOpacity: isFocused ? 0.9 : isHighlighted ? 0.7 : 0.4,
                          shadowRadius: isFocused ? 7 : 3,
                          elevation: isFocused ? 12 : isHighlighted ? 8 : 4,
                          alignItems: 'center', justifyContent: 'center',
                          opacity: isDraggingThis ? 0.35 : 1,
                        }}
                        onPressIn={() => { suppressNextPlanTapRef.current = true; }}
                        onPressOut={() => {
                          // If the PanResponder didn't take over (no real drag movement),
                          // clear the stale drag pin reference so it doesn't block future gestures
                          if (draggingPinIdRef.current === pinId && !draggingPinMovedRef.current) {
                            draggingPinIdRef.current = null;
                          }
                        }}
                        onPress={() => {
                          if (focusedPinId === pinId) { setFocusedPinId(null); return; }
                          if (isCluster) {
                            const nextScale = Math.min(lastScale.current * 2, 4);
                            const targetTX = dynW * (0.5 - cluster.cx / 100) * nextScale;
                            const targetTY = dynH * (0.5 - cluster.cy / 100) * nextScale;
                            lastScale.current = nextScale;
                            committedTX.current = targetTX; committedTY.current = targetTY;
                            setDisplayScale(nextScale);
                            Animated.parallel([
                              Animated.spring(scale, { toValue: nextScale, useNativeDriver: true }),
                              Animated.spring(translateX, { toValue: targetTX, useNativeDriver: true }),
                              Animated.spring(translateY, { toValue: targetTY, useNativeDriver: true }),
                            ]).start();
                          } else {
                            const reserve = cluster.items[0];
                            // Pastille provisoire du mode placement : sa position se
                            // règle par tap sur le plan, pas en ouvrant la fiche.
                            if (placementReserveId) return;
                            if (isTablet) { setHighlightedReserveId(reserve.id); setPanelView('detail'); }
                            else { setSelected(reserve); }
                          }
                        }}
                        onLongPress={() => {
                          if (!isCluster) {
                            // Pastille provisoire : pas de drag natif — la position
                            // s'ajuste par tap, puis « Valider » l'enregistre.
                            if (placementReserveId) return;
                            suppressNextPlanTapRef.current = true;
                            // Block plan tap for 1.2s so Android double touch-end doesn't clear focus
                            suppressPlanTapUntilRef.current = Date.now() + 1200;
                            // Haptic confirmation that drag/focus mode is active
                            if (Platform.OS !== 'web') {
                              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
                            }
                            // Immediately focus pin so +/− buttons work right away
                            setFocusedPinIdRef.current(pinId);
                            if (focusedPinTimerRef.current) clearTimeout(focusedPinTimerRef.current);
                            focusedPinTimerRef.current = setTimeout(() => setFocusedPinIdRef.current(null), 5000);
                            // Set up drag state in case user starts dragging
                            if (permissions.canCreate) {
                              longPressTimeRef.current = Date.now();
                              draggingPinIdRef.current = pinId;
                              draggingPinStartRef.current = { cx: cluster.cx, cy: cluster.cy };
                              draggingPinMovedRef.current = false;
                              draggingPinPosRef.current = null;
                              draggingFirstMoveRef.current = false;
                              const initSz = isCluster ? getClusterDisplaySize(clusterSize) : getPinDisplaySize(pinId, pinSize);
                              draggingAnimSzHalf.current = initSz / 2;
                              draggingAnimX.setValue((cluster.cx / 100) * dynWRef.current);
                              draggingAnimY.setValue((cluster.cy / 100) * dynHRef.current);
                            }
                          }
                        }}
                        delayLongPress={400}
                        accessibilityLabel={isCluster ? t('plansScreen.a11y.reserveGroup', { count: cluster.items.length }) : t('plansScreen.a11y.reservePin', { number: cluster.number })}
                      >
                        <Text style={{ fontSize: getPinLabelSize(sz), fontFamily: 'Inter_700Bold', color: '#fff' }}>
                          {isCluster ? cluster.items.length : pinId === DRAFT_PIN_ID ? '+' : cluster.number}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}

                  {draggingPinId && (() => {
                    const reserve = reserves.find(r => r.id === draggingPinId);
                    const num = pinNumberMap.get(draggingPinId) ?? '…';
                    const color = getReservePinColor(reserve, companies);
                    const sz = getPinDisplaySize(draggingPinId, pinSize);
                    const half = sz / 2;
                    return (
                      <Animated.View
                        style={{
                          position: 'absolute',
                          left: 0, top: 0,
                          width: sz, height: sz, borderRadius: sz / 2,
                          backgroundColor: color,
                          transform: [
                            { translateX: Animated.subtract(draggingAnimX, half) as any },
                            { translateY: Animated.subtract(draggingAnimY, half) as any },
                          ],
                          borderWidth: 2, borderColor: '#fff',
                          shadowColor: '#000', shadowOpacity: 0.8, shadowRadius: 8, elevation: 20,
                          alignItems: 'center', justifyContent: 'center',
                          opacity: 0.95,
                          pointerEvents: 'none' as any,
                        }}
                      >
                        <Text style={{ fontSize: getPinLabelSize(sz), fontFamily: 'Inter_700Bold', color: '#fff' }}>{num}</Text>
                      </Animated.View>
                    );
                  })()}
                </View>
              </Animated.View>
            )}

            {/* Mini map overlay */}
            {miniMapPins.length > 0 && !isPlanFile && (
              <View style={styles.miniMap}>
                <View style={styles.miniMapInner}>
                  {miniMapPins.map(pin => (
                    <View key={pin.id} style={[styles.miniMapDot, {
                      left: (pin.x / 100) * 90 - 2,
                      top: (pin.y / 100) * 68 - 2,
                      backgroundColor: pin.color,
                    }]} />
                  ))}
                </View>
              </View>
            )}

            {/* Dismissible hint overlay — uniquement si un fichier est importé */}
            {!hintSeen && permissions.canCreate && !fullscreen && !!currentPlan?.uri && !isPlanFile && !placementReserveId && (
              <View style={styles.hintOverlay}>
                <View style={styles.hintBanner}>
                  <Ionicons name="finger-print-outline" size={14} color={C.textMuted} />
                  <Text style={styles.hintText}>{t('plansScreen.hint.tapToCreateReserve')}</Text>
                  <TouchableOpacity onPress={dismissHint} hitSlop={8} accessibilityLabel={t('plansScreen.hint.closeA11y')}>
                    <Ionicons name="close" size={14} color={C.textMuted} />
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* Zoom controls overlay — bottom left (only for schematic/DXF, PDF viewer has its own) */}
            {!isPlanFile && !!currentPlanId && (
              <View style={styles.zoomOverlay}>
                <View style={styles.zoomOverlayGroup}>
                  <TouchableOpacity style={styles.zoomOverlayBtn} accessibilityRole="button" onPress={() => doZoom('out')} accessibilityLabel={t('plansScreen.a11y.zoomOut')}>
                    <Ionicons name="remove" size={14} color={C.text} />
                  </TouchableOpacity>
                  <TouchableOpacity style={styles.zoomOverlayBtn} accessibilityRole="button" onPress={() => doZoom('reset')} accessibilityLabel={t('plansScreen.a11y.resetZoom')}>
                    <Ionicons name="scan-outline" size={12} color={C.text} />
                  </TouchableOpacity>
                  <Text style={styles.zoomOverlayPct}>{currentZoomPct}</Text>
                  <TouchableOpacity style={styles.zoomOverlayBtn} accessibilityRole="button" onPress={() => doZoom('in')} accessibilityLabel={t('plansScreen.a11y.zoomIn')}>
                    <Ionicons name="add" size={14} color={C.text} />
                  </TouchableOpacity>
                </View>
              </View>
            )}

            {/* Fullscreen toggle — top right */}
            {!!currentPlanId && !placementReserveId && (
              <TouchableOpacity
                style={[styles.fullscreenBtn, fullscreen && { top: insets.top + 10 }]}
                onPress={() => setFullscreen(v => !v)}
                accessibilityLabel={fullscreen ? t('plansScreen.a11y.exitFullscreen') : t('plansScreen.a11y.fullscreen')}
              >
                <Ionicons name={fullscreen ? 'contract-outline' : 'expand-outline'} size={17} color="#fff" />
              </TouchableOpacity>
            )}
          </View>
        </View>

        {/* Tablet side panel */}
        {isTablet && !placementReserveId && (() => {
          const detailReserve = planReserves.find(r => r.id === highlightedReserveId)
            ?? allPlanReserves.find(r => r.id === highlightedReserveId);
          return (
            <View style={[styles.tabletPanel, { width: TABLET_RESERVE_PANEL_W }]}>
              {panelView === 'detail' && detailReserve ? (
                <>
                  <View style={styles.tabletPanelHdr}>
                    <TouchableOpacity style={styles.tabletBackBtn} onPress={() => { setHighlightedReserveId(null); setPanelView('list'); }} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                      <Ionicons name="chevron-back" size={18} color={C.primary} />
                      <Text style={styles.tabletBackBtnText}>{t('plansUi.reserves')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity onPress={() => router.push(`/reserve/${detailReserve.id}` as any)} style={styles.tabletDetailEditBtn} hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
                      <Ionicons name="open-outline" size={15} color={C.primary} />
                    </TouchableOpacity>
                  </View>
                  <ScrollView contentContainerStyle={styles.tabletDetailContent} showsVerticalScrollIndicator={false}>
                    <View style={styles.tabletDetailHeaderRow}>
                      <View style={[styles.pinBadge, { backgroundColor: getReservePinColor(detailReserve, companies), width: 40, height: 40, borderRadius: 20, marginRight: 10 }]}>
                        <Text style={[styles.pinBadgeText, { fontSize: 16 }]}>{pinNumberMap.get(detailReserve.id) ?? '…'}</Text>
                      </View>
                      <Text style={styles.tabletDetailTitle} numberOfLines={3}>{detailReserve.title}</Text>
                    </View>
                    <View style={styles.tabletDetailMeta}>
                      <Ionicons name="business-outline" size={12} color={C.textMuted} />
                      <Text style={styles.tabletDetailMetaText}>{getReserveCompanyLabel(detailReserve)}</Text>
                      {detailReserve.level && (<><Text style={styles.tabletDetailMetaDot}>·</Text><Ionicons name="layers-outline" size={12} color={C.textMuted} /><Text style={styles.tabletDetailMetaText}>{detailReserve.level}</Text></>)}
                    </View>
                    {detailReserve.deadline && detailReserve.deadline !== '—' && (
                      <View style={styles.tabletDetailMeta}><Ionicons name="calendar-outline" size={12} color={C.textMuted} /><Text style={styles.tabletDetailMetaText}>{t('plansScreen.deadline', { date: detailReserve.deadline })}</Text></View>
                    )}
                    <Text style={styles.tabletDetailDesc}>{getReserveDescriptionText(detailReserve.description, detailReserve.title)}</Text>
                    {permissions.canEdit && (
                      <>
                        <Text style={styles.tabletDetailSectionLabel}>{t('plansScreen.changeStatus')}</Text>
                        <View style={styles.tabletStatusGrid}>
                          {STATUS_ORDER.map(s => {
                            const cfg = STATUS_CONFIG[s];
                            const isActive = detailReserve.status === s;
                            return (
                              <TouchableOpacity key={s} style={[styles.tabletStatusBtn, { backgroundColor: isActive ? cfg.color : cfg.bg, borderColor: cfg.color }]}
                                onPress={() => { if (!isActive) updateReserveStatus(detailReserve.id, s, user?.name ?? t('plansScreen.defaultAuthor')); }}
                                accessibilityLabel={t('plansScreen.a11y.status', { status: getStatusLabel(s) })}>
                                {isActive && <Ionicons name="checkmark" size={11} color="#fff" />}
                                <Text style={[styles.tabletStatusBtnText, { color: isActive ? '#fff' : cfg.color }]}>{getStatusLabel(s)}</Text>
                              </TouchableOpacity>
                            );
                          })}
                        </View>
                      </>
                    )}
                    <View style={styles.tabletDetailActions}>
                      <PriorityBadge priority={detailReserve.priority} small />
                      {permissions.canCreate && (
                        <TouchableOpacity style={styles.tabletDetailOpenBtn} onPress={() => router.push(`/reserve/${detailReserve.id}` as any)}>
                          <Ionicons name="create-outline" size={14} color="#fff" />
                          <Text style={styles.tabletDetailOpenBtnText}>{t('common.edit')}</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  </ScrollView>
                </>
              ) : (
                <>
                  <View style={styles.tabletPanelHdr}>
                    <Ionicons name="list-outline" size={14} color={C.primary} />
                    <Text style={styles.tabletPanelTitle}>{planReserves.length > 0 ? commonReserveText(planReserves.length) : t('plansUi.reserves')}</Text>
                    {canExportReports && (
                      <TouchableOpacity style={styles.exportBtn} onPress={openPdfModal} accessibilityLabel={t('plansUi.exportPdf')}>
                        <Ionicons name="document-text-outline" size={13} color={C.primary} />
                        <Text style={styles.exportBtnText}>PDF</Text>
                      </TouchableOpacity>
                    )}
                  </View>
                  <FlatList
                    ref={reserveListRef}
                    data={planReserves}
                    keyExtractor={r => r.id}
                    contentContainerStyle={[styles.tabletPanelContent, planReserves.length === 0 && { flex: 1 }]}
                    showsVerticalScrollIndicator={false}
                    onScrollToIndexFailed={() => {}}
                    ListEmptyComponent={
                      <View style={[styles.noReservesCard, { marginTop: 16 }]}>
                        <Ionicons name="checkmark-circle-outline" size={28} color={C.closed} />
                        <Text style={styles.noReservesText}>{t('plansUi.noReserveOnPlan')}</Text>
                      </View>
                    }
                    renderItem={({ item: r }) => (
                      <TouchableOpacity style={[styles.reserveRow, highlightedReserveId === r.id && styles.tabletReserveRowSelected]} onPress={() => { setHighlightedReserveId(r.id); setPanelView('detail'); }} activeOpacity={0.75} accessibilityLabel={t('plansUi.reserveAccessibility', { title: r.title })}>
                        <View style={[styles.pinBadge, { backgroundColor: getReservePinColor(r, companies), width: 34, height: 34, borderRadius: 17 }]}>
                          <Text style={styles.pinBadgeText}>{pinNumberMap.get(r.id) ?? '…'}</Text>
                        </View>
                        <View style={styles.reserveInfo}>
                          <Text style={styles.reserveTitle} numberOfLines={2}>{r.title}</Text>
                          <Text style={styles.reserveMeta}>{getReserveCompanyLabel(r)} · {r.level || '—'}</Text>
                        </View>
                        <Ionicons name="chevron-forward" size={14} color={C.textMuted} />
                      </TouchableOpacity>
                    )}
                  />
                  {canAddOnPlan && (
                    <TouchableOpacity style={styles.tabletAddBtn} onPress={startNewPlacement} accessibilityRole="button">
                      <Ionicons name="add" size={18} color="#fff" />
                      <Text style={styles.tabletAddBtnText}>{t('plansScreen.actions.newReserve')}</Text>
                    </TouchableOpacity>
                  )}
                </>
              )}
            </View>
          );
        })()}
      </View>

      {/* Mobile: reserve bottom sheet */}
      {!isTablet && !fullscreen && !placementReserveId && !!currentPlanId && (
        <ReservesSheet
          reserves={planReserves}
          allReserves={allPlanReserves}
          pinNumberMap={pinNumberMap}
          searchQuery={searchQuery}
          onSearchChange={setSearchQuery}
          onReservePress={(r) => { setSelected(r); }}
          onExport={openPdfModal}
          canCreate={canAddOnPlan}
          canExport={canExportReports}
          onAdd={startNewPlacement}
          highlightedReserveId={highlightedReserveId}
          sheetHeight={availableHeight}
          companies={companies}
        />
      )}

      {placementReserveId && (
        <View style={styles.placementActionsRow}>
          <TouchableOpacity style={styles.placementRetryBtn} onPress={cancelPlacement} accessibilityRole="button">
            <Text style={styles.placementRetryText}>{t('common.cancel')}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={[styles.placementValidateBtn, !placementDraftOnPlan && { opacity: 0.45 }]}
            onPress={confirmPlacement} disabled={!placementDraftOnPlan}
            accessibilityRole="button" accessibilityState={{ disabled: !placementDraftOnPlan }}
            accessibilityLabel={t('plansScreen.placement.validateA11y')}>
            <Ionicons name="checkmark-circle" size={18} color="#fff" />
            <Text style={styles.placementValidateText}>{t('plansScreen.placement.validate')}</Text>
          </TouchableOpacity>
        </View>
      )}

      <Modal visible={pickerOpen || showPlanActions} transparent animationType="fade"
        onRequestClose={() => { setPickerOpen(false); setShowPlanActions(false); }}>
        <KeyboardAvoidingView style={styles.modalOverlay} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <Pressable style={StyleSheet.absoluteFill} accessible={false}
            onPress={() => { setPickerOpen(false); setShowPlanActions(false); }} />
          <View style={[styles.modalCard, { marginBottom: insets.bottom }, pickerOpen && styles.pickerCard]}>
            <View style={[styles.modalHeader, { alignItems: 'center' }]}>
              <Text style={[styles.planTitle, { flex: 1 }]} numberOfLines={1}>{pickerOpen ? copy.choose : copy.options}</Text>
              <TouchableOpacity style={styles.iconTarget} accessibilityRole="button" accessibilityLabel={t('common.close')}
                onPress={() => { setPickerOpen(false); setShowPlanActions(false); }}>
                <Ionicons name="close" size={22} color={C.text} />
              </TouchableOpacity>
            </View>
            {pickerOpen ? (
              <PlanPicker key={JSON.stringify([activeChantierId, user?.id])} copy={copy} plans={filteredPlans}
                all={orderedPlans} currentId={currentPlanId} counts={reserveCountByPlanId}
                scopeTitle={selectedLevel !== 'all' ? copy.level : selectedBuilding !== 'all' ? copy.building : undefined}
                choose={selectFromAllPlans} short={compact}
                reader={selection && activeChantierId && !placementReserveId && !annotating && !importing
                  ? { projectId: activeChantierId, lang: effectiveLanguage, leave: leavePlanPicker }
                  : undefined} />
            ) : (
              <ScrollView style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 8 }}>
                <Text style={styles.planTitle}>{currentPlan?.name}</Text>
                  {!!currentPlan?.uploadedAt && <Text style={styles.planSubtitle}>{currentPlan.uploadedAt}</Text>}
                  {hasPlanPins && !pinControlsInline && <View style={styles.pinOptions}>
                    <Text style={[styles.planSubtitle, { flex: 1 }]}>{copy.pinSize}</Text>
                    {pinSizeControls}
                  </View>}
                  {showProgress && progressInMenu && (
                    <TouchableOpacity style={styles.versionBtn} accessibilityRole="button" onPress={openProgress}>
                      <Ionicons name="stats-chart-outline" size={18} color={C.primary} />
                      <Text style={styles.removePlanText}>{copy.followWork}</Text>
                    </TouchableOpacity>
                  )}
                  {permissions.canCreate && !currentPlan?.uri && (
                    <TouchableOpacity style={styles.removePlanBtn} accessibilityRole="button" disabled={importing}
                      onPress={() => { setShowPlanActions(false); handleImportPlan(); }}>
                      <Ionicons name="cloud-upload-outline" size={18} color={C.primary} />
                      <Text style={styles.removePlanText}>{t('plansScreen.actions.importPlan')}</Text>
                    </TouchableOpacity>
                  )}
                  {hasVersions && (
                    <TouchableOpacity
                      style={[styles.versionBtn, showVersionHistory && styles.versionBtnActive]}
                      onPress={() => { setShowPlanActions(false); setShowVersionHistory(v => !v); }}
                      accessibilityLabel={t('plansScreen.a11y.revisionHistory', { code: currentPlan?.revisionCode ?? 'R01' })}
                      accessibilityRole="button"
                    >
                      <Ionicons name="time-outline" size={18} color={showVersionHistory ? C.primary : C.textSub} />
                      <Text style={[styles.versionBtnText, showVersionHistory && { color: C.primary }]}>
                        {t('plansScreen.a11y.revisionHistory', { code: currentPlan?.revisionCode ?? 'R01' })}
                      </Text>
                    </TouchableOpacity>
                  )}
                  {currentPlan?.uri && permissions.canCreate && (
                    <TouchableOpacity style={[styles.removePlanBtn, importing && { opacity: 0.5 }]} accessibilityRole="button" onPress={() => { setShowPlanActions(false); handleRemovePlan(); }} disabled={importing} accessibilityLabel={t('plansScreen.actions.replacePlan')}>
                      {importing
                        ? <ActivityIndicator size="small" color={C.primary} />
                        : <><Ionicons name="swap-horizontal-outline" size={18} color={C.textSub} /><Text style={styles.removePlanText}>{t('plansScreen.actions.replacePlan')}</Text></>
                      }
                    </TouchableOpacity>
                  )}
                  {permissions.canDelete && (currentPlan?.uri || currentPlanId) && (
                    <>
                      {currentPlan?.uri && (
                        <TouchableOpacity
                          style={styles.removePlanBtn}
                          accessibilityRole="button" onPress={() => { setShowPlanActions(false); handleDeletePlanFile(); }}
                          accessibilityLabel={t('plansScreen.actions.removePlanFile')}
                        >
                          <Ionicons name="document-outline" size={18} color="#915300" />
                          <Text style={[styles.removePlanText, { color: '#915300' }]}>{t('plansScreen.actions.removePlanFile')}</Text>
                        </TouchableOpacity>
                      )}
                      {currentPlanId && (
                        <TouchableOpacity
                          style={styles.removePlanBtn}
                          accessibilityRole="button" onPress={() => { setShowPlanActions(false); handleDeletePlan(); }}
                          accessibilityLabel={t('plansScreen.actions.deletePlan')}
                        >
                          <Ionicons name="trash-outline" size={18} color="#BB2633" />
                          <Text style={[styles.removePlanText, { color: '#BB2633' }]}>{t('plansScreen.actions.deletePlan')}</Text>
                        </TouchableOpacity>
                      )}
                    </>
                  )}
              </ScrollView>
            )}
          </View>
        </KeyboardAvoidingView>
      </Modal>

      {pdfModalVisible && currentPlan && canExportReports && (
        <ReportPicker<Reserve>
          key={reportScopeKey}
          scopeKey={reportScopeKey}
          selectionRef={reportSelection}
          rows={reportRows}
          plans={chantierPlans}
          planId={currentPlan.id}
          planName={currentPlan.name}
          projectName={activeChantier?.name}
          language={exportLanguage}
          onLanguage={setExportLanguage}
          uiLanguage={i18n.resolvedLanguage ?? i18n.language}
          busy={pdfLoading}
          allowEmail={reports.pilot ? undefined : 'global'}
          shareListOnly={reports.pilot}
          progress={globalReportProgress ? t('plansScreen.pdf.renderingPlan', {
            current: globalReportProgress.current, total: globalReportProgress.total,
          }) + ' · ' + globalReportProgress.planName : undefined}
          onClose={() => { if (!submittingReport.current) setPdfModalVisible(false); }}
          onSubmit={submitPlanReport}
        />
      )}

      {/* Mobile reserve popup with status buttons */}
      <Modal visible={!!selected} transparent animationType="slide" onRequestClose={() => setSelected(null)}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setSelected(null)}>
          {selected && (
            <TouchableOpacity activeOpacity={1} style={styles.modalCard} onPress={() => {}}>
              <View style={styles.modalHeader}>
                <View style={[styles.modalPin, { backgroundColor: getReservePinColor(selected, companies) }]}>
                  <Text style={styles.modalPinText}>{pinNumberMap.get(selected.id) ?? '…'}</Text>
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.modalTitle} numberOfLines={2}>{selected.title}</Text>
                  <Text style={styles.modalMeta}>{getReserveCompanyLabel(selected)} · {selected.level || '—'}</Text>
                </View>
                <TouchableOpacity onPress={() => setSelected(null)} accessibilityLabel={t('common.close')}>
                  <Ionicons name="close" size={20} color={C.textMuted} />
                </TouchableOpacity>
              </View>
              <Text style={styles.modalDesc} numberOfLines={3}>{getReserveDescriptionText(selected.description, selected.title)}</Text>
              <View style={styles.modalBadges}>
                <PriorityBadge priority={selected.priority} small />
                {selected.deadline && selected.deadline !== '—' && (
                  <View style={styles.deadlineBadge}>
                    <Ionicons name="calendar-outline" size={11} color={C.textMuted} />
                    <Text style={styles.deadlineText}>{selected.deadline}</Text>
                  </View>
                )}
              </View>
              {permissions.canEdit && (
                <>
                  <Text style={styles.tabletDetailSectionLabel}>{t('plansScreen.changeStatus')}</Text>
                  <View style={styles.tabletStatusGrid}>
                    {STATUS_ORDER.map(s => {
                      const cfg = STATUS_CONFIG[s];
                      const isActive = selected.status === s;
                      return (
                        <TouchableOpacity
                          key={s}
                          style={[styles.tabletStatusBtn, { backgroundColor: isActive ? cfg.color : cfg.bg, borderColor: cfg.color }]}
                          onPress={() => {
                            if (!isActive) {
                              updateReserveStatus(selected.id, s, user?.name ?? t('plansScreen.defaultAuthor'));
                              setSelected(prev => prev ? { ...prev, status: s } : null);
                            }
                          }}
                          accessibilityLabel={t('plansScreen.a11y.changeToStatus', { status: getStatusLabel(s) })}
                        >
                          {isActive && <Ionicons name="checkmark" size={11} color="#fff" />}
                          <Text style={[styles.tabletStatusBtnText, { color: isActive ? '#fff' : cfg.color }]}>{getStatusLabel(s)}</Text>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                </>
              )}
              <View style={styles.modalActionStack}>
                {(() => {
                  const hasPin = !!selected.planId && selected.planX != null && selected.planY != null;
                  // Sans pin : si l'utilisateur peut placer des pastilles, le
                  // bouton devient « Épingler sur ce plan » et lance le mode
                  // placement sur le plan courant au lieu d'un bouton mort.
                  const canPinHere = !hasPin && permissions.canEdit && canMovePins && !!currentPlanId;
                  return (
                    <TouchableOpacity
                      style={[styles.modalPlanBtn, !hasPin && !canPinHere && styles.modalPlanBtnDisabled]}
                      onPress={() => {
                        if (hasPin) { focusReserveOnPlanFromModal(selected); return; }
                        if (!canPinHere) return;
                        const reserveId = selected.id;
                        setSelected(null);
                        setPlacementDraft(null);
                        setPlacementReserveId(reserveId);
                      }}
                      disabled={!hasPin && !canPinHere}
                      accessibilityLabel={hasPin
                        ? t('plansScreen.reserveModal.viewOnPlanA11y')
                        : canPinHere
                          ? t('plansScreen.placement.pinFromModalA11y')
                          : t('plansScreen.reserveModal.noPinA11y')}
                    >
                      <Ionicons name={hasPin ? 'map-outline' : 'location-outline'} size={15} color={hasPin || canPinHere ? '#fff' : C.textMuted} />
                      <Text style={[styles.modalPlanText, !hasPin && !canPinHere && styles.modalPlanTextDisabled]}>
                        {hasPin
                          ? t('plansScreen.reserveModal.viewOnPlan')
                          : canPinHere
                            ? t('plansScreen.placement.pinFromModal')
                            : t('plansScreen.reserveModal.noPin')}
                      </Text>
                    </TouchableOpacity>
                  );
                })()}
                <TouchableOpacity style={styles.modalOpenBtn} onPress={() => { setSelected(null); router.push(`/reserve/${selected.id}` as any); }} accessibilityLabel={t('plansScreen.reserveModal.openA11y')}>
                  <Text style={styles.modalOpenText}>{t('plansScreen.reserveModal.open')}</Text>
                  <Ionicons name="arrow-forward" size={14} color={C.primary} />
                </TouchableOpacity>
              </View>
            </TouchableOpacity>
          )}
        </TouchableOpacity>
      </Modal>

      {/* QR Modal */}
      <Modal visible={!!showQRModal} transparent animationType="fade" onRequestClose={() => setShowQRModal(null)}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setShowQRModal(null)}>
          {showQRModal && currentPlan && (
            <TouchableOpacity activeOpacity={1} style={styles.qrModalCard} onPress={() => {}}>
              <View style={styles.modalHeader}>
                <View style={styles.qrModalIconWrap}><Ionicons name="qr-code" size={16} color={C.primary} /></View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.modalTitle}>{t('plansScreen.qr.title')}</Text>
                  <Text style={styles.modalMeta}>{currentPlan.name}</Text>
                </View>
                <TouchableOpacity onPress={() => setShowQRModal(null)}><Ionicons name="close" size={20} color={C.textMuted} /></TouchableOpacity>
              </View>
              <View style={styles.qrModalBody}>
                <QRCodeDisplay data={{ planId: currentPlan.id, planName: currentPlan.name, building: activeChantier?.name, x: showQRModal.x, y: showQRModal.y }} size={180} />
              </View>
              <Text style={styles.qrModalHint}>{t('plansScreen.qr.hint')}</Text>
            </TouchableOpacity>
          )}
        </TouchableOpacity>
      </Modal>

      {/* Revision modal */}
      <Modal visible={revisionModal.visible} transparent animationType="fade" onRequestClose={() => setRevisionModal(p => ({ ...p, visible: false }))}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.modalOverlay}>
          <TouchableOpacity activeOpacity={1} style={styles.modalCard} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <View style={[styles.modalPin, { backgroundColor: '#7C3AED' }]}><Ionicons name="git-branch-outline" size={14} color="#fff" /></View>
              <View style={{ flex: 1 }}><Text style={styles.modalTitle}>{t('plansScreen.revisionModal.title')}</Text><Text style={styles.modalMeta}>{t('plansScreen.pdf.planMeta', { name: currentPlan?.name })}</Text></View>
              <TouchableOpacity onPress={() => setRevisionModal(p => ({ ...p, visible: false }))}><Ionicons name="close" size={20} color={C.textMuted} /></TouchableOpacity>
            </View>
            <View style={styles.newPlanField}>
              <Text style={styles.newPlanLabel}>{t('plansScreen.revisionModal.codeLabel')}</Text>
              <TextInput style={styles.newPlanInput} placeholder={t('plansScreen.revisionModal.codePlaceholder')} placeholderTextColor={C.textMuted} value={revisionModal.code} onChangeText={v => setRevisionModal(p => ({ ...p, code: v }))} autoCapitalize="characters" />
            </View>
            <View style={styles.newPlanField}>
              <Text style={styles.newPlanLabel}>{t('plansScreen.revisionModal.noteLabel')}</Text>
              <TextInput style={[styles.newPlanInput, { height: 72, textAlignVertical: 'top' }]} placeholder={t('plansScreen.revisionModal.notePlaceholder')} placeholderTextColor={C.textMuted} value={revisionModal.note} onChangeText={v => setRevisionModal(p => ({ ...p, note: v }))} multiline numberOfLines={3} />
            </View>
            <View style={[styles.newPlanField, { backgroundColor: '#F5F3FF', borderRadius: 10, padding: 10, borderWidth: 1, borderColor: '#DDD6FE' }]}>
              <Text style={{ fontSize: 12, fontFamily: 'Inter_400Regular', color: '#5B21B6' }}>{t('plansScreen.revisionModal.pinnedHint')}</Text>
            </View>
            <View style={styles.newPlanBtns}>
              <TouchableOpacity style={styles.cancelBtn} onPress={() => setRevisionModal(p => ({ ...p, visible: false }))}><Text style={styles.cancelBtnText}>{t('common.cancel')}</Text></TouchableOpacity>
              <TouchableOpacity style={[styles.confirmBtn, !revisionModal.code.trim() && { opacity: 0.5 }]} onPress={handleCreateRevision} disabled={!revisionModal.code.trim()}>
                <Ionicons name="cloud-upload-outline" size={15} color="#fff" />
                <Text style={styles.confirmBtnText}>{t('plansScreen.actions.importFile')}</Text>
              </TouchableOpacity>
            </View>
          </TouchableOpacity>
        </KeyboardAvoidingView>
      </Modal>

      {/* New plan modal */}
      <Modal visible={newPlanModal.visible} transparent animationType="fade" onRequestClose={() => setNewPlanModal({ visible: false, name: '', building: '', level: '' })}>
        <TouchableOpacity style={styles.modalOverlay} activeOpacity={1} onPress={() => setNewPlanModal({ visible: false, name: '', building: '', level: '' })}>
          <TouchableOpacity activeOpacity={1} style={[styles.modalCard, { marginBottom: kbHeight }]} onPress={() => {}}>
            <View style={styles.modalHeader}>
              <View style={[styles.modalPin, { backgroundColor: C.primary }]}><Ionicons name="map-outline" size={14} color="#fff" /></View>
              <View style={{ flex: 1 }}><Text style={styles.modalTitle}>{t('plansScreen.newPlan.title')}</Text><Text style={styles.modalMeta}>{t('plansScreen.newPlan.subtitle')}</Text></View>
              <TouchableOpacity onPress={() => setNewPlanModal({ visible: false, name: '', building: '', level: '' })}><Ionicons name="close" size={20} color={C.textMuted} /></TouchableOpacity>
            </View>

            {/* Import en premier — B1 */}
            {newPlanModal.uri ? (
              <View style={styles.newPlanFileChip}>
                <View style={styles.newPlanFileChipIcon}>
                  <Ionicons
                    name={newPlanModal.fileType === 'pdf' ? 'document-text-outline' : newPlanModal.fileType === 'dxf' ? 'cube-outline' : 'image-outline'}
                    size={18} color={C.closed}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.newPlanFileChipName}>
                    {newPlanModal.fileType === 'pdf' ? 'PDF' : newPlanModal.fileType === 'dxf' ? 'DXF' : t('plansScreen.fileTypes.image')} {t('plansScreen.newPlan.imported')}{newPlanModal.size ? ` · ${newPlanModal.size}` : ''}
                  </Text>
                  <Text style={styles.newPlanFileChipSub}>{t('plansScreen.newPlan.tapToChange')}</Text>
                </View>
                <TouchableOpacity onPress={importFileForNewPlan}>
                  <Ionicons name="swap-horizontal-outline" size={18} color={C.textMuted} />
                </TouchableOpacity>
              </View>
            ) : (
              <TouchableOpacity style={styles.newPlanImportBtn} onPress={importFileForNewPlan} disabled={!!newPlanModal.uploading}>
                {newPlanModal.uploading ? (
                  <ActivityIndicator size="small" color={C.primary} />
                ) : (
                  <>
                    <Ionicons name="cloud-upload-outline" size={22} color={C.primary} />
                    <View style={{ flex: 1 }}>
                      <Text style={styles.newPlanImportBtnText}>{t('plansScreen.newPlan.importTypes')}</Text>
                      <Text style={styles.newPlanImportBtnSub}>{t('plansScreen.newPlan.importRequiredHint')}</Text>
                    </View>
                    <View style={styles.newPlanImportRequired}><Text style={styles.newPlanImportRequiredText}>{t('plansScreen.newPlan.required')}</Text></View>
                  </>
                )}
              </TouchableOpacity>
            )}

            <View style={styles.newPlanField}>
              <Text style={styles.newPlanLabel}>{t('plansScreen.newPlan.nameLabel')}</Text>
              <TextInput style={styles.newPlanInput} placeholder={t('plansScreen.newPlan.namePlaceholder')} placeholderTextColor={C.textMuted} value={newPlanModal.name} onChangeText={v => setNewPlanModal(p => ({ ...p, name: v }))} />
            </View>

            {chantierHierarchyBuildings.length > 0 ? (
              <>
                <View style={styles.newPlanField}>
                  <Text style={styles.newPlanLabel}>{t('plansUi.building')}</Text>
                  <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                    <View style={{ flexDirection: 'row', gap: 8, paddingVertical: 4 }}>
                      {chantierHierarchyBuildings.map(b => (
                        <TouchableOpacity
                          key={b.id}
                          style={[styles.newPlanChip, newPlanModal.building === b.name && styles.newPlanChipActive]}
                          onPress={() => setNewPlanModal(p => ({ ...p, building: b.name, buildingId: b.id, level: '', levelId: undefined }))}
                        >
                          <Text style={[styles.newPlanChipText, newPlanModal.building === b.name && styles.newPlanChipTextActive]}>{b.name}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  </ScrollView>
                </View>
                {levelsForNewPlanBuilding.length > 0 && (
                  <View style={styles.newPlanField}>
                    <Text style={styles.newPlanLabel}>{t('plansUi.planLevel')}</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                      <View style={{ flexDirection: 'row', gap: 8, paddingVertical: 4 }}>
                        {levelsForNewPlanBuilding.map(l => (
                          <TouchableOpacity
                            key={l.id}
                            style={[styles.newPlanChip, newPlanModal.level === l.name && styles.newPlanChipActive]}
                            onPress={() => setNewPlanModal(p => ({ ...p, level: l.name, levelId: l.id }))}
                          >
                            <Text style={[styles.newPlanChipText, newPlanModal.level === l.name && styles.newPlanChipTextActive]}>{l.name}</Text>
                          </TouchableOpacity>
                        ))}
                      </View>
                    </ScrollView>
                  </View>
                )}
              </>
            ) : (
              <View style={styles.newPlanRow}>
                <View style={[styles.newPlanField, { flex: 1 }]}>
                  <Text style={styles.newPlanLabel}>{t('plansUi.building')}</Text>
                  <TextInput style={styles.newPlanInput} placeholder={t('plansScreen.newPlan.buildingPlaceholder')} placeholderTextColor={C.textMuted} value={newPlanModal.building} onChangeText={v => setNewPlanModal(p => ({ ...p, building: v }))} />
                </View>
                <View style={[styles.newPlanField, { flex: 1 }]}>
                  <Text style={styles.newPlanLabel}>{t('plansUi.planLevel')}</Text>
                  <TextInput style={styles.newPlanInput} placeholder={t('plansScreen.newPlan.levelPlaceholder')} placeholderTextColor={C.textMuted} value={newPlanModal.level} onChangeText={v => setNewPlanModal(p => ({ ...p, level: v }))} />
                </View>
              </View>
            )}

            <TouchableOpacity
              style={[styles.modalOpenBtn, (!newPlanModal.name.trim() || !newPlanModal.uri) && { opacity: 0.5 }]}
              onPress={handleConfirmNewPlan}
              disabled={!newPlanModal.name.trim() || !newPlanModal.uri || !!newPlanModal.uploading}
            >
              <Ionicons name="add-circle-outline" size={16} color={C.primary} />
              <Text style={styles.modalOpenText}>{t('plansScreen.actions.createPlan')}</Text>
            </TouchableOpacity>
          </TouchableOpacity>
        </TouchableOpacity>
      </Modal>

      {/* Building picker sheet (récents + recherche dans tous les bâtiments) */}
      <BuildingPickerSheet
        visible={buildingPickerOpen}
        onClose={() => setBuildingPickerOpen(false)}
        buildings={buildingItems}
        selectedId={selectedBuilding}
        recentIds={recentBuildingIds}
        onSelect={handleSelectBuilding}
        hasOrphanPlans={hasOrphanPlans}
        onSelectOrphans={handleSelectOrphanPlans}
        orphansSelected={selectedBuilding === '__none__'}
        initialFamily={activeChantierId ? recentFamilyByChantier[activeChantierId] : undefined}
        onFamilyChange={(famKey) => {
          if (!activeChantierId) return;
          setRecentFamilyByChantier(prev => {
            if (prev[activeChantierId] === famKey) return prev;
            const updated = { ...prev, [activeChantierId]: famKey };
            AsyncStorage.setItem(RECENT_FAMILY_KEY, JSON.stringify(updated)).catch(() => {});
            return updated;
          });
        }}
      />

      {/* Level picker sheet (récents + recherche pour bâtiments à plusieurs niveaux) */}
      {activeBuildingForLevels && (
        <LevelPickerSheet
          visible={levelPickerOpen}
          onClose={() => setLevelPickerOpen(false)}
          buildingName={activeBuildingForLevels.name}
          levels={levelItems}
          selectedId={selectedLevel}
          recentIds={recentLevelIds}
          onSelect={(id) => {
            setSelectedLevel(id);
            setActivePlanId(null);
          }}
        />
      )}

      {/* Closing the modal by any path discards its draft. Only Apply commits it. */}
      <FiltersSheet
        visible={showFilters}
        onClose={() => setFiltersDraft(null)}
        onApply={applyFilters}
        statusFilter={draft.status}
        onStatusFilterChange={status => editFilters({ status })}
        buildings={filterBuildings}
        buildingLabel={id => id === '__none__' ? t('plansScreen.general')
          : chantierHierarchyBuildings.find(b => b.id === id)?.name ?? id}
        selectedBuilding={draft.building}
        onBuildingChange={id => {
          if (id !== draft.building) setFiltersDraft(switchScope(draft, id, pickInitialLevelForBuilding(id)));
        }}
        planLevels={filterLevels}
        levelLabel={id => draftBuilding?.levels.find(l => l.id === id)?.name ?? id}
        selectedLevel={draft.planLevel}
        onLevelChange={level => setFiltersDraft(switchScope(draft, draft.building, level))}
        companies={companies}
        companyFilter={draft.company}
        onCompanyChange={company => editFilters({ company })}
        reserveLevels={scopeChanged ? [] : planLevels}
        levelFilter={draft.reserveLevel}
        onLevelFilterChange={reserveLevel => editFilters({ reserveLevel })}
        dxfLayers={scopeChanged ? [] : currentDxfLayers}
        visibleLayers={draft.layers}
        onLayersChange={layers => editFilters({ layers })}
        onReset={() => setFiltersDraft(clearedFilters())}
        activeFiltersCount={countFilters(draft, filterBuildings.length > 1, true)}
      />

      {/* Hidden PDF plan viewer — pre-renders each PDF plan page to JPEG for the
          global report on native. On web, PDF.js in preRenderPdfPageToDataUrl()
          handles this directly without needing a mounted WebView component. */}
      {Platform.OS !== 'web' && legacyReports && preRenderState !== null && (
        <View style={{ position: 'absolute', left: -9999, width: 720, height: 540, opacity: 0, pointerEvents: 'none' }}>
          <PdfPlanViewer
            ref={preRenderRef}
            mediaPlan={sitePlans.find(p => p.id === preRenderState.planId)}
            planUri={preRenderState.uri}
            planId={preRenderState.planId}
            isImagePlan={preRenderState.isImagePlan}
            reserves={[]}
            ghostReserves={[]}
            pinNumberMap={new Map()}
            annotations={sitePlans.find(p => p.id === preRenderState.planId)?.annotations ?? []}
            onPlanTap={() => {}}
            onReserveSelect={() => {}}
            onAnnotationsChange={() => {}}
            onReady={onPreRenderReady}
            companies={[]}
            canAnnotate={false}
            canCreate={false}
          />
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.bg },
  header: { backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border, paddingBottom: 0 },
  headerTop: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingLeft: 16, paddingRight: 12, gap: 8 },
  pageIdentity: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12 },
  stackedIdentity: { flexDirection: 'column', alignItems: 'flex-start', gap: 0 },
  title: { fontSize: 21, fontFamily: 'Inter_700Bold', color: C.text },
  chantierLabelRow: { minHeight: 48, minWidth: 48, maxWidth: '100%', flexShrink: 1, flexDirection: 'row', alignItems: 'center', gap: 4 },
  chantierLabel: { flexShrink: 1, fontSize: 13, fontFamily: 'Inter_500Medium', color: C.textSub },
  filterBtn: { minHeight: 48, minWidth: 48, justifyContent: 'center' },
  filterFace: { minHeight: 34, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 9, borderRadius: 9, borderWidth: 1, borderColor: C.border },
  filterBtnActive: { backgroundColor: C.primaryBg, borderColor: C.primary + '60' },
  filterBtnText: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.primary },
  filterBadge: { minWidth: 18, minHeight: 18, paddingHorizontal: 4, borderRadius: 16, backgroundColor: C.primary, alignItems: 'center', justifyContent: 'center' },
  filterBadgeText: { fontSize: 10, fontFamily: 'Inter_700Bold', color: '#fff' },

  hierarchyRow: { paddingHorizontal: 12, paddingVertical: 2, borderBottomWidth: 1, borderBottomColor: C.border + '60' },
  hierarchyRowLevel: { paddingVertical: 2, paddingHorizontal: 0, borderBottomWidth: 1, borderBottomColor: C.border + '60' },
  hierarchyChips: { flexDirection: 'row', gap: 6, paddingVertical: 2 },
  hierarchyChipsLevel: { flexDirection: 'row', gap: 6, paddingHorizontal: 12, paddingVertical: 2 },
  hierarchyChip: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 5, borderRadius: 16, backgroundColor: C.surface2, borderWidth: 1, borderColor: C.border },
  hierarchyChipActive: { backgroundColor: C.primaryBg, borderColor: C.primary },
  hierarchyChipText: { fontSize: 12, fontFamily: 'Inter_500Medium', color: C.textSub },
  hierarchyChipTextActive: { color: C.primary, fontFamily: 'Inter_600SemiBold' },
  hierarchyChipBadge: {
    minWidth: 16, height: 16, paddingHorizontal: 4, marginLeft: 2,
    borderRadius: 8, backgroundColor: C.open,
    alignItems: 'center', justifyContent: 'center',
  },
  hierarchyChipBadgeText: { fontSize: 9, fontFamily: 'Inter_700Bold', color: '#fff' },
  hierarchyChipAll: {
    minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 12, paddingVertical: 5, borderRadius: 16,
    backgroundColor: C.primary,
  },
  hierarchyChipAllActive: { backgroundColor: C.primaryDark ?? C.primary },
  hierarchyChipAllText: { fontSize: 12, fontFamily: 'Inter_700Bold', color: '#fff' },
  hierarchyChipLevel: { minHeight: 48, minWidth: 48, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: C.surface, borderWidth: 1, borderColor: C.border },
  hierarchyChipLevelActive: { backgroundColor: C.primaryBg, borderColor: C.primary },
  hierarchyChipLevelText: { fontSize: 11, fontFamily: 'Inter_500Medium', color: C.textSub },
  scopePickers: { flexDirection: 'row', gap: 8, paddingHorizontal: 12 },
  scopePicker: { flex: 1, minWidth: 0, minHeight: 48, justifyContent: 'center' },
  scopeFace: { minHeight: 36, flexDirection: 'row', borderRadius: 9, backgroundColor: C.surface2, alignItems: 'center', paddingHorizontal: 10, gap: 6 },
  scopePickerText: { flex: 1, fontSize: 12, color: C.primary, fontFamily: 'Inter_600SemiBold' },
  planTabsBar: { flexDirection: 'row', alignItems: 'center', paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: C.border },
  planTabsRow: { flexDirection: 'row', paddingHorizontal: 12, gap: 6 },
  planTab: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, backgroundColor: C.surface2, borderWidth: 1, borderColor: C.border, maxWidth: 224, minWidth: 132, minHeight: 48 },
  planTabActive: { backgroundColor: C.primaryBg, borderColor: C.primary + 'A0' },
  planTabThumb: { width: 20, height: 16, borderRadius: 3, backgroundColor: C.surface, borderWidth: 1, borderColor: C.border, alignItems: 'center', justifyContent: 'center', overflow: 'hidden', flexShrink: 0 },
  planTabSyncDot: { position: 'absolute', top: 2, left: 16, width: 12, height: 12, borderRadius: 6, backgroundColor: '#DC2626', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: '#fff' },
  planTabThumbImg: { width: 20, height: 16 },
  planTabText: { fontSize: 13, fontFamily: 'Inter_500Medium', color: C.textSub },
  planTabTextActive: { color: C.primary, fontFamily: 'Inter_600SemiBold' },
  planTabLevelBadge: { fontSize: 9, fontFamily: 'Inter_500Medium', color: C.textMuted, backgroundColor: C.surface, paddingHorizontal: 4, paddingVertical: 1, borderRadius: 4, overflow: 'hidden', flexShrink: 0 },
  planTabBadge: { paddingHorizontal: 5, paddingVertical: 1, borderRadius: 8, backgroundColor: C.border, minWidth: 17, alignItems: 'center', flexShrink: 0 },
  planTabBadgeText: { fontSize: 10, fontFamily: 'Inter_700Bold', color: C.textSub },
  planTabsEmpty: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 4, paddingVertical: 6 },
  planTabsEmptyText: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textMuted, fontStyle: 'italic' },

  planActions: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 12 },
  importBtn: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 7, borderRadius: 10, backgroundColor: C.primaryBg, borderWidth: 1, borderColor: C.primary + '40' },
  importBtnText: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.primary },
  addPlanBtn: { width: 34, height: 34, borderRadius: 10, backgroundColor: C.surface2, borderWidth: 1, borderColor: C.border, alignItems: 'center', justifyContent: 'center' },

  versionBtn: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 5, backgroundColor: C.surface2, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 9, borderWidth: 1, borderColor: C.border },
  versionBtnActive: { backgroundColor: C.primaryBg, borderColor: C.primary + '60' },
  versionBtnText: { fontSize: 11, fontFamily: 'Inter_600SemiBold', color: C.textSub },
  versionPanel: { backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border, padding: 12, gap: 2 },
  versionPanelHeader: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10 },
  versionPanelTitle: { flex: 1, fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.textSub },
  versionEmpty: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textMuted, fontStyle: 'italic', paddingVertical: 8 },
  versionRow: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: C.border },
  versionRowActive: { backgroundColor: C.primaryBg, marginHorizontal: -12, paddingHorizontal: 12, borderRadius: 8, borderColor: 'transparent' },
  versionBadge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 6, backgroundColor: C.surface2, borderWidth: 1, borderColor: C.border },
  versionBadgeLatest: { backgroundColor: C.closed + '18', borderColor: C.closed + '40' },
  versionBadgeText: { fontSize: 10, fontFamily: 'Inter_700Bold', color: C.textSub },
  versionBadgeTextLatest: { color: C.closed },
  versionName: { fontSize: 13, fontFamily: 'Inter_500Medium', color: C.text },
  versionDate: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textMuted, marginTop: 1 },
  latestChip: { backgroundColor: C.closed + '15', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8 },
  latestChipText: { fontSize: 10, fontFamily: 'Inter_600SemiBold', color: C.closed },
  newVersionBtn: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 6, justifyContent: 'center', paddingVertical: 10, marginTop: 6, borderRadius: 10, borderWidth: 1, borderColor: C.primary + '30', backgroundColor: C.primaryBg },
  newVersionBtnText: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.primary },

  tabletBodyRow: { flex: 1, flexDirection: 'row' },
  buildingRail: {
    width: 260,
    flexShrink: 0,
    backgroundColor: C.surface,
    borderRightWidth: 1,
    borderRightColor: C.border,
  },
  buildingRailHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: C.border,
  },
  buildingRailTitle: {
    fontSize: 12,
    fontFamily: 'Inter_700Bold',
    color: C.text,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  buildingRailSubtitle: {
    fontSize: 10,
    fontFamily: 'Inter_400Regular',
    color: C.textMuted,
    marginTop: 2,
  },
  buildingRailPickerBtn: {
    width: 48,
    height: 48,
    borderRadius: 14,
    backgroundColor: C.primaryBg,
    borderWidth: 1,
    borderColor: C.primary + '30',
    alignItems: 'center',
    justifyContent: 'center',
  },
  buildingRailSearch: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    margin: 10,
    paddingHorizontal: 10,
    height: 38,
    borderRadius: 11,
    backgroundColor: C.surface2,
    borderWidth: 1,
    borderColor: C.border,
  },
  buildingRailSearchInput: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 0,
    fontSize: 12,
    fontFamily: 'Inter_400Regular',
    color: C.text,
  },
  buildingRailAllRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginHorizontal: 10,
    marginBottom: 8,
    padding: 10,
    borderRadius: 13,
    backgroundColor: C.surface2,
    borderWidth: 1,
    borderColor: C.border,
  },
  buildingRailList: { flex: 1 },
  buildingRailListContent: { paddingHorizontal: 10, paddingBottom: 18, gap: 6 },
  buildingRailRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderRadius: 13,
    backgroundColor: C.surface,
    borderWidth: 1,
    borderColor: C.border,
  },
  buildingRailRowActive: { backgroundColor: C.primaryBg, borderColor: C.primary + '70' },
  buildingRailIcon: {
    width: 34,
    height: 34,
    borderRadius: 10,
    backgroundColor: C.surface2,
    borderWidth: 1,
    borderColor: C.border,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  buildingRailIconActive: { backgroundColor: C.primary, borderColor: C.primary },
  buildingRailTextWrap: { flex: 1, minWidth: 0 },
  buildingRailName: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.text, lineHeight: 16 },
  buildingRailNameActive: { color: C.primary },
  buildingRailMeta: { fontSize: 10, fontFamily: 'Inter_400Regular', color: C.textMuted, marginTop: 2 },
  buildingRailBadge: {
    minWidth: 22,
    height: 22,
    paddingHorizontal: 6,
    borderRadius: 11,
    backgroundColor: C.surface2,
    borderWidth: 1,
    borderColor: C.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  buildingRailBadgeActive: { backgroundColor: C.primary, borderColor: C.primary },
  buildingRailBadgeText: { fontSize: 10, fontFamily: 'Inter_700Bold', color: C.textSub },
  buildingRailBadgeTextActive: { color: '#fff' },
  buildingRailEmpty: { alignItems: 'center', gap: 8, paddingVertical: 22, paddingHorizontal: 10 },
  buildingRailEmptyText: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textMuted, textAlign: 'center' },
  tabletPanel: {
    flex: 0, backgroundColor: C.surface, borderLeftWidth: 1, borderLeftColor: C.border,
    ...Platform.select({ web: { boxShadow: '-2px 0 8px rgba(0,0,0,0.05)' } as any, default: { shadowColor: '#000', shadowOffset: { width: -2, height: 0 }, shadowOpacity: 0.05, shadowRadius: 6 } }),
  },
  tabletPanelHdr: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.border, backgroundColor: C.surface },
  tabletPanelTitle: { flex: 1, fontSize: 13, fontFamily: 'Inter_600SemiBold', color: C.textSub, textTransform: 'uppercase', letterSpacing: 0.4 },
  tabletPanelContent: { padding: 10, paddingBottom: 80, gap: 6 },
  tabletReserveRowSelected: { backgroundColor: C.primaryBg, borderColor: C.primary + '60' },
  tabletAddBtn: { minHeight: 48, position: 'absolute', bottom: 16, left: 12, right: 12, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, backgroundColor: C.primary, borderRadius: 12, paddingVertical: 13 },
  tabletAddBtnText: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: '#fff' },
  tabletBackBtn: { flexDirection: 'row', alignItems: 'center', gap: 2, flex: 1 },
  tabletBackBtnText: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: C.primary },
  tabletDetailEditBtn: { padding: 6 },
  tabletDetailContent: { padding: 14, gap: 10, paddingBottom: 40 },
  tabletDetailHeaderRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 0, marginBottom: 4 },
  tabletDetailTitle: { flex: 1, fontSize: 15, fontFamily: 'Inter_600SemiBold', color: C.text, lineHeight: 22 },
  tabletDetailMeta: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  tabletDetailMetaText: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textSub, flex: 1 },
  tabletDetailMetaDot: { fontSize: 12, color: C.textMuted, marginHorizontal: 2 },
  tabletDetailDesc: { fontSize: 13, fontFamily: 'Inter_400Regular', color: C.textSub, lineHeight: 19, backgroundColor: C.surface2, borderRadius: 8, padding: 10, marginTop: 2 },
  tabletDetailSectionLabel: { fontSize: 11, fontFamily: 'Inter_600SemiBold', color: C.textMuted, textTransform: 'uppercase', letterSpacing: 0.5, marginTop: 6 },
  tabletStatusGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  tabletStatusBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 8, borderRadius: 20, borderWidth: 1.5, minHeight: 36 },
  tabletStatusBtnText: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  tabletDetailActions: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginTop: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: C.border },
  tabletDetailOpenBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: C.primary, paddingHorizontal: 14, paddingVertical: 9, borderRadius: 10 },
  tabletDetailOpenBtnText: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: '#fff' },

  planTitleRow: { flexDirection: 'column', paddingHorizontal: 12, backgroundColor: C.surface, borderBottomWidth: 1, borderBottomColor: C.border },
  planTitleTopRow: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 48 },
  planActionsRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  planTitle: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: C.text },
  planSubtitle: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textMuted, marginTop: 2 },
  pinSizeRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  pinSizeBtn: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  iconTarget: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  pickerCard: { height: '100%', maxHeight: '100%', padding: 12, paddingTop: 4, gap: 6, flexShrink: 1 },
  pinOptions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  removePlanBtn: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: C.surface2, borderWidth: 1, borderColor: C.border },
  removePlanText: { flexShrink: 1, fontSize: 14, fontFamily: 'Inter_500Medium', color: C.textSub },
  importHintBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 14, marginTop: 10, marginBottom: 0, backgroundColor: C.primaryBg, borderRadius: 10, padding: 12, borderWidth: 1, borderColor: C.primary + '30' },
  importHintText: { flex: 1, fontSize: 12, fontFamily: 'Inter_400Regular', color: C.primary, lineHeight: 16 },

  hintOverlay: { position: 'absolute', bottom: 64, left: 0, right: 0, alignItems: 'center', zIndex: 10, pointerEvents: 'box-none' as any },
  hintBanner: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: 'rgba(15,17,23,0.85)', borderRadius: 20, paddingHorizontal: 14, paddingVertical: 9, borderWidth: 1, borderColor: C.border },
  hintText: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textMuted, flex: 1 },

  // ── Mode « placement de pastille » ─────────────────────────────────────────
  placementBanner: { backgroundColor: C.primaryDark, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 8, gap: 14 },
  placementTitle: { fontSize: 14, fontFamily: 'Inter_700Bold', color: '#fff' },
  placementHint: { fontSize: 12, fontFamily: 'Inter_500Medium', color: '#fff', marginTop: 2 },
  placementActionsRow: { backgroundColor: C.surface, padding: 10, flexDirection: 'row', gap: 8 },
  placementValidateBtn: {
    minHeight: 48, flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6,
    backgroundColor: '#16A34A', borderRadius: 12, paddingVertical: 11,
    borderWidth: 1, borderColor: 'rgba(255,255,255,0.25)',
    ...Platform.select({
      web: { boxShadow: '0px 3px 10px rgba(22,163,74,0.35)' } as any,
      default: { shadowColor: '#16A34A', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.3, shadowRadius: 6, elevation: 4 },
    }),
  },
  placementValidateText: { flexShrink: 1, textAlign: 'center', fontSize: 13, fontFamily: 'Inter_700Bold', color: '#fff' },
  placementRetryBtn: {
    minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5,
    backgroundColor: C.surface, borderRadius: 12, paddingVertical: 11, paddingHorizontal: 14,
    borderWidth: 1, borderColor: C.primary + '40',
  },
  placementRetryText: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.primary },

  zoomOverlay: { position: 'absolute', bottom: 12, left: 12, zIndex: 20, pointerEvents: 'box-none' as any },
  zoomOverlayGroup: { flexDirection: 'row', alignItems: 'center', gap: 2, backgroundColor: 'rgba(15,17,23,0.82)', borderRadius: 10, paddingHorizontal: 4, paddingVertical: 4, borderWidth: 1, borderColor: C.border },
  zoomOverlayBtn: { width: 48, height: 48, borderRadius: 7, alignItems: 'center', justifyContent: 'center', backgroundColor: C.surface2 },
  zoomOverlayPct: { maxWidth: 42, fontSize: 10, fontFamily: 'Inter_600SemiBold', color: '#fff', minWidth: 34, textAlign: 'center' },

  fullscreenBtn: { position: 'absolute', top: 10, right: 10, width: 48, height: 48, borderRadius: 12, backgroundColor: 'rgba(0,0,0,0.55)', alignItems: 'center', justifyContent: 'center', zIndex: 30, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },

  miniMap: { position: 'absolute', top: 10, left: 10, zIndex: 10, pointerEvents: 'none' as any },
  miniMapInner: { width: 90, height: 68, backgroundColor: 'rgba(15,17,23,0.75)', borderRadius: 6, borderWidth: 1, borderColor: C.border, overflow: 'hidden' },
  miniMapDot: { position: 'absolute', width: 5, height: 5, borderRadius: 3 },

  reserveRow: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: C.surface, borderRadius: 12, padding: 12, marginBottom: 8, borderWidth: 1, borderColor: C.border },
  pinBadge: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  pinBadgeText: { fontSize: 10, fontFamily: 'Inter_700Bold', color: '#fff' },
  reserveInfo: { flex: 1 },
  reserveTitle: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: C.text },
  reserveMeta: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textMuted, marginTop: 2 },
  noReservesCard: { backgroundColor: C.surface, borderRadius: 14, padding: 24, alignItems: 'center', gap: 10, borderWidth: 1, borderColor: C.border },
  noReservesText: { fontSize: 14, fontFamily: 'Inter_500Medium', color: C.textSub },
  addReserveFromPlanBtn: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 10, backgroundColor: C.primaryBg, borderWidth: 1, borderColor: C.primary + '40' },
  addReserveFromPlanText: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: C.primary },
  exportBtn: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: C.primaryBg, borderWidth: 1, borderColor: C.primary + '40' },
  exportBtnText: { fontSize: 11, fontFamily: 'Inter_600SemiBold', color: C.primary },

  modalOverlay: { flex: 1, backgroundColor: 'rgba(0,0,0,0.6)', justifyContent: 'flex-end', padding: 16, alignItems: 'center' },
  modalCard: { backgroundColor: C.surface, borderRadius: 18, padding: 16, gap: 12, maxHeight: '90%', width: '100%', maxWidth: 560 },
  modalHeader: { flexDirection: 'row', gap: 12, alignItems: 'flex-start' },
  modalPin: { width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  modalPinText: { fontSize: 12, fontFamily: 'Inter_700Bold', color: '#fff' },
  modalTitle: { fontSize: 15, fontFamily: 'Inter_600SemiBold', color: C.text },
  modalMeta: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textMuted, marginTop: 2 },
  modalDesc: { fontSize: 13, fontFamily: 'Inter_400Regular', color: C.textSub, lineHeight: 18 },
  modalBadges: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  deadlineBadge: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 8, paddingVertical: 4, backgroundColor: C.surface2, borderRadius: 6, borderWidth: 1, borderColor: C.border },
  deadlineText: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textMuted },
  modalActionStack: { gap: 8, marginTop: 2 },
  modalPlanBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, paddingVertical: 12, backgroundColor: C.primary, borderRadius: 12, borderWidth: 1, borderColor: C.primary },
  modalPlanBtnDisabled: { backgroundColor: C.surface2, borderColor: C.border },
  modalPlanText: { fontSize: 14, fontFamily: 'Inter_700Bold', color: '#fff' },
  modalPlanTextDisabled: { color: C.textMuted },
  modalOpenBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6, paddingVertical: 12, backgroundColor: C.primaryBg, borderRadius: 12, borderWidth: 1, borderColor: C.primary + '40' },
  modalOpenText: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: C.primary },
  qrModalCard: { backgroundColor: C.surface, borderRadius: 18, padding: 16, gap: 12, maxHeight: '80%', width: '100%', maxWidth: 400 },
  qrModalIconWrap: { width: 36, height: 36, borderRadius: 18, backgroundColor: C.primaryBg, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: C.primary + '30' },
  qrModalBody: { alignItems: 'center', paddingVertical: 8 },
  qrModalHint: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textMuted, textAlign: 'center', lineHeight: 17 },

  emptyState: { flexGrow: 1, alignItems: 'center', justifyContent: 'center', padding: 28, gap: 12 },
  emptyIconWrap: {
    width: 88, height: 88, borderRadius: 44,
    backgroundColor: C.primaryBg, borderWidth: 1, borderColor: C.primary + '25',
    alignItems: 'center', justifyContent: 'center', marginBottom: 4,
  },
  emptyTitle: { fontSize: 20, fontFamily: 'Inter_700Bold', color: C.text, textAlign: 'center' },
  emptySubtitle: { fontSize: 14, fontFamily: 'Inter_400Regular', color: C.textMuted, textAlign: 'center', lineHeight: 21, maxWidth: 300 },
  emptyFeatures: { width: '100%', gap: 0, marginVertical: 8, backgroundColor: C.surface, borderRadius: 14, borderWidth: 1, borderColor: C.border, overflow: 'hidden' },
  emptyFeatureRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 14, borderBottomWidth: 1, borderBottomColor: C.border },
  emptyFeatureDot: { width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', flexShrink: 0, marginTop: 1 },
  emptyFeatureTitle: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: C.text, marginBottom: 2 },
  emptyFeatureDesc: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textMuted, lineHeight: 17 },
  emptyBtn: { flexDirection: 'row', alignItems: 'center', gap: 8, backgroundColor: C.primary, borderRadius: 12, paddingHorizontal: 24, paddingVertical: 14, marginTop: 4 },
  emptyBtnText: { fontSize: 15, fontFamily: 'Inter_700Bold', color: '#fff' },

  newPlanField: { gap: 6 },
  newPlanRow: { flexDirection: 'row', gap: 10 },
  newPlanLabel: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.textSub },
  newPlanInput: { borderWidth: 1.5, borderColor: C.border, borderRadius: 10, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, fontFamily: 'Inter_400Regular', color: C.text, backgroundColor: C.surface2 },
  newPlanChip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 20, borderWidth: 1.5, borderColor: C.border, backgroundColor: C.surface2 },
  newPlanChipActive: { borderColor: C.primary, backgroundColor: C.primary + '15' },
  newPlanChipText: { fontSize: 13, fontFamily: 'Inter_500Medium', color: C.textSub },
  newPlanChipTextActive: { color: C.primary, fontFamily: 'Inter_600SemiBold' },
  newPlanBtns: { flexDirection: 'row', gap: 10 },
  newPlanImportBtn: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, borderRadius: 12, borderWidth: 2, borderStyle: 'dashed', borderColor: C.primary + '50', backgroundColor: C.primaryBg },
  newPlanImportBtnText: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: C.primary },
  newPlanImportBtnSub: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.primary + 'AA', marginTop: 2 },
  newPlanImportRequired: { paddingHorizontal: 7, paddingVertical: 3, borderRadius: 8, backgroundColor: C.open + '15', borderWidth: 1, borderColor: C.open + '35' },
  newPlanImportRequiredText: { fontSize: 10, fontFamily: 'Inter_600SemiBold', color: C.open },
  newPlanFileChip: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12, borderRadius: 12, backgroundColor: C.closedBg, borderWidth: 1.5, borderColor: C.closed + '40' },
  newPlanFileChipIcon: { width: 36, height: 36, borderRadius: 18, backgroundColor: C.closed + '25', alignItems: 'center', justifyContent: 'center' },
  newPlanFileChipName: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: C.closed },
  newPlanFileChipSub: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.closed + 'AA', marginTop: 1 },
  cancelBtn: { flex: 1, paddingVertical: 12, borderRadius: 12, borderWidth: 1, borderColor: C.border, alignItems: 'center', justifyContent: 'center' },
  cancelBtnText: { fontSize: 14, fontFamily: 'Inter_500Medium', color: C.textSub },
  confirmBtn: { flex: 2, flexDirection: 'row', gap: 6, paddingVertical: 12, borderRadius: 12, backgroundColor: C.primary, alignItems: 'center', justifyContent: 'center' },
  confirmBtnText: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: '#fff' },

  structureHint: { fontSize: 13, fontFamily: 'Inter_400Regular', color: C.textMuted, lineHeight: 19, marginBottom: 16, textAlign: 'center' },
  structureHeaderAddBtn: { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 10, backgroundColor: C.primaryBg, borderWidth: 1, borderColor: C.primary + '40' },
  structureHeaderAddText: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: C.primary },
  structureBuilding: { backgroundColor: C.surface, borderRadius: 14, borderWidth: 1, borderColor: C.border, marginBottom: 12, overflow: 'hidden' },
  structureBuildingHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 12, backgroundColor: C.surface2, borderBottomWidth: 1, borderBottomColor: C.border },
  structureBuildingName: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: C.text, flex: 1 },
  structureLevelRow: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 14, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: C.border + '80' },
  structureLevelName: { fontSize: 13, fontFamily: 'Inter_500Medium', color: C.textSub, flex: 1 },
  structureLevelAddBtn: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: C.primaryBg, borderWidth: 1, borderColor: C.primary + '40' },
  structureLevelAddText: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.primary },


});
