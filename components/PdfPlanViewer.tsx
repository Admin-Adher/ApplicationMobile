import React, { useState, useRef, useEffect, useCallback, useImperativeHandle, forwardRef, useMemo } from 'react';
import {
  Alert, View, Text, TouchableOpacity, StyleSheet, Platform,
  ActivityIndicator, ScrollView,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { C } from '@/constants/colors';
import { PlanDrawing, PlanDrawingTool, Reserve, type SitePlan } from '@/constants/types';
import { genId } from '@/lib/utils';
import * as FileSystem from 'expo-file-system/legacy';
import * as pdfjsLib from '@/lib/pdfjs';
import { useAuth } from '@/context/AuthContext';
import { nativePlanMediaV3 } from '@/lib/nativePlanMediaV3';
import { openPilotPdf, ensurePlanCached, getCachedPlanUri, getPlanUriForDisplay } from '@/lib/planCache';
import { isResolvablePlanUri, planWebViewBaseUrl } from '@/lib/planDisplay';
import { reusePdfRuntime } from '../lib/pdfjsRuntime';
import { getLoadedBundledPdfJsSources, loadBundledPdfJsSources } from '@/lib/pdfjsAsset';
import { getReservePinColor } from '@/lib/planPinColor';
import { currentMediaCacheUserId, isManagedMediaRef, resolveMediaRef } from '@/lib/media';
import { useNetwork } from '@/context/NetworkContext';
import { filterPlanDrawingsByPage, sanitizePlanDrawings } from '@/lib/plan-annotations/model';
import {
  parseNativePdfPlanBridgeMessage,
  serializeForInlineScript,
} from './pdfPlanViewerNativeBridge';

const PALETTE = [
  '#EF4444', '#F97316', '#EAB308', '#22C55E',
  '#3B82F6', '#8B5CF6', '#EC4899', '#1A2742', '#FFFFFF',
];

const WIDTHS = [1, 3, 6, 10, 16];
const PALETTE_ACCESSIBILITY_KEYS: Record<string, string> = {
  '#EF4444': 'pdfPlanViewer.colors.red',
  '#F97316': 'pdfPlanViewer.colors.orange',
  '#EAB308': 'pdfPlanViewer.colors.yellow',
  '#22C55E': 'pdfPlanViewer.colors.green',
  '#3B82F6': 'pdfPlanViewer.colors.blue',
  '#8B5CF6': 'pdfPlanViewer.colors.purple',
  '#EC4899': 'pdfPlanViewer.colors.pink',
  '#1A2742': 'pdfPlanViewer.colors.black',
  '#FFFFFF': 'pdfPlanViewer.colors.white',
};

function paletteAccessibilityKey(value: string): string {
  return PALETTE_ACCESSIBILITY_KEYS[value.toUpperCase()] ?? 'pdfPlanViewer.colors.custom';
}

function strokeWidthAccessibilityKey(value: number): string {
  if (value <= 1) return 'pdfPlanViewer.widths.thin';
  if (value <= 6) return 'pdfPlanViewer.widths.medium';
  return 'pdfPlanViewer.widths.thick';
}

// Reuse only the bare PDF raster, never pins, annotations, credentials or URLs.
// Every open still resolves access and verifies the bytes before a cache hit.
const pageRasters = new Map<string, { key: string; png: string }>();
let rasterOwner: string | null = null;
function ownsRasters(owner: string | null): boolean {
  const active = currentMediaCacheUserId();
  if (active !== rasterOwner) {
    pageRasters.clear();
    rasterOwner = active;
  }
  return !!active && active === owner;
}
function rememberRaster(id: string, key: string, png: string) {
  pageRasters.delete(id);
  pageRasters.set(id, {key, png});
  if (pageRasters.size > 6) {
    const oldest = pageRasters.keys().next().value;
    if (oldest !== undefined) pageRasters.delete(oldest);
  }
}

function canUseDirectLocalUri(uri: string): boolean {
  return Platform.OS !== 'web' && uri.startsWith('file://');
}

const TOOLS: { id: PlanDrawingTool; icon: string; labelKey: string }[] = [
  { id: 'pen',       icon: 'pencil',         labelKey: 'pdfPlanViewer.tools.pen' },
  { id: 'line',      icon: 'remove',         labelKey: 'pdfPlanViewer.tools.line' },
  { id: 'arrow',     icon: 'arrow-forward',  labelKey: 'pdfPlanViewer.tools.arrow' },
  { id: 'rect',      icon: 'square-outline', labelKey: 'pdfPlanViewer.tools.rect' },
  { id: 'ellipse',   icon: 'ellipse-outline',labelKey: 'pdfPlanViewer.tools.ellipse' },
  { id: 'text',      icon: 'text',           labelKey: 'pdfPlanViewer.tools.text' },
  { id: 'cloud',     icon: 'cloud-outline',  labelKey: 'pdfPlanViewer.tools.cloud' },
  { id: 'highlight', icon: 'brush-outline',  labelKey: 'pdfPlanViewer.tools.highlight' },
];

type PdfPlanViewerCopy = {
  loadingPlan: string;
  loadPdfError: string;
  loadImageError: string;
  checkConnection: string;
  embeddedPdfJsError: string;
  inputTextPlaceholder: string;
};

function escapeHtmlText(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getPlanDrawingSignature(drawings: PlanDrawing[] | undefined | null): string {
  const normalized = (drawings ?? []).map(d => ({
    id: d.id,
    tool: d.tool,
    page: d.page ?? 1,
    color: d.color,
    strokeWidth: d.strokeWidth,
    text: d.text ?? '',
    fontSize: d.fontSize ?? null,
    opacity: d.opacity ?? null,
    points: d.points ?? [],
  }));
  return JSON.stringify(normalized);
}

export interface PdfPlanViewerProps {
  mediaPlan?: SitePlan;
  selectionDisplay?: (owner: string, ref: string) => Promise<string | undefined>;
  planUri: string;
  planId: string;
  annotations?: PlanDrawing[];
  onAnnotationsChange: (drawings: PlanDrawing[]) => void;
  reserves: Reserve[];
  ghostReserves?: Reserve[];
  pinNumberMap: Map<string, number>;
  pinSizes?: Record<string, number>;
  focusedPinId?: string | null;
  onReserveSelect: (reserve: Reserve) => void;
  onPlanTap: (planX: number, planY: number) => void;
  onPinMove?: (reserveId: string, planX: number, planY: number) => void;
  onPinFocus?: (reserveId: string | null) => void;
  canAnnotate: boolean;
  canCreate: boolean;
  placing?: boolean;
  onAnnotatingChange?: (active: boolean) => void;
  canMovePins?: boolean;
  pinSize?: number;
  onZoomChange?: (zoom: number) => void;
  isImagePlan?: boolean;
  onReady?: () => void;
  companies?: Array<{ name: string; color: string }>;
}

export interface PdfPlanViewerHandle {
  zoomIn(): void;
  zoomOut(): void;
  resetView(): void;
  captureImageDataUrl(): Promise<string | null>;
  currentSheetImage?(id:string,uri:string): string | undefined;
  currentSheetPage?(id:string): number | undefined;
  setReaderForeground?(visible: boolean): void;
}

function cloudPath(x1: number, y1: number, x2: number, y2: number): string {
  const sx = Math.min(x1, x2), ex = Math.max(x1, x2);
  const sy = Math.min(y1, y2), ey = Math.max(y1, y2);
  const w = Math.max(ex - sx, 0.75), h = Math.max(ey - sy, 0.75);
  const nx = 5, ny = Math.max(2, Math.min(12, Math.round(h / Math.max(w / nx, 0.15))));
  const bw = w / nx, bh = h / ny;
  const rx = bw * 0.55, ry = bh * 0.55;
  let d = `M ${sx + bw / 2} ${sy}`;
  for (let i = 0; i < nx; i++) d += ` a ${rx} ${ry} 0 0 1 ${bw} 0`;
  for (let i = 0; i < ny; i++) d += ` a ${rx} ${ry} 0 0 1 0 ${bh}`;
  for (let i = 0; i < nx; i++) d += ` a ${rx} ${ry} 0 0 1 ${-bw} 0`;
  for (let i = 0; i < ny; i++) d += ` a ${rx} ${ry} 0 0 1 0 ${-bh}`;
  return d + ' Z';
}

function annSvg(d: PlanDrawing, cw: number, ch: number): React.ReactElement | null {
  const px = (v: number) => (v / 100) * cw;
  const py = (v: number) => (v / 100) * ch;
  const pts = d.points.map(p => ({ x: px(p.x), y: py(p.y) }));
  if (!pts.length) return null;
  const c = d.color, sw = d.strokeWidth;
  const k = d.id;

  if (d.tool === 'pen') {
    if (pts.length < 2) return null;
    const path = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
    return <path key={k} d={path} stroke={c} strokeWidth={sw} fill="none" strokeLinecap="round" strokeLinejoin="round" />;
  }
  if (d.tool === 'line') {
    const [a, b] = [pts[0], pts[pts.length - 1]];
    return <line key={k} x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={c} strokeWidth={sw} strokeLinecap="round" />;
  }
  if (d.tool === 'arrow') {
    const [a, b] = [pts[0], pts[pts.length - 1]];
    const dx = b.x - a.x, dy = b.y - a.y, len = Math.sqrt(dx * dx + dy * dy);
    if (len < 1) return null;
    const ux = dx / len, uy = dy / len, as = Math.max(sw * 4, 12);
    const ax1 = b.x - as * (ux - uy * 0.4), ay1 = b.y - as * (uy + ux * 0.4);
    const ax2 = b.x - as * (ux + uy * 0.4), ay2 = b.y - as * (uy - ux * 0.4);
    return (
      <g key={k}>
        <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} stroke={c} strokeWidth={sw} strokeLinecap="round" />
        <polygon points={`${b.x},${b.y} ${ax1},${ay1} ${ax2},${ay2}`} fill={c} />
      </g>
    );
  }
  if (d.tool === 'rect') {
    const [a, b] = [pts[0], pts[pts.length - 1]];
    return <rect key={k} x={Math.min(a.x, b.x)} y={Math.min(a.y, b.y)}
      width={Math.abs(b.x - a.x)} height={Math.abs(b.y - a.y)}
      stroke={c} strokeWidth={sw} fill="none" strokeLinejoin="round" />;
  }
  if (d.tool === 'ellipse') {
    const [a, b] = [pts[0], pts[pts.length - 1]];
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    return <ellipse key={k} cx={cx} cy={cy}
      rx={Math.max(1, Math.abs(b.x - a.x) / 2)} ry={Math.max(1, Math.abs(b.y - a.y) / 2)}
      stroke={c} strokeWidth={sw} fill="none" />;
  }
  if (d.tool === 'text') {
    return <text key={k} x={pts[0].x} y={pts[0].y} fill={c}
      fontSize={d.fontSize ?? 14} fontFamily="Arial,sans-serif" fontWeight="600">
      {d.text ?? ''}
    </text>;
  }
  if (d.tool === 'cloud') {
    const [a, b] = [pts[0], pts[pts.length - 1]];
    return <path key={k} d={cloudPath(a.x, a.y, b.x, b.y)} stroke={c} strokeWidth={sw} fill="none" />;
  }
  if (d.tool === 'highlight') {
    const [a, b] = [pts[0], pts[pts.length - 1]];
    return <rect key={k} x={Math.min(a.x, b.x)} y={Math.min(a.y, b.y)}
      width={Math.abs(b.x - a.x)} height={Math.abs(b.y - a.y)}
      fill={c} opacity={0.3} stroke={c} strokeWidth={1} />;
  }
  return null;
}

const PdfPlanViewer = forwardRef<PdfPlanViewerHandle, PdfPlanViewerProps>((props, ref) => {
  if (Platform.OS !== 'web') {
    return <ScopedMobileViewer {...props} ref={ref as any} />;
  }
  return <WebViewer {...props} ref={ref as any} />;
});
PdfPlanViewer.displayName = 'PdfPlanViewer';
export default PdfPlanViewer;

const inlinePdfRuntime = reusePdfRuntime((pdfJsSource, pdfJsWorkerSource) => {
  const safePdfJsSource = serializeForInlineScript(pdfJsSource ?? '');
  const safePdfJsWorkerSource = serializeForInlineScript(pdfJsWorkerSource ?? '');
  return { safePdfJsSource, safePdfJsWorkerSource };
});

function buildMobileHtml(
  planUri: string,
  annotations: PlanDrawing[],
  reserves: Reserve[],
  pinMap: Map<string, number>,
  canAnnotate: boolean,
  canCreate: boolean,
  canMovePins: boolean = true,
  pinSize: number = 22,
  isImagePlan: boolean = false,
  ghostReserves: Reserve[] = [],
  pinSizes: Record<string, number> = {},
  companies: Array<{ name: string; color: string }> = [],
  copy: PdfPlanViewerCopy,
  pdfJsSource: string | null = null,
  pdfJsWorkerSource: string | null = null,
  mightReuseRaster = false,
): string {
  const pinsData = reserves
    .filter(r => r.planX != null && r.planY != null)
    .map(r => ({
      id: r.id,
      planX: r.planX,
      planY: r.planY,
      color: getReservePinColor(r, companies),
      num: r.id === '__draft_reserve_pin__' ? '+' : pinMap.get(r.id) ?? '…',
      size: Math.max(8, Math.round(pinSize * (pinSizes[r.id] ?? 1.0))),
    }));

  const ghostPinsData = ghostReserves
    .filter(r => r.planX != null && r.planY != null)
    .map(r => ({
      id: r.id,
      planX: r.planX,
      planY: r.planY,
      color: getReservePinColor(r, companies),
      num: pinMap.get(r.id) ?? '…',
      size: Math.max(8, Math.round(pinSize * (pinSizes[r.id] ?? 1.0))),
    }));

  // Every value placed inside the initial inline script must be HTML-parser
  // safe. JSON.stringify alone does not neutralize a user supplied </script>.
  const safePlanUri = serializeForInlineScript(planUri);
  const safeAnns = serializeForInlineScript(sanitizePlanDrawings(annotations ?? []));
  const safePins = serializeForInlineScript(pinsData);
  const safeGhostPins = serializeForInlineScript(ghostPinsData);
  const { safePdfJsSource, safePdfJsWorkerSource } = inlinePdfRuntime(pdfJsSource, pdfJsWorkerSource);
  const safeCopy = serializeForInlineScript(copy);
  const loadingPlanHtml = escapeHtmlText(copy.loadingPlan);
  const loadPdfErrorHtml = escapeHtmlText(copy.loadPdfError);
  const checkConnectionHtml = escapeHtmlText(copy.checkConnection);
  const inputTextPlaceholderHtml = escapeHtmlText(copy.inputTextPlaceholder);

  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>
*{margin:0;padding:0;box-sizing:border-box;-webkit-tap-highlight-color:transparent;}
html,body{width:100%;height:100%;overflow:hidden;background:#0F1117;touch-action:none;}
#container{width:100%;height:100%;position:relative;overflow:hidden;}
#inner{position:absolute;top:0;left:0;transform-origin:0 0;will-change:transform;backface-visibility:hidden;transform:translate3d(0,0,0);}
#pdf-canvas{display:block;box-shadow:0 4px 24px rgba(0,0,0,0.5);backface-visibility:hidden;}
#ann-svg{position:absolute;top:0;left:0;pointer-events:none;}
#cur-svg{position:absolute;top:0;left:0;pointer-events:all;}
#ghost-layer{position:absolute;top:0;left:0;}
#pins-layer{position:absolute;top:0;left:0;}
  .pin{position:absolute;border-radius:50%;display:flex;align-items:center;justify-content:center;border:1.5px solid rgba(255,255,255,0.85);box-shadow:0 2px 8px rgba(0,0,0,0.42);cursor:pointer;transition:box-shadow 0.15s,border-color 0.15s;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;touch-action:none;transform-origin:center center;}
  .pin-focused{animation:pinPulse 1.05s ease-in-out infinite;z-index:30;}
  .pin span{color:#fff;font-weight:700;font-family:Arial;line-height:1;pointer-events:none;}
  #container.is-interacting .pin{box-shadow:none;transition:none;border-color:rgba(255,255,255,0.62);}
  #container.is-interacting .pin-focused{animation:none;}
  @keyframes pinPulse{0%,100%{box-shadow:0 0 0 3px rgba(251,191,36,0.32),0 2px 8px rgba(0,0,0,0.42)}50%{box-shadow:0 0 0 7px rgba(251,191,36,0.18),0 0 14px rgba(251,191,36,0.55),0 2px 8px rgba(0,0,0,0.42)}}
#loading{position:fixed;top:0;left:0;width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;background:#0F1117;}
#loading-spinner{width:36px;height:36px;border:3px solid #1E3A5F;border-top-color:#003082;border-radius:50%;animation:spin 0.8s linear infinite;}
#loading-text{color:#94A3B8;font-family:Arial;font-size:13px;}
@keyframes spin{to{transform:rotate(360deg);}}
@media (prefers-reduced-motion:reduce){.pin{transition:none}.pin-focused{animation:none}#loading-spinner{animation:none}}
#error-msg{position:fixed;top:0;left:0;width:100%;height:100%;display:none;flex-direction:column;align-items:center;justify-content:center;gap:10px;background:#0F1117;color:#EF4444;font-family:Arial;font-size:13px;text-align:center;padding:24px;}
#text-overlay{display:none;position:fixed;top:0;left:0;width:100%;height:100%;background:rgba(0,0,0,0.6);align-items:center;justify-content:center;z-index:999;}
#text-input{background:#1E293B;color:#fff;border:2px solid #003082;border-radius:8px;padding:10px 14px;font-size:15px;width:240px;outline:none;font-family:Arial;}
</style>
</head><body>
<div id="loading"><div id="loading-spinner"></div><div id="loading-text">${loadingPlanHtml}</div></div>
<div id="error-msg">${loadPdfErrorHtml}<br>${checkConnectionHtml}</div>
<div id="container" style="display:none">
  <div id="inner">
    <canvas id="pdf-canvas"></canvas>
    <svg id="ann-svg" xmlns="http://www.w3.org/2000/svg"></svg>
    <svg id="cur-svg" xmlns="http://www.w3.org/2000/svg"></svg>
    <div id="ghost-layer"></div>
    <div id="pins-layer"></div>
  </div>
</div>
<div id="text-overlay"><input id="text-input" type="text" placeholder="${inputTextPlaceholderHtml}" maxlength="80"></div>
<script>
(function(){
var PLAN_URI=${safePlanUri};
var tryRaster=${mightReuseRaster ? 'true' : 'false'};
var IS_IMAGE=${isImagePlan ? 'true' : 'false'};
var draws=${safeAnns};
var pinsData=${safePins};
var ghostPinsData=${safeGhostPins};
var CAN_ANNOTATE=${canAnnotate};
var CAN_CREATE=${canCreate};
var CAN_MOVE_PINS=${canMovePins !== false ? 'true' : 'false'};
var PIN_SIZE=${pinSize};
var PDFJS_SOURCE=${safePdfJsSource};
var PDFJS_WORKER_SOURCE=${safePdfJsWorkerSource};
var COPY=${safeCopy};

var focusedPinId=null;
var mode='view',tool='pen',color='#EF4444',sw=2;
var live=null,undosByPage={},redosByPage={};
var cw=0,ch=0,pageNum=1,pageCount=0,pdfDoc=null;
var zoom=1,panX=0,panY=0;
var MIN_ZOOM=0.2,MAX_ZOOM=3.5;
var panning=false,panSX=0,panSY=0,panSPX=0,panSPY=0;
var pinchDist0=0,pinchZoom0=1;
var touchSX=0,touchSY=0,isDragging=false,drawing=false;
var isPinching=false,lastPinchEndTime=0;
var pendingTextPos=null;
var lastTapTime=0,lastTapX=0,lastTapY=0;
var transformRaf=null,interactionTimer=null,interactionActive=false;

var container=document.getElementById('container');
var inner=document.getElementById('inner');
var pdfCanvas=document.getElementById('pdf-canvas');
var annSvg=document.getElementById('ann-svg');
var curSvg=document.getElementById('cur-svg');
var ghostLayer=document.getElementById('ghost-layer');
var pinsLayer=document.getElementById('pins-layer');
var loading=document.getElementById('loading');
var errMsg=document.getElementById('error-msg');
var textOverlay=document.getElementById('text-overlay');
var textInput=document.getElementById('text-input');

function post(obj){if(window.ReactNativeWebView){window.ReactNativeWebView.postMessage(JSON.stringify(obj));}}
function newDrawingId(){
  return 'ann-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,12);
}
function clampZoom(value){return Math.max(MIN_ZOOM,Math.min(MAX_ZOOM,value));}
function drawingPage(d){
  var value=Number(d&&d.page);
  return Number.isFinite(value)&&value>=1?Math.floor(value):1;
}
function drawingsForPage(page){return draws.filter(function(d){return drawingPage(d)===page;});}
function stackFor(store,page){if(!store[page])store[page]=[];return store[page];}
function pushPageSnapshot(store,page,snapshot){
  var stack=stackFor(store,page);
  stack.push(JSON.parse(JSON.stringify(snapshot)));
  if(stack.length>20)stack.shift();
}
function replacePageDrawings(page,pageDrawings){
  draws=draws.filter(function(d){return drawingPage(d)!==page;}).concat(pageDrawings);
}
function postAnnotationState(){
  var pageDraws=drawingsForPage(pageNum);
  post({
    type:'annotationState',
    canUndo:stackFor(undosByPage,pageNum).length>0,
    canRedo:stackFor(redosByPage,pageNum).length>0,
    canClear:pageDraws.length>0,
    annotationCount:pageDraws.length
  });
}
var hasLocalAnnotationChanges=false;
var lastLocalAnnotationSignature=JSON.stringify(draws);
function annotationSignature(items){
  try{return JSON.stringify((Array.isArray(items)?items:[]).map(function(d){return {id:d.id,tool:d.tool,page:d.page||1,color:d.color,strokeWidth:d.strokeWidth,text:d.text||'',fontSize:d.fontSize||null,opacity:d.opacity==null?null:d.opacity,points:d.points||[]};}));}
  catch(e){return '';}
}
function postAnnotationsChange(){
  if(!CAN_ANNOTATE)return;
  hasLocalAnnotationChanges=true;
  lastLocalAnnotationSignature=annotationSignature(draws);
  post({
    type:'annotationsChange',
    annotations:draws,
    canUndo:stackFor(undosByPage,pageNum).length>0,
    canRedo:stackFor(redosByPage,pageNum).length>0,
    canClear:drawingsForPage(pageNum).length>0
  });
}
function rememberUndo(page){
  pushPageSnapshot(undosByPage,page,drawingsForPage(page));
  redosByPage[page]=[];
  postAnnotationState();
}

function setInteracting(active){
  interactionActive=active;
  if(active)container.classList.add('is-interacting');
  else container.classList.remove('is-interacting');
}

function markInteracting(){
  if(!interactionActive)setInteracting(true);
  clearTimeout(interactionTimer);
  clearTimeout(rerenderTimer);
}

function endInteractionSoon(){
  clearTimeout(interactionTimer);
  interactionTimer=setTimeout(function(){setInteracting(false);},160);
}

var lastPinZoom=1;
function applyTNow(){
  inner.style.transform='translate3d('+panX+'px,'+panY+'px,0) scale('+zoom+')';
  if(lastPinZoom!==zoom){lastPinZoom=zoom;applyPinVisualScale();}
}

function applyT(){
  if(transformRaf!==null)return;
  transformRaf=requestAnimationFrame(function(){
    transformRaf=null;
    applyTNow();
  });
}

function getPinDensityScale(){
  var count=(pinsData&&pinsData.length)||0;
  var ghostCount=(ghostPinsData&&ghostPinsData.length)||0;
  count=Math.max(count,ghostCount);
  if(count>=160)return 0.62;
  if(count>=100)return 0.72;
  if(count>=60)return 0.82;
  if(count>=35)return 0.9;
  return 1;
}

function getPinVisualScale(mult,rawSize){
  var safeZoom=Math.max(zoom||1,1);
  var baseSize=Math.max(1,rawSize||PIN_SIZE||1);
  var densityScale=getPinDensityScale();
  var count=Math.max((pinsData&&pinsData.length)||0,(ghostPinsData&&ghostPinsData.length)||0);
  var minReadableSize=count>=160?14.5:15.5;
  var maxReadableSize=count>=160?18:19;
  var targetScreenSize=Math.max(minReadableSize,Math.min(maxReadableSize,baseSize*densityScale*(mult||1)));
  var scale=targetScreenSize/(baseSize*safeZoom);
  var minScale=minReadableSize/(baseSize*safeZoom);
  return Math.max(minScale,Math.min(1.12,scale));
}

function setPinScaleMultiplier(el,mult,rawSize){
  if(rawSize)el.setAttribute('data-pin-size',String(rawSize));
  var size=parseFloat(el.getAttribute('data-pin-size')||String(PIN_SIZE))||PIN_SIZE;
  el.setAttribute('data-pin-scale-mult',String(mult||1));
  el.style.transform='scale('+getPinVisualScale(mult||1,size)+')';
}

function getPinLabelFontSize(num,rawSize){
  var digits=String(num||'').length;
  var ratio=digits>=3?0.54:(digits===2?0.6:0.66);
  return Math.max(8,Math.round((rawSize||PIN_SIZE)*ratio));
}

function applyPinVisualScale(){
  var els=document.querySelectorAll('.pin');
  for(var i=0;i<els.length;i++){
    var el=els[i];
    var mult=parseFloat(el.getAttribute('data-pin-scale-mult')||'1')||1;
    var size=parseFloat(el.getAttribute('data-pin-size')||String(PIN_SIZE))||PIN_SIZE;
    el.style.transform='scale('+getPinVisualScale(mult,size)+')';
  }
}

function screenToCanvas(sx,sy){
  var r=container.getBoundingClientRect();
  return{x:(sx-r.left-panX)/zoom,y:(sy-r.top-panY)/zoom};
}

function toPct(cx,cy){
  return{px:Math.min(100,Math.max(0,(cx/(cw||1))*100)),py:Math.min(100,Math.max(0,(cy/(ch||1))*100))};
}

function ns(tag,attrs){
  var el=document.createElementNS('http://www.w3.org/2000/svg',tag);
  for(var k in attrs)el.setAttribute(k,attrs[k]);
  return el;
}

function cloudPath(x1,y1,x2,y2){
  var sx=Math.min(x1,x2),ex=Math.max(x1,x2),sy=Math.min(y1,y2),ey=Math.max(y1,y2);
  var w=Math.max(ex-sx,0.75),h=Math.max(ey-sy,0.75),nx=5,ny=Math.max(2,Math.min(12,Math.round(h/Math.max(w/nx,0.15))));
  var bw=w/nx,bh=h/ny,rx=bw*0.55,ry=bh*0.55;
  var d='M '+(sx+bw/2)+' '+sy;
  for(var i=0;i<nx;i++)d+=' a '+rx+' '+ry+' 0 0 1 '+bw+' 0';
  for(var i=0;i<ny;i++)d+=' a '+rx+' '+ry+' 0 0 1 0 '+bh;
  for(var i=0;i<nx;i++)d+=' a '+rx+' '+ry+' 0 0 1 '+(-bw)+' 0';
  for(var i=0;i<ny;i++)d+=' a '+rx+' '+ry+' 0 0 1 0 '+(-bh);
  return d+' Z';
}

function drawingToEl(d){
  var ppx=function(v){return(v/100)*cw;};
  var ppy=function(v){return(v/100)*ch;};
  var pts=d.points.map(function(p){return{x:ppx(p.x),y:ppy(p.y)};});
  if(!pts.length)return null;
  if(d.tool==='pen'){
    if(pts.length<2)return null;
    var pd=pts.map(function(p,i){return(i===0?'M':'L')+p.x.toFixed(1)+','+p.y.toFixed(1);}).join(' ');
    return ns('path',{d:pd,stroke:d.color,'stroke-width':d.strokeWidth,fill:'none','stroke-linecap':'round','stroke-linejoin':'round'});
  }
  if(d.tool==='line'){
    var a=pts[0],b=pts[pts.length-1];
    return ns('line',{x1:a.x,y1:a.y,x2:b.x,y2:b.y,stroke:d.color,'stroke-width':d.strokeWidth,'stroke-linecap':'round'});
  }
  if(d.tool==='arrow'){
    var a=pts[0],b=pts[pts.length-1];
    var dx=b.x-a.x,dy=b.y-a.y,len=Math.sqrt(dx*dx+dy*dy);
    if(len<1)return null;
    var ux=dx/len,uy=dy/len,as=Math.max(d.strokeWidth*4,12);
    var g=ns('g',{});
    g.appendChild(ns('line',{x1:a.x,y1:a.y,x2:b.x,y2:b.y,stroke:d.color,'stroke-width':d.strokeWidth,'stroke-linecap':'round'}));
    var pStr=b.x+','+b.y+' '+(b.x-as*(ux-uy*0.4))+','+(b.y-as*(uy+ux*0.4))+' '+(b.x-as*(ux+uy*0.4))+','+(b.y-as*(uy-ux*0.4));
    g.appendChild(ns('polygon',{points:pStr,fill:d.color}));
    return g;
  }
  if(d.tool==='rect'){
    var a=pts[0],b=pts[pts.length-1];
    return ns('rect',{x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(b.x-a.x),height:Math.abs(b.y-a.y),stroke:d.color,'stroke-width':d.strokeWidth,fill:'none','stroke-linejoin':'round'});
  }
  if(d.tool==='ellipse'){
    var a=pts[0],b=pts[pts.length-1];
    return ns('ellipse',{cx:(a.x+b.x)/2,cy:(a.y+b.y)/2,rx:Math.max(1,Math.abs(b.x-a.x)/2),ry:Math.max(1,Math.abs(b.y-a.y)/2),stroke:d.color,'stroke-width':d.strokeWidth,fill:'none'});
  }
  if(d.tool==='text'){
    var el=ns('text',{x:pts[0].x,y:pts[0].y,fill:d.color,'font-size':d.fontSize||14,'font-family':'Arial,sans-serif','font-weight':'600'});
    el.textContent=d.text||'';
    return el;
  }
  if(d.tool==='cloud'){
    var a=pts[0],b=pts[pts.length-1];
    return ns('path',{d:cloudPath(a.x,a.y,b.x,b.y),stroke:d.color,'stroke-width':d.strokeWidth,fill:'none'});
  }
  if(d.tool==='highlight'){
    var a=pts[0],b=pts[pts.length-1];
    return ns('rect',{x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),width:Math.abs(b.x-a.x),height:Math.abs(b.y-a.y),fill:d.color,opacity:'0.3',stroke:d.color,'stroke-width':'1'});
  }
  return null;
}

function hasDrawableGeometry(d){
  if(!d||!Array.isArray(d.points))return false;
  if(d.tool==='text')return d.points.length>=1&&typeof d.text==='string'&&d.text.trim().length>0;
  if(d.points.length<2)return false;
  var first=d.points[0];
  return d.points.slice(1).some(function(point){return point.x!==first.x||point.y!==first.y;});
}

function renderAnns(){
  while(annSvg.firstChild)annSvg.removeChild(annSvg.firstChild);
  drawingsForPage(pageNum).forEach(function(d){var el=drawingToEl(d);if(el)annSvg.appendChild(el);});
}

function renderLive(){
  while(curSvg.firstChild)curSvg.removeChild(curSvg.firstChild);
  if(live&&drawingPage(live)===pageNum){var el=drawingToEl(live);if(el)curSvg.appendChild(el);}
}

function renderGhostPins(){
  ghostLayer.innerHTML='';
  ghostPinsData.forEach(function(pin){
    var sz=pin.size||PIN_SIZE;
    var half=sz/2;
    var div=document.createElement('div');
    div.className='pin';
    div.style.width=sz+'px';div.style.height=sz+'px';
    div.style.left=((pin.planX/100)*cw-half)+'px';
    div.style.top=((pin.planY/100)*ch-half)+'px';
    div.style.backgroundColor=pin.color;
    div.style.opacity='0.2';
    div.style.pointerEvents='none';
    div.style.border='1.5px solid rgba(255,255,255,0.35)';
    div.style.boxShadow='none';
    setPinScaleMultiplier(div,1,sz);
    var span=document.createElement('span');
    span.textContent=String(pin.num);
    span.style.fontSize=getPinLabelFontSize(pin.num,sz)+'px';
    span.style.lineHeight='1';
    div.appendChild(span);
    ghostLayer.appendChild(div);
  });
}

function renderPins(){
  pinsLayer.innerHTML='';
  pinsData.forEach(function(pin){
    var sz=pin.size||PIN_SIZE;
    var half=sz/2;
    var isFocused=(focusedPinId&&pin.id===focusedPinId);
    var div=document.createElement('div');
    div.className=isFocused?'pin pin-focused':'pin';
    div.style.width=sz+'px';div.style.height=sz+'px';
    div.style.left=((pin.planX/100)*cw-half)+'px';
    div.style.top=((pin.planY/100)*ch-half)+'px';
    div.style.backgroundColor=pin.color;
    div.style.pointerEvents=(mode==='annotate')?'none':'all';
    if(isFocused){
      div.style.border='2px solid #FBBF24';
      div.style.boxShadow='0 0 0 4px rgba(251,191,36,0.32), 0 0 14px rgba(251,191,36,0.72), 0 4px 12px rgba(0,0,0,0.5)';
      div.style.zIndex='30';
    }
    setPinScaleMultiplier(div,isFocused?1.18:1,sz);
    var span=document.createElement('span');
    span.textContent=String(pin.num);
    span.style.fontSize=getPinLabelFontSize(pin.num,sz)+'px';
    span.style.lineHeight='1';
    div.appendChild(span);

    var lpTimer=null,pinDrag=false,pinMoved=false,psx=0,psy=0;
    var rafId=null,latestTX=0,latestTY=0;
    function dragPosition(tx,ty){
      var p=toPct(pin.planX*cw/100+(tx-psx)/zoom,pin.planY*ch/100+(ty-psy)/zoom);
      div.style.left=(p.px*cw/100-half)+'px';
      div.style.top=(p.py*ch/100-half)+'px';
      return p;
    }

    div.addEventListener('contextmenu',function(e){e.preventDefault();e.stopPropagation();});

    div.addEventListener('touchstart',function(e){
      e.stopPropagation();
      if(e.touches.length!==1)return;
      pinDrag=false;pinMoved=false;
      psx=e.touches[0].clientX;psy=e.touches[0].clientY;
      lpTimer=setTimeout(function(){
        post({type:'pinFocus',reserveId:pin.id});
        if(CAN_CREATE && CAN_MOVE_PINS){
          pinDrag=true;
          div.style.transition='none';
          div.style.willChange='transform';
          setPinScaleMultiplier(div,1.28);
          div.style.boxShadow='0 8px 28px rgba(0,0,0,0.75)';
          div.style.zIndex='999';
        }
      },480);
    },{passive:true});

    div.addEventListener('touchmove',function(e){
      e.preventDefault();e.stopPropagation();
      if(e.touches.length!==1)return;
      var tx=e.touches[0].clientX,ty=e.touches[0].clientY;
      if(!pinDrag){
        if(Math.abs(tx-psx)>8||Math.abs(ty-psy)>8){clearTimeout(lpTimer);lpTimer=null;}
        return;
      }
      pinMoved=true;
      latestTX=tx;latestTY=ty;
      if(!rafId){
        rafId=requestAnimationFrame(function(){
          rafId=null;
          dragPosition(latestTX,latestTY);
        });
      }
    },{passive:false});

    div.addEventListener('touchend',function(e){
      e.preventDefault();e.stopPropagation();
      clearTimeout(lpTimer);lpTimer=null;
      if(rafId){cancelAnimationFrame(rafId);rafId=null;}
      div.style.willChange='';
      setPinScaleMultiplier(div,isFocused?1.18:1);div.style.zIndex='';div.style.transition='';
      div.style.boxShadow='';
      if(pinDrag&&pinMoved){
        // The last frame may still be queued. Keep the original finger offset.
        var end=e.changedTouches&&e.changedTouches[0];
        var p=dragPosition(end?end.clientX:latestTX,end?end.clientY:latestTY);
        pin.planX=p.px;pin.planY=p.py;
        post({type:'pinMove',reserveId:pin.id,planX:p.px,planY:p.py});
      } else if(!pinDrag){
        post({type:'pinSelect',reserveId:pin.id});
      }
      pinDrag=false;pinMoved=false;
    },{passive:false});

    div.addEventListener('touchcancel',function(){
      clearTimeout(lpTimer);lpTimer=null;
      if(rafId){cancelAnimationFrame(rafId);rafId=null;}
      pinDrag=false;pinMoved=false;
      div.style.willChange='';
      setPinScaleMultiplier(div,isFocused?1.18:1);div.style.boxShadow='';div.style.zIndex='';div.style.transition='';
      div.style.left=((pin.planX/100)*cw-half)+'px';
      div.style.top=((pin.planY/100)*ch-half)+'px';
    },{passive:true});

    pinsLayer.appendChild(div);
  });
}

function focusPin(id,center){
  if(focusedPinId!==(id||null)){focusedPinId=id||null;renderPins();}
  if(!id||!center||!cw||!ch)return;
  var pin=pinsData.find(function(p){return p.id===id;});
  if(!pin)return;
  var vw=container.clientWidth||window.innerWidth||1;
  var vh=container.clientHeight||window.innerHeight||1;
  var targetZoom=Math.min(MAX_ZOOM,Math.max(zoom,1.8));
  var px=(pin.planX/100)*cw;
  var py=(pin.planY/100)*ch;
  zoom=targetZoom;
  panX=vw/2-px*targetZoom;
  panY=vh/2-py*targetZoom;
  applyT();
  post({type:'zoomChange',zoom:zoom});
}

function setSvgSize(){
  [annSvg,curSvg].forEach(function(s){
    s.setAttribute('width',cw);s.setAttribute('height',ch);
    s.style.width=cw+'px';s.style.height=ch+'px';
  });
  ghostLayer.style.width=cw+'px';ghostLayer.style.height=ch+'px';
  pinsLayer.style.width=cw+'px';pinsLayer.style.height=ch+'px';
}


function configurePdfjs(lib){
  if(!lib)return lib;
  if(PDFJS_WORKER_SOURCE&&lib.GlobalWorkerOptions){
    try{
      if(!window.__btPdfWorkerBlobUrl&&window.URL&&window.Blob){
        window.__btPdfWorkerBlobUrl=URL.createObjectURL(new Blob([PDFJS_WORKER_SOURCE],{type:'text/javascript'}));
      }
      if(window.__btPdfWorkerBlobUrl&&!lib.GlobalWorkerOptions.workerSrc){
        lib.GlobalWorkerOptions.workerSrc=window.__btPdfWorkerBlobUrl;
      }
    }catch(e){}
  }
  window.pdfjsLib=lib;
  return lib;
}

function loadPdfjs(){
  if(window.pdfjsLib){
    return Promise.resolve(configurePdfjs(window.pdfjsLib));
  }
  if(PDFJS_SOURCE){
    return new Promise(function(resolve,reject){
      var done=false,moduleInjected=false;
      function cleanup(){
        window.removeEventListener('bt-pdfjs-inline-ready',onReady);
      }
      function finish(lib){
        if(done)return;
        done=true;
        cleanup();
        if(lib){
          resolve(configurePdfjs(lib));
        }else{
          reject(new Error('PDF.js embarque indisponible'));
        }
      }
      function fail(e){
        if(done)return;
        done=true;
        cleanup();
        reject(e instanceof Error?e:new Error(COPY.embeddedPdfJsError));
      }
      function onReady(){
        finish(window.pdfjsLib||globalThis.pdfjsLib||null);
      }
      function injectModule(source,onload,onerror){
        var s=document.createElement('script');
        s.type='module';
        s.textContent=source;
        s.onload=function(){if(onload)onload();};
        s.onerror=function(e){if(onerror)onerror(e);};
        document.head.appendChild(s);
      }
      function injectPdfModule(){
        if(moduleInjected)return;
        moduleInjected=true;
        window.addEventListener('bt-pdfjs-inline-ready',onReady,{once:true});
        injectModule(
          PDFJS_SOURCE+"\\n;window.pdfjsLib=globalThis.pdfjsLib||window.pdfjsLib;window.dispatchEvent(new Event('bt-pdfjs-inline-ready'));",
          function(){setTimeout(onReady,0);},
          fail
        );
      }
      injectPdfModule();
      setTimeout(function(){finish(window.pdfjsLib||globalThis.pdfjsLib||null);},5000);
    }).catch(function(){
      return import('https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/pdf.min.mjs').then(function(lib){
        lib.GlobalWorkerOptions.workerSrc='https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/pdf.worker.min.mjs';
        return configurePdfjs(lib);
      });
    });
  }
  return import('https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/pdf.min.mjs').then(function(lib){
    lib.GlobalWorkerOptions.workerSrc='https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/pdf.worker.min.mjs';
    return configurePdfjs(lib);
  });
}

// A second immediate vector replay used to redraw an entire CAD plan a
// fraction of a second after opening. Render the desired quality once.
var INITIAL_RENDER_QUALITY=2;
var MAX_ADAPTIVE_RENDER_QUALITY=4;
var RENDER_QUALITY=INITIAL_RENDER_QUALITY;
var rerenderTimer=null;
var isRerendering=false;
var renderRequestId=0;
var activePageRenderTask=null;
// Pause the covered drawing at PDF.js yield points. Keep the same render
// task, viewport and current canvas, including any zoom and annotations.
var readerForeground=false;
var heldStep=null;
var heldFirstPage=null;
// A document may finish opening while another sheet covers it. Don't start
// parsing its first display list or allocate a canvas until it is visible.
function showFirstPage(doc){
  return new Promise(function(resolve,reject){
    function start(){
      try{
        pdfDoc=doc;pageCount=doc.numPages;
        post({type:'pageCount',count:pageCount});
        resolve(renderPage(1));
      }catch(error){reject(error);}
    }
    if(readerForeground)heldFirstPage=start;
    else start();
  });
}
function continueDrawing(id,step){
  if(id!==renderRequestId)return;
  if(readerForeground)heldStep={id:id,step:step};
  else step();
}
window.setReaderForeground=function(visible){
  readerForeground=visible;
  if(!visible&&heldFirstPage){
    var first=heldFirstPage;
    heldFirstPage=null;
    first();
  }
  if(!visible&&heldStep){
    var next=heldStep;
    heldStep=null;
    continueDrawing(next.id,next.step);
  }
};
var pendingRaster=null;
var digestPromise=null;
function documentDigest(){
  if(!digestPromise){
    digestPromise=pdfDoc.getDownloadInfo().then(function(info){
      if(!info.length||info.length>24*1024*1024||!window.crypto||!window.crypto.subtle)return null;
      return pdfDoc.getData().then(function(data){
        return window.crypto.subtle.digest('SHA-256',data);
      }).then(function(bytes){
        return Array.from(new Uint8Array(bytes),function(b){return ('0'+b.toString(16)).slice(-2);}).join('');
      });
    }).catch(function(){return null;});
  }
  return digestPromise;
}
function rasterKey(num,target){
  return documentDigest().then(function(hash){
    return hash?hash+':'+num+':'+target.width+'x'+target.height:null;
  });
}
window.receivePdfRaster=function(key,png){
  if(pendingRaster&&pendingRaster.key===key)pendingRaster.resolve(png);
};
function restoreRaster(num,target){
  if(!tryRaster||num!==1)return Promise.resolve(false);
  return new Promise(function(resolve){
    var closed=false;
    function done(hit){
      if(closed)return;
      closed=true;clearTimeout(timer);
      if(pendingRaster&&pendingRaster.done===done)pendingRaster=null;
      resolve(hit);
    }
    var timer=setTimeout(function(){done(false);},260);
    rasterKey(num,target).then(function(key){
      if(closed)return;
      if(!key){done(false);return;}
      pendingRaster={key:key,done:done,resolve:function(png){
        if(!png){done(false);return;}
        var image=new Image();
        image.onerror=function(){done(false);};
        image.onload=function(){
          if(closed)return;
          if(image.naturalWidth!==target.width||image.naturalHeight!==target.height){done(false);return;}
          try{target.getContext('2d',{alpha:false}).drawImage(image,0,0);done(true);}
          catch(e){done(false);}
        };
        image.src=png;
      }};
      post({type:'rasterLookup',key:key});
    }).catch(function(){done(false);});
  });
}
function keepRaster(num,target){
  if(num!==1||!target.toBlob||target.width*target.height>4500000)return;
  rasterKey(num,target).then(function(key){
    if(!key||target!==pdfCanvas)return;
    target.toBlob(function(blob){
      if(!blob||blob.size>1200000)return;
      var reader=new FileReader();
      reader.onload=function(){
        if(typeof reader.result==='string')post({type:'rasterSave',key:key,png:reader.result});
      };
      reader.readAsDataURL(blob);
    },'image/png');
  }).catch(function(){});
}

function renderPageAtQuality(num,q,resetView){
  var requestId=++renderRequestId;
  heldStep=null;
  var previousTask=activePageRenderTask;
  if(previousTask&&typeof previousTask.cancel==='function'){
    try{previousTask.cancel();}catch(e){}
  }
  isRerendering=true;
  var previousDone=previousTask&&previousTask.promise
    ? previousTask.promise.catch(function(){})
    : Promise.resolve();
  return previousDone.then(function(){
    if(requestId!==renderRequestId)return null;
    return pdfDoc.getPage(num);
  }).then(function(page){
    if(!page||requestId!==renderRequestId)return false;
    var W=window.innerWidth||600;
    var vp1=page.getViewport({scale:1});
    var fitScale=W/vp1.width;
    var renderScale=fitScale*q;
    var vp=page.getViewport({scale:renderScale});
    var cssW=W;
    var cssH=Math.round(vp.height/q);
    // Keep the current canvas visible and usable until the next render wins.
    var target=document.createElement('canvas');
    target.width=Math.round(vp.width);
    target.height=Math.round(vp.height);
    target.style.width=cssW+'px';
    target.style.height=cssH+'px';
    return (resetView?restoreRaster(num,target):Promise.resolve(false)).then(function(hit){
      if(requestId!==renderRequestId)return false;
      if(hit)return true;
      var ctx=target.getContext('2d',{alpha:false,willReadFrequently:true})||target.getContext('2d');
      var renderTask=page.render({canvasContext:ctx,viewport:vp});
      activePageRenderTask=renderTask;
      renderTask.onContinue=function(step){continueDrawing(requestId,step);};
      return renderTask.promise.then(function(){return false;});
    }).then(function(hit){
      if(requestId!==renderRequestId)return false;
      activePageRenderTask=null;
      isRerendering=false;
      target.id='pdf-canvas';
      inner.replaceChild(target,pdfCanvas);
      pdfCanvas=target;
      if(resetView){
        if(!hit)setTimeout(function(){if(!readerForeground&&target===pdfCanvas)keepRaster(num,target);},250);
        cw=cssW;ch=cssH;setSvgSize();
        pageNum=num;
        var contW=window.innerWidth,contH=window.innerHeight;
        zoom=1;
        panX=Math.max(0,(contW-cw)/2);
        panY=Math.max(0,(contH-ch)/2);
        applyT();
        renderAnns();
        renderGhostPins();
        renderPins();
        if(focusedPinId)setTimeout(function(){focusPin(focusedPinId,true);},80);
        post({type:'pageChange',page:pageNum});
      }
      return true;
    });
  }).catch(function(error){
    if(requestId!==renderRequestId)return false;
    activePageRenderTask=null;
    isRerendering=false;
    if(error&&error.name==='RenderingCancelledException')return false;
    throw error;
  });
}

function renderPage(num){
  RENDER_QUALITY=INITIAL_RENDER_QUALITY;
  return renderPageAtQuality(num,RENDER_QUALITY,true);
}

function scheduleAdaptiveRerender(){
  if(!pdfDoc||IS_IMAGE)return;
  clearTimeout(rerenderTimer);
  rerenderTimer=setTimeout(function(){
    if(interactionActive||isPinching||panning){scheduleAdaptiveRerender();return;}
    var neededQ=Math.min(MAX_ADAPTIVE_RENDER_QUALITY,Math.max(INITIAL_RENDER_QUALITY,Math.ceil(zoom*1.1)));
    if(zoom>1.7&&neededQ>RENDER_QUALITY&&!isRerendering){
      RENDER_QUALITY=neededQ;
      renderPageAtQuality(pageNum,neededQ,false).catch(function(){RENDER_QUALITY=INITIAL_RENDER_QUALITY;});
    }
  },700);
}

if(IS_IMAGE){
  var img=new Image();
  img.crossOrigin='anonymous';
  img.onload=function(){
    var W=window.innerWidth||600;
    var aspect=img.naturalHeight/(img.naturalWidth||1);
    var IQ=2;
    cw=W;ch=Math.round(W*aspect);
    pdfCanvas.width=Math.round(cw*IQ);
    pdfCanvas.height=Math.round(ch*IQ);
    pdfCanvas.style.width=cw+'px';
    pdfCanvas.style.height=ch+'px';
    setSvgSize();
    var ctx2d=pdfCanvas.getContext('2d',{alpha:false,willReadFrequently:true})||pdfCanvas.getContext('2d');
    ctx2d.imageSmoothingEnabled=true;
    ctx2d.imageSmoothingQuality='high';
    ctx2d.drawImage(img,0,0,Math.round(cw*IQ),Math.round(ch*IQ));
    var contW=window.innerWidth,contH=window.innerHeight;
    zoom=1;
    panX=Math.max(0,(contW-cw)/2);
    panY=Math.max(0,(contH-ch)/2);
    applyT();
    renderAnns();
    renderGhostPins();
    renderPins();
    if(focusedPinId)setTimeout(function(){focusPin(focusedPinId,true);},80);
    loading.style.display='none';
    container.style.display='block';
    post({type:'planReady'});
  };
  img.onerror=function(){
    loading.style.display='none';
    errMsg.innerHTML=COPY.loadImageError+'<br>'+COPY.checkConnection;
    errMsg.style.display='flex';
    post({type:'planError',error:'image_load_failed'});
  };
  img.src=PLAN_URI;
}else{
  loadPdfjs().then(function(pdfjsLib){
    var docArgs;
    if(PLAN_URI&&PLAN_URI.indexOf('data:')===0){
      var raw=String(PLAN_URI).split(',')[1]||'';
      var binary=atob(raw);
      var bytes=new Uint8Array(binary.length);
      for(var i=0;i<binary.length;i++)bytes[i]=binary.charCodeAt(i);
      docArgs={data:bytes,isEvalSupported:false};
    }else{
      docArgs={url:PLAN_URI,withCredentials:false,isEvalSupported:false};
    }
    return pdfjsLib.getDocument(docArgs).promise;
  }).then(showFirstPage).then(function(){
    loading.style.display='none';
    container.style.display='block';
    post({type:'planReady'});
  }).catch(function(err){
    loading.style.display='none';
    var errorCode=String((err&&err.name)||'pdf_load_failed').replace(/[^a-zA-Z0-9_. -]/g,'').slice(0,80)||'pdf_load_failed';
    errMsg.innerHTML=COPY.loadPdfError+'<br>'+COPY.checkConnection+'<br><span style="color:#94A3B8;font-size:11px;margin-top:8px;display:block">'+errorCode+'</span>';
    errMsg.style.display='flex';
    post({type:'planError',error:errorCode});
  });
}

container.addEventListener('touchstart',function(e){
  e.preventDefault();
  markInteracting();
  var t=e.touches;
  if(t.length===2){
    var dx=t[0].clientX-t[1].clientX,dy=t[0].clientY-t[1].clientY;
    pinchDist0=Math.sqrt(dx*dx+dy*dy);
    pinchZoom0=zoom;
    isPinching=true;
    panning=false;drawing=false;live=null;renderLive();
  } else if(t.length===1){
    touchSX=t[0].clientX;touchSY=t[0].clientY;isDragging=false;
    if(mode==='annotate'&&CAN_ANNOTATE){
      drawing=true;
      var c=screenToCanvas(t[0].clientX,t[0].clientY);
      var p=toPct(c.x,c.y);
      if(tool==='text'){
        pendingTextPos={pctX:p.px,pctY:p.py};
        textInput.value='';
        textOverlay.style.display='flex';
        setTimeout(function(){textInput.focus();},50);
        drawing=false;
      } else {
        live={id:'live',tool:tool,points:[{x:p.px,y:p.py}],color:color,strokeWidth:sw,page:pageNum};
        renderLive();
      }
    } else {
      panning=true;
      panSX=t[0].clientX;panSY=t[0].clientY;panSPX=panX;panSPY=panY;
    }
  }
},{passive:false});

container.addEventListener('touchmove',function(e){
  e.preventDefault();
  var t=e.touches;
  if(t.length===2){
    var dx=t[0].clientX-t[1].clientX,dy=t[0].clientY-t[1].clientY;
    var dist=Math.sqrt(dx*dx+dy*dy);
    var midX=(t[0].clientX+t[1].clientX)/2;
    var midY=(t[0].clientY+t[1].clientY)/2;
    var r=container.getBoundingClientRect();
    var cx=midX-r.left,cy=midY-r.top;
    var newZ=clampZoom(pinchZoom0*(dist/pinchDist0));
    panX=cx-(cx-panX)*newZ/zoom;
    panY=cy-(cy-panY)*newZ/zoom;
    zoom=newZ;markInteracting();applyT();
  } else if(t.length===1){
    var mx=Math.abs(t[0].clientX-touchSX),my=Math.abs(t[0].clientY-touchSY);
    if(mx>4||my>4)isDragging=true;
    if(mode==='annotate'&&CAN_ANNOTATE&&drawing&&live){
      var c=screenToCanvas(t[0].clientX,t[0].clientY);
      var p=toPct(c.x,c.y);
      if(live.tool==='pen'){
        live=Object.assign({},live,{points:live.points.concat([{x:p.px,y:p.py}])});
      } else {
        live=Object.assign({},live,{points:[live.points[0],{x:p.px,y:p.py}]});
      }
      renderLive();
    } else if(panning){
      panX=panSPX+(t[0].clientX-panSX);
      panY=panSPY+(t[0].clientY-panSY);
      markInteracting();applyT();
    }
  }
},{passive:false});

container.addEventListener('touchend',function(e){
  e.preventDefault();
  if(isPinching&&e.touches.length===0){
    isPinching=false;
    lastPinchEndTime=Date.now();
    panning=false;isDragging=false;
    post({type:'zoomChange',zoom:zoom});
    endInteractionSoon();
    scheduleAdaptiveRerender();
    return;
  }
  if(mode==='annotate'&&CAN_ANNOTATE&&drawing&&live){
    drawing=false;
    if(hasDrawableGeometry(live)){
      var fin=Object.assign({},live,{id:newDrawingId()});
      rememberUndo(pageNum);
      draws.push(fin);
      renderAnns();
      postAnnotationsChange();
    }
    live=null;renderLive();
  } else if(!isDragging&&!isPinching&&(Date.now()-lastPinchEndTime>300)&&mode==='view'&&e.changedTouches.length===1&&e.touches.length===0){
    var ct=e.changedTouches[0];
    var now=Date.now();
    var dtx=Math.abs(ct.clientX-lastTapX),dty=Math.abs(ct.clientY-lastTapY);
    var isDoubleTap=now-lastTapTime<350&&dtx<40&&dty<40;
    lastTapTime=now;lastTapX=ct.clientX;lastTapY=ct.clientY;
    if(isDoubleTap){
      var r=container.getBoundingClientRect();
      var cx=ct.clientX-r.left,cy=ct.clientY-r.top;
      var nz=zoom>=MAX_ZOOM?1:clampZoom(zoom*2.5);
      panX=cx-(cx-panX)*nz/zoom;panY=cy-(cy-panY)*nz/zoom;
      zoom=nz;applyT();
      post({type:'zoomChange',zoom:zoom});
      endInteractionSoon();
      scheduleAdaptiveRerender();
      lastTapTime=0;
    } else {
      if(focusedPinId){
        focusPin(null,false);
        post({type:'pinFocus',reserveId:null});
        return;
      }
      if(!CAN_CREATE)return;
      var c=screenToCanvas(ct.clientX,ct.clientY);
      var p=toPct(c.x,c.y);
      if(c.x>=0&&c.x<=cw&&c.y>=0&&c.y<=ch){
        post({type:'tap',planX:p.px,planY:p.py});
      }
    }
  }
  panning=false;isDragging=false;endInteractionSoon();
},{passive:false});

textInput.addEventListener('keydown',function(e){
  if(e.key==='Enter')commitText();
  if(e.key==='Escape'){textOverlay.style.display='none';pendingTextPos=null;}
});

document.getElementById('text-overlay').addEventListener('touchend',function(e){
  if(e.target===textOverlay)commitText();
});

function commitText(){
  if(!CAN_ANNOTATE){textOverlay.style.display='none';pendingTextPos=null;return;}
  var val=textInput.value.trim();
  if(val&&pendingTextPos){
    var d={id:newDrawingId(),tool:'text',points:[{x:pendingTextPos.pctX,y:pendingTextPos.pctY}],color:color,strokeWidth:sw,text:val,fontSize:14,page:pageNum};
    rememberUndo(pageNum);
    draws.push(d);renderAnns();
    postAnnotationsChange();
  }
  textOverlay.style.display='none';pendingTextPos=null;
}

window.setState=function(s){
  if(!s||typeof s!=='object')return;
  if(s.mode==='view'||s.mode==='annotate'){
    var nextMode=s.mode==='annotate'&&CAN_ANNOTATE?'annotate':'view';
    if(mode!==nextMode){mode=nextMode;renderPins();}
  }
  if(['pen','line','arrow','rect','ellipse','text','cloud','highlight'].indexOf(s.tool)>=0)tool=s.tool;
  if(typeof s.color==='string'&&/^#[0-9a-f]{3,8}$/i.test(s.color))color=s.color;
  if(typeof s.strokeWidth==='number'&&Number.isFinite(s.strokeWidth)&&s.strokeWidth>=0.5&&s.strokeWidth<=64)sw=s.strokeWidth;
};
window.setAnnotations=function(anns,force){
  anns=Array.isArray(anns)?anns:[];
  var incomingSignature=annotationSignature(anns);
  if(!force&&hasLocalAnnotationChanges&&incomingSignature!==lastLocalAnnotationSignature){
    postAnnotationState();
    return;
  }
  draws=anns;
  if(incomingSignature===lastLocalAnnotationSignature)hasLocalAnnotationChanges=false;
  renderAnns();postAnnotationState();
};
function sameMarkers(a,b){
  if(a.length!==b.length)return false;
  for(var i=0;i<a.length;i++){
    var p=a[i],q=b[i];
    if(p.id!==q.id||p.planX!==q.planX||p.planY!==q.planY||
      p.num!==q.num||p.size!==q.size||p.color!==q.color)return false;
  }
  return true;
}
window.updatePins=function(newPins,newGhosts){
  var changed=!sameMarkers(newPins,pinsData);
  var ghosts=!!newGhosts&&!sameMarkers(newGhosts,ghostPinsData);
  if(!changed&&!ghosts)return;
  var density=getPinDensityScale();
  // Keep the objects captured by live drag handlers when only the other layer changes.
  if(changed)pinsData=newPins;
  if(ghosts)ghostPinsData=newGhosts;
  if(ghosts)renderGhostPins();
  if(changed)renderPins();
  if(density!==getPinDensityScale())applyPinVisualScale();
};
window.setFocusedPin=function(id){focusPin(id,true);};
window.undoAnnotation=function(){
  if(!CAN_ANNOTATE)return;
  var undos=stackFor(undosByPage,pageNum);
  if(!undos.length)return;
  pushPageSnapshot(redosByPage,pageNum,drawingsForPage(pageNum));
  replacePageDrawings(pageNum,undos.pop());renderAnns();
  postAnnotationsChange();
};
window.undo=window.undoAnnotation;
window.redoAnnotation=function(){
  if(!CAN_ANNOTATE)return;
  var redos=stackFor(redosByPage,pageNum);
  if(!redos.length)return;
  pushPageSnapshot(undosByPage,pageNum,drawingsForPage(pageNum));
  replacePageDrawings(pageNum,redos.pop());renderAnns();
  postAnnotationsChange();
};
window.redo=window.redoAnnotation;
window.clearAllAnnotations=function(){
  if(!CAN_ANNOTATE||!drawingsForPage(pageNum).length)return;
  rememberUndo(pageNum);
  replacePageDrawings(pageNum,[]);renderAnns();
  postAnnotationsChange();
};
window.clearAll=window.clearAllAnnotations;
window.goPage=function(n){
  if(n>=1&&n<=pageCount&&pdfDoc&&n!==pageNum){
    clearTimeout(rerenderTimer);
    renderPage(n).then(function(rendered){if(rendered)postAnnotationState();}).catch(function(){});
  }
};
window.zoomIn=function(){
  markInteracting();
  var cx=window.innerWidth/2,cy=window.innerHeight/2;
  var nz=clampZoom(zoom*1.4);
  panX=cx-(cx-panX)*nz/zoom;panY=cy-(cy-panY)*nz/zoom;
  zoom=nz;applyT();post({type:'zoomChange',zoom:zoom});
  endInteractionSoon();
  scheduleAdaptiveRerender();
};
window.zoomOut=function(){
  markInteracting();
  var cx=window.innerWidth/2,cy=window.innerHeight/2;
  var nz=clampZoom(zoom/1.4);
  panX=cx-(cx-panX)*nz/zoom;panY=cy-(cy-panY)*nz/zoom;
  zoom=nz;applyT();post({type:'zoomChange',zoom:zoom});
  endInteractionSoon();
};
window.resetView=function(){
  markInteracting();
  zoom=1;
  panX=Math.max(0,(window.innerWidth-cw)/2);
  panY=Math.max(0,(window.innerHeight-ch)/2);
  applyT();post({type:'zoomChange',zoom:zoom});
  endInteractionSoon();
};
window.captureCanvas=function(quality){
  try{
    var q=typeof quality==='number'&&Number.isFinite(quality)?Math.max(0.1,Math.min(0.95,quality)):0.85;
    var out=document.createElement('canvas');
    out.width=pdfCanvas.width;out.height=pdfCanvas.height;
    var ctx=out.getContext('2d',{alpha:false})||out.getContext('2d');
    ctx.fillStyle='#FFFFFF';ctx.fillRect(0,0,out.width,out.height);
    ctx.drawImage(pdfCanvas,0,0,out.width,out.height);
    var finish=function(){
      try{post({type:'canvasCapture',dataUrl:out.toDataURL('image/jpeg',q)});}
      catch(e){post({type:'canvasCapture',dataUrl:null});}
    };
    var expectedAnnotationCount=drawingsForPage(pageNum).length;
    if(!annSvg.firstChild){
      if(expectedAnnotationCount){post({type:'canvasCapture',dataUrl:null});return;}
      finish();return;
    }
    var svgText=new XMLSerializer().serializeToString(annSvg);
    var blob=new Blob([svgText],{type:'image/svg+xml;charset=utf-8'});
    var objectUrl=URL.createObjectURL(blob);
    var overlay=new Image();
    overlay.onload=function(){
      try{ctx.drawImage(overlay,0,0,out.width,out.height);}finally{URL.revokeObjectURL(objectUrl);}
      finish();
    };
    overlay.onerror=function(){URL.revokeObjectURL(objectUrl);post({type:'canvasCapture',dataUrl:null});};
    overlay.src=objectUrl;
  }catch(e){post({type:'canvasCapture',dataUrl:null});}
};
})();
</script>
</body></html>`;
}

// Remount on any change of the grant scope. Never keep a previous user's
// WebView, captured page or local fallback alive across a scope transition.
const ScopedMobileViewer = forwardRef<PdfPlanViewerHandle, PdfPlanViewerProps>((props, ref) => {
  const { user, isSessionValidationPending } = useAuth();
  const plan = props.mediaPlan;
  const pilot = nativePlanMediaV3(user) && (!props.isImagePlan || plan?.fileType === 'pdf');
  if (process.env.EXPO_PUBLIC_PLAN_MEDIA_V3_ORG && !props.isImagePlan && !user?.organizationId) return null;
  if (pilot && (isSessionValidationPending || !plan)) return null;
  const key = pilot ? JSON.stringify([user?.id,user?.organizationId,user?.companyId,user?.role,
    plan?.id,plan?.chantierId,plan?.fileType,plan?.uri,plan?.uploadedAt,plan?.revisionCode,plan?.revisionNumber,
    plan?.isLatestRevision,plan?.deletedAt,plan?.fileDeletedAt,plan?.replacedByPlanId]) : undefined;
  return <MobileViewer {...props} key={key} ref={ref as any} />;
});

const MobileViewer = forwardRef<PdfPlanViewerHandle, PdfPlanViewerProps>(function MobileViewerInner({
  planUri, planId, annotations, onAnnotationsChange, selectionDisplay, mediaPlan,
  reserves, ghostReserves = [], pinNumberMap, pinSizes = {}, focusedPinId,
  onReserveSelect, onPlanTap, onPinMove, onPinFocus,
  canAnnotate, canCreate, placing = false, onAnnotatingChange, canMovePins = true, pinSize = 22, onZoomChange, isImagePlan = false, onReady,
  companies = [],
}, ref) {
  const { t } = useTranslation();
  const { isOnline } = useNetwork();
  const { user, isSessionValidationPending } = useAuth();
  const pilot = nativePlanMediaV3(user) && (!isImagePlan || mediaPlan?.fileType === 'pdf');
  const mounted = useRef(true);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const WebView = require('react-native-webview').default;
  const webViewRef = useRef<any>(null);
  const readerForeground = useRef(false);
  const submitted = useRef(false);
  const [holdPdfBoot, setHoldPdfBoot] = useState(false);
  const deferredCapture = useRef<string | null>(null);
  // Unlike the plan-list thumbnail, only a capture emitted by this
  // mounted viewer for this revision may be reused by its reader.
  const currentCapture = useRef<{key:string;image:string} | null>(null);
  const captureResolveRef = useRef<((url: string | null) => void) | null>(null);
  const rasterUser = pilot ? null : currentMediaCacheUserId();
  const fallbackKey = `${planId}:${planUri}`;
  const activeFallbackKeyRef = useRef(fallbackKey);
  const remoteFallbackInFlightRef = useRef<string | null>(null);
  activeFallbackKeyRef.current = fallbackKey;
  const [inlineFallback, setInlineFallback] = useState<{ key: string; localUri: string } | null>(null);
  const forcedInlineLocalUri = inlineFallback?.key === fallbackKey ? inlineFallback.localUri : null;

  const isLocalUri = !pilot && (planUri.startsWith('file://') || planUri.startsWith('content://'));
  const isRemoteUri = pilot || isResolvablePlanUri(planUri) || isManagedMediaRef(planUri);
  const initialPdfJsSources = isImagePlan ? null : getLoadedBundledPdfJsSources();
  const [resolvedUri, setResolvedUri] = useState<string>(
    (isLocalUri || isRemoteUri) ? '' : planUri,
  );
  const [uriLoading, setUriLoading] = useState(isLocalUri || isRemoteUri);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [pilotAttempt, setPilotAttempt] = useState(0);
  const [fromCache, setFromCache] = useState(false);
  const [offlineUnavailable, setOfflineUnavailable] = useState(false);
  const [pdfJsSource, setPdfJsSource] = useState<string | null>(isImagePlan ? null : (initialPdfJsSources?.moduleSource ?? ''));
  const [pdfJsWorkerSource, setPdfJsWorkerSource] = useState<string | null>(isImagePlan ? null : (initialPdfJsSources?.workerSource ?? ''));
  const [pdfJsLoading, setPdfJsLoading] = useState(!isImagePlan && !initialPdfJsSources);
  const [zoomPct, setZoomPct] = useState(100);
  const mobileCopy = useMemo<PdfPlanViewerCopy>(() => ({
    loadingPlan: t('pdfPlanViewer.loadingPlan'),
    loadPdfError: t('pdfPlanViewer.loadPdfError'),
    loadImageError: t('pdfPlanViewer.loadImageError'),
    checkConnection: t('pdfPlanViewer.checkConnection'),
    embeddedPdfJsError: t('pdfPlanViewer.embeddedPdfJsError'),
    inputTextPlaceholder: t('pdfPlanViewer.inputTextPlaceholder'),
  }), [t]);

  const MAX_BASE64_SIZE = 25 * 1024 * 1024;

  useEffect(() => {
    setZoomPct(100);
  }, [planId]);

  useEffect(() => {
    remoteFallbackInFlightRef.current = null;
    setInlineFallback(current => current?.key === fallbackKey ? current : null);
  }, [fallbackKey]);

  useEffect(() => {
    let cancelled = false;

    if (isImagePlan) {
      setPdfJsSource(null);
      setPdfJsWorkerSource(null);
      setPdfJsLoading(false);
      return () => { cancelled = true; };
    }

    const alreadyLoadedSources = getLoadedBundledPdfJsSources();
    if (alreadyLoadedSources) {
      setPdfJsSource(alreadyLoadedSources.moduleSource);
      setPdfJsWorkerSource(alreadyLoadedSources.workerSource);
      setPdfJsLoading(false);
      return () => { cancelled = true; };
    }

    setPdfJsLoading(true);
    loadBundledPdfJsSources()
      .then(sources => {
        if (!cancelled) {
          setPdfJsSource(sources.moduleSource);
          setPdfJsWorkerSource(sources.workerSource);
        }
      })
      .finally(() => {
        if (!cancelled) setPdfJsLoading(false);
      });

    return () => { cancelled = true; };
  }, [isImagePlan]);

  useEffect(() => {
    let cancelled = false;

    function mimeFor(uri: string): string {
      if (!isImagePlan) return 'application/pdf';
      return uri.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
    }

    async function inlineFromLocalFile(localUri: string): Promise<string | null> {
      const info = await FileSystem.getInfoAsync(localUri);
      const size = info.exists && 'size' in info ? (info.size as number) : 0;
      if (size > MAX_BASE64_SIZE) return null;
      const b64 = await FileSystem.readAsStringAsync(localUri, { encoding: FileSystem.EncodingType.Base64 });
      const dataUrl = `data:${mimeFor(localUri)};base64,${b64}`;
      return dataUrl;
    }

    async function loadRemote(): Promise<void> {
      // A local copy stays first. On a miss, display the authorized short-lived
      // URL immediately and let the offline download continue independently.
      try {
        if (pilot && (!user || isSessionValidationPending || !mediaPlan || mediaPlan.id !== planId ||
            mediaPlan.uri !== planUri || isImagePlan)) throw Error('PDF inaccessible.');
        const { uri: displayUri, fromCache: wasCached } = pilot
          ? await openPilotPdf(user!,mediaPlan!,isOnline,() => mounted.current && !cancelled)
            .then(({localUri}) => ({uri:localUri,fromCache:true}))
          : selectionDisplay
          ? await getPlanUriForDisplay(planUri, selectionDisplay)
          : await getPlanUriForDisplay(planUri);
        if (cancelled) return;
        if (displayUri.startsWith('http://') || displayUri.startsWith('https://')) {
          setResolvedUri(displayUri);
          setFromCache(false);
          setUriLoading(false);
          setLoadError(null);
          setOfflineUnavailable(false);
          return;
        }
        if (canUseDirectLocalUri(displayUri) && forcedInlineLocalUri !== displayUri) {
          setResolvedUri(displayUri);
          setFromCache(wasCached);
          setUriLoading(false);
          setLoadError(null);
          setOfflineUnavailable(false);
          return;
        }
        const dataUrl = await inlineFromLocalFile(displayUri);
        if (cancelled) return;
        if (dataUrl) {
          setResolvedUri(dataUrl);
          setFromCache(wasCached);
          setUriLoading(false);
          setLoadError(null);
          setOfflineUnavailable(false);
        } else {
          // Too large to inline — fall back to direct URL (only works online).
          setResolvedUri(displayUri);
          setFromCache(wasCached);
          setUriLoading(false);
          setLoadError(null);
          setOfflineUnavailable(false);
        }
      } catch (e: unknown) {
        if (cancelled) return;
        if (pilot) {
          setResolvedUri('');
          setFromCache(false);
          setUriLoading(false);
          setOfflineUnavailable(!isOnline);
          setLoadError(t('pdfPlanViewer.planLoadError'));
          return;
        }
        // Network failed — try the cache as a last resort (handles "was cached
        // but the cached lookup itself failed" edge case).
        try {
          const cached = await getCachedPlanUri(planUri);
          if (cached) {
            if (canUseDirectLocalUri(cached) && forcedInlineLocalUri !== cached) {
              setResolvedUri(cached);
              setFromCache(true);
              setUriLoading(false);
              setLoadError(null);
              setOfflineUnavailable(false);
              return;
            }
            const dataUrl = await inlineFromLocalFile(cached);
            if (cancelled) return;
            if (dataUrl) {
              setResolvedUri(dataUrl);
              setFromCache(true);
              setUriLoading(false);
              setLoadError(null);
              setOfflineUnavailable(false);
              return;
            }
          }
        } catch {}
        // Truly unavailable: no network AND no cache.
        const msg = e instanceof Error ? e.message : String(e);
        setResolvedUri('');
        setFromCache(false);
        setUriLoading(false);
        setOfflineUnavailable(true);
        setLoadError(`${t('pdfPlanViewer.offlineUnavailableTitle')}. ${msg}`);
      }
    }

    async function loadLocal(): Promise<void> {
      try {
        if (canUseDirectLocalUri(planUri) && forcedInlineLocalUri !== planUri) {
          setResolvedUri(planUri);
          setFromCache(true);
          setUriLoading(false);
          setLoadError(null);
          setOfflineUnavailable(false);
          return;
        }
        const dataUrl = await inlineFromLocalFile(planUri);
        if (cancelled) return;
        if (dataUrl) {
          setResolvedUri(dataUrl);
          setFromCache(true);
          setUriLoading(false);
          setLoadError(null);
          setOfflineUnavailable(false);
        } else {
          setResolvedUri(planUri);
          setFromCache(true);
          setUriLoading(false);
          setLoadError(null);
          setOfflineUnavailable(false);
        }
      } catch {
        if (!cancelled) {
          setResolvedUri(planUri);
          setFromCache(false);
          setUriLoading(false);
        }
      }
    }

    if (isLocalUri) {
      setUriLoading(true);
      setResolvedUri('');
      setLoadError(null);
      setFromCache(false);
      setOfflineUnavailable(false);
      loadLocal();
    } else if (isRemoteUri) {
      setUriLoading(true);
      setResolvedUri('');
      setLoadError(null);
      setFromCache(false);
      setOfflineUnavailable(false);
      loadRemote();
    } else {
      setResolvedUri(planUri);
      setUriLoading(false);
      setLoadError(null);
      setFromCache(false);
      setOfflineUnavailable(false);
    }
    return () => { cancelled = true; };
  }, [planUri, planId, isImagePlan, isLocalUri, isRemoteUri, forcedInlineLocalUri, pilot, pilotAttempt]);

  const [mode, setMode] = useState<'view' | 'annotate'>('view');
  useEffect(() => {
    if (placing || !canAnnotate) setMode('view');
  }, [placing, canAnnotate]);
  useEffect(() => {
    if (mode !== 'annotate' || !onAnnotatingChange) return;
    onAnnotatingChange(true);
    return () => onAnnotatingChange(false);
  }, [mode, onAnnotatingChange]);
  const [tool, setTool] = useState<PlanDrawingTool>('pen');
  const [color, setColor] = useState('#EF4444');
  const [sw, setSw] = useState(3);
  const [pageCount, setPageCount] = useState(0);
  const [page, setPage] = useState(1);
  const [showPalette, setShowPalette] = useState(false);
  const [showWidths, setShowWidths] = useState(false);
  const canonicalAnnotations = useMemo(() => sanitizePlanDrawings(annotations ?? []), [annotations]);
  const serializedAnnotations = useMemo(
    () => serializeForInlineScript(canonicalAnnotations),
    [canonicalAnnotations],
  );
  const externalAnnotationSignature = getPlanDrawingSignature(canonicalAnnotations);
  const externalAnnotationCount = canonicalAnnotations.length;
  const externalPageAnnotationCount = filterPlanDrawingsByPage(canonicalAnnotations, page).length;
  const hasPendingLocalAnnotationsRef = useRef(false);
  const localAnnotationSignatureRef = useRef(externalAnnotationSignature);
  const localAnnotationCountRef = useRef(externalAnnotationCount);
  const [annotationActions, setAnnotationActions] = useState({
    canUndo: false,
    canRedo: false,
    canClear: externalPageAnnotationCount > 0,
  });

  useEffect(() => {
    if (canAnnotate || mode !== 'annotate') return;
    setMode('view');
    setShowPalette(false);
    setShowWidths(false);
  }, [canAnnotate, mode]);

  const inject = useCallback((js: string) => {
    webViewRef.current?.injectJavaScript(`(function(){${js}})(); true;`);
  }, []);

  const setReaderForeground = useCallback((visible: boolean) => {
    // Protect the Android reader from a second multi-MB HTML transfer and
    // worker startup if the canvas URI arrives late. Never blank a submitted
    // document. onLoadEnd also calls this function to restore the JS flag.
    if (Platform.OS === 'android' && visible !== readerForeground.current) {
      setHoldPdfBoot(visible && !submitted.current);
    }
    readerForeground.current = visible;
    inject(visible
      ? 'window.setReaderForeground && window.setReaderForeground(true);'
      : 'window.setReaderForeground && window.setReaderForeground(false);');
    if (!visible && deferredCapture.current) {
      const expected = deferredCapture.current;
      deferredCapture.current = null;
      if (expected === activeFallbackKeyRef.current) inject('window.captureCanvas && window.captureCanvas(0.45);');
    }
  }, [inject]);

  useImperativeHandle(ref, () => ({
    setReaderForeground,
    zoomIn:    () => inject('window.zoomIn && window.zoomIn();'),
    zoomOut:   () => inject('window.zoomOut && window.zoomOut();'),
    resetView: () => inject('window.resetView && window.resetView();'),
    currentSheetPage: (id:string) => id===planId && pageCount>1 && page<=pageCount &&
      activeFallbackKeyRef.current===fallbackKey ? page : undefined,
    currentSheetImage: (id:string,uri:string) => {
      const shot=currentCapture.current;
      if(id===planId && uri===planUri && page===1 && pageCount===1 &&
          activeFallbackKeyRef.current===fallbackKey && shot?.key===fallbackKey) return shot.image;
    },
    captureImageDataUrl: () => new Promise<string | null>((resolve) => {
      captureResolveRef.current = resolve;
      inject('window.captureCanvas && window.captureCanvas();');
      setTimeout(() => {
        if (captureResolveRef.current) {
          captureResolveRef.current(null);
          captureResolveRef.current = null;
        }
      }, 8000);
    }),
  }), [inject, setReaderForeground, fallbackKey, planId, planUri, page, pageCount]);

  const injectToolState = useCallback(() => {
    const safeMode = canAnnotate ? mode : 'view';
    inject(`window.setState(${serializeForInlineScript({ mode: safeMode, tool, color, strokeWidth: sw })});`);
  }, [canAnnotate, inject, mode, tool, color, sw]);

  const injectAnnotations = useCallback((force = false) => {
    const shouldKeepLocalAnnotations =
      !force &&
      hasPendingLocalAnnotationsRef.current &&
      externalAnnotationSignature !== localAnnotationSignatureRef.current;

    if (shouldKeepLocalAnnotations) return;

    inject(`window.setAnnotations(${serializedAnnotations},${force ? 'true' : 'false'});`);
    if (externalAnnotationSignature === localAnnotationSignatureRef.current) {
      hasPendingLocalAnnotationsRef.current = false;
      localAnnotationCountRef.current = externalAnnotationCount;
    }
  }, [inject, serializedAnnotations, externalAnnotationSignature, externalAnnotationCount]);

  const injectPins = useCallback(() => {
    const pinsData = reserves
      .filter(r => r.planX != null && r.planY != null)
      .map(r => ({
        id: r.id, planX: r.planX, planY: r.planY,
        color: getReservePinColor(r, companies),
        num: r.id === '__draft_reserve_pin__' ? '+' : pinNumberMap.get(r.id) ?? '…',
        size: Math.max(8, Math.round(pinSize * (pinSizes[r.id] ?? 1.0))),
      }));
    const ghostData = ghostReserves
      .filter(r => r.planX != null && r.planY != null)
      .map(r => ({
        id: r.id,
        planX: r.planX, planY: r.planY,
        color: getReservePinColor(r, companies),
        num: pinNumberMap.get(r.id) ?? '…',
        size: Math.max(8, Math.round(pinSize * (pinSizes[r.id] ?? 1.0))),
      }));
    inject(`window.updatePins(${serializeForInlineScript(pinsData)},${serializeForInlineScript(ghostData)});`);
  }, [inject, reserves, ghostReserves, pinNumberMap, pinSizes, pinSize, companies]);

  const injectFocusedPin = useCallback(() => {
    inject(`window.setFocusedPin && window.setFocusedPin(${focusedPinId ? serializeForInlineScript(focusedPinId) : 'null'});`);
  }, [inject, focusedPinId]);

  const injectViewerSnapshot = useCallback(() => {
    injectToolState();
    injectAnnotations(false);
    injectPins();
    injectFocusedPin();
  }, [injectToolState, injectAnnotations, injectPins, injectFocusedPin]);

  useEffect(() => {
    injectToolState();
  }, [injectToolState]);

  useEffect(() => {
    injectAnnotations(false);
  }, [injectAnnotations]);

  useEffect(() => {
    injectPins();
  }, [injectPins]);

  useEffect(() => {
    injectFocusedPin();
  }, [injectFocusedPin]);

  useEffect(() => {
    hasPendingLocalAnnotationsRef.current = false;
    localAnnotationSignatureRef.current = externalAnnotationSignature;
    localAnnotationCountRef.current = externalAnnotationCount;
    setAnnotationActions({ canUndo: false, canRedo: false, canClear: externalPageAnnotationCount > 0 });
  }, [planId]);

  useEffect(() => {
    if (hasPendingLocalAnnotationsRef.current) return;
    setAnnotationActions(prev => ({ ...prev, canClear: externalPageAnnotationCount > 0 }));
  }, [externalPageAnnotationCount]);

  const onMessage = useCallback((event: any) => {
    const msg = parseNativePdfPlanBridgeMessage(event?.nativeEvent?.data);
    if (!msg) {
      console.warn('[PdfPlanViewer] Ignored invalid WebView bridge message');
      return;
    }
    try {
      if (msg.type === 'tap') {
        if (!canCreate) return;
        onPlanTap(msg.planX, msg.planY);
      } else if (msg.type === 'pinSelect') {
        const r = reserves.find(rv => rv.id === msg.reserveId);
        if (r) onReserveSelect(r);
      } else if (msg.type === 'pinMove') {
        if (!canMovePins || !reserves.some(rv => rv.id === msg.reserveId)) return;
        onPinMove?.(msg.reserveId, msg.planX, msg.planY);
      } else if (msg.type === 'pinFocus') {
        if (msg.reserveId && !reserves.some(rv => rv.id === msg.reserveId)) return;
        onPinFocus?.(msg.reserveId);
      } else if (msg.type === 'annotationsChange') {
        if (!canAnnotate) {
          injectToolState();
          injectAnnotations(true);
          return;
        }
        const nextAnnotations = msg.annotations;
        hasPendingLocalAnnotationsRef.current = true;
        localAnnotationSignatureRef.current = getPlanDrawingSignature(nextAnnotations);
        localAnnotationCountRef.current = nextAnnotations.length;
        setAnnotationActions({
          canUndo: msg.canUndo,
          canRedo: msg.canRedo,
          canClear: msg.canClear,
        });
        onAnnotationsChange(nextAnnotations);
      } else if (msg.type === 'annotationState') {
        setAnnotationActions({
          canUndo: canAnnotate && msg.canUndo,
          canRedo: canAnnotate && msg.canRedo,
          canClear: canAnnotate && msg.canClear,
        });
      } else if (msg.type === 'rasterLookup') {
        if (activeFallbackKeyRef.current !== fallbackKey) return;
        const entry = ownsRasters(rasterUser) ? pageRasters.get(planId) : undefined;
        const png = entry?.key === msg.key ? entry.png : null;
        inject(`window.receivePdfRaster && window.receivePdfRaster(${serializeForInlineScript(msg.key)},${serializeForInlineScript(png)});`);
      } else if (msg.type === 'rasterSave') {
        if (activeFallbackKeyRef.current === fallbackKey && ownsRasters(rasterUser)) rememberRaster(planId, msg.key, msg.png);
      } else if (msg.type === 'pageCount') {
        currentCapture.current=null;
        setPageCount(msg.count);
        setPage(1);
      } else if (msg.type === 'pageChange') {
        setPage(msg.page);
      } else if (msg.type === 'planReady') {
        injectViewerSnapshot();
        setTimeout(() => {
          if (activeFallbackKeyRef.current !== fallbackKey) return;
          if (readerForeground.current) deferredCapture.current = fallbackKey;
          else inject('window.captureCanvas && window.captureCanvas(0.45);');
        }, 120);
        onReady?.();
      } else if (msg.type === 'canvasCapture') {
        if (msg.dataUrl) {
          if(activeFallbackKeyRef.current===fallbackKey && msg.dataUrl.startsWith('data:image/jpeg;base64,/9j/'))
            currentCapture.current={key:fallbackKey,image:msg.dataUrl};
        }
        if (captureResolveRef.current) {
          captureResolveRef.current(msg.dataUrl ?? null);
          captureResolveRef.current = null;
        }
      } else if (msg.type === 'zoomChange') {
        setZoomPct(Math.round(msg.zoom * 100));
        onZoomChange?.(msg.zoom);
      } else if (msg.type === 'planError') {
        if (!pilot) console.warn('[PdfPlanViewer] WebView plan load error:', msg.error);
        if (canUseDirectLocalUri(resolvedUri) && forcedInlineLocalUri !== resolvedUri) {
          setInlineFallback({ key: fallbackKey, localUri: resolvedUri });
          setUriLoading(true);
          setLoadError(null);
          setOfflineUnavailable(false);
          return;
        }
        if (
          !pilot && isRemoteUri
          && (resolvedUri.startsWith('http://') || resolvedUri.startsWith('https://'))
          && !forcedInlineLocalUri
          && remoteFallbackInFlightRef.current !== fallbackKey
        ) {
          const attemptKey = fallbackKey;
          remoteFallbackInFlightRef.current = attemptKey;
          setUriLoading(true);
          setLoadError(null);
          setOfflineUnavailable(false);
          void ensurePlanCached(planUri)
            .then(({ localUri }) => {
              if (activeFallbackKeyRef.current !== attemptKey) return;
              setInlineFallback({ key: attemptKey, localUri });
            })
            .catch((error: unknown) => {
              if (activeFallbackKeyRef.current !== attemptKey) return;
              setUriLoading(false);
              setOfflineUnavailable(!isOnline);
              setLoadError(error instanceof Error ? error.message : t('pdfPlanViewer.planLoadError'));
            })
            .finally(() => {
              if (remoteFallbackInFlightRef.current === attemptKey) {
                remoteFallbackInFlightRef.current = null;
              }
            });
          return;
        }
        setLoadError((!pilot && msg.error) || t('pdfPlanViewer.planLoadError'));
      }
    } catch (error) {
      if (!pilot) console.warn('[PdfPlanViewer] Rejected WebView bridge action:', error instanceof Error ? error.message : 'unknown');
    }
  }, [canAnnotate, canCreate, canMovePins, reserves, onPlanTap, onReserveSelect, onAnnotationsChange, onZoomChange, onPinMove, onPinFocus, onReady, injectViewerSnapshot, injectToolState, injectAnnotations, inject, planId, planUri, resolvedUri, forcedInlineLocalUri, fallbackKey, isRemoteUri, isOnline, rasterUser, pilot, t]);

  // Don't hold a freshly signed source for the lifetime of an open modal.
  // The committed document still pauses its first page and later draw steps.
  const delayPdfBoot = holdPdfBoot && !isImagePlan;
  useEffect(() => {
    if (!delayPdfBoot || !resolvedUri) return;
    const timer = setTimeout(() => setHoldPdfBoot(false), 10_000);
    return () => clearTimeout(timer);
  }, [delayPdfBoot, resolvedUri]);
  const html = useMemo(
    () => !delayPdfBoot && resolvedUri && (isImagePlan || !pdfJsLoading)
      ? buildMobileHtml(resolvedUri, canonicalAnnotations, reserves, pinNumberMap, canAnnotate, canCreate, canMovePins, pinSize, isImagePlan, ghostReserves, pinSizes, companies, mobileCopy, pdfJsSource, pdfJsWorkerSource, !!rasterUser && rasterUser === rasterOwner && pageRasters.has(planId))
      : '',
    [delayPdfBoot, resolvedUri, planId, rasterUser, canAnnotate, canCreate, canMovePins, isImagePlan, pdfJsLoading, pdfJsSource, pdfJsWorkerSource, mobileCopy],
  );
  React.useLayoutEffect(() => { submitted.current = !!html; }, [html]);
  const webViewBaseUrl = planWebViewBaseUrl(resolvedUri);
  const webViewSource = useMemo(
    () => ({
      html: (!isImagePlan && pdfJsLoading)
        ? '<!doctype html><html><body style="margin:0;background:#0F1117"></body></html>'
        : (html || '<!doctype html><html><body style="margin:0;background:#0F1117"></body></html>'),
      baseUrl: webViewBaseUrl,
    }),
    [html, isImagePlan, pdfJsLoading, webViewBaseUrl],
  );
  // Pin updates, zoom and button callbacks must not resend a multi-MB HTML
  // source to the same native view. Dispatch with the latest committed access
  // checks even when the element is reused.
  const bridge = useRef({ source: webViewSource, onMessage });
  React.useLayoutEffect(() => {
    bridge.current = { source: webViewSource, onMessage };
  }, [webViewSource, onMessage]);
  // During URI resolution and a covered first boot, the loading panel
  // already occupies the canvas. Do not initialize a blank Chromium page
  // before the real document. Keep the same flex area for the toolbar.
  const waitForDocument = process.env.EXPO_PUBLIC_PLAN_READER_V2 === '1' &&
    Platform.OS === 'android' && !isImagePlan && !html;
  const nativeView = useMemo(() => waitForDocument ? <View style={mob.webview} /> : (
      <WebView
        ref={webViewRef}
        key={planId}
        // baseUrl gives the WebView a real origin so cross-origin requests
        // (PDF.js worker, CDN script) work even when source is HTML string.
        source={webViewSource}
        onMessage={(event: any) => {
          if (bridge.current.source === webViewSource) bridge.current.onMessage(event);
        }}
        onLoadEnd={() => {
          // A sheet may have opened before the HTML installed its handler.
          setReaderForeground(readerForeground.current);
        }}
        style={mob.webview}
        javaScriptEnabled
        domStorageEnabled
        mixedContentMode="always"
        scrollEnabled={false}
        showsVerticalScrollIndicator={false}
        showsHorizontalScrollIndicator={false}
        bounces={false}
        overScrollMode="never"
        originWhitelist={['*']}
        allowFileAccess
        allowFileAccessFromFileURLs
        allowUniversalAccessFromFileURLs
        androidLayerType="hardware"
      />
  ), [waitForDocument, WebView, planId, webViewSource, setReaderForeground]);

  const viewerLoading = uriLoading || (!isImagePlan && pdfJsLoading);

  // Reconnection only enables the button. ScopedMobileViewer remounts on
  // account or revision changes, invalidating callbacks from the old view.
  const pilotFailure = pilot && !viewerLoading && (!!loadError || offlineUnavailable);
  const canRetryPilot = pilotFailure && isOnline && !isSessionValidationPending &&
    !!user?.id && !isImagePlan && !!mediaPlan && mediaPlan.id === planId && mediaPlan.uri === planUri;
  const retryTicket = useRef<number | null>(null);
  React.useLayoutEffect(() => {
    retryTicket.current = canRetryPilot ? pilotAttempt : null;
    return () => { retryTicket.current = null; };
  }, [canRetryPilot, pilotAttempt]);
  function retryPilotPdf() {
    if (!canRetryPilot || !mounted.current || retryTicket.current !== pilotAttempt ||
        currentMediaCacheUserId() !== user?.id) return;
    retryTicket.current = null;
    setUriLoading(true);
    setPilotAttempt(pilotAttempt + 1);
  }

  function changePage(n: number) {
    if (n < 1 || n > pageCount) return;
    inject(`window.goPage(${n});`);
  }

  const canUndoAnnotation = annotationActions.canUndo;
  const canRedoAnnotation = annotationActions.canRedo;
  const canClearAnnotations = annotationActions.canClear;
  const clearCurrentAnnotationPage = useCallback(() => {
    if (!canClearAnnotations) return;
    Alert.alert(
      t('pdfPlanViewer.clearPageTitle'),
      t('pdfPlanViewer.clearPageBody'),
      [
        { text: t('common.cancel'), style: 'cancel' },
        {
          text: t('pdfPlanViewer.clearPage'),
          style: 'destructive',
          onPress: () => inject('window.clearAllAnnotations && window.clearAllAnnotations();'),
        },
      ],
    );
  }, [canClearAnnotations, inject, t]);

  return (
    <View style={mob.root}>
      {viewerLoading && (
        <View style={mob.previewWrap}>
          <ActivityIndicator size="large" color={C.primary} />
          <Text style={{ color: C.textMuted, fontSize: 12 }}>{t('pdfPlanViewer.preparingPlan')}</Text>
        </View>
      )}
      {nativeView}
      {pilotFailure ? (
        <View style={[mob.previewWrap, { paddingHorizontal: 20 }]}>
          <Ionicons name={isOnline ? 'alert-circle-outline' : 'cloud-offline-outline'} size={32} color="#FCA5A5" />
          <Text accessibilityRole="alert" style={{ color: '#FFFFFF', textAlign: 'center' }}>
            {isOnline ? t('pdfPlanViewer.planLoadError') : t('pdfPlanViewer.offlineUnavailableTitle')}
          </Text>
          {!isOnline && <Text style={{ color: '#CBD5E1', textAlign: 'center' }}>{t('pdfPlanViewer.offlineUnavailableBody')}</Text>}
          <TouchableOpacity onPress={retryPilotPdf} disabled={!canRetryPilot}
            accessibilityRole="button" accessibilityState={{ disabled: !canRetryPilot }}
            style={[s.retryBtn, !canRetryPilot && mob.ibOff]}>
            <Text style={s.retryTxt}>{t('common.retry')}</Text>
          </TouchableOpacity>
        </View>
      ) : null}
      {!pilot && offlineUnavailable && !viewerLoading ? (
        <View style={{ position: 'absolute' as any, top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#0F1117', alignItems: 'center', justifyContent: 'center', padding: 24, gap: 10 }}>
          <Ionicons name="cloud-offline-outline" size={42} color={C.textMuted} />
          <Text style={{ color: C.text, fontSize: 14, fontFamily: 'Inter_600SemiBold', textAlign: 'center' }}>{t('pdfPlanViewer.offlineUnavailableTitle')}</Text>
          <Text style={{ color: C.textMuted, fontSize: 12, textAlign: 'center', lineHeight: 17 }}>{t('pdfPlanViewer.offlineUnavailableBody')}</Text>
        </View>
      ) : null}
      {!pilot && loadError && !viewerLoading && !offlineUnavailable ? (
        <View style={{ position: 'absolute' as any, bottom: 90, left: 12, right: 12, backgroundColor: 'rgba(127,29,29,0.92)', borderRadius: 8, padding: 10 }}>
          <Text style={{ color: '#FECACA', fontSize: 11, fontFamily: 'Inter_600SemiBold' }}>{t('pdfPlanViewer.planLoadError')}</Text>
          <Text style={{ color: '#FEE2E2', fontSize: 10, marginTop: 4 }} numberOfLines={3}>{loadError}</Text>
        </View>
      ) : null}
      {fromCache && !isOnline && !viewerLoading && !loadError ? (
        <View style={{ position: 'absolute' as any, top: 8, right: 8, backgroundColor: 'rgba(15,17,23,0.85)', borderRadius: 999, paddingHorizontal: 9, paddingVertical: 4, flexDirection: 'row', alignItems: 'center', gap: 4, borderWidth: 1, borderColor: 'rgba(148,163,184,0.3)' }}>
          <Ionicons name="cloud-done-outline" size={11} color="#94A3B8" />
          <Text style={{ color: '#94A3B8', fontSize: 10, fontFamily: 'Inter_500Medium' }}>{t('pdfPlanViewer.offlineBadge')}</Text>
        </View>
      ) : null}

      <View style={mob.barWrap}>
        {mode !== 'annotate' ? (
          <View style={mob.barRow}>
          {pageCount > 1 && (
            <View style={mob.pageNav}>
              <TouchableOpacity
                style={[mob.ib, page === 1 && mob.ibOff]}
                onPress={() => changePage(page - 1)}
                disabled={page === 1}
                accessibilityRole="button"
                accessibilityLabel={`${t('common.back')} · ${Math.max(1, page - 1)}/${pageCount}`}
                accessibilityState={{ disabled: page === 1 }}
              >
                <Ionicons name="chevron-back" size={18} color={page === 1 ? C.textMuted : C.text} />
              </TouchableOpacity>
              <Text style={mob.pageLabel} accessibilityLiveRegion="polite">{page}/{pageCount}</Text>
              <TouchableOpacity
                style={[mob.ib, page === pageCount && mob.ibOff]}
                onPress={() => changePage(page + 1)}
                disabled={page === pageCount}
                accessibilityRole="button"
                accessibilityLabel={`${t('common.continue')} · ${Math.min(pageCount, page + 1)}/${pageCount}`}
                accessibilityState={{ disabled: page === pageCount }}
              >
                <Ionicons name="chevron-forward" size={18} color={page === pageCount ? C.textMuted : C.text} />
              </TouchableOpacity>
            </View>
          )}
          <View style={mob.zoomActions}>
          <View style={mob.zoomRow}>
            <TouchableOpacity style={mob.ib} onPress={() => inject('window.zoomOut();')} accessibilityRole="button" accessibilityLabel={t('plansScreen.a11y.zoomOut')}>
              <Ionicons name="remove" size={20} color={C.text} />
            </TouchableOpacity>
            <TouchableOpacity style={mob.zoomBadge} onPress={() => inject('window.resetView();')}
              accessibilityRole="button" accessibilityLabel={t('plansScreen.a11y.resetZoom')}
              accessibilityValue={{ text: zoomPct + '%' }} accessibilityLiveRegion="polite">
              <Ionicons name="scan-outline" size={17} color={C.primary} />
              <Text style={mob.zoomBadgeText}>{zoomPct}%</Text>
            </TouchableOpacity>
            <TouchableOpacity style={mob.ib} onPress={() => inject('window.zoomIn();')} accessibilityRole="button" accessibilityLabel={t('plansScreen.a11y.zoomIn')}>
              <Ionicons name="add" size={20} color={C.text} />
            </TouchableOpacity>
          </View>
          {canAnnotate && !placing && (
            <TouchableOpacity
              style={mob.modeBtn}
              onPress={() => {
                setMode('annotate');
                setShowPalette(false);
                setShowWidths(false);
              }}
              accessibilityRole="button"
              accessibilityLabel={t('pdfPlanViewer.annotate')}
              accessibilityState={{ selected: false }}
            >
              <Ionicons name="pencil-outline" size={18} color={C.primary} />
              <Text style={mob.modeTxt}>{t('pdfPlanViewer.annotate')}</Text>
            </TouchableOpacity>
          )}
          </View>
          </View>
        ) : (
          <View style={mob.annBar}>
            <TouchableOpacity
              style={[mob.modeBtn, mob.modeBtnOn, mob.modeBtnCompact]}
              onPress={() => {
                setMode('view');
                setShowPalette(false);
                setShowWidths(false);
              }}
              accessibilityRole="button"
              accessibilityLabel={t('pdfPlanViewer.view')}
            >
              <Ionicons name="eye-outline" size={19} color="#fff" />
              <Text style={[mob.modeTxt, mob.modeTxtOn]}>{t('pdfPlanViewer.view')}</Text>
            </TouchableOpacity>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={mob.toolScroll} style={mob.annotationScroll}>
              {TOOLS.map(toolDef => (
                <TouchableOpacity
                  key={toolDef.id}
                  style={[mob.toolChip, tool === toolDef.id && mob.toolChipOn]}
                  onPress={() => { setTool(toolDef.id); setShowPalette(false); setShowWidths(false); }}
                  accessibilityRole="button"
                  accessibilityLabel={t(toolDef.labelKey)}
                  accessibilityState={{ selected: tool === toolDef.id }}
                >
                  <Ionicons name={toolDef.icon as any} size={18} color={tool === toolDef.id ? '#fff' : C.textSub} />
                  <Text style={[mob.toolChipLbl, tool === toolDef.id && mob.toolChipLblOn]}>{t(toolDef.labelKey)}</Text>
                </TouchableOpacity>
              ))}
              <View style={mob.sep} />
              <TouchableOpacity
                style={mob.colorBtn}
                onPress={() => { setShowPalette(v => !v); setShowWidths(false); }}
                accessibilityRole="button"
                accessibilityLabel={`${t('photoAnnotator.colorLabel')} ${t(paletteAccessibilityKey(color))}`}
                accessibilityState={{ expanded: showPalette }}
              >
                <View style={[mob.colorDot, { backgroundColor: color }]} />
              </TouchableOpacity>
              <TouchableOpacity
                style={mob.widthBtn}
                onPress={() => { setShowWidths(v => !v); setShowPalette(false); }}
                accessibilityRole="button"
                accessibilityLabel={`${t('photoAnnotator.strokeLabel')} ${t(strokeWidthAccessibilityKey(sw))}`}
                accessibilityState={{ expanded: showWidths }}
              >
                <View style={[mob.widthLine, { height: sw + 2, backgroundColor: color }]} />
              </TouchableOpacity>
              <View style={mob.sep} />
              <TouchableOpacity
                style={[mob.ib, !canUndoAnnotation && mob.ibOff]}
                onPress={() => inject('window.undoAnnotation && window.undoAnnotation();')}
                disabled={!canUndoAnnotation}
                accessibilityRole="button"
                accessibilityLabel={t('pdfPlanViewer.undo')}
                accessibilityState={{ disabled: !canUndoAnnotation }}
              >
                <Ionicons name="arrow-undo" size={19} color={canUndoAnnotation ? C.text : C.textMuted} />
              </TouchableOpacity>
              <TouchableOpacity
                style={[mob.ib, !canRedoAnnotation && mob.ibOff]}
                onPress={() => inject('window.redoAnnotation && window.redoAnnotation();')}
                disabled={!canRedoAnnotation}
                accessibilityRole="button"
                accessibilityLabel={t('pdfPlanViewer.redo')}
                accessibilityState={{ disabled: !canRedoAnnotation }}
              >
                <Ionicons name="arrow-redo" size={19} color={canRedoAnnotation ? C.text : C.textMuted} />
              </TouchableOpacity>
              <TouchableOpacity
                style={[mob.ib, !canClearAnnotations && mob.ibOff]}
                onPress={clearCurrentAnnotationPage}
                disabled={!canClearAnnotations}
                accessibilityRole="button"
                accessibilityLabel={t('pdfPlanViewer.clearPage')}
                accessibilityState={{ disabled: !canClearAnnotations }}
              >
                <Ionicons name="trash-outline" size={19} color={canClearAnnotations ? '#EF4444' : C.textMuted} />
              </TouchableOpacity>
            </ScrollView>
          </View>
        )}
      </View>

      {showPalette && mode === 'annotate' && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={mob.palette} contentContainerStyle={mob.paletteContent}>
          {PALETTE.map(c => (
            <TouchableOpacity
              key={c}
              style={[mob.palSwatch, { backgroundColor: c }, color === c && mob.palSwatchOn]}
              onPress={() => { setColor(c); setShowPalette(false); }}
              accessibilityRole="button"
              accessibilityLabel={`${t('photoAnnotator.colorLabel')} ${t(paletteAccessibilityKey(c))}`}
              accessibilityState={{ selected: color === c }}
            >
              {color === c && <Ionicons name="checkmark" size={16} color={c === '#FFFFFF' ? '#000' : '#fff'} />}
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      {showWidths && mode === 'annotate' && (
        <View style={mob.widthPanel}>
          {WIDTHS.map(w => (
            <TouchableOpacity
              key={w}
              style={[mob.widthRow, sw === w && mob.widthRowOn]}
              onPress={() => { setSw(w); setShowWidths(false); }}
              accessibilityRole="button"
              accessibilityLabel={`${t('photoAnnotator.strokeLabel')} ${t(strokeWidthAccessibilityKey(w))}`}
              accessibilityState={{ selected: sw === w }}
            >
              <View style={[mob.widthSample, { height: w + 2, backgroundColor: color }]} />
            </TouchableOpacity>
          ))}
        </View>
      )}
    </View>
  );
});

const mob = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0F1117', position: 'relative' as any },
  previewWrap: { ...StyleSheet.absoluteFillObject, zIndex: 2, backgroundColor: '#0F1117', alignItems: 'center', justifyContent: 'center', gap: 10, overflow: 'hidden' as any },
  webview: { flex: 1 },
  barWrap: { backgroundColor: C.surface, borderTopWidth: 1, borderTopColor: C.border },
  barRow: { minHeight: 48, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 6, paddingHorizontal: 6 },
  annBar: { minHeight: 56, flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 4, paddingLeft: 6, paddingRight: 6 },
  annotationScroll: { flex: 1 },
  toolScroll: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 4, paddingRight: 6 },
  toolChip: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 11, paddingVertical: 8, borderRadius: 9, backgroundColor: C.surface2, borderWidth: 1, borderColor: C.border },
  toolChipOn: { backgroundColor: C.primary, borderColor: C.primary },
  toolChipLbl: { fontSize: 11, fontFamily: 'Inter_500Medium', color: C.textSub },
  toolChipLblOn: { color: '#fff' },
  pageNav: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  pageLabel: { minWidth: 42, fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.textSub, paddingHorizontal: 3, textAlign: 'center' },
  zoomActions: { flexDirection: 'row', flexGrow: 1, flexShrink: 1, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 },
  zoomRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  zoomBadge: { minHeight: 48, minWidth: 62, flexDirection: 'row', gap: 5, paddingHorizontal: 7, alignItems: 'center', justifyContent: 'center' },
  zoomBadgeText: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.primary },
  ib: { width: 48, height: 48, alignItems: 'center', justifyContent: 'center' },
  ibOff: { opacity: 0.35 },
  modeBtn: { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 9 },
  modeBtnCompact: { flexShrink: 0, paddingHorizontal: 9 },
  modeBtnOn: { backgroundColor: C.primary },
  modeTxt: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.primary },
  modeTxtOn: { color: '#fff' },
  sep: { width: 1, height: 28, backgroundColor: C.border, marginHorizontal: 2 },
  colorBtn: { width: 48, height: 48, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: C.surface2, borderWidth: 1, borderColor: C.border },
  colorDot: { width: 24, height: 24, borderRadius: 12, borderWidth: 1.5, borderColor: C.border },
  widthBtn: { width: 48, height: 48, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: C.surface2, paddingHorizontal: 6, borderWidth: 1, borderColor: C.border },
  widthLine: { width: 25, borderRadius: 3 },
  palette: { position: 'absolute' as any, bottom: 64, left: 8, right: 8, backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.18, shadowRadius: 8, elevation: 8, zIndex: 100 },
  paletteContent: { flexDirection: 'row', alignItems: 'center', gap: 6, padding: 8 },
  palSwatch: { width: 48, height: 48, borderRadius: 24, borderWidth: 2, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  palSwatchOn: { borderColor: C.text },
  widthPanel: { position: 'absolute' as any, bottom: 64, left: 8, backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 6, gap: 4, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 8, elevation: 8, zIndex: 100, minWidth: 96 },
  widthRow: { minHeight: 48, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 7, alignItems: 'center', justifyContent: 'center' },
  widthRowOn: { backgroundColor: C.primaryBg },
  widthSample: { width: 50, borderRadius: 3 },
});

const WebViewer = forwardRef<PdfPlanViewerHandle, PdfPlanViewerProps>(function WebViewerInner({ planUri, planId, annotations, onAnnotationsChange, reserves, ghostReserves = [], pinNumberMap, pinSizes = {}, focusedPinId, onReserveSelect, onPlanTap, onPinMove, onPinFocus, canAnnotate, canCreate, placing = false, onAnnotatingChange, canMovePins = true, pinSize = 22, onZoomChange, isImagePlan = false, onReady, companies = [] }, ref) {
  const { t } = useTranslation();
  const containerRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pdfDocRef = useRef<any>(null);
  const renderTaskRef = useRef<any>(null);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resolvedPlanUri, setResolvedPlanUri] = useState(() => isManagedMediaRef(planUri) ? '' : planUri);
  const [resolveVersion, setResolveVersion] = useState(0);
  const [pageCount, setPageCount] = useState(0);
  const [page, setPage] = useState(1);
  const [cw, setCw] = useState(0);
  const [ch, setCh] = useState(0);

  const [mode, setMode] = useState<'view' | 'annotate'>('view');
  useEffect(() => {
    if (placing || !canAnnotate) setMode('view');
  }, [placing, canAnnotate]);
  useEffect(() => {
    if (mode !== 'annotate' || !onAnnotatingChange) return;
    onAnnotatingChange(true);
    return () => onAnnotatingChange(false);
  }, [mode, onAnnotatingChange]);
  const [tool, setTool] = useState<PlanDrawingTool>('pen');
  const [color, setColor] = useState('#EF4444');
  const [sw, setSw] = useState(3);
  const [draws, setDraws] = useState<PlanDrawing[]>(annotations ?? []);
  const [live, setLive] = useState<PlanDrawing | null>(null);
  const [undos, setUndos] = useState<PlanDrawing[][]>([]);
  const [textPos, setTextPos] = useState<{ px: number; py: number; pctX: number; pctY: number } | null>(null);
  const [textVal, setTextVal] = useState('');
  const [showPalette, setShowPalette] = useState(false);
  const [showWidths, setShowWidths] = useState(false);

  const zoomRef = useRef(1);
  const panXRef = useRef(0);
  const panYRef = useRef(0);
  const panning = useRef(false);
  const panningDidMove = useRef(false);
  const panStart = useRef({ x: 0, y: 0, px: 0, py: 0 });
  const downPos = useRef({ x: 0, y: 0 });
  const pinchDist = useRef(0);
  const pinchZoom = useRef(1);
  const lastTouchEndTime = useRef(0);
  const lastTapRef = useRef<{ t: number; x: number; y: number }>({ t: 0, x: 0, y: 0 });
  const mousePanCleanupRef = useRef<(() => void) | null>(null);
  const pinMouseCleanupRef = useRef<(() => void) | null>(null);

  const pinDragRef = useRef<{ id: string; el: HTMLElement; startX: number; startY: number; origLeft: number; origTop: number; sz: number } | null>(null);
  const pinDragActiveRef = useRef(false);
  const pinDragDidMoveRef = useRef(false);
  const pinJustMovedRef = useRef(false);
  const pinRafRef = useRef<number | null>(null);
  const pinLatestClientRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });

  const applyT = useCallback(() => {
    if (!innerRef.current) return;
    innerRef.current.style.transform = `translate(${panXRef.current}px,${panYRef.current}px) scale(${zoomRef.current})`;
  }, []);

  const focusPinInView = useCallback((reserveId: string) => {
    const el = containerRef.current;
    if (!el || cw === 0 || ch === 0) return;
    const target = reserves.find(r => r.id === reserveId && r.planX != null && r.planY != null);
    if (!target) return;
    const rect = el.getBoundingClientRect();
    const targetZoom = Math.min(4, Math.max(zoomRef.current, 1.8));
    const pinX = (target.planX! / 100) * cw;
    const pinY = (target.planY! / 100) * ch;
    zoomRef.current = targetZoom;
    panXRef.current = rect.width / 2 - pinX * targetZoom;
    panYRef.current = rect.height / 2 - pinY * targetZoom;
    applyT();
    onZoomChange?.(targetZoom);
  }, [applyT, cw, ch, onZoomChange, reserves]);

  const screenToCanvas = useCallback((screenX: number, screenY: number) => {
    const el = containerRef.current;
    if (!el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return {
      x: (screenX - rect.left - panXRef.current) / zoomRef.current,
      y: (screenY - rect.top - panYRef.current) / zoomRef.current,
    };
  }, []);

  const toPercent = (canvasX: number, canvasY: number) => ({
    px: Math.min(100, Math.max(0, (canvasX / (cw || 1)) * 100)),
    py: Math.min(100, Math.max(0, (canvasY / (ch || 1)) * 100)),
  });

  const annotationsJsonRef = useRef(JSON.stringify(annotations ?? []));
  const lastPlanIdForAnnotRef = useRef(planId);
  useEffect(() => {
    const json = JSON.stringify(annotations ?? []);
    const planChanged = planId !== lastPlanIdForAnnotRef.current;
    lastPlanIdForAnnotRef.current = planId;
    if (planChanged || json !== annotationsJsonRef.current) {
      annotationsJsonRef.current = json;
      setDraws(annotations ?? []);
    }
  }, [planId, annotations]);

  useEffect(() => {
    let dead = false;
    setError(null);
    setCw(0);
    setCh(0);
    setPage(1);
    setPageCount(0);
    pdfDocRef.current = null;

    if (!planUri) {
      setResolvedPlanUri('');
      setLoading(false);
      return () => { dead = true; };
    }

    if (!isManagedMediaRef(planUri)) {
      setResolvedPlanUri(planUri);
      return () => { dead = true; };
    }

    setResolvedPlanUri('');
    setLoading(true);
    void resolveMediaRef(planUri, { cacheDisk: false })
      .then((uri) => {
        if (dead) return;
        if (!uri) {
          setError(t('pdfPlanViewer.loadPdfError'));
          setLoading(false);
          return;
        }
        setResolvedPlanUri(uri);
      })
      .catch(() => {
        if (dead) return;
        setError(t('pdfPlanViewer.loadPdfError'));
        setLoading(false);
      });

    return () => { dead = true; };
  }, [planUri, resolveVersion, t]);

  useEffect(() => {
    if (!resolvedPlanUri) return;
    let dead = false;
    setLoading(true); setError(null); pdfDocRef.current = null; setPageCount(0);
    if (isImagePlan) {
      const img = new (window as any).Image() as HTMLImageElement;
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        if (dead) return;
        const el = containerRef.current;
        const W = el ? el.clientWidth || 600 : 600;
        const aspect = img.naturalHeight / (img.naturalWidth || 1);
        const newW = W, newH = Math.round(W * aspect);
        const IQ = 3;
        const canvas = canvasRef.current!;
        canvas.width = Math.round(newW * IQ);
        canvas.height = Math.round(newH * IQ);
        canvas.style.width = `${newW}px`;
        canvas.style.height = `${newH}px`;
        const ctx = canvas.getContext('2d')!;
        ctx.imageSmoothingEnabled = true;
        (ctx as any).imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, Math.round(newW * IQ), Math.round(newH * IQ));
        setCw(newW); setCh(newH);
        if (el) {
          const cRect = el.getBoundingClientRect();
          panXRef.current = Math.max(0, (cRect.width - newW) / 2);
          panYRef.current = Math.max(0, (cRect.height - newH) / 2);
          applyT();
        }
        setLoading(false);
        onReady?.();
      };
      img.onerror = () => { if (!dead) { setError(t('pdfPlanViewer.loadImageError')); setLoading(false); } };
      img.src = resolvedPlanUri;
    } else {
      (async () => {
        try {
          if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
            pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@6.2.108/legacy/build/pdf.worker.min.mjs';
          }
          const doc = await pdfjsLib.getDocument({ url: resolvedPlanUri, withCredentials: false }).promise;
          if (dead) return;
          pdfDocRef.current = doc;
          setPageCount(doc.numPages);
          setPage(1);
        } catch {
          if (!dead) setError(t('pdfPlanViewer.loadPdfError'));
        } finally {
          if (!dead) setLoading(false);
        }
      })();
    }
    return () => { dead = true; };
  }, [resolvedPlanUri, isImagePlan, t]);

  useEffect(() => {
    if (!focusedPinId || loading || error) return;
    requestAnimationFrame(() => focusPinInView(focusedPinId));
  }, [focusedPinId, focusPinInView, loading, error]);

  useEffect(() => {
    if (isImagePlan || loading || !pdfDocRef.current || !canvasRef.current) return;
    let dead = false;
    (async () => {
      try {
        renderTaskRef.current?.cancel();
        const pg = await pdfDocRef.current.getPage(page);
        if (dead) return;
        const el = containerRef.current;
        const w = el ? el.clientWidth || 600 : 600;
        const vp1 = pg.getViewport({ scale: 1 });
        const WEB_QUALITY = 3;
        const fitScale = w / vp1.width;
        const renderScale = fitScale * WEB_QUALITY;
        const vp = pg.getViewport({ scale: renderScale });
        const canvas = canvasRef.current!;
        canvas.width = Math.round(vp.width);
        canvas.height = Math.round(vp.height);
        const newW = w;
        const newH = Math.round(vp.height / WEB_QUALITY);
        canvas.style.width = `${newW}px`;
        canvas.style.height = `${newH}px`;
        const ctx = canvas.getContext('2d')!;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        const task = pg.render({ canvasContext: ctx, viewport: vp });
        renderTaskRef.current = task;
        await task.promise;
        if (!dead) {
          renderTaskRef.current = null;
          setCw(newW); setCh(newH);
          requestAnimationFrame(() => {
            const cont = containerRef.current;
            if (cont) {
              const cRect = cont.getBoundingClientRect();
              const fitW = cRect.width > 0 ? cRect.width / newW : 1;
              const fitH = cRect.height > 0 ? cRect.height / newH : 1;
              const z = Math.min(fitW, fitH, 1);
              zoomRef.current = z;
              panXRef.current = (cRect.width - newW * z) / 2;
              panYRef.current = (cRect.height - newH * z) / 2;
              applyT();
              onZoomChange?.(z);
            }
            onReady?.();
          });
        }
      } catch (e: any) {
        if (!dead && e?.name !== 'RenderingCancelledException') setError(t('pdfPlanViewer.renderError'));
      }
    })();
    return () => { dead = true; };
  }, [page, resolvedPlanUri, loading, isImagePlan, t]);

  const onSvgDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (mode !== 'annotate') return;
    e.preventDefault();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const { x, y } = screenToCanvas(e.clientX, e.clientY);
    const { px, py } = toPercent(x, y);
    if (tool === 'text') { setTextPos({ px: x, py: y, pctX: px, pctY: py }); setTextVal(''); return; }
    setLive({ id: 'live', tool, points: [{ x: px, y: py }], color, strokeWidth: sw, page });
  };

  const onSvgMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!live || mode !== 'annotate') return;
    const { x, y } = screenToCanvas(e.clientX, e.clientY);
    const { px, py } = toPercent(x, y);
    setLive(prev => {
      if (!prev) return null;
      return prev.tool === 'pen'
        ? { ...prev, points: [...prev.points, { x: px, y: py }] }
        : { ...prev, points: [prev.points[0], { x: px, y: py }] };
    });
  };

  const onSvgUp = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!live || mode !== 'annotate') return;
    const fin = { ...live, id: genId() };
    setLive(null);
    const moved = Math.abs(e.clientX - downPos.current.x) + Math.abs(e.clientY - downPos.current.y);
    if (fin.tool !== 'pen' && moved < 3) return;
    if (fin.points.length < 1) return;
    setUndos(u => [...u.slice(-19), [...draws]]);
    const next = [...draws, fin];
    setDraws(next);
    onAnnotationsChange(next);
  };

  const PAN_CLICK_THRESHOLD = 8;
  const PIN_DRAG_THRESHOLD = 4;

  const isPinEventTarget = (target: EventTarget | null) =>
    target instanceof HTMLElement && Boolean(target.closest('[data-pin]'));

  const beginContainerPan = (
    clientX: number,
    clientY: number,
    target: EventTarget | null,
    cursorTarget?: HTMLElement,
  ) => {
    if (Date.now() - lastTouchEndTime.current < 500) return false;
    downPos.current = { x: clientX, y: clientY };
    if (mode === 'annotate') return false;
    if (isPinEventTarget(target)) return false;
    panning.current = true;
    panningDidMove.current = false;
    panStart.current = { x: clientX, y: clientY, px: panXRef.current, py: panYRef.current };
    if (cursorTarget) cursorTarget.style.cursor = 'grabbing';
    return true;
  };

  const moveContainerPan = (clientX: number, clientY: number) => {
    if (!panning.current) return false;
    const moved = Math.abs(clientX - downPos.current.x) + Math.abs(clientY - downPos.current.y);
    if (moved >= PAN_CLICK_THRESHOLD) panningDidMove.current = true;
    panXRef.current = panStart.current.px + (clientX - panStart.current.x);
    panYRef.current = panStart.current.py + (clientY - panStart.current.y);
    applyT();
    return true;
  };

  const finishContainerPan = (
    clientX: number,
    clientY: number,
    target: EventTarget | null,
    cursorTarget?: HTMLElement,
  ) => {
    if (Date.now() - lastTouchEndTime.current < 500) {
      panning.current = false;
      panningDidMove.current = false;
      return;
    }
    const wasPanning = panning.current;
    const wasDragPan = panningDidMove.current;
    panning.current = false;
    panningDidMove.current = false;
    if (cursorTarget) cursorTarget.style.cursor = mode === 'annotate' ? 'crosshair' : 'grab';
    if (mode === 'view' && cw > 0 && wasPanning && !wasDragPan) {
      const moved = Math.abs(clientX - downPos.current.x) + Math.abs(clientY - downPos.current.y);
      if (moved < PAN_CLICK_THRESHOLD && !isPinEventTarget(target)) {
        if (focusedPinId) {
          onPinFocus?.(null);
          return;
        }
        if (!canCreate) return;
        const { x, y } = screenToCanvas(clientX, clientY);
        if (x >= 0 && x <= cw && y >= 0 && y <= ch) {
          const { px, py } = toPercent(x, y);
          onPlanTap(px, py);
        }
      }
    }
  };

  const onContainerPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse') return;
    if (!beginContainerPan(e.clientX, e.clientY, e.target, e.currentTarget)) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
  };

  const onContainerPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse') return;
    if (pinDragActiveRef.current && pinDragRef.current) {
      pinDragDidMoveRef.current = true;
      pinLatestClientRef.current = { x: e.clientX, y: e.clientY };
      if (!pinRafRef.current) {
        pinRafRef.current = requestAnimationFrame(() => {
          pinRafRef.current = null;
          const d = pinDragRef.current;
          if (!d) return;
          const dx = (pinLatestClientRef.current.x - d.startX) / zoomRef.current;
          const dy = (pinLatestClientRef.current.y - d.startY) / zoomRef.current;
          d.el.style.left = (d.origLeft + dx - d.sz / 2) + 'px';
          d.el.style.top = (d.origTop + dy - d.sz / 2) + 'px';
        });
      }
      return;
    }
    moveContainerPan(e.clientX, e.clientY);
  };

  const onContainerPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse') return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    if (pinDragActiveRef.current && pinDragRef.current) {
      finishPinDrag(e.clientX, e.clientY);
      if (Date.now() - lastTouchEndTime.current < 500) return;
      panning.current = false;
      e.currentTarget.style.cursor = mode === 'annotate' ? 'crosshair' : 'grab';
      return;
    }
    if (Date.now() - lastTouchEndTime.current < 500) return;
    finishContainerPan(e.clientX, e.clientY, e.target, e.currentTarget);
  };

  const onContainerPointerCancel = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse') return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    panning.current = false;
    panningDidMove.current = false;
    e.currentTarget.style.cursor = mode === 'annotate' ? 'crosshair' : 'grab';
  };

  const clearPinDragVisual = (el: HTMLElement) => {
    el.style.willChange = '';
    el.style.transform = '';
    el.style.boxShadow = '0 2px 8px rgba(0,0,0,0.42)';
    el.style.zIndex = '10';
    el.style.transition = '';
    el.style.cursor = 'grab';
  };

  const activatePinDrag = () => {
    const d = pinDragRef.current;
    if (!d || pinDragActiveRef.current || !canMovePins) return false;
    onPinFocus?.(d.id);
    pinDragActiveRef.current = true;
    d.el.style.transition = 'none';
    d.el.style.willChange = 'left, top, transform';
    d.el.style.transform = 'scale(1.18)';
    d.el.style.boxShadow = '0 10px 30px rgba(0,0,0,0.7)';
    d.el.style.zIndex = '999';
    d.el.style.cursor = 'grabbing';
    return true;
  };

  const movePinDrag = (clientX: number, clientY: number) => {
    const d = pinDragRef.current;
    if (!d) return false;
    const screenDx = clientX - d.startX;
    const screenDy = clientY - d.startY;
    if (!pinDragActiveRef.current) {
      if (Math.sqrt(screenDx * screenDx + screenDy * screenDy) < PIN_DRAG_THRESHOLD) return true;
      if (!activatePinDrag()) return false;
    }
    pinDragDidMoveRef.current = true;
    pinLatestClientRef.current = { x: clientX, y: clientY };
    if (!pinRafRef.current) {
      pinRafRef.current = requestAnimationFrame(() => {
        pinRafRef.current = null;
        const drag = pinDragRef.current;
        if (!drag) return;
        const dx = (pinLatestClientRef.current.x - drag.startX) / zoomRef.current;
        const dy = (pinLatestClientRef.current.y - drag.startY) / zoomRef.current;
        drag.el.style.left = (drag.origLeft + dx - drag.sz / 2) + 'px';
        drag.el.style.top = (drag.origTop + dy - drag.sz / 2) + 'px';
      });
    }
    return true;
  };

  const finishPinDrag = (clientX: number, clientY: number) => {
    if (pinRafRef.current) {
      cancelAnimationFrame(pinRafRef.current);
      pinRafRef.current = null;
    }
    const d = pinDragRef.current;
    if (!d) return false;
    const didMove = pinDragActiveRef.current && pinDragDidMoveRef.current;
    if (didMove) {
      // Use the release event even if the last animation frame was cancelled.
      const cx = d.origLeft + (clientX - d.startX) / zoomRef.current;
      const cy = d.origTop + (clientY - d.startY) / zoomRef.current;
      const { px, py } = toPercent(cx, cy);
      d.el.style.left = (px * cw / 100 - d.sz / 2) + 'px';
      d.el.style.top = (py * ch / 100 - d.sz / 2) + 'px';
      onPinMove?.(d.id, px, py);
      pinJustMovedRef.current = true;
    }
    clearPinDragVisual(d.el);
    pinDragRef.current = null;
    pinDragActiveRef.current = false;
    pinDragDidMoveRef.current = false;
    return didMove;
  };

  const onContainerMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    if (mode === 'annotate' || isPinEventTarget(e.target)) return;
    const container = e.currentTarget as HTMLElement;
    const started = panning.current || beginContainerPan(e.clientX, e.clientY, e.target, container);
    if (!started || typeof window === 'undefined') return;
    e.preventDefault();
    mousePanCleanupRef.current?.();
    const handleMove = (ev: MouseEvent) => {
      if (!panning.current) return;
      ev.preventDefault();
      moveContainerPan(ev.clientX, ev.clientY);
    };
    const handleUp = (ev: MouseEvent) => {
      ev.preventDefault();
      mousePanCleanupRef.current?.();
      mousePanCleanupRef.current = null;
      finishContainerPan(ev.clientX, ev.clientY, ev.target, container);
    };
    window.addEventListener('mousemove', handleMove, { passive: false });
    window.addEventListener('mouseup', handleUp, { passive: false });
    mousePanCleanupRef.current = () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  };

  useEffect(() => () => {
    mousePanCleanupRef.current?.();
    mousePanCleanupRef.current = null;
    pinMouseCleanupRef.current?.();
    pinMouseCleanupRef.current = null;
  }, []);

  const onPinMouseDown = (e: React.MouseEvent<HTMLDivElement>, r: Reserve) => {
    e.stopPropagation();
    if (mode === 'annotate') return;
    if (!canMovePins) return;
    const sz = Math.max(8, Math.round(pinSize * (pinSizes[r.id] ?? 1.0)));
    const el = e.currentTarget as HTMLElement;
    const startX = e.clientX;
    const startY = e.clientY;
    e.preventDefault();
    pinMouseCleanupRef.current?.();
    pinDragDidMoveRef.current = false;
    pinJustMovedRef.current = false;
    pinDragRef.current = {
      id: r.id,
      el,
      startX,
      startY,
      origLeft: (r.planX! / 100) * cw,
      origTop: (r.planY! / 100) * ch,
      sz,
    };
    const handleMove = (ev: MouseEvent) => {
      ev.preventDefault();
      movePinDrag(ev.clientX, ev.clientY);
    };
    const handleUp = (ev: MouseEvent) => {
      ev.preventDefault();
      pinMouseCleanupRef.current?.();
      pinMouseCleanupRef.current = null;
      finishPinDrag(ev.clientX, ev.clientY);
    };
    window.addEventListener('mousemove', handleMove, { passive: false });
    window.addEventListener('mouseup', handleUp, { passive: false });
    pinMouseCleanupRef.current = () => {
      window.removeEventListener('mousemove', handleMove);
      window.removeEventListener('mouseup', handleUp);
    };
  };

  const onWheel = (e: React.WheelEvent<HTMLDivElement>) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? 0.9 : 1.1;
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = e.clientX - rect.left, cy = e.clientY - rect.top;
    const newZ = Math.min(8, Math.max(0.2, zoomRef.current * delta));
    panXRef.current = cx - (cx - panXRef.current) * newZ / zoomRef.current;
    panYRef.current = cy - (cy - panYRef.current) * newZ / zoomRef.current;
    zoomRef.current = newZ;
    applyT();
  };

  const onTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      pinchDist.current = Math.sqrt(dx * dx + dy * dy);
      pinchZoom.current = zoomRef.current;
      panning.current = false;
    } else if (e.touches.length === 1) {
      downPos.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      if (mode === 'view') {
        panning.current = true;
        panStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, px: panXRef.current, py: panYRef.current };
      }
    }
  };

  const onTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    e.preventDefault();
    if (e.touches.length === 2) {
      const dx = e.touches[0].clientX - e.touches[1].clientX;
      const dy = e.touches[0].clientY - e.touches[1].clientY;
      const dist = Math.sqrt(dx * dx + dy * dy);
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
      const cy = (e.touches[0].clientY + e.touches[1].clientY) / 2 - rect.top;
      const newZ = Math.min(8, Math.max(0.2, pinchZoom.current * (dist / pinchDist.current)));
      panXRef.current = cx - (cx - panXRef.current) * newZ / zoomRef.current;
      panYRef.current = cy - (cy - panYRef.current) * newZ / zoomRef.current;
      zoomRef.current = newZ;
      applyT();
    } else if (e.touches.length === 1 && panning.current) {
      panXRef.current = panStart.current.px + (e.touches[0].clientX - panStart.current.x);
      panYRef.current = panStart.current.py + (e.touches[0].clientY - panStart.current.y);
      applyT();
    }
  };

  const onTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    lastTouchEndTime.current = Date.now();
    panning.current = false;
    if (mode === 'view' && e.changedTouches.length === 1) {
      const ct = e.changedTouches[0];
      const moved = Math.abs(ct.clientX - downPos.current.x) + Math.abs(ct.clientY - downPos.current.y);
      if (moved < 10 && !(ct.target as HTMLElement).closest('[data-pin]')) {
        const now = Date.now();
        const dtx = Math.abs(ct.clientX - lastTapRef.current.x);
        const dty = Math.abs(ct.clientY - lastTapRef.current.y);
        const isDoubleTap = now - lastTapRef.current.t < 350 && dtx < 40 && dty < 40;
        lastTapRef.current = { t: now, x: ct.clientX, y: ct.clientY };
        if (isDoubleTap) {
          lastTapRef.current.t = 0;
          const el = containerRef.current;
          if (el) {
            const rect = el.getBoundingClientRect();
            const cx = ct.clientX - rect.left;
            const cy = ct.clientY - rect.top;
            const factor = zoomRef.current >= 3 ? 1 / zoomRef.current : 2;
            doZoom(factor, cx, cy);
          }
        } else if (cw > 0) {
          if (focusedPinId) {
            onPinFocus?.(null);
            return;
          }
          if (!canCreate) return;
          const { x, y } = screenToCanvas(ct.clientX, ct.clientY);
          if (x >= 0 && x <= cw && y >= 0 && y <= ch) {
            const { px, py } = toPercent(x, y);
            onPlanTap(px, py);
          }
        }
      }
    }
  };

  function doZoom(factor: number, cx?: number, cy?: number) {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pcx = cx ?? rect.width / 2;
    const pcy = cy ?? rect.height / 2;
    const newZ = Math.min(8, Math.max(0.2, zoomRef.current * factor));
    panXRef.current = pcx - (pcx - panXRef.current) * newZ / zoomRef.current;
    panYRef.current = pcy - (pcy - panYRef.current) * newZ / zoomRef.current;
    zoomRef.current = newZ;
    applyT();
    onZoomChange?.(newZ);
  }

  function resetView() {
    if (!containerRef.current || cw === 0) return;
    const rect = containerRef.current.getBoundingClientRect();
    const fitW = rect.width / cw, fitH = rect.height / ch;
    zoomRef.current = Math.min(fitW, fitH, 1);
    panXRef.current = (rect.width - cw * zoomRef.current) / 2;
    panYRef.current = (rect.height - ch * zoomRef.current) / 2;
    applyT();
    onZoomChange?.(zoomRef.current);
  }

  const lastClickRef = useRef<{ t: number; x: number; y: number }>({ t: 0, x: 0, y: 0 });

  const onContainerDblClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('[data-pin]')) return;
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const cx = e.clientX - rect.left, cy = e.clientY - rect.top;
    const factor = zoomRef.current >= 3 ? 1 / zoomRef.current : 2;
    doZoom(factor, cx, cy);
  };

  useImperativeHandle(ref, () => ({
    zoomIn:    () => doZoom(1.3),
    zoomOut:   () => doZoom(1 / 1.3),
    resetView: () => resetView(),
    currentSheetPage: (id:string) => id===planId && pageCount>1 && page<=pageCount ? page : undefined,
    captureImageDataUrl: () => {
      try {
        const canvas = canvasRef.current;
        if (!canvas) return Promise.resolve(null);
        return Promise.resolve(canvas.toDataURL('image/jpeg', 0.85));
      } catch {
        return Promise.resolve(null);
      }
    },
  }));

  function undo() {
    if (!undos.length) return;
    const prev = undos[undos.length - 1];
    setUndos(u => u.slice(0, -1));
    setDraws(prev);
    onAnnotationsChange(prev);
  }

  function clearAll() {
    setUndos(u => [...u.slice(-19), [...draws]]);
    setDraws([]); onAnnotationsChange([]);
  }

  function commitText() {
    if (!textPos || !textVal.trim()) { setTextPos(null); return; }
    const d: PlanDrawing = {
      id: genId(), tool: 'text',
      points: [{ x: textPos.pctX, y: textPos.pctY }],
      color, strokeWidth: sw, text: textVal.trim(), fontSize: 14, page,
    };
    setUndos(u => [...u.slice(-19), [...draws]]);
    const next = [...draws, d];
    setDraws(next); onAnnotationsChange(next);
    setTextPos(null); setTextVal('');
  }

  const pageAnns = draws.filter(d => !d.page || d.page === page);
  const pinsOnPage = reserves.filter(r => r.planX != null && r.planY != null);
  const ghostPinsOnPage = ghostReserves.filter(r => r.planX != null && r.planY != null);
  const viewerReady = !loading && !error && cw > 0 && ch > 0;

  function retryLoad() {
    setError(null);
    setResolvedPlanUri('');
    setResolveVersion(value => value + 1);
  }

  return (
    <View style={s.root}>
      {loading && (
        <View style={s.overlay}>
          <ActivityIndicator size="large" color={C.primary} />
          <Text style={s.overlayText}>{t('pdfPlanViewer.loading')}</Text>
        </View>
      )}
      {error && !loading && (
        <View style={s.overlay} accessibilityRole="alert" accessibilityLiveRegion="assertive">
          <Ionicons name="warning-outline" size={32} color="#EF4444" />
          <Text style={[s.overlayText, { color: '#EF4444', textAlign: 'center', paddingHorizontal: 24 }]}>{error}</Text>
          <TouchableOpacity style={s.retryBtn} onPress={retryLoad} accessibilityRole="button">
            <Text style={s.retryTxt}>{t('common.retry')}</Text>
          </TouchableOpacity>
        </View>
      )}
      {!loading && !error && (
        <div
          ref={containerRef as any}
          onPointerDown={onContainerPointerDown as any}
          onPointerMove={onContainerPointerMove as any}
          onPointerUp={onContainerPointerUp as any}
          onPointerCancel={onContainerPointerCancel as any}
          onMouseDown={onContainerMouseDown as any}
          onWheel={onWheel as any}
          onTouchStart={onTouchStart as any}
          onTouchMove={onTouchMove as any}
          onTouchEnd={onTouchEnd as any}
          onDoubleClick={onContainerDblClick as any}
          onDragStart={(e: any) => e.preventDefault()}
          style={{
            flex: 1, overflow: 'hidden', position: 'relative',
            cursor: mode === 'annotate' ? 'crosshair' : 'grab',
            userSelect: 'none', backgroundColor: '#1A2742',
            width: '100%', height: '100%',
            touchAction: 'none',
          } as any}
        >
          <div
            ref={innerRef as any}
            style={{
              position: 'absolute', top: 0, left: 0,
              transformOrigin: '0 0',
              transform: 'translate(0px,0px) scale(1)',
            } as any}
          >
            <canvas ref={canvasRef as any}
              style={{ display: 'block', boxShadow: '0 4px 24px rgba(0,0,0,0.5)' } as any}
            />
            {cw > 0 && ch > 0 && (
              <svg
                width={cw} height={ch}
                style={{
                  position: 'absolute', top: 0, left: 0, width: cw, height: ch,
                  pointerEvents: mode === 'annotate' ? 'all' : 'none',
                  cursor: mode === 'annotate' ? 'crosshair' : 'default',
                } as any}
                onPointerDown={onSvgDown as any}
                onPointerMove={onSvgMove as any}
                onPointerUp={onSvgUp as any}
              >
                {pageAnns.map(d => annSvg(d, cw, ch))}
                {live && annSvg(live, cw, ch)}
              </svg>
            )}
            {cw > 0 && ghostPinsOnPage.map(r => {
              const col = getReservePinColor(r, companies);
              const num = pinNumberMap.get(r.id) ?? '…';
              const sz = Math.max(8, Math.round(pinSize * (pinSizes[r.id] ?? 1.0)));
              return (
                <div
                  key={`ghost-${r.id}`}
                  style={{
                    position: 'absolute',
                    left: (r.planX! / 100) * cw - sz / 2,
                    top: (r.planY! / 100) * ch - sz / 2,
                    width: sz, height: sz, borderRadius: sz / 2,
                    backgroundColor: col,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    border: '1.5px solid rgba(255,255,255,0.35)',
                    zIndex: 8,
                    pointerEvents: 'none',
                    opacity: 0.2,
                    userSelect: 'none',
                  } as any}
                >
                  <span style={{ color: '#fff', fontSize: Math.max(6, Math.min(10, Math.round(sz * 0.48))), fontWeight: '700', fontFamily: 'Arial' } as any}>
                    {num}
                  </span>
                </div>
              );
            })}
            {cw > 0 && pinsOnPage.map(r => {
              const col = getReservePinColor(r, companies);
              const num = r.id === '__draft_reserve_pin__' ? '+' : pinNumberMap.get(r.id) ?? '…';
              const sz = Math.max(8, Math.round(pinSize * (pinSizes[r.id] ?? 1.0)));
              const isFocused = focusedPinId === r.id;
              return (
                <div
                  key={r.id}
                  data-pin
                  onMouseDown={(e: any) => onPinMouseDown(e, r)}
                  onClick={(e: any) => {
                    e.stopPropagation();
                    if (!pinJustMovedRef.current) onReserveSelect(r);
                  }}
                  style={{
                    position: 'absolute',
                    left: (r.planX! / 100) * cw - sz / 2,
                    top: (r.planY! / 100) * ch - sz / 2,
                    width: sz, height: sz, borderRadius: sz / 2,
                    backgroundColor: col,
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    cursor: 'pointer',
                    border: isFocused ? '2px solid #FBBF24' : '1.5px solid rgba(255,255,255,0.85)',
                    boxShadow: isFocused ? '0 0 0 5px rgba(251,191,36,0.28), 0 0 16px rgba(251,191,36,0.72), 0 4px 12px rgba(0,0,0,0.5)' : '0 2px 8px rgba(0,0,0,0.42)',
                    zIndex: isFocused ? 30 : 10,
                    pointerEvents: mode === 'annotate' ? 'none' : 'all',
                    transform: isFocused ? 'scale(1.08)' : 'scale(1)',
                    transition: 'transform 0.12s, box-shadow 0.18s',
                    userSelect: 'none',
                  } as any}
                  onMouseEnter={(e: any) => { if (!pinDragActiveRef.current) e.currentTarget.style.transform = isFocused ? 'scale(1.12)' : 'scale(1.16)'; }}
                  onMouseLeave={(e: any) => { if (!pinDragActiveRef.current) e.currentTarget.style.transform = isFocused ? 'scale(1.08)' : 'scale(1)'; }}
                >
                  <span style={{ color: '#fff', fontSize: Math.max(6, Math.min(10, Math.round(sz * 0.48))), fontWeight: '700', fontFamily: 'Arial' } as any}>
                    {num}
                  </span>
                </div>
              );
            })}
            {textPos && cw > 0 && (
              <div style={{ position: 'absolute', left: textPos.px, top: textPos.py, zIndex: 20 } as any}>
                <input
                  autoFocus
                  value={textVal}
                  onChange={(e: any) => setTextVal(e.target.value)}
                  onKeyDown={(e: any) => { if (e.key === 'Enter') commitText(); if (e.key === 'Escape') setTextPos(null); }}
                  onBlur={commitText}
                  placeholder={t('pdfPlanViewer.textPlaceholder')}
                  style={{
                    background: 'rgba(255,255,255,0.95)', border: `2px solid ${color}`,
                    borderRadius: 4, padding: '2px 8px', fontSize: 14, color: color,
                    fontWeight: 600, outline: 'none', minWidth: 90,
                  } as any}
                />
              </div>
            )}
          </div>
        </div>
      )}

      <View style={s.barWrap}>
        {/* Row 1: navigation + zoom + mode toggle */}
        <View style={s.barRow}>
          {pageCount > 1 && (
            <View style={s.pageNav}>
              <TouchableOpacity style={[s.ib, page === 1 && s.ibOff]} onPress={() => setPage(p => Math.max(1, p - 1))} disabled={page === 1}>
                <Ionicons name="chevron-back" size={13} color={page === 1 ? C.textMuted : C.text} />
              </TouchableOpacity>
              <Text style={s.pageLabel}>{page}/{pageCount}</Text>
              <TouchableOpacity style={[s.ib, page === pageCount && s.ibOff]} onPress={() => setPage(p => Math.min(pageCount, p + 1))} disabled={page === pageCount}>
                <Ionicons name="chevron-forward" size={13} color={page === pageCount ? C.textMuted : C.text} />
              </TouchableOpacity>
            </View>
          )}
          <View style={s.zoomRow}>
            <TouchableOpacity style={[s.ib, !viewerReady && s.ibOff]} disabled={!viewerReady} accessibilityRole="button" accessibilityLabel={t('plansScreen.a11y.zoomOut')} onPress={() => doZoom(1 / 1.3)}><Ionicons name="remove" size={15} color={viewerReady ? C.text : C.textMuted} /></TouchableOpacity>
            <TouchableOpacity style={[s.ib, !viewerReady && s.ibOff]} disabled={!viewerReady} accessibilityRole="button" accessibilityLabel={t('plansScreen.a11y.resetZoom')} onPress={resetView}><Ionicons name="scan-outline" size={13} color={viewerReady ? C.text : C.textMuted} /></TouchableOpacity>
            <TouchableOpacity style={[s.ib, !viewerReady && s.ibOff]} disabled={!viewerReady} accessibilityRole="button" accessibilityLabel={t('plansScreen.a11y.zoomIn')} onPress={() => doZoom(1.3)}><Ionicons name="add" size={15} color={viewerReady ? C.text : C.textMuted} /></TouchableOpacity>
          </View>
          {canAnnotate && !placing && (
            <TouchableOpacity
              style={[s.modeBtn, mode === 'annotate' && s.modeBtnOn, !viewerReady && s.ibOff]}
              disabled={!viewerReady}
              onPress={() => { setMode(m => m === 'view' ? 'annotate' : 'view'); setShowPalette(false); setShowWidths(false); }}
            >
              <Ionicons name={mode === 'annotate' ? 'eye-outline' : 'pencil-outline'} size={13} color={mode === 'annotate' ? '#fff' : C.primary} />
              <Text style={[s.modeTxt, mode === 'annotate' && s.modeTxtOn]}>
                {mode === 'annotate' ? t('pdfPlanViewer.view') : t('pdfPlanViewer.annotate')}
              </Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Row 2: annotation tools (visible only in annotate mode) */}
        {mode === 'annotate' && viewerReady && (
          <View style={s.annBar}>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={s.toolScroll} style={{ flex: 1 }}>
              {TOOLS.map(toolDef => (
                <TouchableOpacity key={toolDef.id} style={[s.toolChip, tool === toolDef.id && s.toolChipOn]} onPress={() => { setTool(toolDef.id); setShowPalette(false); setShowWidths(false); }}>
                  <Ionicons name={toolDef.icon as any} size={14} color={tool === toolDef.id ? '#fff' : C.textSub} />
                  <Text style={[s.toolChipLbl, tool === toolDef.id && s.toolChipLblOn]}>{t(toolDef.labelKey)}</Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            <View style={s.annActions}>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('photoAnnotator.colorLabel') + " " + t(paletteAccessibilityKey(color))} style={s.colorBtn} onPress={() => { setShowPalette(v => !v); setShowWidths(false); }}>
                <View style={[s.colorDot, { backgroundColor: color }]} />
              </TouchableOpacity>
              <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('photoAnnotator.strokeLabel') + " " + t(strokeWidthAccessibilityKey(sw))} style={s.widthBtn} onPress={() => { setShowWidths(v => !v); setShowPalette(false); }}>
                <View style={[s.widthLine, { height: sw + 2, backgroundColor: color }]} />
              </TouchableOpacity>
              <View style={s.sep} />
              <TouchableOpacity style={[s.ib, !undos.length && s.ibOff]} accessibilityRole="button" accessibilityLabel={t('pdfPlanViewer.undo')} onPress={undo} disabled={!undos.length}>
                <Ionicons name="arrow-undo" size={13} color={!undos.length ? C.textMuted : C.text} />
              </TouchableOpacity>
              <TouchableOpacity style={[s.ib, !draws.length && s.ibOff]} accessibilityRole="button" accessibilityLabel={t('pdfPlanViewer.clearPage')} onPress={clearAll} disabled={!draws.length}>
                <Ionicons name="trash-outline" size={13} color={!draws.length ? C.textMuted : '#EF4444'} />
              </TouchableOpacity>
            </View>
          </View>
        )}
      </View>

      {showPalette && mode === 'annotate' && (
        <View style={s.palette}>
          {PALETTE.map(c => (
            <TouchableOpacity key={c} accessibilityRole="button" accessibilityLabel={t('photoAnnotator.colorLabel') + " " + t(paletteAccessibilityKey(c))} style={[s.palSwatch, { backgroundColor: c }, color === c && s.palSwatchOn]}
              onPress={() => { setColor(c); setShowPalette(false); }}>
              {color === c && <Ionicons name="checkmark" size={11} color={c === '#FFFFFF' ? '#000' : '#fff'} />}
            </TouchableOpacity>
          ))}
        </View>
      )}

      {showWidths && mode === 'annotate' && (
        <View style={s.widthPanel}>
          {WIDTHS.map(w => (
            <TouchableOpacity key={w} accessibilityRole="button" accessibilityLabel={t('photoAnnotator.strokeLabel') + " " + t(strokeWidthAccessibilityKey(w))} style={[s.widthRow, sw === w && s.widthRowOn]} onPress={() => { setSw(w); setShowWidths(false); }}>
              <View style={[s.widthSample, { height: w + 2, backgroundColor: color }]} />
            </TouchableOpacity>
          ))}
        </View>
      )}
    </View>
  );
});

const s = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#1A2742', position: 'relative' as any, overflow: 'hidden' as any },
  overlay: { ...StyleSheet.absoluteFillObject, alignItems: 'center', justifyContent: 'center', gap: 10, backgroundColor: '#1A2742', zIndex: 50 },
  overlayText: { fontSize: 12, color: C.textMuted, fontFamily: 'Inter_400Regular' },
  retryBtn: { minHeight: 44, minWidth: 120, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18, borderRadius: 10, borderWidth: 1, borderColor: '#FCA5A5', backgroundColor: '#FFFFFF' },
  retryTxt: { color: '#991B1B', fontSize: 13, fontFamily: 'Inter_700Bold' },
  barWrap: { backgroundColor: C.surface, borderTopWidth: 1, borderTopColor: C.border },
  barRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 4, paddingHorizontal: 8, paddingVertical: 5 },
  annBar: { flexDirection: 'row', alignItems: 'center', borderTopWidth: 1, borderTopColor: C.border, paddingVertical: 4, paddingLeft: 6, paddingRight: 6 },
  toolScroll: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingRight: 6 },
  toolChip: { justifyContent: 'center', minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 8, backgroundColor: C.surface2, borderWidth: 1, borderColor: C.border },
  toolChipOn: { backgroundColor: C.primary, borderColor: C.primary },
  toolChipLbl: { fontSize: 11, fontFamily: 'Inter_500Medium', color: C.textSub },
  toolChipLblOn: { color: '#fff' },
  annActions: { flexDirection: 'row', alignItems: 'center', gap: 3 },
  pageNav: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  pageLabel: { fontSize: 11, fontFamily: 'Inter_500Medium', color: C.textSub, paddingHorizontal: 3 },
  zoomRow: { flexDirection: 'row', alignItems: 'center', gap: 2 },
  ib: { width: 48, height: 48, borderRadius: 9, alignItems: 'center', justifyContent: 'center', backgroundColor: C.surface2 },
  ibOff: { opacity: 0.35 },
  modeBtn: { minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 9, paddingVertical: 5, borderRadius: 8, borderWidth: 1.5, borderColor: C.primary },
  modeBtnOn: { backgroundColor: C.primary },
  modeTxt: { fontSize: 11, fontFamily: 'Inter_600SemiBold', color: C.primary },
  modeTxtOn: { color: '#fff' },
  sep: { width: 1, height: 18, backgroundColor: C.border, marginHorizontal: 2 },
  colorBtn: { width: 48, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: C.surface2, borderWidth: 1, borderColor: C.border },
  colorDot: { width: 17, height: 17, borderRadius: 9, borderWidth: 1.5, borderColor: C.border },
  widthBtn: { width: 48, height: 48, borderRadius: 12, alignItems: 'center', justifyContent: 'center', backgroundColor: C.surface2, paddingHorizontal: 4, borderWidth: 1, borderColor: C.border },
  widthLine: { width: 18, borderRadius: 3 },
  palette: { position: 'absolute' as any, bottom: 64, left: 8, right: 8, flexWrap: 'wrap', flexDirection: 'row', gap: 6, backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 8, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.18, shadowRadius: 8, elevation: 8, zIndex: 100 },
  palSwatch: { width: 48, height: 48, borderRadius: 24, borderWidth: 2, borderColor: 'transparent', alignItems: 'center', justifyContent: 'center' },
  palSwatchOn: { borderColor: C.text },
  widthPanel: { position: 'absolute' as any, bottom: 64, left: 8, backgroundColor: C.surface, borderRadius: 12, borderWidth: 1, borderColor: C.border, padding: 6, gap: 4, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.15, shadowRadius: 8, elevation: 8, zIndex: 100, minWidth: 80 },
  widthRow: { justifyContent: 'center', minHeight: 48, paddingVertical: 8, paddingHorizontal: 10, borderRadius: 6, alignItems: 'center' },
  widthRowOn: { backgroundColor: C.primaryBg },
  widthSample: { width: 50, borderRadius: 3 },
});
