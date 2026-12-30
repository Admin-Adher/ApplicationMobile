'use client';
import ReportPicker from './ReportPicker';
import { downloadPlanReport } from '@/lib/web-plan-report-v3';
import type { Task as PageTask } from '../../../lib/copilot/contracts';
import { planChatContext } from '../../../lib/copilot/planChat';
import { DuplicateHint } from './copilot/Launcher';
import type { WebContext } from './copilot/model';
import { Assistance, PageAction, PageActions, ReservePreview, ScheduleReview } from './PageActions';
import actionStyles from './PageActions.module.css';
import { applySuggestion, currentFields, addConfirmedMarker } from './page-assistance';
import { localize, reportLanguage as normalizeReportLang, reportStatusLabel } from '../../../lib/reportPicker';
import { planNumberForReport, reserveReference, storedPlanNumber } from '../../lib/plan-numbers';
import { normalizePlanPercent, planPercent } from '../../../lib/planCoordinates';
import { projectMessageReactions } from '../../../lib/messageReactions';

import NextImage from 'next/image';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { createContext, Suspense, useCallback, useContext, useDeferredValue, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { User as SupabaseUser } from '@supabase/supabase-js';
import {
  WEB_LANGUAGES,
  createWebT,
  getBrowserLang,
  localeForLang,
  normalizeLang,
  translateWebStaticText,
  type SupportedLang,
  type WebTranslator,
} from '@/lib/i18n';
import { createAuthScopedLoadGuard } from '@/lib/auth-load-guard';
import { openWebPdf, webPdfClaim, webPdfPilot, type WebPdfAccess, type WebPdfClaim } from '@/lib/web-plan-media-v3';
import { createWorkspaceVisibleSync, lostVisibleRows } from '@/lib/workspace-visible-sync';
import { samePlanRows, watchPlanLists } from '@/lib/workspace-plan-refresh';
import { isVisibleReadDenied } from '../../../lib/visibleSync';
const planReaderV2 = process.env.NEXT_PUBLIC_PLAN_READER_V2 === '1';
import { publishWhenCurrent, createWorkspaceReadQueue, workspaceTablesForTab, sameWorkspaceAuthority } from '@/lib/progressive-workspace-load';
import { readWorkspacePages, workspaceReadDeadline } from '@/lib/workspace-pages';
import { boundedRead, readSupabase } from '@/lib/bounded-read';
import { webPhotoTarget, useWebReservePhoto } from '@/lib/use-reserve-photo-v3';
import type { PhotoTarget } from '../../../lib/reservePhotoAccessV3';
import { supabaseBrowser } from '@/lib/supabase-browser';
import { canTrackPdfPlan, progressRpc, type ProgressOperation } from '../../../lib/plan-progress/core';
import {prepareMepPhotoOperation,hasLocalMepPhotos} from '../../../lib/plan-progress/media-refs';
import {uploadMepWebPhoto} from '@/lib/mep-photos';
const PlanProgress = dynamic(() => import('@/components/PlanProgress'), { ssr: false, loading: () => <div className={styles.loadingBlock} role="status">Chargement de l’outil…</div> });
import { dmChannelIdByUserIds } from '../../../lib/directMessageId';
import {
  WEB_PDF_BATCH_CONCURRENCY,
  createWebPdfBatchPayloads,
  pdfApiErrorMessage,
  type WebPdfReportType,
} from '@/lib/pdf-report-batching';
import InspectionEntry from '../inspection/InspectionEntry';
import { BuildTrackAccess, BuildTrackAccessLoading } from './BuildTrackAccess';
import { useAuthenticatedWorkspaceSession } from './AuthenticatedWorkspaceSession';
import { WorkspaceChrome } from './WorkspaceChrome';
import { WorkspaceNavigationIcon, workspaceIcons } from './WorkspaceNavigationIcon';
import { WorkspaceLoadBoundary } from './WorkspaceLoadBoundary';
import { DashboardWebView, type DashboardIntent, type DashboardSource } from './dashboard/DashboardWebView';
import {
  WorkspaceBackButton,
  WorkspaceIcon,
  WorkspacePageHeader,
  WorkspaceSearch,
} from './plan-reserve-workspace/WorkspaceChrome';
import {
  buildPlanLibraryModel,
  buildReserveWorkspaceSummary,
  filterPlanLibraryGroups,
} from './plan-reserve-workspace/workspace-model';
import {
  orderCompactBuildingGroups,
  takeCompactBuildingBatch,
  toggleCompactBuildingKey,
  WEB_PLAN_MOBILE_BUILDING_BATCH_SIZE,
} from './plan-reserve-workspace/building-navigator';
import {
  buildReserveNavigatorModel,
  createReserveNavigatorState,
  showNextReserveBatch,
  showReserveNavigatorDetail,
  showReserveNavigatorList,
  syncReserveNavigatorScope,
} from './plan-reserve-workspace/reserve-navigator';
import {
  buildPlanReserveNavigatorModel,
  createPlanReserveNavigatorState,
  getPlanReserveMarkerTextColor,
  showNextPlanReserveBatch,
  syncPlanReserveNavigatorScope,
} from './plan-reserve-workspace/plan-reserve-navigator';
import {
  calculatePdfFitScale,
  resolvePlanCanvasTapIntent,
  shouldRefitPdfOnResize,
  type PdfZoomMode,
} from './plan-reserve-workspace/plan-interaction';
import {
  createDedicatedPdfLoadingTask,
  loadPdfJs,
  warmPdfJsWhenIdle,
} from './plan-reserve-workspace/pdfjs-client';
import { useResponsiveWorkspaceNavigation, useMediaQuery } from './plan-reserve-workspace/useResponsiveWorkspace';
import { PlanStudio, type StudioSelection } from './plan-reserve-workspace/PlanStudio';
import { afterVisiblePaint, planTimingEnabled, readTimingPdf, startPlanTiming, type PlanTiming } from './plan-reserve-workspace/plan-timing';
import { PlanTimingLine } from './plan-reserve-workspace/PlanTimingLine';
import { companionSheets, type StudioMode } from './plan-reserve-workspace/studio-model';
import studioUi from './plan-reserve-workspace/PlanStudio.module.css';
import { foregroundRead, pendingForegroundRead } from '../../lib/plan-read-priority';
import { useCloudflareSheet } from './plan-reserve-workspace/useCloudflareSheet';
import { startVolumeRead } from './plan-reserve-workspace/useVolumeSource';
import { keepSplitChoice } from './plan-reserve-workspace/volume-launch';
import { PlanSwitcher } from './plan-reserve-workspace/PlanSwitcher';
import planSwitcherStyles from './plan-reserve-workspace/PlanSwitcher.module.css';
import { usePrivateMediaAccess, useVisiblePrivateMedia } from './plan-reserve-workspace/usePrivateMedia';
import { hrefWithReserveId, reserveIdFromHref } from './plan-reserve-workspace/reserve-deep-link';
import {
  clearPlanPreviewsForUser,
  rasterizePlanPreview,
  readPlanPreview,
  writePlanPreview,
  type PlanPreviewRecord,
} from './plan-reserve-workspace/plan-preview-cache';
import {
  PLAN_DRAWING_TOOLS,
  beginPlanDrawing,
  canRedoPlanDrawing,
  canUndoPlanDrawing,
  clearPlanDrawings,
  commitPlanDrawing,
  createPlanAnnotationSession,
  deletePlanDrawing,
  deletePlanDrawingsForPage,
  filterPlanDrawingsByPage,
  redoPlanDrawing,
  sanitizePlanDrawings,
  selectPlanDrawing,
  undoPlanDrawing,
  type PlanAnnotationSession,
  type PlanDrawing,
  type PlanDrawingTool,
} from '../../../lib/plan-annotations/model';
import { getCanonicalPlanAnnotationSignature } from '../../../lib/plan-annotations/pending-snapshots';
import { planAnnotationDelta, projectPlanAnnotations, projectReserveComments, projectTerrainChanges, projectPendingRowPatches, terrainActionLabels, type PlanAnnotationDelta, type ReserveCommentChange, type WebTerrainChange } from '@/lib/web-terrain-edits';
import { visitSignatureHasInk, visitSignatureImageSource } from '@/lib/visit-signature';
import type { Comment } from '../../../constants/types';
import { renderPlanAnnotationsToCanvas } from '../../../lib/plan-annotations/canvas-renderer';
import {
  buildReservePhotoIndex,
  planReservePhotoRowReconciliation,
} from '../../../lib/reservePhotoIntegrity';
import {
  PlanAnnotationRasterizationError,
  renderPlanImageWithAnnotationsToDataUrl,
} from '../../../lib/plan-annotations/image-rasterizer';
import {
  isRegistryBackedRef,
  resolvePrivateMediaRefs,
  retryPrivateMedia,
  resetPrivateMedia,
  refreshPrivateMediaSession,
  uploadRegisteredWebFile,
} from '@/lib/private-media-client';
import { RESERVE_STATUS_LABELS, RESERVE_PRIORITY_LABELS } from '@/lib/reserveLabels';
import { uploadInventoryPhoto } from './inventory-workspace/inventory-operations';
import type { InventoryProductRow } from './inventory-workspace/inventory-model';
import { type IncidentSource, type IncidentSummary } from './incidents-workspace/incidents-workspace-model';
import { useWebAlertReads } from './useWebAlertReads';
import { buildWorkspaceAlerts } from '../../../lib/workspaceAlerts';
import { toNotificationPreferences } from '../../../lib/notificationPreferences';
import { normalizeIncidentStatus } from './incidents-workspace/incidents-workspace-model';
import type { ChannelDraft } from './messages-workspace/ChannelEditor';
import { canEditOpr, canSignOprDirectly } from './opr-workspace/opr-workspace-model';
import { buildWebOprPrint, type OprPrintKind } from './opr-workspace/opr-print';
import type { OprSummary } from './opr-workspace/opr-workspace-model';
import { getPdfCompanyPalette, renderPdfCompanyLabel } from '../../../lib/pdfCompanyColors';
import { fieldDateInput, fieldTables, fieldUpdate, fieldWriteApplied, fieldWrites, projectFieldRows, sameFieldValue, type FieldTable, type FieldWrite } from '@/lib/web-field-writes';
import { useWebAttendanceSettings } from './useWebAttendanceSettings';
import TextAssistControls from './TextAssistControls';
import { TEXT_LANG_OPTIONS, defaultTextLang, requestWebTranslation, type TextLang } from '@/lib/text-assist-client';
import { stopBrowserPush } from '@/lib/browser-push-client';
import { clearWorkspaceSnapshot, readWorkspaceSnapshot, warmOfflineWorkspace, writeWorkspaceSnapshot } from '@/lib/web-workspace-cache';
import type { LotDraft, LotRow } from './LotsWorkspace';
import { STANDARD_LOTS } from '../../../constants/standardLots';
import type { ChantierBuilding, MeetingReport } from '../../../constants/types';
import { matchesSearchText, normalizeSearchText } from '../../../lib/searchText';
import {
  mergeMessageReadState,
  type MessageSendInput,
  type MessageLinkedItem,
  type MessageAction,
  type MessageChannelRecord,
  type MessageRecord,
  type MessageHistoryCursor,
  messageHistoryFilter,
  MESSAGE_HISTORY_PAGE_SIZE,
} from './messages-workspace/messages-model';
import workspaceStyles from './plan-reserve-workspace/PlanReserveWorkspace.module.css';
import styles from './web.module.css';
import { useWebOutbox } from '@/lib/use-web-outbox';
import { assignedLiftMatches, canWritePlanComment, holdLegacyPlanWrite, planCommentMatches, planCreateFields, planEditFields, planStatusEnabled,
  webPlanWriteScope, queueWebPlanWrite, sendWebPlanStatus } from '@/lib/web-plan-status';
import { reserveDuplicatePayload } from '@/lib/reserve-duplicate';
import { reserveBatchOperation, type ReserveBatchChange } from '@/lib/reserve-batch';
import { DEFAULT_RESERVE_LIST_FILTERS, matchesReserveListFilters, reserveLotLabel, reserveLotSearchText, selectedReserveRows, sortReserveList, type ReserveListFilters, type ReserveListSort } from '@/lib/reserve-list-model';
import { companyActiveTasks, companyOpenReserves, filterTeams, type TeamsSort } from '@/lib/teams-list-model';
import { createRefreshMergeGuard } from '@/lib/refresh-merge-guard';
import { withPdfPagination } from '../../../lib/pdfPagination';
import { canDiscardFieldOperation, canDiscardReserveChange, isReserveEditConflict, isWebNetworkFailure, legacyPlanBatch, ReserveEditConflict, saveWebOperation, saveWebOperations, type WebQueuedOperation } from '@/lib/web-outbox';
import {
  recoverReserveDraft, reserveEditPatch, reserveGalleryChanged,
  type ReserveDraft, type WebPhotoAnnotation, type WebPhotoAnnotationPoint, type WebPhotoAnnotationTool, type WebPhotoDraft,
} from '@/lib/reserve-edit-draft';

function WorkspaceModuleLoading() {
  return <p role="status" className={styles.empty}>Chargement de l’outil…</p>;
}

// Keep the workspace state and mutation handlers here; load each tool's UI only
// when its existing tab renders, just like meeting reports already do.
const ContextAction = dynamic(() => import('./copilot/Copilot'), { ssr: false, loading: WorkspaceModuleLoading });
const InventoryWorkspace = dynamic(() => import('./inventory-workspace/InventoryWorkspace'), { loading: WorkspaceModuleLoading });
const ChantiersWorkspace = dynamic(() => import('./chantiers-workspace/ChantiersWorkspace'), { loading: WorkspaceModuleLoading });
const IncidentsWorkspace = dynamic(() => import('./incidents-workspace/IncidentsWorkspace'), { loading: WorkspaceModuleLoading });
const JournalWorkspace = dynamic(() => import('./journal-workspace/JournalWorkspace'), { loading: WorkspaceModuleLoading });
const MessagesWorkspace = dynamic(() => import('./messages-workspace/MessagesWorkspace'), { loading: WorkspaceModuleLoading });
const OprWorkspace = dynamic(() => import('./opr-workspace/OprWorkspace'), { loading: WorkspaceModuleLoading });
const PortalWorkspace = dynamic(() => import('./PortalWorkspace'), { loading: WorkspaceModuleLoading });
const OrganizationWebhookSettings = dynamic(() => import('./OrganizationWebhookSettings'), { loading: WorkspaceModuleLoading });
const BrowserPushSettings = dynamic(() => import('./BrowserPushSettings'), { loading: WorkspaceModuleLoading });
const SubscriptionOverview = dynamic(() => import('./SubscriptionOverview'), { loading: WorkspaceModuleLoading });
const LotsWorkspace = dynamic(() => import('./LotsWorkspace'), { loading: WorkspaceModuleLoading });
const PointageWorkspace = dynamic(() => import('./pointage-workspace/PointageWorkspace'), { loading: WorkspaceModuleLoading });
const PlanningWorkspace = dynamic(() => import('./planning-workspace/PlanningWorkspace'), { loading: WorkspaceModuleLoading });
const WebDxfPlan = dynamic(() => import('./plan-reserve-workspace/WebDxfPlan'), { loading: WorkspaceModuleLoading });
const MeetingsWorkspace = dynamic(() => import('./MeetingsWorkspace'), { loading: WorkspaceModuleLoading });

type Role = 'super_admin' | 'admin' | 'conducteur' | 'chef_equipe' | 'magasinier' | 'sous_traitant' | 'observateur' | string;

type Profile = {
  id: string;
  name: string;
  email: string;
  role: Role;
  role_label?: string | null;
  membership_status?: string | null;
  organization_id?: string | null;
  company_id?: string | null;
  preferred_language?: SupportedLang | null;
  last_read_by_channel?: Record<string, string> | null;
  pinned_channels?: string[];
  permissions_override?: PermissionsOverride | null;
  permissionsOverride?: PermissionsOverride | null;
};

type WebPermissions = {
  canCreate: boolean;
  canEdit: boolean;
  canEditOwn: boolean;
  canDelete: boolean;
  canExport: boolean;
  canManageTeams: boolean;
  canViewTeams: boolean;
  canUpdateAttendance: boolean;
  canMovePins: boolean;
  canEditChantier: boolean;
  canViewInventory: boolean;
  canRecordInventory: boolean;
  canManageInventoryProducts: boolean;
  canAdjustInventory: boolean;
  canExportInventory: boolean;
};

type PermissionsOverride = Partial<WebPermissions>;

const WEB_ROLE_PERMISSIONS: Record<string, WebPermissions> = {
  super_admin:   { canCreate: true,  canEdit: true,  canEditOwn: true,  canDelete: true,  canExport: true,  canManageTeams: true,  canViewTeams: true,  canUpdateAttendance: true,  canMovePins: true,  canEditChantier: true,  canViewInventory: true,  canRecordInventory: true,  canManageInventoryProducts: true,  canAdjustInventory: true,  canExportInventory: true  },
  admin:         { canCreate: true,  canEdit: true,  canEditOwn: true,  canDelete: true,  canExport: true,  canManageTeams: true,  canViewTeams: true,  canUpdateAttendance: true,  canMovePins: true,  canEditChantier: true,  canViewInventory: true,  canRecordInventory: true,  canManageInventoryProducts: true,  canAdjustInventory: true,  canExportInventory: true  },
  conducteur:    { canCreate: true,  canEdit: true,  canEditOwn: true,  canDelete: false, canExport: true,  canManageTeams: true,  canViewTeams: true,  canUpdateAttendance: true,  canMovePins: true,  canEditChantier: true,  canViewInventory: true,  canRecordInventory: true,  canManageInventoryProducts: false, canAdjustInventory: false, canExportInventory: true  },
  chef_equipe:   { canCreate: true,  canEdit: true,  canEditOwn: true,  canDelete: false, canExport: false, canManageTeams: false, canViewTeams: true,  canUpdateAttendance: true,  canMovePins: true,  canEditChantier: false, canViewInventory: true,  canRecordInventory: true,  canManageInventoryProducts: false, canAdjustInventory: false, canExportInventory: false },
  magasinier:    { canCreate: false, canEdit: false, canEditOwn: false, canDelete: false, canExport: false, canManageTeams: false, canViewTeams: false, canUpdateAttendance: false, canMovePins: false, canEditChantier: false, canViewInventory: true,  canRecordInventory: true,  canManageInventoryProducts: true,  canAdjustInventory: false, canExportInventory: true  },
  observateur:   { canCreate: false, canEdit: false, canEditOwn: false, canDelete: false, canExport: true,  canManageTeams: false, canViewTeams: true,  canUpdateAttendance: false, canMovePins: false, canEditChantier: false, canViewInventory: true,  canRecordInventory: false, canManageInventoryProducts: false, canAdjustInventory: false, canExportInventory: true  },
  sous_traitant: { canCreate: false, canEdit: false, canEditOwn: true,  canDelete: false, canExport: false, canManageTeams: false, canViewTeams: false, canUpdateAttendance: false, canMovePins: false, canEditChantier: false, canViewInventory: false, canRecordInventory: false, canManageInventoryProducts: false, canAdjustInventory: false, canExportInventory: false },
};

const WEB_PERMISSION_DEFS: { key: keyof WebPermissions; label: string; description: string; inventory: boolean }[] = [
  { key: 'canViewInventory', label: 'Consulter le stock', description: 'Produits, alertes et historique des mouvements', inventory: true },
  { key: 'canRecordInventory', label: 'Enregistrer entrées et sorties', description: 'Créer les références pendant une entrée', inventory: true },
  { key: 'canManageInventoryProducts', label: 'Gérer les fiches produits', description: 'Références, photos, emplacements et stocks minimums', inventory: true },
  { key: 'canExportInventory', label: 'Exporter le stock', description: 'Exports Excel, Word, CSV et PDF', inventory: true },
  { key: 'canAdjustInventory', label: 'Autoriser le stock négatif', description: 'Exception sensible, désactivée par défaut pour le magasinier', inventory: true },
  { key: 'canCreate', label: 'Créer des réserves', description: 'Ajouter de nouvelles réserves sur les plans', inventory: false },
  { key: 'canEdit', label: 'Modifier toutes les réserves', description: "Éditer les réserves de l'organisation", inventory: false },
  { key: 'canEditOwn', label: 'Modifier ses réserves', description: 'Éditer uniquement ses propres réserves', inventory: false },
  { key: 'canDelete', label: 'Mettre en corbeille', description: 'Retirer des réserves actives', inventory: false },
  { key: 'canExport', label: 'Exporter les données BuildTrack', description: 'Rapports et exports hors stock', inventory: false },
  { key: 'canManageTeams', label: 'Gérer les équipes', description: 'Administration des équipes chantier', inventory: false },
  { key: 'canViewTeams', label: 'Voir les équipes', description: 'Consulter les équipes et leurs membres', inventory: false },
  { key: 'canUpdateAttendance', label: 'Gérer les présences', description: 'Pointage et présence terrain', inventory: false },
  { key: 'canMovePins', label: 'Déplacer les pins', description: 'Repositionner les épingles sur les plans', inventory: false },
  { key: 'canEditChantier', label: 'Modifier les chantiers', description: 'Informations générales du chantier', inventory: false },
];

function cyclePermissionOverride(current: boolean | undefined): boolean | undefined {
  if (current === undefined) return true;
  if (current === true) return false;
  return undefined;
}

type Organization = {
  id: string;
  name?: string | null;
  slug?: string | null;
  created_at?: string | null;
};

type WebState = {
  chantiers: any[];
  reserves: any[];
  deletedReserves: any[];
  sitePlans: any[];
  companies: any[];
  organizations: Organization[];
  visites: any[];
  messages: any[];
  channels: any[];
  profiles: Profile[];
  lots: any[];
  tasks: any[];
  incidents: any[];
  documents: any[];
  photos: any[];
  oprs: any[];
  timeEntries: any[];
  regulatoryDocs: any[];
  notificationPreferences: any[];
  journalEntries: any[];
  checklists: any[];
  inventoryProducts: any[];
  inventoryMovements: any[];
};

type StorageUsageGuardrail = {
  status?: 'ok' | 'warning' | 'critical' | string;
  total_mb?: number;
  warning_mb?: number;
  critical_mb?: number;
  object_count?: number;
};

type UploadedReservePhoto = { url: string; takenAt: string };

type ReservePinDraft = {
  planId?: string;
  x: number;
  y: number;
};

type PlanPin = {
  reserve: any;
  number: number | '…';
  x: number;
  y: number;
  color: string;
  textColor: string;
};

type PinPlacementPreview = {
  id: string;
  planId: string;
  x: number;
  y: number;
  label: string;
};

type PinMoveResult = Promise<boolean | void> | boolean | void;

type VisitDraft = {
  title: string;
  chantierId: string;
  date: string;
  startTime: string;
  endTime: string;
  conducteur: string;
  status: 'planned' | 'in_progress' | 'completed';
  visitType: 'controle' | 'opr' | 'securite' | 'reception' | 'synthese' | 'autre';
  building: string;
  level: string;
  zone: string;
  defaultPlanId: string;
  visitedLocations: Array<{
    buildingId?: string;
    buildingName: string;
    defaultPlanId?: string;
  }>;
  reserveDeadlineDate: string;
  notes: string;
  checklistItems: Array<{ id: string; label: string; checked: boolean }>;
  companyIds: string[];
  participants: Array<{ id: string; name: string; role?: string; company?: string; companyId?: string; profileId?: string; email?: string }>;
  tags: string[];
  recurrence: 'none' | 'weekly' | 'bimonthly';
  coverPhoto: WebPhotoDraft | null;
};

const EMPTY_DATA: WebState = {
  chantiers: [],
  reserves: [],
  deletedReserves: [],
  sitePlans: [],
  companies: [],
  organizations: [],
  visites: [],
  messages: [],
  channels: [],
  profiles: [],
  lots: [],
  tasks: [],
  incidents: [],
  documents: [],
  photos: [],
  oprs: [],
  timeEntries: [],
  regulatoryDocs: [],
  notificationPreferences: [],
  journalEntries: [],
  checklists: [],
  inventoryProducts: [],
  inventoryMovements: [],
};

const WEB_LANGUAGE_PREFERENCE_KEY = 'buildtrack-web-language-preference-v1';
const WEB_LANGUAGE_LEGACY_KEY = 'buildtrack-web-language';
const WEB_LAST_TAB_KEY = 'buildtrack-web-last-tab-v1';
const WEB_EXPORT_LANGUAGE_KEY = 'buildtrack-export-language-v1';
const WEB_RECENT_BUILDINGS_KEY = 'buildtrack-web-recent-buildings-v1';
const WEB_RESERVE_HISTORY_STATE = '__buildtrackReserveDetail';
const WEB_PORTAL_RESERVE_STATE = '__buildtrackPortalReserve';
const PHOTO_ANNOTATION_COLORS = ['#EF4444', '#F59E0B', '#3B82F6', '#10B981', '#8B5CF6', '#FFFFFF', '#111827'];
const PHOTO_ANNOTATION_STROKES = [2, 8, 18];

const TABS = [
  { id: 'dashboard', label: 'Dashboard' },
  { id: 'inventory', label: 'Stock' },
  { id: 'chantiers', label: 'Chantiers' },
  { id: 'plans', label: 'Plans' },
  { id: 'reserves', label: 'Réserves' },
  { id: 'messages', label: 'Messages' },
  { id: 'notifications', label: 'Notifications' },
  { id: 'terrain', label: 'Terrain' },
  { id: 'journal', label: 'Journal' },
  { id: 'pointage', label: 'Pointage' },
  { id: 'analytics', label: 'Analytics' },
  { id: 'documents', label: 'Documents' },
  { id: 'checklists', label: 'Checklists' },
  { id: 'reglementaire', label: 'Réglementaire' },
  { id: 'search', label: 'Recherche' },
  { id: 'incidents', label: 'Incidents' },
  { id: 'opr', label: 'OPR' },
  { id: 'visites', label: 'Visites' },
  { id: 'planning', label: 'Planning' },
  { id: 'media', label: 'Médias' },
  { id: 'rapports', label: 'Rapports' },
  { id: 'meetings', label: 'Réunions' },
  { id: 'equipes', label: 'Équipes' },
  { id: 'settings', label: 'Paramètres' },
  { id: 'admin', label: 'Administration' },
] as const;

type TabId = typeof TABS[number]['id'];
type SearchResultTab = 'documents' | 'incidents' | 'visites' | 'planning' | 'reglementaire' | 'plans';
type NavigationTab = keyof typeof workspaceIcons;

const NAV_GROUPS: { label: string; items: TabId[] }[] = [
  { label: 'Navigation', items: ['dashboard', 'plans', 'reserves', 'messages', 'terrain'] },
];

type WebI18nValue = {
  lang: SupportedLang;
  languagePreference: WebLanguagePreference;
  deviceLanguage: SupportedLang;
  locale: string;
  t: WebTranslator;
  setLang: (lang: SupportedLang) => void | Promise<void>;
  setLanguagePreference: (preference: WebLanguagePreference) => void | Promise<void>;
};

type WebLanguagePreference = 'auto' | SupportedLang;

const defaultWebT = createWebT('fr');

const WebI18nContext = createContext<WebI18nValue>({
  lang: 'fr',
  languagePreference: 'auto',
  deviceLanguage: 'fr',
  locale: localeForLang('fr'),
  t: defaultWebT,
  setLang: () => undefined,
  setLanguagePreference: () => undefined,
});

function useWebI18n() {
  return useContext(WebI18nContext);
}

const TAB_LABEL_FALLBACK: Partial<Record<string, string>> = {
  dashboard: 'Aujourd’hui',
  admin: 'Pilotage',
  inventory: 'Stock',
  chantiers: 'Chantiers',
  journal: 'Journal',
  pointage: 'Pointage',
  analytics: 'Analytics',
  documents: 'Documents',
  checklists: 'Checklists',
  reglementaire: 'Réglementaire',
  search: 'Recherche',
};

function tabLabel(tabId: TabId, t: WebTranslator, role?: string | null) {
  if (tabId === 'dashboard') return t('nav.today');
  if (tabId === 'admin') return role === 'super_admin' ? t('nav.clients') : t('nav.pilotage');
  const key = `nav.${tabId}`;
  const translated = t(key);
  return translated === key ? TAB_LABEL_FALLBACK[tabId] ?? translated : translated;
}

function workspaceRoleLabel(profile: Profile | null, t: WebTranslator) {
  const key = profile?.role ? `role.${profile.role}` : '';
  if (key) {
    const translated = t(key);
    if (translated !== key) return translated;
  }
  return profile?.role_label ?? profile?.role ?? t('common.user');
}

function failedTableList(t: WebTranslator, tables: string[]) {
  return tables.map(table => {
    const key = `sync.table.${table}`;
    const translated = t(key);
    return translated === key ? table.replaceAll('_', ' ') : translated;
  }).join(', ');
}

function readStoredWebLanguagePreference(): { preference: WebLanguagePreference; hasStored: boolean } {
  if (typeof window === 'undefined') return { preference: 'auto', hasStored: false };
  const stored = window.localStorage.getItem(WEB_LANGUAGE_PREFERENCE_KEY);
  if (stored === 'auto' || stored === 'fr' || stored === 'en' || stored === 'es') {
    return { preference: stored, hasStored: true };
  }
  const legacy = window.localStorage.getItem(WEB_LANGUAGE_LEGACY_KEY);
  if (legacy === 'fr' || legacy === 'en' || legacy === 'es') {
    return { preference: legacy, hasStored: true };
  }
  return { preference: 'auto', hasStored: false };
}

function resolveWebLanguagePreference(preference: WebLanguagePreference, profileLanguage?: SupportedLang | null, deviceLanguage: SupportedLang = getBrowserLang()) {
  if (preference !== 'auto') return preference;
  return profileLanguage ?? deviceLanguage;
}

function storeWebLanguagePreference(preference: WebLanguagePreference, effectiveLanguage: SupportedLang) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(WEB_LANGUAGE_PREFERENCE_KEY, preference);
  window.localStorage.setItem(WEB_LANGUAGE_LEGACY_KEY, effectiveLanguage);
}

const STATIC_I18N_ATTRIBUTES = ['placeholder', 'aria-label', 'title', 'alt'] as const;

function WebStaticI18nBridge() {
  const { lang } = useWebI18n();
  const textSourcesRef = useRef<WeakMap<Text, string>>(new WeakMap());

  const translateTextNode = useCallback((node: Text) => {
    const parent = node.parentElement;
    if (!parent || parent.closest('script, style, noscript, textarea, code, pre, [data-bt-i18n-skip="true"]')) return;
    const current = node.nodeValue ?? '';
    if (!/[A-Za-zÀ-ÿ]/.test(current)) return;
    const sources = textSourcesRef.current;
    const previousSource = sources.get(node);
    const previousTranslation = previousSource ? translateWebStaticText(previousSource, lang) : null;
    const source = previousSource && current === previousTranslation ? previousSource : current;
    sources.set(node, source);
    const next = translateWebStaticText(source, lang);
    if (node.nodeValue !== next) node.nodeValue = next;
  }, [lang]);

  const translateElementAttributes = useCallback((element: Element) => {
    if (!(element instanceof HTMLElement)) return;
    if (element.closest('[data-bt-i18n-skip="true"]')) return;
    for (const attr of STATIC_I18N_ATTRIBUTES) {
      const current = element.getAttribute(attr);
      if (!current || !/[A-Za-zÀ-ÿ]/.test(current)) continue;
      const sourceAttr = `data-bt-i18n-${attr}`;
      const previousSource = element.getAttribute(sourceAttr);
      const previousTranslation = previousSource ? translateWebStaticText(previousSource, lang) : null;
      const source = previousSource && current === previousTranslation ? previousSource : current;
      if (previousSource !== source) element.setAttribute(sourceAttr, source);
      const next = translateWebStaticText(source, lang);
      if (current !== next) element.setAttribute(attr, next);
    }
  }, [lang]);

  const translateTree = useCallback((root: Node) => {
    if (root.nodeType === Node.TEXT_NODE) {
      translateTextNode(root as Text);
      return;
    }
    if (root.nodeType !== Node.ELEMENT_NODE && root.nodeType !== Node.DOCUMENT_NODE && root.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) {
      return;
    }

    const elementRoot = root.nodeType === Node.ELEMENT_NODE ? root as Element : null;
    if (elementRoot) translateElementAttributes(elementRoot);

    const parent = root as ParentNode;
    if ('querySelectorAll' in parent) {
      parent.querySelectorAll('*').forEach(translateElementAttributes);
    }

    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let current = walker.nextNode();
    while (current) {
      translateTextNode(current as Text);
      current = walker.nextNode();
    }
  }, [translateElementAttributes, translateTextNode]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const originalConfirm = window.confirm;
    const originalAlert = window.alert;
    const wrappedConfirm: typeof window.confirm = (message?: string) =>
      originalConfirm.call(window, translateWebStaticText(String(message ?? ''), lang));
    const wrappedAlert: typeof window.alert = (message?: any) =>
      originalAlert.call(window, typeof message === 'string' ? translateWebStaticText(message, lang) : message);

    window.confirm = wrappedConfirm;
    window.alert = wrappedAlert;

    return () => {
      if (window.confirm === wrappedConfirm) window.confirm = originalConfirm;
      if (window.alert === wrappedAlert) window.alert = originalAlert;
    };
  }, [lang]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.lang = lang;
    const root = document.body;
    translateTree(root);
    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.type === 'characterData') {
          translateTextNode(record.target as Text);
        } else if (record.type === 'attributes') {
          translateElementAttributes(record.target as Element);
        } else {
          record.addedNodes.forEach(translateTree);
        }
      }
    });
    observer.observe(root, {
      attributes: true,
      attributeFilter: [...STATIC_I18N_ATTRIBUTES],
      childList: true,
      characterData: true,
      subtree: true,
    });
    return () => observer.disconnect();
  }, [lang, translateElementAttributes, translateTextNode, translateTree]);

  return null;
}

const TERRAIN_CHILD_TABS = new Set<TabId>([
  'notifications',
  'chantiers',
  'journal',
  'pointage',
  'analytics',
  'documents',
  'checklists',
  'reglementaire',
  'search',
  'visites',
  'planning',
  'incidents',
  'opr',
  'messages',
  'inventory',
  'media',
  'rapports',
  'equipes',
  'settings',
]);

// Source unique des libellés/couleurs de statut : lib/reserveLabels.ts
// (partagée avec les PDF, emails et la page publique réserve).
const STATUS_LABELS: Record<string, string> = RESERVE_STATUS_LABELS;

const PRIORITY_LABELS: Record<string, string> = RESERVE_PRIORITY_LABELS;

const STATUS_OPTIONS = Object.entries(STATUS_LABELS);
const RESERVE_FILTER_OPTIONS = [
  { key: 'all', label: 'Tous' },
  ...STATUS_OPTIONS.map(([key, label]) => ({ key, label })),
  { key: 'overdue', label: 'En retard' },
  { key: 'due_soon', label: 'Échéance proche' },
  { key: 'ack_missing', label: 'AR manquants' },
  { key: 'ack_received', label: 'AR reçus' },
  { key: 'archived', label: 'Archivées' },
  { key: 'deleted', label: 'Corbeille' },
] as const;

const PLAN_RESERVE_WORKSPACE_COPY: Record<SupportedLang, {
  reserves: {
    description: string;
    visible: string;
    active: string;
    overdue: string;
    verification: string;
    create: string;
    export: string;
    assistant: string;
    back: string;
  };
  plans: {
    eyebrow: string;
    title: string;
    description: string;
    plans: string;
    buildings: string;
    pins: string;
    newPlan: string;
    actions: string;
    hideList: string;
    showList: string;
    placePin: string;
    pinActive: string;
    placeHint: string;
    createReserve: string;
    progress: string;
    back: string;
  };
}> = {
  fr: {
    reserves: {
      description: 'Priorisez, localisez et levez chaque observation depuis une vue de travail unique.',
      visible: 'Affichées',
      active: 'Actives',
      overdue: 'En retard',
      verification: 'Validation',
      create: 'Nouvelle réserve',
      export: 'Exporter',
      assistant: 'Assistant',
      back: 'Retour aux réserves',
    },
    plans: {
      eyebrow: "Documents d'exécution",
      title: 'Plans du chantier',
      description: 'Retrouvez un plan, inspectez ses réserves et intervenez directement au bon emplacement.',
      plans: 'Plans',
      buildings: 'Bâtiments',
      pins: 'Épingles',
      newPlan: 'Nouveau plan',
      actions: 'Actions',
      hideList: 'Masquer la liste',
      showList: 'Afficher la liste',
      placePin: 'Placer',
      pinActive: 'Placement actif',
      placeHint: 'Cliquez sur le plan pour créer une réserve. Cliquez à nouveau sur Placement actif pour annuler.',
      createReserve: 'Créer une réserve',
      progress: 'Suivre les travaux',
      back: 'Retour à la bibliothèque',
    },
  },
  en: {
    reserves: {
      description: 'Prioritize, locate and close every snag from one focused workspace.',
      visible: 'Shown',
      active: 'Active',
      overdue: 'Overdue',
      verification: 'Review',
      create: 'New snag',
      export: 'Export',
      assistant: 'Assistant',
      back: 'Back to snags',
    },
    plans: {
      eyebrow: 'Construction documents',
      title: 'Project plans',
      description: 'Find a plan, inspect its snags and act directly at the right location.',
      plans: 'Plans',
      buildings: 'Buildings',
      pins: 'Pins',
      newPlan: 'New plan',
      actions: 'Actions',
      hideList: 'Hide plan list',
      showList: 'Show plan list',
      placePin: 'Place pin',
      pinActive: 'Placing pin',
      placeHint: 'Click the plan to create an issue. Click Placing pin again to cancel.',
      createReserve: 'Create issue',
      progress: 'Progress',
      back: 'Back to the library',
    },
  },
  es: {
    reserves: {
      description: 'Priorice, ubique y cierre cada reserva desde un único espacio de trabajo.',
      visible: 'Mostradas',
      active: 'Activas',
      overdue: 'Con retraso',
      verification: 'Validación',
      create: 'Nueva reserva',
      export: 'Exportar',
      assistant: 'Asistente',
      back: 'Volver a las reservas',
    },
    plans: {
      eyebrow: 'Documentos de ejecución',
      title: 'Planos de la obra',
      description: 'Encuentre un plano, revise sus reservas y actúe directamente en la ubicación correcta.',
      plans: 'Planos',
      buildings: 'Edificios',
      pins: 'Pines',
      newPlan: 'Nuevo plano',
      actions: 'Acciones',
      hideList: 'Ocultar lista',
      showList: 'Mostrar lista',
      placePin: 'Ubicar',
      pinActive: 'Ubicación activa',
      placeHint: 'Pulsa en el plano para crear una reserva. Pulsa de nuevo en Ubicación activa para cancelar.',
      createReserve: 'Crear reserva',
      progress: 'Avance',
      back: 'Volver a la biblioteca',
    },
  },
};

const ROLE_LABELS: Record<string, string> = {
  super_admin: 'Super administrateur',
  admin: 'Administrateur',
  conducteur: 'Conducteur de travaux',
  chef_equipe: "Chef d'équipe",
  magasinier: 'Magasinier',
  sous_traitant: 'Sous-traitant',
  observateur: 'Observateur',
};

const VISIT_TYPE_LABELS: Record<VisitDraft['visitType'], string> = {
  controle: 'Contrôle',
  opr: 'OPR',
  securite: 'Sécurité',
  reception: 'Réception',
  synthese: 'Synthèse',
  autre: 'Autre',
};

const VISIT_STATUS_LABELS: Record<VisitDraft['status'], string> = {
  planned: 'Planifiée',
  in_progress: 'En cours',
  completed: 'Terminée',
};

const VISIT_CHECKLIST_TEMPLATES: Record<VisitDraft['visitType'], string[]> = {
  controle: ['Avancement des travaux', 'Matériaux et stockages', 'Coordination entreprises', 'Réserves précédentes', 'Sécurité et propreté'],
  opr: ['Nettoyage final', 'Essais techniques', 'Finitions', 'Plans d’exécution', 'DOE / documents'],
  securite: ['EPI', 'Signalisation', 'Propreté chantier', 'Installations électriques provisoires', 'Accès et circulations'],
  reception: ['Nettoyage', 'Mise en service', 'Essais fonctionnels', 'Plans d’exécution', 'Notices et DOE'],
  synthese: ['Participants', 'Avancement', 'Points bloquants', 'Planning', 'Questions diverses'],
  autre: ['État constaté', 'Actions à mener', 'Prochaine étape'],
};

const VISIT_TYPE_OPTIONS: Array<{ value: VisitDraft['visitType']; label: string; icon: string; color: string }> = [
  { value: 'controle', label: 'Contrôle', icon: '☑', color: '#6366f1' },
  { value: 'opr', label: 'OPR', icon: '▤', color: '#f59e0b' },
  { value: 'securite', label: 'Sécurité', icon: '◇', color: '#ef4444' },
  { value: 'reception', label: 'Réception', icon: '✓', color: '#10b981' },
  { value: 'synthese', label: 'Synthèse', icon: '◎', color: '#3b82f6' },
  { value: 'autre', label: 'Autre', icon: '…', color: '#64748b' },
];

const VISIT_DEADLINE_SUGGESTIONS = [
  { label: '7 j', days: 7 },
  { label: '15 j', days: 15 },
  { label: '30 j', days: 30 },
  { label: '60 j', days: 60 },
] as const;

const VISIT_RECURRENCE_OPTIONS: Array<{ value: VisitDraft['recurrence']; label: string; desc: string }> = [
  { value: 'none', label: 'Unique', desc: 'Créer uniquement cette visite.' },
  { value: 'weekly', label: 'Hebdomadaire', desc: 'Créer 4 visites sur 4 semaines.' },
  { value: 'bimonthly', label: 'Bi-mensuelle', desc: 'Créer 4 visites espacées de 2 semaines.' },
];

const RESERVE_TEMPLATE_GROUPS = [
  {
    category: 'Gros oeuvre',
    items: [
      { title: 'Fissure enduit', description: "Fissure constatee sur l'enduit. Reprendre avec un produit adapte et une finition homogene." },
      { title: 'Ragreage sol', description: 'Sol a reprendre avant pose du revetement final. Respecter les niveaux de reference.' },
      { title: 'Humidite / traces', description: "Traces d'humidite constatees. Identifier l'origine et traiter avant finition." },
    ],
  },
  {
    category: 'Menuiseries',
    items: [
      { title: 'Reglage porte', description: 'Porte mal reglee : fermeture difficile ou gene au passage. Reglage des charnieres requis.' },
      { title: 'Joint manquant', description: "Joint d'etancheite absent ou decolle. Remplacer avec un joint adapte." },
      { title: 'Serrure defectueuse', description: 'Serrure bloquee ou mecanisme defaillant. Verification et remplacement si necessaire.' },
    ],
  },
  {
    category: 'Peinture / finitions',
    items: [
      { title: 'Peinture a reprendre', description: 'Peinture rayee, manquante ou mal appliquee. Reprise avec la meme teinte.' },
      { title: 'Fissure platrerie', description: 'Fissure sur enduit interieur. Rebouchage, poncage et reprise de peinture.' },
      { title: 'Faux plafond incomplet', description: 'Dalle ou plaque de faux plafond manquante ou mal posee. Completer et aligner.' },
    ],
  },
  {
    category: 'Electricite / plomberie',
    items: [
      { title: 'Prise non fonctionnelle', description: 'Prise de courant hors service. Verification electrique et remise en etat obligatoires.' },
      { title: 'Fuite constatee', description: "Fuite d'eau detectee. Localiser precisement et reparer immediatement." },
      { title: 'Evacuation bouchee', description: "Mauvaise evacuation constatee. Debouchage et verification du reseau necessaires." },
    ],
  },
];

function isAdmin(profile: Profile | null) {
  return profile?.role === 'super_admin' || profile?.role === 'admin';
}

function canPermanentlyDeleteReserve(profile: Profile | null) {
  return profile?.role === 'super_admin' || profile?.role === 'admin';
}

function isConducteur(profile: Profile | null) {
  return profile?.role === 'conducteur';
}

function profilePermissionsOverride(profile: Profile | null): PermissionsOverride | undefined {
  const override = profile?.permissions_override ?? profile?.permissionsOverride;
  if (!override || typeof override !== 'object' || Array.isArray(override)) return undefined;
  return override;
}

function resolveWebPermissions(profile: Profile | null): WebPermissions {
  if (!profile) return WEB_ROLE_PERMISSIONS.observateur;
  const role = String(profile.role ?? 'observateur');
  const base = WEB_ROLE_PERMISSIONS[role] ?? WEB_ROLE_PERMISSIONS.observateur;
  const merged: WebPermissions = {
    canCreate: base.canCreate ?? false,
    canEdit: base.canEdit ?? false,
    canEditOwn: base.canEditOwn ?? false,
    canDelete: base.canDelete ?? false,
    canExport: base.canExport ?? false,
    canManageTeams: base.canManageTeams ?? false,
    canViewTeams: base.canViewTeams ?? false,
    canUpdateAttendance: base.canUpdateAttendance ?? false,
    canMovePins: base.canMovePins ?? false,
    canEditChantier: base.canEditChantier ?? false,
    canViewInventory: base.canViewInventory ?? false,
    canRecordInventory: base.canRecordInventory ?? false,
    canManageInventoryProducts: base.canManageInventoryProducts ?? false,
    canAdjustInventory: base.canAdjustInventory ?? false,
    canExportInventory: base.canExportInventory ?? false,
  };
  if (role === 'super_admin') return merged;
  const override = profilePermissionsOverride(profile);
  if (!override) return merged;
  for (const key of Object.keys(override) as (keyof PermissionsOverride)[]) {
    if (override[key] !== undefined) {
      (merged as any)[key] = override[key];
    }
  }
  return merged;
}

function canCreate(profile: Profile | null) {
  return resolveWebPermissions(profile).canCreate;
}

function canEdit(profile: Profile | null) {
  return resolveWebPermissions(profile).canEdit;
}

function canDelete(profile: Profile | null) {
  return resolveWebPermissions(profile).canDelete;
}

function canExport(profile: Profile | null) {
  return resolveWebPermissions(profile).canExport;
}

function canManageTeams(profile: Profile | null) {
  return resolveWebPermissions(profile).canManageTeams;
}

function canViewTeams(profile: Profile | null) {
  return resolveWebPermissions(profile).canViewTeams;
}

function canUpdateAttendance(profile: Profile | null) {
  return resolveWebPermissions(profile).canUpdateAttendance;
}

function canMovePins(profile: Profile | null) {
  return resolveWebPermissions(profile).canMovePins;
}

function canEditChantier(profile: Profile | null) {
  return resolveWebPermissions(profile).canEditChantier;
}

function readStoredExportLanguage(): SupportedLang | null {
  if (typeof window === 'undefined') return null;
  const value = window.localStorage.getItem(WEB_EXPORT_LANGUAGE_KEY);
  return value === 'fr' || value === 'en' || value === 'es' ? value : null;
}

function canViewInventory(profile: Profile | null) {
  return resolveWebPermissions(profile).canViewInventory;
}

function canRecordInventory(profile: Profile | null) {
  return resolveWebPermissions(profile).canRecordInventory;
}

function canManageInventoryProducts(profile: Profile | null) {
  return resolveWebPermissions(profile).canManageInventoryProducts;
}

function canAdjustInventory(profile: Profile | null) {
  return resolveWebPermissions(profile).canAdjustInventory;
}

function canExportInventory(profile: Profile | null) {
  return resolveWebPermissions(profile).canExportInventory;
}

function isSubcontractor(profile: Profile | null) {
  return profile?.role === 'sous_traitant';
}

function canUseReserveTunnel(profile: Profile | null) {
  return canEdit(profile) || isSubcontractor(profile);
}

function userLabel(profile: Profile | null, authUser?: SupabaseUser | null) {
  return profile?.name || profile?.email || authUser?.email || 'BuildTrack Web';
}

function statusLabel(status: string) {
  return STATUS_LABELS[status] ?? status;
}

function reserveCompanySignatures(reserve: any): Record<string, { signature?: string; signataire?: string; signedAt?: string }> {
  const value = reserve?.company_signatures ?? reserve?.companySignatures;
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value;
}

function xmlEscape(value: string) {
  return value.replace(/[<>&"']/g, char => ({
    '<': '&lt;',
    '>': '&gt;',
    '&': '&amp;',
    '"': '&quot;',
    "'": '&apos;',
  }[char] ?? char));
}

function signatureImageSrc(value: any) {
  const text = String(value ?? '').trim();
  if (!text) return '';
  if (text.startsWith('data:')) return text;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`;
}

function makeTypedSignatureDataUrl(signataire: string, signedAt: string) {
  const name = xmlEscape(signataire);
  const date = xmlEscape(signedAt);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="420" height="150" viewBox="0 0 420 150"><rect width="420" height="150" fill="white"/><path d="M34 96 C92 48, 120 130, 176 82 S274 62, 328 86 S378 98, 394 68" fill="none" stroke="#1A2742" stroke-width="5" stroke-linecap="round"/><text x="34" y="128" font-family="Arial, sans-serif" font-size="18" fill="#1A2742">${name}</text><text x="300" y="128" font-family="Arial, sans-serif" font-size="13" fill="#64748B">${date}</text></svg>`;
  return signatureImageSrc(svg);
}

// Traite une liste par lots parallèles : évite le N+1 séquentiel sans saturer le réseau.
async function runInBatches<T, R>(items: T[], batchSize: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const batch = await Promise.all(items.slice(i, i + batchSize).map(task));
    results.push(...batch);
  }
  return results;
}

// Fermeture des modales à la touche Échap (aria-modal sans Escape = inaccessible).
function useEscapeClose(active: boolean, onClose: () => void) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!active || typeof window === 'undefined') return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented && !document.querySelector('dialog[open]')) closeRef.current();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [active]);
}

function todayISO() {
  const date = new Date();
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function addDaysISO(value: string, days: number) {
  const base = value ? new Date(`${value}T12:00:00`) : new Date();
  if (Number.isNaN(base.getTime())) return todayISO();
  base.setDate(base.getDate() + days);
  return base.toISOString().slice(0, 10);
}

function suggestedDeadlineForPriority(priority: string) {
  if (priority === 'critical') return addDaysISO(todayISO(), 2);
  if (priority === 'high') return addDaysISO(todayISO(), 7);
  if (priority === 'medium') return addDaysISO(todayISO(), 30);
  return '';
}

function isReserveDescriptionMissing(description: any) {
  const text = String(description ?? '').trim();
  return !text || text === '-' || /^aucune description/i.test(text);
}

function isoWeekFromISO(value: string) {
  const source = value ? new Date(`${value}T12:00:00`) : new Date();
  const date = new Date(Date.UTC(source.getFullYear(), source.getMonth(), source.getDate()));
  const dayNumber = date.getUTCDay() || 7;
  date.setUTCDate(date.getUTCDate() + 4 - dayNumber);
  const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
  return Math.ceil((((date.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
}

function visitWeekPrefix(lang: SupportedLang) {
  return lang === 'en' ? 'W' : 'S';
}

function autoVisitTitle(type: VisitDraft['visitType'], date: string, lang: SupportedLang = 'fr') {
  return `${translateWebStaticText(VISIT_TYPE_LABELS[type], lang)} — ${visitWeekPrefix(lang)}${isoWeekFromISO(date)}`;
}

function makeVisitChecklist(type: VisitDraft['visitType'], lang: SupportedLang = 'fr') {
  return (VISIT_CHECKLIST_TEMPLATES[type] ?? []).map(label => ({
    id: crypto.randomUUID(),
    label: translateWebStaticText(label, lang),
    checked: false,
  }));
}

function nowISO() {
  return new Date().toISOString();
}

function prettyDate(value?: string | null, withTime = false) {
  if (!value) return '—';
  const date = parseDateSafe(value);
  if (!date) return value;
  return date.toLocaleDateString('fr-FR', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}),
  });
}

function isReserveArchived(reserve: any) {
  return Boolean(reserve?.archived_at ?? reserve?.archivedAt);
}

function isReserveDeleted(reserve: any) {
  return Boolean(reserve?.deleted_at ?? reserve?.deletedAt);
}

function isReserveClosed(reserve: any) {
  return String(reserve?.status ?? '').toLowerCase() === 'closed';
}

function shouldNumberReserveOnPlan(reserve: any, focusedReserveId?: string | null) {
  const reserveId = String(reserve?.id ?? '');
  const focusedId = focusedReserveId ? String(focusedReserveId) : '';
  return !isReserveArchived(reserve) && (!isReserveClosed(reserve) || Boolean(focusedId && reserveId === focusedId));
}

function isReserveOverdue(reserve: any) {
  if (!reserve?.deadline || ['closed', 'verification'].includes(String(reserve?.status ?? ''))) return false;
  const deadline = parseDateSafe(String(reserve.deadline));
  if (!deadline) return false;
  deadline.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  return deadline < today;
}

function isReserveDueSoon(reserve: any, days = 3) {
  if (!reserve?.deadline || ['closed', 'verification'].includes(String(reserve?.status ?? ''))) return false;
  const deadline = parseDateSafe(String(reserve.deadline));
  if (!deadline) return false;
  deadline.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  if (deadline < today) return false;
  const limit = new Date(today);
  limit.setDate(limit.getDate() + days);
  return deadline <= limit;
}

function needsEnterpriseAck(reserve: any) {
  return reserveCompanies(reserve).length > 0 && !reserve?.enterprise_acknowledged_at && !reserve?.enterpriseAcknowledgedAt;
}

function hasEnterpriseAck(reserve: any) {
  return Boolean(reserve?.enterprise_acknowledged_at ?? reserve?.enterpriseAcknowledgedAt);
}

function parseDateSafe(value?: string | null) {
  if (!value) return null;
  const frenchMatch = String(value).match(/^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}):(\d{2}))?/);
  if (frenchMatch) {
    const parsed = new Date(
      Number(frenchMatch[3]),
      Number(frenchMatch[2]) - 1,
      Number(frenchMatch[1]),
      Number(frenchMatch[4] ?? 0),
      Number(frenchMatch[5] ?? 0),
    );
    return Number.isNaN(parsed.getTime()) ? null : parsed;
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function getWeekStart(date: Date) {
  const copy = new Date(date);
  copy.setHours(0, 0, 0, 0);
  const day = copy.getDay() || 7;
  copy.setDate(copy.getDate() - day + 1);
  return copy;
}

function getWeekKey(date: Date) {
  return getWeekStart(date).toISOString().slice(0, 10);
}

function getWeekLabel(date: Date) {
  const start = getWeekStart(date);
  return `${String(start.getDate()).padStart(2, '0')}/${String(start.getMonth() + 1).padStart(2, '0')}`;
}

function getReserveCreatedDate(reserve: any) {
  return parseDateSafe(reserve?.created_at ?? reserve?.createdAt ?? reserve?.created);
}

function getReserveClosedDate(reserve: any) {
  return parseDateSafe(reserve?.closed_at ?? reserve?.closedAt);
}

function sameName(a?: string | null, b?: string | null) {
  return String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
}

function getChantierId(item: any) {
  return item?.chantier_id ?? item?.chantierId ?? '';
}

function initials(value?: string | null) {
  const words = String(value ?? '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!words.length) return '?';
  return words
    .slice(0, 2)
    .map(word => word[0])
    .join('')
    .toUpperCase();
}

function getPlanBuildingName(plan: any) {
  return String(plan?.building_name ?? plan?.building ?? plan?.batiment ?? '').trim() || 'Sans bâtiment';
}

function getPlanBuildingKey(plan: any) {
  const id = plan?.building_id ?? plan?.buildingId;
  if (id) return `id:${id}`;
  const name = getPlanBuildingName(plan);
  return name === 'Sans bâtiment' ? '__none__' : `name:${normalizeSearchText(name)}`;
}

function getPlanLevelName(plan: any) {
  return String(plan?.level_name ?? plan?.level ?? plan?.niveau ?? '').trim();
}

function projectBuildings(project?: any | null): any[] {
  if (Array.isArray(project?.buildings)) return project.buildings;
  if (typeof project?.buildings === 'string' && project.buildings.trim()) {
    try {
      const parsed = JSON.parse(project.buildings);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

function getPlanBuildingId(plan: any) {
  return String(plan?.building_id ?? plan?.buildingId ?? '').trim();
}

function getPlanLevelId(plan: any) {
  return String(plan?.level_id ?? plan?.levelId ?? '').trim();
}

function getBuildingNameById(project: any, buildingId?: string | null) {
  if (!buildingId) return '';
  return projectBuildings(project).find((building: any) => building.id === buildingId)?.name ?? '';
}

function getLevelNameById(project: any, buildingId?: string | null, levelId?: string | null) {
  if (!buildingId || !levelId) return '';
  const building = projectBuildings(project).find((item: any) => item.id === buildingId);
  return (building?.levels ?? []).find((level: any) => level.id === levelId)?.name ?? '';
}

function getPlanDisplayLocation(plan: any, project?: any | null) {
  const buildingId = getPlanBuildingId(plan);
  const levelId = getPlanLevelId(plan);
  const building = getBuildingNameById(project, buildingId) || getPlanBuildingName(plan);
  const level = getLevelNameById(project, buildingId, levelId) || getPlanLevelName(plan);
  return { building, buildingId, level, levelId };
}

function getVisitCompanyIds(visit: any): string[] {
  return Array.isArray(visit?.concerned_company_ids)
    ? visit.concerned_company_ids
    : Array.isArray(visit?.concernedCompanyIds)
      ? visit.concernedCompanyIds
      : [];
}

function getVisitLocations(visit: any): any[] {
  return Array.isArray(visit?.visited_locations)
    ? visit.visited_locations
    : Array.isArray(visit?.visitedLocations)
      ? visit.visitedLocations
      : [];
}

function getVisitDefaultPlanId(visit: any) {
  return String(visit?.default_plan_id ?? visit?.defaultPlanId ?? '').trim();
}

function getVisitReserveDeadline(visit: any) {
  return String(visit?.reserve_deadline_date ?? visit?.reserveDeadlineDate ?? '').trim();
}

function getReserveBuildingKey(reserve: any) {
  const id = reserve?.building_id ?? reserve?.buildingId;
  if (id) return `id:${id}`;
  const name = String(reserve?.building_name ?? reserve?.building ?? reserve?.batiment ?? '').trim();
  return name ? `name:${normalizeSearchText(name)}` : '__none__';
}

function getReserveBuildingInfo(reserve: any, plansById?: Map<string, any>, project?: any | null) {
  const directId = String(reserve?.building_id ?? reserve?.buildingId ?? '').trim();
  const directName = String(reserve?.building_name ?? reserve?.building ?? reserve?.batiment ?? '').trim();
  if (directId || directName) {
    const name = directName || getBuildingNameById(project, directId) || 'Sans bâtiment';
    return {
      key: directId ? `id:${directId}` : name === 'Sans bâtiment' ? '__none__' : `name:${normalizeSearchText(name)}`,
      name,
      selectable: name !== 'Sans bâtiment',
    };
  }

  const planId = getReservePlanId(reserve);
  const plan = planId && plansById ? plansById.get(planId) : null;
  if (plan) {
    const location = getPlanDisplayLocation(plan, project);
    const buildingId = location.buildingId || getPlanBuildingId(plan);
    const name = location.building || getPlanBuildingName(plan);
    return {
      key: buildingId ? `id:${buildingId}` : name === 'Sans bâtiment' ? '__none__' : `name:${normalizeSearchText(name)}`,
      name,
      selectable: name !== 'Sans bâtiment',
    };
  }

  return { key: '__none__', name: 'Sans bâtiment', selectable: false };
}

function buildReserveBuildingBreakdown(reserves: any[], plansById: Map<string, any>, project?: any | null) {
  const groups = new Map<string, {
    key: string;
    name: string;
    selectable: boolean;
    total: number;
    pinned: number;
    overdue: number;
    open: number;
    closed: number;
  }>();

  for (const reserve of reserves) {
    const info = getReserveBuildingInfo(reserve, plansById, project);
    const current = groups.get(info.key) ?? {
      key: info.key,
      name: info.name,
      selectable: info.selectable,
      total: 0,
      pinned: 0,
      overdue: 0,
      open: 0,
      closed: 0,
    };
    current.total += 1;
    current.pinned += hasReservePlanPin(reserve) ? 1 : 0;
    current.overdue += isReserveOverdue(reserve) ? 1 : 0;
    current.open += reserve.status === 'closed' ? 0 : 1;
    current.closed += reserve.status === 'closed' ? 1 : 0;
    groups.set(info.key, current);
  }

  return Array.from(groups.values()).sort((a, b) =>
    b.total - a.total ||
    b.pinned - a.pinned ||
    a.name.localeCompare(b.name)
  );
}

function parseBuildingFamily(name: string) {
  const trimmed = name.trim();
  const match = trimmed.match(/^([^\d]*?[^\d\s])[\s\-_.#]*(\d+.*)$/);
  if (!match) return null;
  const label = match[1].trim().replace(/[\s\-_.#]+$/, '');
  if (!label) return null;
  return { key: normalizeSearchText(label).replace(/\s+/g, ' '), label };
}

function storageAssetRef(raw: any, bucket: 'photos' | 'documents') {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value || /^file:\/\//i.test(value)) return '';
  if (/^(data:|blob:)/i.test(value)) return value;
  if (/^(https?:|btmedia:)/i.test(value)) return value;
  const path = value
    .replace(/^\/+/, '')
    .replace(new RegExp(`^${bucket}/`, 'i'), '');
  if (!path) return '';
  const { data } = supabaseBrowser.storage.from(bucket).getPublicUrl(path);
  return data.publicUrl;
}

function assetUrl(item: any, bucket: 'photos' | 'documents' = 'photos') {
  const raw =
    item?.uri ??
    item?.photoUri ??
    item?.url ??
    item?.file_url ??
    item?.fileUrl ??
    item?.public_url ??
    item?.publicUrl ??
    item?.signed_url ??
    item?.signedUrl ??
    item?.download_url ??
    item?.downloadUrl ??
    item?.photo_uri ??
    item?.src ??
    item?.storage_path ??
    item?.storagePath ??
    item?.file_path ??
    item?.filePath ??
    item?.path ??
    '';
  return storageAssetRef(raw, bucket);
}

function assetDedupeKey(url: string) {
  const value = String(url ?? '').trim();
  if (!value) return '';
  if (/^btmedia:\/\//i.test(value)) return value.toLowerCase();
  try {
    const parsed = new URL(value);
    return `${parsed.origin}${parsed.pathname}`.toLowerCase();
  } catch {
    return value.replace(/[?#].*$/, '').toLowerCase();
  }
}

function createPhotoAnnotationId() {
  const webCrypto = globalThis.crypto;
  return webCrypto && 'randomUUID' in webCrypto
    ? webCrypto.randomUUID()
    : `photo-annotation-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function normalizePhotoAnnotations(value: any): WebPhotoAnnotation[] {
  if (!Array.isArray(value)) return [];
  return value.map((item, index) => {
    const rawPoints = Array.isArray(item?.points) ? item.points : [];
    const points = rawPoints
      .map((point: any) => ({ x: Number(point?.x), y: Number(point?.y) }))
      .filter((point: WebPhotoAnnotationPoint) => Number.isFinite(point.x) && Number.isFinite(point.y))
      .map((point: WebPhotoAnnotationPoint) => ({
        x: Number(clampPercent(point.x).toFixed(2)),
        y: Number(clampPercent(point.y).toFixed(2)),
      }));
    const x = Number(item?.x);
    const y = Number(item?.y);
    const toolValue = String(item?.tool ?? 'dot');
    const tool = ['dot', 'arrow', 'rect', 'text', 'measure', 'pen'].includes(toolValue)
      ? toolValue as WebPhotoAnnotationTool
      : 'dot';

    return {
      id: String(item?.id ?? createPhotoAnnotationId()),
      x: Number.isFinite(x) ? Number(clampPercent(x).toFixed(2)) : points[0]?.x ?? 50,
      y: Number.isFinite(y) ? Number(clampPercent(y).toFixed(2)) : points[0]?.y ?? 50,
      color: String(item?.color ?? PHOTO_ANNOTATION_COLORS[index % PHOTO_ANNOTATION_COLORS.length]),
      label: String(item?.label ?? item?.text ?? (index + 1)),
      tool,
      points,
      strokeWidth: Number.isFinite(Number(item?.strokeWidth)) ? Number(item.strokeWidth) : undefined,
      coordSpace: item?.coordSpace === 'image' ? 'image' as const : undefined,
      text: item?.text ? String(item.text) : undefined,
      fontSize: Number.isFinite(Number(item?.fontSize)) ? Number(item.fontSize) : undefined,
      x2: Number.isFinite(Number(item?.x2)) ? Number(clampPercent(Number(item.x2)).toFixed(2)) : undefined,
      y2: Number.isFinite(Number(item?.y2)) ? Number(clampPercent(Number(item.y2)).toFixed(2)) : undefined,
      width: Number.isFinite(Number(item?.width)) ? Number(item.width) : undefined,
      height: Number.isFinite(Number(item?.height)) ? Number(item.height) : undefined,
    };
  });
}

function photoAnnotationsFrom(photo: any) {
  return normalizePhotoAnnotations(photo?.annotations ?? photo?.photo_annotations ?? photo?.photoAnnotations);
}

function reservePhotoItems(
  reserve: any,
  photos: any[],
  indexedPhotos?: ReadonlyMap<string, any[]>,
  directOnly = false,
) {
  if (!reserve) return [];
  const fromReserve = Array.isArray(reserve.photos) ? reserve.photos : [];
  const legacyPhotoUri = reserve.photo_uri ?? reserve.photoUri;
  const legacyReservePhotos = legacyPhotoUri
    ? [{ id: `${reserve.id}-legacy`, uri: legacyPhotoUri, comment: 'Photo' }]
    : [];
  // An index miss means this reserve has no gallery rows. A full fallback
  // scan on every miss is quadratic and could even reintroduce deleted rows.
  const fromTable = directOnly ? [] : indexedPhotos ? indexedPhotos.get(String(reserve.id)) ?? [] : photos.filter(photo => {
    const reserveId = photo.reserve_id ?? photo.reserveId;
    return reserveId && String(reserveId) === String(reserve.id);
  });
  const normalizedPhotos: any[] = [];
  const byStableId = new Map<string, number>();
  const byMediaRef = new Map<string, number>();
  [...fromReserve, ...legacyReservePhotos, ...fromTable].forEach(photo => {
    const uri = directOnly ? photo?.uri : assetUrl(photo, 'photos');
    if (!uri || typeof uri !== 'string') return;
    const stableId = String(photo.id ?? '').trim();
    const mediaRef = directOnly ? uri : assetDedupeKey(uri);
    const normalizedPhoto = { ...photo, uri, annotations: photoAnnotationsFrom(photo) };
    const existingIndex = (stableId ? byStableId.get(stableId) : undefined)
      ?? (mediaRef ? byMediaRef.get(mediaRef) : undefined);
    if (existingIndex === undefined) {
      const nextIndex = normalizedPhotos.length;
      normalizedPhotos.push(normalizedPhoto);
      if (stableId) byStableId.set(stableId, nextIndex);
      if (mediaRef) byMediaRef.set(mediaRef, nextIndex);
    } else {
      const existingPhoto = normalizedPhotos[existingIndex];
      if (!photoAnnotationsFrom(existingPhoto).length && normalizedPhoto.annotations.length) {
        normalizedPhotos[existingIndex] = { ...existingPhoto, annotations: normalizedPhoto.annotations };
      }
      if (stableId) byStableId.set(stableId, existingIndex);
      if (mediaRef) byMediaRef.set(mediaRef, existingIndex);
    }
  });
  return normalizedPhotos;
}

const EMPTY_MEDIA_IMAGE = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

function PrivateMediaImage({
  source,
  alt,
  className,
  immediate = false,
}: {
  source: unknown;
  alt: string;
  className?: string;
  immediate?: boolean;
}) {
  const { access, observe, requestNow } = useVisiblePrivateMedia(source, { immediate });
  return (
    <img
      ref={observe}
      className={className}
      src={access.url || EMPTY_MEDIA_IMAGE}
      alt={alt}
      loading={immediate ? 'eager' : 'lazy'}
      decoding="async"
      data-private-media-status={access.status}
      aria-busy={access.status === 'resolving' || access.status === 'idle'}
      onMouseEnter={requestNow}
    />
  );
}

function PrivatePhotoFrame({
  photo,
  target = null,
  className,
  compact = false,
  fit,
  immediate = false,
}: {
  photo: any;
  target?: PhotoTarget | null;
  className?: string;
  compact?: boolean;
  fit?: 'cover' | 'contain';
  immediate?: boolean;
}) {
  const legacy = useVisiblePrivateMedia(target ? '' : photo?.uri, { immediate, enabled: !target });
  const privatePhoto = useWebReservePhoto(target, target ? photo?.original?.uri ?? photo?.uri : '', immediate);
  const access = target ? privatePhoto : legacy.access;
  const observe = target ? privatePhoto.observe : legacy.observe;
  const requestNow = target ? undefined : legacy.requestNow;
  const [loadedUrl, setLoadedUrl] = useState('');
  const [naturalSize, setNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const imageFit = fit ?? (compact ? 'cover' : 'contain');
  const imageReady = Boolean(access.url && loadedUrl === access.url);

  useEffect(() => {
    setLoadedUrl('');
    setNaturalSize(null);
  }, [access.url]);

  return (
    <span
      ref={observe}
      className={className ?? styles.photoAnnotationFrame}
      data-private-media-status={access.status}
      data-image-ready={imageReady ? 'true' : 'false'}
      onMouseEnter={requestNow}
    >
      {target && access.status === 'unavailable' ? <span role="status">Photo indisponible</span> : null}
      {access.url ? (
        <NextImage
          // EU links are short-lived. Keep them out of the shared image cache.
          unoptimized={target || /^https:\/\/[a-f0-9]{32}\.eu\.r2\.cloudflarestorage\.com\//.test(access.url) ? true : undefined}
          key={access.url}
          src={access.url}
          alt={photo?.comment ?? photo?.name ?? 'Photo réserve'}
          fill
          sizes={compact ? '(max-width: 760px) 46vw, 176px' : '(max-width: 760px) 100vw, 1100px'}
          quality={compact ? 70 : 82}
          loading={immediate ? 'eager' : 'lazy'}
          fetchPriority={immediate ? 'high' : 'auto'}
          style={{ objectFit: imageFit }}
          aria-busy={!imageReady}
          onLoad={event => {
            setLoadedUrl(access.url);
            if (event.currentTarget.naturalWidth > 0 && event.currentTarget.naturalHeight > 0) {
              setNaturalSize({
                width: event.currentTarget.naturalWidth,
                height: event.currentTarget.naturalHeight,
              });
            }
          }}
        />
      ) : null}
      {access.url ? (
        <PhotoAnnotationLayer
          annotations={photoAnnotationsFrom(photo)}
          compact={compact}
          fit={fit}
          imageNaturalSize={naturalSize}
        />
      ) : null}
    </span>
  );
}

function PrivateMediaLink({
  source,
  className,
  children,
}: {
  source: unknown;
  className?: string;
  children: ReactNode;
}) {
  const ref = String(source ?? '').trim();
  const { access, observe, requestNow } = useVisiblePrivateMedia(source);
  return (
    <a
      ref={observe}
      className={className}
      href={access.url || undefined}
      target={access.url ? '_blank' : undefined}
      rel={access.url ? 'noreferrer' : undefined}
      aria-disabled={!access.url}
      aria-busy={access.status === 'resolving' || access.status === 'idle'}
      onMouseEnter={requestNow}
      onFocus={requestNow}
      onClick={event => {
        if (access.url) return;
        event.preventDefault();
        requestNow();
        const pendingWindow = typeof window !== 'undefined' ? window.open('about:blank', '_blank') : null;
        if (pendingWindow) {
          pendingWindow.opener = null;
          try {
            pendingWindow.document.title = 'BuildTrack';
            pendingWindow.document.body.textContent = 'Ouverture sécurisée du document…';
          } catch {
            // The temporary document may already be isolated by the browser.
          }
        }
        void resolvePrivateMediaRefs([ref], { priority: 'critical' }).then(urls => {
          const url = urls.get(ref);
          if (url && pendingWindow && !pendingWindow.closed) {
            pendingWindow.location.replace(url);
          } else if (!url && pendingWindow && !pendingWindow.closed) {
            pendingWindow.close();
          }
        }).catch(() => {
          if (pendingWindow && !pendingWindow.closed) pendingWindow.close();
        });
      }}
    >
      {children}
    </a>
  );
}

function localOnlyPhotoCount(reserve: any, photos: any[]) {
  if (!reserve) return 0;
  const rawPhotoUrl = (photo: any) => String(
    photo?.uri ??
    photo?.photoUri ??
    photo?.photo_uri ??
    photo?.url ??
    photo?.path ??
    '',
  ).trim();
  const fromReserve = Array.isArray(reserve.photos) ? reserve.photos : [];
  const legacyPhotoUri = reserve.photo_uri ?? reserve.photoUri;
  const legacyReservePhotos = legacyPhotoUri ? [{ uri: legacyPhotoUri }] : [];
  const fromTable = photos.filter(photo => {
    const reserveId = photo.reserve_id ?? photo.reserveId;
    return reserveId && String(reserveId) === String(reserve.id);
  });
  const localKeys = [...fromReserve, ...legacyReservePhotos, ...fromTable]
    .filter(photo => /^file:\/\//i.test(rawPhotoUrl(photo)))
    .map(photo => rawPhotoUrl(photo).replace(/[?#].*$/, '').toLowerCase());
  return new Set(localKeys).size;
}

function clampPercent(value: number, min = 0, max = 100) {
  return Math.max(min, Math.min(max, value));
}

function downloadBlobFile(blob: Blob, filename: string) {
  if (typeof window === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function pdfBase64ToBlob(pdfBase64: string) {
  const byteChars = atob(pdfBase64);
  const bytes = new Uint8Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i += 1) {
    bytes[i] = byteChars.charCodeAt(i);
  }
  return new Blob([bytes], { type: 'application/pdf' });
}

async function mergePdfBlobs(blobs: Blob[], title: string) {
  if (blobs.length === 1) return blobs[0];
  const { PDFDocument } = await import('pdf-lib');
  const merged = await PDFDocument.create();
  merged.setTitle(title);
  merged.setCreator('BuildTrack');
  merged.setProducer('BuildTrack web');
  for (const blob of blobs) {
    const source = await PDFDocument.load(await blob.arrayBuffer(), { ignoreEncryption: true });
    const pages = await merged.copyPages(source, source.getPageIndices());
    pages.forEach(page => merged.addPage(page));
  }
  const bytes = await merged.save({ useObjectStreams: true });
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  return new Blob([buffer], { type: 'application/pdf' });
}

function printHtmlReport(html: string, filename: string) {
  if (typeof window === 'undefined') return;
  html = withPdfPagination(html);

  const frame = document.createElement('iframe');
  let didPrint = false;
  frame.title = filename;
  frame.style.position = 'fixed';
  frame.style.width = '1px';
  frame.style.height = '1px';
  frame.style.opacity = '0';
  frame.style.pointerEvents = 'none';
  frame.style.right = '0';
  frame.style.bottom = '0';
  frame.style.border = '0';

  const cleanup = () => {
    window.setTimeout(() => frame.remove(), 1500);
  };

  const downloadHtmlFallback = () => {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename.replace(/\.pdf$/i, '.html');
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  frame.onload = () => {
    if (didPrint) return;
    didPrint = true;

    window.setTimeout(() => {
      try {
        frame.contentWindow?.focus();
        frame.contentWindow?.print();
      } catch {
        downloadHtmlFallback();
      } finally {
        cleanup();
      }
    }, 250);
  };

  frame.srcdoc = html;
  document.body.appendChild(frame);
}

function reserveCompanies(reserve: any): string[] {
  const names = [
    ...(Array.isArray(reserve?.companies) ? reserve.companies : []),
    reserve?.company,
    reserve?.company_name,
    reserve?.companyName,
  ]
    .map(name => String(name ?? '').trim())
    .filter(Boolean);
  return Array.from(new Set(names));
}

function getCompanyColor(companyName: string, companies: any[]): string {
  if (!companyName || companyName === '__mixed__') return '#6B7280';
  const match = companies.find(c => sameName(c?.name, companyName));
  return match?.color ?? '#003082';
}

function getReservePinColor(reserve: any, companies: any[]): string {
  const names = reserveCompanies(reserve);
  if (names.length > 1) return '#6B7280';
  return getCompanyColor(names[0] ?? '', companies);
}

function getReservePlanId(reserve: any) {
  return String(reserve?.plan_id ?? reserve?.planId ?? '').trim();
}

function hasReservePlanPin(reserve: any) {
  return Boolean(getReservePlanId(reserve)) &&
    normalizePlanPercent(reserve?.plan_x ?? reserve?.planX) != null &&
    normalizePlanPercent(reserve?.plan_y ?? reserve?.planY) != null;
}

function reserveMatchesCompanyName(reserve: any, companyName?: string | null) {
  const target = String(companyName ?? '').trim();
  if (!target) return false;
  return reserveCompanies(reserve).some(name => sameName(name, target));
}

function reserveMatchesCompanyIdOrName(reserve: any, company?: any | null) {
  if (!company) return false;
  const companyId = String(company.id ?? '').trim();
  const companyName = String(company.name ?? '').trim();
  return reserveCompanies(reserve).some(token => (
    (companyId && String(token).trim() === companyId) ||
    (companyName && sameName(token, companyName))
  ));
}

function canSignReserveCompany(profile: Profile | null, companies: any[], companyToken?: string) {
  if (canEdit(profile)) return true;
  if (!isSubcontractor(profile) || !profile?.company_id || !companyToken) return false;
  const company = companies.find(item => String(item.id) === String(profile.company_id));
  return reserveMatchesCompanyIdOrName({ company: companyToken }, company);
}

function visibleReservesForProfile(reserves: any[], profile: Profile | null, companies: any[]) {
  if (profile?.role !== 'sous_traitant') return reserves;
  const company = companies.find(company => String(company.id) === String(profile.company_id ?? ''));
  if (!company) return [];
  return reserves.filter(reserve => reserveMatchesCompanyIdOrName(reserve, company));
}

function toPdfReserveItem(reserve: any, index = 0) {
  return {
    id: String(reserve?.id ?? `reserve-${index + 1}`),
    num: storedPlanNumber(reserve) ?? 0,
    planNumber: storedPlanNumber(reserve) ?? null,
    title: String(reserve?.title ?? reserve?.description ?? 'Reserve'),
    company: String(reserve?.company ?? ''),
    companies: reserveCompanies(reserve),
    building: String(reserve?.building_name ?? reserve?.building ?? reserve?.batiment ?? '').trim(),
    level: String(reserve?.level_name ?? reserve?.level ?? reserve?.niveau ?? '').trim(),
    status: String(reserve?.status ?? 'open'),
    priority: String(reserve?.priority ?? 'medium'),
    deadline: String(reserve?.deadline ?? reserve?.due_date ?? reserve?.dueDate ?? '').trim(),
    description: String(reserve?.description ?? '').trim(),
    planId: getReservePlanId(reserve),
    planX: normalizePlanPercent(reserve?.plan_x ?? reserve?.planX),
    planY: normalizePlanPercent(reserve?.plan_y ?? reserve?.planY),
    photos: getPdfReservePhotoItems(reserve).map((photo: any) => ({
      ...photo,
      uri: photo.uri,
    })),
  };
}

function getPdfReservePhotoItems(reserve: any) {
  const source = Array.isArray(reserve?.photos) && reserve.photos.length > 0
    ? reserve.photos
    : (reserve?.photo_uri ?? reserve?.photoUri)
      ? [{ uri: reserve.photo_uri ?? reserve.photoUri, kind: 'defect', comment: 'Photo' }]
      : [];

  return source
    .map((photo: any) => {
      const uri = assetUrl(photo, 'photos') || String(photo?.uri ?? '').trim();
      return uri ? { ...photo, uri } : null;
    })
    .filter(Boolean);
}

function reportRowHasPhoto(reserve: any) {
  return getPdfReservePhotoItems(reserve).length > 0;
}

function reportStatusFilterLabel(statuses: Set<string> | null, language: TextLang) {
  return statuses?.size
    ? Array.from(statuses, status => reportStatusLabel(status, language)).join(', ')
    : null;
}

function getPdfReservePhotoUrls(reserve: any) {
  return getPdfReservePhotoItems(reserve).map((photo: any) => photo.uri);
}

async function resolvePdfPhotoItems(items: any[]) {
  const refs = items.map(item => String(item?.uri ?? '').trim()).filter(Boolean);
  const resolved = await resolvePrivateMediaRefs(refs, { priority: 'background' });
  return items
    .map(item => {
      const ref = String(item?.uri ?? '').trim();
      const uri = resolved.get(ref) || (!isRegistryBackedRef(ref) ? ref : '');
      return uri ? { ...item, uri } : null;
    })
    .filter(Boolean);
}

const REPORT_MAX_TOTAL_REMOTE_PHOTOS = 150;
// 3 photos/réserve : les photos sont désormais empilées dans la colonne
// Observation des rapports (mise en page façon rapport de pendientes), comme
// sur mobile. Le pipeline serveur borne de toute façon le total (≈160 images).
const REPORT_MAX_PHOTOS_PER_RESERVE = 3;
const INDIVIDUAL_RESERVE_MAX_PHOTOS = 3;
const PLAN_REPORT_PHOTO_RENDER_WIDTH = 800;
const PLAN_REPORT_PHOTO_QUALITY = 0.55;
const PDF_PHOTO_CACHE_LIMIT = 32;
const PDF_PLAN_CACHE_LIMIT = 24;
const PDF_PLAN_RENDER_CONCURRENCY = 6;
const pdfPhotoDataUrlCache = new Map<string, Promise<string | null>>();
const pdfPlanDataUrlCache = new Map<string, Promise<string | null>>();

function evictOldestPdfCacheEntry<T>(cache: Map<string, T>, limit: number) {
  while (cache.size >= limit) {
    const oldest = cache.keys().next().value;
    if (oldest == null) return;
    cache.delete(oldest);
  }
}

async function mapWithConcurrency<T, R>(items: T[], concurrency: number, mapper: (item: T, index: number) => Promise<R>) {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

function isPdfReportRemoteAsset(uri: string) {
  return /^https?:\/\//i.test(String(uri ?? '').trim());
}

function blobToDataUrl(blob: Blob) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('Lecture image impossible.'));
    reader.readAsDataURL(blob);
  });
}

function loadBlobImage(blob: Blob) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const objectUrl = URL.createObjectURL(blob);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      reject(new Error('Image illisible.'));
    };
    image.src = objectUrl;
  });
}

async function imageUrlToPdfDataUrl(uri: string) {
  const value = String(uri ?? '').trim();
  if (!value) return null;
  if (value.startsWith('data:')) return value;
  if (typeof document === 'undefined' || typeof window === 'undefined') return value;

  if (!pdfPhotoDataUrlCache.has(value)) {
    evictOldestPdfCacheEntry(pdfPhotoDataUrlCache, PDF_PHOTO_CACHE_LIMIT);
    pdfPhotoDataUrlCache.set(value, (async () => {
      try {
        const response = await fetch(value, { credentials: 'omit', mode: 'cors' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const blob = await response.blob();
        try {
          const image = await loadBlobImage(blob);
          const ratio = image.width > 0
            ? Math.min(1, PLAN_REPORT_PHOTO_RENDER_WIDTH / image.width)
            : 1;
          const width = Math.max(1, Math.round(image.width * ratio));
          const height = Math.max(1, Math.round(image.height * ratio));
          const canvas = document.createElement('canvas');
          canvas.width = width;
          canvas.height = height;
          const context = canvas.getContext('2d');
          if (!context) return await blobToDataUrl(blob);
          context.drawImage(image, 0, 0, width, height);
          return canvas.toDataURL('image/jpeg', PLAN_REPORT_PHOTO_QUALITY);
        } catch {
          return await blobToDataUrl(blob);
        }
      } catch {
        return value;
      }
    })());
  }

  return await pdfPhotoDataUrlCache.get(value)!;
}

async function getPdfRemoteReservePhotoItems(reserve: any, maxPhotosPerReserve: number) {
  if (maxPhotosPerReserve <= 0) return [];
  const resolved = await resolvePdfPhotoItems(getPdfReservePhotoItems(reserve).slice(0, maxPhotosPerReserve));
  return resolved
    .filter((photo: any) => isPdfReportRemoteAsset(photo.uri))
    .map((photo: any) => ({
      ...photo,
      uri: photo.uri,
    }));
}

async function withPdfRemoteReservePhotos(reserve: any, maxPhotosPerReserve: number) {
  if (!reserve) return reserve;
  const photos = await getPdfRemoteReservePhotoItems(reserve, maxPhotosPerReserve);

  return {
    ...reserve,
    photos,
    photoUri: photos[0]?.uri ?? reserve.photoUri ?? reserve.photo_uri ?? null,
    photo_uri: photos[0]?.uri ?? reserve.photo_uri ?? reserve.photoUri ?? null,
  };
}

async function withPdfRemoteReservePhotoList(reserves: any[], maxPhotosPerReserve: number, maxTotalPhotos = REPORT_MAX_TOTAL_REMOTE_PHOTOS) {
  let remaining = maxTotalPhotos;
  const selected: Array<{ reserve: any; photos: any[] }> = reserves.map(reserve => {
    const allowed = Math.max(0, Math.min(maxPhotosPerReserve, remaining));
    const photos = getPdfReservePhotoItems(reserve).slice(0, allowed);
    remaining -= photos.length;
    return { reserve, photos };
  });
  const allPhotos = selected.flatMap(item => item.photos);
  const resolvedRefs = await resolvePrivateMediaRefs(
    allPhotos.map(photo => String(photo?.uri ?? '')).filter(Boolean),
    { priority: 'background' },
  );
  return selected.map(({ reserve, photos }) => {
    const resolvedPhotos = photos
      .map((photo: any) => {
        const ref = String(photo?.uri ?? '').trim();
        const uri = resolvedRefs.get(ref) || (!isRegistryBackedRef(ref) ? ref : '');
        return uri && isPdfReportRemoteAsset(uri) ? { ...photo, uri } : null;
      })
      .filter(Boolean);
    return {
      ...reserve,
      photos: resolvedPhotos,
      photoUri: resolvedPhotos[0]?.uri ?? reserve.photoUri ?? reserve.photo_uri ?? null,
      photo_uri: resolvedPhotos[0]?.uri ?? reserve.photo_uri ?? reserve.photoUri ?? null,
    };
  });
}

async function withPdfEmbeddedVisitMedia(visit: any) {
  if (!visit) return visit;
  const coverRaw = visit.cover_photo_uri ?? visit.coverPhotoUri;
  if (!coverRaw) return visit;
  const coverRef = assetUrl({ uri: coverRaw }, 'photos') || String(coverRaw).trim();
  const resolved = await resolvePrivateMediaRefs([coverRef], { priority: 'background' });
  const coverUri = resolved.get(coverRef) || (!isRegistryBackedRef(coverRef) ? coverRef : '');
  const embeddedCoverUri = coverUri ? await imageUrlToPdfDataUrl(coverUri) : null;

  return {
    ...visit,
    cover_photo_uri: embeddedCoverUri ?? coverRaw,
    coverPhotoUri: embeddedCoverUri ?? coverRaw,
  };
}

async function toPdfReserveItemsForPlanReport(reserves: any[]) {
  const maxPhotosPerReserve = reserves.length === 0
    ? 0
    : Math.min(
        REPORT_MAX_PHOTOS_PER_RESERVE,
        Math.floor(REPORT_MAX_TOTAL_REMOTE_PHOTOS / reserves.length),
      );
  const selectedPhotosByReserve = new Map<string, any[]>();
  const allSelectedPhotos: any[] = [];
  reserves.forEach((reserve, index) => {
    const reserveKey = String(reserve?.id ?? `reserve-${index}`);
    const selected = getPdfReservePhotoItems(reserve).slice(0, maxPhotosPerReserve);
    selectedPhotosByReserve.set(reserveKey, selected);
    allSelectedPhotos.push(...selected);
  });
  const resolvedUriByOriginalRef = new Map<string, string>();
  const resolvedRefs = await resolvePrivateMediaRefs(
    allSelectedPhotos.map(photo => String(photo?.uri ?? '')).filter(Boolean),
    { priority: 'background' },
  );
  allSelectedPhotos.forEach(photo => {
    const ref = String(photo?.uri ?? '').trim();
    const uri = resolvedRefs.get(ref) || (!isRegistryBackedRef(ref) ? ref : '');
    if (uri) resolvedUriByOriginalRef.set(ref, uri);
  });

  return reserves.map((reserve, index) => {
    const item = toPdfReserveItem(reserve, index);
    if (maxPhotosPerReserve <= 0 || item.photos.length === 0) {
      return { ...item, photos: [] };
    }

    return {
      ...item,
      photos: (selectedPhotosByReserve.get(String(reserve?.id ?? `reserve-${index}`)) ?? [])
        .map(photo => {
          const uri = resolvedUriByOriginalRef.get(String(photo?.uri ?? '').trim());
          return uri && isPdfReportRemoteAsset(uri) ? { ...photo, uri } : null;
        })
        .filter(Boolean),
    };
  });
}

function toPdfPlanItem(plan: any) {
  return {
    id: String(plan?.id ?? ''),
    name: String(plan?.name ?? 'Plan'),
    building: getPlanBuildingName(plan),
    level: getPlanLevelName(plan),
    uri: assetUrl(plan, 'documents') || String(plan?.uri ?? plan?.url ?? '').trim(),
    fileType: String(plan?.file_type ?? plan?.fileType ?? '').trim(),
  };
}

async function toPdfPlanItemsForReport(plans: any[], reserves: any[]) {
  const activePlanIds = new Set(
    reserves
      .map(reserve => getReservePlanId(reserve))
      .filter(Boolean),
  );

  const planItems = plans.map(plan => ({ plan, item: toPdfPlanItem(plan) }));
  const resolvedUris = await resolvePrivateMediaRefs(
    planItems.map(({ item }) => item.uri).filter(Boolean),
    { priority: 'background' },
  );
  return await mapWithConcurrency(planItems, PDF_PLAN_RENDER_CONCURRENCY, async ({ plan, item }) => {
    if (!activePlanIds.has(item.id) || !item.uri) {
      return item;
    }

    const clientUri = resolvedUris.get(item.uri) || (!isRegistryBackedRef(item.uri) ? item.uri : '');
    const renderedUri = clientUri
      ? await getCachedPlanImageForReport(plan, item.uri, clientUri, 720)
      : null;
    return renderedUri
      ? { ...item, uri: renderedUri, fileType: 'image' }
      : item;
  });
}

function getPlanReportUri(plan: any) {
  return assetUrl(plan, 'documents') || String(plan?.uri ?? plan?.url ?? '').trim();
}

function isPdfPlan(plan: any, uri?: string | null) {
  const fileType = String(plan?.file_type ?? plan?.fileType ?? '').toLowerCase();
  const value = String(uri ?? plan?.uri ?? plan?.url ?? '').toLowerCase();
  return fileType === 'pdf' || fileType.includes('pdf') || value.includes('.pdf') || value.includes('application/pdf');
}

function dataUrlToPdfBytes(dataUrl: string) {
  const base64 = dataUrl.split(',')[1] ?? '';
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function preRenderPdfPageToDataUrl(
  pdfUri: string,
  renderWidth: number,
  annotations: unknown = [],
) {
  if (typeof document === 'undefined' || !pdfUri) return null;
  const hasAnnotations = sanitizePlanDrawings(annotations).length > 0;
  try {
    const pdfjs: any = await loadPdfJs();
    const source = pdfUri.startsWith('data:')
      ? { data: dataUrlToPdfBytes(pdfUri) }
      : { url: pdfUri, withCredentials: false };
    const pdfSession = createDedicatedPdfLoadingTask(pdfjs, source);
    try {
      const pdf = await pdfSession.loadingTask.promise;
      const page = await pdf.getPage(1);
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = renderWidth / baseViewport.width;
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(viewport.width);
      canvas.height = Math.round(viewport.height);
      const context = canvas.getContext('2d');
      if (!context) {
        if (hasAnnotations) throw new PlanAnnotationRasterizationError('Canvas is unavailable for annotated PDF export.');
        return null;
      }
      await page.render({ canvasContext: context, viewport }).promise;
      renderPlanAnnotationsToCanvas(context, canvas.width, canvas.height, annotations, 1);
      return canvas.toDataURL('image/jpeg', 0.88);
    } finally {
      await pdfSession.destroy();
    }
  } catch (error) {
    if (hasAnnotations) {
      if (error instanceof PlanAnnotationRasterizationError) throw error;
      throw new PlanAnnotationRasterizationError(undefined, { cause: error });
    }
    return null;
  }
}

function getPlanReportCacheKey(plan: any, sourceUri: string, renderWidth: number) {
  let annotations = '';
  try {
    annotations = JSON.stringify(sanitizePlanDrawings(plan?.annotations ?? []));
  } catch {
    annotations = String(plan?.annotations ?? '');
  }
  return [
    String(plan?.id ?? sourceUri),
    sourceUri,
    String(plan?.updated_at ?? plan?.updatedAt ?? plan?.version ?? ''),
    String(renderWidth),
    annotations,
  ].join('|');
}

function primePlanReportCacheFromPreview(plan: any, sourceUri: string, previewBlob: Blob, renderWidth: number) {
  if (!sourceUri || !previewBlob.size) return;
  const cacheKey = getPlanReportCacheKey(plan, sourceUri, renderWidth);
  if (pdfPlanDataUrlCache.has(cacheKey)) return;
  evictOldestPdfCacheEntry(pdfPlanDataUrlCache, PDF_PLAN_CACHE_LIMIT);
  const previewPromise = (async () => {
    const previewDataUrl = await blobToDataUrl(previewBlob);
    if ((plan?.annotations?.length ?? 0) === 0) return previewDataUrl;
    return await renderPlanImageWithAnnotationsToDataUrl(previewDataUrl, renderWidth, plan.annotations)
      ?? previewDataUrl;
  })();
  pdfPlanDataUrlCache.set(cacheKey, previewPromise);
  void previewPromise.catch(() => {
    if (pdfPlanDataUrlCache.get(cacheKey) === previewPromise) {
      pdfPlanDataUrlCache.delete(cacheKey);
    }
  });
}

async function getCachedPlanImageForReport(plan: any, sourceUri: string, clientUri: string, renderWidth: number) {
  const cacheKey = getPlanReportCacheKey(plan, sourceUri, renderWidth);
  const cached = pdfPlanDataUrlCache.get(cacheKey);
  if (cached) return await cached;

  evictOldestPdfCacheEntry(pdfPlanDataUrlCache, PDF_PLAN_CACHE_LIMIT);
  const renderPromise = (async () => {
    if (isPdfPlan(plan, sourceUri)) {
      return await preRenderPdfPageToDataUrl(clientUri, renderWidth, plan?.annotations);
    }
    const embeddedImage = String(plan?.file_type ?? plan?.fileType).toLowerCase() === 'dxf'
      ? await import('./plan-reserve-workspace/web-dxf').then(module => module.renderWebDxfToDataUrl(clientUri, renderWidth)).catch(() => null)
      : await imageUrlToPdfDataUrl(clientUri);
    if (!embeddedImage || (plan?.annotations?.length ?? 0) === 0) return embeddedImage;
    return await renderPlanImageWithAnnotationsToDataUrl(embeddedImage, renderWidth, plan.annotations)
      ?? embeddedImage;
  })();
  pdfPlanDataUrlCache.set(cacheKey, renderPromise);
  try {
    const rendered = await renderPromise;
    if (!rendered && pdfPlanDataUrlCache.get(cacheKey) === renderPromise) {
      pdfPlanDataUrlCache.delete(cacheKey);
    }
    return rendered;
  } catch (error) {
    if (pdfPlanDataUrlCache.get(cacheKey) === renderPromise) {
      pdfPlanDataUrlCache.delete(cacheKey);
    }
    throw error;
  }
}

async function getPlanImageForReserveReport(plan: any) {
  const uri = getPlanReportUri(plan);
  if (!uri) return null;
  const resolved = await resolvePrivateMediaRefs([uri]);
  const clientUri = resolved.get(uri) || (!isRegistryBackedRef(uri) ? uri : '');
  if (!clientUri) return null;
  return await getCachedPlanImageForReport(plan, uri, clientUri, 720);
}

function makeHistory(action: string, author: string, oldValue?: string, newValue?: string) {
  return {
    id: crypto.randomUUID(),
    action,
    author,
    createdAt: nowISO(),
    ...(oldValue !== undefined ? { oldValue } : {}),
    ...(newValue !== undefined ? { newValue } : {}),
  };
}

function generateReserveId(reserves: any[], lots: any[], lotId?: string) {
  const lot = lots.find(item => item.id === lotId);
  const suffix = () => Math.random().toString(36).slice(2, 5).toUpperCase();
  const existing = new Set(reserves.map(r => String(r.id)));
  const prefix = lot?.code
    ? String(lot.code).toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4)
    : 'RSV';
  let max = 0;
  for (const reserve of reserves) {
    const match = String(reserve.id).match(new RegExp(`^${prefix}-(\\d+)`));
    if (match) max = Math.max(max, Number(match[1]));
  }
  let next = max + 1;
  let candidate = `${prefix}-${String(next).padStart(3, '0')}-${suffix()}`;
  while (existing.has(candidate)) {
    next += 1;
    candidate = `${prefix}-${String(next).padStart(3, '0')}-${suffix()}`;
  }
  return candidate;
}

function safeStorageName(value: string) {
  return String(value || 'fichier')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9._-]/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 120);
}

function formatWebFileSize(size?: number | null) {
  const value = Number(size ?? 0);
  if (!Number.isFinite(value) || value <= 0) return '—';
  if (value < 1024) return `${value} o`;
  if (value < 1024 * 1024) return `${Math.round(value / 1024)} Ko`;
  return `${(value / (1024 * 1024)).toFixed(value >= 10 * 1024 * 1024 ? 0 : 1)} Mo`;
}

function detectWebPlanFileType(file?: File | null): 'pdf' | 'image' | 'dxf' | null {
  if (!file) return null;
  const name = file.name.toLowerCase();
  const mime = file.type.toLowerCase();
  if (mime.includes('pdf') || name.endsWith('.pdf')) return 'pdf';
  if (name.endsWith('.dxf')) return 'dxf';
  if (mime.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(name)) return 'image';
  return null;
}

function detectWebDocumentType(file?: File | null): 'plan' | 'report' | 'technical' | 'photo' | 'other' {
  if (!file) return 'other';
  const name = file.name.toLowerCase();
  const mime = file.type.toLowerCase();
  if (name.includes('plan') && (mime.includes('pdf') || name.endsWith('.pdf'))) return 'plan';
  if (/\.(docx?|pdf)$/i.test(name)) return 'report';
  if (/\.(xlsx?|csv|ods)$/i.test(name)) return 'technical';
  if (mime.startsWith('image/') || /\.(png|jpe?g|webp|gif)$/i.test(name)) return 'photo';
  return 'other';
}

function makeWebLocalStorageKey(prefix: string, profile: Profile | null, selectedProjectId: string) {
  const org = profile?.organization_id ?? profile?.id ?? 'local';
  return `${prefix}:${org}:${selectedProjectId || 'all'}`;
}

function readWebLocalArray(key: string) {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeWebLocalArray(key: string, value: any[]) {
  if (typeof window === 'undefined') return;
  window.localStorage.setItem(key, JSON.stringify(value));
}

// Journal/checklists : mapping lignes Supabase <-> forme d'affichage historique des vues web.
function mergeRealtimeRow(rows: any[], payload: any) {
  const next = payload?.new && Object.keys(payload.new).length ? payload.new : null;
  const oldId = payload?.old?.id ?? next?.id;
  if (payload?.eventType === 'DELETE') {
    return oldId ? rows.filter(row => String(row.id) !== String(oldId)) : rows;
  }
  if (!next?.id) return rows;
  const exists = rows.some(row => String(row.id) === String(next.id));
  return exists
    ? rows.map(row => (String(row.id) === String(next.id) ? { ...row, ...next } : row))
    : [next, ...rows];
}

function journalRowToEntry(row: any) {
  return {
    id: row.id,
    date: row.entry_date ?? row.date ?? '',
    weather: row.weather ?? '',
    weatherTemp: row.weather_temp ?? row.weatherTemp,
    weatherWind: row.weather_wind ?? row.weatherWind,
    weatherCode: row.weather_code ?? row.weatherCode,
    photoUri: row.photo_uri ?? row.photoUri,
    workerCount: row.worker_count ?? row.workerCount ?? 0,
    workDone: row.work_done ?? row.workDone ?? '',
    materials: row.materials ?? '',
    incidents: row.incidents ?? '',
    observations: row.observations ?? '',
    visitors: row.visitors ?? '',
    author: row.author ?? '',
    createdAt: row.created_at ?? row.createdAt ?? '',
    chantierId: row.chantier_id ?? null,
  };
}

function checklistRowToView(row: any) {
  const items = (Array.isArray(row.items) ? row.items : []).map((item: any) => ({
    id: item.id ?? crypto.randomUUID(),
    label: item.label ?? '',
    checked: Boolean(item.done ?? item.checked),
  }));
  const done = items.filter((item: any) => item.checked).length;
  return {
    id: row.id,
    title: row.title ?? '',
    items,
    status: items.length && done === items.length ? 'completed' : done > 0 ? 'in_progress' : 'draft',
    createdAt: row.created_at ?? row.createdAt ?? '',
    createdBy: row.author ?? row.createdBy ?? '',
    chantierId: row.chantier_id ?? null,
  };
}

function checklistItemsToRows(items: any[]) {
  return (items ?? []).map((item: any) => ({
    id: item.id ?? crypto.randomUUID(),
    label: item.label ?? '',
    done: Boolean(item.done ?? item.checked),
  }));
}

async function uploadWebFile(bucket: 'photos' | 'documents', file: File, prefix: string) {
  return uploadRegisteredWebFile(bucket, file, safeStorageName(prefix));
}

// Notifications push vers les utilisateurs mobiles. L'API /api/send-push
// résout elle-même les destinataires (membres du canal, entreprises de la
// réserve), applique les préférences et les heures calmes. Fire-and-forget :
// un échec de push ne doit jamais bloquer ni faire échouer l'action métier.
// Sans ces appels, les actions effectuées depuis le web (réserve créée,
// statut changé, message envoyé) ne notifiaient personne sur mobile.
function triggerWebPush(payload:
  | { type: 'message-created'; messageId: string }
  | { type: 'reserve-created'; reserveId: string }
  | { type: 'reserve-status-changed'; reserveId: string; newStatus?: string; previousStatus?: string }
) {
  void (async () => {
    try {
      const { data: authData } = await supabaseBrowser.auth.getSession();
      const token = authData.session?.access_token;
      if (!token) return;
      await fetch('/api/send-push', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });
    } catch (err: any) {
      console.warn('[web push]', payload.type, err?.message ?? err);
    }
  })();
}

function readStoredStringList(key: string) {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(key);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string') : [];
  } catch {
    return [];
  }
}


function createReserveDraft(projectId: string, plan?: any | null, visit?: any | null, pin?: ReservePinDraft | null): ReserveDraft {
  const firstVisitLocation = getVisitLocations(visit)[0] ?? null;
  const planId = pin?.planId ?? firstVisitLocation?.defaultPlanId ?? firstVisitLocation?.default_plan_id ?? getVisitDefaultPlanId(visit) ?? plan?.id ?? '';
  const planX = normalizePlanPercent(pin?.x);
  const planY = normalizePlanPercent(pin?.y);
  return {
    kind: 'reserve',
    title: '',
    description: '',
    chantierId: getChantierId(visit) || getChantierId(plan) || projectId,
    building: firstVisitLocation?.buildingName ?? firstVisitLocation?.building_name ?? visit?.building ?? plan?.building ?? '',
    buildingId: firstVisitLocation?.buildingId ?? firstVisitLocation?.building_id ?? getPlanBuildingId(plan) ?? '',
    level: visit?.level ?? plan?.level ?? '',
    levelId: getPlanLevelId(plan) ?? '',
    zone: visit?.zone ?? '',
    priority: 'medium',
    status: 'open',
    deadline: getVisitReserveDeadline(visit),
    planId,
    planX,
    planY,
    lotId: '',
    visiteId: visit?.id ?? '',
    companies: [],
    photos: [],
  };
}

function reserveToDraft(reserve: any): ReserveDraft {
  return {
    kind: reserve.kind ?? 'reserve',
    title: reserve.title ?? '',
    description: reserve.description ?? '',
    chantierId: reserve.chantier_id ?? '',
    building: reserve.building ?? '',
    buildingId: reserve.building_id ?? reserve.buildingId ?? '',
    level: reserve.level ?? '',
    levelId: reserve.level_id ?? reserve.levelId ?? '',
    zone: reserve.zone ?? '',
    priority: reserve.priority ?? 'medium',
    status: reserve.status ?? 'open',
    deadline: reserve.deadline ?? '',
    planId: reserve.plan_id ?? '',
    planX: normalizePlanPercent(reserve.plan_x),
    planY: normalizePlanPercent(reserve.plan_y),
    lotId: reserve.lot_id ?? '',
    visiteId: reserve.visite_id ?? '',
    companies: reserveCompanies(reserve),
    photos: Array.isArray(reserve.photos)
      ? reserve.photos.map((photo: any) => ({
          id: String(photo.id ?? crypto.randomUUID()),
          uri: assetUrl(photo, 'photos'),
          name: photo.name ?? 'Photo',
          kind: photo.kind === 'resolution' ? 'resolution' : 'defect',
          existing: true,
          annotations: photoAnnotationsFrom(photo),
          // Objet JSONB d'origine conservé tel quel : base du patch de sauvegarde.
          original: photo,
        })).filter((photo: WebPhotoDraft) => !!photo.uri)
      : (reserve.photo_uri ?? reserve.photoUri)
        ? [{
            id: 'legacy',
            uri: assetUrl({ uri: reserve.photo_uri ?? reserve.photoUri }, 'photos'),
            name: 'Photo',
            kind: 'defect' as const,
            existing: true,
            annotations: photoAnnotationsFrom(reserve),
            original: { id: 'legacy', uri: reserve.photo_uri ?? reserve.photoUri, name: 'Photo' },
          }].filter((photo: WebPhotoDraft) => !!photo.uri)
        : [],
  };
}

function createVisitDraft(projectId: string, conducteur: string, lang: SupportedLang = 'fr'): VisitDraft {
  const date = todayISO();
  const visitType: VisitDraft['visitType'] = 'controle';
  return {
    title: autoVisitTitle(visitType, date, lang),
    chantierId: projectId,
    date,
    startTime: '08:00',
    endTime: '10:00',
    conducteur,
    status: 'planned',
    visitType,
    building: '',
    level: '',
    zone: '',
    defaultPlanId: '',
    visitedLocations: [],
    reserveDeadlineDate: '',
    notes: '',
    checklistItems: makeVisitChecklist(visitType, lang),
    companyIds: [],
    participants: [],
    tags: [],
    recurrence: 'none',
    coverPhoto: null,
  };
}

const WEB_SUPPORT_ORG_KEY = 'buildtrack-web-support-org-v1';
let webSupportOrgId: string | null = (() => {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(WEB_SUPPORT_ORG_KEY);
    return raw ? (JSON.parse(raw) as { id?: string }).id ?? null : null;
  } catch {
    return null;
  }
})();

async function fetchScopedTable<T = any>(
  table: string,
  profile: Profile,
  options: {
    order?: string;
    ascending?: boolean;
    limit?: number;
    scoped?: boolean;
    orgId?: string | null;
    onError?: (table: string, message: string, error?: unknown) => void;
    readList?: (full: () => Promise<T[]>) => Promise<T[]>;
    signal?: AbortSignal;
    onProgress?: () => void;
  } = {},
): Promise<T[]> {
  try {
    const full = () => readWorkspacePages<any>(table, (signal, from, to) => {
      let query = supabaseBrowser.from(table).select('*');
      if (options.scoped !== false) {
        if (profile.role === 'super_admin') {
          const orgId = options.orgId ?? webSupportOrgId;
          if (!orgId) return Promise.resolve({ data: [], error: null });
          query = query.eq('organization_id', orgId);
        } else if (profile.organization_id) {
          query = query.eq('organization_id', profile.organization_id);
        }
      }
      if (table === 'chantiers' || table === 'site_plans' || table === 'photos') {
        query = query.is('deleted_at', null);
      }
      if (options.order) query = query.order(options.order, { ascending: options.ascending ?? false });
      query = query.order('id', { ascending: true });
      query = query.range(from, to);
      return query.abortSignal(signal);
    }, options);
    return await (options.readList ? options.readList(full) : full());
  } catch (error: any) {
    console.warn(`[web] ${table}`, error);
    options.onError?.(table, error?.message ?? String(error), error);
    return [];
  }
}

async function fetchOrgUsers(onError?: (table: string, message: string) => void, signal?: AbortSignal): Promise<Profile[]> {
  try {
    const data = await readSupabase(signal => supabaseBrowser.rpc('get_org_users').abortSignal(signal), { signal });
    return (Array.isArray(data) ? data : []) as Profile[];
  } catch (error: any) {
    console.warn('[web] get_org_users', error);
    onError?.('profiles', error?.message ?? String(error));
    return [];
  }
}

type WebTextPromptRequest = {
  title: string;
  label?: string;
  defaultValue?: string;
  drawSignature?: boolean | 'required';
  resolve: (value: string | null, drawing?: string) => void;
};

// Boîte de saisie maison remplaçant window.prompt (stylée, traduite par le bridge,
// fermable à Échap). Enregistrée par le composant racine ; fallback prompt natif sinon.
let webAskTextImpl: ((title: string, options?: { label?: string; defaultValue?: string }) => Promise<string | null>) | null = null;

function askTextDialog(title: string, options: { label?: string; defaultValue?: string } = {}) {
  if (webAskTextImpl) return webAskTextImpl(title, options);
  if (typeof window === 'undefined') return Promise.resolve<string | null>(null);
  return Promise.resolve(window.prompt(title, options.defaultValue ?? ''));
}

function TextPromptDialog({ request, onSubmit, onCancel }: {
  request: WebTextPromptRequest;
  onSubmit: (value: string, drawing?: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(request.defaultValue ?? '');
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const drawing = useRef(false);
  const [hasInk, setHasInk] = useState(false);

  function movePen(event: PointerEvent<HTMLCanvasElement>, start = false) {
    const pad = event.currentTarget;
    const bounds = pad.getBoundingClientRect();
    const context = pad.getContext('2d');
    if (!context) return;
    const x = (event.clientX - bounds.left) * pad.width / bounds.width;
    const y = (event.clientY - bounds.top) * pad.height / bounds.height;
    if (start) {
      drawing.current = true;
      pad.setPointerCapture(event.pointerId);
      context.beginPath();
      context.moveTo(x, y);
      context.lineWidth = 3;
      context.lineCap = 'round';
      context.strokeStyle = '#003082';
    } else if (drawing.current) {
      context.lineTo(x, y);
      context.stroke();
      setHasInk(true);
    }
  }
  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onCancel();
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onCancel]);
  return (
    <div className={styles.modalBackdrop} role="dialog" aria-modal="true" style={{ zIndex: 250 }}>
      <form
        className={styles.modalPanel}
        style={{ maxWidth: 420 }}
        onMouseDown={event => event.stopPropagation()}
        onSubmit={event => {
          event.preventDefault();
          onSubmit(value.trim(), hasInk ? canvas.current?.toDataURL('image/png') : undefined);
        }}
      >
        <h3>{request.title}</h3>
        <label className={styles.fullSpan}>
          {request.label ? <span>{request.label}</span> : null}
          <input autoFocus value={value} onChange={event => setValue(event.target.value)} />
        </label>
        {request.drawSignature && (
          <div className={styles.stack}>
            <p>{request.drawSignature === 'required'
              ? 'Tracez votre signature avec le doigt ou la souris.'
              : 'Tracez votre signature avec le doigt ou la souris. Si vous laissez le cadre vide, le nom saisi sera utilisé.'}</p>
            <canvas ref={canvas} width={600} height={220} aria-label="Cadre de signature manuscrite"
              style={{ width: '100%', height: 'auto', touchAction: 'none', background: '#fff', border: '1px solid #b5c4d5', borderRadius: 8 }}
              onPointerDown={event => movePen(event, true)} onPointerMove={event => movePen(event)}
              onPointerUp={() => { drawing.current = false; }} onPointerCancel={() => { drawing.current = false; }}
              onLostPointerCapture={() => { drawing.current = false; }} />
            <button type="button" disabled={!hasInk} onClick={() => {
              canvas.current?.getContext('2d')?.clearRect(0, 0, 600, 220);
              setHasInk(false);
            }}>Effacer le tracé</button>
          </div>
        )}
        <div className={styles.modalActions}>
          <button type="button" onClick={onCancel}>Annuler</button>
          <button type="submit" disabled={Boolean(request.drawSignature && (!value.trim() || (request.drawSignature === 'required' && !hasInk)))}>Valider</button>
        </div>
      </form>
    </div>
  );
}

export default function BuildTrackWebPage() {
  return (
    <Suspense fallback={<BuildTrackAccessLoading language="fr" />}>
      <BuildTrackWebWorkspace />
    </Suspense>
  );
}

function BuildTrackWebWorkspace() {
  const [authLoadGuard] = useState(createAuthScopedLoadGuard);
  const [planListLease, setPlanListLease] = useState<ReturnType<typeof authLoadGuard.begin> | null>(null);
  const planWatcher = useRef<ReturnType<typeof watchPlanLists>>(null);
  const [visibleLists] = useState(() => createWorkspaceVisibleSync(planReaderV2, (params, signal) =>
    supabaseBrowser.rpc('mobile_sync_visible_v2', params).abortSignal(signal), {
      organizationId: process.env.NEXT_PUBLIC_PLAN_SYNC_V3_ORG,
      async getSession() {
        const { data, error } = await supabaseBrowser.auth.getSession();
        return error ? null : data.session;
      },
    }));
  const authenticatedWorkspace = useAuthenticatedWorkspaceSession({
    onAuthenticatedUserChange: authLoadGuard.setAuthenticatedUser,
  });
  const session = authenticatedWorkspace.state.status === 'authenticated'
    ? authenticatedWorkspace.state.session
    : null;
  const authUser = authenticatedWorkspace.state.status === 'authenticated'
    ? authenticatedWorkspace.state.user
    : null;
  const authUserIdRef = useRef<string | null>(authUser?.id ?? null);
  authUserIdRef.current = authUser?.id ?? null;
  const [supportOrg, setSupportOrg] = useState<{ id: string; name: string } | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = window.localStorage.getItem(WEB_SUPPORT_ORG_KEY);
      return raw ? JSON.parse(raw) as { id: string; name: string } : null;
    } catch {
      return null;
    }
  });
  const [profile, setProfile] = useState<Profile | null>(null);
  const [data, setData] = useState<WebState>(EMPTY_DATA);
  const workspaceSnapshotRef = useRef({ profile, data });
  workspaceSnapshotRef.current = { profile, data };
  const [loadedTables, setLoadedTables] = useState<string[]>([]);
  const [failedLoadTables, setFailedLoadTables] = useState<string[]>([]);
  const readQueueRef = useRef<ReturnType<typeof createWorkspaceReadQueue> | null>(null);
  const [offlineSnapshotAt, setOfflineSnapshotAt] = useState<number | null>(null);
  const outboxOwner = authUser && profile?.id === authUser.id && profile.organization_id ? authUser.id + ':' + profile.organization_id : '';
  const workspaceOwnerRef = useRef(outboxOwner);
  workspaceOwnerRef.current = outboxOwner;
  const attendanceSettings = useWebAttendanceSettings(outboxOwner);
  const outbox = useWebOutbox(outboxOwner, executeWebOperation);
  const [companyRefreshGuard] = useState(() => createRefreshMergeGuard<any>());
  useEffect(() => { companyRefreshGuard.clear(); }, [companyRefreshGuard, outboxOwner]);
  const previewCacheOwnerRef = useRef<string | null>(null);
  const [storageUsage, setStorageUsage] = useState<StorageUsageGuardrail | null>(null);
  const [activeTab, setActiveTab] = useState<TabId>(() => {
    if (typeof window === 'undefined') return 'dashboard';
    if (process.env.NEXT_PUBLIC_VERCEL_ENV==='preview' && new URLSearchParams(window.location.search).get('choose')==='split') return 'plans';
    const saved = window.localStorage.getItem(WEB_LAST_TAB_KEY);
    if (saved && TABS.some(tab => tab.id === saved) && saved !== 'inventory') return saved as TabId;
    return 'dashboard';
  });
  const activeTabRef = useRef(activeTab); activeTabRef.current = activeTab;
  useEffect(() => { readQueueRef.current?.pump(); }, [activeTab]);
  useEffect(() => { refreshPrivateMediaSession(true); }, [session?.access_token]);
  const previousActiveTabRef = useRef<TabId>('dashboard');
  const reserveHistoryNavigationRef = useRef(false);
  const initialReserveDeepLinkHandledRef = useRef(false);
  const [journalIncident, setJournalIncident] = useState<{ id: string; description: string } | null>(null);
  const [selectedProjectId, setSelectedProjectId] = useState<string>('all');
  const actionOwner = JSON.stringify([outboxOwner, profile?.role, profile?.membership_status,
    profilePermissionsOverride(profile), supportOrg?.id]);
  const statusOwner = useRef(actionOwner);
  statusOwner.current = actionOwner;
  // Keep denials beyond dialog, page, language and project changes. Only a
  // fresh authorized file response for this owner and plan clears the lock.
  const deniedPlanPreviews = useRef(new Set<string>());
  const [pageAction, setPageAction] = useState<{
    open: boolean; owner: string; projectId: string; task: PageTask; context: WebContext;
  } | null>(null);
  const activePdfReaderRef = useRef<WebContext['currentPdf']>(undefined);
  activePdfReaderRef.current = pageAction?.open && pageAction.task === 'plan' && pageAction.owner === actionOwner
    ? pageAction.context.currentPdf : undefined;
  const [previewMatchId, setPreviewMatchId] = useState('');
  const [reviewNotice, setReviewNotice] = useState(false);
  useEffect(() => {
    setPageAction(null);
    setPreviewMatchId('');
    setReviewNotice(false);
  }, [actionOwner]);
  const [selectedReserveId, setSelectedReserveId] = useState<string | null>(null);
  const [searchTarget, setSearchTarget] = useState<{ tab: SearchResultTab; id: string } | null>(null);
  useEffect(() => {
    if (!searchTarget || activeTab !== searchTarget.tab) return;
    const prefix = activeTab === 'planning' ? 'planning-task' : 'search-' + activeTab;
    const row = document.getElementById(prefix + '-' + searchTarget.id);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView({ block: 'center' });
    setSearchTarget(null);
  }, [activeTab, searchTarget]);

  const [alertTaskId, setAlertTaskId] = useState('');
  const [planningCompanyId, setPlanningCompanyId] = useState('');
  useEffect(() => {
    if (activeTab === 'planning' && planningCompanyId) setPlanningCompanyId('');
  }, [activeTab, planningCompanyId]);
  const [correctiveReserve, setCorrectiveReserve] = useState<any>(null);
  useEffect(() => {
    if (activeTab !== 'planning') setCorrectiveReserve(null);
  }, [activeTab]);
  useEffect(() => {
    if (activeTab === 'planning' && alertTaskId) setAlertTaskId('');
  }, [activeTab, alertTaskId]);
  const [reserveDetailRequest, setReserveDetailRequest] = useState<{ id: string; token: number } | null>(null);
  const reserveDetailRequestTokenRef = useRef(0);
  const reserveFilterScopeRef = useRef<string>('all');
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  // Réserve (déjà créée, sans épingle) en cours de localisation : depuis sa
  // fiche, l'utilisateur bascule sur l'onglet Plans et le prochain clic sur le
  // plan pose sa pastille (via moveReservePinWeb). null = pas de placement.
  const [placementReserveId, setPlacementReserveId] = useState<string | null>(null);
  const [selectedChannelId, setSelectedChannelId] = useState<string | null>(null);
  const [messageHistoryRevision, setMessageHistoryRevision] = useState(0);
  // Suivi des messages lus par canal (ISO de la dernière lecture), persisté en
  // localStorage par utilisateur — alimente le badge non-lus de la sidebar et
  // le compteur du titre d'onglet.
  const [lastReadByChannel, setLastReadByChannel] = useState<Record<string, string>>({});
  // Notifie les événements realtime entrants (bannière) sans figer de vieux
  // états dans la closure de l'abonnement Supabase.
  const realtimeEventRef = useRef<((kind: 'message' | 'reserve', row: any) => void) | null>(null);
  const realtimeNoticedIdsRef = useRef<Set<string>>(new Set());
  const baseDocumentTitleRef = useRef<string>('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [priorityFilter, setPriorityFilter] = useState('all');
  const [companyFilter, setCompanyFilter] = useState('all');
  const [buildingFilter, setBuildingFilter] = useState('all');
  const [pinFilter, setPinFilter] = useState('all');
  const [reserveListFilters, setReserveListFilters] = useState<ReserveListFilters>(DEFAULT_RESERVE_LIST_FILTERS);
  const [reserveListSort, setReserveListSort] = useState<ReserveListSort>('date_desc');
  const [search, setSearch] = useState('');
  const [messageDraft, setMessageDraft] = useState('');
  const [reserveModalMode, setReserveModalMode] = useState<'create' | 'edit' | null>(null);
  const [reserveDraft, setReserveDraft] = useState<ReserveDraft>(() => createReserveDraft(''));
  const [editingReserveId, setEditingReserveId] = useState<string | null>(null);
  const reserveEditBase = useRef<{
    row: WebState['reserves'][number];
    draft: ReserveDraft;
    galleryRows: WebState['photos'];
    recovered?: WebQueuedOperation;
  } | null>(null);
  const recoveredPhotoUrls = useRef<string[]>([]);
  const [visitModalOpen, setVisitModalOpen] = useState(false);
  const [visitDraft, setVisitDraft] = useState<VisitDraft>(() => createVisitDraft('', ''));
  const [initialReportLanguage] = useState<SupportedLang | null>(readStoredExportLanguage);
  const [reportLanguage, setReportLanguageState] = useState<SupportedLang>(() => initialReportLanguage ?? getBrowserLang());
  const [hasStoredReportLanguage, setHasStoredReportLanguage] = useState(() => initialReportLanguage !== null);
  const setReportLanguage = useCallback((nextLanguage: SupportedLang) => {
    setReportLanguageState(nextLanguage);
    setHasStoredReportLanguage(true);
    if (typeof window !== 'undefined') window.localStorage.setItem(WEB_EXPORT_LANGUAGE_KEY, nextLanguage);
  }, []);
  const syncReportLanguageWithInterface = useCallback((nextLanguage: SupportedLang) => {
    if (!hasStoredReportLanguage) setReportLanguageState(nextLanguage);
  }, [hasStoredReportLanguage]);
  const [generatingReport, setGeneratingReport] = useState<string | null>(null);
  const searchParams = useSearchParams();
  const portalCompanyId = searchParams.get('portal') ?? '';
  const requestedOprId = searchParams.get('opr') ?? '';
  const requestedChannelId = searchParams.get('channel') ?? '';
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [textPrompt, setTextPrompt] = useState<WebTextPromptRequest | null>(null);
  const searchSheet = useRef<(() => void) | null>(null);
  const desktopTools = useMediaQuery('(min-width: 1181px)', false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() => {
    if (typeof window === 'undefined') return false;
    return window.localStorage.getItem('buildtrack-web-rail-v2') !== 'expanded';
  });
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  // Keep the first server and client render deterministic. Browser and stored
  // preferences are applied after hydration, then the authenticated profile
  // may refine the choice once its workspace data has loaded.
  const [deviceLanguage, setDeviceLanguage] = useState<SupportedLang>('en');
  const [webLanguagePreference, setWebLanguagePreferenceState] = useState<WebLanguagePreference>('auto');
  const [webLang, setWebLangState] = useState<SupportedLang>('en');

  const handleWebLanguagePreferenceChange = useCallback(async (nextPreference: WebLanguagePreference) => {
    const nextDeviceLanguage = getBrowserLang();
    const nextProfileLanguage = nextPreference === 'auto' ? null : nextPreference;
    const nextLang = resolveWebLanguagePreference(nextPreference, nextProfileLanguage, nextDeviceLanguage);
    setDeviceLanguage(nextDeviceLanguage);
    setWebLanguagePreferenceState(nextPreference);
    setWebLangState(nextLang);
    syncReportLanguageWithInterface(nextLang);
    storeWebLanguagePreference(nextPreference, nextLang);

    const profileId = profile?.id ?? authUser?.id;
    if (!profileId) return;
    const { error: languageError } = await supabaseBrowser
      .from('profiles')
      .update({ preferred_language: nextProfileLanguage })
      .eq('id', profileId);
    if (languageError) {
      setError(translateWebStaticText("La langue a été changée localement, mais n'a pas encore pu être synchronisée.", nextLang));
      return;
    }
    setProfile(previous => previous ? { ...previous, preferred_language: nextProfileLanguage } : previous);
    setData(previous => ({
      ...previous,
      profiles: previous.profiles.map(user => user.id === profileId ? { ...user, preferred_language: nextProfileLanguage } : user),
    }));
  }, [authUser?.id, profile?.id, syncReportLanguageWithInterface]);

  const handleWebLangChange = useCallback(async (nextLang: SupportedLang) => {
    await handleWebLanguagePreferenceChange(nextLang);
  }, [handleWebLanguagePreferenceChange]);

  useEffect(() => {
    const nextDeviceLanguage = getBrowserLang();
    const storedPreference = readStoredWebLanguagePreference().preference;
    const nextLanguage = resolveWebLanguagePreference(storedPreference, null, nextDeviceLanguage);
    setDeviceLanguage(nextDeviceLanguage);
    setWebLanguagePreferenceState(storedPreference);
    setWebLangState(nextLanguage);
    syncReportLanguageWithInterface(nextLanguage);
  }, [syncReportLanguageWithInterface]);

  useEffect(() => {
    const nextOwner = authUser?.id ?? null;
    const previousOwner = previewCacheOwnerRef.current;
    if (previousOwner && nextOwner && previousOwner !== nextOwner) {
      void clearPlanPreviewsForUser(previousOwner);
    }
    if (nextOwner) previewCacheOwnerRef.current = nextOwner;
  }, [authUser?.id]);

  useEffect(() => {
    document.documentElement.lang = webLang;
  }, [webLang]);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      const updateDeviceLanguage = () => {
        const nextDeviceLanguage = getBrowserLang();
        setDeviceLanguage(nextDeviceLanguage);
        if (webLanguagePreference === 'auto' && !profile?.preferred_language) {
          setWebLangState(nextDeviceLanguage);
          syncReportLanguageWithInterface(nextDeviceLanguage);
          storeWebLanguagePreference('auto', nextDeviceLanguage);
        }
      };
      window.addEventListener('languagechange', updateDeviceLanguage);
      return () => window.removeEventListener('languagechange', updateDeviceLanguage);
    }
    return undefined;
  }, [profile?.preferred_language, syncReportLanguageWithInterface, webLanguagePreference]);

  const i18n = useMemo<WebI18nValue>(() => ({
    lang: webLang,
    languagePreference: webLanguagePreference,
    deviceLanguage,
    locale: localeForLang(webLang),
    t: createWebT(webLang),
    setLang: handleWebLangChange,
    setLanguagePreference: handleWebLanguagePreferenceChange,
  }), [deviceLanguage, handleWebLangChange, handleWebLanguagePreferenceChange, webLang, webLanguagePreference]);
  const { t } = i18n;
  const isWarehouseWebUser = profile?.role === 'magasinier';
  const isOrgAdminWebUser = String(profile?.role ?? '').toLowerCase() === 'admin';
  const isPlatformAdminWebUser = profile?.role === 'super_admin';
  const isConducteurWebUser = String(profile?.role ?? '').toLowerCase() === 'conducteur';
  const visibleNavigationGroups: { label: string; items: NavigationTab[] }[] = isWarehouseWebUser
    ? [{ label: 'Navigation', items: ['inventory', 'settings'] }]
    : isPlatformAdminWebUser && !supportOrg
      ? [{ label: 'Navigation', items: ['admin'] }]
    : isPlatformAdminWebUser || isOrgAdminWebUser
      ? [{ label: 'Navigation', items: ['admin', 'dashboard', 'plans', 'reserves', 'terrain'] }]
    : isConducteurWebUser
      ? [{ label: 'Navigation', items: ['dashboard', 'plans', 'reserves', 'terrain'] }]
      : [{ label: 'Navigation', items: ['dashboard', 'plans', 'reserves', 'messages', 'terrain'] }];

  useEffect(() => {
    if (isWarehouseWebUser && activeTab !== 'inventory' && activeTab !== 'settings') {
      setActiveTab('inventory');
      setMobileNavOpen(false);
    }
  }, [activeTab, isWarehouseWebUser]);

  useEffect(() => {
    if (typeof window === 'undefined' || !isOrgAdminWebUser) return;
    const saved = window.localStorage.getItem(WEB_LAST_TAB_KEY);
    if (!saved) {
      setActiveTab('admin');
      setMobileNavOpen(false);
    }
  }, [isOrgAdminWebUser]);

  useEffect(() => {
    if (!isPlatformAdminWebUser || supportOrg) return;
    setActiveTab('admin');
    setMobileNavOpen(false);
  }, [isPlatformAdminWebUser, supportOrg]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    window.localStorage.setItem('buildtrack-web-rail-v2', sidebarCollapsed ? 'compact' : 'expanded');
  }, [sidebarCollapsed]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isWarehouseWebUser) return;
    window.localStorage.setItem(WEB_LAST_TAB_KEY, activeTab);
  }, [activeTab, isWarehouseWebUser]);

  const workspaceUserIdRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const nextUserId = authUser?.id ?? null;
    const previousUserId = workspaceUserIdRef.current;
    if (previousUserId === nextUserId) return;
    workspaceUserIdRef.current = nextUserId;
    visibleLists.reset();
    resetPrivateMedia();
    setLoadedTables([]); setFailedLoadTables([]);

    if (previousUserId !== undefined || !nextUserId) {
      setProfile(null);
      setData(EMPTY_DATA);
      setOfflineSnapshotAt(null);
      setStorageUsage(null);
      setError('');
      setNotice('');
      setSyncing(false);
      setSaving(false);
      setLastReadByChannel({});
      setMessageDraft('');
    }
    setLoading(Boolean(nextUserId));
  }, [authUser?.id]);

  useEffect(() => {
    if (!session?.user) {
      setLoading(false);
      return;
    }
    loadEverything(session.user);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.user?.id]);

  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 4000);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    webAskTextImpl = (title, options = {}) => new Promise<string | null>(resolve => {
      setTextPrompt({ title, label: options.label, defaultValue: options.defaultValue, resolve });
    });
    return () => {
      webAskTextImpl = null;
    };
  }, []);

  function resolveTextPrompt(value: string | null, drawing?: string) {
    if (!textPrompt) return;
    textPrompt.resolve(value, drawing);
    setTextPrompt(null);
  }

  // Realtime : les messages et réserves modifiés ailleurs (mobile, autres postes)
  // apparaissent sans devoir cliquer sur Synchroniser.
  // Bannière sur événement realtime entrant. Réassigné à chaque rendu pour
  // capturer l'état courant (onglet actif, canal ouvert, profil) sans figer la
  // closure de l'abonnement. Dédupliqué par id (l'echo realtime de nos propres
  // insertions est écarté en amont : la ligne existe déjà dans le state).
  realtimeEventRef.current = (kind, row) => {
    if (!row?.id) return;
    const noticedKey = `${kind}:${row.id}`;
    if (realtimeNoticedIdsRef.current.has(noticedKey)) return;
    realtimeNoticedIdsRef.current.add(noticedKey);
    if (realtimeNoticedIdsRef.current.size > 500) {
      realtimeNoticedIdsRef.current = new Set(Array.from(realtimeNoticedIdsRef.current).slice(-200));
    }
    const myName = profile?.name || authUser?.email || '';
    if (kind === 'message') {
      if (sameName(row.sender, myName)) return;
      const viewingChannel = activeTab === 'messages'
        && selectedChannelId === row.channel_id
        && typeof document !== 'undefined'
        && !document.hidden;
      if (viewingChannel) return;
      const preview = String(row.content ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
      setNotice(`💬 ${row.sender ?? 'Message'} — ${preview || 'Nouveau message'}`);
    } else {
      const title = String(row.title ?? '').trim().slice(0, 80);
      setNotice(`🔔 Nouvelle réserve — ${title || row.id}`);
    }
  };

  useEffect(() => {
    if (!session?.user?.id || !profile?.organization_id || session.user.id !== profile.id) return;
    const orgFilter = `organization_id=eq.${profile.organization_id}`;
    if (profile.role === 'magasinier') {
      const warehouseChannel = supabaseBrowser
        .channel(`web-live-inventory-${session.user.id}`)
        .on('postgres_changes' as any, { event: '*', schema: 'public', table: 'inventory_products', filter: orgFilter }, (payload: any) => {
          setData(prev => ({ ...prev, inventoryProducts: mergeRealtimeRow(prev.inventoryProducts, payload) }));
        })
        .on('postgres_changes' as any, { event: '*', schema: 'public', table: 'inventory_movements', filter: orgFilter }, (payload: any) => {
          setData(prev => ({ ...prev, inventoryMovements: mergeRealtimeRow(prev.inventoryMovements, payload) }));
        })
        .subscribe();
      return () => { supabaseBrowser.removeChannel(warehouseChannel); };
    }
    let active = true;
    const channel = supabaseBrowser
      .channel('web-live')
      .on('postgres_changes' as any, { event: '*', schema: 'public', table: 'messages', filter: orgFilter }, (payload: any) => {
        setData(prev => {
          const incoming = payload?.eventType === 'INSERT' ? payload?.new : null;
          if (incoming?.id && !prev.messages.some((m: any) => m.id === incoming.id)) {
            queueMicrotask(() => realtimeEventRef.current?.('message', incoming));
          }
          return { ...prev, messages: mergeRealtimeRow(prev.messages, payload) };
        });
      });
    if (!visibleLists.delegates(profile)) {
      channel.on('postgres_changes' as any, { event: '*', schema: 'public', table: 'reserves', filter: orgFilter }, (payload: any) => {
        setData(prev => {
          if (!active || authUserIdRef.current !== profile.id || visibleLists.delegates(workspaceSnapshotRef.current.profile)) return prev;
          const incoming = payload?.eventType === 'INSERT' ? payload?.new : null;
          if (incoming?.id && ![...prev.reserves, ...prev.deletedReserves].some((r: any) => r.id === incoming.id)) {
            queueMicrotask(() => { if (active) realtimeEventRef.current?.('reserve', incoming); });
          }
          const merged = mergeRealtimeRow([...prev.reserves, ...prev.deletedReserves], payload);
          const visible = visibleReservesForProfile(merged, profile, prev.companies);
          return {
            ...prev,
            reserves: visible.filter((reserve: any) => !isReserveDeleted(reserve)),
            deletedReserves: visible.filter((reserve: any) => isReserveDeleted(reserve)),
          };
        });
      });
    }
    channel
      .on('postgres_changes' as any, { event: '*', schema: 'public', table: 'inventory_products', filter: orgFilter }, (payload: any) => {
        setData(prev => ({ ...prev, inventoryProducts: mergeRealtimeRow(prev.inventoryProducts, payload) }));
      })
      .on('postgres_changes' as any, { event: '*', schema: 'public', table: 'inventory_movements', filter: orgFilter }, (payload: any) => {
        setData(prev => ({ ...prev, inventoryMovements: mergeRealtimeRow(prev.inventoryMovements, payload) }));
      })
      .subscribe();
    return () => {
      active = false;
      supabaseBrowser.removeChannel(channel);
    };
  }, [session?.user?.id, profile?.id, profile?.organization_id, profile?.role, visibleLists]);

  useEffect(() => {
    if (!planListLease || !profile || !authUser?.id) return;
    const userId = authUser.id;
    const current = () => planListLease.isCurrent() && !planListLease.signal.aborted &&
      authUserIdRef.current === userId && statusOwner.current === actionOwner &&
      sameWorkspaceAuthority(workspaceSnapshotRef.current.profile,profile);
    const discard = () => void visibleLists.store(() => clearWorkspaceSnapshot(userId)).catch(() => undefined);
    const watcher = watchPlanLists(visibleLists,profile,userId,planListLease,{
      current,
      denied() {
        discard();
        planWatcher.current = null;
        setPlanListLease(null);
        setData(previous => ({
          ...previous,sitePlans:[],reserves:[],deletedReserves:[],
          photos:previous.photos.filter(photo => !(photo.reserve_id ?? photo.reserveId)),
        }));
        setSelectedPlanId(null);
        setSelectedReserveId(null);
        setPageAction(null);
        setLoadedTables(previous => previous.filter(table => table !== 'site_plans' && table !== 'reserves'));
        setFailedLoadTables(previous => [...new Set([...previous,'site_plans','reserves'])]);
      },
      publish(rows,sitePlans) {
        const before = workspaceSnapshotRef.current.data;
        const visible = visibleReservesForProfile(rows,profile,before.companies);
        const reserves = visible.filter(row => !isReserveDeleted(row));
        const deletedReserves = visible.filter(isReserveDeleted);
        const changedPlans = !samePlanRows(before.sitePlans,sitePlans);
        const changedReserves = !samePlanRows(before.reserves,reserves) || !samePlanRows(before.deletedReserves,deletedReserves);
        if (!changedPlans && !changedReserves) return;
        const lostPlans = lostVisibleRows(before.sitePlans,sitePlans);
        if (lostPlans) setPageAction(null);
        if (lostVisibleRows(before.reserves,reserves) || lostPlans) discard();
        else void visibleLists.store(async () => {
          const entry = await readWorkspaceSnapshot<{ profile: Profile; workspace: Partial<WebState> }>(userId);
          if (!entry) return;
          if (!current() || !sameWorkspaceAuthority(entry.snapshot.profile,profile)) return clearWorkspaceSnapshot(userId);
          const workspace = {...entry.snapshot.workspace,reserves,sitePlans};
          await writeWorkspaceSnapshot(userId,{profile:entry.snapshot.profile,workspace},entry.savedAt);
        }).catch(discard);
        if (changedReserves) {
          const known = new Set([...before.reserves,...before.deletedReserves].map(row => row.id));
          const incoming = reserves.find(row => !known.has(row.id));
          if (incoming) realtimeEventRef.current?.('reserve',incoming);
          setSelectedReserveId(id => id && reserves.some(row => row.id === id) ? id : null);
        }
        if (changedPlans) setSelectedPlanId(id => id && sitePlans.some(row => row.id === id) ? id : sitePlans[0]?.id ?? null);
        const visibleIds = new Set(visible.map(row => row.id));
        setData(previous => ({
          ...previous,
          ...(changedReserves ? {reserves,deletedReserves} : {}),
          ...(changedPlans ? {sitePlans} : {}),
          ...(changedReserves ? {
            photos: previous.photos.filter(photo => {
              const reserveId = photo.reserve_id ?? photo.reserveId;
              return reserveId ? visibleIds.has(reserveId) : profile.role !== 'sous_traitant';
            }),
          } : {}),
        }));
      },
    });
    planWatcher.current = watcher;
    return () => { watcher?.stop(); planWatcher.current = null; };
  }, [planListLease,profile,authUser?.id,actionOwner,visibleLists]);

  // Persistance du suivi de lecture des messages (par utilisateur).
  useEffect(() => {
    const userId = session?.user?.id;
    if (!userId || typeof window === 'undefined') return;
    try {
      const raw = window.localStorage.getItem(`buildtrack-web-last-read-v1-${userId}`);
      if (raw) setLastReadByChannel(previous => mergeMessageReadState(previous, JSON.parse(raw)));
    } catch {}
  }, [session?.user?.id]);
  useEffect(() => {
    const userId = session?.user?.id;
    if (!userId || typeof window === 'undefined') return;
    if (!Object.keys(lastReadByChannel).length) return;
    try {
      window.localStorage.setItem(`buildtrack-web-last-read-v1-${userId}`, JSON.stringify(lastReadByChannel));
    } catch {}
  }, [lastReadByChannel, session?.user?.id]);

  // Première session : tous les canaux partent « lus maintenant » pour ne pas
  // afficher des centaines de non-lus historiques au premier chargement.
  // F5 / fermeture d'onglet pendant une saisie de modale : avertir avant de perdre le brouillon.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      if (reserveModalMode || visitModalOpen) {
        event.preventDefault();
        event.returnValue = '';
      }
    }
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [reserveModalMode, visitModalOpen]);

  async function loadEverything(user: SupabaseUser, opts: { background?: boolean } = {}) {
    const loadLease = authLoadGuard.begin(user.id);
    setPlanListLease(null);
    const companyReadRevision = companyRefreshGuard.checkpoint();
    if (!loadLease.isCurrent()) return;
    if (opts.background) setSyncing(true);
    else setLoading(true);
    setError('');
    let loadT = t;
    const deadline = workspaceReadDeadline(loadLease.cancel);
    setFailedLoadTables([]);
    const failedTables: string[] = [];
    const onError = (table: string) => {
      if (!failedTables.includes(table)) failedTables.push(table);
      if (loadLease.isCurrent()) {
        setFailedLoadTables([...failedTables]);
        setError(loadT('sync.partialLoad', { tables: failedTableList(loadT, failedTables) }));
      }
    };
    let liveLists = planReaderV2 || visibleLists.delegates(workspaceSnapshotRef.current.profile);
    let invalidated = false;
    function invalidateOfflineSnapshot() {
      if (!liveLists || invalidated || !loadLease.isCurrent()) return;
      invalidated = true;
      void visibleLists.store(() => clearWorkspaceSnapshot(user.id)).catch(() => undefined);
    }
    function saveOfflineSnapshot(loadedProfile: Profile, workspace: Partial<WebState>) {
      if (failedTables.length || !loadedProfile.organization_id || loadedProfile.role === 'super_admin') return;
      // Never store administrative directories, deleted records, or remote media responses.
      const { chantiers, reserves, sitePlans, companies, visites, messages, channels, lots, tasks,
        incidents, oprs, timeEntries, journalEntries, checklists, inventoryProducts, inventoryMovements } = workspace;
      const snapshot = { profile: loadedProfile, workspace: { chantiers, reserves, sitePlans, companies, visites,
        messages, channels, lots, tasks, incidents, oprs, timeEntries, journalEntries, checklists, inventoryProducts, inventoryMovements } };
      void visibleLists.store(() => writeWorkspaceSnapshot(user.id, snapshot)).then(() => {
        if (authUserIdRef.current !== user.id) return visibleLists.store(() => clearWorkspaceSnapshot(user.id));
        const pending = pendingForegroundRead();
        if (pending) return pending.then(() => {
          if (authUserIdRef.current === user.id) return warmOfflineWorkspace();
        });
        return warmOfflineWorkspace();
      }).catch(() => undefined);
    }
    try {
      if (!navigator.onLine) {
        const entry = await visibleLists.store(() => readWorkspaceSnapshot<{ profile: Profile; workspace: Partial<WebState> }>(user.id)).catch(() => null);
        if (!loadLease.isCurrent()) return;
        if (!entry || entry.snapshot.profile.id !== user.id) {
          setError('Ouvrez ce chantier en ligne avant sa première utilisation hors connexion.');
          return;
        }
        const { workspace, profile: savedProfile } = entry.snapshot;
        const available = Object.fromEntries(Object.entries(workspace).filter(([, rows]) => Array.isArray(rows)));
        setProfile(savedProfile);
        setData({ ...EMPTY_DATA, ...available });
        setSelectedProjectId(previous => workspace.chantiers?.some(project => project.id === previous) ? previous : workspace.chantiers?.[0]?.id ?? 'all');
        setOfflineSnapshotAt(entry.savedAt);
        return;
      }
      // Only bootstrap from disk on first access. A live workspace is already
      // in memory. An authority change below will clear it and load fresh rows.
      const cachedWorkspace = workspaceSnapshotRef.current.profile?.id === user.id ? null
        : boundedRead(() => visibleLists.store(() => readWorkspaceSnapshot<{ profile: Profile; workspace: Partial<WebState> }>(user.id)), { timeoutMs: 500, retries: 0 }).catch(() => null);
      let profileRows = await readSupabase(signal => supabaseBrowser.rpc('get_profile_for_current_user').abortSignal(signal), { signal: loadLease.signal });
      let profileError: any = null;
      if (!loadLease.isCurrent()) return;
      if (profileError) throw profileError;
      if (!Array.isArray(profileRows) || profileRows.length === 0) {
        const { error: ensureError } = await supabaseBrowser.rpc('ensure_current_user_profile', {
          p_name: user.user_metadata?.full_name ?? null,
        });
        if (!loadLease.isCurrent()) return;
        if (ensureError) throw ensureError;
        const refreshed = await readSupabase(signal => supabaseBrowser.rpc('get_profile_for_current_user').abortSignal(signal), { signal: loadLease.signal });
        if (!loadLease.isCurrent()) return;
        profileRows = refreshed;
      }
      const loadedProfile = ((Array.isArray(profileRows) ? profileRows[0] : null) ?? null) as Profile | null;
      if (loadedProfile) liveLists = planReaderV2 || visibleLists.delegates(loadedProfile);
      if (!loadedProfile || (liveLists && loadedProfile.id !== user.id)) {
        if (liveLists) {
          visibleLists.reset();
          invalidateOfflineSnapshot();
          setData(EMPTY_DATA); setProfile(null);
        }
        setError(t('login.missingProfile'));
        setFailedLoadTables(['profiles']);
        return;
      }

      // React may not have committed the restored table list when the queue starts.
      let readyTables = loadedTables;
      if (!sameWorkspaceAuthority(workspaceSnapshotRef.current.profile, loadedProfile)) {
        visibleLists.reset();
        readyTables = [];
        setLoadedTables(readyTables); setData(EMPTY_DATA);
        const cached = await cachedWorkspace;
        if (!loadLease.isCurrent()) return;
        if (workspaceSnapshotRef.current.profile?.id === user.id ||
            (cached && !sameWorkspaceAuthority(cached.snapshot.profile, loadedProfile))) invalidateOfflineSnapshot();
        if (cached && sameWorkspaceAuthority(cached.snapshot.profile, loadedProfile)) {
          const available = Object.fromEntries(Object.entries(cached.snapshot.workspace).filter(([, rows]) => Array.isArray(rows)));
          setData({ ...EMPTY_DATA, ...available });
          const tableNames: Record<string, string> = { sitePlans: 'site_plans', timeEntries: 'time_entries', journalEntries: 'journal_entries', inventoryProducts: 'inventory_products', inventoryMovements: 'inventory_movements' };
          readyTables = Object.keys(available).map(key => tableNames[key] ?? key);
          setLoadedTables(readyTables);
          setSelectedProjectId(previous => cached.snapshot.workspace.chantiers?.some(project => project.id === previous) ? previous : cached.snapshot.workspace.chantiers?.[0]?.id ?? 'all');
        }
      }
      const storedPreference = readStoredWebLanguagePreference();
      const profileLanguage = loadedProfile.preferred_language ? normalizeLang(loadedProfile.preferred_language) : null;
      const nextPreference: WebLanguagePreference = storedPreference.hasStored
        ? storedPreference.preference
        : profileLanguage ?? 'auto';
      const nextDeviceLanguage = getBrowserLang();
      const preferredLang = resolveWebLanguagePreference(nextPreference, profileLanguage, nextDeviceLanguage);
      loadT = createWebT(preferredLang);
      setDeviceLanguage(nextDeviceLanguage);
      setWebLanguagePreferenceState(nextPreference);
      if (preferredLang !== webLang) {
        setWebLangState(preferredLang);
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(WEB_LANGUAGE_LEGACY_KEY, preferredLang);
        }
      }
      syncReportLanguageWithInterface(preferredLang);
      setProfile({ ...loadedProfile, preferred_language: profileLanguage });
      setOfflineSnapshotAt(null);
      setLastReadByChannel(previous => mergeMessageReadState(
        loadedProfile.last_read_by_channel,
        previous,
      ));
      // The authoritative role is now known. Reveal the workspace immediately
      // and keep the wider data refresh visible as a non-blocking sync.
      setLoading(false);
      setSyncing(true);

      if (loadedProfile.role === 'magasinier') {
        setActiveTab('inventory');
        const [chantiers, companies, organizations, notificationPreferences, inventoryProducts, inventoryMovements] = await Promise.all([
          fetchScopedTable('chantiers', loadedProfile, { signal: loadLease.signal, order: 'created_at', onError }),
          fetchScopedTable('companies', loadedProfile, { signal: loadLease.signal, order: 'name', ascending: true, onError }),
          fetchScopedTable<Organization>('organizations', loadedProfile, { signal: loadLease.signal, order: 'name', ascending: true, scoped: false, onError }),
          fetchScopedTable('notification_preferences', loadedProfile, { signal: loadLease.signal, scoped: false, onError }),
          fetchScopedTable('inventory_products', loadedProfile, { signal: loadLease.signal, order: 'reference', ascending: true, onError }),
          fetchScopedTable('inventory_movements', loadedProfile, { signal: loadLease.signal, order: 'created_at', ascending: false, onError }),
        ]);
        if (!loadLease.isCurrent()) return;
        setStorageUsage(null);
        const warehouseData = {
          ...EMPTY_DATA,
          chantiers,
          companies,
          organizations,
          notificationPreferences,
          inventoryProducts,
          inventoryMovements,
        };
        const names: Record<string, string> = { chantiers: 'chantiers', companies: 'companies', organizations: 'organizations', notificationPreferences: 'notification_preferences', inventoryProducts: 'inventory_products', inventoryMovements: 'inventory_movements' };
        setLoadedTables(Object.values(names).filter(table => !failedTables.includes(table)));
        setData(previous => Object.fromEntries(Object.entries(warehouseData).map(([key, value]) => [key, failedTables.includes(names[key]) ? previous[key as keyof WebState] : value])) as WebState);
        saveOfflineSnapshot(loadedProfile, warehouseData);
        setSelectedProjectId(prev => prev !== 'all' && chantiers.some((chantier: any) => chantier.id === prev) ? prev : chantiers[0]?.id ?? 'all');
        if (failedTables.length) {
          setError(loadT('sync.partialInventoryLoad', { tables: failedTableList(loadT, failedTables) }));
        }
        return;
      }

      const plansReady = workspaceTablesForTab('plans').every(table => readyTables.includes(table));
      const queue = createWorkspaceReadQueue(table => workspaceTablesForTab(activeTabRef.current).includes(table) ? 10 :
        ['chantiers', 'reserves', 'companies', 'site_plans'].includes(table) ? 5 :
        activeTabRef.current==='plans' && ['storage_usage','photos','messages'].includes(table) ? -1 : 0, 4, plansReady, liveLists);
      readQueueRef.current = queue;
      // Storage usage is informational and must never hold the workspace open.
      void queue.run('storage_usage', () => readSupabase(signal => (supabaseBrowser as any).rpc('get_storage_usage_guardrail', {
        p_warning_mb: 850, p_critical_mb: 950,
      }).abortSignal(signal), { signal: loadLease.signal, timeoutMs: 6_000, retries: 0 })).then(value => {
        if (loadLease.isCurrent()) setStorageUsage(value as StorageUsageGuardrail);
      }).catch(() => { if (loadLease.isCurrent()) setStorageUsage(null); });

      const readTable = (table: string, key: keyof WebState, options: any = {}, enabled = true) => publishWhenCurrent(queue.run(table, async () => {
        let failed = false;
        let denied = false;
        const reportError = (name: string, _message?: string, error?: unknown) => {
          failed = true;
          onError(name);
          if (!liveLists || !loadLease.isCurrent() || !isVisibleReadDenied(error)) return;
          if (table !== 'site_plans' && table !== 'reserves' && table !== 'companies') return;
          denied = true;
          // Do not retain earlier rows or restore a saved copy after a refusal.
          invalidateOfflineSnapshot();
          if (table === 'site_plans') {
            setData(previous => ({ ...previous, sitePlans: [] }));
            setSelectedPlanId(null);
          } else if (table === 'reserves' || loadedProfile.role === 'sous_traitant') {
            setData(previous => ({ ...previous, reserves: [], deletedReserves: [] }));
            setSelectedReserveId(null);
          }
        };
        const rows = !enabled ? [] : table === 'profiles'
          ? await fetchOrgUsers(reportError, loadLease.signal)
          : await fetchScopedTable(table, loadedProfile, {
              ...options, onError: reportError, signal: loadLease.signal, onProgress: deadline.progress,
              readList: (full: () => Promise<any[]>) =>
                visibleLists.read(table, loadedProfile, user.id, loadLease, options, full, deadline.progress),
            });
        if (denied) return [];
        if (failed) {
          const previous = workspaceSnapshotRef.current;
          return sameWorkspaceAuthority(previous.profile, loadedProfile) ? previous.data[key] : [];
        }
        if (loadLease.isCurrent() && table !== 'reserves') setLoadedTables(previous => previous.includes(table) ? previous : [...previous, table]);
        return rows;
      }), loadLease, rows => {
        if (table === 'reserves' || failedTables.includes(table)) return;
        setData(previous => ({ ...previous, [key]: table === 'companies' ? companyRefreshGuard.merge(rows, companyReadRevision) : rows }));
        if (table === 'chantiers') setSelectedProjectId(previous => previous !== 'all' && rows.some((row: any) => row.id === previous) ? previous : rows[0]?.id ?? 'all');
        if (table === 'site_plans') {
          if (liveLists && lostVisibleRows(workspaceSnapshotRef.current.data.sitePlans, rows)) invalidateOfflineSnapshot();
          setSelectedPlanId(previous => previous && rows.some((row: any) => row.id === previous) ? previous : rows[0]?.id ?? null);
        }
      });
      const chantiersPromise = readTable('chantiers', 'chantiers', {"order":"created_at"}, true);
      const reservesPromise = readTable('reserves', 'reserves', {"order":"created_at"}, true);
      const sitePlansPromise = readTable('site_plans', 'sitePlans', {"order":"created_at"}, true);
      const companiesPromise = readTable('companies', 'companies', {"order":"name","ascending":true}, true);
      const organizationsPromise = readTable('organizations', 'organizations', {"order":"name","ascending":true,"scoped":false}, true);
      const visitesPromise = readTable('visites', 'visites', {"order":"created_at"}, true);
      const messagesPromise = readTable('messages', 'messages', {"order":"created_at","ascending":false,"limit":800}, true);
      const channelsPromise = readTable('channels', 'channels', {"order":"created_at"}, true);
      const profilesPromise = readTable('profiles', 'profiles', {}, true);
      const lotsPromise = readTable('lots', 'lots', {"order":"name","ascending":true}, true);
      const tasksPromise = readTable('tasks', 'tasks', {"order":"created_at"}, true);
      const incidentsPromise = readTable('incidents', 'incidents', {"order":"created_at"}, true);
      const documentsPromise = readTable('documents', 'documents', {"order":"uploaded_at"}, loadedProfile.role !== 'sous_traitant');
      const photosPromise = readTable('photos', 'photos', {"order":"taken_at","scoped":false}, true);
      const oprsPromise = readTable('oprs', 'oprs', {"order":"created_at"}, true);
      const timeEntriesPromise = readTable('time_entries', 'timeEntries', {"order":"created_at"}, true);
      const regulatoryDocsPromise = readTable('regulatory_docs', 'regulatoryDocs', {"order":"created_at"}, loadedProfile.role !== 'sous_traitant');
      const notificationPreferencesPromise = readTable('notification_preferences', 'notificationPreferences', {"scoped":false}, true);
      const journalEntriesPromise = readTable('journal_entries', 'journalEntries', {"order":"entry_date"}, true);
      const checklistsPromise = readTable('checklists', 'checklists', {"order":"created_at"}, true);
      const inventoryProductsPromise = readTable('inventory_products', 'inventoryProducts', {"order":"reference","ascending":true}, canViewInventory(loadedProfile));
      const inventoryMovementsPromise = readTable('inventory_movements', 'inventoryMovements', {"order":"created_at"}, canViewInventory(loadedProfile));
      void publishWhenCurrent(Promise.all([chantiersPromise, reservesPromise, companiesPromise]), loadLease, ([, reserves, companies]) => {
        if (failedTables.includes('reserves')) return;
        if (failedTables.includes('companies') && !liveLists) return;
        // A failed company lookup must not keep a revoked reserve visible.
        // Never admit a subcontractor row without the current company check.
        const scopedCompanies = failedTables.includes('companies') ? [] : companies;
        const visible = visibleReservesForProfile(reserves, loadedProfile, scopedCompanies);
        const active = visible.filter((reserve: any) => !isReserveDeleted(reserve));
        if (liveLists && lostVisibleRows(workspaceSnapshotRef.current.data.reserves, active)) invalidateOfflineSnapshot();
        setData(previous => ({ ...previous, reserves: active, deletedReserves: visible.filter((reserve: any) => isReserveDeleted(reserve)) }));
        if (!failedTables.includes('reserves') && !failedTables.includes('companies')) setLoadedTables(previous => previous.includes('reserves') ? previous : [...previous, 'reserves']);
      });

      const [
        chantiers,
        reserves,
        sitePlans,
        companies,
        organizations,
        visites,
        messages,
        channels,
        profiles,
        lots,
        tasks,
        incidents,
        documents,
        photos,
        oprs,
        timeEntries,
        regulatoryDocs,
        notificationPreferences,
        journalEntries,
        checklists,
        inventoryProducts,
        inventoryMovements,
      ] = await Promise.all([
        chantiersPromise,
        reservesPromise,
        sitePlansPromise,
        companiesPromise,
        organizationsPromise,
        visitesPromise,
        messagesPromise,
        channelsPromise,
        profilesPromise,
        lotsPromise,
        tasksPromise,
        incidentsPromise,
        documentsPromise,
        photosPromise,
        oprsPromise,
        timeEntriesPromise,
        regulatoryDocsPromise,
        notificationPreferencesPromise,
        journalEntriesPromise,
        checklistsPromise,
        inventoryProductsPromise,
        inventoryMovementsPromise,
      ]);
      if (!loadLease.isCurrent()) return;

      const visibleScopedReserves = visibleReservesForProfile(reserves, loadedProfile, companies);
      const scopedReserves = visibleScopedReserves.filter((reserve: any) => !isReserveDeleted(reserve));
      const scopedDeletedReserves = visibleScopedReserves.filter((reserve: any) => isReserveDeleted(reserve));
      const scopedReserveIds = new Set(visibleScopedReserves.map((reserve: any) => String(reserve.id)));
      const scopedPhotos = loadedProfile.role === 'sous_traitant'
        ? photos.filter((photo: any) => {
            const reserveId = photo.reserve_id ?? photo.reserveId;
            return reserveId && scopedReserveIds.has(String(reserveId));
          })
        : photos;
      const scopedDocuments = loadedProfile.role === 'sous_traitant' ? [] : documents;

      const nextData = {
        chantiers,
        reserves: scopedReserves,
        deletedReserves: scopedDeletedReserves,
        sitePlans,
        companies: companyRefreshGuard.merge(companies, companyReadRevision),
        organizations,
        visites,
        messages,
        channels,
        profiles,
        lots,
        tasks,
        incidents,
        documents: scopedDocuments,
        photos: scopedPhotos,
        oprs,
        timeEntries,
        regulatoryDocs: loadedProfile.role === 'sous_traitant' ? [] : regulatoryDocs,
        notificationPreferences,
        journalEntries,
        checklists,
        inventoryProducts,
        inventoryMovements,
      };
      saveOfflineSnapshot(loadedProfile, nextData);
      if (visibleLists.delegates(loadedProfile) && !loadLease.signal.aborted &&
          !failedTables.some(table => table === 'reserves' || table === 'site_plans' ||
            (table === 'companies' && loadedProfile.role === 'sous_traitant'))) setPlanListLease(loadLease);
      // Datasets were published independently; do not overwrite later edits/realtime here.
      setSelectedProjectId(prev => prev !== 'all' && chantiers.some((c: any) => c.id === prev) ? prev : chantiers[0]?.id ?? 'all');
      setSelectedReserveId(prev => prev && scopedReserves.some((r: any) => r.id === prev) ? prev : null);
      setSelectedPlanId(prev => prev && sitePlans.some((p: any) => p.id === prev) ? prev : sitePlans[0]?.id ?? null);
      setSelectedChannelId(prev => prev && channels.some((c: any) => c.id === prev) ? prev : channels[0]?.id ?? null);
      setMessageHistoryRevision(revision => revision + 1);
      if (failedTables.length) {
        setError(loadT('sync.partialLoad', { tables: failedTableList(loadT, failedTables) }));
      }
    } catch (err: any) {
      if (loadLease.isCurrent()) {
        setFailedLoadTables(previous => previous.length ? previous : ['profiles']);
        if ((offlineSnapshotAt && !isWebNetworkFailure(err)) || (liveLists && isVisibleReadDenied(err))) {
          visibleLists.reset();
          setProfile(null);
          setData(EMPTY_DATA);
          setOfflineSnapshotAt(null);
          void visibleLists.store(() => clearWorkspaceSnapshot(user.id)).catch(() => undefined);
        }
        setError(err?.message ?? loadT('login.loadError'));
      }
    } finally {
      deadline.stop();
      if (loadLease.isCurrent()) {
        readQueueRef.current = null;
        setLoading(false);
        setSyncing(false);
      }
    }
  }

  useEffect(() => {
    if (!authUser || !offlineSnapshotAt) return;
    const reconnect = () => { void loadEverything(authUser, { background: true }); };
    window.addEventListener('online', reconnect);
    return () => window.removeEventListener('online', reconnect);
  }, [authUser?.id, offlineSnapshotAt]); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleSignOut() {
    const ownerId = authUser?.id ?? null;
    previewCacheOwnerRef.current = null;
    await stopBrowserPush().catch(() => undefined);
    await authenticatedWorkspace.signOut();
    if (ownerId) await Promise.allSettled([clearPlanPreviewsForUser(ownerId), visibleLists.store(() => clearWorkspaceSnapshot(ownerId))]);
  }

  function planReserveScope(row: any) {
    const org = profile?.organization_id;
    if (!org || !profile || !outboxOwner || supportOrg || profile.role === 'super_admin' ||
        authUserIdRef.current !== authUser?.id || statusOwner.current !== actionOwner ||
        !visibleLists.delegates(profile) || row.organization_id !== org) {
      throw Error('Vérifiez votre compte et la synchronisation du chantier pilote.');
    }
    const plan = data.sitePlans.find(item => item.id === row.plan_id && item.organization_id === org &&
      item.chantier_id === row.chantier_id && !item.deleted_at && !item.file_deleted_at && !item.replaced_by_plan_id &&
      item.is_latest_revision !== false);
    if (!plan) throw Error('Cette opération nécessite un plan actif du même chantier.');
    return {organization_id:org, chantier_id:plan.chantier_id, plan:plan.id};
  }

  function unsupportedReserveWrite(row?: any) {
    if (!webPlanWriteScope(profile?.organization_id) && !webPlanWriteScope(row?.organization_id)) return false;
    setError('Cette action sur les réserves n’est pas encore disponible pour le chantier pilote.');
    return true;
  }

  function unsupportedPlanChange(row?: { organization_id?: string | null }) {
    if (!webPlanWriteScope(profile?.organization_id) && !webPlanWriteScope(row?.organization_id)) return false;
    setError('Action suspendue sur ce chantier pilote. Elle peut modifier les plans ou leurs réserves.');
    return true;
  }

  async function patchReserveWeb(reserve: any, patch: Record<string, any>, expected: Record<string, any> = {}) {
    if (!reserve?.id) return false;
    if (unsupportedReserveWrite(reserve)) return false;
    setSaving(true);
    setError('');
    let query = supabaseBrowser
      .from('reserves')
      .update(patch)
      .eq('id', reserve.id);
    for (const [column, value] of Object.entries(expected)) {
      query = value == null ? query.is(column, null)
        : query.eq(column, typeof value === 'object' ? JSON.stringify(value) : value);
    }
    const { data: updated, error: updateError } = await query
      .select()
      .maybeSingle();
    if (updateError || !updated) {
      setError(updateError?.message ?? 'La réserve a changé ou n’est plus accessible. Synchronisez avant de réessayer.');
    } else {
      setData(prev => ({
        ...prev,
        reserves: prev.reserves.map(r => r.id === reserve.id ? updated : r),
        deletedReserves: prev.deletedReserves.map(r => r.id === reserve.id ? updated : r),
      }));
      // Point de passage de tous les changements de statut côté web (tunnel,
      // levée, clôture…) → notifie les entreprises concernées sur mobile.
      const previousStatus = String(reserve.status ?? '');
      const nextStatus = typeof patch.status === 'string' ? patch.status : null;
      if (nextStatus && nextStatus !== previousStatus) {
        triggerWebPush({ type: 'reserve-status-changed', reserveId: String(reserve.id), newStatus: nextStatus, previousStatus });
      }
    }
    setSaving(false);
    return !updateError && Boolean(updated);
  }

  async function updateReserveStatus(reserveId: string, status: string) {
    const reserve = [...data.reserves, ...data.deletedReserves].find(r => r.id === reserveId);
    if (!reserve || !canUseReserveTunnel(profile)) return;

    const currentStatus = String(reserve.status ?? 'open');
    if (status === currentStatus) return;
    const delegatedStatus = webPlanWriteScope(profile?.organization_id) || webPlanWriteScope(reserve.organization_id);
    if (delegatedStatus && (!outboxOwner || !profile || supportOrg || profile.role === 'super_admin' ||
        !canEdit(profile) || reserve.organization_id !== profile.organization_id || statusOwner.current !== actionOwner)) {
      setError('Ce compte ne peut pas modifier le statut de cette réserve.');
      return;
    }
    if (!canEdit(profile)) {
      const allowedForSubcontractor =
        (status === 'in_progress' && currentStatus === 'open') ||
        (status === 'verification' && ['open', 'in_progress', 'waiting'].includes(currentStatus));
      if (!allowedForSubcontractor) {
        setError("Action non autorisée pour un sous-traitant.");
        return;
      }
    }

    const author = userLabel(profile, authUser);
    if (canEdit(profile) && profile?.organization_id && reserve.organization_id === profile.organization_id) {
      const payload = {
        id: crypto.randomUUID(), reserveId, organization_id: profile.organization_id,
        event: {
          id: crypto.randomUUID(), reserve_id: reserveId, from_status: currentStatus, to_status: status,
          actor_name: author, occurred_at: new Date().toISOString(), reason: 'Statut modifié depuis le web',
          history_entry: makeHistory('Statut modifié depuis le web', author, statusLabel(currentStatus), statusLabel(status)),
          closed_at: status === 'closed' ? todayISO() : null, closed_by: status === 'closed' ? author : null,
        },
      };
      setSaving(true);
      setError('');
      try {
        if (delegatedStatus) await queueWebPlanWrite(outboxOwner,'reserve_status',{...payload,...planReserveScope(reserve)});
        else await outbox.enqueue('reserve_status', payload);
        if (navigator.onLine) await outbox.flush();
        else setNotice('Changement de statut enregistré dans la file hors connexion.');
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Impossible de conserver le changement de statut.');
      } finally {
        setSaving(false);
      }
      return;
    }
    const history = [
      ...(Array.isArray(reserve.history) ? reserve.history : []),
      makeHistory('Statut modifié depuis le web', author, statusLabel(currentStatus), statusLabel(status)),
    ];
    const patch: Record<string, any> = { status, history };
    if (status === 'closed' && currentStatus !== 'closed') {
      patch.closed_at = todayISO();
      patch.closed_by = author;
    } else if (status !== 'closed' && currentStatus === 'closed') {
      patch.closed_at = null;
      patch.closed_by = null;
    }
    await patchReserveWeb(reserve, patch);
  }

  async function changeReserveBatchWeb(ids: string[], change: ReserveBatchChange) {
    if (!canEdit(profile) || !profile?.organization_id || !outboxOwner) throw new Error('Modification non autorisée.');
    if (webPlanWriteScope(profile.organization_id)) throw Error('Modifiez les réserves du chantier pilote une par une.');
    const organization = profile.organization_id;
    if (change.field === 'deadline' && (!/^\d{4}-\d{2}-\d{2}$/.test(change.value) || fieldDateInput(change.value) !== change.value)) {
      throw new Error('Renseignez une échéance valide.');
    }
    if (change.field === 'status' && !['open', 'in_progress', 'waiting', 'verification', 'closed'].includes(change.value)) {
      throw new Error('Choisissez un statut valide.');
    }
    if (change.field === 'company' && !data.companies.some(company => company.name === change.value && company.organization_id === profile.organization_id)) {
      throw new Error('Choisissez une entreprise de cette organisation.');
    }
    const selected = [...new Set(ids)].map(id => fieldData.reserves.find(row => row.id === id));
    if (!selected.length || selected.some(row => !row || isReserveDeleted(row) || isReserveArchived(row) ||
      row.organization_id !== profile.organization_id || typeof row.version !== 'number')) {
      throw new Error('Synchronisez les réserves sélectionnées avant de les modifier.');
    }
    const pending = new Set(outbox.rows.map(operation => operation.payload.reserveId));
    if (ids.some(id => pending.has(id))) throw new Error('Synchronisez les modifications en attente avant de modifier cette sélection.');
    const at = new Date().toISOString();
    const createdAt = Date.now();
    const operations = selected.map((row, index) => reserveBatchOperation(row, change, {
      owner: outboxOwner, organization, author: userLabel(profile, authUser),
      at, closedOn: todayISO(), id: crypto.randomUUID(), createdAt: createdAt + index,
    })).filter((operation): operation is WebQueuedOperation => operation !== null);
    await saveWebOperations(operations);
    setNotice('Modifications groupées conservées pour synchronisation.');
    if (navigator.onLine) await outbox.flush();
  }

  async function duplicateReserveWeb(source: any) {
    if (saving || !source?.id || !canCreate(profile) || source.organization_id !== profile?.organization_id) return;
    if (unsupportedReserveWrite(source)) return;
    setSaving(true);
    setError('');
    try {
      const id = generateReserveId([...data.reserves, ...outbox.rows.map(operation => operation.payload)], data.lots, source.lot_id);
      const payload = reserveDuplicatePayload(source, id, new Date().toISOString(),
        [makeHistory('Réserve dupliquée', userLabel(profile, authUser), source.id, id)]);
      await outbox.enqueue('create_reserve', payload, undefined, { photos: null, photo_uri: null, photoRows: [] });
      setNotice('Copie de réserve conservée pour synchronisation.');
      if (navigator.onLine) await outbox.flush();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Duplication impossible.');
    } finally {
      setSaving(false);
    }
  }

  async function queueStaffLift(reserve: any, action: 'request' | 'reject', reason: string) {
    if (!authUser?.id || !reserve?.id || !canEdit(profile)) throw Error('Action sur la levée non autorisée.');
    const scope = planReserveScope(reserve);
    const confirmed = workspaceSnapshotRef.current.data.reserves.find(row => row.id === reserve.id);
    if (!confirmed || confirmed.version !== reserve.version || confirmed.status !== reserve.status ||
        confirmed.plan_id !== scope.plan || confirmed.organization_id !== scope.organization_id ||
        confirmed.chantier_id !== scope.chantier_id || confirmed.archived_at || confirmed.deleted_at ||
        (action === 'request' ? !['open','in_progress','waiting'].includes(confirmed.status) : confirmed.status !== 'verification'))
      throw Error('Synchronisez la réserve avant de reprendre cette levée.');
    if (!reason) return updateReserveStatus(reserve.id, action === 'request' ? 'verification' : 'in_progress');
    if (!canWritePlanComment(profile?.role,canEdit(profile),canCreate(profile)))
      throw Error('Votre compte ne permet pas de joindre un commentaire à la levée.');
    const limit = 500 - (action === 'request' ? 'Demande de levée — ' : 'Levée refusée — ').length;
    if (reason.length > limit) throw Error(`Limitez le texte de la levée à ${limit} caractères.`);
    const payload = {...scope,id:crypto.randomUUID(),reserveId:reserve.id,baseVersion:reserve.version,
      patch:{lift:{action,plan:scope.plan,fromStatus:reserve.status,reason}}};
    if (!planCommentMatches(authUser.id,confirmed,payload)) throw Error('Vérifiez le texte et la version de la réserve.');
    await queueWebPlanWrite(outboxOwner,'reserve_edit',payload);
    if (statusOwner.current !== actionOwner || authUserIdRef.current !== authUser.id) return;
    setNotice('Levée conservée dans la file de synchronisation.');
    if (navigator.onLine) void outbox.flush();
  }

  async function requestReserveLiftWeb(reserve: any, payload: { comment: string; file: File | null }) {
    const organization = profile?.organization_id;
    setError('');
    try {
      if (webPlanWriteScope(organization) || webPlanWriteScope(reserve?.organization_id)) {
        if (payload.file) throw Error('La levée avec photo reste indisponible sur ce chantier.');
        if (profile?.role === 'sous_traitant') {
          if (!authUser?.id || !organization || !profile.company_id || profile.id !== authUser.id ||
              !outboxOwner || supportOrg || !visibleLists.delegates(profile) || !resolveWebPermissions(profile).canEditOwn ||
              statusOwner.current !== actionOwner || authUserIdRef.current !== authUser.id ||
              !planListLease?.isCurrent() || planListLease.signal.aborted || !planWatcher.current)
            throw Error('Synchronisez vos réserves avant de demander la levée.');
          const current = workspaceSnapshotRef.current.data.reserves.find(row => row.id === reserve?.id);
          const request = { id:crypto.randomUUID(), organization_id:organization, chantier_id:reserve?.chantier_id,
            companyId:profile.company_id, reserveId:reserve?.id, baseVersion:reserve?.version,
            fromStatus:reserve?.status, reason:payload.comment.trim() };
          if (!assignedLiftMatches(current,request) || !assignedLiftMatches(reserve,request))
            throw Error('La demande de levée est indisponible pour cette version de la réserve.');
          await queueWebPlanWrite(outboxOwner,'reserve_assigned_lift',request);
          if (statusOwner.current !== actionOwner || authUserIdRef.current !== authUser.id) return;
          setNotice('Demande de levée conservée dans la file de synchronisation.');
          if (navigator.onLine) void outbox.flush();
          return;
        }
        return await queueStaffLift(reserve,'request',payload.comment.trim());
      }
      if (!reserve?.id || !organization || !canUseReserveTunnel(profile)) throw new Error('Demande de levée non autorisée.');
      if (!['open', 'in_progress', 'waiting'].includes(String(reserve.status ?? 'open'))) {
        throw new Error('Cette réserve ne peut pas être envoyée en demande de levée depuis son statut actuel.');
      }
      if (payload.file && (!payload.file.type.startsWith('image/') || payload.file.size > 15 * 1024 * 1024)) {
        throw new Error('Choisissez une image de 15 Mo maximum.');
      }
      const id = crypto.randomUUID();
      await outbox.changeReserveEdit({
        key: outboxOwner + ':reserve_lift:' + id,
        owner: outboxOwner,
        kind: 'reserve_lift',
        payload: { id, reserveId: reserve.id, organization_id: organization, comment: payload.comment.trim(), photoName: payload.file?.name, fromStatus: reserve.status ?? 'open' },
        createdAt: Date.now(),
        files: payload.file ?? undefined,
      });
      setNotice('Demande de levée conservée dans la file de synchronisation.');
      if (navigator.onLine) void outbox.flush();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Demande de levée impossible.');
      throw cause;
    }
  }

  async function enqueueReserveWorkflow(
    reserve: any, action: 'acknowledge' | 'restore' | 'reject_lift' | 'corrective_task' | 'sign_lift' | 'trash',
    fields: Record<string, unknown> = {},
  ) {
    const organization = profile?.organization_id;
    if (!organization || !reserve?.id || reserve.organization_id !== organization) return false;
    if (unsupportedReserveWrite(reserve)) return false;
    if (outbox.rows.some(item => item.kind === 'reserve_workflow' && !item.error &&
      item.payload.reserveId === reserve.id && item.payload.action === action &&
      (action !== 'sign_lift' || (item.payload.fields as Record<string, unknown> | undefined)?.company === fields.company))) return false;
    setError('');
    try {
      await outbox.enqueue('reserve_workflow', {
        id: crypto.randomUUID(), reserveId: reserve.id, organization_id: organization, action, fields,
      });
      if (navigator.onLine) void outbox.flush();
      else setNotice('Action sur la réserve conservée sur ce navigateur.');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de conserver cette action.');
      return false;
    }
  }

  async function acknowledgeReserveWeb(reserve: any) {
    if (!reserve?.id || hasEnterpriseAck(reserve)) return;
    if (!canEdit(profile) && !reserveCompanies(reserve).some(company => canSignReserveCompany(profile, data.companies, company))) return;
    await enqueueReserveWorkflow(reserve, 'acknowledge');
  }

  async function signReserveWeb(reserve: any, companyName?: string) {
    if (!reserve?.id) return;
    const companies = reserveCompanies(reserve);
    const isMultiCompany = companies.length > 1;
    if (isMultiCompany && (!companyName || !companies.includes(companyName))) return;
    if (!canSignReserveCompany(profile, data.companies, companyName ?? companies[0])) return;
    const acknowledgedAt = reserve.enterprise_acknowledged_at ?? reserve.enterpriseAcknowledgedAt;
    if (!acknowledgedAt) {
      setError("L'accusé de réception doit être enregistré avant la signature.");
      return;
    }
    const defaultName = userLabel(profile, authUser);
    const signedAt = todayISO();
    const result = await new Promise<{ signataire: string; signature: string } | null>(resolve => {
      setTextPrompt({
        title: 'Nom du signataire', defaultValue: defaultName, drawSignature: true,
        resolve: (name, drawing) => resolve(name ? { signataire: name, signature: drawing ?? makeTypedSignatureDataUrl(name, signedAt) } : null),
      });
    });
    if (!result) return;
    await enqueueReserveWorkflow(reserve, 'sign_lift', {
      ...result, acknowledgedAt, signedAt, company: companyName ?? companies[0] ?? null, multiCompany: isMultiCompany,
    });
  }

  async function rejectReserveVerificationWeb(reserve: any) {
    if (!canEdit(profile) || !reserve?.id || reserve.status !== 'verification') return;
    const reason = await askTextDialog('Motif du refus de levée (optionnel)');
    if (reason === null) return;
    if (webPlanWriteScope(profile?.organization_id) || webPlanWriteScope(reserve.organization_id)) {
      setError('');
      try { await queueStaffLift(reserve,'reject',reason.trim()); }
      catch (cause) { setError(cause instanceof Error ? cause.message : 'Refus de levée impossible.'); }
      return;
    }
    await enqueueReserveWorkflow(reserve, 'reject_lift', { reason: reason.trim(), version: reserve.version });
  }

  async function moveReservePinWeb(reserve: any, plan: any, x: number, y: number) {
    const org = profile?.organization_id;
    if (!org || !canMovePins(profile) || !reserve?.id || !plan?.id) return false;
    const storedX = normalizePlanPercent(x);
    const storedY = normalizePlanPercent(y);
    if (storedX == null || storedY == null) return false;
    const patch = {
      plan_id: plan.id, plan_x: storedX, plan_y: storedY,
      building: getPlanBuildingName(plan) || reserve.building || '',
      building_id: plan.building_id ?? plan.buildingId ?? reserve.building_id ?? reserve.buildingId ?? null,
      level: getPlanLevelName(plan) || reserve.level || '',
      level_id: plan.level_id ?? plan.levelId ?? reserve.level_id ?? reserve.levelId ?? null,
    };
    setError('');
    try {
      if (webPlanWriteScope(org) || webPlanWriteScope(reserve.organization_id)) {
        if (!canEdit(profile) || plan.id !== reserve.plan_id)
          throw Error('Seul le déplacement d’une épingle sur son plan actuel est disponible.');
        await queueWebPlanWrite(outboxOwner,'reserve_edit',{
          ...planReserveScope(reserve),id:crypto.randomUUID(),reserveId:reserve.id,
          baseVersion:reserve.version,patch:{plan_x:storedX,plan_y:storedY},
        });
      } else await outbox.enqueue('reserve_pin', { id: crypto.randomUUID(), rowId: reserve.id, organization_id: org, patch });
      if (navigator.onLine) void outbox.flush();
      else setNotice('Épingle conservée sur ce navigateur.');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de conserver cette épingle.');
      return false;
    }
  }

  // Démarre le flux « Placer sur le plan » depuis la fiche d'une réserve sans
  // épingle : on choisit le plan le plus pertinent (même bâtiment/niveau si
  // possible), on bascule sur l'onglet Plans et on arme le mode placement.
  function locateReserveOnPlanWeb(reserve: any) {
    if (!canMovePins(profile) || !reserve?.id) return;
    const reserveChantierId = String(reserve.chantier_id ?? reserve.chantierId ?? '');
    const candidatePlans = data.sitePlans.filter((plan: any) => {
      if (!reserveChantierId) return true;
      const planChantierId = String(plan?.chantier_id ?? plan?.chantierId ?? '');
      return !planChantierId || planChantierId === reserveChantierId;
    });
    if (candidatePlans.length === 0) {
      setError("Aucun plan disponible pour localiser cette réserve. Importez d'abord un plan dans l'onglet Plans.");
      return;
    }
    const score = (plan: any) => {
      let s = 0;
      const rb = String(reserve.building_id ?? reserve.buildingId ?? '');
      const pb = String(plan?.building_id ?? plan?.buildingId ?? '');
      if (rb && pb && rb === pb) s += 2;
      else if (reserve.building && getPlanBuildingName(plan) === reserve.building) s += 1;
      const rl = String(reserve.level_id ?? reserve.levelId ?? '');
      const pl = String(plan?.level_id ?? plan?.levelId ?? '');
      if (rl && pl && rl === pl) s += 4;
      else if (reserve.level && getPlanLevelName(plan) === reserve.level) s += 2;
      return s;
    };
    const best = [...candidatePlans].sort((a, b) => score(b) - score(a))[0];
    setError('');
    setSelectedReserveId(reserve.id);
    setPlacementReserveId(reserve.id);
    setSelectedPlanId(best.id);
    setActiveTab('plans');
  }

  async function updatePlanAnnotationsWeb(plan: any, annotations: PlanDrawing[], previous: readonly PlanDrawing[]) {
    if (!canCreate(profile) || !plan?.id || !profile?.organization_id) return false;
    const delta = planAnnotationDelta(previous, annotations);
    if (!delta.added.length && !delta.removed.length) return true;
    try {
      if (webPlanWriteScope(profile.organization_id) || webPlanWriteScope(plan.organization_id)) {
        const {organization_id,chantier_id} = planReserveScope({...plan,plan_id:plan.id});
        await queueWebPlanWrite(outboxOwner,'plan_annotation',{
          id:crypto.randomUUID(),organization_id,chantier_id,planId:plan.id,sourceRef:plan.uri,delta,
        });
      } else await outbox.enqueue('plan_annotation', {
        id: crypto.randomUUID(), planId: plan.id, organization_id: profile.organization_id, delta,
      });
      if (navigator.onLine) void outbox.flush();
      else setNotice('Annotations conservées sur ce navigateur.');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de conserver ces annotations.');
      return false;
    }
  }

  async function enqueueTerrainChange(rowId: string, change: WebTerrainChange, id = crypto.randomUUID()) {
    const organization = profile?.organization_id;
    if (!organization || !rowId || !canEdit(profile)) return false;
    setError('');
    try {
      await outbox.enqueue('terrain_action', { id, rowId, organization_id: organization, change });
      if (navigator.onLine) void outbox.flush();
      else setNotice('Modification conservée sur ce navigateur.');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de conserver cette modification.');
      return false;
    }
  }

  async function toggleArchive(reserve: any) {
    if (unsupportedReserveWrite(reserve)) return;
    await enqueueTerrainChange(reserve.id, {
      action: 'reserve_archive', archived: !reserve.archived_at, at: nowISO(), actor: userLabel(profile, authUser),
    });
  }

  async function deleteReserveWeb(reserve: any) {
    if (!canDelete(profile) || !reserve?.id || reserve.deleted_at) return;
    if (webPlanWriteScope(profile?.organization_id) || webPlanWriteScope(reserve.organization_id)) {
      if (saving || !window.confirm(`Mettre la réserve ${reserve.id} en corbeille ? La restauration n’est pas encore disponible sur ce chantier.`)) return;
      setSaving(true);
      setError('');
      try {
        await queueWebPlanWrite(outboxOwner,'reserve_delete',{
          ...planReserveScope(reserve),id:crypto.randomUUID(),reserveId:reserve.id,
          baseVersion:reserve.version,deletedAt:new Date().toISOString(),
        });
        if (navigator.onLine) await outbox.flush();
        else setNotice('Mise en corbeille enregistrée dans la file hors connexion.');
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Impossible de conserver cette suppression.');
      } finally { setSaving(false); }
      return;
    }
    if (!window.confirm(`Mettre la réserve ${reserve.id} en corbeille ? Elle sera masquée mais récupérable depuis Supabase.`)) return;
    await enqueueReserveWorkflow(reserve, 'trash');
  }

  async function restoreReserveWeb(reserve: any) {
    if (!canEdit(profile) || !reserve?.id || !reserve.deleted_at) return;
    if (unsupportedReserveWrite(reserve)) return;
    if (!window.confirm(`Restaurer la réserve ${reserve.id} dans la liste active ?`)) return;
    await enqueueReserveWorkflow(reserve, 'restore', { deletedAt: reserve.deleted_at });
  }

  async function permanentlyDeleteReserveWeb(reserve: any) {
    if (!canPermanentlyDeleteReserve(profile) || !reserve?.id) return;
    if (unsupportedReserveWrite(reserve)) return;
    const confirmed = window.confirm(
      `Supprimer définitivement la réserve ${reserve.id} ?\n\nCette action est irréversible. La réserve disparaîtra de la corbeille et ne pourra plus être restaurée.`,
    );
    if (!confirmed) return;
    setSaving(true);
    setError('');
    const { data: deletedRows, error: deleteError } = await supabaseBrowser
      .from('reserves')
      .delete()
      .eq('id', reserve.id)
      .select('id');
    if (deleteError) {
      setError(deleteError.message);
    } else {
      setData(prev => {
        const deletedReserves = prev.deletedReserves.filter(item => item.id !== reserve.id);
        setSelectedReserveId(current => current === reserve.id ? null : current);
        return {
          ...prev,
          reserves: prev.reserves.filter(item => item.id !== reserve.id),
          deletedReserves,
        };
      });
      if (!deletedRows?.length) {
        setError('Aucune ligne supprimée côté serveur. La réserve était peut-être déjà absente.');
      }
    }
    setSaving(false);
  }

  async function saveReserveComment(reserve: any, action: 'add' | 'edit' | 'delete', content?: string, target?: Comment) {
    const org = profile?.organization_id;
    if (!reserve?.id || !org || !authUser?.id || !(canCreate(profile) || canUseReserveTunnel(profile))) return false;
    const text = content?.trim() ?? '';
    if (action !== 'delete' && (!text || text.length > 500)) return false;
    if (action !== 'add' && !target) return false;
    const id = crypto.randomUUID();
    setError('');
    try {
      if (webPlanWriteScope(org) || webPlanWriteScope(reserve.organization_id)) {
        if (!canWritePlanComment(profile?.role,canEdit(profile),canCreate(profile)) ||
            (action !== 'add' && target?.authorId !== authUser.id))
          throw Error('Votre compte ne permet pas cette action sur le commentaire.');
        const comment = action === 'add' ? {action,id,content:text} :
          action === 'edit' ? {action,id:target!.id,content:text,previousContent:target!.content} :
            {action,id:target!.id};
        const payload = {...planReserveScope(reserve),id,reserveId:reserve.id,
          baseVersion:reserve.version,patch:{comment}};
        const confirmed = workspaceSnapshotRef.current.data.reserves.find(row => row.id === reserve.id);
        if (!planCommentMatches(authUser.id,confirmed,payload))
          throw Error('Synchronisez la réserve et vérifiez le commentaire avant de réessayer.');
        await queueWebPlanWrite(outboxOwner,'reserve_edit',payload);
        if (statusOwner.current !== actionOwner || authUserIdRef.current !== authUser.id) return false;
      } else {
        const change: ReserveCommentChange = action === 'add'
          ? { action, comment: { id, author: userLabel(profile, authUser), authorId: authUser.id, content: text, createdAt: nowISO() } }
          : action === 'edit'
            ? { action, commentId: target!.id, previousContent: target!.content, content: text, editedAt: nowISO() }
            : { action, commentId: target!.id };
        await outbox.enqueue('reserve_comment', { id, reserveId: reserve.id, organization_id: org, change });
      }
      if (navigator.onLine) void outbox.flush();
      else setNotice('Commentaire conservé sur ce navigateur.');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de conserver ce commentaire.');
      return false;
    }
  }

  async function fillMissingReserveDescriptions(targets: any[]) {
    if (!isAdmin(profile)) return;
    if (unsupportedReserveWrite()) return;
    const missing = targets.filter(reserve => reserve.title?.trim() && isReserveDescriptionMissing(reserve.description));
    if (!missing.length) {
      setError('Aucune réserve sans description dans cette sélection.');
      return;
    }
    if (!window.confirm(`Copier le titre dans la description de ${missing.length} réserve${missing.length > 1 ? 's' : ''} ?`)) return;
    setSaving(true);
    setError('');
    try {
      const updates = await runInBatches(missing, 8, async reserve => {
        const history = [
          ...(reserve.history ?? []),
          makeHistory('Description complétée depuis le web', userLabel(profile, authUser), reserve.description ?? '', reserve.title),
        ];
        const patch = { description: reserve.title, history };
        const { error: updateError } = await supabaseBrowser.from('reserves').update(patch).eq('id', reserve.id);
        if (updateError) throw updateError;
        return { id: reserve.id, ...patch };
      });
      const updateById = new Map(updates.map(update => [update.id, update]));
      setData(prev => ({
        ...prev,
        reserves: prev.reserves.map(reserve => updateById.has(reserve.id) ? { ...reserve, ...updateById.get(reserve.id) } : reserve),
      }));
    } catch (err: any) {
      setError(err?.message ?? 'Assistant réserves indisponible.');
    } finally {
      setSaving(false);
    }
  }

  async function translateReserveTexts(targets: any[], language: TextLang) {
    if (!isAdmin(profile)) return;
    if (unsupportedReserveWrite()) return;
    const candidates = targets.filter(reserve => reserve.title?.trim() || reserve.description?.trim());
    const langLabel = translateWebStaticText(TEXT_LANG_OPTIONS.find(option => option.value === language)?.label ?? language.toUpperCase(), webLang);
    if (!candidates.length) {
      setError('Aucune réserve à traduire dans cette sélection.');
      return;
    }
    if (!window.confirm(`Traduire les titres, descriptions et commentaires de ${candidates.length} réserve${candidates.length > 1 ? 's' : ''} en ${langLabel} ?`)) return;
    setSaving(true);
    setError('');
    try {
      const updates = await runInBatches(candidates, 4, async reserve => {
        const sourceDescription = isReserveDescriptionMissing(reserve.description) ? reserve.title : reserve.description;
        const source = defaultTextLang();
        const [title, description, comments] = await Promise.all([
          reserve.title?.trim() ? requestWebTranslation({ text: reserve.title, source, target: language, context: 'reserve title' }) : Promise.resolve(reserve.title ?? ''),
          sourceDescription?.trim() ? requestWebTranslation({ text: sourceDescription, source, target: language, context: 'reserve description' }) : Promise.resolve(sourceDescription ?? ''),
          Promise.all((reserve.comments ?? []).map(async (comment: any) => ({
            ...comment,
            content: comment?.content?.trim()
              ? await requestWebTranslation({ text: comment.content, source, target: language, context: 'reserve comment' })
              : comment?.content,
          }))),
        ]);
        const history = [
          ...(reserve.history ?? []),
          makeHistory(`Textes traduits en ${langLabel} depuis le web`, userLabel(profile, authUser)),
        ];
        const patch = { title, description: description || title, comments, history };
        const { error: updateError } = await supabaseBrowser.from('reserves').update(patch).eq('id', reserve.id);
        if (updateError) throw updateError;
        return { id: reserve.id, ...patch };
      });
      const updateById = new Map(updates.map(update => [update.id, update]));
      setData(prev => ({
        ...prev,
        reserves: prev.reserves.map(reserve => updateById.has(reserve.id) ? { ...reserve, ...updateById.get(reserve.id) } : reserve),
      }));
    } catch (err: any) {
      setError(err?.message ?? 'Traduction des réserves impossible.');
    } finally {
      setSaving(false);
    }
  }

  function currentProjectId() {
    return selectedProjectId !== 'all' ? selectedProjectId : data.chantiers[0]?.id ?? '';
  }

  function openReserveCreate(prefill?: {
    plan?: any; visit?: any; pin?: ReservePinDraft;
    origin?: { description: string; label: string; projectId?: string; building?: string; level?: string; zone?: string };
  }) {
    if (!canCreate(profile)) return;
    setError('');
    setEditingReserveId(null);
    const prefillPlan = prefill?.plan ?? (prefill?.pin?.planId ? data.sitePlans.find(plan => plan.id === prefill.pin?.planId) : null);
    const baseDraft = createReserveDraft(prefill?.origin?.projectId ?? currentProjectId(), prefillPlan, prefill?.visit, prefill?.pin);
    const project = data.chantiers.find(item => item.id === baseDraft.chantierId);
    const incidentBuilding = prefill?.origin?.building;
    const matchedBuilding = incidentBuilding && projectBuildings(project).find(building => sameName(building.name, incidentBuilding));
    const incidentLevel = prefill?.origin?.level;
    const matchedLevel = incidentLevel && matchedBuilding && Array.isArray(matchedBuilding.levels)
      ? matchedBuilding.levels.find((level: any) => sameName(level.name, incidentLevel)) : null;
    const selectedPlan = prefillPlan ?? data.sitePlans.find(plan => plan.id === baseDraft.planId);
    const planLocation = selectedPlan ? getPlanDisplayLocation(selectedPlan, project) : null;
    const visitCompanyNames = getVisitCompanyIds(prefill?.visit)
      .map(companyId => data.companies.find(company => company.id === companyId)?.name)
      .filter((name): name is string => !!name);
    setReserveDraft({
      ...baseDraft,
      building: planLocation?.building || incidentBuilding || baseDraft.building,
      buildingId: planLocation?.buildingId || (matchedBuilding ? String(matchedBuilding.id ?? '') : '') || baseDraft.buildingId,
      level: planLocation?.level || incidentLevel || baseDraft.level,
      levelId: planLocation?.levelId || (matchedLevel ? String(matchedLevel.id ?? '') : '') || baseDraft.levelId,
      zone: prefill?.origin?.zone || baseDraft.zone,
      companies: visitCompanyNames,
      ...(prefill?.origin ? { description: prefill.origin.description, prefillSource: prefill.origin.label } : {}),
    });
    setReserveModalMode('create');
  }

  function openReserveEdit(reserve: any) {
    if (!canEdit(profile)) return;
    setError('');
    setEditingReserveId(reserve.id);
    const draft = reserveToDraft(reserve);
    reserveEditBase.current = { row: reserve, draft, galleryRows: data.photos.filter(photo => photo.reserve_id === reserve.id) };
    setReserveDraft(draft);
    setReserveModalMode('edit');
  }

  function closeReserveModal() {
    setPageAction(null);
    setPreviewMatchId('');
    setReviewNotice(false);
    for (const url of recoveredPhotoUrls.current) URL.revokeObjectURL(url);
    recoveredPhotoUrls.current = [];
    reserveEditBase.current = null;
    setReserveModalMode(null);
    setEditingReserveId(null);
  }

  async function loadReserveEditSource(operation: WebQueuedOperation) {
    if (webPlanWriteScope(profile?.organization_id)) return null;
    const id = String(operation.payload.reserveId);
    const organizationId = String(operation.payload.organization_id);
    const [reserve, photos] = await Promise.all([
      supabaseBrowser.from('reserves').select('*').eq('id', id)
        .eq('organization_id', organizationId).is('deleted_at', null).maybeSingle(),
      supabaseBrowser.from('photos').select('*').eq('reserve_id', id)
        .eq('organization_id', organizationId).is('deleted_at', null),
    ]);
    if (reserve.error || photos.error || !reserve.data) return null;
    const row = reserve.data;
    const galleryRows = photos.data ?? [];
    if (outbox.owns(operation)) {
      setData(previous => ({
        ...previous,
        reserves: previous.reserves.map(item => item.id === id ? row : item),
        photos: [...previous.photos.filter(photo => photo.reserve_id !== id), ...galleryRows],
      }));
    }
    return { row: { ...row, photos: reservePhotoItems(row, galleryRows) }, galleryRows };
  }

  async function resumeReserveEdit(operation: WebQueuedOperation) {
    if (saving || reserveModalMode || !canEdit(profile) || !outbox.owns(operation)) return;
    if (!navigator.onLine) {
      setError('Reconnectez-vous pour charger la dernière version de la réserve.');
      return;
    }
    setSaving(true);
    setError('');
    try {
      const source = await loadReserveEditSource(operation);
      if (!outbox.owns(operation)) return;
      if (!source) {
        throw new Error('Impossible de charger la version actuelle de la réserve. Le brouillon est conservé.');
      }
      const { row, galleryRows } = source;
      const base = reserveToDraft(row);
      const saved = operation.files as ReserveDraft | undefined;
      const status = (operation.payload.event as { to_status?: string } | undefined)?.to_status;
      const recovered = recoverReserveDraft(base, operation.payload.patch as Record<string, unknown>, status, saved ? {
        saved: saved.photos,
        base: operation.payload.basePhotos as WebPhotoDraft[] | undefined,
        removeIds: (operation.payload.removePhotoIds as unknown[] | undefined) ?? [],
      } : undefined);
      const photos = recovered.photos.map(photo => {
        if (!photo.file) return photo;
        const uri = URL.createObjectURL(photo.file);
        recoveredPhotoUrls.current.push(uri);
        return { ...photo, uri };
      });
      reserveEditBase.current = { row, draft: base, galleryRows, recovered: operation };
      setEditingReserveId(row.id);
      setReserveDraft({ ...recovered, photos });
      setReserveModalMode('edit');
    } catch (cause) {
      if (outbox.owns(operation)) setError(cause instanceof Error ? cause.message : 'Impossible de reprendre le brouillon.');
    } finally {
      setSaving(false);
    }
  }

  async function discardReserveEdit(operation: WebQueuedOperation) {
    if (saving || reserveModalMode || !outbox.owns(operation)) return;
    const isStatus = operation.kind === 'reserve_status';
    if (!window.confirm(isStatus ? 'Abandonner ce changement de statut ?' : 'Abandonner ce brouillon et les photos qui y sont conservées ?')) return;
    setSaving(true);
    setError('');
    try {
      // Refresh before releasing the draft, so the next editor starts on the
      // current server version even when the realtime channel missed an update.
      const conflict = isReserveEditConflict(operation);
      const fresh = conflict && navigator.onLine ? await loadReserveEditSource(operation) : null;
      await outbox.changeReserveEdit(null, operation);
      const notice = isStatus ? 'Changement de statut retiré de la file.' : 'Brouillon retiré de la file.';
      setNotice(conflict && !fresh ? notice + ' Synchronisez la fiche avant de la modifier.' : notice);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de retirer ce brouillon.');
    } finally {
      setSaving(false);
    }
  }

  // Fermeture demandée par l'utilisateur (Annuler, Fermer, Échap) :
  // confirmation si le brouillon contient une saisie qui serait perdue.
  function requestCloseReserveModal() {
    const hasDraftContent = reserveModalMode === 'create' && (
      reserveDraft.title.trim() ||
      reserveDraft.description.trim() ||
      reserveDraft.photos.length > 0 ||
      reserveDraft.companies.length > 0
    );
    if (hasDraftContent && !window.confirm('Fermer sans enregistrer ? La saisie en cours sera perdue.')) return;
    closeReserveModal();
  }

  function openVisitCreate() {
    if (!canCreate(profile)) return;
    setError('');
    setVisitDraft(createVisitDraft(currentProjectId(), userLabel(profile, authUser), webLang));
    setVisitModalOpen(true);
  }

  function toggleReserveCompany(companyName: string) {
    setReserveDraft(prev => ({
      ...prev,
      companies: prev.companies.includes(companyName)
        ? prev.companies.filter(name => name !== companyName)
        : [...prev.companies, companyName],
    }));
  }

  function toggleVisitCompany(companyId: string) {
    setVisitDraft(prev => ({
      ...prev,
      companyIds: prev.companyIds.includes(companyId)
        ? prev.companyIds.filter(id => id !== companyId)
        : [...prev.companyIds, companyId],
    }));
  }

  async function syncVisitReserveLink(reserveId: string, nextVisitId?: string | null, previousVisitId?: string | null) {
    const updates: Array<PromiseLike<any>> = [];
    const nextVisites = data.visites.map(visit => {
      if (previousVisitId && visit.id === previousVisitId && previousVisitId !== nextVisitId) {
        const reserveIds = (visit.reserve_ids ?? []).filter((id: string) => id !== reserveId);
        updates.push(supabaseBrowser.from('visites').update({ reserve_ids: reserveIds }).eq('id', visit.id));
        return { ...visit, reserve_ids: reserveIds };
      }
      if (nextVisitId && visit.id === nextVisitId) {
        const reserveIds = Array.from(new Set([...(visit.reserve_ids ?? []), reserveId]));
        updates.push(supabaseBrowser.from('visites').update({ reserve_ids: reserveIds }).eq('id', visit.id));
        return { ...visit, reserve_ids: reserveIds };
      }
      return visit;
    });
    if (updates.length) {
      const results = await Promise.all(updates);
      const updateError = results.map((result: any) => result?.error).find(Boolean);
      if (updateError) {
        setError(updateError.message ?? 'Impossible de mettre à jour le lien visite/réserve.');
        return;
      }
      setData(prev => ({ ...prev, visites: nextVisites }));
    }
  }

  async function unlinkReserveFromVisitWeb(visit: any, reserve: any) {
    if (!canEdit(profile) || !visit?.id || !reserve?.id) return;
    if (window.confirm(`Délier la réserve ${reserve.id} de la visite « ${visit.title} » ?`)) {
      await enqueueVisitReserves(visit.id, [reserve.id], 'unlink');
    }
  }

  async function buildReservePhotoPatch(
    reserveId: string,
    draft: ReserveDraft,
    uploadedById: Record<string, UploadedReservePhoto> = {},
  ) {
    const existingPhotos = draft.photos
      .filter(photo => photo.existing && photo.uri)
      .map(photo => ({
        // Photo existante : on repart de l'objet JSONB d'origine (takenAt,
        // takenBy, label, gpsLat/gpsLon... préservés) et on ne surcharge que
        // les champs réellement éditables côté web (kind, annotations).
        ...(photo.original ?? {}),
        id: photo.id,
        uri: photo.original?.uri ?? photo.uri,
        kind: photo.kind ?? 'defect',
        name: photo.original?.name ?? photo.name ?? 'Photo',
        annotations: normalizePhotoAnnotations(photo.annotations),
      }));
    const newPhotos = draft.photos.filter(photo => photo.file);
    // Uploads en parallèle : 6 photos = 1 aller-retour au lieu de 6 en série.
    const uploaded = await Promise.all(newPhotos.map(async photo => {
      if (!photo.file) return null;
      const uploaded = uploadedById[photo.id] ?? {
        url: await uploadWebFile('photos', photo.file, `reserve_${reserveId}_${photo.kind ?? 'defect'}`),
        takenAt: new Date().toISOString(),
      };
      return { photo, ...uploaded, photoId: photo.id };
    }));
    const uploadedPhotos: any[] = [];
    const photoRows: any[] = [];
    for (const item of uploaded) {
      if (!item) continue;
      const { photo, url, takenAt, photoId } = item;
      uploadedPhotos.push({
        id: photoId,
        uri: url,
        kind: photo.kind ?? 'defect',
        takenAt,
        takenBy: userLabel(profile, authUser),
        name: photo.name ?? photo.file?.name,
        annotations: normalizePhotoAnnotations(photo.annotations),
      });
      photoRows.push({
        id: photoId,
        comment: photo.kind === 'resolution' ? 'Photo de levée' : 'Photo de réserve',
        location: [draft.building, draft.level, draft.zone].filter(Boolean).join(' · '),
        taken_at: takenAt,
        taken_by: userLabel(profile, authUser),
        color_code: photo.kind === 'resolution' ? '#10b981' : '#003082',
        uri: url,
        reserve_id: reserveId,
        organization_id: profile?.organization_id ?? null,
      });
    }
    const photos = [...existingPhotos, ...uploadedPhotos];
    return {
      photos: photos.length ? photos : null,
      photo_uri: photos[0]?.uri ?? null,
      photoRows,
    };
  }

  async function submitReserve(event: React.FormEvent) {
    event.preventDefault();
    const isEditingReserve = reserveModalMode === 'edit' && Boolean(editingReserveId);
    if (saving || !profile || (isEditingReserve ? !canEdit(profile) : !canCreate(profile))) return;
    const title = reserveDraft.title.trim();
    if (!title) {
      setError('Le titre de la réserve est obligatoire.');
      return;
    }
    if (!reserveDraft.companies.length) {
      setError('Sélectionnez au moins une entreprise responsable.');
      return;
    }
    if (!reserveDraft.building.trim()) {
      setError('Le bâtiment est obligatoire.');
      return;
    }
    if (!reserveDraft.level.trim()) {
      setError('Le niveau est obligatoire.');
      return;
    }
    setSaving(true);
    setError('');
    const editBase = isEditingReserve && reserveEditBase.current?.row.id === editingReserveId ? reserveEditBase.current : null;
    const companies = reserveDraft.companies;
    const author = userLabel(profile, authUser);
    const basePayload = {
      kind: reserveDraft.kind,
      title,
      description: reserveDraft.description.trim() || title,
      building: reserveDraft.building.trim(),
      building_id: reserveDraft.buildingId || null,
      zone: reserveDraft.zone.trim(),
      level: reserveDraft.level.trim(),
      level_id: reserveDraft.levelId || null,
      company: companies[0] ?? '',
      companies,
      priority: reserveDraft.priority,
      status: reserveDraft.status,
      deadline: reserveDraft.deadline || null,
      comments: [],
      history: [makeHistory(reserveDraft.kind === 'observation' ? 'Observation créée depuis le web' : 'Réserve créée depuis le web', author)],
      plan_id: reserveDraft.planId || null,
      plan_x: reserveDraft.planId ? normalizePlanPercent(reserveDraft.planX) : null,
      plan_y: reserveDraft.planId ? normalizePlanPercent(reserveDraft.planY) : null,
      lot_id: reserveDraft.lotId || null,
      visite_id: reserveDraft.visiteId || null,
      chantier_id: reserveDraft.chantierId || null,
      organization_id: profile.organization_id ?? null,
      closed_at: reserveDraft.status === 'closed' ? todayISO() : null,
      closed_by: reserveDraft.status === 'closed' ? author : null,
    };

    if (isEditingReserve && editingReserveId) {
      try {
        if (!editBase || typeof editBase.row.version !== 'number') {
          throw new Error('Synchronisez et rouvrez la fiche avant de modifier cette réserve.');
        }
        const patch = reserveEditPatch(editBase.draft, reserveDraft, basePayload);
        if (webPlanWriteScope(profile.organization_id) || webPlanWriteScope(editBase.row.organization_id)) {
          if (editBase.recovered) throw Error('Vérifiez cet ancien brouillon avant toute nouvelle modification.');
          if (editBase.draft.status !== reserveDraft.status)
            throw Error('Conservez le statut dans ce formulaire et changez-le séparément depuis la réserve.');
          if (reserveGalleryChanged(editBase.draft.photos,reserveDraft.photos))
            throw Error('Les modifications de photos ne sont pas encore disponibles pour ce plan.');
          if (('plan_x' in patch || 'plan_y' in patch) && !canMovePins(profile))
            throw Error('Votre compte ne permet pas de déplacer une épingle.');
          if ('building_id' in patch || 'level_id' in patch) {
            const p = data.sitePlans.find(item => item.id === editBase.row.plan_id);
            if (!p || (getPlanBuildingId(p) && getPlanBuildingId(p) !== basePayload.building_id) ||
                (getPlanLevelId(p) && getPlanLevelId(p) !== basePayload.level_id) ||
                (p.building && p.building !== basePayload.building) || (p.level && p.level !== basePayload.level))
              throw Error('Sélectionnez un bâtiment et un niveau compatibles avec le plan actuel.');
          }
          await queueWebPlanWrite(outboxOwner,'reserve_edit',{
            ...planReserveScope(editBase.row),id:crypto.randomUUID(),reserveId:editingReserveId,
            baseVersion:editBase.row.version,patch:{...planEditFields(patch,basePayload),history:[makeHistory('Modifiée depuis le web',author)]},
          });
          closeReserveModal();
          setNotice('Modification conservée dans la file de synchronisation.');
          if (navigator.onLine) await outbox.flush();
          return;
        }
        const history = [makeHistory('Modifiée depuis le web', author)];
        if (patch.companies) {
          history.push(
            makeHistory('Entreprise responsable modifiée — AR et signatures réinitialisés', author),
          );
        }
        patch.history = history;
        const statusChanged = editBase.draft.status !== reserveDraft.status;
        const statusEvent = statusChanged ? {
          from_status: editBase.draft.status, to_status: reserveDraft.status, actor_name: author,
          closed_at: reserveDraft.status === 'closed' ? todayISO() : null,
          history_entry: makeHistory('Statut modifié depuis le web', author,
            statusLabel(editBase.draft.status), statusLabel(reserveDraft.status)),
        } : undefined;
        const photosChanged = reserveGalleryChanged(editBase.draft.photos, reserveDraft.photos);
        const staleRows = photosChanged ? planReservePhotoRowReconciliation(
          editBase.galleryRows, editingReserveId, reserveDraft.photos
            .filter(photo => photo.existing && photo.uri)
            .map(photo => ({ id: photo.id, uri: photo.original?.uri ?? photo.uri })),
        ).staleRows : [];
        if (staleRows.some(row => !String(row.id ?? '').trim()) || (staleRows.length && !canDelete(profile))) {
          throw new Error('La suppression de ces photos de la galerie n’est pas autorisée.');
        }

        const id = crypto.randomUUID();
        const kind = photosChanged || patch.companies || Object.hasOwn(patch, 'visite_id') || statusEvent
          ? 'reserve_edit_full' : 'reserve_edit';
        await outbox.changeReserveEdit({
          key: outboxOwner + ':' + kind + ':' + id,
          owner: outboxOwner,
          kind,
          createdAt: Date.now(),
          payload: {
            id, reserveId: editingReserveId, organization_id: profile.organization_id, version: editBase.row.version,
            patch, event: statusEvent, removePhotoIds: staleRows.map(row => row.id),
            basePhotos: photosChanged ? editBase.draft.photos : undefined, editFormat: 'field-delta', title,
          },
          files: photosChanged ? {
            ...reserveDraft,
            photos: reserveDraft.photos.map(photo => photo.file ? { ...photo, uri: '' } : photo),
          } : undefined,
          prepared: photosChanged ? editBase.recovered?.prepared : undefined,
        }, editBase.recovered);
        closeReserveModal();
        setNotice('Modification de réserve conservée dans la file de synchronisation.');
        if (navigator.onLine) await outbox.flush();
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : 'Impossible de conserver la modification.');
      } finally {
        setSaving(false);
      }
    } else {
      const id = generateReserveId(data.reserves, data.lots, reserveDraft.lotId);
      const insertPayload = {
        ...basePayload,
        id,
        created_at: todayISO(),
        photo_uri: null,
        photos: null,
        photo_annotations: null,
      };
      if (webPlanWriteScope(profile.organization_id)) {
        // Keep this outside the legacy network-failure handler. A lost
        // confirmation can never be copied into create_reserve_with_photos.
        try {
          await queueWebPlanWrite(outboxOwner,'create_reserve',{
            ...planReserveScope(insertPayload),id:crypto.randomUUID(),reserveId:id,
            fields:planCreateFields(insertPayload,reserveDraft.photos.length),
          });
          closeReserveModal();
          setNotice('Création de réserve conservée dans la file de synchronisation.');
          if (navigator.onLine) await outbox.flush();
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : 'Impossible de conserver cette création.');
        } finally { setSaving(false); }
        return;
      }
      let prepared: Awaited<ReturnType<typeof buildReservePhotoPatch>> | undefined;
      try {
        if (!navigator.onLine) {
          await queueReserve();
          return;
        }
        const photoPatch = prepared = await buildReservePhotoPatch(id, reserveDraft);
        const reservePayload = { ...insertPayload, photos: photoPatch.photos, photo_uri: photoPatch.photo_uri };
        const { data: inserted, error: insertError } = await (supabaseBrowser as any).rpc('create_reserve_with_photos', {
          p_reserve: reservePayload,
          p_photo_rows: photoPatch.photoRows ?? [],
        });
        if (insertError) throw insertError;
        const finalReserve = Array.isArray(inserted) ? (inserted[0] ?? reservePayload) : (inserted ?? reservePayload);
        setData(prev => ({ ...prev, reserves: [finalReserve, ...prev.reserves] }));
        await syncVisitReserveLink(id, reserveDraft.visiteId || null, null);
        triggerWebPush({ type: 'reserve-created', reserveId: String(id) });
        const createdWithPin = basePayload.plan_x != null && basePayload.plan_y != null;
        if (reserveDraft.planId && createdWithPin) {
          setSelectedReserveId(id);
          setSelectedPlanId(reserveDraft.planId);
          setActiveTab('plans');
        } else {
          openReserveDetailTab(id, finalReserve);
        }
        closeReserveModal();
        setNotice('Réserve créée.');
      } catch (insertError: any) {
        if (isWebNetworkFailure(insertError)) {
          try { await queueReserve(); }
          catch (cause) { setError(cause instanceof Error ? cause.message : 'Sauvegarde locale impossible.'); }
        } else setError(insertError?.message ?? 'Création de la réserve impossible.');
      }

      async function queueReserve() {
        await outbox.enqueue('create_reserve', insertPayload, reserveDraft, prepared);
        closeReserveModal();
        setSaving(false);
        setNotice('Réserve conservée sur ce navigateur. Elle sera envoyée au retour de la connexion.');
      }
    }
    setSaving(false);
  }

  async function submitVisit(event: React.FormEvent) {
    event.preventDefault();
    if (!profile || !canCreate(profile)) return;
    const title = visitDraft.title.trim();
    const project = data.chantiers.find(item => item.id === visitDraft.chantierId);
    const hasBuildingHierarchy = projectBuildings(project).length > 0;
    if (!title) {
      setError('Le titre de la visite est obligatoire.');
      return;
    }
    if (!visitDraft.date) {
      setError('La date de visite est obligatoire.');
      return;
    }
    if (hasBuildingHierarchy && visitDraft.visitedLocations.length === 0) {
      setError('Sélectionnez au moins un bâtiment dans le périmètre de visite.');
      return;
    }
    if (visitDraft.startTime && visitDraft.endTime && visitDraft.endTime <= visitDraft.startTime) {
      setError("L'heure de fin doit être après l'heure de début.");
      return;
    }
    setSaving(true);
    setError('');

    const recurrenceOffsets =
      visitDraft.recurrence === 'weekly' ? [0, 7, 14, 21] :
      visitDraft.recurrence === 'bimonthly' ? [0, 14, 28, 42] :
      [0];
    const singleLocation = hasBuildingHierarchy && visitDraft.visitedLocations.length === 1
      ? visitDraft.visitedLocations[0]
      : null;
    const coverPhotoUri = visitDraft.coverPhoto?.existing ? visitDraft.coverPhoto.uri : null;
    const basePayload = {
      chantier_id: visitDraft.chantierId || null,
      start_time: visitDraft.startTime || null,
      end_time: visitDraft.endTime || null,
      conducteur: visitDraft.conducteur.trim() || userLabel(profile, authUser),
      status: visitDraft.status,
      visit_type: visitDraft.visitType,
      concerned_company_ids: visitDraft.companyIds.length ? visitDraft.companyIds : null,
      visited_locations: hasBuildingHierarchy && visitDraft.visitedLocations.length ? visitDraft.visitedLocations : null,
      building: hasBuildingHierarchy ? (singleLocation?.buildingName ?? null) : (visitDraft.building.trim() || null),
      level: hasBuildingHierarchy ? null : (visitDraft.level.trim() || null),
      zone: visitDraft.zone.trim() || null,
      notes: visitDraft.notes.trim() || null,
      tags: visitDraft.tags.length ? visitDraft.tags : null,
      default_plan_id: hasBuildingHierarchy ? (singleLocation?.defaultPlanId ?? null) : (visitDraft.defaultPlanId || null),
      reserve_deadline_date: visitDraft.reserveDeadlineDate || null,
      checklist_items: visitDraft.checklistItems.length
        ? visitDraft.checklistItems.map(item => ({ ...item, checked: false }))
        : null,
      reserve_ids: [],
      participants: visitDraft.participants.length ? visitDraft.participants : null,
      cover_photo_uri: coverPhotoUri,
      created_at: new Date().toISOString(),
      organization_id: profile.organization_id ?? null,
    };
    const payloads = recurrenceOffsets.map((offset, index) => ({
      ...basePayload,
      id: `VIS-${crypto.randomUUID()}`,
      title: recurrenceOffsets.length > 1 ? `${title} — ${visitWeekPrefix(webLang)}${index + 1}` : title,
      date: addDaysISO(visitDraft.date, offset),
      status: index === 0 ? visitDraft.status : 'planned',
    }));

    const queued = await enqueueFieldWrites('visites', payloads.map(fields => ({
      action: 'insert', id: fields.id, fields,
    })), visitDraft.coverPhoto?.file ?? undefined);
    if (queued) {
      setVisitModalOpen(false);
      setActiveTab('visites');
    }
    setSaving(false);
  }

  async function updateVisitWeb(visit: any, patch: Record<string, any>, file?: File) {
    if (!profile || !canEdit(profile) || !visit?.id) return false;
    return enqueueFieldWrites('visites', [fieldUpdate(visit, patch)], file);
  }

  async function updateVisitChecklistItem(visit: any, itemId: string, checked: boolean) {
    return enqueueTerrainChange(visit.id, { action: 'visit_checklist_item', itemId, checked });
  }

  async function attachReservesToVisitWeb(visit: any, reserveIds: string[]) {
    if (!canCreate(profile) || !visit?.id || !reserveIds.length) return false;
    const moving = reserveIds.filter(id => {
      const reserve = fieldData.reserves.find(row => row.id === id);
      return (reserve?.visite_id && reserve.visite_id !== visit.id) || fieldData.visites.some(row =>
        row.id !== visit.id && Array.isArray(row.reserve_ids) && row.reserve_ids.includes(id));
    });
    const moveMessage = moving.length === 1
      ? '1 réserve est déjà liée à une autre visite. Elle sera retirée de son ancienne visite et ajoutée ici.'
      : `${moving.length} réserves sont déjà liées à une autre visite. Elles seront retirées de leur ancienne visite et ajoutées ici.`;
    if (moving.length && !window.confirm('Déplacer des réserves ? ' + moveMessage)) return false;
    return enqueueVisitReserves(visit.id, reserveIds, 'link');
  }

  async function deleteVisitWeb(visit: any) {
    if (!profile || !canDelete(profile) || !visit?.id) return;
    if (unsupportedPlanChange(visit)) return;
    if (!window.confirm(`Supprimer la visite « ${visit.title} » ? Les réserves resteront disponibles.`)) return;
    await enqueueFieldWrites('visites', [{ action: 'delete', id: visit.id, organization: visit.organization_id ?? null }]);
  }

  async function updateCompanyField(companyId: string, field: 'planned_workers' | 'actual_workers' | 'hours_worked', value: number) {
    if (!canUpdateAttendance(profile) || !Number.isFinite(value) || value < 0) return;
    const company = fieldData.companies.find(row => row.id === companyId);
    if (!company || Number(company[field] ?? 0) === value) return;
    const patch = field === 'actual_workers' ? {
      actual_workers: value, hours_worked: value * attendanceSettings.hours,
    } : { [field]: value };
    await enqueueFieldWrites('companies', [fieldUpdate(company, patch)]);
  }

  async function createCompanyWeb(payload: { name: string; email?: string; contact?: string; siret?: string; short_name?: string; insurance?: string; lots?: string[]; color?: string; logo_url?: string | null }) {
    if (!isAdmin(profile) || !payload.name.trim()) return null;
    const row = {
      id: crypto.randomUUID(),
      organization_id: profile?.organization_id ?? null,
      name: payload.name.trim(),
      short_name: payload.short_name?.trim() || payload.name.trim().slice(0, 4).toUpperCase(),
      email: payload.email?.trim() || null,
      contact: payload.contact?.trim() || '',
      siret: payload.siret?.trim() || null,
      insurance: payload.insurance?.trim() || null,
      lots: payload.lots ?? [],
      color: payload.color || '#003082',
      logo_url: payload.logo_url || null,
      planned_workers: 0,
      actual_workers: 0,
      hours_worked: 0,
    };
    const { data: inserted, error } = await supabaseBrowser.from('companies').insert(row).select().single();
    if (error) {
      setError(error.message);
      return null;
    }
    const saved = inserted ?? row;
    setData(prev => ({ ...prev, companies: [...prev.companies, saved] }));
    setNotice('Entreprise créée.');
    return saved;
  }

  async function updateCompanyWeb(companyId: string, payload: Record<string, any>) {
    if (!isAdmin(profile)) return false;
    if (legacyPlanBatch('field_write', { table:'companies', writes:[{action:'update',fields:payload}] }) &&
        unsupportedPlanChange()) return false;
    const { data: updated, error } = await supabaseBrowser.from('companies').update(payload).eq('id', companyId).select().maybeSingle();
    if (error || !updated) {
      setError(error?.message || 'Modification de l’entreprise refusée.');
      return false;
    }
    setData(prev => ({ ...prev, companies: prev.companies.map(item => item.id === companyId ? updated : item) }));
    return true;
  }

  async function deleteCompanyWeb(companyId: string) {
    if (!isAdmin(profile)) return;
    if (unsupportedPlanChange()) return;
    const previous = data.companies.find(item => item.id === companyId);
    setData(prev => ({ ...prev, companies: prev.companies.filter(item => item.id !== companyId) }));
    const { error } = await supabaseBrowser.from('companies').delete().eq('id', companyId);
    if (error) {
      setError(error.message);
      if (previous) setData(prev => ({ ...prev, companies: [...prev.companies, previous] }));
    }
  }

  async function removeUserWeb(userId: string) {
    if (!isAdmin(profile) || userId === profile?.id) return;
    const { data: revoked, error } = await supabaseBrowser.rpc('admin_revoke_membership', { p_user_id: userId });
    if (error || !revoked?.user_id) {
      setError(error?.message ?? 'Impossible de retirer ce membre.');
      return;
    }
    setData(prev => ({ ...prev, profiles: prev.profiles.filter(item => item.id !== userId) }));
    setNotice('Membre retiré.');
  }

  async function updateTaskQuick(task: any, patch: Record<string, any>) {
    if (!canEdit(profile)) return false;
    return enqueueFieldWrites('tasks', [fieldUpdate(task, patch)]);
  }

  async function addTaskComment(task: any, content: string) {
    if (!authUser || !content.trim()) return false;
    const comment = { id: crypto.randomUUID(), author: userLabel(profile, authUser), authorId: authUser.id, content: content.trim(), createdAt: new Date().toISOString() };
    return enqueueTerrainChange(task.id, { action: 'task_comment', change: { action: 'add', comment } }, comment.id);
  }

  async function changeTaskComment(task: any, commentId: string, action: 'edit' | 'delete') {
    if (!authUser || !canEdit(profile) || !Array.isArray(task.comments)) return;
    const comment = task.comments.find((item: any) => item.id === commentId);
    if (!comment || (comment.authorId ? comment.authorId !== authUser.id : comment.author !== userLabel(profile, authUser))) return;
    if (action === 'delete') {
      if (window.confirm('Supprimer ce commentaire ?')) {
        await enqueueTerrainChange(task.id, { action: 'task_comment', change: { action, commentId } });
      }
      return;
    }
    const previousContent = comment.content ?? comment.text ?? '';
    const content = (await askTextDialog('Modifier le commentaire', { defaultValue: previousContent }))?.trim();
    if (!content) return;
    await enqueueTerrainChange(task.id, {
      action: 'task_comment', change: { action, commentId, content, previousContent, editedAt: nowISO() },
    });
  }

  async function deleteTaskWeb(task: any) {
    if (!canDelete(profile) || !window.confirm('Supprimer la tâche « ' + task.title + ' » ?')) return;
    await enqueueFieldWrites('tasks', [{ action: 'delete', id: task.id, organization: task.organization_id ?? null }]);
  }

  async function createOprSignerLink(oprId: string, signerId: string) {
    const response = await fetch('/api/opr-signature', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + session?.access_token },
      body: JSON.stringify({ action: 'issue', oprId, signerId }),
    });
    const result = await response.json();
    if (!response.ok || !result.token) throw new Error(result.error || 'Lien de signature indisponible.');
    return window.location.origin + '/opr-session/' + encodeURIComponent(oprId) + '#access=' + encodeURIComponent(result.token);
  }

  function hasPendingOpr(id: string) {
    return outbox.rows.some(operation => {
      const pending = fieldWrites(operation);
      return pending?.table === 'oprs' && pending.writes.some(write => write.id === id);
    });
  }

  async function saveOprWeb(current: any, fields: Record<string, unknown>) {
    if ((current ? !canEdit(profile) || !canEditOpr(current) : !canCreate(profile)) || !profile?.organization_id) {
      throw new Error('Votre compte ne peut pas modifier cette OPR.');
    }
    if (!current && selectedProjectId === 'all') throw new Error('Sélectionnez le chantier de l’OPR.');
    if (current && hasPendingOpr(current.id)) throw new Error('Une modification de ce procès-verbal est déjà en attente.');
    const id = current?.id ?? 'OPR-' + crypto.randomUUID();
    const write: FieldWrite = current
      ? { action: 'update', id, fields, before: { opr_revision: current.opr_revision }, organization: current.organization_id ?? null }
      : { action: 'insert', id, fields: {
          ...fields, id, organization_id: profile.organization_id, chantier_id: selectedProjectId,
          conducteur: userLabel(profile, authUser), status: 'draft', opr_revision: 0,
        } };
    if (webPlanWriteScope(profile.organization_id) && legacyPlanBatch('field_write', { table:'oprs', writes:[write] }))
      throw new Error('La modification des réserves depuis une OPR est suspendue sur ce chantier pilote.');
    if (!await enqueueFieldWrites('oprs', [write])) throw new Error('Impossible de conserver le procès-verbal sur ce navigateur.');
    return id as string;
  }

  async function signOprWeb(opr: any) {
    if (!canEdit(profile) || !outboxOwner || !canSignOprDirectly(opr) || hasPendingOpr(opr.id)) return;
    const promptSignature = (title: string, defaultValue: string) =>
      new Promise<{ name: string; signature: string } | null>(resolve => {
        setTextPrompt({
          title, label: 'Nom complet', defaultValue, drawSignature: 'required',
          resolve: (name, drawing) => resolve(name && drawing ? { name, signature: drawing } : null),
        });
      });
    const conducteur = await promptSignature('Signature du conducteur de travaux', opr.conducteur || userLabel(profile, authUser));
    if (!conducteur || workspaceOwnerRef.current !== outboxOwner) return;
    const owner = await promptSignature('Signature du maître d’ouvrage', opr.maire_ouvrage || '');
    if (!owner || workspaceOwnerRef.current !== outboxOwner) return;
    await saveOprWeb(opr, {
      status: 'signed', signed_at: new Date().toISOString(), signed_by: conducteur.name,
      conducteur: conducteur.name, maire_ouvrage: owner.name,
      conducteur_signature: conducteur.signature, mo_signature: owner.signature,
    });
  }

  async function exportOprWeb(opr: OprSummary, kind: OprPrintKind) {
    if (!canExport(profile) || generatingReport) return;
    if (pilotReports()) {
      setError('Les rapports OPR sont suspendus pour le chantier pilote.');
      return;
    }
    const owner = workspaceOwnerRef.current;
    setGeneratingReport('opr-' + opr.id);
    setError('');
    try {
      const closedIds = new Set(opr.items.filter(item => item.status === 'reserve').map(item => item.reserveId));
      const reserves = kind !== 'levee' ? projectScoped.reserves : await mapWithConcurrency(projectScoped.reserves, 4, async reserve => {
        if (!closedIds.has(reserve.id) || reserve.status !== 'closed') return reserve;
        const candidates = reservePhotoItems(reserve, data.photos);
        const selected = ['defect', 'resolution'].map(photoKind => candidates.find(photo => (photo.kind || 'defect') === photoKind)).filter(Boolean);
        const resolved = await resolvePdfPhotoItems(selected);
        if (resolved.length !== selected.length) throw new Error('Une photographie de levée est inaccessible. Le PDF n’a pas été généré.');
        const photos = await Promise.all(resolved.map(async photo => {
          const uri = await imageUrlToPdfDataUrl(photo.uri);
          if (!uri || !/^data:image\/(?:png|jpe?g|webp);base64,/i.test(uri)) {
            pdfPhotoDataUrlCache.delete(photo.uri);
            throw new Error('Une photographie de levée n’a pas pu être chargée. Réessayez avant de générer le PDF.');
          }
          return { ...photo, uri };
        }));
        return { ...reserve, photos };
      });
      if (workspaceOwnerRef.current !== owner) return;
      printHtmlReport(buildWebOprPrint(opr, projectName(), reserves, kind, data.companies, reportLanguage), 'OPR-' + kind + '-' + opr.id + '.pdf');
    } catch (cause) {
      if (workspaceOwnerRef.current === owner) setError(cause instanceof Error ? cause.message : 'Export OPR impossible.');
    } finally {
      setGeneratingReport(null);
    }
  }

  async function deleteOprWeb(opr: any) {
    if (!canDelete(profile) || !opr?.id || opr.status !== 'draft' || hasPendingOpr(opr.id) ||
        (Array.isArray(opr.signatories) && opr.signatories.some((signer: any) => signer?.signed))) return false;
    if (!window.confirm(`Supprimer le brouillon « ${opr.title} » ?`)) return false;
    return enqueueFieldWrites('oprs', [{
      action: 'delete', id: opr.id, organization: opr.organization_id ?? null,
      before: { status: 'draft', opr_revision: opr.opr_revision },
    }]);
  }

  async function saveLotWeb(draft: LotDraft, current?: LotRow) {
    const organizationId = profile?.organization_id;
    if (!organizationId || (current ? !canEdit(profile) : !canCreate(profile))) throw new Error('Enregistrement du lot non autorisé.');
    const duplicate = data.lots.some(lot => lot.id !== current?.id && lot.organization_id === organizationId
      && sameName(lot.name, draft.name));
    if (duplicate) throw new Error('Un lot porte déjà ce nom.');
    const query = current
      ? supabaseBrowser.from('lots').update(draft).eq('id', current.id).eq('organization_id', organizationId)
      : supabaseBrowser.from('lots').insert({ ...draft, id: `lot-custom-${crypto.randomUUID()}`, organization_id: organizationId });
    const { data: row, error } = await query.select().maybeSingle();
    if (error || !row) throw new Error(error?.message || 'Enregistrement du lot refusé.');
    setData(previous => ({ ...previous, lots: [...previous.lots.filter(lot => lot.id !== row.id), row] }));
  }

  async function removeLotWeb(lot: LotRow) {
    if (!profile?.organization_id || !canDelete(profile) || STANDARD_LOTS.some(standard => standard.id === lot.id)) {
      throw new Error('Suppression du lot non autorisée.');
    }
    if (webPlanWriteScope(profile.organization_id)) throw Error('Suppression suspendue pour préserver les réserves liées au lot.');
    if ([...data.reserves, ...data.deletedReserves].some(reserve => reserve.lot_id === lot.id)) {
      throw new Error('Ce lot est encore associé à des réserves.');
    }
    const { data: row, error } = await supabaseBrowser.from('lots').delete()
      .eq('id', lot.id).eq('organization_id', profile.organization_id).select('id').maybeSingle();
    if (error || !row) throw new Error(error?.message || 'Suppression du lot refusée.');
    setData(previous => ({ ...previous, lots: previous.lots.filter(item => item.id !== lot.id) }));
  }

  async function createTaskWeb(payload: Record<string, any>) {
    if (!canCreate(profile)) return null;
    const row = {
      id: `TSK-${crypto.randomUUID()}`,
      organization_id: profile?.organization_id ?? null,
      chantier_id: selectedProjectId !== 'all' ? selectedProjectId : null,
      title: String(payload.title ?? '').trim(),
      description: String(payload.description ?? ''),
      company: payload.company || '',
      assignee: String(payload.assignee ?? ''),
      status: payload.status || 'todo',
      priority: payload.priority || 'medium',
      progress: Number(payload.progress ?? 0),
      start_date: payload.start_date || null,
      deadline: payload.deadline || '',
    };
    if (!row.title) return null;
    return await enqueueFieldWrites('tasks', [{ action: 'insert', id: row.id, fields: row }]) ? row : null;
  }

  async function updateProfileField(userId: string, patch: Partial<Profile>) {
    if (!isAdmin(profile)) return;
    const target = data.profiles.find(user => user.id === userId);
    if (!target) return;
    const { error: profileError } = await supabaseBrowser.rpc('admin_update_membership', {
      p_user_id: userId,
      p_role: patch.role ?? target.role,
      p_company_id: patch.company_id !== undefined ? patch.company_id : target.company_id ?? null,
      p_permissions_override: patch.permissions_override ?? target.permissions_override ?? {},
    });
    if (profileError) {
      setError(profileError.message);
      return;
    }
    setData(prev => ({
      ...prev,
      profiles: prev.profiles.map(user => user.id === userId ? { ...user, ...patch } : user),
    }));
    if (userId === profile?.id || userId === authUser?.id) {
      setProfile(previous => previous ? { ...previous, ...patch } : previous);
      if (patch.preferred_language !== undefined) {
        const nextPreference: WebLanguagePreference = patch.preferred_language ?? 'auto';
        const nextLang = resolveWebLanguagePreference(nextPreference, patch.preferred_language ?? null, deviceLanguage);
        setWebLanguagePreferenceState(nextPreference);
        setWebLangState(nextLang);
        syncReportLanguageWithInterface(nextLang);
        storeWebLanguagePreference(nextPreference, nextLang);
      }
    }
  }

  async function updateOwnProfile(patch: Partial<Profile>) {
    const profileId = profile?.id ?? authUser?.id;
    if (!profileId) throw new Error('Utilisateur introuvable.');
    setProfile(previous => previous ? { ...previous, ...patch } : previous);
    setData(prev => ({
      ...prev,
      profiles: prev.profiles.map(user => user.id === profileId ? { ...user, ...patch } : user),
    }));
    const { error: profileError } = await supabaseBrowser
      .from('profiles')
      .update(patch)
      .eq('id', profileId);
    if (profileError) {
      setError(profileError.message);
      throw profileError;
    }
  }

  async function updateNotificationField(field: string, value: boolean | string) {
    if (!authUser || !profile) return;
    const existing = data.notificationPreferences.find(row => row.user_id === authUser.id);
    const payload = {
      ...(existing ?? {}),
      user_id: authUser.id,
      organization_id: profile.organization_id ?? null,
      [field]: value,
      updated_at: new Date().toISOString(),
    };
    const { data: saved, error: prefError } = await supabaseBrowser
      .from('notification_preferences')
      .upsert(payload, { onConflict: 'user_id' })
      .select()
      .single();
    if (prefError) {
      setError(prefError.message);
      return;
    }
    setData(prev => ({
      ...prev,
      notificationPreferences: existing
        ? prev.notificationPreferences.map(row => row.user_id === authUser.id ? (saved ?? payload) : row)
        : [saved ?? payload, ...prev.notificationPreferences],
    }));
  }

  async function updateProjectSettings(projectId: string, patch: Record<string, any>) {
    if (!canEditChantier(profile)) return;
    if (legacyPlanBatch('field_write', { table:'chantiers', writes:[{action:'update',fields:patch}] }) &&
        unsupportedPlanChange()) throw Error('Modification suspendue pour préserver les plans du chantier.');
    setData(prev => ({
      ...prev,
      chantiers: prev.chantiers.map(project => project.id === projectId ? { ...project, ...patch } : project),
    }));
    const { error: projectError } = await supabaseBrowser
      .from('chantiers')
      .update(patch)
      .eq('id', projectId);
    if (projectError) {
      setError(projectError.message);
      throw projectError;
    }
  }

  async function saveChantierWeb(draft: any, base: any, submissionId: string) {
    const isCreate = !draft.id;
    const org = profile?.organization_id;
    if (!org || (isCreate ? !canCreate(profile) : !canEditChantier(profile))) return false;
    const name = String(draft.name ?? '').trim();
    if (!name) {
      setError('Le nom du chantier est obligatoire.');
      return false;
    }
    const buildings = projectBuildings({ buildings: draft.buildings });
    const payload = {
      name,
      address: String(draft.address ?? '').trim() || null,
      description: String(draft.description ?? '').trim() || null,
      start_date: base && draft.start_date === fieldDateInput(base.start_date) ? base.start_date ?? null : draft.start_date || null,
      end_date: base && draft.end_date === fieldDateInput(base.end_date) ? base.end_date ?? null : draft.end_date || null,
      status: draft.status || 'active',
      company_ids: Array.isArray(draft.company_ids) ? draft.company_ids : [],
      buildings: buildings.length ? JSON.stringify(buildings) : null,
    };
    setError('');
    setSaving(true);
    try {
      if (isCreate) {
        await outbox.enqueue('create_chantier', { id: submissionId, organization_id: org, project: payload });
        setNotice('Création du chantier conservée dans la file de synchronisation.');
        if (navigator.onLine) void outbox.flush();
        return true;
      }
      if (!base || base.id !== draft.id) return false;
      const baseBuildings = projectBuildings(base);
      const original = {
        ...base,
        address: base.address || null,
        description: base.description || null,
        status: base.status || 'active',
        company_ids: base.company_ids ?? [],
        buildings: baseBuildings.length ? JSON.stringify(baseBuildings) : null,
      };
      const patch = Object.fromEntries(Object.entries(payload).filter(([key, value]) => !sameFieldValue(value, original[key])));
      if (!Object.keys(patch).length) return true;
      const write = fieldUpdate(base, patch);
      if (write.action === 'update') write.before.deleted_at = null;
      return enqueueFieldWrites('chantiers', [write]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de conserver le chantier.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function deleteChantierWeb(project: any) {
    if (!profile || !canDelete(profile) || !project?.id) return false;
    if (unsupportedPlanChange(project)) return false;
    setSaving(true);
    setError('');
    const projectId = String(project.id);
    const reserveIds = [...data.reserves, ...data.deletedReserves]
      .filter(reserve => getChantierId(reserve) === projectId)
      .map(reserve => reserve.id);
    if (reserveIds.length > 0) {
      setError(`Suppression chantier bloquée : ${reserveIds.length} réserve(s) sont encore rattachées à ce chantier.`);
      setSaving(false);
      return false;
    }
    const { data: serverReserves, error: reserveCheckError } = await supabaseBrowser
      .from('reserves')
      .select('id')
      .eq('chantier_id', projectId)
      .limit(1);
    if (reserveCheckError) {
      setError(`Suppression chantier bloquée : vérification des réserves impossible (${reserveCheckError.message}).`);
      setSaving(false);
      return false;
    }
    if (serverReserves?.length) {
      setError('Suppression chantier bloquée : des réserves sont encore rattachées à ce chantier côté serveur.');
      setSaving(false);
      return false;
    }
    const confirmed = window.confirm(`Mettre le chantier vide "${project.name}" dans la corbeille ?`);
    if (!confirmed) {
      setSaving(false);
      return false;
    }
    const { error: projectError } = await (supabaseBrowser as any).rpc('soft_delete_chantier', {
      p_chantier_id: projectId,
      p_reason: 'web_delete_chantier',
    });
    if (projectError) {
      setError(projectError.message);
      setSaving(false);
      return false;
    }
    setData(prev => ({
      ...prev,
      chantiers: prev.chantiers.filter(item => item.id !== projectId),
      sitePlans: prev.sitePlans.filter(item => getChantierId(item) !== projectId),
    }));
    setSelectedProjectId(prev => prev === projectId ? (data.chantiers.find(item => item.id !== projectId)?.id ?? 'all') : prev);
    setSaving(false);
    return true;
  }

  async function createSitePlanWeb(draft: any, file: File | null) {
    if (!profile?.organization_id || !canCreate(profile)) return false;
    if (unsupportedPlanChange(draft)) return false;
    const name = String(draft.name ?? '').trim();
    const chantierId = String(draft.chantier_id || (selectedProjectId !== 'all' ? selectedProjectId : '')).trim();
    if (!name || !chantierId) {
      setError('Le nom du plan et le chantier sont obligatoires.');
      return false;
    }
    const fileType = file ? detectWebPlanFileType(file) : null;
    if (file && !fileType) {
      setError('Format plan non supporté. Utilisez PDF, image ou DXF.');
      return false;
    }
    const payload = {
      id: `PLAN-${crypto.randomUUID()}`, chantier_id: chantierId, name,
      building: String(draft.building ?? '').trim() || null,
      level: String(draft.level ?? '').trim() || null,
      building_id: draft.building_id || null, level_id: draft.level_id || null,
      uri: null, file_type: fileType, dxf_name: fileType === 'dxf' ? file?.name ?? null : null,
      uploaded_at: todayISO(), size: file ? formatWebFileSize(file.size) : null,
      revision_code: String(draft.revision_code ?? '').trim() || null,
      revision_number: draft.revision_code ? 1 : null,
      parent_plan_id: null, is_latest_revision: true,
      revision_note: String(draft.revision_note ?? '').trim() || null,
      annotations: [], organization_id: profile.organization_id,
    };
    setSaving(true);
    try {
      return await enqueueFieldWrites('site_plans', [{ action: 'insert', id: payload.id, fields: payload }], file ?? undefined);
    } finally {
      setSaving(false);
    }
  }

  async function updateSitePlanWeb(plan: any, patch: Record<string, any>, file?: File | null) {
    if (!profile?.organization_id || !canCreate(profile) || !plan?.id) return false;
    if (unsupportedPlanChange(plan)) return false;
    const fileType = file ? detectWebPlanFileType(file) : null;
    if (file && !fileType) {
      setError('Format plan non supporté. Utilisez PDF, image ou DXF.');
      return false;
    }
    const changed = Object.fromEntries(Object.entries(patch).filter(([key, value]) => key !== 'chantier_id' && (plan[key] ?? null) !== value));
    const fields = file ? {
      ...changed, uri: plan.uri ?? null, file_type: fileType, dxf_name: fileType === 'dxf' ? file.name : null,
      size: formatWebFileSize(file.size), uploaded_at: todayISO(), pdf_page_count: null,
    } : changed;
    if (!Object.keys(fields).length) return true;
    setSaving(true);
    try {
      return await enqueueFieldWrites('site_plans', [fieldUpdate(plan, fields)], file ?? undefined);
    } finally {
      setSaving(false);
    }
  }

  async function deleteSitePlanFileWeb(plan: any) {
    if (!profile || !canDelete(profile) || !plan?.id || !plan.uri) return false;
    if (unsupportedPlanChange(plan)) return false;
    return enqueueFieldWrites('site_plans', [fieldUpdate(plan, {
      uri: null, file_type: null, dxf_name: null, size: null, pdf_page_count: null,
    })]);
  }

  async function deleteSitePlanWeb(plan: any) {
    if (!profile || !canDelete(profile) || !plan?.id) return false;
    if (unsupportedPlanChange(plan)) return false;
    const confirmed = window.confirm(`Mettre le plan "${plan.name}" dans la corbeille ? Les réserves attachées bloqueront l'action tant qu'elles n'ont pas été migrées.`);
    if (!confirmed) return false;
    setSaving(true);
    setError('');
    const planId = String(plan.id);
    const linkedReserveIds = data.reserves.filter(reserve => getReservePlanId(reserve) === planId).map(reserve => reserve.id);
    if (linkedReserveIds.length) {
      setError(`Suppression du plan bloquée : ${linkedReserveIds.length} réserve(s) sont encore épinglées. Créez une révision ou migrez-les avant suppression.`);
      setSaving(false);
      return false;
    }
    const { error: deleteError } = await (supabaseBrowser as any).rpc('soft_delete_site_plan', {
      p_plan_id: planId,
      p_reason: 'web_delete_site_plan',
    });
    if (deleteError) {
      setError(deleteError.message ?? 'Suppression du plan impossible.');
      setSaving(false);
      return false;
    }
    setData(prev => ({
      ...prev,
      sitePlans: prev.sitePlans.filter(item => item.id !== planId),
    }));
    setSelectedPlanId(prev => prev === planId ? (data.sitePlans.find(item => item.id !== planId)?.id ?? null) : prev);
    setSaving(false);
    return true;
  }

  async function createSitePlanRevisionWeb(parentPlan: any, draft: any, file: File | null, migrateReserves: boolean) {
    const org = profile?.organization_id;
    if (!org || !canCreate(profile) || !parentPlan?.id) return false;
    if (unsupportedPlanChange(parentPlan)) return false;
    if (outbox.rows.some(operation => operation.kind === 'plan_revision' && operation.payload.parentId === parentPlan.id)) {
      setError('Une révision de ce plan est déjà dans la file de synchronisation.');
      return false;
    }
    const fileType = file ? detectWebPlanFileType(file) : null;
    if (file && !fileType) {
      setError('Format plan non supporté. Utilisez PDF, image ou DXF.');
      return false;
    }
    const revisionNumber = (Number(parentPlan.revision_number ?? parentPlan.revisionNumber ?? 1) || 1) + 1;
    const revisionCode = String(draft.revision_code ?? '').trim() || `R${String(revisionNumber).padStart(2, '0')}`;
    const newPlan = {
      id: `PLAN-${crypto.randomUUID()}`,
      chantier_id: parentPlan.chantier_id ?? parentPlan.chantierId,
      name: String(draft.name ?? '').trim() || parentPlan.name,
      building: String(draft.building ?? parentPlan.building ?? '').trim() || null,
      level: String(draft.level ?? parentPlan.level ?? '').trim() || null,
      building_id: draft.building_id ?? parentPlan.building_id ?? null,
      level_id: draft.level_id ?? parentPlan.level_id ?? null,
      file_type: fileType,
      dxf_name: fileType === 'dxf' ? file?.name ?? null : null,
      uploaded_at: todayISO(),
      size: file ? formatWebFileSize(file.size) : null,
      revision_code: revisionCode,
      revision_number: revisionNumber,
      revision_note: String(draft.revision_note ?? '').trim() || null,
    };
    setSaving(true);
    setError('');
    try {
      await outbox.enqueue('plan_revision', { id: newPlan.id, parentId: parentPlan.id, organization_id: org, newPlan, migrateReserves }, file ?? undefined);
      setNotice('Révision conservée sur ce navigateur en attendant sa synchronisation.');
      if (navigator.onLine) void outbox.flush();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de conserver cette révision.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function createDocumentWeb(payload: Record<string, any>, file: File | null) {
    if (!profile || !canCreate(profile) || !file) return null;
    const docType = payload.type || detectWebDocumentType(file);
    const row = {
      id: `DOC-${crypto.randomUUID().toUpperCase()}`,
      name: String(payload.name ?? file.name).trim() || file.name,
      type: docType,
      category: String(payload.category ?? '').trim() || (docType === 'technical' ? 'Technique' : docType === 'plan' ? 'Plans' : 'Documents'),
      uploaded_at: todayISO(),
      size: formatWebFileSize(file.size),
      version: Number(payload.version ?? 1) || 1,
      chantier_id: (payload.chantier_id ?? (selectedProjectId !== 'all' ? selectedProjectId : null)) || null,
      organization_id: profile.organization_id ?? null,
    };
    return await enqueueFieldWrites('documents', [{ action: 'insert', id: row.id, fields: row }], file) ? row : null;
  }

  async function deleteDocumentWeb(document: any) {
    if (!profile || !canDelete(profile) || !document?.id) return false;
    if (!window.confirm(`Supprimer le document "${document.name ?? document.title ?? document.id}" ?`)) return false;
    return enqueueFieldWrites('documents', [{ action: 'delete', id: document.id, organization: document.organization_id ?? null }]);
  }

  async function createTimeEntryWeb(payload: Record<string, any>) {
    if (!profile || !canUpdateAttendance(profile)) return null;
    const workerName = String(payload.worker_name ?? '').trim();
    if (!workerName) {
      setError('Le nom du compagnon est obligatoire.');
      return null;
    }
    const entry = {
      id: `TIME-${crypto.randomUUID()}`,
      date: payload.date || todayISO(),
      company_id: payload.company_id || null,
      company_name: payload.company_name || null,
      company_color: payload.company_color || '#10B981',
      worker_name: workerName,
      arrival_time: payload.arrival_time || '08:00',
      departure_time: payload.departure_time || null,
      notes: String(payload.notes ?? '').trim() || null,
      task_id: payload.task_id || null,
      task_title: payload.task_title || null,
      recorded_by: userLabel(profile, authUser),
      organization_id: profile.organization_id ?? null,
    };
    return await enqueueFieldWrites('time_entries', [{ action: 'insert', id: entry.id, fields: entry }]) ? entry : null;
  }

  async function updateTimeEntryWeb(entry: any, patch: Record<string, any>) {
    if (!profile || !canUpdateAttendance(profile) || !entry?.id) return null;
    return await enqueueFieldWrites('time_entries', [fieldUpdate(entry, patch)]) ? { ...entry, ...patch } : null;
  }

  async function recordTimeDeparturesWeb(entries: any[], time: string) {
    if (!profile || !canUpdateAttendance(profile)) return false;
    return enqueueFieldWrites('time_entries', entries.map(entry => fieldUpdate(entry, { departure_time: time })));
  }

  async function deleteTimeEntryWeb(entry: any) {
    if (!profile || !canDelete(profile) || !entry?.id) return false;
    if (!window.confirm(`Supprimer définitivement le pointage de ${entry.worker_name ?? 'ce compagnon'} ?`)) return false;
    return enqueueFieldWrites('time_entries', [{ action: 'delete', id: entry.id, organization: entry.organization_id ?? null }]);
  }

  async function createJournalEntryWeb(payload: Record<string, any>) {
    if (!profile || !canCreate(profile)) return null;
    const id = `JRN-${crypto.randomUUID()}`;
    const row = {
      id,
      organization_id: profile.organization_id ?? null,
      chantier_id: payload.chantier_id ?? null,
      entry_date: payload.date || todayISO(),
      weather: String(payload.weather ?? ''),
      weather_temp: payload.weatherTemp ?? null,
      weather_wind: payload.weatherWind ?? null,
      weather_code: payload.weatherCode ?? null,
      worker_count: Number(payload.workerCount ?? 0),
      work_done: String(payload.workDone ?? ''),
      materials: String(payload.materials ?? ''),
      incidents: String(payload.incidents ?? ''),
      observations: String(payload.observations ?? ''),
      visitors: String(payload.visitors ?? ''),
      author: userLabel(profile, authUser),
      author_id: profile.id ?? null,
    };
    return await enqueueFieldWrites('journal_entries', [{ action: 'insert', id, fields: row }], payload.photo) ? row : null;
  }

  function incidentProjectBuildings(incident: IncidentSource | null): ChantierBuilding[] {
    const projectId = incident ? String(incident.chantier_id ?? '') : selectedProjectId;
    const project = data.chantiers.find(item => item.id === projectId);
    return projectBuildings(project).filter(building => typeof building?.name === 'string' && building.name.trim());
  }

  function createReserveFromIncident(incident: IncidentSummary) {
    const projectId = data.chantiers.find(project => project.id === incident.source.chantier_id)?.id;
    openReserveCreate({ origin: {
      description: `Issu d’un incident : ${incident.title}.${incident.description ? ' ' + incident.description : ''}`,
      label: `Incident ${incident.severity === 'critical' ? 'critique' : 'majeur'} · ${incident.reportedAt}`,
      projectId,
      building: incident.building,
      level: incident.level,
      zone: incident.zone,
    } });
  }

  async function createIncidentWeb(payload: Record<string, any>) {
    if (!profile || !canCreate(profile)) return null;
    const id = `INC-${crypto.randomUUID()}`;
    const row = {
      id,
      organization_id: profile.organization_id ?? null,
      chantier_id: selectedProjectId !== 'all' ? selectedProjectId : null,
      title: String(payload.title ?? '').trim(),
      description: String(payload.description ?? ''),
      severity: payload.severity || 'moderate',
      status: payload.status || 'open',
      location: String(payload.location ?? ''),
      building: String(payload.building ?? ''),
      level: payload.level ?? null,
      zone: payload.zone ?? null,
      reported_at: payload.reported_at || todayISO(),
      reported_by: userLabel(profile, authUser),
      actions: String(payload.actions ?? ''),
      witnesses: String(payload.witnesses ?? ''),
    };
    if (!row.title || !row.location.trim()) return null;
    return await enqueueFieldWrites('incidents', [{ action: 'insert', id, fields: row }], payload.photo) ? row : null;
  }

  async function updateIncidentWeb(incident: any, { photo, removePhoto, ...patch }: Record<string, any>) {
    if (!profile || !canEdit(profile) || !incident?.id) return null;
    const currentStatus = normalizeIncidentStatus(incident.status);
    const next = {
      ...patch,
      ...(patch.status === 'resolved' && currentStatus !== 'resolved' ? { closed_at: todayISO(), closed_by: userLabel(profile, authUser) } : {}),
      ...(patch.status && patch.status !== 'resolved' && currentStatus === 'resolved' ? { closed_at: null, closed_by: null } : {}),
      ...(removePhoto && !(photo instanceof File) ? { photo_uri: null } : {}),
    };
    const write = fieldUpdate(incident, next);
    if (write.action === 'update' && photo instanceof File) write.before.photo_uri = incident.photo_uri ?? null;
    return await enqueueFieldWrites('incidents', [write], photo) ? { ...incident, ...next } : null;
  }

  async function deleteIncidentWeb(incident: any) {
    if (!profile || !canDelete(profile) || !incident?.id) return false;
    return enqueueFieldWrites('incidents', [{ action: 'delete', id: incident.id, organization: incident.organization_id ?? null }]);
  }

  async function updateJournalEntryWeb(entry: any, payload: Record<string, any>) {
    if (!profile || !canCreate(profile) || !entry?.id) return null;
    const current = fieldData.journalEntries.find(row => row.id === entry.id);
    if (!current) return null;
    const patch = {
      entry_date: payload.date || entry.entry_date,
      weather: String(payload.weather ?? entry.weather ?? ''),
      ...('weatherTemp' in payload ? { weather_temp: payload.weatherTemp } : {}),
      ...('weatherWind' in payload ? { weather_wind: payload.weatherWind } : {}),
      ...('weatherCode' in payload ? { weather_code: payload.weatherCode } : {}),
      worker_count: Number(payload.workerCount ?? entry.worker_count ?? 0),
      work_done: String(payload.workDone ?? entry.work_done ?? ''),
      materials: String(payload.materials ?? entry.materials ?? ''),
      incidents: String(payload.incidents ?? entry.incidents ?? ''),
      observations: String(payload.observations ?? entry.observations ?? ''),
      visitors: String(payload.visitors ?? entry.visitors ?? ''),
    };
    const write = fieldUpdate(current, patch);
    if (write.action === 'update' && payload.photo instanceof File) write.before.photo_uri = current.photo_uri ?? null;
    return await enqueueFieldWrites('journal_entries', [write], payload.photo) ? { ...entry, ...patch } : null;
  }

  async function deleteJournalEntryWeb(entry: any) {
    if (!profile || !canDelete(profile) || !entry?.id) return false;
    if (!window.confirm('Supprimer cette entrée de journal ?')) return false;
    const current = fieldData.journalEntries.find(row => row.id === entry.id);
    return current ? enqueueFieldWrites('journal_entries', [{ action: 'delete', id: current.id, organization: current.organization_id ?? null }]) : false;
  }

  async function migrateLocalJournalWeb(localEntries: any[], chantierId: string) {
    if (!profile || !localEntries.length) return true;
    const rows = localEntries.map(entry => ({
      id: String(entry.id ?? `JRN-${crypto.randomUUID()}`),
      organization_id: profile.organization_id ?? null,
      chantier_id: chantierId !== 'all' ? chantierId : null,
      entry_date: String(entry.date ?? ''),
      weather: String(entry.weather ?? ''),
      worker_count: Number(entry.workerCount ?? 0),
      work_done: String(entry.workDone ?? ''),
      materials: String(entry.materials ?? ''),
      incidents: String(entry.incidents ?? ''),
      observations: String(entry.observations ?? ''),
      visitors: String(entry.visitors ?? ''),
      author: String(entry.author ?? userLabel(profile, authUser)),
      author_id: profile.id ?? null,
    }));
    const { error: upsertError } = await supabaseBrowser
      .from('journal_entries')
      .upsert(rows, { onConflict: 'id', ignoreDuplicates: true });
    if (upsertError) {
      console.warn('[web] migration journal local', upsertError.message);
      return false;
    }
    setData(prev => {
      const known = new Set(prev.journalEntries.map((item: any) => String(item.id)));
      return { ...prev, journalEntries: [...rows.filter(row => !known.has(String(row.id))), ...prev.journalEntries] };
    });
    return true;
  }

  async function saveChecklistWeb(payload: Record<string, any>) {
    const isCreate = !payload.id;
    if (!profile || (isCreate ? !canCreate(profile) : !canEdit(profile))) return null;
    const row = {
      id: String(payload.id ?? `CHK-${crypto.randomUUID()}`),
      organization_id: profile.organization_id ?? null,
      chantier_id: payload.chantier_id ?? null,
      title: String(payload.title ?? ''),
      items: checklistItemsToRows(payload.items ?? []),
      author: String(payload.author ?? userLabel(profile, authUser)),
      author_id: profile.id ?? null,
    };
    const current = payload.id ? fieldData.checklists.find(item => item.id === row.id) : null;
    if (payload.id && !current) return null;
    const write: FieldWrite = current ? fieldUpdate(current, { title: row.title, items: row.items })
      : { action: 'insert', id: row.id, fields: row };
    return await enqueueFieldWrites('checklists', [write]) ? row : null;
  }

  async function updateChecklistItemsWeb(checklistId: string, items: any[]) {
    if (!profile || !canEdit(profile) || !checklistId) return false;
    const current = fieldData.checklists.find(row => row.id === checklistId);
    return current ? enqueueFieldWrites('checklists', [fieldUpdate(current, {
      items: checklistItemsToRows(items), updated_at: new Date().toISOString(),
    })]) : false;
  }

  async function deleteChecklistWeb(checklist: any) {
    if (!profile || !canDelete(profile) || !checklist?.id) return false;
    if (!window.confirm(`Supprimer la checklist « ${checklist.title ?? ''} » ?`)) return false;
    const current = fieldData.checklists.find(row => row.id === checklist.id);
    return current ? enqueueFieldWrites('checklists', [{ action: 'delete', id: current.id, organization: current.organization_id ?? null }]) : false;
  }

  async function migrateLocalChecklistsWeb(localChecklists: any[], chantierId: string) {
    if (!profile || !localChecklists.length) return true;
    const rows = localChecklists.map(checklist => ({
      id: String(checklist.id ?? `CHK-${crypto.randomUUID()}`),
      organization_id: profile.organization_id ?? null,
      chantier_id: chantierId !== 'all' ? chantierId : null,
      title: String(checklist.title ?? ''),
      items: checklistItemsToRows(checklist.items ?? []),
      author: String(checklist.createdBy ?? userLabel(profile, authUser)),
      author_id: profile.id ?? null,
    }));
    const { error: upsertError } = await supabaseBrowser
      .from('checklists')
      .upsert(rows, { onConflict: 'id', ignoreDuplicates: true });
    if (upsertError) {
      console.warn('[web] migration checklists locales', upsertError.message);
      return false;
    }
    setData(prev => {
      const known = new Set(prev.checklists.map((item: any) => String(item.id)));
      return { ...prev, checklists: [...rows.filter(row => !known.has(String(row.id))), ...prev.checklists] };
    });
    return true;
  }

  async function saveRegulatoryDocWeb(draft: any, file: File | null, base?: any) {
    if (!profile || (draft.id ? !canEdit(profile) : !canCreate(profile))) return null;
    const title = String(draft.title ?? '').trim();
    if (!title) {
      setError('Le titre du document réglementaire est obligatoire.');
      return null;
    }
    const payload = {
      type: draft.type || 'autre',
      title,
      company: String(draft.company ?? '').trim() || null,
      reference: String(draft.reference ?? '').trim() || null,
      issue_date: base && draft.issue_date === fieldDateInput(base.issue_date) ? base.issue_date ?? null : draft.issue_date || null,
      expiry_date: base && draft.expiry_date === fieldDateInput(base.expiry_date) ? base.expiry_date ?? null : draft.expiry_date || null,
      status: draft.status || 'missing',
      notes: String(draft.notes ?? '').trim() || null,
      uri: draft.uri ?? null,
      created_by: draft.created_by ?? userLabel(profile, authUser),
      organization_id: profile.organization_id ?? null,
    };
    const row = {
      id: draft.id || `REG-${crypto.randomUUID().toUpperCase()}`,
      ...payload,
      created_at: draft.created_at ?? nowISO(),
    };
    if (draft.id && base?.id !== draft.id) return null;
    const write: FieldWrite = base
      ? fieldUpdate(base, Object.fromEntries(Object.entries(payload).filter(([key, value]) =>
          key !== 'organization_id' && key !== 'created_by' && (value !== (base[key] ?? null) || (key === 'uri' && file)),
        )))
      : { action: 'insert', id: row.id, fields: row };
    if (write.action === 'update' && !Object.keys(write.fields).length) return row;
    return await enqueueFieldWrites('regulatory_docs', [write], file ?? undefined) ? row : null;
  }

  async function changeRegulatoryStatusWeb(doc: any, status: string) {
    if (!canEdit(profile) || !doc?.id || !Object.hasOwn(REGULATORY_STATUS_LABELS, status)) return false;
    return enqueueFieldWrites('regulatory_docs', [fieldUpdate(doc, { status })]);
  }

  async function deleteRegulatoryDocWeb(doc: any) {
    if (!profile || !canDelete(profile) || !doc?.id) return false;
    if (!window.confirm(`Supprimer le document réglementaire "${doc.title}" ?`)) return false;
    return enqueueFieldWrites('regulatory_docs', [{ action: 'delete', id: doc.id, organization: doc.organization_id ?? null }]);
  }

  function projectName() {
    if (selectedProjectId === 'all') return 'Tous les chantiers';
    return data.chantiers.find(project => project.id === selectedProjectId)?.name ?? 'Chantier';
  }

  function pilotReports() {
    return webPlanWriteScope(profile?.organization_id) || visibleLists.delegates(profile);
  }

  async function downloadPilotReport(
    type: 'individual_reserve' | 'global_reserves' | 'csv_reserves', rows: any[], language: TextLang,
  ) {
    const org = profile?.organization_id, user = authUser?.id;
    const watcher = planWatcher.current;
    if (!org || !profile || profile.role === 'super_admin' || supportOrg || !user || !planListLease ||
        !watcher || !visibleLists.delegates(profile) || !canExport(profile)) {
      throw new Error('Vérifiez votre compte et la synchronisation du chantier pilote.');
    }
    await downloadPlanReport({
      org, user, type, rows, language, signal: planListLease.signal,
      current: () => planListLease.isCurrent() && authUserIdRef.current === user &&
        statusOwner.current === actionOwner && planWatcher.current === watcher &&
        sameWorkspaceAuthority(workspaceSnapshotRef.current.profile, profile) &&
        canExport(workspaceSnapshotRef.current.profile),
      confirmed: () => workspaceSnapshotRef.current.data.reserves,
      async getSession() {
        const { data, error } = await supabaseBrowser.auth.getSession();
        return error ? null : data.session;
      },
      download: downloadBlobFile,
    });
  }

  async function emailReservePdf(reserve: any, language: TextLang) {
    if (!canExport(profile) || !reserve?.id || generatingReport) return;
    if (pilotReports()) {
      setError('L’envoi par email est suspendu pour le chantier pilote. Vous pouvez télécharger la fiche.');
      return;
    }
    const input = await askTextDialog('Envoyer la fiche PDF par email', {
      label: 'Adresses de l’organisation, séparées par une virgule',
    });
    if (input === null) return;
    const recipients = [...new Set(input.toLowerCase().split(/[,;\s]+/).filter(Boolean))];
    if (!recipients.length || recipients.length > 20 || recipients.some(email => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) {
      setError('Saisissez entre 1 et 20 adresses email valides.');
      return;
    }
    await generateWebReport('individual_reserve', { reserve, language, recipients });
  }

  async function generateWebReport(type: WebPdfReportType, options?: {
    visit?: any;
    incident?: any;
    company?: any;
    meeting?: MeetingReport;
    reserve?: any;
    reserves?: any[];
    plans?: any[];
    companyFilter?: string | null;
    statusFilter?: string | null;
    recipients?: string[];
    language?: 'fr' | 'en' | 'es';
    throwOnError?: boolean;
  }) {
    if (!canExport(profile)) {
      setError('Export PDF non autorisé pour ce profil.');
      return;
    }
    const selectedProjectName = projectName();
    const language = options?.language ?? reportLanguage;
    const reportKey = `${type}-${language}`;
    setGeneratingReport(reportKey);
    setError('');
    try {
      const targetReserve = options?.reserve ?? selectedReserve;
      const activeReserves = projectScoped.reserves.filter(reserve => !isReserveArchived(reserve));
      const targetReserves = type === 'daily' || type === 'weekly' ? activeReserves
        : type === 'company_slip' ? activeReserves.filter(reserve => reserveMatchesCompanyIdOrName(reserve, options?.company))
        : options?.reserves ?? filteredReserves;
      if (pilotReports()) {
        if (options?.recipients || (type !== 'individual_reserve' && type !== 'global_reserves')) {
          throw new Error('Seules les fiches et les listes de réserves actives sont disponibles pour le chantier pilote.');
        }
        if (type === 'individual_reserve' && targetReserve) {
          const r = targetReserve;
          const cover = r.photo_uri ?? r.photoUri;
          const photos = Array.isArray(r.photos) ? r.photos : [];
          const count = photos.length + (cover && !photos.some((p: any) => p?.uri === cover) ? 1 : 0);
          if (!(r.plan_id ?? r.planId) && (count || r.photo_annotations?.length || r.photoAnnotations?.length)) {
            throw new Error('Fiche indisponible. Les photos nécessitent un plan autorisé. La réserve reste dans la liste et le CSV.');
          }
          if (count > 24) throw new Error('La fiche dépasse la limite de 24 photos. Aucune photo n’a été retirée.');
        }
        await downloadPilotReport(type, type === 'individual_reserve' ? [targetReserve] : targetReserves, language);
        setNotice(type === 'individual_reserve' ? 'Fiche générée sans aperçu du plan.' : 'Liste générée sans photos.');
        return;
      }
      const targetPlans = options?.plans ?? projectScoped.plans;
      const reservePlanId = targetReserve?.plan_id ?? targetReserve?.planId;
      const reservePlan = reservePlanId ? projectScoped.plans.find((plan: any) => String(plan.id) === String(reservePlanId)) : null;
      const reportCompanies = data.companies.map(({ id, name, color }: any) => ({ id, name, color }));
      const pinNum = storedPlanNumber(targetReserve);
      const reservePlanImageUri = type === 'individual_reserve' && reservePlan
        ? await getPlanImageForReserveReport(reservePlan)
        : null;
      const reportPlans = type === 'plans'
        ? await toPdfPlanItemsForReport(targetPlans, targetReserves)
        : [];
      const reportReserves = type === 'plans'
        ? await toPdfReserveItemsForPlanReport(targetReserves)
        : type === 'global_reserves' || type === 'company_slip'
          ? await withPdfRemoteReservePhotoList(targetReserves, type === 'company_slip' ? 1 : REPORT_MAX_PHOTOS_PER_RESERVE)
          : targetReserves;
      const reportReserve = type === 'individual_reserve' && targetReserve
        ? await withPdfRemoteReservePhotos(targetReserve, INDIVIDUAL_RESERVE_MAX_PHOTOS)
        : targetReserve;
      const reportVisit = type === 'visit_report'
        ? await withPdfEmbeddedVisitMedia(options?.visit)
        : options?.visit;
      const payload = type === 'individual_reserve'
        ? {
            type,
            chantierName: selectedProjectName,
            reserve: reportReserve && planNumberForReport(reportReserve),
            companies: reportCompanies,
            planUri: reservePlanImageUri,
            planName: reservePlan?.name ?? null,
            planX: normalizePlanPercent(reportReserve?.plan_x ?? reportReserve?.planX),
            planY: normalizePlanPercent(reportReserve?.plan_y ?? reportReserve?.planY),
            pinNum,
            language,
            generatedAt: new Date().toISOString(),
          }
        : type === 'visit_report'
          ? {
              type,
              chantierName: selectedProjectName,
              visit: reportVisit,
              reserves: projectScoped.reserves.filter((reserve: any) => {
                const visitReserveIds = reportVisit?.reserve_ids ?? [];
                return reserve.visite_id === reportVisit?.id || visitReserveIds.includes(reserve.id);
              }).map(planNumberForReport),
              companies: reportCompanies,
              language,
              generatedAt: new Date().toISOString(),
            }
        : {
            type,
            chantierName: selectedProjectName,
            reserves: type === 'global_reserves' ? reportReserves.map(planNumberForReport) : reportReserves,
            plans: reportPlans,
            ...(type === 'plans' ? { usePlanPinNumbers: true } : {}),
            companies: reportCompanies,
            companyFilter: [options?.companyFilter, options?.statusFilter].filter(Boolean).join(' · ') || null,
            statusFilter: options?.statusFilter ?? null,
            ...(type === 'daily' || type === 'weekly' ? {
              companies: data.companies.filter(company => !profile?.organization_id || company.organization_id === profile.organization_id),
              tasks: projectScoped.tasks,
              incidents: projectScoped.incidents,
              author: userLabel(profile, authUser),
            } : {}),
            ...(type === 'company_slip' ? { company: options?.company } : {}),
            ...(type === 'incident' ? { incident: options?.incident, reserves: [] } : {}),
            ...(type === 'meeting' ? { meeting: options?.meeting, reserves: [] } : {}),
            language,
            generatedAt: new Date().toISOString(),
          };
      if (type === 'individual_reserve' && !targetReserve) {
        setError('Sélectionnez une réserve avant de générer sa fiche.');
        return;
      }
      if (type === 'global_reserves' && targetReserves.length === 0) {
        setError('Aucune réserve à exporter avec cette sélection.');
        return;
      }
      if (type === 'plans' && targetReserves.length === 0) {
        setError('Aucune réserve à exporter avec cette sélection.');
        return;
      }
      if (type === 'visit_report' && !options?.visit) {
        setError('Selectionnez une visite avant de generer son compte rendu.');
        return;
      }
      const filePart = selectedProjectName.replace(/[^a-z0-9]+/gi, '_').replace(/^_+|_+$/g, '') || 'BuildTrack';
      const typePart = {
        global_reserves: 'reserves', individual_reserve: 'reserve', plans: 'plans', visit_report: 'visite',
        daily: 'journalier', weekly: 'hebdomadaire', incident: 'incident', company_slip: 'bon_entreprise',
        meeting: 'reunion',
      }[type];
      const filename = `BuildTrack_${typePart}_${filePart}_${language}.pdf`;
      const { data: pdfAuthData } = await supabaseBrowser.auth.getSession();
      const requestPdfPayload = async (requestPayload: any): Promise<{ blob?: Blob; printHtml?: string; emailAccepted?: number }> => {
        const response = await fetch('/api/generate-pdf', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/pdf, application/json',
            ...(pdfAuthData.session?.access_token ? { Authorization: `Bearer ${pdfAuthData.session.access_token}` } : {}),
          },
          body: JSON.stringify(requestPayload),
        });
        const responseType = response.headers.get('content-type')?.toLowerCase() ?? '';
        if (response.ok && responseType.includes('application/pdf')) {
          const pdfBlob = await response.blob();
          if (pdfBlob.size <= 0) throw new Error('Le serveur a renvoyé un PDF vide.');
          return { blob: pdfBlob };
        }

        const rawResult = await response.text();
        let result: any = {};
        try {
          result = rawResult ? JSON.parse(rawResult) : {};
        } catch {
          throw new Error(pdfApiErrorMessage(response.status, rawResult));
        }
        if (!response.ok || !result.success) {
          throw new Error(pdfApiErrorMessage(response.status, rawResult, result));
        }
        if (requestPayload.sendByEmail) {
          if (!Number.isInteger(result.emailAccepted) || result.emailAccepted < 1) {
            throw new Error('Le serveur mail n’a pas confirmé l’envoi.');
          }
          return { emailAccepted: result.emailAccepted };
        }
        if (result.pdfBase64) return { blob: pdfBase64ToBlob(result.pdfBase64) };
        if (result.printHtml) return { printHtml: result.printHtml };
        throw new Error('Génération PDF impossible.');
      };

      if (type === 'individual_reserve' && options?.recipients?.length) {
        const { emailAccepted } = await requestPdfPayload({ ...payload, sendByEmail: true, recipients: options.recipients });
        setNotice(`Fiche PDF acceptée par le serveur mail pour ${emailAccepted}/${options.recipients.length} destinataire(s).`);
        return;
      }
      const batchPayloads = createWebPdfBatchPayloads(type, payload, language);
      let completedBatches = 0;
      if (batchPayloads.length > 1) {
        setNotice(`Préparation du rapport en ${batchPayloads.length} parties…`);
      }
      const batchResults = await mapWithConcurrency(
        batchPayloads,
        WEB_PDF_BATCH_CONCURRENCY,
        async batchPayload => {
          const result = await requestPdfPayload(batchPayload);
          completedBatches += 1;
          if (batchPayloads.length > 1) {
            setNotice(`Rapport PDF : ${completedBatches}/${batchPayloads.length} parties prêtes…`);
          }
          return result;
        },
      );
      const printFallback = batchResults.find(result => result.printHtml)?.printHtml;
      if (printFallback) {
        if (batchResults.length > 1) {
          throw new Error('Une partie du rapport nécessite l’impression du navigateur. Réessayez dans quelques instants.');
        }
        printHtmlReport(printFallback, filename);
      } else {
        const blobs = batchResults.map(result => result.blob).filter((blob): blob is Blob => Boolean(blob));
        if (blobs.length !== batchResults.length) throw new Error('Génération PDF incomplète.');
        const finalBlob = await mergePdfBlobs(blobs, filename.replace(/\.pdf$/i, ''));
        downloadBlobFile(finalBlob, filename);
      }
      setNotice('PDF généré.');
    } catch (err: any) {
      if (options?.throwOnError) throw err;
      setError(err?.message ?? 'Génération PDF impossible.');
    } finally {
      setGeneratingReport(null);
    }
  }

  async function downloadReservesCsv() {
    if (!canExport(profile)) return;
    try {
      if (pilotReports()) {
        await downloadPilotReport('csv_reserves', filteredReserves.filter(row =>
          !isReserveArchived(row) && !isReserveDeleted(row)), reportLanguage);
        return;
      }
      const [{ buildCsvReport }, { toReserve }, { fieldReportTranslator }] = await Promise.all([
        import('../../../lib/reserveCsv'), import('../../../lib/mappers'), import('@/lib/field-report-translation'),
      ]);
      const reserves = filteredReserves.map(toReserve);
      const csv = buildCsvReport(reserves, fieldReportTranslator(reportLanguage), localeForLang(reportLanguage));
      downloadBlobFile(new Blob(['\uFEFF', csv], { type: 'text/csv;charset=utf-8' }), `BuildTrack_reserves_${reportLanguage}.csv`);
    } catch {
      setError('Impossible de générer le CSV des réserves.');
    }
  }

  async function addGalleryPhoto(file: File, details: { caption: string; location: string }) {
    if (!canCreate(profile) || !profile?.organization_id || selectedProjectId === 'all') {
      throw new Error('Sélectionnez un chantier où vous pouvez ajouter une photo.');
    }
    if (!file.type.startsWith('image/') || file.size > 15 * 1024 * 1024) throw new Error('Choisissez une image de 15 Mo maximum.');
    const id = crypto.randomUUID();
    const row = {
      id, comment: details.caption.trim() || file.name, location: details.location.trim(), color_code: '#003082',
      taken_at: new Date().toISOString(), taken_by: userLabel(profile, authUser),
      chantier_id: selectedProjectId, organization_id: profile.organization_id,
    };
    if (!await enqueueFieldWrites('photos', [{ action: 'insert', id, fields: row }], file)) {
      throw new Error('Impossible de conserver cette photo sur ce navigateur.');
    }
  }

  async function editGalleryPhoto(photo: any, details: { caption: string; location: string }) {
    if (!canEdit(profile) || !photo?.id || photo.reserve_id || photo.reserveId) throw new Error('Cette photo se gère depuis sa réserve.');
    const write = fieldUpdate(photo, { comment: details.caption.trim() || 'Photo chantier', location: details.location.trim() });
    if (!await enqueueFieldWrites('photos', [write])) throw new Error('Impossible de conserver ces informations.');
  }

  async function deleteGalleryPhoto(photo: any) {
    if (!canDelete(profile) || photo.reserve_id || photo.reserveId) throw new Error('Cette photo se gère depuis sa réserve.');
    const { error } = await supabaseBrowser.rpc('soft_delete_photo', { p_photo_id: photo.id, p_reason: 'gallery_web' });
    if (error) throw new Error(error.message);
    setData(previous => ({ ...previous, photos: previous.photos.filter(row => row.id !== photo.id) }));
  }

  async function shareGalleryPhoto(photo: any, channelId: string, caption: string) {
    const attachmentRef = assetUrl(photo, 'photos');
    if (!attachmentRef || !data.channels.some(channel => channel.id === channelId)) throw new Error('Photo ou canal indisponible.');
    const sent = await sendMessage({ channelId, content: caption.trim() || photo.comment || '', attachmentRef }, false);
    if (!sent) throw new Error('La photo n’a pas pu être partagée dans le canal.');
  }

  async function uploadMessagePhoto(file: File, channelId: string) {
    return uploadRegisteredWebFile('photos', file, safeStorageName(`message_${channelId}_${crypto.randomUUID()}`), { destination: 'messages' });
  }

  function canManageMessageChannel(channel: MessageChannelRecord) {
    return ['group', 'custom'].includes(channel.type ?? '')
      && (isAdmin(profile) || channel.created_by_user_id === authUser?.id);
  }

  async function loadMessageChannelMembers(id: string) {
    const { data: members, error } = await supabaseBrowser.from('channel_members')
      .select('user_id').eq('channel_id', id).eq('status', 'active');
    if (error) throw new Error(error.message);
    return (members ?? []).map(member => String(member.user_id));
  }

  async function setMessageChannelPinned(id: string, pinned: boolean): Promise<'limit' | 'saved'> {
    const userId = authUser?.id;
    if (!userId || !data.channels.some(channel => channel.id === id)) throw new Error('Canal indisponible.');
    const { data: current, error: readError } = await supabaseBrowser.from('profiles')
      .select('pinned_channels').eq('id', userId).single();
    if (readError || !current || !Array.isArray(current.pinned_channels)) throw new Error('Épingles indisponibles.');
    const previous = current.pinned_channels as string[];
    if (pinned && !previous.includes(id) && previous.length >= 5) return 'limit';
    const next = pinned ? [...new Set([...previous, id])] : previous.filter(channelId => channelId !== id);
    const { data: saved, error: writeError } = await supabaseBrowser.from('profiles')
      .update({ pinned_channels: next }).eq('id', userId).eq('pinned_channels', JSON.stringify(previous))
      .select('pinned_channels').maybeSingle();
    if (writeError || !saved) throw new Error('Les épingles ont changé. Réessayez.');
    setProfile(value => value?.id === userId ? { ...value, pinned_channels: next } : value);
    return 'saved';
  }

  async function saveMessageChannel(draft: ChannelDraft, current: MessageChannelRecord | null) {
    const organizationId = current?.organization_id ?? profile?.organization_id;
    if (!authUser || !organizationId || (current ? !canManageMessageChannel(current) : !canCreate(profile))) {
      throw new Error('Votre compte ne peut pas modifier ce canal.');
    }
    const recipientId = draft.type === 'dm' ? draft.memberIds.find(memberId => memberId !== authUser.id) : null;
    if (draft.type === 'dm' && (current || !recipientId || draft.memberIds.length !== 2 || !draft.memberIds.includes(authUser.id))) {
      throw new Error('Sélectionnez un destinataire de votre organisation.');
    }
    const id = current?.id ?? (recipientId ? dmChannelIdByUserIds(authUser.id, recipientId) : 'channel-' + crypto.randomUUID());
    if (recipientId && data.channels.some(channel => channel.id === id && channel.organization_id === organizationId)) return id;
    const fields = { name: draft.name, description: draft.description, icon: draft.icon, color: draft.color };
    const result = draft.type !== 'custom'
      ? await supabaseBrowser.rpc('upsert_private_channel', {
        p_channel_id: id, p_type: draft.type, p_name: draft.name, p_description: draft.description,
        p_icon: draft.icon,
        p_color: draft.color, p_member_user_ids: draft.memberIds,
        p_organization_id: organizationId,
      })
      : await (current ? supabaseBrowser.from('channels').update(fields).eq('id', id)
        : supabaseBrowser.from('channels').insert({
          ...fields, id, type: 'custom', members: [],
          created_by: userLabel(profile, authUser), created_by_user_id: authUser.id, organization_id: organizationId,
        })).select().maybeSingle();
    let row = Array.isArray(result.data) ? result.data[0] : result.data;
    if (recipientId && result.error?.code === '23505') {
      const existing = await supabaseBrowser.from('channels').select('*').eq('organization_id', organizationId).eq('id', id).eq('type', 'dm').maybeSingle();
      row = existing.data;
    }
    if (!row) throw new Error(result.error?.message || 'Impossible d’enregistrer le canal.');
    setData(previous => ({ ...previous, channels: [row, ...previous.channels.filter(channel => channel.id !== id)] }));
    return id;
  }

  async function deleteMessageChannel(channel: MessageChannelRecord) {
    if (!canManageMessageChannel(channel)) return;
    const { data: deleted, error } = await supabaseBrowser.from('channels').delete().eq('id', channel.id).select('id').maybeSingle();
    if (error || !deleted) throw new Error(error?.message || 'Suppression du canal refusée.');
    setData(previous => ({
      ...previous,
      channels: previous.channels.filter(row => row.id !== channel.id),
      messages: previous.messages.filter(row => row.channel_id !== channel.id),
    }));
    setSelectedChannelId(current => current === channel.id ? '' : current);
  }

  async function actOnMessage(message: MessageRecord, action: MessageAction) {
    if (!authUser || !profile) throw new Error('Reconnectez-vous pour continuer.');
    if (action.type === 'reaction') {
      const name = userLabel(profile, authUser);
      const reactions = (message.reactions ?? {}) as Record<string, string[]>;
      const active = !(reactions[action.emoji] ?? []).includes(name);
      await outbox.enqueue('message_reaction', {
        id: crypto.randomUUID(), messageId: message.id, emoji: action.emoji, active,
      });
      setData(previous => ({ ...previous, messages: previous.messages.map(row => {
        if (row.id !== message.id) return row;
        const reactions = { ...(row.reactions ?? {}) };
        const names = (reactions[action.emoji] ?? []).filter((value: string) => value !== name);
        if (active) names.push(name);
        if (names.length) reactions[action.emoji] = names; else delete reactions[action.emoji];
        return { ...row, reactions };
      }) }));
      if (navigator.onLine) void outbox.flush();
      else setNotice('Réaction conservée sur ce navigateur. Elle sera envoyée au retour du réseau.');
      return;
    }
    if (message.sender_id !== authUser.id && !isAdmin(profile)) throw new Error('Action réservée à l’auteur ou à un administrateur.');
    const before = { sender_id: message.sender_id ?? null };
    const write: FieldWrite = action.type === 'delete'
      ? { action: 'delete', id: message.id, organization: message.organization_id ?? null, before }
      : {
        action: 'update', id: message.id, organization: message.organization_id ?? null,
        before: { ...before, is_pinned: message.is_pinned ?? null }, fields: { is_pinned: !message.is_pinned },
      };
    if (!await enqueueFieldWrites('messages', [write])) throw new Error('Impossible de conserver cette action.');
  }

  async function insertWebMessage(payload: Record<string, unknown>) {
    const result = await supabaseBrowser.from('messages').insert(payload).select().single();
    if (result.error?.code === '23505') {
      const prior = await supabaseBrowser.from('messages').select('*').eq('id', String(payload.id))
        .eq('channel_id', String(payload.channel_id)).eq('sender_id', String(authUser?.id)).maybeSingle();
      if (prior.error) throw prior.error;
      if (prior.data) return { row: prior.data, created: false };
    }
    if (result.error || !result.data) throw result.error ?? new Error('Message non enregistré.');
    return { row: result.data, created: true };
  }

  function acceptWebMessage(result: Awaited<ReturnType<typeof insertWebMessage>>) {
    setData(previous => ({ ...previous, messages: [result.row, ...previous.messages.filter(row => row.id !== result.row.id)] }));
    if (result.created) triggerWebPush({ type: 'message-created', messageId: String(result.row.id) });
  }

  async function enqueueVisitReserves(visitId: string, reserveIds: string[], action: 'link' | 'unlink') {
    if (!profile?.organization_id) return false;
    if (unsupportedReserveWrite()) return false;
    try {
      await outbox.enqueue('visit_reserves', {
        id: crypto.randomUUID(), organization_id: profile.organization_id, visitId, reserveIds, action,
      });
      if (navigator.onLine) void outbox.flush();
      else setNotice('Rattachement conservé sur ce navigateur. Il sera envoyé au retour du réseau.');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de conserver ce rattachement.');
      return false;
    }
  }

  async function enqueueFieldWrites(table: FieldTable, writes: FieldWrite[], file?: File) {
    if (!profile?.organization_id || !writes.length) return false;
    if (legacyPlanBatch('field_write', { table, writes }) && unsupportedPlanChange()) return false;
    setError('');
    try {
      await outbox.enqueue('field_write', {
        id: crypto.randomUUID(), organization_id: profile.organization_id, table, writes,
      }, file);
      if (navigator.onLine) void outbox.flush();
      else setNotice('Saisie conservée sur ce navigateur. Elle sera envoyée au retour du réseau.');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de conserver cette saisie.');
      return false;
    }
  }

  async function saveInventoryProductWeb(product: InventoryProductRow, fields: Record<string, unknown>, file: File | null) {
    const org = profile?.organization_id;
    if (!org || !canManageInventoryProducts(profile)) return false;
    const original = product as InventoryProductRow & Record<string, unknown>;
    const patch = Object.fromEntries(Object.entries(fields).filter(([key, value]) => (original[key] ?? null) !== value));
    const before = Object.fromEntries(Object.keys(patch).map(key => [key, original[key] ?? null]));
    if (file) before.photo_url = original.photo_url ?? null;
    if (!Object.keys(patch).length && !file) return true;
    try {
      await outbox.enqueue('inventory_product_edit', {
        id: crypto.randomUUID(), rowId: product.id, projectId: product.chantier_id, organization_id: org, before, patch,
      }, file ?? undefined);
      if (navigator.onLine) void outbox.flush();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Impossible de conserver la fiche produit.');
      return false;
    }
  }

  async function executeWebOperation(operation: WebQueuedOperation, stillOwned: () => boolean) {
    if (operation.planStatus) {
      const current = () => stillOwned() && operation.owner === outboxOwner &&
        statusOwner.current === actionOwner && authUserIdRef.current === authUser?.id;
      const active = !!profile && !supportOrg && profile.role !== 'super_admin' && visibleLists.delegates(profile);
      const outcome = await sendWebPlanStatus(operation, {
        owner: outboxOwner, org: profile?.organization_id ?? '', current,
        role: profile?.role,
        companyId: profile?.company_id,
        assignedReserve(id) {
          if (!planListLease?.isCurrent() || planListLease.signal.aborted || !planWatcher.current) return undefined;
          return workspaceSnapshotRef.current.data.reserves.find(row => row.id === id) ?? null;
        },
        commentReserve(id) {
          if (!planListLease?.isCurrent() || planListLease.signal.aborted || !planWatcher.current) return undefined;
          const snapshot = workspaceSnapshotRef.current.data;
          const row = snapshot.reserves.find(reserve => reserve.id === id);
          if (!row || !snapshot.sitePlans.some(plan => plan.id === row.plan_id &&
              plan.organization_id === row.organization_id && plan.chantier_id === row.chantier_id &&
              !plan.deleted_at && !plan.file_deleted_at && !plan.replaced_by_plan_id && plan.is_latest_revision !== false))
            return null;
          return row;
        },
        canEdit: active && canEdit(profile), canMovePins: active && canMovePins(profile),
        canEditOwn: active && resolveWebPermissions(profile).canEditOwn,
        canCreate: active && canCreate(profile), canDelete: active && canDelete(profile),
        async getSession() {
          const { data, error } = await supabaseBrowser.auth.getSession();
          return error ? null : data.session;
        },
      });
      if (!current()) return;
      if (outcome === 'published' || outcome === 'pending') {
        const message = operation.kind === 'plan_annotation' ? 'Annotations enregistrées.' :
          operation.kind === 'reserve_assigned_lift' ? 'Demande de levée enregistrée.' :
          operation.kind === 'plan_progress' ? 'Avancement enregistré.' :
          operation.kind === 'reserve_delete' ? 'Réserve mise en corbeille.' :
          operation.kind === 'create_reserve' ? 'Réserve créée.' :
          operation.kind === 'reserve_edit' ? 'Modification enregistrée.' : 'Statut enregistré.';
        setNotice(message + (outcome === 'pending' ? ' La mise à jour du plan est en attente.' : ''));
        if (operation.kind === 'reserve_delete') setSelectedReserveId(id => id === operation.payload.reserveId ? null : id);
        if (outcome === 'published' && authUser && visibleLists.delegates(profile)) {
          if (planWatcher.current) await planWatcher.current.refresh();
          else await loadEverything(authUser,{ background:true });
        }
      } else if (outcome === 'unavailable') {
        setError('Envoi suspendu. Vérifiez le compte et la disponibilité du service des plans.');
      }
      return;
    }
    if (holdLegacyPlanWrite(profile?.organization_id, operation)) {
      throw new Error('Vérifiez cette ancienne opération avant toute reprise sur le plan.');
    }
    const assertOwner = async () => {
      const { data: current } = await supabaseBrowser.auth.getSession();
      if (!stillOwned() || !current.session || current.session.user.id !== authUser?.id || operation.owner !== outboxOwner) {
        throw new Error('La session de synchronisation a changé.');
      }
    };
    await assertOwner();
    if (operation.kind === 'message_reaction') {
      const { id, messageId, emoji, active } = operation.payload;
      if (typeof id !== 'string' || typeof messageId !== 'string' || typeof emoji !== 'string' || typeof active !== 'boolean') throw new Error('Réaction invalide.');
      const { data: result, error } = await supabaseBrowser.rpc('set_message_reaction', {
        p_operation_id: id, p_message_id: messageId, p_emoji: emoji, p_active: active,
      });
      if (error) throw error;
      if (result?.applied !== true) throw new Error('Réaction non confirmée.');
      await assertOwner();
      setData(previous => ({ ...previous, messages: previous.messages.map(row => row.id === messageId ? { ...row, reactions: result.reactions } : row) }));
      return;
    }
    if (operation.kind === 'plan_progress') {
      let payload = operation.payload as unknown as ProgressOperation;
      if (typeof payload.id !== 'string' || typeof payload.planId !== 'string' || typeof payload.sourceRef !== 'string' || !Array.isArray(payload.changes)) throw new Error('Modification d’avancement invalide.');
      if(hasLocalMepPhotos(payload)){payload=await prepareMepPhotoOperation(payload,ref=>uploadMepWebPhoto(operation.owner,ref,assertOwner));await assertOwner();await saveWebOperation({...operation,payload:payload as unknown as Record<string,unknown>});}
      const { data: result, error } = await supabaseBrowser.rpc('apply_plan_progress', progressRpc(payload));
      if (error) throw error;
      if (result?.applied !== true) throw new Error('Enregistrement d’avancement non confirmé.');
      await assertOwner();
      return;
    }
    if (operation.kind === 'create_chantier') {
      const { id, organization_id, project } = operation.payload;
      if (!profile?.organization_id || organization_id !== profile.organization_id || !canCreate(profile)) {
        throw new Error('Votre compte ne peut plus créer de chantier.');
      }
      const { data: result, error, status } = await supabaseBrowser.rpc('create_web_chantier', {
        p_organization_id: organization_id, p_operation_id: id, p_chantier: project,
      });
      if (error) throw Object.assign(error, { status });
      if (!result?.project?.id) throw new Error('Le chantier n’a pas été enregistré.');
      if (!stillOwned() || result.project.deleted_at) return;
      setData(previous => ({
        ...previous,
        chantiers: [result.project, ...previous.chantiers.filter(row => row.id !== result.project.id)],
        channels: result.channel ? [result.channel, ...previous.channels.filter(row => row.id !== result.channel.id)] : previous.channels,
      }));
      if (activeTab === 'chantiers') setSelectedProjectId(result.project.id);
      setNotice('Chantier enregistré.');
      return;
    }
    if (operation.kind === 'reserve_workflow') {
      const { id, reserveId, organization_id, action, fields } = operation.payload;
      if (!profile?.organization_id || organization_id !== profile.organization_id ||
          (action === 'trash' ? !canDelete(profile) :
            !(canEdit(profile) || ((action === 'acknowledge' || action === 'sign_lift') && isSubcontractor(profile)))) ||
          (action === 'corrective_task' && !canCreate(profile))) {
        throw new Error('Votre compte ne peut plus effectuer cette action.');
      }
      const args = { p_organization_id: organization_id, p_reserve_id: reserveId, p_operation_id: id, p_payload: fields };
      const { data: result, error, status } = action === 'sign_lift'
        ? await supabaseBrowser.rpc('sign_web_reserve_lift', args)
        : action === 'trash' ? await supabaseBrowser.rpc('trash_web_reserve', {
          p_organization_id: organization_id, p_reserve_id: reserveId, p_operation_id: id,
        }) : await supabaseBrowser.rpc('apply_web_reserve_workflow', { ...args, p_action: action });
      if (error) throw Object.assign(error, { status });
      const row = result?.reserve;
      if (!row?.id) throw new Error('L’action sur la réserve n’a pas été enregistrée.');
      if (!stillOwned()) return;
      setData(previous => {
        const current = [...previous.reserves, ...previous.deletedReserves].find(reserve => reserve.id === row.id);
        const next = current && Number(current.version ?? 0) > Number(row.version ?? 0) ? current : row;
        const updateRows = (rows: any[], include: boolean) => {
          if (!include) return rows.filter(reserve => reserve.id !== row.id);
          if (!rows.some(reserve => reserve.id === row.id)) return [next, ...rows];
          return rows.map(reserve => reserve.id === row.id ? next : reserve);
        };
        return {
          ...previous,
          reserves: updateRows(previous.reserves, !next.deleted_at),
          deletedReserves: updateRows(previous.deletedReserves, Boolean(next.deleted_at)),
          tasks: result.task && !previous.tasks.some(task => task.id === result.task.id)
            ? [result.task, ...previous.tasks] : previous.tasks,
        };
      });
      if (action === 'restore' && !row.deleted_at) {
        setSelectedReserveId(current => current === row.id ? null : current);
        setNotice('Réserve restaurée.');
      }
      if (action === 'trash' && row.deleted_at) {
        setSelectedReserveId(current => current === row.id ? null : current);
        setNotice('Réserve mise en corbeille.');
      }
      if (action === 'reject_lift' && !result.replayed && row.status === 'in_progress') {
        triggerWebPush({ type: 'reserve-status-changed', reserveId: row.id, previousStatus: 'verification', newStatus: 'in_progress' });
      }
      return;
    }
    if (operation.kind === 'reserve_pin') {
      const org = profile?.organization_id;
      const { id, rowId, organization_id, patch } = operation.payload;
      if (!org || org !== organization_id || !canMovePins(profile)) throw new Error('Votre compte ne peut plus déplacer cette épingle.');
      const pin = patch as Record<string, unknown>;
      const { data: row, error, status } = await supabaseBrowser.rpc('apply_web_reserve_pin', {
        p_organization_id: org, p_reserve_id: rowId, p_plan_id: pin.plan_id, p_operation_id: id, p_x: pin.plan_x, p_y: pin.plan_y,
      });
      if (error) throw Object.assign(error, { status });
      if (!row?.id) throw new Error('L’épingle n’a pas été enregistrée.');
      if (stillOwned()) setData(previous => ({
        ...previous,
        reserves: previous.reserves.map(reserve => reserve.id === row.id && Number(reserve.version ?? 0) <= Number(row.version ?? 0) ? row : reserve),
      }));
      return;
    }
    if (operation.kind === 'inventory_product_edit') {
      const org = profile?.organization_id;
      const { rowId, projectId, organization_id, before, patch } = operation.payload;
      if (!org || org !== organization_id || !canManageInventoryProducts(profile)) throw new Error('Votre compte ne peut plus modifier cette fiche produit.');
      let media = typeof operation.prepared === 'string' ? operation.prepared : null;
      if (!media && operation.files instanceof File) {
        media = await uploadInventoryPhoto(operation.files, String(projectId), String(rowId));
        operation.prepared = media;
        operation.files = undefined;
        await saveWebOperation(operation);
      }
      await assertOwner();
      const fields = { ...(patch as Record<string, unknown>), ...(media ? { photo_url: media } : {}) };
      const { data: saved, error, status } = await supabaseBrowser.rpc('apply_web_inventory_edit', {
        p_organization_id: org, p_product_id: rowId, p_before: before, p_patch: fields,
      });
      if (error) throw Object.assign(error, { status });
      if (!saved?.id) throw new Error('La fiche produit n’a pas été enregistrée.');
      if (stillOwned()) setData(previous => ({
        ...previous, inventoryProducts: previous.inventoryProducts.map(row => row.id === saved.id && Number(row.version ?? 0) <= Number(saved.version ?? 0) ? saved : row),
      }));
      return;
    }
    if (operation.kind === 'terrain_action') {
      const org = profile?.organization_id;
      const { id, rowId, organization_id, change: value } = operation.payload;
      if (!org || org !== organization_id || !canEdit(profile)) throw new Error('Votre compte ne peut plus effectuer cette modification.');
      const change = value as WebTerrainChange;
      const comment = change.action === 'task_comment' ? change.change : null;
      const { data: row, error, status } = await supabaseBrowser.rpc('apply_web_terrain_action', {
        p_organization_id: org, p_id: rowId, p_operation_id: id, p_action: change.action,
        p_payload: !comment ? change : comment.action === 'add'
          ? { mutation: comment.action, content: comment.comment.content }
          : { ...comment, mutation: comment.action },
      });
      if (error) throw Object.assign(error, { status });
      if (!row?.id) throw new Error('La modification n’a pas été enregistrée.');
      if (stillOwned()) setData(previous => {
        if (change.action === 'reserve_archive') return {
          ...previous, reserves: previous.reserves.map(reserve => reserve.id === row.id && Number(reserve.version ?? 0) <= Number(row.version ?? 0) ? row : reserve),
        };
        if (change.action === 'visit_checklist_item') return {
          ...previous, visites: previous.visites.map(visit => visit.id === row.id ? { ...visit, checklist_items: row.checklist_items, status: row.status } : visit),
        };
        return { ...previous, tasks: previous.tasks.map(task => task.id === row.id ? { ...task, comments: row.comments } : task) };
      });
      return;
    }
    if (operation.kind === 'plan_revision') {
      const org = profile?.organization_id;
      const { parentId, organization_id, newPlan, migrateReserves } = operation.payload;
      if (!org || org !== organization_id || !canCreate(profile)) throw new Error('Votre compte ne peut plus créer cette révision.');
      const draft = newPlan as Record<string, unknown>;
      let media = typeof operation.prepared === 'string' ? operation.prepared : null;
      if (!media && operation.files instanceof File) {
        media = await uploadWebFile('documents', operation.files, `revision_${draft.id}`);
        operation.prepared = media;
        operation.files = undefined;
        await saveWebOperation(operation);
      }
      await assertOwner();
      const { data: result, error, status } = await supabaseBrowser.rpc('create_web_plan_revision', {
        p_organization_id: org, p_parent_plan_id: parentId, p_new_plan: { ...draft, uri: media }, p_migrate_reserves: migrateReserves,
      });
      if (error) throw Object.assign(error, { status });
      if (!result?.plan?.id) throw new Error('La révision n’a pas été enregistrée.');
      if (!stillOwned()) return;
      const saved = result.plan;
      setSelectedPlanId(current => current === parentId && saved.is_latest_revision ? saved.id : current);
      if (result.replayed && authUser) {
        await loadEverything(authUser, { background: true });
      } else {
        setData(previous => ({
          ...previous,
          sitePlans: [saved, ...previous.sitePlans.filter(plan => plan.id !== saved.id).map(plan => plan.id === parentId
            ? { ...plan, is_latest_revision: false, replaced_by_plan_id: saved.id, revision_number: plan.revision_number ?? (saved.revision_number - 1) } : plan)],
          reserves: previous.reserves.map(reserve => Number(result.migrated_count) > 0 && getReservePlanId(reserve) === parentId
            && reserve.status != null && !isReserveClosed(reserve) && !isReserveArchived(reserve) && !isReserveDeleted(reserve)
            ? { ...reserve, plan_id: saved.id, plan_number: null, planNumber: null } : reserve),
        }));
        if (Number(result.migrated_count) > 0 && authUser) await loadEverything(authUser, { background: true });
      }
      setNotice(Number(result.migrated_count) > 0
        ? `Révision enregistrée. ${result.migrated_count} réserve(s) migrée(s).`
        : 'Révision de plan enregistrée.');
      return;
    }
    if (operation.kind === 'reserve_comment' || operation.kind === 'plan_annotation') {
      const org = profile?.organization_id;
      if (!org || operation.payload.organization_id !== org) throw new Error('Cette saisie n’appartient plus à la session.');
      if (operation.kind === 'reserve_comment') {
        const change = operation.payload.change as ReserveCommentChange;
        if (!(canCreate(profile) || canUseReserveTunnel(profile))) throw new Error('Votre compte ne peut plus commenter cette réserve.');
        const { data: row, error, status } = await supabaseBrowser.rpc('apply_web_reserve_comment', {
          p_reserve_id: operation.payload.reserveId, p_organization_id: org, p_action: change.action,
          p_comment_id: change.action === 'add' ? change.comment.id : change.commentId,
          p_content: change.action === 'add' ? change.comment.content : change.action === 'edit' ? change.content : null,
          p_previous_content: change.action === 'edit' ? change.previousContent : null,
        });
        if (error) throw Object.assign(error, { status });
        if (!row?.id) throw new Error('Le commentaire n’a pas pu être enregistré.');
        if (stillOwned()) setData(previous => ({
          ...previous, reserves: previous.reserves.map(reserve => reserve.id === row.id && Number(reserve.version ?? 0) <= Number(row.version ?? 0) ? row : reserve),
        }));
      } else {
        if (!canCreate(profile)) throw new Error('Votre compte ne peut plus annoter ce plan.');
        const delta = operation.payload.delta as PlanAnnotationDelta;
        const { data: row, error, status } = await supabaseBrowser.rpc('apply_web_plan_annotations', {
          p_plan_id: operation.payload.planId, p_organization_id: org, p_added: delta.added, p_removed: delta.removed,
        });
        if (error) throw Object.assign(error, { status });
        if (!row?.id) throw new Error('Le plan n’a pas pu être annoté.');
        if (stillOwned()) setData(previous => ({
          ...previous, sitePlans: previous.sitePlans.map(plan => plan.id === row.id ? { ...plan, annotations: row.annotations } : plan),
        }));
      }
      return;
    }
    if (operation.kind === 'reserve_lift') {
      const { id, reserveId, organization_id, comment, photoName, fromStatus } = operation.payload;
      if (!profile?.organization_id || organization_id !== profile.organization_id || !canUseReserveTunnel(profile)) {
        throw new Error('Votre compte ne peut plus envoyer cette demande de levée.');
      }
      let media = typeof operation.prepared === 'string' ? operation.prepared : null;
      if (!media && operation.files instanceof File) {
        media = await uploadWebFile('photos', operation.files, 'reserve_' + reserveId + '_lift_' + id);
        operation.prepared = media;
        operation.files = undefined;
        await saveWebOperation(operation);
      }
      await assertOwner();
      const { data: result, error, status } = await supabaseBrowser.rpc('apply_web_reserve_lift', {
        p_operation_id: id, p_reserve_id: reserveId, p_organization_id: organization_id,
        p_comment: comment, p_photo_uri: media, p_photo_name: photoName ?? null,
      });
      if (error) throw Object.assign(error, { status });
      if (!result?.reserve) throw new Error('La demande de levée a été refusée.');
      if (stillOwned()) {
        setData(previous => ({
          ...previous,
          reserves: previous.reserves.map(row => row.id === reserveId ? result.reserve : row),
          photos: result.photo ? [result.photo, ...previous.photos.filter(row => row.id !== result.photo.id)] : previous.photos,
        }));
        setNotice('Demande de levée enregistrée.');
        if (result.reserve.status === 'verification' && !operation.payload.notificationRequested) {
          operation.payload.notificationRequested = true;
          await saveWebOperation(operation);
          if (stillOwned()) triggerWebPush({
            type: 'reserve-status-changed', reserveId: String(reserveId), newStatus: 'verification', previousStatus: String(fromStatus),
          });
        }
      }
      return;
    }
    if (operation.kind === 'visit_reserves') {
      const { visitId, reserveIds, action, organization_id } = operation.payload;
      if (!profile?.organization_id || organization_id !== profile.organization_id ||
          (action === 'link' ? !canCreate(profile) : action !== 'unlink' || !canEdit(profile))) {
        throw new Error('Votre compte ne peut plus modifier ce rattachement.');
      }
      const result = await supabaseBrowser.rpc(action === 'link' ? 'link_reserves_to_visite' : 'unlink_reserves_from_visite', {
        p_visite_id: visitId, p_reserve_ids: reserveIds,
      });
      if (result.error) throw Object.assign(result.error, { status: result.status });
      if (stillOwned() && authUser) await loadEverything(authUser, { background: true });
      return;
    }
    if (operation.kind === 'field_write') {
      const change = fieldWrites(operation);
      const org = profile?.organization_id;
      if (!change || !org || org !== operation.payload.organization_id) throw new Error('Cette saisie n’appartient plus à la session.');
      const { table, writes } = change;
      if (writes.some(write => !(table === 'messages'
        ? write.action !== 'insert' && (isAdmin(profile) || write.before?.sender_id === authUser?.id)
        : write.action === 'delete' ? canDelete(profile)
        : table === 'chantiers' ? write.action === 'update' && canEditChantier(profile)
        : table === 'site_plans' ? (write.action === 'update' && write.fields.uri === null ? canDelete(profile) : canCreate(profile))
          : table === 'companies' ? write.action === 'update' && canUpdateAttendance(profile)
          : table === 'time_entries' ? canUpdateAttendance(profile)
          : write.action === 'insert' || table === 'journal_entries' ? canCreate(profile) : canEdit(profile)))) {
        throw new Error('Votre compte ne peut plus enregistrer cette saisie.');
      }
      const config = fieldTables[table];
      const attachment = 'media' in config ? config.media : null;
      let media = typeof operation.prepared === 'string' ? operation.prepared : null;
      if (!media && attachment && operation.files instanceof File) {
        media = await uploadWebFile(attachment.bucket, operation.files, `${table}_${writes[0].id}`);
        operation.prepared = media;
        operation.files = undefined;
        await saveWebOperation(operation);
      }

      const state = fieldTables[table].state;
      for (const [writeIndex, write] of writes.entries()) {
        await assertOwner();
        const rowOrg: string | null = write.action === 'insert' ? org : write.organization;
        if (rowOrg && rowOrg !== org) throw new Error('Cette saisie appartient à une autre organisation.');
        const scope = <T extends { eq: any; is: any }>(query: T): T => rowOrg
          ? query.eq('organization_id', rowOrg) : query.is('organization_id', null);
        const matchBefore = <T extends { eq: any; is: any }>(query: T, before: Record<string, unknown> = {}): T => {
          for (const [key, value] of Object.entries(before)) {
            query = value == null ? query.is(key, null)
              : query.eq(key, typeof value === 'object' ? JSON.stringify(value) : value);
          }
          return query;
        };
        let saved: any = null;
        if (write.action === 'delete' && table === 'visites') {
          const result = await supabaseBrowser.rpc('delete_web_visit', { p_visit_id: write.id });
          if (result.error) throw Object.assign(result.error, { status: result.status });
          if (stillOwned()) setData(previous => ({
            ...previous, reserves: previous.reserves.map(reserve =>
              reserve.visite_id === write.id ? { ...reserve, visite_id: null } : reserve),
          }));
        } else if (write.action === 'delete') {
          const result = await matchBefore(scope(supabaseBrowser.from(table).delete().eq('id', write.id)), write.before).select('id').maybeSingle();
          if (result.error) throw Object.assign(result.error, { status: result.status });
          if (!result.data) {
            const current = await scope(supabaseBrowser.from(table).select('id').eq('id', write.id)).maybeSingle();
            if (current.error) throw Object.assign(current.error, { status: current.status });
            if (current.data) throw new Error('La suppression a été refusée.');
          }
        } else {
          const fields = {
            ...write.fields,
            ...(media && attachment ? { [attachment.field]: media } : {}),
          };
          if (write.action === 'insert') {
            const result = await supabaseBrowser.from(table).upsert({ ...fields, id: write.id, organization_id: org }, {
              onConflict: 'id', ignoreDuplicates: true,
            }).select().maybeSingle();
            if (result.error) throw Object.assign(result.error, { status: result.status });
            saved = result.data;
          } else if (table === 'oprs' && Array.isArray(fields.items)) {
            const result = await supabaseBrowser.rpc('update_web_opr_items', {
              p_opr_id: write.id, p_expected_revision: write.before.opr_revision, p_fields: fields,
            });
            if (result.error) throw Object.assign(result.error, { status: result.status });
            saved = result.data?.opr;
            if (!saved?.id) throw new Error('Le procès-verbal n’a pas été enregistré.');
            if (stillOwned()) setData(previous => ({ ...previous, reserves: previous.reserves.map(reserve =>
              result.data.reserves?.find((row: any) => row.id === reserve.id) ?? reserve),
            }));
          } else if (table === 'site_plans' && fields.uri === null) {
            const result = await supabaseBrowser.rpc('remove_web_plan_file', {
              p_organization_id: org, p_plan_id: write.id, p_expected_uri: write.before.uri,
            });
            if (result.error) throw Object.assign(result.error, { status: result.status });
            saved = result.data;
          } else if (table === 'site_plans' && media) {
            const result = await supabaseBrowser.rpc('replace_web_plan_file', {
              p_organization_id: org, p_plan_id: write.id, p_before: write.before, p_patch: fields,
            });
            if (result.error) throw Object.assign(result.error, { status: result.status });
            saved = result.data;
          } else {
            const query = matchBefore(scope(supabaseBrowser.from(table).update(fields).eq('id', write.id)), write.before);
            const result = await query.select().maybeSingle();
            if (result.error) throw Object.assign(result.error, { status: result.status });
            saved = result.data;
          }
          if (!saved) {
            const current = await scope(supabaseBrowser.from(table).select('*').eq('id', write.id)).maybeSingle();
            if (current.error) throw Object.assign(current.error, { status: current.status });
            if (!current.data || (table === 'chantiers' && current.data.deleted_at) ||
                (write.action === 'update' && !fieldWriteApplied(current.data, fields))) {
              throw new Error('La fiche a changé ou n’est plus accessible. La saisie est conservée dans la file.');
            }
            saved = current.data;
          }
        }
        if (stillOwned() && table === 'companies' && saved && write.action !== 'delete') companyRefreshGuard.remember(saved, Object.keys(write.fields));
        if (stillOwned()) setData(previous => {
          const rows = previous[state];
          const index = rows.findIndex(row => row.id === write.id);
          return { ...previous, [state]: !saved ? rows.filter(row => row.id !== write.id)
            : index < 0 ? [saved, ...rows] : rows.map(row => row.id === write.id ? saved : row) };
        });
        if (stillOwned() && table === 'site_plans' && saved) {
          if (write.action === 'insert') setSelectedPlanId(saved.id);
          setNotice(write.action === 'update' && write.fields.uri === null ? 'Fichier retiré du plan.' : 'Plan enregistré.');
        }
        if (stillOwned() && writeIndex < writes.length - 1) {
          operation.payload.writes = writes.slice(writeIndex + 1);
          await saveWebOperation(operation);
        }
      }
      return;
    }
    if (operation.kind === 'reserve_edit_full') {
      if (!canEdit(profile) || operation.payload.organization_id !== profile?.organization_id) {
        throw new Error('Votre compte ne peut plus modifier cette réserve.');
      }
      const reserveId = String(operation.payload.reserveId);
      const draft = operation.files as ReserveDraft | undefined;
      const uploaded = (operation.prepared ?? {}) as Record<string, UploadedReservePhoto>;
      const remaining = draft?.photos.filter(photo => photo.file && !uploaded[photo.id]) ?? [];
      if (remaining.length) {
        const { data: current, error, status } = await supabaseBrowser.from('reserves')
          .select('version').eq('id', reserveId).eq('organization_id', operation.payload.organization_id).maybeSingle();
        if (error) throw Object.assign(error, { status });
        if (!current) throw new Error('La réserve n’est plus accessible.');
        if (current.version !== operation.payload.version) {
          throw new ReserveEditConflict('La réserve a changé depuis cette modification. Le brouillon est conservé dans la file.');
        }
      }
      for (const photo of remaining) {
        await assertOwner();
        uploaded[photo.id] = {
          url: await uploadWebFile('photos', photo.file!, `reserve_${reserveId}_${photo.kind ?? 'defect'}`),
          takenAt: new Date().toISOString(),
        };
        operation.prepared = uploaded;
        await saveWebOperation(operation);
      }
      await assertOwner();
      const gallery = draft ? await buildReservePhotoPatch(reserveId, draft, uploaded) : null;
      const event = operation.payload.event as { from_status: string; to_status: string } | undefined;
      const { data: result, error, status } = await supabaseBrowser.rpc(event ? 'apply_web_reserve_form' : 'apply_web_reserve_edit', {
        p_operation_id: operation.payload.id, p_reserve_id: reserveId, p_base_version: operation.payload.version,
        p_patch: operation.payload.patch,
        p_gallery: gallery ? {
          photos: gallery.photos ?? [], rows: gallery.photoRows, remove_ids: operation.payload.removePhotoIds,
        } : null,
        ...(event ? { p_status_event: event } : {}),
      });
      if (error) throw Object.assign(error, { status });
      if (result?.status === 'version_conflict') {
        throw new ReserveEditConflict('La réserve a changé depuis cette modification. Le brouillon est conservé dans la file.');
      }
      if (result?.status === 'forbidden') throw new Error('Votre compte ne peut plus modifier cette réserve.');
      if (result?.status !== 'ok') throw new Error('La modification de réserve a été refusée.');
      if (stillOwned() && authUser) await loadEverything(authUser, { background: true });
      if (stillOwned()) {
        setNotice('Réserve mise à jour.');
        if (event) {
          const { data: current } = await supabaseBrowser.from('reserves').select('status').eq('id', reserveId).maybeSingle();
          if (stillOwned() && current?.status === event.to_status) triggerWebPush({
            type: 'reserve-status-changed', reserveId, newStatus: event.to_status, previousStatus: event.from_status,
          });
        }
      }
      return;
    }
    if (operation.kind === 'reserve_edit' || operation.kind === 'reserve_status') {
      if (!canEdit(profile) || operation.payload.organization_id !== profile?.organization_id) {
        throw new Error('Votre compte ne peut plus modifier cette réserve.');
      }
      const reserveId = String(operation.payload.reserveId);
      const operationId = String(operation.payload.id);
      const isStatus = operation.kind === 'reserve_status';
      const event = operation.payload.event as { to_status: string; from_status: string } | undefined;
      const request = isStatus
        ? { fn: 'append_reserve_status_event', event }
        : { fn: 'apply_reserve_patch', reserve_id: reserveId, base_version: operation.payload.version, patch: operation.payload.patch };
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(request)));
      const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
      await assertOwner();
      const { data: result, error, status } = isStatus
        ? await supabaseBrowser.rpc(request.fn, { p_operation_id: operationId, p_request_hash: hash, p_event: event })
        : await supabaseBrowser.rpc(request.fn, { p_operation_id: operationId, p_request_hash: hash, p_reserve_id: reserveId,
          p_base_version: operation.payload.version, p_patch: operation.payload.patch });
      if (error) throw Object.assign(error, { status });
      if (result?.status === 'version_conflict') {
        throw new ReserveEditConflict('La réserve a changé depuis cette modification. Le brouillon est conservé dans la file.');
      }
      if (result?.status === 'forbidden') throw new Error('Votre compte ne peut plus modifier cette réserve.');
      if (result?.status !== 'ok') throw new Error('La modification de réserve a été refusée.');
      if (!stillOwned()) return;
      const { data: updated, error: readError, status: readStatus } = await supabaseBrowser.from('reserves').select('*').eq('id', reserveId).maybeSingle();
      if (readError) throw Object.assign(readError, { status: readStatus });
      if (!stillOwned() || !updated) return;
      setData(previous => ({ ...previous, reserves: previous.reserves.map(row => row.id === reserveId ? updated : row) }));
      if (!isStatus) setNotice('Réserve mise à jour.');
      if (event && updated.status === event.to_status) triggerWebPush({ type: 'reserve-status-changed', reserveId,
        newStatus: event.to_status, previousStatus: event.from_status });
      return;
    }
    if (operation.kind === 'send_message') {
      let attachment = typeof operation.prepared === 'string' ? operation.prepared : operation.payload.attachment_uri;
      if (!attachment && operation.files instanceof File) {
        attachment = await uploadMessagePhoto(operation.files, String(operation.payload.channel_id));
        operation.prepared = attachment;
        operation.files = undefined;
        await saveWebOperation(operation);
        await assertOwner();
      }
      const saved = await insertWebMessage({ ...operation.payload, attachment_uri: attachment ?? null });
      if (stillOwned()) acceptWebMessage(saved);
      return;
    }

    if (!canCreate(profile) || operation.payload.organization_id !== profile?.organization_id) {
      throw new Error('Votre compte ne peut plus créer de réserves sur ce chantier.');
    }
    const id = String(operation.payload.id);
    let prepared = operation.prepared as Awaited<ReturnType<typeof buildReservePhotoPatch>> | undefined;
    if (!prepared) {
      prepared = await buildReservePhotoPatch(id, operation.files as ReserveDraft);
      operation.prepared = prepared;
      operation.files = undefined;
      await saveWebOperation(operation);
      await assertOwner();
    }
    const payload = { ...operation.payload, photos: prepared.photos, photo_uri: prepared.photo_uri };
    const { data: inserted, error, status } = await supabaseBrowser.rpc('create_reserve_with_photos', {
      p_reserve: payload, p_photo_rows: prepared.photoRows ?? [],
    });
    if (error) throw Object.assign(error, { status });
    if (!stillOwned()) return;
    const saved = (Array.isArray(inserted) ? inserted[0] : inserted) ?? payload;
    setData(previous => ({ ...previous, reserves: [saved, ...previous.reserves.filter(row => row.id !== id)] }));
    if (typeof operation.payload.visite_id === 'string' && operation.payload.visite_id) {
      await assertOwner();
      const { error: linkError } = await supabaseBrowser.rpc('link_reserves_to_visite', {
        p_visite_id: operation.payload.visite_id, p_reserve_ids: [id],
      });
      if (linkError) throw linkError;
    }
    if (stillOwned()) triggerWebPush({ type: 'reserve-created', reserveId: id });
  }

  async function sendMessage(input: MessageSendInput, clearComposer = true) {
    if (!input.channelId || (!input.content.trim() && !input.attachmentRef && !input.attachmentFile && !input.linkedItem) || !profile) return false;
    setSaving(true);
    setError('');
    const payload = {
      id: crypto.randomUUID(),
      channel_id: input.channelId,
      content: input.content.trim(),
      timestamp: new Date().toISOString(),
      type: 'message',
      read: true,
      read_by: [profile.name || profile.email].filter(Boolean),
      reactions: {},
      is_pinned: false,
      mentions: input.mentions ?? [],
      reserve_id: input.linkedItem?.type === 'reserve' ? input.linkedItem.id : null,
      linked_item_type: input.linkedItem?.type ?? null,
      linked_item_id: input.linkedItem?.id ?? null,
      linked_item_title: input.linkedItem?.title ?? null,
      attachment_uri: input.attachmentRef ?? null,
      reply_to_id: input.replyTo?.id ?? null,
      reply_to_content: input.replyTo?.content ?? null,
      reply_to_sender: input.replyTo?.sender ?? null,
    };
    let uploaded = input.attachmentRef;
    async function queueMessage() {
      await outbox.enqueue('send_message', payload, uploaded ? undefined : input.attachmentFile, uploaded);
      if (clearComposer) setMessageDraft('');
      setNotice('Message conservé sur ce navigateur. Il sera envoyé au retour de la connexion.');
      return true;
    }
    try {
      if (!navigator.onLine) return await queueMessage();
      if (input.attachmentFile && !uploaded) uploaded = await uploadMessagePhoto(input.attachmentFile, input.channelId);
      const saved = await insertWebMessage({ ...payload, attachment_uri: uploaded ?? null });
      acceptWebMessage(saved);
      if (clearComposer) setMessageDraft('');
      return true;
    } catch (cause) {
      let failure = cause;
      if (isWebNetworkFailure(cause)) {
        try { return await queueMessage(); }
        catch (localError) { failure = localError; }
      }
      setError(typeof failure === 'object' && failure && 'message' in failure ? String(failure.message) : 'Envoi du message impossible.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  const openReserveDetailTab = useCallback((reserveId: string, targetOverride?: any) => {
    const target = targetOverride ?? [...data.reserves, ...data.deletedReserves]
      .find((reserve: any) => String(reserve.id) === String(reserveId));
    if (!target) return false;
    const targetProjectId = String(getChantierId(target) || selectedProjectId);
    const nextStatusFilter = isReserveDeleted(target)
      ? (canEdit(profile) ? 'deleted' : 'all')
      : isReserveArchived(target)
        ? 'archived'
        : 'all';
    reserveDetailRequestTokenRef.current += 1;
    reserveFilterScopeRef.current = targetProjectId;
    if (targetProjectId && targetProjectId !== selectedProjectId) {
      setSelectedProjectId(targetProjectId);
    }
    setSearch('');
    setStatusFilter(nextStatusFilter);
    setPriorityFilter('all');
    setCompanyFilter('all');
    setBuildingFilter('all');
    setPinFilter('all');
    setReserveListFilters(DEFAULT_RESERVE_LIST_FILTERS);
    setSelectedReserveId(reserveId);
    setReserveDetailRequest({ id: reserveId, token: reserveDetailRequestTokenRef.current });
    setActiveTab('reserves');
    return true;
  }, [data.deletedReserves, data.reserves, profile, selectedProjectId]);
  const handleReserveDetailRequestHandled = useCallback((token: number) => {
    setReserveDetailRequest(current => current?.token === token ? null : current);
  }, []);

  useEffect(() => {
    initialReserveDeepLinkHandledRef.current = false;
  }, [authUser?.id]);

  useEffect(() => {
    if (typeof window === 'undefined' || initialReserveDeepLinkHandledRef.current) return;
    const currentUrl = new URL(window.location.href);
    const hasReserveParameter = currentUrl.searchParams.has('reserve');
    if (!hasReserveParameter) {
      initialReserveDeepLinkHandledRef.current = true;
      return;
    }
    // La session est restaurée de façon asynchrone. Avant ce point, `loading`
    // peut brièvement repasser à false avec une liste vide : déclarer alors le
    // lien introuvable supprimerait le paramètre avant même le chargement du
    // profil et des réserves.
    if (!authUser || !profile) return;

    const requestedReserveId = reserveIdFromHref(window.location.href);
    const target = requestedReserveId
      ? [...data.reserves, ...data.deletedReserves]
        .find((reserve: any) => String(reserve.id) === requestedReserveId)
      : null;
    if (requestedReserveId && target) {
      const currentState = window.history.state ?? {};
      if (
        !currentState[WEB_RESERVE_HISTORY_STATE]
        || String(currentState.reserveId ?? '') !== requestedReserveId
      ) {
        const baseState = { ...currentState };
        delete baseState[WEB_RESERVE_HISTORY_STATE];
        delete baseState.reserveId;
        window.history.replaceState(baseState, '', hrefWithReserveId(window.location.href, null));
        window.history.pushState(
          { ...baseState, [WEB_RESERVE_HISTORY_STATE]: true, reserveId: requestedReserveId },
          '',
          hrefWithReserveId(window.location.href, requestedReserveId),
        );
      }
      initialReserveDeepLinkHandledRef.current = true;
      openReserveDetailTab(requestedReserveId, target);
      return;
    }

    // Attendre la fin du chargement complet avant de déclarer le lien absent :
    // la publication progressive peut arriver avant le dernier lot de tables.
    if (loading || syncing) return;
    initialReserveDeepLinkHandledRef.current = true;
    window.history.replaceState(window.history.state ?? {}, '', hrefWithReserveId(window.location.href, null));
    setError(requestedReserveId
      ? `La réserve ${requestedReserveId} est introuvable ou hors de votre périmètre.`
      : 'Le lien de réserve est invalide.');
  }, [authUser, data.deletedReserves, data.reserves, loading, openReserveDetailTab, profile, syncing]);

  const closeRootReserveHistory = useCallback(() => {
    if (
      typeof window !== 'undefined'
      && !reserveHistoryNavigationRef.current
      && window.history.state?.[WEB_RESERVE_HISTORY_STATE]
    ) {
      reserveHistoryNavigationRef.current = true;
      window.history.back();
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    function handleReserveHistoryOutsideCompactView(event: PopStateEvent) {
      reserveHistoryNavigationRef.current = false;
      const state = event.state ?? {};
      const reserveId = state[WEB_RESERVE_HISTORY_STATE] ? String(state.reserveId ?? '') : '';
      const compactReservesOwnEvent = activeTab === 'reserves'
        && window.matchMedia('(max-width: 1180px)').matches;
      if (compactReservesOwnEvent && !state[WEB_PORTAL_RESERVE_STATE]) return;
      if (!reserveId) {
        if (activeTab === 'reserves') {
          setSelectedReserveId(null);
          setReserveDetailRequest(null);
        }
        return;
      }
      const target = [...data.reserves, ...data.deletedReserves]
        .find((reserve: any) => String(reserve.id) === reserveId);
      if (target) openReserveDetailTab(reserveId);
    }
    window.addEventListener('popstate', handleReserveHistoryOutsideCompactView);
    return () => window.removeEventListener('popstate', handleReserveHistoryOutsideCompactView);
  }, [activeTab, data.deletedReserves, data.reserves, openReserveDetailTab]);

  useEffect(() => {
    const previousActiveTab = previousActiveTabRef.current;
    previousActiveTabRef.current = activeTab;
    if (
      previousActiveTab === 'reserves'
      && activeTab !== 'reserves'
      && typeof window !== 'undefined'
      && window.history.state?.[WEB_RESERVE_HISTORY_STATE]
    ) {
      closeRootReserveHistory();
    }
  }, [activeTab, closeRootReserveHistory]);

  const canViewReserveTrash = canEdit(profile);
  const effectiveStatusFilter = statusFilter === 'deleted' && !canViewReserveTrash ? 'all' : statusFilter;

  useEffect(() => {
    if (activeTab !== 'reserves' || reserveFilterScopeRef.current === selectedProjectId) return;
    reserveFilterScopeRef.current = selectedProjectId;
    setSearch('');
    setStatusFilter('all');
    setPriorityFilter('all');
    setCompanyFilter('all');
    setBuildingFilter('all');
    setPinFilter('all');
    setReserveListFilters(DEFAULT_RESERVE_LIST_FILTERS);
  }, [activeTab, selectedProjectId]);

  const openedOprLink = useRef('');
  useEffect(() => {
    if (!requestedOprId || !profile || openedOprLink.current === requestedOprId) return;
    const opr = data.oprs.find(row => row.id === requestedOprId);
    if (!opr && loading) return;
    openedOprLink.current = requestedOprId;
    if (opr?.chantier_id) setSelectedProjectId(opr.chantier_id);
    setActiveTab('opr');
  }, [data.oprs, loading, profile, requestedOprId]);

  const openedChannelLink = useRef('');
  useEffect(() => {
    if (!requestedChannelId) { openedChannelLink.current = ''; return; }
    const key = `${authUser?.id}:${requestedChannelId}`;
    if (!profile || profile.role === 'magasinier' || openedChannelLink.current === key || !data.channels.some(channel => channel.id === requestedChannelId)) return;
    openedChannelLink.current = key;
    setSelectedChannelId(requestedChannelId);
    setActiveTab('messages');
  }, [authUser?.id, data.channels, profile, requestedChannelId]);

  // Secondary tables arrive independently. Keep the two expensive projections
  // stable until their own rows or pending edits change.
  // Retain quarantined drafts in the outbox without presenting a local pin
  // move, visit removal or OPR change as a confirmed Cloudflare update.
  const projectable = useMemo(() => outbox.rows.filter(row => !holdLegacyPlanWrite(profile?.organization_id, row)),
    [profile?.organization_id, outbox.rows]);
  const projectedReserves = useMemo(() => projectPendingRowPatches(projectTerrainChanges(projectReserveComments(data.reserves, projectable), projectable, 'reserve_archive'), projectable, 'reserve_pin'),
    [data.reserves, projectable]);
  const projectedPhotos = useMemo(() => projectFieldRows(data.photos, 'photos', projectable),
    [data.photos, projectable]);
  const projectedSitePlans = useMemo(() => {
    // Keep confirmed drawings visible while a D1 command is unresolved,
    // even if this tab reopened after the pilot was switched off.
    if (webPlanWriteScope(profile?.organization_id) ||
        outbox.rows.some(row => row.planStatus && row.kind === 'plan_annotation')) return data.sitePlans;
    return projectPlanAnnotations(data.sitePlans, outbox.rows);
  }, [data.sitePlans, outbox.rows, profile?.organization_id]);
  const fieldData = useMemo(() => ({
    chantiers: projectFieldRows(data.chantiers, 'chantiers', projectable),
    messages: projectMessageReactions(projectFieldRows(data.messages, 'messages', outbox.rows) as MessageRecord[], outbox.rows, profile && authUser ? userLabel(profile, authUser) : ''),
    timeEntries: projectFieldRows(data.timeEntries, 'time_entries', outbox.rows),
    companies: projectFieldRows(data.companies, 'companies', projectable),
    journalEntries: projectFieldRows(data.journalEntries, 'journal_entries', outbox.rows),
    checklists: projectFieldRows(data.checklists, 'checklists', outbox.rows),
    tasks: projectTerrainChanges(projectFieldRows(data.tasks, 'tasks', outbox.rows), outbox.rows, 'task_comment'),
    visites: projectTerrainChanges(projectFieldRows(data.visites, 'visites', projectable), projectable, 'visit_checklist_item'),
    incidents: projectFieldRows(data.incidents, 'incidents', outbox.rows),
    regulatoryDocs: projectFieldRows(data.regulatoryDocs, 'regulatory_docs', outbox.rows),
    documents: projectFieldRows(data.documents, 'documents', outbox.rows),
    photos: projectedPhotos,
    oprs: projectFieldRows(data.oprs, 'oprs', projectable),
    reserves: projectedReserves,
    inventoryProducts: projectPendingRowPatches(data.inventoryProducts, outbox.rows, 'inventory_product_edit'),
    sitePlans: projectedSitePlans,
  }), [data, outbox.rows, profile, authUser, projectedReserves, projectedPhotos, projectedSitePlans, projectable]);

  const reserveScope = useMemo(() => {
    const byProject = (item: any) => selectedProjectId === 'all' || item.chantier_id === selectedProjectId || item.chantierId === selectedProjectId;
    const visibleReserves = visibleReservesForProfile(fieldData.reserves, profile, data.companies);
    const visibleDeletedReserves = canViewReserveTrash ? visibleReservesForProfile(data.deletedReserves, profile, data.companies) : [];
    const reserves = visibleReserves.filter(byProject);
    const deletedReserves = visibleDeletedReserves.filter(byProject);
    const reserveIds = new Set([...reserves, ...deletedReserves].map((reserve: any) => String(reserve.id)));
    const photos = fieldData.photos.filter(photo => {
      const reserveId = photo.reserve_id ?? photo.reserveId;
      if (profile?.role === 'sous_traitant') return reserveId && reserveIds.has(String(reserveId));
      return byProject(photo) || (reserveId ? reserveIds.has(String(reserveId)) : !(photo.chantier_id ?? photo.chantierId));
    });
    const photosByReserve = buildReservePhotoIndex(photos);
    return {
      reserves: reserves.map((reserve: any) => {
        const reservePhotos = reservePhotoItems(reserve, photos, photosByReserve, !!webPhotoTarget(profile, reserve));
        return reservePhotos.length ? { ...reserve, photos: reservePhotos, photo_uri: reserve.photo_uri ?? reservePhotos[0]?.uri ?? null } : reserve;
      }),
      deletedReserves: deletedReserves.map((reserve: any) => {
        const reservePhotos = reservePhotoItems(reserve, photos, photosByReserve, !!webPhotoTarget(profile, reserve));
        return reservePhotos.length ? { ...reserve, photos: reservePhotos, photo_uri: reserve.photo_uri ?? reservePhotos[0]?.uri ?? null } : reserve;
      }),
      photos,
    };
  }, [fieldData.reserves, fieldData.photos, data.deletedReserves, data.companies, selectedProjectId, profile, canViewReserveTrash]);

  const scopedPlans = useMemo(() => fieldData.sitePlans.filter((item: any) =>
    selectedProjectId === 'all' || item.chantier_id === selectedProjectId || item.chantierId === selectedProjectId
  ), [fieldData.sitePlans, selectedProjectId]);

  const projectScoped = useMemo(() => {
    const byProject = (item: any) => selectedProjectId === 'all' || item.chantier_id === selectedProjectId || item.chantierId === selectedProjectId;
    return {
      ...reserveScope,
      plans: scopedPlans,
      visites: fieldData.visites.filter(byProject),
      tasks: fieldData.tasks.filter(byProject),
      incidents: fieldData.incidents.filter(byProject),
      documents: profile?.role === 'sous_traitant' ? [] : fieldData.documents.filter(document => !getChantierId(document) || byProject(document)),
      oprs: fieldData.oprs.filter(byProject),
      timeEntries: profile?.role === 'sous_traitant' ? [] : fieldData.timeEntries,
      regulatoryDocs: profile?.role === 'sous_traitant' ? [] : fieldData.regulatoryDocs,
      journalEntries: fieldData.journalEntries.filter((item: any) => selectedProjectId === 'all' || item.chantier_id === selectedProjectId || item.chantierId === selectedProjectId),
    };
  }, [reserveScope, scopedPlans, fieldData, selectedProjectId, profile]);

  const selectedProjectCompanyIds = fieldData.chantiers.find(project => project.id === selectedProjectId)?.company_ids;
  const meetingCompanies = Array.isArray(selectedProjectCompanyIds) && selectedProjectCompanyIds.length
    ? fieldData.companies.filter(company => selectedProjectCompanyIds.includes(company.id))
    : fieldData.companies;

  const messageLinkedItems = useMemo(() => {
    const sources: Array<[MessageLinkedItem['type'], any[]]> = [
      ['reserve', visibleReservesForProfile(data.reserves, profile, data.companies)],
    ];
    if (profile && !['magasinier', 'sous_traitant'].includes(profile.role)) {
      sources.push(
        ['plan', data.sitePlans.filter(plan => !plan.deleted_at)],
        ['task', fieldData.tasks],
        ['incident', fieldData.incidents],
        ['visite', fieldData.visites],
        ['opr', data.oprs],
      );
    }
    return sources.flatMap(([type, rows]) => rows.map(row => ({
      type, id: String(row.id), title: String(row.title || row.name || row.description || row.id),
      projectId: String(getChantierId(row) || ''),
    })));
  }, [data, fieldData, profile]);
  const [linkedOprId, setLinkedOprId] = useState('');

  function openMessageLinkedItem(item: MessageLinkedItem) {
    if (item.type === 'reserve') {
      openReserveDetailTab(item.id);
      return;
    }
    if (item.projectId && item.projectId !== selectedProjectId) setSelectedProjectId(item.projectId);
    if (item.type === 'plan') {
      setSearchTarget({ tab: 'plans', id: item.id });
      setSelectedPlanId(item.id);
      setActiveTab('plans');
    } else if (item.type === 'opr') {
      setLinkedOprId(item.id);
      setActiveTab('opr');
    } else {
      const tab = { task: 'planning', incident: 'incidents', visite: 'visites' } as const;
      setSearchTarget({ tab: tab[item.type], id: item.id });
      setActiveTab(tab[item.type]);
    }
  }

  const notificationPreference = data.notificationPreferences.find(row => row.user_id === authUser?.id);
  const workspaceAlerts = useMemo(() => {
    if (!profile || profile.role === 'magasinier') return [];
    const reserves = projectScoped.reserves.filter(reserve => !isReserveArchived(reserve)).map(reserve => ({
      id: String(reserve.id), title: String(reserve.title ?? ''), deadline: String(reserve.deadline ?? ''),
      status: String(reserve.status ?? ''), priority: String(reserve.priority ?? ''), createdAt: String(reserve.created_at ?? ''),
    }));
    const tasks = profile.role === 'sous_traitant' ? [] : projectScoped.tasks.map(task => ({
      id: String(task.id), title: String(task.title ?? ''), deadline: String(task.deadline ?? ''),
      status: String(task.status ?? ''), createdAt: String(task.created_at ?? ''),
    }));
    return buildWorkspaceAlerts(reserves, tasks, toNotificationPreferences(notificationPreference));
  }, [notificationPreference, profile, projectScoped.reserves, projectScoped.tasks]);
  const { seen: readAlerts, markRead: markAlertsRead } = useWebAlertReads(authUser && profile ? `${authUser.id}:${profile.organization_id ?? ''}` : null);
  const unreadAlerts = workspaceAlerts.filter(alert => !readAlerts.includes(alert.id));

  const dashboardSource = useMemo<DashboardSource>(() => ({
    projects: data.chantiers,
    plans: projectScoped.plans,
    companies: data.companies,
    messageCount: data.messages.length,
    current: {
      reserves: projectScoped.reserves,
      tasks: projectScoped.tasks,
      incidents: projectScoped.incidents,
      plansCount: projectScoped.plans.length,
      visitsCount: projectScoped.visites.length,
      documentsCount: projectScoped.documents.length,
    },
  }), [
    data.chantiers,
    data.companies,
    data.messages.length,
    projectScoped.documents.length,
    projectScoped.incidents,
    projectScoped.plans,
    projectScoped.reserves,
    projectScoped.tasks,
    projectScoped.visites.length,
  ]);

  const handleDashboardIntent = useCallback((intent: DashboardIntent) => {
    if (intent.type === 'navigate') {
      setActiveTab(intent.target);
      return;
    }
    if (intent.type === 'select-project') {
      setSelectedProjectId(intent.projectId);
      setBuildingFilter('all');
      return;
    }
    if (intent.type === 'open-reserve') {
      setActiveTab('reserves');
      openReserveDetailTab(intent.reserveId);
      return;
    }
    if (intent.type === 'approve-lift') {
      void updateReserveStatus(intent.reserveId, 'closed');
      return;
    }
    if (intent.type === 'reject-lift') {
      const reserve = data.reserves.find((item: any) => String(item.id) === String(intent.reserveId));
      if (reserve) void rejectReserveVerificationWeb(reserve);
      return;
    }
    if (intent.projectId) setSelectedProjectId(intent.projectId);
    reserveFilterScopeRef.current = intent.projectId ?? selectedProjectId;
    setBuildingFilter(intent.buildingName);
    setActiveTab('reserves');
  }, [openReserveDetailTab, selectedProjectId]);

  const activeProjectForReserveFilters = data.chantiers.find((item: any) => item.id === selectedProjectId) ?? null;
  const reserveFilterPlansById = useMemo(
    () => new Map<string, any>(projectScoped.plans.map((plan: any) => [String(plan.id), plan] as [string, any])),
    [projectScoped.plans]
  );
  const reserveLotsById = useMemo(() => new Map<string, any>(data.lots.map(lot => [String(lot.id), lot])), [data.lots]);

  const reserveStructuredFilters = useMemo(() => {
    const active = projectScoped.reserves.filter(reserve => !isReserveArchived(reserve));
    const companies = Array.from(new Set(active.flatMap(reserve => reserveCompanies(reserve)).filter(Boolean))).sort((a, b) => a.localeCompare(b));
    const buildings = Array.from(new Set(active
      .map(reserve => getReserveBuildingInfo(reserve, reserveFilterPlansById, activeProjectForReserveFilters))
      .filter(info => info.selectable)
      .map(info => info.name)
    )).sort((a, b) => a.localeCompare(b));
    const facetRows = [...projectScoped.reserves, ...projectScoped.deletedReserves];
    const values = (field: 'level' | 'zone') => Array.from(new Set(facetRows.map(row => String(row[field] ?? '')).filter(Boolean)))
      .sort((a, b) => a.localeCompare(b, 'fr', { numeric: true }));
    const lotIds = new Set(facetRows.map(row => String(row.lot_id ?? '')));
    const lots = data.lots.filter(lot => lotIds.has(String(lot.id)))
      .map(lot => ({ id: String(lot.id), label: reserveLotLabel(lot) }))
      .sort((a, b) => a.label.localeCompare(b.label, 'fr', { numeric: true }));
    return { companies, buildings, levels: values('level'), zones: values('zone'), lots };
  }, [projectScoped.reserves, projectScoped.deletedReserves, data.lots, reserveFilterPlansById, activeProjectForReserveFilters]);

  const deferredReserveSearch = useDeferredValue(search);
  const filteredReserves = useMemo(() => {
    const q = (search === '' && deferredReserveSearch !== '') || reserveDetailRequest
      ? ''
      : normalizeSearchText(deferredReserveSearch);
    const sourceReserves = effectiveStatusFilter === 'deleted' ? projectScoped.deletedReserves : projectScoped.reserves;
    return sortReserveList(sourceReserves.filter(r => {
      if (effectiveStatusFilter === 'deleted') {
        if (!isReserveDeleted(r)) return false;
      } else if (effectiveStatusFilter === 'archived') {
        if (!isReserveArchived(r)) return false;
      } else {
        if (isReserveArchived(r)) return false;
        if (effectiveStatusFilter === 'overdue') {
          if (!isReserveOverdue(r)) return false;
        } else if (effectiveStatusFilter === 'due_soon') {
          if (!isReserveDueSoon(r)) return false;
        } else if (effectiveStatusFilter === 'ack_missing') {
          if (!needsEnterpriseAck(r)) return false;
        } else if (effectiveStatusFilter === 'ack_received') {
          if (!hasEnterpriseAck(r)) return false;
        } else if (effectiveStatusFilter !== 'all' && r.status !== effectiveStatusFilter) {
          return false;
        }
      }
      if (priorityFilter !== 'all' && r.priority !== priorityFilter) return false;
      if (companyFilter !== 'all' && !reserveCompanies(r).includes(companyFilter)) return false;
      if (buildingFilter !== 'all') {
        const buildingInfo = getReserveBuildingInfo(r, reserveFilterPlansById, activeProjectForReserveFilters);
        if (!sameName(buildingInfo.name, buildingFilter)) return false;
      }
      if (pinFilter === 'pinned' && !r.plan_id) return false;
      if (pinFilter === 'unpinned' && r.plan_id) return false;
      if (!matchesReserveListFilters(r, reserveListFilters)) return false;
      if (!q) return true;
      const haystack = normalizeSearchText([
        reserveReference(r),
        r.title,
        r.description,
        getReserveBuildingInfo(r, reserveFilterPlansById, activeProjectForReserveFilters).name,
        r.level,
        r.zone,
        STATUS_LABELS[r.status] ?? r.status,
        PRIORITY_LABELS[r.priority] ?? r.priority,
        reserveLotSearchText(r, reserveLotsById),
        ...(reserveCompanies(r)),
      ].join(' '));
      return haystack.includes(q);
    }), reserveListSort);
  }, [projectScoped.reserves, projectScoped.deletedReserves, deferredReserveSearch, search, reserveDetailRequest, effectiveStatusFilter, priorityFilter, companyFilter, buildingFilter, pinFilter, reserveListFilters, reserveListSort, reserveLotsById, reserveFilterPlansById, activeProjectForReserveFilters]);

  const reserveSelectionPool = effectiveStatusFilter === 'deleted' ? projectScoped.deletedReserves : projectScoped.reserves;
  const scopedAllReserves = useMemo(
    () => [...projectScoped.reserves, ...projectScoped.deletedReserves],
    [projectScoped.deletedReserves, projectScoped.reserves],
  );
  const selectedReserve = reserveSelectionPool.find(r => r.id === selectedReserveId) ?? filteredReserves[0] ?? null;
  const selectedFilteredReserve = filteredReserves.find(r => r.id === selectedReserveId) ?? filteredReserves[0] ?? null;
  useEffect(() => {
    setSelectedReserveId(previous => previous && reserveSelectionPool.some((reserve: any) => reserve.id === previous)
      ? previous
      : null);
    setReserveDetailRequest(request => request && reserveSelectionPool.some((reserve: any) => reserve.id === request.id)
      ? request
      : null);
  }, [reserveSelectionPool]);
  const selectedPlan = projectScoped.plans.find(p => p.id === selectedPlanId) ?? projectScoped.plans[0] ?? null;
  useEffect(() => {
    setSelectedPlanId(previous => previous && projectScoped.plans.some((plan: any) => plan.id === previous)
      ? previous
      : projectScoped.plans[0]?.id ?? null);
  }, [projectScoped.plans]);
  // Le mode « placement de pastille » ne vit que dans l'onglet Plans : dès que
  // l'utilisateur en sort, on l'annule pour éviter un placement fantôme au retour.
  useEffect(() => {
    if (activeTab !== 'plans' && placementReserveId) setPlacementReserveId(null);
  }, [activeTab, placementReserveId]);
  const selectedChannel = data.channels.find(c => c.id === selectedChannelId) ?? data.channels[0] ?? null;
  const loadChannelHistory = useCallback(async (
    channelId: string, cursor: MessageHistoryCursor | null, signal: AbortSignal,
  ): Promise<MessageHistoryCursor | null> => {
    if (!profile?.organization_id || !outboxOwner) throw new Error('Session indisponible.');
    const pageSize = MESSAGE_HISTORY_PAGE_SIZE;
    let query = supabaseBrowser.from('messages').select('*')
      .eq('organization_id', profile.organization_id)
      .eq('channel_id', channelId)
      .order('created_at', { ascending: false, nullsFirst: false })
      .order('id', { ascending: false })
      .limit(pageSize + 1);
    if (cursor) query = query.or(messageHistoryFilter(cursor));
    const { data: rows, error } = await query.abortSignal(signal);
    if (error) throw error;
    if (signal.aborted || workspaceOwnerRef.current !== outboxOwner) return null;
    const page = (rows ?? []).slice(0, pageSize);
    if (page.length) setData(previous => {
      const knownIds = new Set(previous.messages.map(message => message.id));
      return { ...previous, messages: [...previous.messages, ...page.filter(message => !knownIds.has(message.id))] };
    });
    const last = page.at(-1);
    return (rows?.length ?? 0) > pageSize && last ? { id: last.id, createdAt: last.created_at ?? null } : null;
  }, [outboxOwner, profile?.organization_id]);

  const selectedChannelMessages = useMemo(() => selectedChannel
    ? data.messages
        .filter(m => m.channel_id === selectedChannel.id)
        .sort((a, b) => new Date(a.created_at ?? 0).getTime() - new Date(b.created_at ?? 0).getTime())
    : [], [selectedChannel, data.messages]);

  // Canal affiché et onglet visible : le marqueur est partagé avec l'app mobile
  // via le profil serveur, puis les lignes visibles sont marquées par le RPC borné.
  useEffect(() => {
    const channelId = selectedChannel?.id;
    const userId = session?.user?.id;
    const latest = selectedChannelMessages.at(-1);
    if (activeTab !== 'messages' || !channelId || !userId || !latest) return;
    const latestDate = new Date(latest.created_at ?? latest.timestamp ?? 0);
    if (Number.isNaN(latestDate.getTime())) return;
    const stamp = latestDate.toISOString();
    const current = lastReadByChannel[channelId];
    if (current && Date.parse(current) >= latestDate.getTime()) return;

    const next = mergeMessageReadState(lastReadByChannel, { [channelId]: stamp });
    setLastReadByChannel(next);
    setProfile(previous => previous ? { ...previous, last_read_by_channel: next } : previous);

    const unreadIds = selectedChannelMessages
      .filter(message => {
        const own = message.sender_id
          ? String(message.sender_id) === userId
          : sameName(message.sender, profile?.name || authUser?.email || '');
        const created = Date.parse(message.created_at ?? message.timestamp ?? '');
        return !own && Number.isFinite(created) && (!current || created > Date.parse(current));
      })
      .map(message => String(message.id))
      .filter(Boolean);

    void (async () => {
      const profileUpdate = await supabaseBrowser
        .from('profiles')
        .update({ last_read_by_channel: next })
        .eq('id', userId);
      if (profileUpdate.error) console.warn('[web] last_read_by_channel', profileUpdate.error.message);
      for (let offset = 0; offset < unreadIds.length; offset += 100) {
        const { error: readError } = await (supabaseBrowser as any).rpc('mark_messages_read_by', {
          p_message_ids: unreadIds.slice(offset, offset + 100),
          p_user_name: profile?.name || authUser?.email || '',
        });
        if (readError) console.warn('[web] mark_messages_read_by', readError.message);
      }
    })();
  }, [
    activeTab,
    authUser?.email,
    lastReadByChannel,
    profile?.name,
    selectedChannel?.id,
    selectedChannelMessages,
    session?.user?.id,
  ]);

  // Match the native tab counts using only rows already visible in this workspace.
  const navigationCounts = useMemo(() => ({
    reserves: projectScoped.reserves.filter(row =>
      row.status === 'open' && !isReserveDeleted(row) && !isReserveArchived(row)).length,
    terrain: isSubcontractor(profile) ? 0 : projectScoped.incidents.filter(row =>
      !row.deleted_at && !row.deletedAt && row.status !== 'resolved' && row.status !== 'closed').length,
  }), [profile, projectScoped.reserves, projectScoped.incidents]);

  // Compteur de messages non lus (tous canaux sauf celui affiché), pour le
  // badge de la sidebar et le titre de l'onglet navigateur.
  const unreadMessagesCount = useMemo(() => {
    if (!data.messages.length) return 0;
    const myName = profile?.name || authUser?.email || '';
    let count = 0;
    for (const message of data.messages) {
      if (!message?.channel_id || typeof message?.created_at !== 'string') continue;
      if (activeTab === 'messages' && selectedChannel?.id === message.channel_id) continue;
      const own = message.sender_id
        ? String(message.sender_id) === session?.user?.id
        : sameName(message.sender, myName);
      if (own) continue;
      const lastRead = lastReadByChannel[message.channel_id];
      if (!lastRead || message.created_at > lastRead) count += 1;
    }
    return count;
  }, [data.messages, lastReadByChannel, activeTab, selectedChannel?.id, profile?.name, authUser?.email, session?.user?.id]);

  // Titre de l'onglet : « (3) BuildTrack » quand des messages attendent — le
  // seul signal visible quand l'utilisateur est sur un autre onglet navigateur.
  useEffect(() => {
    if (typeof document === 'undefined') return;
    if (!baseDocumentTitleRef.current) baseDocumentTitleRef.current = document.title || 'BuildTrack';
    const base = baseDocumentTitleRef.current;
    document.title = unreadMessagesCount > 0 ? `(${unreadMessagesCount > 99 ? '99+' : unreadMessagesCount}) ${base}` : base;
    return () => { document.title = base; };
  }, [unreadMessagesCount]);

  const stats = useMemo(() => {
    const reserves = projectScoped.reserves;
    const active = reserves.filter(r => !r.archived_at);
    const overdue = active.filter(isReserveOverdue);
    const closed = active.filter(r => r.status === 'closed');
    const ackMissing = active.filter(r => reserveCompanies(r).length > 0 && !r.enterprise_acknowledged_at).length;
    return {
      total: active.length,
      closed: closed.length,
      open: active.filter(r => r.status === 'open').length,
      overdue: overdue.length,
      progress: active.length ? Math.round((closed.length / active.length) * 100) : 0,
      ackMissing,
    };
  }, [projectScoped.reserves]);

  const storageAlert = useMemo(() => {
    if (!storageUsage || storageUsage.status === 'ok') return null;
    const used = Number(storageUsage.total_mb ?? 0).toLocaleString('fr-FR', { maximumFractionDigits: 1 });
    const limit = Number(storageUsage.critical_mb ?? 950).toLocaleString('fr-FR', { maximumFractionDigits: 0 });
    return `Stockage Supabase ${storageUsage.status === 'critical' ? 'critique' : 'proche de la limite'} : ${used} Mo utilisés / seuil ${limit} Mo. Réduisez les fichiers ou augmentez le plan avant les prochains uploads.`;
  }, [storageUsage]);

  if (authenticatedWorkspace.state.status === 'checking') {
    return (
      <WebI18nContext.Provider value={i18n}>
        <WebStaticI18nBridge />
        <BuildTrackAccessLoading language={webLang} />
      </WebI18nContext.Provider>
    );
  }

  if (authenticatedWorkspace.state.status === 'anonymous' || !session || !authUser) {
    return (
      <WebI18nContext.Provider value={i18n}>
        <WebStaticI18nBridge />
        <BuildTrackAccess
          language={webLang}
          onLanguageChange={handleWebLangChange}
          sessionExpired={authenticatedWorkspace.state.status === 'anonymous' && authenticatedWorkspace.state.reason === 'expired'}
        />
      </WebI18nContext.Provider>
    );
  }

  if (portalCompanyId) {
    const permitted = profile && (profile.role !== 'sous_traitant' || String(profile.company_id) === portalCompanyId);
    const company = permitted ? data.companies.find(item => String(item.id) === portalCompanyId) : null;
    const reserves = company
      ? visibleReservesForProfile(data.reserves, profile, data.companies)
        .filter(reserve => !isReserveArchived(reserve) && !isReserveDeleted(reserve)
          && (!company.organization_id || company.organization_id === reserve.organization_id)
          && reserveMatchesCompanyIdOrName(reserve, company))
      : [];
    return <PortalWorkspace company={company?.name} reserves={reserves} loading={loading || syncing} statusLabel={statusLabel}
      openReserve={(id, href) => {
        if (!openReserveDetailTab(id)) return;
        window.history.pushState({ [WEB_RESERVE_HISTORY_STATE]: true, [WEB_PORTAL_RESERVE_STATE]: true, reserveId: id }, '', href);
      }}
    />;
  }

  const canAssist = Boolean(outboxOwner && data.chantiers.length && !loading && !supportOrg &&
    profile?.membership_status !== 'revoked' && ['admin', 'conducteur', 'chef_equipe', 'super_admin'].includes(profile?.role ?? ''));
  function openPageAction(task: PageTask, context: WebContext = {}, targetId?: string) {
    if (!canAssist || visitModalOpen || saving || workspaceOwnerRef.current !== outboxOwner) return;
    if (['dictate', 'photo', 'verify', 'reminder'].includes(task) && !canCreate(profile)) return;
    const projectId = targetId ?? (selectedProjectId === 'all' && data.chantiers.length === 1
      ? data.chantiers[0].id : selectedProjectId);
    if (projectId !== 'all' && !data.chantiers.some(row => row.id === projectId)) return;
    const scopeKey = context.scopeKey ?? JSON.stringify([activeTab, context.focus, context.reserveId,
      context.choice, context.page, context.question]);
    const lots = (task === 'dictate' || task === 'photo') ? data.lots
      .filter(row => getChantierId(row) === projectId && row.id && row.name)
      .map(row => ({ id: row.id, label: row.name })) : undefined;
    if (task === 'plan' && context.choice) {
      const key = JSON.stringify([outboxOwner, projectId, context.choice]);
      const snapshot = context.currentPage;
      const readPdf = context.currentPdf;
      const planId = context.choice;
      const mayRead = () => activePdfReaderRef.current === currentPdf && workspaceOwnerRef.current === outboxOwner &&
        !deniedPlanPreviews.current.has(key) &&
        workspaceSnapshotRef.current.data.chantiers.some(row => row.id === projectId) &&
        workspaceSnapshotRef.current.data.sitePlans.some(row => row.id === planId && getChantierId(row) === projectId);
      async function currentPdf(): Promise<Blob | undefined> {
        if (!readPdf || !mayRead()) return;
        const file = await readPdf();
        return mayRead() ? file : undefined;
      }
      context = {
        ...context,
        currentPdf: readPdf && projectId !== 'all' ? currentPdf : undefined,
        currentPage: page => workspaceOwnerRef.current === outboxOwner && !deniedPlanPreviews.current.has(key)
          ? snapshot?.(page) : undefined,
        onPlanAccess: allowed => {
          if (allowed && workspaceOwnerRef.current === outboxOwner) deniedPlanPreviews.current.delete(key);
          else if (!allowed) deniedPlanPreviews.current.add(key);
        },
      };
    }
    setMobileNavOpen(false);
    setPageAction({ owner: actionOwner, open: true, task, projectId, context: { ...context, scopeKey, lots } });
  }
  function closePageAction() {
    setPageAction(prev => prev && { ...prev, open: false });
  }
  const activeDestination = visibleNavigationGroups.some(group => group.items.some(id => id === activeTab))
    ? activeTab : TERRAIN_CHILD_TABS.has(activeTab) ? 'terrain' : activeTab;
  const actionProject = data.chantiers.find(row => row.id === pageAction?.projectId);
  const inProject = (row: any) => Boolean(actionProject && getChantierId(row) === actionProject.id);
  const previewMatch = previewMatchId && pageAction?.owner === actionOwner && data.reserves
    .find(row => row.id === previewMatchId && inProject(row) && !isReserveDeleted(row) && !isReserveArchived(row));

  function enterWebSupport(org: { id: string; name: string }) {
    webSupportOrgId = org.id;
    setSupportOrg(org);
    if (typeof window !== 'undefined') window.localStorage.setItem(WEB_SUPPORT_ORG_KEY, JSON.stringify(org));
    setActiveTab('dashboard');
    if (authUser) void loadEverything(authUser);
  }

  function exitWebSupport() {
    webSupportOrgId = null;
    setSupportOrg(null);
    if (typeof window !== 'undefined') window.localStorage.removeItem(WEB_SUPPORT_ORG_KEY);
    setActiveTab('admin');
    if (authUser) void loadEverything(authUser);
  }

  return (
    <WebI18nContext.Provider value={i18n}>
      <WebStaticI18nBridge />
      <Assistance.Provider value={canAssist ? { lang: webLang, canCreate: canCreate(profile), open: openPageAction } : null}>
      {isPlatformAdminWebUser && supportOrg ? (
        <div className={styles.supportBanner}>
          <strong>{t('pilotage.support')} · {supportOrg.name}</strong>
          <button type="button" onClick={exitWebSupport}>{t('pilotage.exitSupport')}</button>
        </div>
      ) : null}
      <WorkspaceChrome
        title={tabLabel(activeTab, t, profile?.role)}
        eyebrow={t('shell.cockpitWeb')}
        navigationLabel={t('common.mainMenu')}
        navigationGroups={visibleNavigationGroups.map(group => ({
          id: group.label.toLowerCase(),
          label: t(`nav.group.${group.label.toLowerCase()}`),
          items: group.items.map(tabId => {
            const label = tabLabel(tabId, t, profile?.role);
            const navIsActive = activeDestination === tabId;
            const count = tabId === 'messages' ? unreadMessagesCount
              : tabId === 'reserves' || tabId === 'terrain' ? navigationCounts[tabId] : 0;
            return {
              id: tabId,
              label,
              icon: <WorkspaceNavigationIcon name={workspaceIcons[tabId]} active={navIsActive} />,
              active: navIsActive,
              badge: count > 9 ? '9+' : count || undefined,
              badgeLabel: count > 0 ? `${label} · ${count}` : undefined,
              onSelect: () => {
                if (tabId === 'reserves') {
                  setReserveDetailRequest(null);
                  setSelectedReserveId(null);
                }
                setActiveTab(tabId);
                setMobileNavOpen(false);
              },
            };
          }),
        }))}
        projects={data.chantiers}
        selectedProjectId={selectedProjectId}
        projectLabels={{
          allProjects: t('common.allProjects'),
          activeProject: t('projectDropdown.activeProject'),
          projectCount: t('projectDropdown.projectCount', { count: data.chantiers.length }),
        }}
        userName={profile?.name ?? authUser.email ?? t('common.user')}
        userRole={workspaceRoleLabel(profile, t)}
        logoutLabel={t('common.logout')}
        openMenuLabel={t('common.openMenu')}
        closeMenuLabel={t('common.closeMenu')}
        expandSidebarLabel={t('shell.expandSidebar')}
        collapseSidebarLabel={t('shell.collapseSidebar')}
        collapsed={sidebarCollapsed}
        mobileOpen={mobileNavOpen}
        actions={[
          ...(desktopTools && activeTab === 'plans' && selectedPlan ? [
            {
              id: 'find-drawing',
              label: webLang === 'en' ? 'Search' : webLang === 'es' ? 'Buscar' : 'Rechercher',
              icon: 'search' as const,
              variant: 'secondary' as const,
              onClick: () => searchSheet.current?.(),
            },
            ...(canAssist ? [{
              id: 'plan-assistant',
              label: webLang === 'en' ? 'AI assistant' : webLang === 'es' ? 'Asistente IA' : 'Assistant IA',
              icon: 'assistant' as const,
              variant: 'quiet' as const,
              onClick: () => openPageAction('chat', planChatContext({
                id: String(selectedPlan.id), name: selectedPlan.name, building: getPlanBuildingName(selectedPlan), level: getPlanLevelName(selectedPlan),
              }), getChantierId(selectedPlan)),
            }] : []),
          ] : []),
          ...(!isWarehouseWebUser && activeTab !== 'admin' ? [{
            id: 'notifications',
            label: unreadAlerts.length ? `${t('nav.notifications')} (${unreadAlerts.length})` : t('nav.notifications'),
            icon: 'notification' as const,
            variant: 'quiet' as const,
            onClick: () => setActiveTab('notifications'),
          }] : []),
          ...(canCreate(profile) && activeTab !== 'admin' ? [
            {
              id: 'new-reserve',
              label: t('common.newReserve'),
              icon: 'reserve' as const,
              variant: 'primary' as const,
              onClick: () => openReserveCreate(),
            },
            {
              id: 'new-visit',
              label: t('common.newVisit'),
              icon: 'visit' as const,
              variant: 'secondary' as const,
              onClick: openVisitCreate,
            },
          ] : []),
          {
            id: 'sync',
            label: loading || syncing || outbox.syncing ? t('common.syncing') : t('common.sync'),
            icon: 'sync',
            variant: 'quiet',
            disabled: loading || syncing || outbox.syncing,
            busy: loading || syncing || outbox.syncing,
            onClick: async () => {
              if (!navigator.onLine) { setNotice('Hors connexion. Les opérations en attente sont conservées.'); return; }
              await outbox.flush(true);
              if (session.user) await loadEverything(session.user, { background: true });
            },
          },
        ]}
        containedWorkspace={activeTab === 'plans' || activeTab === 'reserves' || activeTab === 'visites' || activeTab === 'chantiers'}
        operationalMobile={activeTab === 'plans' || activeTab === 'reserves' || activeTab === 'chantiers'}
        workspaceClassName={`${activeTab === 'plans' ? styles.workspacePlans : ''} ${activeTab === 'reserves' ? styles.workspaceReserves : ''} ${activeTab === 'visites' ? styles.workspaceVisites : ''} ${activeTab === 'chantiers' ? styles.workspaceChantiers : ''}`}
        onProjectSelect={projectId => {
          setSelectedProjectId(projectId);
        }}
        onCollapsedChange={setSidebarCollapsed}
        onMobileOpenChange={setMobileNavOpen}
        onLogout={handleSignOut}
      >

        {offlineSnapshotAt && <p className={styles.outbox} role="status">Hors connexion · Copie locale du {new Date(offlineSnapshotAt).toLocaleString(i18n.locale)}. Les fichiers distants nécessitent une connexion.</p>}
        {outbox.rows.length || outbox.storageError ? <section className={styles.outbox} aria-label="Synchronisation hors connexion">
          {outbox.storageError ? <p role="alert">{outbox.storageError}</p> : null}
          {outbox.rows.length ? <><strong>{outbox.rows.length} opération(s) conservée(s) sur ce navigateur</strong>
            <ul>{outbox.rows.map(operation => <li key={operation.key}>
              {operation.planStatus && operation.payload.reserveId != null && operation.kind !== 'reserve_status'
                ? (operation.kind === 'create_reserve' ? 'Création' : operation.kind === 'reserve_delete' ? 'Mise en corbeille' :
                    operation.kind === 'reserve_assigned_lift' ? 'Demande de levée' : 'Modification') +
                  ' · ' + String(operation.payload.reserveId)
                : operation.kind === 'create_chantier' ? 'Création de chantier' :
                operation.kind === 'reserve_workflow' ? 'Action sur la réserve · ' + String(operation.payload.reserveId) :
                operation.kind === 'terrain_action' ? terrainActionLabels[(operation.payload.change as WebTerrainChange).action] :
                operation.kind === 'reserve_pin' ? 'Épingle · ' + String(operation.payload.rowId) :
                operation.kind === 'inventory_product_edit' ? 'Fiche produit · ' + String(operation.payload.rowId) :
                operation.kind === 'plan_progress' ? 'Avancement · ' + String(operation.payload.planId) : operation.kind === 'plan_revision' ? 'Révision de plan · ' + String((operation.payload.newPlan as Record<string, unknown>).name) : operation.kind === 'reserve_comment' ? 'Commentaire · ' + String(operation.payload.reserveId) : operation.kind === 'plan_annotation' ? 'Annotations · ' + String(operation.payload.planId) : operation.kind === 'reserve_lift' ? 'Demande de levée · ' + String(operation.payload.reserveId) : operation.kind === 'visit_reserves' ? 'Rattachement de visite' : operation.kind === 'field_write' ? (fieldWrites(operation) ? fieldTables[fieldWrites(operation)!.table].label : 'Saisie Terrain') : operation.kind === 'message_reaction' ? 'Réaction' : operation.kind === 'send_message' ? 'Message' : operation.kind === 'reserve_status' ? 'Statut · ' + String(operation.payload.reserveId)
                : 'Réserve · ' + String(operation.payload.title ?? operation.payload.id)}
              {operation.error ? ' · ' + operation.error : ' · En attente'}
              {canDiscardFieldOperation(operation) && (
                <button type="button" disabled={outbox.syncing} onClick={() => {
                  if (window.confirm('Abandonner cette saisie refusée ?')) void outbox.discardFieldWrite(operation.key)
                    .catch(() => setError('Impossible de retirer cette saisie de la file.'));
                }}>Abandonner la saisie</button>
              )}
              {canDiscardReserveChange(operation) && <div className={styles.outboxActions}>
                {isReserveEditConflict(operation) && (
                  <button type="button" disabled={saving || outbox.syncing || Boolean(reserveModalMode) || !canEdit(profile)}
                    onClick={() => void resumeReserveEdit(operation)}>Reprendre le brouillon</button>
                )}
                <button type="button" disabled={saving || outbox.syncing || Boolean(reserveModalMode)}
                  onClick={() => void discardReserveEdit(operation)}>
                  {operation.kind === 'reserve_status' ? 'Abandonner le changement de statut' : 'Abandonner le brouillon'}
                </button>
              </div>}
            </li>)}</ul>
            {outbox.rows.some(operation => !isReserveEditConflict(operation) && (!operation.planStatus || operation.planStatus === 'queued')) && (
              <button type="button" disabled={outbox.syncing} onClick={() => void outbox.flush(true)}>{outbox.syncing ? 'Synchronisation…' : 'Réessayer les envois'}</button>
            )}
          </> : null}
        </section> : null}
        {error ? (
          <div className={styles.floatingAlert} role="alert">
            <span>{error}</span>
            {failedLoadTables.length > 0 && <button className={styles.loadRetry} type="button" onClick={() => authUser && void loadEverything(authUser, { background: true })}>{t('plans.retry')}</button>}
            <button type="button" aria-label="Fermer" onClick={() => setError('')}>×</button>
          </div>
        ) : null}
        {notice ? (
          <div className={styles.floatingNotice} role="status">
            <span>{notice}</span>
            <button type="button" aria-label="Fermer" onClick={() => setNotice('')}>×</button>
          </div>
        ) : null}
        {textPrompt ? (
          <TextPromptDialog
            key={textPrompt.title}
            request={textPrompt}
            onSubmit={resolveTextPrompt}
            onCancel={() => resolveTextPrompt(null)}
          />
        ) : null}
        {storageAlert ? <div className={styles.storageAlert}>{storageAlert}</div> : null}

        <WorkspaceLoadBoundary key={activeTab + outboxOwner} language={webLang} onBack={() => setActiveTab('terrain')}>
        {loading || (!profile && Boolean(error)) || workspaceTablesForTab(activeTab).some(table => !loadedTables.includes(table) && (syncing || failedLoadTables.includes(table))) ? (
          <div className={styles.loadingBlock} role="status" aria-live="polite">
            <p>{!profile && error ? error : failedLoadTables.some(table => workspaceTablesForTab(activeTab).includes(table)) ? t('sync.partialLoad', { tables: failedTableList(t, failedLoadTables) }) : t('common.loadingData')}</p>
            {failedLoadTables.length > 0 && <button type="button" onClick={() => authUser && void loadEverything(authUser, { background: true })}>{t('plans.retry')}</button>}
          </div>
        ) : (
          <>
            {activeTab === 'inventory' && (
              canViewInventory(profile) ? (
                <InventoryWorkspace
                  key={outboxOwner}
                  movementOwner={outboxOwner}
                  snapshot={{
                    products: fieldData.inventoryProducts,
                    movements: data.inventoryMovements,
                    projects: data.chantiers,
                    companies: data.companies,
                  }}
                  selectedProjectId={selectedProjectId}
                  capabilities={{
                    canRecord: canRecordInventory(profile),
                    canManage: canManageInventoryProducts(profile),
                    canAdjust: canAdjustInventory(profile),
                    canExport: canExportInventory(profile),
                    canDelete: isAdmin(profile),
                  }}
                  language={webLang}
                  reportLanguage={reportLanguage}
                  onReportLanguageChange={setReportLanguage}
                  onSaveProduct={saveInventoryProductWeb}
                  onReload={async () => {
                    if (session.user) await loadEverything(session.user, { background: true });
                  }}
                />
              ) : (
                <RestrictedTool title="Stock chantier" />
              )
            )}
            {activeTab === 'dashboard' && (
              <DashboardWebView
                source={dashboardSource}
                selectedProjectId={selectedProjectId}
                viewerName={profile?.name ?? authUser?.email ?? 'BuildTrack'}
                language={webLang}
                onIntent={handleDashboardIntent}
                dailyActions={<PageActions paired>
                  <PageAction task="summary" />
                  <PageAction task="chat" />
                </PageActions>}
                scheduleAction={<PageAction task="delays" />}
                reserveAction={reserveId => {
                  const reserve = projectScoped.reserves.find(row => row.id === reserveId);
                  if (!reserve || !canAssist || !canCreate(profile)) return null;
                  return <ReserveReminder reserve={reserve} companies={data.companies} compact />;
                }}
              />
            )}
            {activeTab === 'reserves' && (
              <ReservesView
                plans={projectScoped.plans}
                projectName={projectName()}
                allReserves={scopedAllReserves}
                reserves={filteredReserves}
                photos={projectScoped.photos}
                profile={profile}
                companies={data.companies}
                scopeKey={selectedProjectId}
                selectedReserveId={selectedReserveId}
                selectedReserve={selectedFilteredReserve}
                setSelectedReserveId={setSelectedReserveId}
                detailRequest={reserveDetailRequest}
                onDetailRequestHandled={handleReserveDetailRequestHandled}
                onOpenReserveDetail={reserveId => openReserveDetailTab(reserveId)}
                search={search}
                setSearch={setSearch}
                statusFilter={effectiveStatusFilter}
                setStatusFilter={value => setStatusFilter(value === 'deleted' && !canViewReserveTrash ? 'all' : value)}
                priorityFilter={priorityFilter}
                setPriorityFilter={setPriorityFilter}
                companyFilter={companyFilter}
                setCompanyFilter={setCompanyFilter}
                buildingFilter={buildingFilter}
                setBuildingFilter={setBuildingFilter}
                pinFilter={pinFilter}
                setPinFilter={setPinFilter}
                structuredFilters={reserveStructuredFilters}
                listFilters={reserveListFilters}
                setListFilters={setReserveListFilters}
                listSort={reserveListSort}
                setListSort={setReserveListSort}
                onStatus={updateReserveStatus}
                onRequestLift={requestReserveLiftWeb}
                onAcknowledge={acknowledgeReserveWeb}
                correctiveTasks={profile?.role === 'sous_traitant' ? [] : fieldData.tasks}
                pendingWorkflow={outbox.rows.filter(row => row.kind === 'reserve_workflow' && !row.error)}
                onOpenCorrectiveTask={task => {
                  if (task.chantier_id && selectedProjectId !== 'all' && selectedProjectId !== task.chantier_id) {
                    setSelectedProjectId(task.chantier_id);
                  }
                  setSearchTarget(null);
                  setAlertTaskId(task.id);
                  setActiveTab('planning');
                }}
                onCreateCorrectiveTask={canCreate(profile) && canEdit(profile) ? reserve => {
                  setCorrectiveReserve(reserve);
                  setActiveTab('planning');
                } : undefined}
                onSign={signReserveWeb}
                onRejectVerification={rejectReserveVerificationWeb}
                onArchive={toggleArchive}
                onDelete={deleteReserveWeb}
                onRestore={restoreReserveWeb}
                onPermanentDelete={permanentlyDeleteReserveWeb}
                onComment={saveReserveComment}
                commentActor={{ id: authUser?.id ?? '', name: userLabel(profile, authUser),
                  strict: webPlanWriteScope(profile?.organization_id) }}
                canComment={webPlanWriteScope(profile?.organization_id)
                  ? !supportOrg && visibleLists.delegates(profile) && planStatusEnabled(profile?.organization_id) &&
                    canWritePlanComment(profile?.role,canEdit(profile),canCreate(profile))
                  : canCreate(profile) || canUseReserveTunnel(profile)}
                onCreate={() => openReserveCreate()}
                onEdit={openReserveEdit}
                onDuplicate={duplicateReserveWeb}
                onBatchChange={changeReserveBatchWeb}
                onFillDescriptions={fillMissingReserveDescriptions}
                onTranslateReserves={translateReserveTexts}
                onGenerateReservesPdf={(reserves, language, companyFilter, statusFilter) =>
                  generateWebReport('global_reserves', { reserves, language, companyFilter, statusFilter, throwOnError: true })
                }
                onGenerateReservePdf={(reserve: any, language: TextLang) => generateWebReport('individual_reserve', { reserve, language, throwOnError: true })}
                onEmailReservePdf={emailReservePdf}
                generatingReport={generatingReport}
                defaultReportLanguage={reportLanguage}
                onReportLanguageChange={setReportLanguage}
                 canUseAssistant={isAdmin(profile) || isConducteur(profile)}
                editable={canEdit(profile) && !syncing}
                canCreateReserve={canCreate(profile) && !syncing}
                canDeleteReserve={canDelete(profile)}
                canPermanentlyDeleteReserve={canPermanentlyDeleteReserve(profile)}
                canExport={canExport(profile)}
                canMovePins={canMovePins(profile)}
                onLocateOnPlan={locateReserveOnPlanWeb}
                canViewTrash={canViewReserveTrash}
                saving={saving || syncing}
              />
            )}
            {activeTab === 'plans' && (
              <PlansView
                searchSheet={searchSheet}
                syncing={syncing}
                chooseFirst={process.env.NEXT_PUBLIC_VERCEL_ENV==='preview' && searchParams.get('choose')==='split'}
                timingEnabled={planTimingEnabled(process.env.NEXT_PUBLIC_VERCEL_ENV, searchParams.get('planTiming'))}
                reportProjectName={projectName()}
                inspectionOrganizationId={profile?.organization_id}
                onInspectionCreated={() => { if (session.user) void loadEverything(session.user, { background: true }); }}
                authUserId={authUser?.id ?? ''}
                mediaProfile={profile}
                mediaDelegated={!supportOrg && visibleLists.delegates(profile)}
                progressContext={profile?.organization_id && outboxOwner ? {
                  owner: outboxOwner, userId: authUser?.id ?? '', organizationId: profile.organization_id,
                  companyId: profile.company_id, lots: data.lots,people:data.profiles.filter(p=>!p.membership_status||p.membership_status==='active').map(p=>({id:p.id,name:p.name||p.id,company_id:p.company_id})),
                  permissions: { edit: canCreate(profile) && canEdit(profile), editOwn: resolveWebPermissions(profile).canEditOwn, delete: canDelete(profile), export: !webPlanWriteScope(profile.organization_id) && canExport(profile) },
                  pendingCount: outbox.rows.filter(row => row.kind === 'plan_progress' && row.payload.planId === selectedPlan?.id && row.payload.sourceRef === selectedPlan?.uri).length,
                  syncError: outbox.rows.some(row => row.kind === 'plan_progress' && row.payload.planId === selectedPlan?.id && row.payload.sourceRef === selectedPlan?.uri && row.error),
                  enqueue: async (operation: ProgressOperation) => {
                    if (webPlanWriteScope(profile.organization_id) || webPlanWriteScope(selectedPlan?.organization_id)) {
                      if (!selectedPlan || operation.planId !== selectedPlan.id || operation.sourceRef !== selectedPlan.uri)
                        throw Error('Le plan a changé. Rechargez le suivi.');
                      const {organization_id,chantier_id} = planReserveScope({...selectedPlan,plan_id:selectedPlan.id});
                      await queueWebPlanWrite(outboxOwner,'plan_progress',{...operation,organization_id,chantier_id});
                    } else await outbox.enqueue('plan_progress', operation as unknown as Record<string, unknown>);
                    void outbox.flush();
                  },
                } : null}
                plans={projectScoped.plans}
                reserves={projectScoped.reserves}
                companies={data.companies}
                projects={data.chantiers}
                selectedProject={selectedProjectId === 'all' ? (data.chantiers[0] ?? null) : (data.chantiers.find(project => project.id === selectedProjectId) ?? null)}
                selectedProjectId={selectedProjectId}
                selectedPlan={selectedPlan}
                openLinkedPlan={searchTarget?.tab === 'plans'}
                setSelectedPlanId={setSelectedPlanId}
                onOpenReserve={openReserveDetailTab}
                placementReserve={placementReserveId ? (projectScoped.reserves.find((r: any) => r.id === placementReserveId) ?? null) : null}
                onPlacementDone={() => setPlacementReserveId(null)}
                onCreateReserve={(plan: any) => openReserveCreate({ plan })}
                onCreateReserveAtPin={(plan: any, pin: ReservePinDraft) => openReserveCreate({ plan, pin })}
                onMoveReservePin={moveReservePinWeb}
                onUpdatePlanAnnotations={updatePlanAnnotationsWeb}
                onCreatePlan={createSitePlanWeb}
                onUpdatePlan={updateSitePlanWeb}
                onDeletePlanFile={deleteSitePlanFileWeb}
                onDeletePlan={deleteSitePlanWeb}
                onCreateRevision={createSitePlanRevisionWeb}
                onGeneratePlansPdf={(plans: any[], reserves: any[], language: TextLang, companyFilter?: string | null, statusFilter?: string | null) =>
                  generateWebReport('plans', { plans, reserves, language, companyFilter, statusFilter, throwOnError: true })
                }
                generatingReport={generatingReport}
                defaultReportLanguage={reportLanguage}
                onReportLanguageChange={setReportLanguage}
                editable={canEdit(profile)}
                canCreatePlan={canCreate(profile)}
                canDeletePlan={canDelete(profile)}
                canMovePlanPins={canMovePins(profile)}
                canExportReports={canExport(profile)}
                saving={saving}
              />
            )}
            {activeTab === 'chantiers' && (
              <ChantiersWorkspace
                projects={fieldData.chantiers}
                companies={data.companies}
                selectedProjectId={selectedProjectId}
                setSelectedProjectId={setSelectedProjectId}
                canCreateProject={canCreate(profile)}
                canEditProject={canEditChantier(profile)}
                canDeleteProject={canDelete(profile)}
                saving={saving}
                onSave={saveChantierWeb}
                onDelete={deleteChantierWeb}
                onRequestText={askTextDialog}
                locale={localeForLang(webLang)}
              />
            )}
            {activeTab === 'journal' && (
              <JournalView
                onCreateIncident={(description: string) => {
                  setJournalIncident({ id: crypto.randomUUID(), description });
                  setActiveTab('incidents');
                }}
                reportLanguage={reportLanguage}
                profile={profile}
                projectName={projectName()}
                selectedProjectId={selectedProjectId}
                timeEntries={projectScoped.timeEntries}
                canCreate={canCreate(profile)}
                canDelete={canDelete(profile)}
                canExport={canExport(profile)}
                rows={projectScoped.journalEntries}
                onCreate={createJournalEntryWeb}
                onUpdate={updateJournalEntryWeb}
                onDelete={deleteJournalEntryWeb}
                onMigrate={migrateLocalJournalWeb}
              />
            )}
            {activeTab === 'pointage' && (
              <PointageView
                entries={projectScoped.timeEntries}
                companies={data.companies}
                tasks={projectScoped.tasks}
                defaultArrivalTime={attendanceSettings.arrival}
                projectName={projectName()}
                profile={profile}
                editable={canUpdateAttendance(profile)}
                canDelete={canDelete(profile)}
                onCreate={createTimeEntryWeb}
                onUpdate={updateTimeEntryWeb}
                onDepartures={recordTimeDeparturesWeb}
                onDelete={deleteTimeEntryWeb}
              />
            )}
            {activeTab === 'analytics' && (
              <AnalyticsView
                reportLanguage={reportLanguage}
                lots={data.lots}
                projectName={projectName()}
                scoped={projectScoped}
                companies={data.companies}
                profile={profile}
                setTab={setActiveTab}
              />
            )}
            {activeTab === 'documents' && (
              <DocumentsView
                documents={projectScoped.documents}
                projects={data.chantiers}
                selectedProjectId={selectedProjectId}
                profile={profile}
                canCreate={canCreate(profile)}
                canDelete={canDelete(profile)}
                saving={saving}
                onCreate={createDocumentWeb}
                onDelete={deleteDocumentWeb}
              />
            )}
            {activeTab === 'checklists' && (
              <ChecklistsView
                profile={profile}
                selectedProjectId={selectedProjectId}
                canCreate={canCreate(profile)}
                canEdit={canEdit(profile)}
                canDelete={canDelete(profile)}
                rows={fieldData.checklists}
                onSave={saveChecklistWeb}
                onToggle={updateChecklistItemsWeb}
                onDelete={deleteChecklistWeb}
                onMigrate={migrateLocalChecklistsWeb}
              />
            )}
            {activeTab === 'reglementaire' && (
              <ReglementaireView
                docs={projectScoped.regulatoryDocs}
                companies={data.companies}
                profile={profile}
                canCreate={canCreate(profile)}
                canEdit={canEdit(profile)}
                canDelete={canDelete(profile)}
                onSave={saveRegulatoryDocWeb}
                onChangeStatus={changeRegulatoryStatusWeb}
                onDelete={deleteRegulatoryDocWeb}
              />
            )}
            {activeTab === 'search' && (
              <SearchView
                scoped={projectScoped}
                data={data}
                restricted={profile?.role === 'sous_traitant'}
                setTab={setActiveTab}
                onOpenReserve={openReserveDetailTab}
                setSelectedPlanId={setSelectedPlanId}
                onOpenResult={(tab: SearchResultTab, id: string) => {
                  setSearchTarget({ tab, id });
                  setActiveTab(tab);
                }}
              />
            )}
            {activeTab === 'visites' && (
              <VisitesView
                data={data}
                visites={projectScoped.visites}
                reserves={projectScoped.reserves}
                companies={data.companies}
                initialVisitId={searchTarget?.tab === 'visites' ? searchTarget.id : undefined}
                onCreateVisit={openVisitCreate}
                onCreateReserveFromVisit={(visit: any) => openReserveCreate({ visit })}
                onOpenReserve={(reserve: any) => {
                  openReserveDetailTab(reserve.id);
                }}
                onUnlinkReserve={unlinkReserveFromVisitWeb}
                onAttachReserves={attachReservesToVisitWeb}
                onArchiveReserve={toggleArchive}
                onDeleteReserve={deleteReserveWeb}
                onUpdateVisit={updateVisitWeb}
                onUpdateChecklistItem={updateVisitChecklistItem}
                onDeleteVisit={deleteVisitWeb}
                onGenerateVisitReport={(visit: any, language: 'fr' | 'en' | 'es') => generateWebReport('visit_report', { visit, language })}
                reportLanguage={reportLanguage}
                setReportLanguage={setReportLanguage}
                generatingReport={generatingReport}
                restricted={profile?.role === 'sous_traitant'}
                editable={canEdit(profile)}
                canCreate={canCreate(profile)}
                canDelete={canDelete(profile)}
                canExport={canExport(profile)}
              />
            )}
            {activeTab === 'planning' && (
              <PlanningView
                tasks={projectScoped.tasks}
                visites={projectScoped.visites}
                reserves={projectScoped.reserves}
                companies={data.companies}
                 profile={profile}
                 editable={canEdit(profile)}
                 canCreate={canCreate(profile)}
                 onUpdateTask={updateTaskQuick}
                 onAddTaskComment={addTaskComment}
                 onChangeTaskComment={changeTaskComment}
                 commentUserId={authUser?.id}
                 commentUserName={userLabel(profile, authUser)}
                 onDeleteTask={canDelete(profile) ? deleteTaskWeb : undefined}
                 correctiveReserve={correctiveReserve}
                 onCloseCorrectiveTask={() => setCorrectiveReserve(null)}
                 onCreateTask={correctiveReserve
                   ? (draft: Record<string, string>) => enqueueReserveWorkflow(correctiveReserve, 'corrective_task', draft)
                   : createTaskWeb}
                 onOpenReserve={openReserveDetailTab}
                 onOpenVisit={(id: string) => {
                   setSearchTarget({ tab: 'visites', id });
                   setActiveTab('visites');
                 }}
                initialTaskId={searchTarget?.tab === 'planning' ? searchTarget.id : alertTaskId}
                initialCompanyId={planningCompanyId}
               />
            )}
            {activeTab === 'notifications' && (
              <section className={styles.panel}>
                <div className={styles.panelHeaderCompact}>
                  <div><h2>{t('nav.notifications')}</h2><p>{t('alerts.subtitle')}</p></div>
                  <button type="button" className={styles.settingsGhostButton} disabled={!unreadAlerts.length} onClick={() => markAlertsRead(unreadAlerts.map(alert => alert.id))}>{t('alerts.readAll')}</button>
                </div>
                {!workspaceAlerts.length && <p>{t('alerts.empty')}</p>}
                <ul className={styles.stack}>
                  {workspaceAlerts.map(alert => (
                    <li className={styles.reportCard} key={alert.id}>
                      <strong>{t(`alerts.${alert.type}`)}</strong>
                      <p>{alert.title}{alert.type === 'due_soon_reserve' ? ` · ${t('alerts.daysLeft', { count: alert.daysLeft })}` : ''}</p>
                      {!readAlerts.includes(alert.id) && <span>{t('alerts.unread')} · </span>}
                      <button type="button" className={styles.settingsGhostButton} onClick={() => {
                        markAlertsRead([alert.id]);
                        if (alert.target.kind === 'reserve') openReserveDetailTab(alert.target.id);
                        else { setAlertTaskId(alert.target.id); setActiveTab('planning'); }
                      }}>{t('alerts.open')}</button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {activeTab === 'messages' && (
              <MessagesWorkspace
                key={outboxOwner}
                historyRevision={messageHistoryRevision}
                onLoadHistory={loadChannelHistory}
                snapshot={{
                  channels: data.channels,
                  companies: data.companies,
                  messages: fieldData.messages,
                }}
                actor={{
                  userId: session?.user?.id ?? '',
                  displayName: profile?.name || authUser?.email || '',
                }}
                language={webLang}
                selectedChannelId={selectedChannel?.id ?? null}
                lastReadByChannel={lastReadByChannel}
                pinnedChannelIds={profile?.pinned_channels ?? []}
                onSetChannelPinned={setMessageChannelPinned}
                draft={messageDraft}
                onDraftChange={setMessageDraft}
                onSelectChannel={setSelectedChannelId}
                onSend={sendMessage}
                linkedItems={messageLinkedItems}
                selectedProjectId={selectedProjectId}
                onOpenLinkedItem={openMessageLinkedItem}
                channelPeople={data.profiles.filter(person => person.organization_id === profile?.organization_id && (person.membership_status === 'active' || !person.membership_status)).map(person => ({ id: person.id, name: person.name || person.email || person.id }))}
                canCreateChannel={canCreate(profile)}
                canManageChannel={canManageMessageChannel}
                canModerate={isAdmin(profile)}
                loadChannelMembers={loadMessageChannelMembers}
                onSaveChannel={saveMessageChannel}
                onDeleteChannel={deleteMessageChannel}
                onMessageAction={actOnMessage}
                onCreateReserveFromMessage={canCreate(profile) ? message => {
                  const channel = data.channels.find(row => row.id === message.channel_id);
                  const projectId = channel?.type === 'building' && channel.id.startsWith('building-')
                    ? channel.id.slice('building-'.length) : '';
                  const project = data.chantiers.find(row => row.id === projectId);
                  openReserveCreate({ origin: {
                    description: String(message.content ?? ''),
                    label: `Message de ${message.sender || 'l’équipe'}${channel?.name ? ' · ' + channel.name : ''}`,
                    projectId: project?.id,
                  } });
                } : undefined}
                saving={saving}
              />
            )}
            {activeTab === 'terrain' && (
              <TerrainView
                scoped={projectScoped}
                data={data}
                profile={profile}
                canViewTeams={canViewTeams(profile)}
                unreadAlertCount={unreadAlerts.length}
                setTab={setActiveTab}
              />
            )}
            {activeTab === 'incidents' && (
              <IncidentsView
                initialIncident={journalIncident}
                onInitialIncidentHandled={() => setJournalIncident(null)}
                key={selectedProjectId}
                incidents={projectScoped.incidents}
                projectName={projectName()}
                profile={profile}
                canCreate={canCreate(profile)}
                canEdit={canEdit(profile)}
                defaultDate={todayISO()}
                projectBuildings={incidentProjectBuildings}
                onCreateReserve={canCreate(profile) ? createReserveFromIncident : undefined}
                onCreate={createIncidentWeb}
                onUpdate={updateIncidentWeb}
                canDelete={canDelete(profile)}
                onDelete={deleteIncidentWeb}
              />
            )}
            {activeTab === 'opr' && (
              <OprWorkspace
                actorName={userLabel(profile, authUser)}
                oprs={projectScoped.oprs}
                reserves={projectScoped.reserves}
                lotNames={[...new Set([...STANDARD_LOTS, ...data.lots].map(lot => String(lot.name)).filter(Boolean))]}
                requestedId={linkedOprId || requestedOprId}
                canEdit={canEdit(profile)}
                canCreate={canCreate(profile) && Boolean(profile?.organization_id) && selectedProjectId !== 'all'}
                canExport={!pilotReports() && canExport(profile)}
                onSave={saveOprWeb}
                onDelete={canDelete(profile) ? deleteOprWeb : undefined}
                isPending={hasPendingOpr}
                onSignerLink={createOprSignerLink}
                onSign={signOprWeb}
                exporting={Boolean(generatingReport)}
                onExport={(opr, kind) => void exportOprWeb(opr, kind)}
                projectName={projectName()}
                onOpenReserve={openReserveDetailTab}
                isReserveArchived={isReserveArchived}
              />
            )}
            {activeTab === 'media' && (
              <MediaView profile={profile} photos={projectScoped.photos} documents={projectScoped.documents} isSubcontractor={profile?.role === 'sous_traitant'}
                channels={data.channels}
                onAddPhoto={canCreate(profile) && selectedProjectId !== 'all' ? addGalleryPhoto : undefined}
                onEditPhoto={canEdit(profile) ? editGalleryPhoto : undefined}
                onDeletePhoto={canDelete(profile) ? deleteGalleryPhoto : undefined}
                onSharePhoto={canUseReserveTunnel(profile) ? shareGalleryPhoto : undefined}
                canExportPhoto={canExport(profile)} />
            )}
            {activeTab === 'rapports' && (
              <RapportsView
                reportScopeKey={JSON.stringify([authUser?.id, selectedProjectId, effectiveStatusFilter,
                  priorityFilter, companyFilter, buildingFilter, pinFilter, reserveListFilters, deferredReserveSearch])}
                projectName={projectName()}
                includeArchived={effectiveStatusFilter === 'archived'}
                stats={stats}
                reserves={filteredReserves}
                plans={projectScoped.plans}
                visites={projectScoped.visites}
                incidents={projectScoped.incidents}
                tasks={projectScoped.tasks}
                companies={data.companies.filter(company => projectScoped.reserves.some(reserve => reserveMatchesCompanyIdOrName(reserve, company)))}
                selectedReserve={selectedReserve}
                language={reportLanguage}
                setLanguage={setReportLanguage}
                generatingReport={generatingReport}
                canExport={canExport(profile)}
                onGenerate={generateWebReport}
                onDownloadCsv={downloadReservesCsv}
              />
            )}
            {activeTab === 'meetings' && (profile?.role === 'sous_traitant' || profile?.role === 'magasinier' ? (
              <RestrictedTool title="Comptes rendus de réunion" />
            ) : selectedProjectId === 'all' ? (
              <section className={styles.panel}><h2>Comptes rendus de réunion</h2><p>Sélectionnez un chantier pour ouvrir ses comptes rendus.</p></section>
            ) : (
              <MeetingsWorkspace key={`${authUser.id}:${profile?.organization_id}:${selectedProjectId}`}
                userId={authUser.id} organizationId={profile?.organization_id ?? null} chantierId={selectedProjectId}
                author={userLabel(profile, authUser)} projectName={projectName()}
                companies={meetingCompanies} reserves={projectScoped.reserves}
                canCreate={canCreate(profile)} canEdit={canEdit(profile)} canDelete={canDelete(profile)}
                exportReport={canExport(profile) ? meeting => void generateWebReport('meeting', { meeting }) : undefined}
                exporting={Boolean(generatingReport)}
              />
            ))}
            {activeTab === 'equipes' && (
              canViewTeams(profile) ? (
                <div className={styles.stack}>
                <EquipesView
                  companies={fieldData.companies}
                  reserves={projectScoped.reserves}
                  tasks={projectScoped.tasks}
                  editable={canUpdateAttendance(profile)}
                  onUpdateCompanyField={updateCompanyField}
                  onOpenCompanyTasks={(companyId: string) => {
                    setSearchTarget(null); setAlertTaskId(''); setPlanningCompanyId(companyId); setActiveTab('planning');
                  }}
                  onOpenCompanyReserves={(company: string) => {
                    reserveFilterScopeRef.current = selectedProjectId;
                    setReserveDetailRequest(null); setSelectedReserveId(null);
                    setSearch(''); setStatusFilter('all'); setPriorityFilter('all');
                    setBuildingFilter('all'); setPinFilter('all'); setCompanyFilter(company);
                    setReserveListFilters(DEFAULT_RESERVE_LIST_FILTERS);
                    setActiveTab('reserves');
                  }}
                />
                <LotsWorkspace key={profile?.organization_id}
                  lots={data.lots.filter(lot => lot.organization_id === profile?.organization_id)}
                  assignedLotIds={projectScoped.reserves.flatMap(reserve => reserve.lot_id ? [String(reserve.lot_id)] : [])}
                  save={canCreate(profile) || canEdit(profile) ? saveLotWeb : undefined}
                  remove={canDelete(profile) ? removeLotWeb : undefined}
                />
                </div>
              ) : (
                <RestrictedTool title="Équipes chantier" />
              )
            )}
            {activeTab === 'settings' && (
              <SettingsView
                attendanceSettings={attendanceSettings}
                profile={profile}
                authUser={authUser}
                data={{ ...data, companies: fieldData.companies }}
                scoped={projectScoped}
                selectedProjectId={selectedProjectId}
                preferences={data.notificationPreferences}
                languagePreference={webLanguagePreference}
                deviceLanguage={deviceLanguage}
                onUpdateLanguagePreference={handleWebLanguagePreferenceChange}
                exportLanguage={reportLanguage}
                onUpdateExportLanguage={setReportLanguage}
                onUpdateOwnProfile={updateOwnProfile}
                onUpdateNotificationField={updateNotificationField}
                onUpdateProject={updateProjectSettings}
                onUpdateCompanyField={updateCompanyField}
                onOpenTab={setActiveTab}
                onOpenAdmin={() => setActiveTab('admin')}
                onLogout={handleSignOut}
              />
            )}
            {activeTab === 'admin' && (
               <AdminView
                 data={data}
                 profile={profile}
                 onUpdateProfile={updateProfileField}
                 onEnterSupport={enterWebSupport}
                 onCreateCompany={createCompanyWeb}
                 onUpdateCompany={updateCompanyWeb}
                 onDeleteCompany={deleteCompanyWeb}
                 onRemoveUser={removeUserWeb}
               />
            )}
          </>
        )}
        </WorkspaceLoadBoundary>
      </WorkspaceChrome>
      {canAssist && pageAction && pageAction.owner === actionOwner && (actionProject || pageAction.projectId === 'all') && (
        <ContextAction
          key={JSON.stringify([actionOwner, pageAction.projectId, webLang])}
          userId={authUser.id}
          projectId={pageAction.projectId}
          projects={data.chantiers.map(project => ({ id: project.id, label: project.name }))}
          lang={webLang}
          open={pageAction.open}
          task={pageAction.task}
          context={pageAction.context}
          onSelect={id => {
            if (pageAction.projectId !== 'all' || !data.chantiers.some(project => project.id === id)) return;
            setPageAction(prev => prev && { ...prev, projectId: id });
          }}
          onClose={closePageAction}
          onNavigate={source => {
            if (workspaceOwnerRef.current !== outboxOwner || !actionProject) return false;
            if (source.kind === 'reserve') {
              if (!data.reserves.some(item => inProject(item) && item.id === source.id && !isReserveDeleted(item))) return false;
              if (reserveModalMode) setPreviewMatchId(source.id);
              else if (!openReserveDetailTab(source.id)) return false;
            } else if (reserveModalMode || visitModalOpen) {
              return false;
            } else if (source.kind === 'company') {
              if (!data.companies.some(item => item.id === source.id)) return false;
              setSelectedProjectId(actionProject.id);
              setSearchTarget(null); setAlertTaskId(''); setPlanningCompanyId(source.id); setActiveTab('planning');
            } else {
              const rows = { visit: data.visites, plan: data.sitePlans, document: data.documents, task: data.tasks }[source.kind];
              if (!rows.some(row => row.id === source.id && inProject(row))) return false;
              const tab = ({ visit: 'visites', plan: 'plans', document: 'documents', task: 'planning' } as const)[source.kind];
              setSelectedProjectId(actionProject.id);
              if (source.kind === 'task') setAlertTaskId(source.id);
              if (source.kind === 'plan') setSelectedPlanId(source.id);
              setSearchTarget({ tab, id: source.id });
              setActiveTab(tab);
            }
            closePageAction();
            return true;
          }}
          evidence={(id, index) => {
            const row = data.reserves.find(item => item.id === id && inProject(item) && !isReserveDeleted(item));
            if (webPhotoTarget(profile, row)) return undefined;
            const photos = reservePhotoItems(row, data.photos.filter(item => !getChantierId(item) || inProject(item)))
              .filter(photo => isRegistryBackedRef(photo.uri) && (photo.kind === 'resolution') === (index === 1));
            return (index === 1 ? photos[photos.length - 1] : photos[0])?.uri;
          }}
          readPhoto={async (ref, signal) => {
            if (webPhotoTarget(profile) || !isRegistryBackedRef(ref)) throw Error('INPUT');
            const url = (await resolvePrivateMediaRefs([ref])).get(ref);
            if (!url?.startsWith('https://') || workspaceOwnerRef.current !== outboxOwner) throw Error('INPUT');
            const res = await fetch(url, { signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error' });
            if (!res.ok) throw Error('INPUT');
            if (Number(res.headers.get('content-length')) > 24 * 1024 * 1024) throw Error('TOO_LARGE');
            return res.blob();
          }}
          onDraft={(proposal, file, selected, marker) => {
            if (!reserveModalMode || visitModalOpen || saving || !canCreate(profile) || !actionProject ||
              workspaceOwnerRef.current !== outboxOwner ||
              (reserveDraft.chantierId || (selectedProjectId === 'all' ? data.chantiers[0]?.id : selectedProjectId)) !== actionProject.id) return false;
            if (!proposal) { closePageAction(); return true; }
            if (!selected || !['dictate', 'photo'].includes(pageAction.task)) return false;
            const photo = file && !reserveDraft.photos.some(item => item.file === file)
              ? { id: createPhotoAnnotationId(), file, uri: URL.createObjectURL(file), name: file.name, kind: 'defect' as const } : undefined;
            const visit = data.visites.find(item => inProject(item) && item.id === reserveDraft.visiteId);
            const { next, skipped } = applySuggestion(reserveDraft, proposal, selected, {
              projectId: actionProject.id, companies: data.companies, lots: data.lots, assigned: actionProject.company_ids,
              buildings: suggestionBuildings(actionProject, visit),
              restricted: Boolean(getVisitLocations(visit).length),
            }, photo);
            if (photo) {
              if (next.photos.includes(photo)) recoveredPhotoUrls.current.push(photo.uri);
              else URL.revokeObjectURL(photo.uri);
            }
            const updated = marker && pageAction.task === 'photo' ? addConfirmedMarker(next, marker,
              file || pageAction.context.file || pageAction.context.photoRef, createPhotoAnnotationId()) : next;
            setReserveDraft(updated);
            setReviewNotice(skipped.length > 0 || Boolean(marker && updated === next));
            closePageAction();
            return true;
          }}
        />
      )}
      {reserveModalMode && previewMatch && (
        <ReservePreview title={previewMatch.title} reference={reserveReference(previewMatch)}
          location={[previewMatch.building, previewMatch.level, previewMatch.zone].filter(Boolean).join(' · ')}
          description={previewMatch.description} companies={reserveCompanies(previewMatch).join(', ')}
          lang={webLang} close={() => setPreviewMatchId('')} />
      )}
      {reserveModalMode && (
        <ReserveModal
          profile={profile}
          mode={reserveModalMode}
          editingId={editingReserveId ?? undefined}
          reviewNotice={reviewNotice}
          draft={reserveDraft}
          setDraft={setReserveDraft}
          data={data}
          selectedProjectId={selectedProjectId}
          saving={saving}
          recoveryNotice={reserveEditBase.current?.recovered
            ? reserveEditBase.current.recovered.payload.editFormat === 'field-delta'
              ? 'Vos modifications sont reportées sur la dernière version. Vérifiez le résultat avant d’enregistrer.'
              : 'Cet ancien brouillon contient tous les champs de la fiche. Vérifiez les valeurs proposées avant d’enregistrer.'
            : undefined}
          onClose={requestCloseReserveModal}
          onSubmit={submitReserve}
          onToggleCompany={toggleReserveCompany}
        />
      )}
      {visitModalOpen && (
        <VisitModal
          draft={visitDraft}
          setDraft={setVisitDraft}
          data={data}
          selectedProjectId={selectedProjectId}
          saving={saving}
          currentUserId={authUser?.id}
          onClose={() => setVisitModalOpen(false)}
          onSubmit={submitVisit}
          onToggleCompany={toggleVisitCompany}
        />
      )}
      </Assistance.Provider>
    </WebI18nContext.Provider>
  );
}

function Kpi({ title, value, hint, tone = 'blue' }: { title: string; value: string | number; hint: string; tone?: string }) {
  return (
    <div className={`${styles.kpi} ${styles[`tone_${tone}`] ?? ''}`}>
      <span>{title}</span>
      <strong>{value}</strong>
      <small>{hint}</small>
    </div>
  );
}

function Quick({ label, value, onClick }: { label: string; value: number; onClick: () => void }) {
  return (
    <button className={styles.quick} onClick={onClick}>
      <strong>{value}</strong>
      <span>{label}</span>
    </button>
  );
}

function canReviewReserve(row: any) {
  return row && row.kind !== 'observation' && !isReserveArchived(row) && !isReserveDeleted(row) && !isReserveClosed(row);
}

function ReserveReminder({ reserve, companies, compact }: { reserve: any; companies: any[]; compact?: boolean }) {
  if (!canReviewReserve(reserve) || reserve.status === 'verification') return null;
  const matches = companies.filter(company => reserveMatchesCompanyIdOrName(reserve, company));
  if (!matches.length) return null;
  return <PageAction task="reminder" projectId={getChantierId(reserve)} compact={compact}
    context={{ reserveId: reserve.id, companyIds: matches.map(c => c.id), choice: matches.length === 1 ? matches[0].id : undefined,
      label: reserveReference(reserve) }} />;
}

function ReservesView(props: {
  plans: any[];
  projectName: string;
  allReserves: any[];
  reserves: any[];
  photos: any[];
  profile: Profile | null;
  companies: any[];
  scopeKey: string;
  selectedReserveId: string | null;
  selectedReserve: any;
  setSelectedReserveId: (id: string) => void;
  detailRequest: { id: string; token: number } | null;
  onDetailRequestHandled: (token: number) => void;
  onOpenReserveDetail: (reserveId: string) => boolean;
  search: string;
  setSearch: (value: string) => void;
  statusFilter: string;
  setStatusFilter: (value: string) => void;
  priorityFilter: string;
  setPriorityFilter: (value: string) => void;
  companyFilter: string;
  setCompanyFilter: (value: string) => void;
  buildingFilter: string;
  setBuildingFilter: (value: string) => void;
  pinFilter: string;
  setPinFilter: (value: string) => void;
  structuredFilters: { companies: string[]; buildings: string[]; levels: string[]; zones: string[]; lots: { id: string; label: string }[] };
  listFilters: ReserveListFilters;
  setListFilters: (value: ReserveListFilters) => void;
  listSort: ReserveListSort;
  setListSort: (value: ReserveListSort) => void;
  onStatus: (id: string, status: string) => void;
  onRequestLift: (reserve: any, payload: { comment: string; file: File | null }) => Promise<void> | void;
  onAcknowledge: (reserve: any) => void;
  correctiveTasks: any[];
  pendingWorkflow: WebQueuedOperation[];
  onOpenCorrectiveTask: (task: any) => void;
  onCreateCorrectiveTask?: (reserve: any) => void;
  onSign: (reserve: any, companyName?: string) => void;
  onRejectVerification: (reserve: any) => void;
  onArchive: (reserve: any) => void;
  onDelete: (reserve: any) => Promise<void> | void;
  onRestore: (reserve: any) => Promise<void> | void;
  onPermanentDelete: (reserve: any) => Promise<void> | void;
  onComment: (reserve: any, action: 'add' | 'edit' | 'delete', content?: string, target?: Comment) => Promise<boolean>;
  commentActor: { id: string; name: string; strict: boolean };
  canComment: boolean;
  onCreate: () => void;
  onEdit: (reserve: any) => void;
  onDuplicate: (reserve: any) => Promise<void>;
  onBatchChange: (ids: string[], change: ReserveBatchChange) => Promise<void>;
  onFillDescriptions: (reserves: any[]) => Promise<void> | void;
  onTranslateReserves: (reserves: any[], language: TextLang) => Promise<void> | void;
  onGenerateReservesPdf: (reserves: any[], language: TextLang, companyFilter?: string | null, statusFilter?: string | null) => Promise<void> | void;
  onGenerateReservePdf: (reserve: any, language: TextLang) => Promise<void> | void;
  onEmailReservePdf: (reserve: any, language: TextLang) => Promise<void>;
  generatingReport: string | null;
  defaultReportLanguage: TextLang;
  onReportLanguageChange: (language: TextLang) => void;
  canUseAssistant: boolean;
  editable: boolean;
  canCreateReserve: boolean;
  canDeleteReserve: boolean;
  canPermanentlyDeleteReserve: boolean;
  canExport: boolean;
  canMovePins?: boolean;
  onLocateOnPlan?: (reserve: any) => void;
  canViewTrash: boolean;
  saving: boolean;
}) {
  const { allReserves, reserves, selectedReserve } = props;
  const { lang, t } = useWebI18n();
  const workspaceCopy = PLAN_RESERVE_WORKSPACE_COPY[lang].reserves;
  const [batchSelection, setBatchSelection] = useState<string[]>([]);
  const [batchSelectionOpen, setBatchSelectionOpen] = useState(false);
  const [batchDeadline, setBatchDeadline] = useState('');
  const [batchAction, setBatchAction] = useState<ReserveBatchChange['field']>('deadline');
  const [batchStatus, setBatchStatus] = useState('in_progress');
  const [batchCompany, setBatchCompany] = useState('');
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchError, setBatchError] = useState('');
  useEffect(() => {
    setBatchSelection([]); setBatchSelectionOpen(false); setBatchError('');
  }, [props.scopeKey]);
  const [commentText, setCommentText] = useState('');
  const [commentBusy, setCommentBusy] = useState(false);
  const [assistantLanguage, setAssistantLanguage] = useState<TextLang>('fr');
  const [pdfRequest, setPdfRequest] = useState<{ scope: string; individualId?: string } | null>(null);
  const [assistantScope, setAssistantScope] = useState<'view' | 'project' | 'selected' | 'batch'>('view');
  const [showAdvancedFilters, setShowAdvancedFilters] = useState(false);
  const [assistantVisible, setAssistantVisible] = useState(false);
  const [photoLightboxIndex, setPhotoLightboxIndex] = useState<number | null>(null);
  const [photoCopyFeedback, setPhotoCopyFeedback] = useState<'idle' | 'copied' | 'error'>('idle');
  const photoCopyFeedbackTimeoutRef = useRef<number | null>(null);
  const [liftRequestReserve, setLiftRequestReserve] = useState<any | null>(null);
  const [liftRequestComment, setLiftRequestComment] = useState('');
  const [liftRequestFile, setLiftRequestFile] = useState<File | null>(null);
  const [liftRequestBusy, setLiftRequestBusy] = useState(false);
  const reserveNavigatorScopeKey = [
    props.scopeKey,
    props.statusFilter,
    props.priorityFilter,
    props.companyFilter,
    props.buildingFilter,
    props.pinFilter,
    ...Object.values(props.listFilters),
    props.listSort,
    props.search,
  ].join('\u0000');
  const [reserveNavigatorState, setReserveNavigatorState] = useState(() => createReserveNavigatorState(reserveNavigatorScopeKey));
  const reserveListScrollTopRef = useRef(0);
  const reserveListFocusIdRef = useRef<string | null>(null);
  const reserveShouldRestoreListRef = useRef(false);
  const reserveHistoryEntryRef = useRef(false);
  const reserveDetailHistoryIdRef = useRef<string | null>(null);
  const reserveDetailHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const syncedReserveNavigatorState = syncReserveNavigatorScope(
    reserveNavigatorState,
    reserveNavigatorScopeKey,
  );
  const effectiveReserveNavigatorState = reserveDetailHistoryIdRef.current
    ? showReserveNavigatorDetail(syncedReserveNavigatorState)
    : syncedReserveNavigatorState;
  const isTrashView = props.statusFilter === 'deleted';
  const currentReserves = useMemo(() => allReserves.filter(reserve => (
    !isReserveArchived(reserve)
    && !isReserveDeleted(reserve)
  )), [allReserves]);
  const activeReserves = useMemo(
    () => currentReserves.filter(reserve => !isReserveClosed(reserve)),
    [currentReserves],
  );
  const explicitlySelectedReserve = props.selectedReserveId
    ? allReserves.find(reserve => reserve.id === props.selectedReserveId) ?? null
    : null;
  const setReserveDetailOpen = useCallback((open: boolean) => {
    setReserveNavigatorState(state => open
      ? showReserveNavigatorDetail(state)
      : showReserveNavigatorList(state));
  }, []);
  const reserveWorkspace = useResponsiveWorkspaceNavigation({
    hasDetail: Boolean(explicitlySelectedReserve),
    detailOpen: effectiveReserveNavigatorState.view === 'detail',
    onDetailOpenChange: setReserveDetailOpen,
  });
  const {
    isCompact: isCompactReserveView,
    detailOpen: reserveDetailOpen,
    openDetail: openReserveDetail,
    closeDetail: closeReserveDetail,
  } = reserveWorkspace;
  const mobileDetailReserve = reserveDetailOpen ? explicitlySelectedReserve : null;
  const showMobileReserveDetail = isCompactReserveView && !!mobileDetailReserve;
  const detailReserve = showMobileReserveDetail ? mobileDetailReserve : selectedReserve;
  const canCommentOnDetail = !isTrashView && props.canComment &&
    (props.commentActor.strict || !webPlanWriteScope(detailReserve?.organization_id));
  const correctiveTask = detailReserve && (
    props.correctiveTasks.find(task => task.id === detailReserve.linked_task_id) ??
    props.correctiveTasks.find(task => task.reserve_id === detailReserve.id)
  );
  const reserveActionPending = props.pendingWorkflow.some(row => row.payload.reserveId === detailReserve?.id);
  const correctiveTaskPending = props.pendingWorkflow.some(row =>
    row.payload.reserveId === detailReserve?.id && row.payload.action === 'corrective_task',
  );
  const reserveNavigatorModel = useMemo(
    () => buildReserveNavigatorModel(reserves, effectiveReserveNavigatorState, props.selectedReserveId),
    [effectiveReserveNavigatorState, props.selectedReserveId, reserves],
  );
  const visibleReserveRows = isCompactReserveView
    ? reserveNavigatorModel.visibleRows
    : reserves;
  const hiddenReserveRowCount = isCompactReserveView ? reserveNavigatorModel.hiddenCount : 0;
  const selectedAssistantReserves = selectedReserve ? [selectedReserve] : [];
  const checkedReserves = useMemo(() => selectedReserveRows(
    reserves.filter(row => !isReserveArchived(row) && !isReserveDeleted(row)), batchSelection,
  ), [reserves, batchSelection]);
  const assistantTargets = assistantScope === 'batch' ? checkedReserves :
    assistantScope === 'project'
      ? activeReserves
      : assistantScope === 'selected'
        ? selectedAssistantReserves
        : reserves;
  const assistantMissingDescriptionReserves = assistantTargets.filter(reserve => reserve.title?.trim() && isReserveDescriptionMissing(reserve.description));
  const assistantMissingDescriptionCount = assistantMissingDescriptionReserves.length;
  const assistantTranslationCandidates = assistantTargets.filter(reserve => (
    reserve.title?.trim() ||
    (!isReserveDescriptionMissing(reserve.description) && `${reserve.description ?? ''}`.trim()) ||
    (reserve.comments ?? []).some((comment: any) => comment?.content?.trim())
  ));
  const selectedAssistantLanguage = TEXT_LANG_OPTIONS.find(option => option.value === assistantLanguage) ?? TEXT_LANG_OPTIONS[0];
  const assistantScopeOptions = [
    { key: 'batch', label: 'Réserves cochées', hint: 'Sélection multiple', count: checkedReserves.length },
    { key: 'view', label: 'Vue actuelle', hint: 'Filtres visibles', count: reserves.length },
    { key: 'project', label: 'Tout le chantier', hint: 'Réserves actives', count: activeReserves.length },
    { key: 'selected', label: 'Réserve ouverte', hint: selectedReserve?.id ?? 'Aucune réserve', count: selectedReserve ? 1 : 0 },
  ] as const;
  const advancedFilterActive =
    props.priorityFilter !== 'all' ||
    props.companyFilter !== 'all' ||
    props.buildingFilter !== 'all' ||
    props.pinFilter !== 'all' || Object.values(props.listFilters).some(value => value !== 'all');

  useEffect(() => {
    reserveListScrollTopRef.current = 0;
    reserveListFocusIdRef.current = null;
    reserveShouldRestoreListRef.current = false;
    setReserveNavigatorState(state => {
      const synced = syncReserveNavigatorScope(state, reserveNavigatorScopeKey);
      return reserveDetailHistoryIdRef.current ? showReserveNavigatorDetail(synced) : synced;
    });
  }, [reserveNavigatorScopeKey]);
  const photoTarget = webPhotoTarget(props.profile, detailReserve);
  const selectedPhotos = reservePhotoItems(detailReserve, props.photos, undefined, !!photoTarget);
  const selectedLocalOnlyPhotos = localOnlyPhotoCount(detailReserve, props.photos);
  const lightboxPhoto = photoLightboxIndex !== null ? selectedPhotos[photoLightboxIndex] : null;
  const lightboxPhotoMedia = usePrivateMediaAccess(photoTarget ? '' : lightboxPhoto?.uri, {
    enabled: !photoTarget && Boolean(lightboxPhoto),
    priority: 'critical',
  });
  // A refresh of the same view keeps manual choices. An explicit change of
  // source (notably a different batch) starts a separate report.
  const pdfContext = JSON.stringify([props.profile?.id, reserveNavigatorScopeKey, batchSelectionOpen ? batchSelection : null]);
  const individualId = pdfRequest?.individualId;
  const reportRows = useMemo(() => {
    if (individualId) return allReserves.filter(row => row.id === individualId && !isReserveDeleted(row));
    return batchSelectionOpen ? checkedReserves : reserves;
  }, [allReserves, batchSelectionOpen, checkedReserves, individualId, reserves]);
  const pdfBusy = Boolean(props.generatingReport);
  const detailReserveCompanies = detailReserve ? reserveCompanies(detailReserve) : [];
  const detailReserveSignatures = detailReserve ? reserveCompanySignatures(detailReserve) : {};
  const detailReserveAckAt = detailReserve?.enterprise_acknowledged_at ?? detailReserve?.enterpriseAcknowledgedAt ?? null;
  const detailReserveIsMultiCompany = detailReserveCompanies.length > 1;
  const detailReserveHasGlobalSignature = Boolean(detailReserve?.enterprise_signature ?? detailReserve?.enterpriseSignature);
  const detailReserveAllCompaniesSigned = detailReserveIsMultiCompany
    ? detailReserveCompanies.every(company => Boolean(detailReserveSignatures[company]?.signature))
    : detailReserveHasGlobalSignature;
  const canEditReserveWorkflow = props.editable;
  const canUseSubcontractorWorkflow = isSubcontractor(props.profile);
  const canUseReserveWorkflow = canEditReserveWorkflow || canUseSubcontractorWorkflow;
  const canSignCompany = (companyName?: string) => canSignReserveCompany(props.profile, props.companies, companyName);
  const reserveFilterOptions = useMemo(
    () => RESERVE_FILTER_OPTIONS.filter(option => option.key !== 'deleted' || props.canViewTrash),
    [props.canViewTrash],
  );
  const filterCounts = useMemo(() => reserveFilterOptions.reduce<Record<string, number>>((acc, option) => {
    acc[option.key] =
      option.key === 'all'
        ? currentReserves.length
        : option.key === 'archived'
          ? allReserves.filter(isReserveArchived).length
          : option.key === 'deleted'
            ? allReserves.filter(isReserveDeleted).length
          : option.key === 'overdue'
            ? currentReserves.filter(isReserveOverdue).length
            : option.key === 'due_soon'
              ? currentReserves.filter(reserve => isReserveDueSoon(reserve)).length
              : option.key === 'ack_missing'
                ? currentReserves.filter(needsEnterpriseAck).length
                : option.key === 'ack_received'
                  ? currentReserves.filter(hasEnterpriseAck).length
                  : currentReserves.filter(reserve => reserve.status === option.key).length;
    return acc;
  }, {}), [allReserves, currentReserves, reserveFilterOptions]);
  const quickStatusKeys = new Set(['all', 'open', 'in_progress', 'waiting']);
  const quickStatusOptions = reserveFilterOptions.filter(option => quickStatusKeys.has(option.key));
  const advancedStatusOptions = reserveFilterOptions.filter(option => !quickStatusKeys.has(option.key));
  const advancedFilterCount = [
    props.priorityFilter,
    props.companyFilter,
    props.buildingFilter,
    props.pinFilter,
    ...Object.values(props.listFilters),
  ].filter(value => value !== 'all').length + (quickStatusKeys.has(props.statusFilter) ? 0 : 1);
  const workspaceSummary = useMemo(
    () => buildReserveWorkspaceSummary(allReserves, reserves),
    [allReserves, reserves],
  );

  useEffect(() => {
    if (advancedFilterActive || !quickStatusKeys.has(props.statusFilter)) {
      setShowAdvancedFilters(true);
    }
  }, [advancedFilterActive, props.statusFilter]);

  function reserveScrollOwner(source?: HTMLElement | null) {
    if (typeof document === 'undefined') return null;
    return (source?.closest("[data-operational-mobile='true']")
      ?? document.querySelector("[data-operational-mobile='true']")) as HTMLElement | null;
  }

  function reserveDetailUrl(reserveId: string | null) {
    const url = new URL(window.location.href);
    if (reserveId) url.searchParams.set('reserve', reserveId);
    else url.searchParams.delete('reserve');
    return `${url.pathname}${url.search}${url.hash}`;
  }

  function pushReserveDetailHistory(reserveId: string) {
    if (typeof window === 'undefined') return;
    const currentState = window.history.state ?? {};
    if (currentState[WEB_RESERVE_HISTORY_STATE]) {
      window.history.replaceState(
        { ...currentState, [WEB_RESERVE_HISTORY_STATE]: true, reserveId },
        '',
        reserveDetailUrl(reserveId),
      );
    } else {
      window.history.pushState(
        { ...currentState, [WEB_RESERVE_HISTORY_STATE]: true, reserveId },
        '',
        reserveDetailUrl(reserveId),
      );
    }
    reserveHistoryEntryRef.current = true;
    reserveDetailHistoryIdRef.current = null;
  }

  function closeReserveDetailAndRestore() {
    reserveShouldRestoreListRef.current = true;
    closeReserveDetail();
    setCommentText('');
    setPhotoLightboxIndex(null);
  }

  useEffect(() => {
    if (reserveDetailOpen && !explicitlySelectedReserve) {
      closeReserveDetailAndRestore();
    }
  }, [closeReserveDetail, explicitlySelectedReserve, reserveDetailOpen]);

  useEffect(() => {
    const request = props.detailRequest;
    if (!request || !explicitlySelectedReserve || String(explicitlySelectedReserve.id) !== String(request.id)) return;
    if (!isCompactReserveView) {
      props.onDetailRequestHandled(request.token);
      return;
    }
    reserveListScrollTopRef.current = 0;
    reserveListFocusIdRef.current = null;
    reserveShouldRestoreListRef.current = true;
    reserveDetailHistoryIdRef.current = request.id;
    openReserveDetail();
    setCommentText('');
    props.onDetailRequestHandled(request.token);
  }, [explicitlySelectedReserve, isCompactReserveView, openReserveDetail, props.detailRequest, props.onDetailRequestHandled]);

  useEffect(() => {
    if (!isCompactReserveView || !reserveDetailOpen || !detailReserve?.id || reserveHistoryEntryRef.current) return;
    if (reserveDetailHistoryIdRef.current !== String(detailReserve.id)) return;
    pushReserveDetailHistory(String(detailReserve.id));
  }, [detailReserve?.id, isCompactReserveView, reserveDetailOpen]);

  useEffect(() => {
    if (!reserveHistoryEntryRef.current || !reserveDetailOpen || !detailReserve?.id) return;
    if (reserveDetailHistoryIdRef.current === String(detailReserve.id)) {
      reserveDetailHistoryIdRef.current = null;
    }
  }, [detailReserve?.id, reserveDetailOpen]);

  useEffect(() => {
    if (!isCompactReserveView || !reserveDetailOpen) return;
    const scrollOwner = reserveScrollOwner();
    if (scrollOwner) scrollOwner.scrollTop = 0;
    const frame = window.requestAnimationFrame(() => reserveDetailHeadingRef.current?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frame);
  }, [isCompactReserveView, reserveDetailOpen, detailReserve?.id]);

  useEffect(() => {
    if (!isCompactReserveView || reserveDetailOpen || !reserveShouldRestoreListRef.current) return;
    reserveShouldRestoreListRef.current = false;
    const frame = window.requestAnimationFrame(() => {
      const scrollOwner = reserveScrollOwner();
      if (scrollOwner) scrollOwner.scrollTop = reserveListScrollTopRef.current;
      const selectedId = reserveListFocusIdRef.current;
      const selectedRow = selectedId
        ? document.querySelector(`[data-reserve-id="${CSS.escape(selectedId)}"]`) as HTMLElement | null
        : null;
      const fallback = document.querySelector('[data-prw-reserve-sticky] input') as HTMLElement | null;
      (selectedRow ?? fallback)?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isCompactReserveView, reserveDetailOpen, visibleReserveRows]);

  useEffect(() => {
    if (!isCompactReserveView) return;
    function onPopState(event: PopStateEvent) {
      const state = event.state ?? {};
      const reserveId = state[WEB_RESERVE_HISTORY_STATE] ? String(state.reserveId ?? '') : '';
      if (reserveId) {
        const target = allReserves.find(reserve => String(reserve.id) === reserveId);
        if (!target) {
          if (props.onOpenReserveDetail(reserveId)) return;
          const nextState = { ...state };
          delete nextState[WEB_RESERVE_HISTORY_STATE];
          delete nextState.reserveId;
          window.history.replaceState(nextState, '', reserveDetailUrl(null));
          reserveHistoryEntryRef.current = false;
          reserveDetailHistoryIdRef.current = null;
          closeReserveDetailAndRestore();
          return;
        }
        props.setSelectedReserveId(reserveId);
        reserveHistoryEntryRef.current = true;
        reserveDetailHistoryIdRef.current = reserveId;
        reserveListScrollTopRef.current = 0;
        reserveListFocusIdRef.current = null;
        reserveShouldRestoreListRef.current = true;
        openReserveDetail();
        return;
      }
      if (!reserveHistoryEntryRef.current && !reserveDetailOpen) return;
      reserveHistoryEntryRef.current = false;
      reserveDetailHistoryIdRef.current = null;
      closeReserveDetailAndRestore();
    }
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [allReserves, closeReserveDetail, isCompactReserveView, openReserveDetail, props.onOpenReserveDetail, reserveDetailOpen]);

  useEffect(() => {
    if (
      !isCompactReserveView
      || reserveDetailOpen
      || !explicitlySelectedReserve
      || typeof window === 'undefined'
    ) return;
    const state = window.history.state ?? {};
    const reserveId = state[WEB_RESERVE_HISTORY_STATE] ? String(state.reserveId ?? '') : '';
    if (!reserveId || reserveId !== String(explicitlySelectedReserve.id)) return;
    reserveHistoryEntryRef.current = true;
    reserveDetailHistoryIdRef.current = reserveId;
    reserveListScrollTopRef.current = 0;
    reserveListFocusIdRef.current = null;
    reserveShouldRestoreListRef.current = true;
    openReserveDetail();
  }, [explicitlySelectedReserve, isCompactReserveView, openReserveDetail, reserveDetailOpen]);

  useEffect(() => {
    if (reserveDetailOpen || !reserveHistoryEntryRef.current || reserveDetailHistoryIdRef.current) return;
    const ownsCurrentHistoryEntry = typeof window !== 'undefined'
      && Boolean(window.history.state?.[WEB_RESERVE_HISTORY_STATE]);
    reserveHistoryEntryRef.current = false;
    reserveDetailHistoryIdRef.current = null;
    if (ownsCurrentHistoryEntry) window.history.back();
  }, [reserveDetailOpen, reserveNavigatorScopeKey]);

  useEffect(() => {
    setPhotoLightboxIndex(null);
  }, [detailReserve?.id]);

  useEffect(() => {
    setPhotoCopyFeedback('idle');
  }, [lightboxPhoto?.uri]);

  useEffect(() => () => {
    if (photoCopyFeedbackTimeoutRef.current !== null) {
      window.clearTimeout(photoCopyFeedbackTimeoutRef.current);
    }
  }, []);

  useEffect(() => {
    if (photoLightboxIndex === null) return;
    if (photoLightboxIndex >= selectedPhotos.length) {
      setPhotoLightboxIndex(selectedPhotos.length ? selectedPhotos.length - 1 : null);
    }
  }, [photoLightboxIndex, selectedPhotos.length]);

  useEffect(() => {
    if (photoLightboxIndex === null) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        setPhotoLightboxIndex(null);
      }
      if (selectedPhotos.length > 1 && event.key === 'ArrowLeft') {
        setPhotoLightboxIndex(index => index === null ? index : (index - 1 + selectedPhotos.length) % selectedPhotos.length);
      }
      if (selectedPhotos.length > 1 && event.key === 'ArrowRight') {
        setPhotoLightboxIndex(index => index === null ? index : (index + 1) % selectedPhotos.length);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [photoLightboxIndex, selectedPhotos.length]);

  function openReserveFromList(reserve: any, event: MouseEvent<HTMLButtonElement>) {
    props.setSelectedReserveId(reserve.id);
    if (isCompactReserveView) {
      const scrollOwner = reserveScrollOwner(event.currentTarget);
      reserveListScrollTopRef.current = scrollOwner?.scrollTop ?? 0;
      reserveListFocusIdRef.current = String(reserve.id);
      reserveShouldRestoreListRef.current = true;
      reserveDetailHistoryIdRef.current = String(reserve.id);
      openReserveDetail();
      setCommentText('');
    }
  }

  function handleReserveDetailBack() {
    if (
      typeof window !== 'undefined'
      && reserveHistoryEntryRef.current
      && window.history.state?.[WEB_RESERVE_HISTORY_STATE]
    ) {
      reserveHistoryEntryRef.current = false;
      reserveDetailHistoryIdRef.current = null;
      window.history.back();
      return;
    }
    reserveHistoryEntryRef.current = false;
    reserveDetailHistoryIdRef.current = null;
    closeReserveDetailAndRestore();
  }

  function moveLightboxPhoto(direction: -1 | 1) {
    if (selectedPhotos.length <= 1) return;
    setPhotoLightboxIndex(index => index === null ? index : (index + direction + selectedPhotos.length) % selectedPhotos.length);
  }

  function showPhotoCopyFeedback(state: 'copied' | 'error') {
    if (photoCopyFeedbackTimeoutRef.current !== null) {
      window.clearTimeout(photoCopyFeedbackTimeoutRef.current);
    }
    setPhotoCopyFeedback(state);
    photoCopyFeedbackTimeoutRef.current = window.setTimeout(() => {
      setPhotoCopyFeedback('idle');
      photoCopyFeedbackTimeoutRef.current = null;
    }, 2200);
  }

  async function copyLightboxPhotoLink() {
    if (!lightboxPhotoMedia.url || typeof navigator === 'undefined' || !navigator.clipboard) {
      showPhotoCopyFeedback('error');
      return;
    }
    try {
      await navigator.clipboard.writeText(lightboxPhotoMedia.url);
      showPhotoCopyFeedback('copied');
    } catch {
      showPhotoCopyFeedback('error');
    }
  }

  function openLiftRequest(reserve: any) {
    setLiftRequestReserve(reserve);
    setLiftRequestComment('');
    setLiftRequestFile(null);
  }

  function closeLiftRequest() {
    if (liftRequestBusy || props.saving) return;
    setLiftRequestReserve(null);
    setLiftRequestComment('');
    setLiftRequestFile(null);
  }

  async function submitLiftRequest(event: React.FormEvent) {
    event.preventDefault();
    if (!liftRequestReserve || liftRequestBusy) return;
    setLiftRequestBusy(true);
    try {
      await props.onRequestLift(liftRequestReserve, {
        comment: liftRequestComment,
        file: liftRequestFile,
      });
      setLiftRequestReserve(null);
      setLiftRequestComment('');
      setLiftRequestFile(null);
    } catch {
      // L'erreur est affichee par le parent.
    } finally {
      setLiftRequestBusy(false);
    }
  }

  return (
    <div className={`${styles.reservesLayout} ${workspaceStyles.reserveRoot} ${showMobileReserveDetail ? styles.reservesLayoutMobileDetail : ''}`} data-testid="web-reserves-workspace">
      <WorkspacePageHeader
        eyebrow={t('reserves.followUp')}
        title={isTrashView ? (lang === 'en' ? 'Trash' : lang === 'es' ? 'Papelera' : 'Corbeille') : t('reserves.title')}
        description={workspaceCopy.description}
        metrics={[
          { label: workspaceCopy.visible, value: workspaceSummary.visible },
          { label: workspaceCopy.active, value: workspaceSummary.active, tone: 'blue' },
          { label: workspaceCopy.overdue, value: workspaceSummary.overdue, tone: 'danger' },
          { label: workspaceCopy.verification, value: workspaceSummary.verification, tone: 'orange' },
        ]}
        actions={(
          <>
            {props.canExport && (
              <button
                type="button"
                onClick={() => setPdfRequest({ scope: pdfContext })}
                disabled={pdfBusy || isTrashView || (batchSelectionOpen ? !checkedReserves.length : !reserves.length)}
              >
                <WorkspaceIcon name="document" size={17} />
                {workspaceCopy.export}
              </button>
            )}
            {!isTrashView && activeReserves.length > 0 && <PageAction task="duplicates" compact />}
            {!isTrashView && props.canUseAssistant && activeReserves.length > 0 && (
              <button type="button" onClick={() => { setAssistantScope(checkedReserves.length ? 'batch' : 'view'); setAssistantVisible(true); }}>
                <WorkspaceIcon name="assistant" size={17} />
                {workspaceCopy.assistant}
                {assistantMissingDescriptionCount > 0 ? ` (${assistantMissingDescriptionCount > 9 ? '9+' : assistantMissingDescriptionCount})` : ''}
              </button>
            )}
            {props.canCreateReserve && (
              <button type="button" data-primary="true" onClick={props.onCreate}>
                <WorkspaceIcon name="plus" size={17} />
                {workspaceCopy.create}
              </button>
            )}
          </>
        )}
        compactDetail={showMobileReserveDetail}
      />
      {!showMobileReserveDetail && (
      <section className={`${styles.panel} ${styles.reservesListPanel}`} data-prw-panel data-prw-reserve-list>
        <div className={styles.reserveRailStickyWeb} data-prw-reserve-sticky>
          <WorkspaceSearch
            value={props.search}
            placeholder={t('reserves.searchPlaceholder')}
            clearLabel={t('common.clearSearch')}
            onChange={props.setSearch}
          />
          <div className={styles.reserveCompactToolbar} data-prw-reserve-toolbar>
          <div className={styles.reserveFilterRail} data-prw-filter-rail role="group" aria-label="Filtrer les réserves par statut">
            {quickStatusOptions.map(option => {
              const active = props.statusFilter === option.key;
              return (
                <button
                  key={option.key}
                  type="button"
                  className={active ? styles.reserveFilterChipActive : ''}
                  data-active={active}
                  aria-pressed={active}
                  onClick={() => props.setStatusFilter(option.key)}
                >
                  <span>{option.label}</span>
                  <em>{filterCounts[option.key] ?? 0}</em>
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className={`${styles.reserveFilterToggle} ${showAdvancedFilters ? styles.reserveFilterToggleActive : ''}`}
            data-prw-filter-toggle
            aria-expanded={showAdvancedFilters}
            aria-controls="reserve-advanced-filters"
            onClick={() => setShowAdvancedFilters(value => !value)}
          >
            <WorkspaceIcon name="filter" size={16} />
            Filtres
            {advancedFilterCount > 0 && <em>{advancedFilterCount}</em>}
          </button>
          </div>
        </div>
        {showAdvancedFilters && (
          <div id="reserve-advanced-filters" className={styles.reserveAdvancedPanel} data-prw-advanced>
            <div className={styles.reserveAdvancedStatusGrid} data-prw-advanced-status role="group" aria-label="Statuts supplémentaires">
              {advancedStatusOptions.map(option => {
                const active = props.statusFilter === option.key;
                return (
                  <button
                    key={option.key}
                    type="button"
                    className={active ? styles.reserveFilterChipActive : ''}
                    data-active={active}
                    aria-pressed={active}
                    onClick={() => props.setStatusFilter(option.key)}
                  >
                    <span>{option.label}</span>
                    <em>{filterCounts[option.key] ?? 0}</em>
                  </button>
                );
              })}
            </div>
            <div className={styles.reserveAdvancedFiltersWeb} data-prw-advanced-controls>
              <select value={props.priorityFilter} onChange={event => props.setPriorityFilter(event.target.value)} aria-label="Filtrer par priorité">
                <option value="all">Toutes priorités</option>
                {Object.entries(PRIORITY_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
              <select value={props.companyFilter} onChange={event => props.setCompanyFilter(event.target.value)} aria-label="Filtrer par entreprise">
                <option value="all">Toutes entreprises</option>
                {props.structuredFilters.companies.map(company => <option key={company} value={company}>{company}</option>)}
              </select>
              <select value={props.buildingFilter} onChange={event => props.setBuildingFilter(event.target.value)} aria-label="Filtrer par bâtiment">
                <option value="all">Tous bâtiments</option>
                {props.structuredFilters.buildings.map(building => <option key={building} value={building}>{building}</option>)}
              </select>
              <select value={props.pinFilter} onChange={event => props.setPinFilter(event.target.value)} aria-label="Filtrer par épingle">
                <option value="all">Toutes localisations</option>
                <option value="pinned">Épinglées</option>
                <option value="unpinned">Non épinglées</option>
              </select>
              <select value={props.listFilters.level} onChange={event => props.setListFilters({ ...props.listFilters, level: event.target.value })} aria-label="Filtrer par niveau">
                <option value="all">Tous niveaux</option>
                {props.structuredFilters.levels.map(level => <option key={level} value={level}>{level}</option>)}
              </select>
              <select value={props.listFilters.zone} onChange={event => props.setListFilters({ ...props.listFilters, zone: event.target.value })} aria-label="Filtrer par zone">
                <option value="all">Toutes zones</option>
                {props.structuredFilters.zones.map(zone => <option key={zone} value={zone}>{zone}</option>)}
              </select>
              <select value={props.listFilters.kind} onChange={event => props.setListFilters({ ...props.listFilters, kind: event.target.value })} aria-label="Filtrer par type">
                <option value="all">Tous types</option><option value="reserve">Réserves</option><option value="observation">Observations</option>
              </select>
              <select value={props.listFilters.lot} onChange={event => props.setListFilters({ ...props.listFilters, lot: event.target.value })} aria-label="Filtrer par lot">
                <option value="all">Tous lots</option>
                {props.structuredFilters.lots.map(lot => <option key={lot.id} value={lot.id}>{lot.label}</option>)}
              </select>
              {(advancedFilterActive || props.statusFilter !== 'all') && (
                <button
                  type="button"
                  onClick={() => {
                    props.setStatusFilter('all');
                    props.setPriorityFilter('all');
                    props.setCompanyFilter('all');
                    props.setBuildingFilter('all');
                    props.setPinFilter('all');
                    props.setListFilters(DEFAULT_RESERVE_LIST_FILTERS);
                  }}
                >
                  Réinitialiser
                </button>
              )}
            </div>
          </div>
        )}
        <label className={styles.reserveSortControl}>Trier les réserves
          <select value={props.listSort} onChange={event => props.setListSort(event.target.value as ReserveListSort)}>
            <option value="date_desc">Plus récente</option><option value="date_asc">Plus ancienne</option>
            <option value="priority">Priorité (critique d’abord)</option><option value="deadline">Échéance (plus proche)</option><option value="status">Statut</option>
          </select>
        </label>
        {(props.editable || props.canExport) && !isTrashView && (
          <div className={styles.reserveBatch}>
            <button type="button" disabled={batchBusy} aria-expanded={batchSelectionOpen}
              onClick={() => { setBatchSelectionOpen(open => !open); setBatchSelection([]); setBatchError(''); }}>
              {props.editable ? 'Modifier plusieurs réserves' : 'Sélectionner des réserves'}
            </button>
            {batchSelectionOpen && <>
              <div className={styles.reserveSelectionActions}>
                <span role="status">{checkedReserves.length} réserve(s) sélectionnée(s)</span>
                <button type="button" disabled={batchBusy} onClick={() => setBatchSelection(
                  reserves.filter(row => !isReserveArchived(row) && !isReserveDeleted(row)).map(row => String(row.id)),
                )}>Tout sélectionner dans cette liste</button>
                {props.canExport && <button type="button" disabled={!checkedReserves.length || pdfBusy} onClick={() => setPdfRequest({ scope: pdfContext })}>PDF de la sélection</button>}
                {props.canUseAssistant && <button type="button" disabled={!checkedReserves.length || props.saving} onClick={() => { setAssistantScope('batch'); setAssistantVisible(true); }}>Assistant sur la sélection</button>}
              </div>
            {props.editable && <form onSubmit={async event => {
              event.preventDefault();
              if (!checkedReserves.length || batchBusy) return;
              setBatchBusy(true); setBatchError('');
              try {
                await props.onBatchChange(checkedReserves.map(row => String(row.id)), { field: batchAction, value: batchAction === 'deadline' ? batchDeadline : batchAction === 'status' ? batchStatus : batchCompany });
                setBatchSelection([]); setBatchSelectionOpen(false);
              } catch (cause) {
                setBatchError(cause instanceof Error ? cause.message : 'Modification impossible.');
              } finally { setBatchBusy(false); }
            }}>
              <label>Action groupée<select value={batchAction} disabled={batchBusy}
                onChange={event => setBatchAction(event.target.value as ReserveBatchChange['field'])}>
                <option value="deadline">Échéance</option><option value="status">Statut</option><option value="company">Entreprise</option>
              </select></label>
              {batchAction === 'deadline' && <label>Nouvelle échéance<input type="date" required value={batchDeadline} disabled={batchBusy}
                onChange={event => setBatchDeadline(event.target.value)} /></label>}
              {batchAction === 'status' && <label>Nouveau statut<select value={batchStatus} disabled={batchBusy}
                onChange={event => setBatchStatus(event.target.value)}>
                {Object.entries(STATUS_LABELS).map(([status, label]) => <option key={status} value={status}>{label}</option>)}
              </select></label>}
              {batchAction === 'company' && <label>Nouvelle entreprise<select required value={batchCompany} disabled={batchBusy}
                onChange={event => setBatchCompany(event.target.value)}>
                <option value="">Choisir une entreprise</option>
                {props.companies.map(company => <option key={company.id} value={company.name}>{company.name}</option>)}
              </select></label>}
              <button type="submit" disabled={batchBusy || !checkedReserves.length}>{batchBusy ? 'Enregistrement…' : 'Appliquer aux réserves sélectionnées'}</button>
              {batchError && <p role="alert">{batchError}</p>}
            </form>}
            </>}
          </div>
        )}
        <div className={styles.reserveListMeta} data-prw-list-meta>
          <span role="status" aria-live="polite">
            {visibleReserveRows.length} affichée{visibleReserveRows.length > 1 ? 's' : ''} sur {reserves.length}
          </span>
          <span>{isTrashView ? 'éléments récupérables' : `${currentReserves.length} non archivée${currentReserves.length > 1 ? 's' : ''}`}</span>
        </div>
        <div className={styles.reserveList} data-prw-reserve-rows>
          {visibleReserveRows.map(reserve => {
            const selectedRowId = isCompactReserveView ? props.selectedReserveId : selectedReserve?.id;
            const isSelected = selectedRowId != null && String(selectedRowId) === String(reserve.id);
            return (
              <div key={reserve.id} className={styles.reserveSelectableRow}>
              {batchSelectionOpen && (props.editable || props.canExport) && !isTrashView && !isReserveArchived(reserve) && <label className={styles.reserveSelection}>
                <input type="checkbox" aria-label={'Sélectionner la réserve ' + reserve.id} disabled={batchBusy}
                  checked={batchSelection.includes(String(reserve.id))} onChange={event => {
                    const checked = event.currentTarget.checked;
                    setBatchSelection(ids => checked ? [...ids, String(reserve.id)] : ids.filter(id => id !== String(reserve.id)));
                  }} />
              </label>}
              <button
                className={`${styles.reserveRow} ${isSelected ? styles.reserveRowActive : ''}`}
                data-prw-reserve-row
                data-reserve-id={String(reserve.id)}
                data-selected={isSelected}
                aria-current={isSelected ? 'true' : undefined}
                onClick={event => openReserveFromList(reserve, event)}
              >
              <div>
                <span className={`${styles.dot} ${styles[`priority_${reserve.priority}`] ?? ''}`} aria-hidden="true" />
                <span className={styles.srOnly}>Priorité {PRIORITY_LABELS[reserve.priority] ?? reserve.priority ?? 'non définie'}</span>
                <strong>{reserveReference(reserve)}</strong>
              </div>
              <div>
                <strong>{reserve.title}</strong>
                <small>{[reserve.building, reserve.level, reserve.zone].filter(Boolean).join(' · ') || 'Sans localisation'}</small>
                <span>{reserveCompanies(reserve).join(', ') || 'Sans entreprise'}</span>
              </div>
              <em className={isReserveOverdue(reserve) ? styles.reserveStatusOverdue : ''}>
                {isReserveDeleted(reserve) ? 'Corbeille' : isReserveArchived(reserve) ? 'Archivée' : isReserveOverdue(reserve) ? 'En retard' : STATUS_LABELS[reserve.status] ?? reserve.status}
              </em>
              </button>
              </div>
            );
          })}
          {hiddenReserveRowCount > 0 && (
            <button
              type="button"
              className={styles.reserveLoadMore}
              onClick={() => setReserveNavigatorState(showNextReserveBatch)}
            >
              <strong>Afficher {reserveNavigatorModel.nextBatchCount} réserves de plus</strong>
              <span>{reserveNavigatorModel.visibleCount} sur {reserveNavigatorModel.totalCount}</span>
            </button>
          )}
          {!reserves.length && (
            <p className={styles.empty}>
              {isTrashView ? t('empty.trashEmpty') : t('empty.noReservesFilter')}
              {!isTrashView && (props.search || props.statusFilter !== 'all' || advancedFilterActive) ? (
                <>
                  {' '}
                  <button
                    type="button"
                    className={styles.linkButton}
                    onClick={() => {
                      props.setSearch('');
                      props.setStatusFilter('all');
                      props.setPriorityFilter('all');
                      props.setCompanyFilter('all');
                      props.setBuildingFilter('all');
                      props.setPinFilter('all');
                      props.setListFilters(DEFAULT_RESERVE_LIST_FILTERS);
                    }}
                  >
                    Réinitialiser les filtres
                  </button>
                </>
              ) : null}
            </p>
          )}
        </div>
      </section>
      )}

      {liftRequestReserve && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          onMouseDown={closeLiftRequest}
        >
          <form className={`${styles.modalPanel} ${styles.reserveLiftModalWeb}`} onMouseDown={event => event.stopPropagation()} onSubmit={submitLiftRequest}>
            <div className={styles.modalHeader}>
              <div>
                <p className={styles.eyebrow}>Demande de levée</p>
                <h2>{liftRequestReserve.id}</h2>
                <span>{props.commentActor.strict ? 'Demande sans photo. Commentaire facultatif.' : 'Commentaire et photo facultatifs.'}</span>
              </div>
              <button type="button" onClick={closeLiftRequest} disabled={liftRequestBusy || props.saving}>Fermer</button>
            </div>
            <div className={styles.reserveLiftModalBodyWeb}>
              <label>
                <span>Commentaire facultatif</span>
                <textarea
                  value={liftRequestComment}
                  onChange={event => setLiftRequestComment(event.target.value)}
                  placeholder="Expliquer ce qui a été repris..."
                  disabled={liftRequestBusy || props.saving}
                />
              </label>
              {!props.commentActor.strict && <label>
                <span>Photo facultative</span>
                <input
                  type="file"
                  accept="image/*"
                  disabled={liftRequestBusy || props.saving}
                  onChange={event => setLiftRequestFile(event.target.files?.[0] ?? null)}
                />
              </label>}
              {liftRequestFile && (
                <div className={styles.reserveLiftFileWeb}>
                  <span>{liftRequestFile.name}</span>
                  <button type="button" onClick={() => setLiftRequestFile(null)} disabled={liftRequestBusy || props.saving}>
                    Retirer
                  </button>
                </div>
              )}
            </div>
            <div className={styles.modalActions}>
              <button type="button" onClick={closeLiftRequest} disabled={liftRequestBusy || props.saving}>Annuler</button>
              <button type="submit" disabled={liftRequestBusy || props.saving}>
                {liftRequestBusy || props.saving ? 'Envoi...' : 'Envoyer la demande'}
              </button>
            </div>
          </form>
        </div>
      )}

      {props.canUseAssistant && assistantVisible && (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          onMouseDown={() => {
            if (!props.saving) setAssistantVisible(false);
          }}
        >
          <section className={`${styles.modalPanel} ${styles.reserveAssistantModalWeb}`} onMouseDown={event => event.stopPropagation()}>
            <div className={styles.modalHeader}>
              <div className={styles.reserveAssistantHeaderWeb}>
                <div className={styles.reserveAssistantHeaderIconWeb}>✦</div>
                <div>
                  <p className={styles.eyebrow}>Assistant réserves</p>
                  <h2>Assistant réserves</h2>
                  <span>Complétez les descriptions et traduisez les textes comme sur mobile.</span>
                </div>
              </div>
              <button type="button" onClick={() => setAssistantVisible(false)} disabled={props.saving}>Fermer</button>
            </div>
            <div className={styles.reserveAssistantModalBodyWeb}>
              <section className={styles.reserveAssistantSectionWeb}>
                <strong>Périmètre</strong>
                <div className={styles.reserveAssistantScopeGridWeb}>
                  {assistantScopeOptions.map(option => {
                    const active = assistantScope === option.key;
                    const disabled = option.key === 'batch' ? !checkedReserves.length : option.key === 'selected' && !selectedReserve;
                    return (
                      <button
                        key={option.key}
                        type="button"
                        className={active ? styles.reserveAssistantScopeActiveWeb : ''}
                        aria-pressed={active}
                        disabled={props.saving || disabled}
                        onClick={() => setAssistantScope(option.key)}
                      >
                        <span>{option.label}</span>
                        <small>{option.hint}</small>
                        <em>{option.count}</em>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className={styles.reserveAssistantActionCardWeb}>
                <div className={styles.reserveAssistantActionHeaderWeb}>
                  <span>□</span>
                  <div>
                    <strong>Compléter les descriptions</strong>
                    <small>Copie le titre dans les réserves sans description.</small>
                  </div>
                </div>
                {assistantMissingDescriptionReserves.length > 0 ? (
                  <div className={styles.reserveAssistantPreviewWeb}>
                    {assistantMissingDescriptionReserves.slice(0, 3).map(reserve => (
                      <div key={reserve.id}>
                        <strong>{reserveReference(reserve)}</strong>
                        <span>{reserve.title}</span>
                      </div>
                    ))}
                    {assistantMissingDescriptionReserves.length > 3 && (
                      <small>+ {assistantMissingDescriptionReserves.length - 3} autres réserves</small>
                    )}
                  </div>
                ) : (
                  <p className={styles.reserveAssistantEmptyWeb}>Aucune description à compléter dans ce périmètre.</p>
                )}
                <button
                  type="button"
                  className={styles.reserveAssistantPrimaryWeb}
                  disabled={props.saving || assistantMissingDescriptionCount === 0}
                  onClick={() => props.onFillDescriptions(assistantTargets)}
                >
                  Copier les titres
                </button>
              </section>

              <section className={styles.reserveAssistantActionCardWeb}>
                <div className={styles.reserveAssistantActionHeaderWeb}>
                  <span>文</span>
                  <div>
                    <strong>Traduire champs de texte</strong>
                    <small>Titres, descriptions et commentaires seront remplacés par la traduction Azure.</small>
                  </div>
                </div>
                <div className={styles.reserveAssistantLangRowWeb}>
                  {TEXT_LANG_OPTIONS.map(option => {
                    const active = assistantLanguage === option.value;
                    return (
                      <button
                        key={option.value}
                        type="button"
                        className={active ? styles.reserveAssistantLangActiveWeb : ''}
                        disabled={props.saving}
                        onClick={() => setAssistantLanguage(option.value)}
                      >
                        {option.label}
                      </button>
                    );
                  })}
                </div>
                {assistantTranslationCandidates.length > 0 ? (
                  <div className={styles.reserveAssistantPreviewWeb}>
                    <small>{assistantTranslationCandidates.length} réserve{assistantTranslationCandidates.length > 1 ? 's' : ''} avec texte à traduire</small>
                    {assistantTranslationCandidates.slice(0, 3).map(reserve => (
                      <div key={reserve.id}>
                        <strong>{reserveReference(reserve)}</strong>
                        <span>{reserve.title}</span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className={styles.reserveAssistantEmptyWeb}>Aucun champ texte à traduire dans ce périmètre.</p>
                )}
                <button
                  type="button"
                  className={`${styles.reserveAssistantPrimaryWeb} ${styles.reserveAssistantTranslateButtonWeb}`}
                  disabled={props.saving || assistantTranslationCandidates.length === 0}
                  onClick={() => props.onTranslateReserves(assistantTargets, assistantLanguage)}
                >
                  Traduire en {selectedAssistantLanguage.label}
                </button>
              </section>

              {props.saving && (
                <div className={styles.reserveAssistantProgressWeb}>
                  <strong>Traitement en cours...</strong>
                  <span>Gardez cette fenêtre ouverte pendant l’opération.</span>
                </div>
              )}
            </div>
          </section>
        </div>
      )}

      {props.canExport && !isTrashView && (
        <ReportPicker
          key={JSON.stringify([pdfContext, individualId])}
          open={pdfRequest?.scope === pdfContext}
          rows={reportRows}
          includeArchived={props.statusFilter === 'archived'}
          plans={props.plans}
          projectName={props.projectName}
          language={props.defaultReportLanguage}
          onLanguage={props.onReportLanguageChange}
          uiLanguage={lang}
          hasPhoto={reportRowHasPhoto}
          busy={pdfBusy}
          onClose={() => setPdfRequest(null)}
          onSubmit={async (rows, scope, action, _email, meta) => {
            if (pdfBusy || !props.canExport || pdfRequest?.scope !== pdfContext ||
                action !== 'download' || scope !== 'list' || !rows.length) return;
            if (individualId) {
              if (rows.length === 1 && rows[0].id === individualId) {
                await props.onGenerateReservePdf(rows[0], props.defaultReportLanguage);
              }
              return;
            }
            await props.onGenerateReservesPdf(
              rows, props.defaultReportLanguage, meta.company,
              reportStatusFilterLabel(meta.statuses, props.defaultReportLanguage),
            );
          }}
        />
      )}

      {(!isCompactReserveView || showMobileReserveDetail) && (
      <section className={`${styles.panel} ${styles.reservesDetailPanel} ${showMobileReserveDetail ? styles.reservesMobileDetailPanel : ''}`} data-prw-panel data-prw-reserve-detail>
        {showMobileReserveDetail && (
          <WorkspaceBackButton
            label={workspaceCopy.back}
            onClick={handleReserveDetailBack}
          />
        )}
        {detailReserve ? (
          <>
            <div className={styles.reserveDetailHeader} data-prw-detail-header>
              <div>
                <p className={styles.eyebrow}>{reserveReference(detailReserve)}</p>
                <h2 ref={reserveDetailHeadingRef} tabIndex={-1}>{detailReserve.title}</h2>
                <span>{[detailReserve.building, detailReserve.level, detailReserve.zone].filter(Boolean).join(' · ') || 'Sans localisation'}</span>
              </div>
              <span className={styles.badge}>{PRIORITY_LABELS[detailReserve.priority] ?? detailReserve.priority}</span>
            </div>
            <div className={styles.reserveDetailBody} data-prw-detail-body>
            <p className={styles.description}>{detailReserve.description || t('empty.noDescription')}</p>
            <dl className={styles.metaGrid} data-prw-meta>
              <div><dt>Statut</dt><dd>{STATUS_LABELS[detailReserve.status] ?? detailReserve.status}</dd></div>
              <div><dt>Entreprise</dt><dd>{reserveCompanies(detailReserve).join(', ') || '—'}</dd></div>
              <div><dt>Échéance</dt><dd>{prettyDate(detailReserve.deadline)}</dd></div>
              <div><dt>Plan</dt><dd>{detailReserve.plan_id ? 'Épinglée' : 'Non épinglée'}</dd></div>
              <div><dt>Accusé réception</dt><dd>{detailReserve.enterprise_acknowledged_at ? prettyDate(detailReserve.enterprise_acknowledged_at, true) : 'Manquant'}</dd></div>
              <div><dt>Archive</dt><dd>{detailReserve.archived_at ? prettyDate(detailReserve.archived_at, true) : 'Active'}</dd></div>
              {isTrashView && <div><dt>Corbeille</dt><dd>{detailReserve.deleted_at ? prettyDate(detailReserve.deleted_at, true) : 'Oui'}</dd></div>}
              {isTrashView && <div><dt>Supprimée par</dt><dd>{detailReserve.deleted_by ?? '—'}</dd></div>}
            </dl>
            {!isTrashView && !isReserveArchived(detailReserve) && (
              <PageActions>
                <ReserveReminder reserve={detailReserve} companies={props.companies} />
                <PageAction task="chat" projectId={getChantierId(detailReserve)}
                  context={{ focus: { kind: 'reserve', id: detailReserve.id }, label: reserveReference(detailReserve) }} />
              </PageActions>
            )}
            {!isTrashView && canUseReserveWorkflow && (
              <section className={styles.reserveWorkflowCard} data-prw-workflow>
                <div className={styles.reserveWorkflowHeader}>
                  <div>
                    <h3>Tunnel réserve</h3>
                    <span>{detailReserve.status === 'closed' ? 'Finalisée' : detailReserve.status === 'verification' ? 'En attente de validation' : 'En traitement'}</span>
                  </div>
                  <strong>{STATUS_LABELS[detailReserve.status] ?? detailReserve.status}</strong>
                </div>

                {canUseSubcontractorWorkflow && (
                  <div className={styles.reserveWorkflowBlock}>
                    <p>Sous-traitant</p>
                    <div className={styles.reserveWorkflowActions}>
                      {!canEditReserveWorkflow && !detailReserveAckAt && detailReserveCompanies.some(canSignCompany) && (
                        <button type="button" disabled={props.saving} onClick={() => props.onAcknowledge(detailReserve)}>
                          Accuser réception
                        </button>
                      )}
                      {detailReserve.status === 'open' && (
                        <button type="button" disabled={props.saving} onClick={() => props.onStatus(detailReserve.id, 'in_progress')}>
                          Passer en cours
                        </button>
                      )}
                      {['open', 'in_progress', 'waiting'].includes(detailReserve.status) && (
                        <button type="button" disabled={props.saving} onClick={() => openLiftRequest(detailReserve)}>
                          Demander la levée
                        </button>
                      )}
                      {detailReserve.status === 'verification' && <span>Demande envoyée, en attente de validation interne.</span>}
                      {detailReserve.status === 'closed' && <span>Clôture validée.</span>}
                    </div>
                  </div>
                )}

                {canEditReserveWorkflow && (
                  <div className={styles.reserveWorkflowBlock}>
                    <p>Équipe interne</p>
                    <div className={styles.reserveWorkflowActions}>
                      {props.commentActor.strict && canCommentOnDetail &&
                        ['open','in_progress','waiting'].includes(detailReserve.status) && (
                        <button type="button" disabled={props.saving} onClick={() => openLiftRequest(detailReserve)}>
                          Demander la levée
                        </button>
                      )}
                      {!detailReserveAckAt ? (
                        <button type="button" disabled={props.saving} onClick={() => props.onAcknowledge(detailReserve)}>
                          Accuser réception
                        </button>
                      ) : (
                        <span>AR reçu le {prettyDate(detailReserveAckAt, true)}</span>
                      )}
                      {detailReserve.status === 'verification' && (
                        <>
                          <button type="button" disabled={props.saving} onClick={() => props.onStatus(detailReserve.id, 'closed')}>
                            Valider et clôturer
                          </button>
                          <button type="button" disabled={props.saving} onClick={() => props.onRejectVerification(detailReserve)}>
                            Refuser la levée
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                )}

                <div className={styles.reserveWorkflowBlock}>
                  <p>Signature de levée</p>
                  {!detailReserveAckAt ? (
                    <span>Disponible après accusé de réception.</span>
                  ) : detailReserveIsMultiCompany ? (
                    <div className={styles.reserveSignatureGrid}>
                      {detailReserveCompanies.map(company => {
                        const signature = detailReserveSignatures[company];
                        return (
                          <div key={company} className={styles.reserveSignatureRow}>
                            <strong>{company}</strong>
                            {signature?.signature ? (
                              <span>Signée par {signature.signataire || '—'}{signature.signedAt ? ` le ${prettyDate(signature.signedAt, true)}` : ''}</span>
                            ) : canSignCompany(company) ? (
                              <button type="button" disabled={props.saving} onClick={() => props.onSign(detailReserve, company)}>
                                Signer
                              </button>
                            ) : (
                              <span>Signature réservée à l’entreprise concernée.</span>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : detailReserveHasGlobalSignature ? (
                    <div className={styles.reserveSignaturePreview}>
                      <span>Signée par {detailReserve.enterprise_signataire ?? detailReserve.enterpriseSignataire ?? '—'}</span>
                      <img src={signatureImageSrc(detailReserve.enterprise_signature ?? detailReserve.enterpriseSignature)} alt="Signature de levée" />
                    </div>
                  ) : canSignCompany(detailReserveCompanies[0]) ? (
                    <button type="button" disabled={props.saving} onClick={() => props.onSign(detailReserve)}>
                      Signer la levée
                    </button>
                  ) : (
                    <span>Signature réservée à l’entreprise concernée.</span>
                  )}
                  {detailReserveAllCompaniesSigned && detailReserveIsMultiCompany && <span>Toutes les entreprises ont signé.</span>}
                </div>
              </section>
            )}
            {reserveActionPending && <p role="status">Action conservée, en attente de synchronisation.</p>}
            {detailReserve && !isReserveDeleted(detailReserve) && (correctiveTask || props.onCreateCorrectiveTask) && (
              <section className={styles.reserveWorkflowCard} aria-label="Tâche corrective">
                <div className={styles.reserveWorkflowBlock}>
                  <p>Tâche corrective</p>
                  <div className={styles.reserveWorkflowActions}>
                    {correctiveTask ? (
                      <button type="button" onClick={() => props.onOpenCorrectiveTask(correctiveTask)}>{correctiveTask.title}</button>
                    ) : (
                      <button type="button" disabled={correctiveTaskPending || !detailReserve.chantier_id}
                        onClick={() => props.onCreateCorrectiveTask?.(detailReserve)}>
                        Créer une tâche corrective
                      </button>
                    )}
                  </div>
                </div>
              </section>
            )}
            {selectedPhotos.length ? (
              <div className={styles.reserveDetailPhotos}>
                <div>
                  <h3>Photos</h3>
                  <span>{selectedPhotos.length} média{selectedPhotos.length > 1 ? 's' : ''} associé{selectedPhotos.length > 1 ? 's' : ''}</span>
                </div>
                <div className={styles.reserveDetailPhotoGrid}>
                  {selectedPhotos.map((photo, index) => (
                    <button
                      key={photo.id ?? photo.uri}
                      type="button"
                      onClick={() => setPhotoLightboxIndex(index)}
                      aria-label={`Ouvrir la photo ${index + 1} sur ${selectedPhotos.length}`}
                    >
                      <PrivatePhotoFrame target={photoTarget} photo={photo} compact fit="cover" immediate={index < 2} />
                      <span className={styles.reservePhotoKindBadge}>{photo.kind === 'resolution' ? 'Levée' : 'Constat'}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : selectedLocalOnlyPhotos ? (
              <div className={styles.reserveDetailPhotoNotice}>
                <strong>Photos en attente de synchronisation</strong>
                <span>
                  {selectedLocalOnlyPhotos} photo{selectedLocalOnlyPhotos > 1 ? 's' : ''} visible{selectedLocalOnlyPhotos > 1 ? 's' : ''} sur mobile
                  {selectedLocalOnlyPhotos > 1 ? ' ne sont' : " n'est"} pas encore disponible{selectedLocalOnlyPhotos > 1 ? 's' : ''} sur le web.
                </span>
              </div>
            ) : null}
            {!isTrashView && canReviewReserve(detailReserve) && (
              <PageActions>
                <PageAction task="verify" projectId={getChantierId(detailReserve)}
                  context={{ choice: detailReserve.id, label: reserveReference(detailReserve) }} />
              </PageActions>
            )}
            {canCommentOnDetail && <form
              className={styles.commentForm}
              onSubmit={async event => {
                event.preventDefault();
                if (!commentText.trim() || commentBusy) return;
                setCommentBusy(true);
                try {
                  if (await props.onComment(detailReserve, 'add', commentText)) setCommentText('');
                } finally {
                  setCommentBusy(false);
                }
              }}
            >
              <input
                value={commentText}
                onChange={event => setCommentText(event.target.value)}
                placeholder="Ajouter un commentaire de suivi..."
                maxLength={500}
              />
              <button type="submit" disabled={props.saving || commentBusy || !commentText.trim()}>Ajouter</button>
              <div className={styles.commentAssist}>
                <TextAssistControls
                  value={commentText}
                  onChange={setCommentText}
                  context="reserve comment"
                />
              </div>
            </form>}
            {!isTrashView && props.canExport && <div className={styles.reserveDetailExportRow}>
              <button
                type="button"
                onClick={() => setPdfRequest({ scope: pdfContext, individualId: detailReserve.id })}
                disabled={pdfBusy}
              >
                Fiche PDF
              </button>
              <button type="button" disabled={Boolean(props.generatingReport)}
                onClick={() => void props.onEmailReservePdf(detailReserve, props.defaultReportLanguage)}>
                Envoyer par email
              </button>
            </div>}
            {props.editable && isTrashView && (
              <div className={styles.actionBar} data-prw-actions>
                <button type="button" onClick={() => props.onRestore(detailReserve)} disabled={props.saving}>Restaurer</button>
                {props.canPermanentlyDeleteReserve && (
                  <button type="button" className={styles.dangerButton} onClick={() => props.onPermanentDelete(detailReserve)} disabled={props.saving}>
                    Supprimer définitivement
                  </button>
                )}
              </div>
            )}
            {props.editable && !isTrashView && (
              <div className={styles.actionBar} data-prw-actions>
                <button type="button" onClick={() => props.onEdit(detailReserve)}>Modifier</button>
                {props.canCreateReserve && <button type="button" disabled={props.saving} onClick={() => void props.onDuplicate(detailReserve)}>Dupliquer</button>}
                {props.canMovePins && !detailReserve.plan_id && props.onLocateOnPlan && (
                  <button
                    type="button"
                    className={styles.reserveLocateButton}
                    onClick={() => props.onLocateOnPlan?.(detailReserve)}
                    title="Placer une pastille sur un plan pour localiser cette réserve"
                  >
                    <WorkspaceIcon name="pin" size={16} /> Placer sur le plan
                  </button>
                )}
                {STATUS_OPTIONS.map(([value, label]) => (
                  <button type="button" key={value} disabled={props.saving || detailReserve.status === value} onClick={() => props.onStatus(detailReserve.id, value)}>
                    {label}
                  </button>
                ))}
                <button type="button" onClick={() => props.onArchive(detailReserve)}>{detailReserve.archived_at ? 'Désarchiver' : 'Archiver'}</button>
                {props.canDeleteReserve && <button type="button" className={styles.dangerButton} onClick={() => props.onDelete(detailReserve)}>Supprimer</button>}
              </div>
            )}
            <ReserveCommentList key={detailReserve.id} comments={Array.isArray(detailReserve.comments) ? detailReserve.comments : []}
              actor={props.commentActor} editable={canCommentOnDetail}
              onChange={(action, comment, content) => props.onComment(detailReserve, action, content, comment)} />
            <HistoryBlock title="Historique" rows={detailReserve.history ?? []} />
            </div>
          </>
        ) : (
          <p className={styles.empty}>Sélectionnez une réserve.</p>
        )}
      </section>
      )}
      {lightboxPhoto && (
        <div
          className={styles.reservePhotoLightboxBackdrop}
          role="dialog"
          aria-modal="true"
          aria-label="Aperçu photo réserve"
          onMouseDown={() => setPhotoLightboxIndex(null)}
        >
          <section className={styles.reservePhotoLightboxPanel} onMouseDown={event => event.stopPropagation()}>
            <header className={styles.reservePhotoLightboxHeader}>
              <div>
                <p className={styles.eyebrow}>{detailReserve?.id ?? 'Réserve'}</p>
                <h2>{lightboxPhoto.comment ?? lightboxPhoto.name ?? 'Photo réserve'}</h2>
                <span>{photoLightboxIndex !== null ? `${photoLightboxIndex + 1} / ${selectedPhotos.length}` : ''} · {lightboxPhoto.kind === 'resolution' ? 'Levée' : 'Constat'}</span>
              </div>
              <button type="button" onClick={() => setPhotoLightboxIndex(null)} aria-label="Fermer l’aperçu">×</button>
            </header>

            <div className={styles.reservePhotoLightboxStage}>
              {selectedPhotos.length > 1 && (
                <button type="button" className={styles.reservePhotoLightboxPrev} onClick={() => moveLightboxPhoto(-1)} aria-label="Photo précédente">
                  ‹
                </button>
              )}
              <PrivatePhotoFrame
                target={photoTarget}
                photo={lightboxPhoto}
                className={styles.reservePhotoLightboxImageFrame}
                fit="contain"
                immediate
              />
              {selectedPhotos.length > 1 && (
                <button type="button" className={styles.reservePhotoLightboxNext} onClick={() => moveLightboxPhoto(1)} aria-label="Photo suivante">
                  ›
                </button>
              )}
            </div>

            <footer className={styles.reservePhotoLightboxFooter}>
              <span>{lightboxPhoto.name ?? lightboxPhoto.comment ?? 'Photo réserve'}</span>
              {!photoTarget && photoCopyFeedback !== 'idle' && (
                <span
                  className={`${styles.reservePhotoLightboxCopyFeedback} ${photoCopyFeedback === 'error' ? styles.reservePhotoLightboxCopyFeedbackError : ''}`}
                  role="status"
                  aria-live="polite"
                >
                  {photoCopyFeedback === 'copied' ? 'Lien copié' : 'Copie impossible'}
                </span>
              )}
              {!photoTarget && <div>
                <button
                  type="button"
                  className={
                    photoCopyFeedback === 'copied'
                      ? styles.reservePhotoLightboxCopiedButton
                      : photoCopyFeedback === 'error'
                        ? styles.reservePhotoLightboxCopyErrorButton
                        : ''
                  }
                  onClick={() => void copyLightboxPhotoLink()}
                  disabled={!lightboxPhotoMedia.url}
                >
                  {photoCopyFeedback === 'copied' ? 'Lien copié' : photoCopyFeedback === 'error' ? 'Réessayer' : 'Copier le lien'}
                </button>
                {lightboxPhotoMedia.url ? (
                  <a href={lightboxPhotoMedia.url} target="_blank" rel="noreferrer">Ouvrir dans un onglet</a>
                ) : null}
              </div>}
            </footer>
          </section>
        </div>
      )}
    </div>
  );
}

function ReserveCommentList({ comments, actor, editable, onChange }: {
  comments: Comment[];
  actor: { id: string; name: string; strict: boolean };
  editable: boolean;
  onChange: (action: 'edit' | 'delete', comment: Comment, content?: string) => Promise<boolean>;
}) {
  const [editing, setEditing] = useState<Comment | null>(null);
  const [content, setContent] = useState('');
  const [busy, setBusy] = useState(false);

  async function change(action: 'edit' | 'delete', comment: Comment) {
    if (busy) return;
    setBusy(true);
    try {
      if (await onChange(action, comment, content) && action === 'edit') setEditing(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={styles.historyBlock} aria-label="Commentaires de la réserve">
      <h3>Commentaires</h3>
      {comments.length ? comments.map((comment, index) => {
        const own = editable && Boolean(actor.id) && (comment.authorId ? comment.authorId === actor.id :
          !actor.strict && comment.author === actor.name);
        return (
          <div key={comment.id ?? index} className={styles.timelineItem}>
            <strong>{comment.author}</strong>
            {editing && editing.id === comment.id && (!actor.strict || own) ? (
              <form className={styles.commentForm} onSubmit={event => { event.preventDefault(); void change('edit', editing); }}>
                <input aria-label="Texte du commentaire" autoFocus value={content} onChange={event => setContent(event.target.value)} maxLength={500} />
                <button type="submit" disabled={busy || !content.trim()}>Enregistrer le commentaire</button>
                <button type="button" disabled={busy} onClick={() => setEditing(null)}>Annuler</button>
              </form>
            ) : <><span>{comment.content}</span>{own && comment.id ? (
              <div className={styles.commentAssist}>
                <button type="button" disabled={busy} onClick={() => { setEditing(comment); setContent(comment.content); }}>Modifier le commentaire</button>
                <button type="button" disabled={busy} onClick={() => {
                  if (window.confirm('Supprimer ce commentaire ?')) void change('delete', comment);
                }}>Supprimer le commentaire</button>
              </div>
            ) : null}</>}
          </div>
        );
      }) : <small>Aucun élément.</small>}
    </section>
  );
}

function HistoryBlock({ title, rows }: { title: string; rows: any[] }) {
  return (
    <div className={styles.historyBlock}>
      <h3>{title}</h3>
      {rows?.length ? rows.slice(-6).map((row, idx) => (
        <div key={row.id ?? idx} className={styles.timelineItem}>
          <strong>{row.author ?? row.action ?? 'Action'}</strong>
          <span>{row.content ?? row.newValue ?? prettyDate(row.createdAt, true)}</span>
        </div>
      )) : <small>Aucun élément.</small>}
    </div>
  );
}

function drawingPath(points: PlanDrawing['points']) {
  return points.map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x} ${point.y}`).join(' ');
}

function webPlanCloudPath(x1: number, y1: number, x2: number, y2: number) {
  const sx = Math.min(x1, x2);
  const sy = Math.min(y1, y2);
  const width = Math.max(Math.abs(x2 - x1), 0.75);
  const height = Math.max(Math.abs(y2 - y1), 0.75);
  const horizontalBumps = 5;
  const verticalBumps = Math.max(
    2,
    Math.min(12, Math.round(height / Math.max(width / horizontalBumps, 0.15))),
  );
  const bumpWidth = width / horizontalBumps;
  const bumpHeight = height / verticalBumps;
  const radiusX = bumpWidth * 0.55;
  const radiusY = bumpHeight * 0.55;
  let path = `M ${sx + bumpWidth / 2} ${sy}`;
  for (let index = 0; index < horizontalBumps; index += 1) path += ` a ${radiusX} ${radiusY} 0 0 1 ${bumpWidth} 0`;
  for (let index = 0; index < verticalBumps; index += 1) path += ` a ${radiusX} ${radiusY} 0 0 1 0 ${bumpHeight}`;
  for (let index = 0; index < horizontalBumps; index += 1) path += ` a ${radiusX} ${radiusY} 0 0 1 ${-bumpWidth} 0`;
  for (let index = 0; index < verticalBumps; index += 1) path += ` a ${radiusX} ${radiusY} 0 0 1 0 ${-bumpHeight}`;
  return `${path} Z`;
}

const WEB_PLAN_DRAWING_COLORS = [
  { value: '#ef4444', labelKey: 'plans.drawingColorRed' },
  { value: '#f59e0b', labelKey: 'plans.drawingColorAmber' },
  { value: '#22c55e', labelKey: 'plans.drawingColorGreen' },
  { value: '#2563eb', labelKey: 'plans.drawingColorBlue' },
  { value: '#111827', labelKey: 'plans.drawingColorBlack' },
] as const;

function renderWebPlanDrawing(
  drawing: PlanDrawing,
  key: string,
  selected = false,
  interactive = false,
  accessibleLabel?: string,
) {
  const points = drawing.points ?? [];
  if (!points.length) return null;
  const first = points[0];
  const last = points[points.length - 1] ?? first;
  const strokeWidth = Math.max(0.18, Math.min(3.4, Number(drawing.strokeWidth || 3) * 0.22));
  const opacity = drawing.opacity ?? (drawing.tool === 'highlight' ? 0.28 : 1);
  const common = {
    stroke: drawing.color || '#ef4444',
    strokeWidth,
    opacity,
    vectorEffect: 'non-scaling-stroke' as const,
  };

  let shape: ReactNode;
  if (drawing.tool === 'cloud') {
    shape = <path d={webPlanCloudPath(first.x, first.y, last.x, last.y)} fill="none" {...common} />;
  } else if (drawing.tool === 'rect' || drawing.tool === 'highlight') {
    const x = Math.min(first.x, last.x);
    const y = Math.min(first.y, last.y);
    const width = Math.abs(last.x - first.x);
    const height = Math.abs(last.y - first.y);
    shape = (
      <rect
        x={x}
        y={y}
        width={width}
        height={height}
        rx={0.7}
        fill={drawing.tool === 'highlight' ? drawing.color || '#facc15' : 'none'}
        {...common}
      />
    );
  } else if (drawing.tool === 'ellipse') {
    const cx = (first.x + last.x) / 2;
    const cy = (first.y + last.y) / 2;
    shape = (
      <ellipse
        cx={cx}
        cy={cy}
        rx={Math.abs(last.x - first.x) / 2}
        ry={Math.abs(last.y - first.y) / 2}
        fill="none"
        {...common}
      />
    );
  } else if (drawing.tool === 'line' || drawing.tool === 'arrow') {
    const angle = Math.atan2(last.y - first.y, last.x - first.x);
    const arrowLength = Math.max(1.4, strokeWidth * 4);
    const arrowAngle = Math.PI / 7;
    const left = {
      x: last.x - arrowLength * Math.cos(angle - arrowAngle),
      y: last.y - arrowLength * Math.sin(angle - arrowAngle),
    };
    const right = {
      x: last.x - arrowLength * Math.cos(angle + arrowAngle),
      y: last.y - arrowLength * Math.sin(angle + arrowAngle),
    };
    shape = (
      <g>
        <line x1={first.x} y1={first.y} x2={last.x} y2={last.y} fill="none" {...common} />
        {drawing.tool === 'arrow' && (
          <path
            d={`M ${left.x} ${left.y} L ${last.x} ${last.y} L ${right.x} ${right.y}`}
            fill="none"
            strokeLinecap="round"
            strokeLinejoin="round"
            {...common}
          />
        )}
      </g>
    );
  } else if (drawing.tool === 'text') {
    shape = (
      <text
        x={first.x}
        y={first.y}
        fill={drawing.color || '#ef4444'}
        fontSize={Math.max(1.6, Math.min(4.2, Number(drawing.fontSize ?? 14) / 5))}
        fontWeight={800}
        opacity={opacity}
      >
        {drawing.text}
      </text>
    );
  } else {
    shape = (
      <path
        d={drawingPath(points)}
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        {...common}
      />
    );
  }

  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const minX = Math.min(...xs);
  const minY = Math.min(...ys);
  const width = Math.max(1.8, Math.max(...xs) - minX);
  const height = Math.max(1.8, Math.max(...ys) - minY);
  return (
    <g
      key={key}
      data-plan-drawing-id={drawing.id}
      className={selected ? styles.webPdfDrawingSelected : styles.webPdfDrawing}
      role={interactive ? 'button' : undefined}
      tabIndex={interactive ? 0 : undefined}
      aria-label={interactive ? accessibleLabel ?? `Annotation ${drawing.tool}` : undefined}
    >
      {shape}
      {interactive ? (
        <rect
          className={styles.webPdfDrawingHitArea}
          x={minX - 1.2}
          y={minY - 1.2}
          width={width + 2.4}
          height={height + 2.4}
          rx={1}
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
      {selected ? (
        <rect
          className={styles.webPdfDrawingSelectionBox}
          x={minX - 0.9}
          y={minY - 0.9}
          width={width + 1.8}
          height={height + 1.8}
          rx={0.8}
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
    </g>
  );
}

const MAX_LOCAL_PLAN_BYTES = 12 * 1024 * 1024;
type LocalPlanPdf = Pick<import('pdfjs-dist/legacy/build/pdf.mjs').PDFDocumentProxy, 'getData' | 'getDownloadInfo'>;

function WebPdfPlan({
  planContext,
  studio,
  uri,
  name,
  cachedPreview: firstPagePreview,
  isImage = false,
  previewCacheKey,
  mediaStatus,
  onPreviewReady: reportPreview,
  onRetryMedia,
  onManualMediaRetry,
  allowExternalOpen = true,
  pins: allPins,
  focusedReserveId,
  canCreate: allowCreate,
  canMovePins: allowMovePins,
  canAnnotate,
  annotations,
  placementPreview: requestedPreview,
  placementActive: requestedPlacement,
  createModeActive: requestedCreateMode,
  openPinOnSingleTap,
  onPlacePin,
  onCreateReserveAtPin,
  onPinMove,
  onAnnotationsChange,
  onPinClick,
  onPinOpen,
  onClearFocus,
}: {
  planContext: { id: string; projectId: string; building?: string; level?: string };
  studio?: StudioSelection;
  uri: string;
  name: string;
  isImage?: boolean;
  cachedPreview?: { url: string; width: number; height: number } | null;
  previewCacheKey?: string;
  mediaStatus?: 'empty' | 'idle' | 'resolving' | 'ready' | 'error';
  onPreviewReady?: (preview: PlanPreviewRecord) => void;
  onRetryMedia?: () => void;
  onManualMediaRetry?: () => void;
  allowExternalOpen?: boolean;
  pins: PlanPin[];
  focusedReserveId?: string | null;
  canCreate?: boolean;
  canMovePins?: boolean;
  canAnnotate?: boolean;
  annotations?: PlanDrawing[];
  placementPreview?: PinPlacementPreview | null;
  placementActive?: boolean;
  createModeActive?: boolean;
  openPinOnSingleTap?: boolean;
  onPlacePin?: (x: number, y: number) => void;
  onCreateReserveAtPin?: (x: number, y: number) => void;
  onPinMove?: (reserveId: string, x: number, y: number) => PinMoveResult;
  onAnnotationsChange?: (annotations: PlanDrawing[], previous: readonly PlanDrawing[]) => Promise<boolean>;
  onPinClick: (reserveId: string) => void;
  onPinOpen: (reserveId: string) => void;
  onClearFocus?: () => void;
}) {
  const { t, lang } = useWebI18n();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const pageElementRef = useRef<HTMLDivElement | null>(null);
  const zoomAnchorRef = useRef<{ x: number; y: number } | null>(null);
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  const actionMenuButtonRef = useRef<HTMLButtonElement | null>(null);
  const fullscreenButtonRef = useRef<HTMLButtonElement | null>(null);
  const renderTaskRef = useRef<any>(null);
  const pdfPageRef = useRef<any>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const fitModeRef = useRef<PdfZoomMode>('fit');
  const resizeFrameRef = useRef<number | null>(null);
  const capturedPreviewKeyRef = useRef('');
  const capturingPreviewKeyRef = useRef('');
  // Pin updates, annotation saves and report metadata can replace the preview
  // callback. None changes the PDF pixels or invalidates an in-flight render.
  const reportPreviewRef = useRef(reportPreview);
  useEffect(() => { reportPreviewRef.current = reportPreview; }, [reportPreview]);
  const onPreviewReady = useCallback((preview: PlanPreviewRecord) => {
    reportPreviewRef.current?.(preview);
  }, []);
  const paintedSheet = useRef<{
    key: string; page: number; source: object; canvas: HTMLCanvasElement;
  } | null>(null);
  const cachedImage = useRef<HTMLImageElement | null>(null);
  const centeredPinRef = useRef('');
  const drawingPointerRef = useRef<number | null>(null);
  const liveDrawingRef = useRef<PlanDrawing | null>(null);
  const liveDrawingFrameRef = useRef<number | null>(null);
  const [pendingAnnotationWrites, setPendingAnnotationWrites] = useState(0);
  const movePreviewTimerRef = useRef<number | null>(null);
  const previousFullscreenRef = useRef(false);
  const suppressNextPageClickRef = useRef(false);
  const panStateRef = useRef({
    active: false,
    captured: false,
    pointerId: -1,
    startX: 0,
    startY: 0,
    scrollLeft: 0,
    scrollTop: 0,
    moved: false,
  });
  const [scale, setScale] = useState<number | null>(null);
  const [pageSize, setPageSize] = useState({ width: 0, height: 0 });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [renderReady, setRenderReady] = useState(false);
  const [partialPaint, setPartialPaint] = useState(false);
  const [retryVersion, setRetryVersion] = useState(0);
  useEffect(() => {
    if (!uri || isImage || renderReady || error) return;
    let release!: () => void;
    void foregroundRead(() => new Promise<void>(resolve => { release = resolve; }));
    const timer = setTimeout(release, 5000);
    return () => { clearTimeout(timer); release(); };
  }, [uri, isImage, renderReady, error, retryVersion]);
  const [pdfPageVersion, setPdfPageVersion] = useState(0);
  const [pdfDocument, setPdfDocument] = useState<any>(null);
  const completedPdf = useRef<{ pdf: LocalPlanPdf; length: number } | null>(null);
  const [pageNumber, setPageNumber] = useState(1);
  const pageCount: number = pdfDocument?.numPages ?? 1;
  const pdfPainted = studio?.mode === 'split' && !isImage && pageNumber === 1 && renderReady
    && !partialPaint && !loading && !error ? studio.timing?.pdf : undefined;
  useEffect(() => {
    const canvas = canvasRef.current;
    if (pdfPainted && canvas && canvas.dataset.visible === 'true') return afterVisiblePaint(canvas, pdfPainted);
  }, [pdfPainted, uri]);
  // Existing reserve coordinates are tied to the plan, without a page field.
  const pins = pageNumber === 1 ? allPins : [];
  const canCreate = pageNumber === 1 && allowCreate;
  const canMovePins = pageNumber === 1 && allowMovePins;
  const placementPreview = pageNumber === 1 ? requestedPreview : null;
  const placementActive = pageNumber === 1 && requestedPlacement;
  const createModeActive = pageNumber === 1 && requestedCreateMode;
  const cachedPreview = pageNumber === 1 ? firstPagePreview : null;
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [isPanning, setIsPanning] = useState(false);
  const [annotationMode, setAnnotationMode] = useState(false);
  const [drawTool, setDrawTool] = useState<PlanDrawingTool | 'select'>('pen');
  const [drawColor, setDrawColor] = useState('#ef4444');
  const [drawWidth, setDrawWidth] = useState(4);
  const [drawText, setDrawText] = useState('');
  const [liveDrawing, setLiveDrawing] = useState<PlanDrawing | null>(null);
  const [annotationSession, setAnnotationSession] = useState<PlanAnnotationSession>(() => createPlanAnnotationSession(annotations));
  const annotationSessionRef = useRef(annotationSession);
  const [moveMode, setMoveMode] = useState(false);
  const [movePreview, setMovePreview] = useState<PinPlacementPreview | null>(null);
  const [actionMenuOpen, setActionMenuOpen] = useState(false);
  const actionMenuId = useId();

  // Both the preview and the final canvas occupy the content box of webPdfPage.
  // clientWidth/Height exclude scrollbars, but still include viewport padding.
  const readPlanSpace = useCallback(() => {
    const viewport = viewportRef.current;
    const element = pageElementRef.current;
    if (!viewport || !element) return { width: 0, height: 0 };
    const style = window.getComputedStyle(viewport);
    const pageStyle = window.getComputedStyle(element);
    const px = (value: string) => Number.parseFloat(value) || 0;
    const width = viewport.clientWidth - px(style.paddingLeft) - px(style.paddingRight)
      - px(pageStyle.borderLeftWidth) - px(pageStyle.borderRightWidth);
    const height = viewport.clientHeight - px(style.paddingTop) - px(style.paddingBottom)
      - px(pageStyle.borderTopWidth) - px(pageStyle.borderBottomWidth);
    return { width: Math.floor(width), height: Math.floor(height) };
  }, []);

  const measureFit = useCallback((width: number, height: number) => {
    const space = readPlanSpace();
    if (!(space.width > 0 && space.height > 0 && width > 0 && height > 0)) return null;
    return calculatePdfFitScale(space.width, width, space.height, height);
  }, [readPlanSpace]);

  const currentFitScale = useCallback(() => {
    const image = imageRef.current;
    const original = image ? { width: image.naturalWidth, height: image.naturalHeight }
      : pdfPageRef.current?.getViewport({ scale: 1 });
    return original ? measureFit(original.width, original.height) : null;
  }, [measureFit]);

  const fitPdfToViewport = useCallback(() => {
    if (fitModeRef.current !== 'fit') return;
    if (pdfPageRef.current || imageRef.current) {
      const next = currentFitScale();
      if (next != null) setScale(next);
      return;
    }
    if (!cachedPreview) return;
    const next = measureFit(cachedPreview.width, cachedPreview.height);
    if (next == null) return;
    const width = cachedPreview.width * next;
    const height = cachedPreview.height * next;
    setPageSize(old => old.width === width && old.height === height ? old : { width, height });
  }, [cachedPreview, currentFitScale, measureFit]);

  const activatePdfFit = useCallback(() => {
    fitModeRef.current = 'fit';
    zoomAnchorRef.current = null;
    fitPdfToViewport();
  }, [fitPdfToViewport]);

  useEffect(() => {
    fitModeRef.current = 'fit';
    setScale(null);
    // A signed URL becoming available should not collapse the cached page
    // and all its pins before the new raster is ready.
    if (!firstPagePreview || pageNumber !== 1) setPageSize({ width: 0, height: 0 });
    setPageNumber(1);
    setError(false);
    setRenderReady(false);
    setAnnotationMode(false);
    setDrawTool('pen');
    setLiveDrawing(null);
    if (liveDrawingFrameRef.current != null) {
      window.cancelAnimationFrame(liveDrawingFrameRef.current);
      liveDrawingFrameRef.current = null;
    }
    liveDrawingRef.current = null;
    drawingPointerRef.current = null;
    setMoveMode(false);
    setMovePreview(null);
    setActionMenuOpen(false);
    centeredPinRef.current = '';
    zoomAnchorRef.current = null;
  }, [uri, isImage]);

  useEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    let previous = { width: 0, height: 0 };
    const resize = () => {
      const next = readPlanSpace();
      const refit = shouldRefitPdfOnResize(fitModeRef.current, previous.width, next.width, previous.height, next.height);
      previous = next;
      if (!refit) return;
      if (resizeFrameRef.current != null) window.cancelAnimationFrame(resizeFrameRef.current);
      resizeFrameRef.current = window.requestAnimationFrame(() => {
        resizeFrameRef.current = null;
        fitPdfToViewport();
      });
    };
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    if (observer) observer.observe(viewport);
    else window.addEventListener('resize', resize);
    resize();
    return () => {
      if (observer) observer.disconnect();
      else window.removeEventListener('resize', resize);
      if (resizeFrameRef.current != null) {
        window.cancelAnimationFrame(resizeFrameRef.current);
        resizeFrameRef.current = null;
      }
    };
  }, [fitPdfToViewport, readPlanSpace, isFullscreen, uri]);

  useEffect(() => {
    if (pendingAnnotationWrites) return;
    const incomingSignature = getCanonicalPlanAnnotationSignature(annotations ?? []);
    const currentSignature = getCanonicalPlanAnnotationSignature(annotationSessionRef.current.drawings);
    if (incomingSignature === currentSignature) return;
    const nextSession = createPlanAnnotationSession(sanitizePlanDrawings(annotations ?? []));
    annotationSessionRef.current = nextSession;
    setAnnotationSession(nextSession);
  }, [annotations, pendingAnnotationWrites, uri]);

  useEffect(() => {
    if (!isFullscreen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setIsFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
    };
  }, [isFullscreen]);

  useEffect(() => {
    if (previousFullscreenRef.current === isFullscreen) return;
    previousFullscreenRef.current = isFullscreen;
    const focusFrame = window.requestAnimationFrame(() => {
      fullscreenButtonRef.current?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(focusFrame);
  }, [isFullscreen]);

  useEffect(() => {
    if (!actionMenuOpen) return;
    const focusFrame = window.requestAnimationFrame(() => {
      const actions = document.getElementById(actionMenuId)?.querySelectorAll<HTMLElement>('button, a');
      Array.from(actions ?? []).find(action => action.offsetParent !== null)?.focus();
    });
    const closeOnOutsidePointer = (event: globalThis.PointerEvent) => {
      if (!actionMenuRef.current?.contains(event.target as Node)) setActionMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      setActionMenuOpen(false);
      actionMenuButtonRef.current?.focus();
    };
    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      window.cancelAnimationFrame(focusFrame);
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [actionMenuId, actionMenuOpen]);

  useEffect(() => {
    return () => {
      if (movePreviewTimerRef.current) window.clearTimeout(movePreviewTimerRef.current);
      if (liveDrawingFrameRef.current != null) window.cancelAnimationFrame(liveDrawingFrameRef.current);
    };
  }, []);

  const focusedPin = focusedReserveId ? pins.find(pin => pin.reserve.id === focusedReserveId) : null;
  const focusedX = focusedPin?.x;
  const focusedY = focusedPin?.y;

  // Use measured page coordinates, including auto margins, borders and scroll.
  // A new pins array, a refresh or a drag must not restart a previous pan.
  const centerPlanPoint = useCallback((x: number, y: number, animate: boolean) => {
    const viewport = viewportRef.current;
    const page = pageElementRef.current;
    if (!viewport || !page || !page.clientWidth || !page.clientHeight) return;
    const box = viewport.getBoundingClientRect();
    const sheet = page.getBoundingClientRect();
    const dx = sheet.left + page.clientLeft + page.clientWidth * x
      - (box.left + viewport.clientLeft + viewport.clientWidth / 2);
    const dy = sheet.top + page.clientTop + page.clientHeight * y
      - (box.top + viewport.clientTop + viewport.clientHeight / 2);
    const left = Math.max(0, Math.min(viewport.scrollWidth - viewport.clientWidth, viewport.scrollLeft + dx));
    const top = Math.max(0, Math.min(viewport.scrollHeight - viewport.clientHeight, viewport.scrollTop + dy));
    if (Math.abs(viewport.scrollLeft - left) < 1 && Math.abs(viewport.scrollTop - top) < 1) return;
    viewport.scrollTo({
      left, top,
      behavior: animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'smooth' : 'auto',
    });
  }, []);

  useEffect(() => {
    const anchor = zoomAnchorRef.current;
    if (!anchor || !pageSize.width || !pageSize.height) return;
    zoomAnchorRef.current = null;
    centerPlanPoint(anchor.x, anchor.y, false);
  }, [pageSize, centerPlanPoint]);

  useEffect(() => {
    if (!focusedReserveId) { centeredPinRef.current = ''; return; }
    if (focusedX == null || focusedY == null || !pageSize.width || !pageSize.height) return;
    if (!renderReady && !cachedPreview) return;
    if (centeredPinRef.current === focusedReserveId) return;
    centeredPinRef.current = focusedReserveId;
    centerPlanPoint(focusedX / 100, focusedY / 100, true);
  }, [focusedReserveId, focusedX, focusedY, pageSize.width, pageSize.height, renderReady, cachedPreview, centerPlanPoint]);

  useEffect(() => {
    if (requestedPlacement || requestedCreateMode || focusedReserveId) setPageNumber(1);
  }, [requestedPlacement, requestedCreateMode, focusedReserveId]);

  // This component is keyed by sheet. Changing tabs must not reload the PDF.
  const timingRead = useRef(!!studio?.timing);
  const firstPdf = useRef(studio?.launch?.pdf);
  useEffect(() => {
    let cancelled = false;
    const transfer = timingRead.current ? new AbortController() : undefined;
    let pdfSession: ReturnType<typeof createDedicatedPdfLoadingTask> | null = null;

    async function loadPlan() {
      paintedSheet.current = null;
      setPartialPaint(false);
      if (!uri) {
        setLoading(false);
        setError(false);
        return;
      }
      setLoading(true);
      setError(false);
      pdfPageRef.current = null;
      imageRef.current = null;
      setPdfDocument(null);
      try {
        if (isImage) {
          const image = new Image();
          image.src = uri;
          await boundedRead(() => image.decode(), { timeoutMs: 20_000, retries: 0 });
          if (cancelled) return;
          imageRef.current = image;
          setPdfPageVersion(version => version + 1);
          return;
        }
        const pdf = await boundedRead(async signal => {
          const [pdfjs, source] = await Promise.all([
            loadPdfJs(), transfer ? firstPdf.current?.takePdf(uri, signal) ?? readTimingPdf(uri, signal) : { url: uri },
          ]);
          if (cancelled || signal.aborted) throw new Error('Ouverture annulée.');
          pdfSession = createDedicatedPdfLoadingTask(pdfjs, source, firstPdf.current?.takeWorker());
          signal.addEventListener('abort', () => { void pdfSession?.destroy()?.catch?.(() => {}); }, { once: true });
          return pdfSession.loadingTask.promise;
        }, { signal: transfer?.signal, timeoutMs: 20_000, retries: 0 });
        if (cancelled) return;
        setPdfDocument(pdf);
        // PDF.js resolves this passive notification only after every range
        // is local. Never call getData() to complete a partial download.
        const doc: LocalPlanPdf = pdf;
        void doc.getDownloadInfo().then(({ length }) => {
          if (!cancelled && Number.isSafeInteger(length) && length > 0 && length <= MAX_LOCAL_PLAN_BYTES) {
            completedPdf.current = { pdf: doc, length };
          }
        }).catch(() => undefined);
      } catch {
        if (cancelled) return;
        // A failed render is not an expired grant. Dropping the URL here
        // unmounts the reader, resetting any component-local retry budget.
        // Leave the grant alone until a deliberate retry. PDF.js errors can
        // contain a full signed URL, so never log the raw exception.
        setError(true);
        setLoading(false);
      }
    }

    void loadPlan();

    return () => {
      cancelled = true;
      transfer?.abort();
      completedPdf.current = null;
      pdfPageRef.current = null;
      imageRef.current = null;
      renderTaskRef.current?.cancel?.();
      const destroyResult = pdfSession?.destroy();
      if (destroyResult && typeof destroyResult.catch === 'function') {
        void destroyResult.catch(() => undefined);
      }
    };
  }, [retryVersion, uri, isImage]);

  useEffect(() => {
    if (!pdfDocument) return;
    let cancelled = false;
    renderTaskRef.current?.cancel?.();
    pdfPageRef.current = null;
    paintedSheet.current = null;
    setPartialPaint(false);
    setRenderReady(false);
    setLoading(true);
    setError(false);
    void boundedRead(() => pdfDocument.getPage(pageNumber), { timeoutMs: 20_000, retries: 0 }).then((page: any) => {
      if (cancelled) return;
      pdfPageRef.current = page;
      setPdfPageVersion(version => version + 1);
    }).catch(() => {
      if (cancelled) return;
      setLoading(false);
      setError(true);
    });
    return () => { cancelled = true; };
  }, [pdfDocument, pageNumber]);

  useEffect(() => {
    if (!pdfPageRef.current && !imageRef.current) return;
    if (fitModeRef.current !== 'fit') return;
    const frame = window.requestAnimationFrame(fitPdfToViewport);
    return () => window.cancelAnimationFrame(frame);
  }, [fitPdfToViewport, isFullscreen, pdfPageVersion]);

  useEffect(() => {
    const page = pdfPageRef.current;
    const image = imageRef.current;
    if ((!page && !image) || scale == null || !canvasRef.current) return;
    // Never draw a new sheet or fullscreen canvas at the previous fit first.
    if (fitModeRef.current === 'fit') {
      const fitted = currentFitScale();
      if (fitted !== scale) {
        setScale(fitted);
        return;
      }
    }
    let cancelled = false;

    const canvas = canvasRef.current;
    const source = image ?? page;
    const sheet = paintedSheet.current;
    const reuse = !!sheet && sheet.canvas === canvas && sheet.source === source &&
      sheet.key === previewCacheKey && sheet.page === pageNumber;
    const viewport = image
      ? { width: image.naturalWidth * scale, height: image.naturalHeight * scale }
      : page.getViewport({ scale });
    const { width, height } = viewport;
    // The canvas and all reserve pins scale together before any PDF.js work.
    setPageSize(old => old.width === width && old.height === height ? old : { width, height });
    const outputScale = Math.min(window.devicePixelRatio || 1, 2,
      8192 / width, 8192 / height, Math.sqrt(16_000_000 / (width * height)));
    const columns = Math.max(1, Math.floor(width * outputScale));
    const rows = Math.max(1, Math.floor(height * outputScale));
    if (reuse && canvas.width >= columns && canvas.height >= rows) return;
    if (!reuse) {
      paintedSheet.current = null;
      setPartialPaint(false);
      setRenderReady(false);
      setLoading(true);
      setError(false);
    }

    async function renderPdfPage() {
      // Preserve the current sheet during zoom. The temporary buffer only
      // exists for an upgrade in resolution, never for initial display.
      const target = reuse ? document.createElement('canvas') : canvas;
      try {
        const previousRenderTask = renderTaskRef.current;
        if (previousRenderTask) {
          previousRenderTask.cancel?.();
          await previousRenderTask.promise?.catch?.(() => undefined);
          if (cancelled) return;
        }
        target.width = columns;
        target.height = rows;
        const context = target.getContext('2d', { alpha: false, willReadFrequently: true });
        if (!context) throw new Error('Canvas PDF indisponible');
        if (image) {
          context.drawImage(image, 0, 0, columns, rows);
        } else {
          const renderContext = {
            canvas: target, canvasContext: context, viewport,
            transform: outputScale === 1 ? undefined : [outputScale, 0, 0, outputScale, 0, 0],
          };
          const renderTask = page.render(renderContext);
          renderTaskRef.current = renderTask;
          if (!reuse) {
            // Let users see completed drawing batches behind the loading
            // indicator. An incomplete sheet may never enter the preview cache.
            let batches = 0;
            renderTask.onContinue = (resume: () => void) => {
              if (cancelled) return;
              if (++batches === 2) setPartialPaint(true);
              resume();
            };
          }
          await renderTask.promise;
        }
        if (cancelled || canvasRef.current !== canvas) return;
        renderTaskRef.current = null;
        if (reuse) {
          const visible = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
          if (!visible) return;
          canvas.width = columns;
          canvas.height = rows;
          visible.drawImage(target, 0, 0);
        }
        if (previewCacheKey) paintedSheet.current = { key: previewCacheKey, page: pageNumber, source, canvas };
        setPartialPaint(false);
        setRenderReady(true);
        setLoading(false);
        if (
          pageNumber === 1 && !image && previewCacheKey && reportPreviewRef.current
          && capturedPreviewKeyRef.current !== previewCacheKey
          && capturingPreviewKeyRef.current !== previewCacheKey
        ) {
          capturingPreviewKeyRef.current = previewCacheKey;
          void rasterizePlanPreview(canvas).then(preview => {
            const active = paintedSheet.current;
            if (preview && canvas.isConnected && active?.canvas === canvas &&
                active.key === previewCacheKey && active.source === source && active.page === 1) {
              capturedPreviewKeyRef.current = previewCacheKey;
              onPreviewReady?.(preview);
            }
          }).catch(() => undefined).finally(() => {
            if (capturingPreviewKeyRef.current === previewCacheKey) {
              capturingPreviewKeyRef.current = '';
            }
          });
        }
      } catch (pdfError: any) {
        if (cancelled || pdfError?.name === 'RenderingCancelledException') return;
        if (!reuse) {
          setPartialPaint(false);
          setError(true);
          setLoading(false);
        }
      } finally {
        if (target !== canvas) { target.width = 0; target.height = 0; }
      }
    }

    // One high-resolution repaint after a zoom burst. Zoom-out and a
    // previously painted fit can use the existing, sharper image as-is.
    const timer = reuse ? window.setTimeout(() => { void renderPdfPage(); }, 140) : undefined;
    if (!reuse) void renderPdfPage();
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
      renderTaskRef.current?.cancel?.();
    };
  }, [isFullscreen, onPreviewReady, pageNumber, pdfPageVersion, previewCacheKey, scale]);

  function pagePointFromEvent(event: MouseEvent<HTMLDivElement> | PointerEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    return {
      x: planPercent(((event.clientX - rect.left) / rect.width) * 100),
      y: planPercent(((event.clientY - rect.top) / rect.height) * 100),
    };
  }

  function applyAnnotationSession(next: PlanAnnotationSession, persist = false) {
    const previous = annotationSessionRef.current;
    if (next === previous) return;
    annotationSessionRef.current = next;
    setAnnotationSession(next);
    if (persist && onAnnotationsChange && next.drawings !== previous.drawings) {
      setPendingAnnotationWrites(value => value + 1);
      void onAnnotationsChange([...next.drawings], previous.drawings).finally(() => {
        setPendingAnnotationWrites(value => value - 1);
      });
    }
  }

  function renderLiveDrawingSoon() {
    if (liveDrawingFrameRef.current != null) return;
    liveDrawingFrameRef.current = window.requestAnimationFrame(() => {
      liveDrawingFrameRef.current = null;
      const current = liveDrawingRef.current;
      setLiveDrawing(current ? { ...current, points: [...current.points] } : null);
    });
  }

  function cancelLiveDrawing(event?: PointerEvent<SVGSVGElement>) {
    if (event && drawingPointerRef.current !== event.pointerId) return;
    if (liveDrawingFrameRef.current != null) {
      window.cancelAnimationFrame(liveDrawingFrameRef.current);
      liveDrawingFrameRef.current = null;
    }
    if (event && event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture?.(event.pointerId);
    }
    drawingPointerRef.current = null;
    liveDrawingRef.current = null;
    setLiveDrawing(null);
  }

  function isPdfPanControl(target: EventTarget | null) {
    if (!(target instanceof Element)) return false;
    return Boolean(target.closest('button, a, input, select, textarea, [role="button"], [data-pdf-pan-ignore="true"]'));
  }

  function handleViewportPointerDown(event: PointerEvent<HTMLDivElement>) {
    if (annotationMode) return;
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    if (isPdfPanControl(event.target)) return;
    const viewport = viewportRef.current;
    if (!viewport || (viewport.scrollWidth <= viewport.clientWidth && viewport.scrollHeight <= viewport.clientHeight)) return;
    panStateRef.current = {
      active: true,
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      scrollLeft: viewport.scrollLeft,
      scrollTop: viewport.scrollTop,
      moved: false,
      captured: false,
    };
  }

  function handleViewportPointerMove(event: PointerEvent<HTMLDivElement>) {
    const panState = panStateRef.current;
    if (!panState.active || panState.pointerId !== event.pointerId) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    const deltaX = event.clientX - panState.startX;
    const deltaY = event.clientY - panState.startY;
    if (!panState.moved && Math.hypot(deltaX, deltaY) > 4) {
      panState.moved = true;
      panState.captured = true;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      setIsPanning(true);
    }
    if (!panState.moved) return;
    viewport.scrollLeft = panState.scrollLeft - deltaX;
    viewport.scrollTop = panState.scrollTop - deltaY;
    event.preventDefault();
  }

  function finishViewportPan(event: PointerEvent<HTMLDivElement>) {
    const panState = panStateRef.current;
    if (!panState.active || panState.pointerId !== event.pointerId) return;
    if (panState.moved) {
      suppressNextPageClickRef.current = true;
      window.setTimeout(() => {
        suppressNextPageClickRef.current = false;
      }, 120);
    }
    panStateRef.current = {
      active: false,
      captured: false,
      pointerId: -1,
      startX: 0,
      startY: 0,
      scrollLeft: 0,
      scrollTop: 0,
      moved: false,
    };
    if (panState.captured) event.currentTarget.releasePointerCapture?.(event.pointerId);
    setIsPanning(false);
  }

  async function handlePageClick(event: MouseEvent<HTMLDivElement>) {
    if (suppressNextPageClickRef.current) {
      suppressNextPageClickRef.current = false;
      return;
    }
    if (annotationMode || (partialPaint && !cachedPreview)) return;
    const { x, y } = pagePointFromEvent(event);
    const tapIntent = resolvePlanCanvasTapIntent({
      placementActive: Boolean(placementActive),
      moveMode,
      canMovePins: Boolean(canMovePins),
      focusedReserveId,
      canCreate: Boolean(canCreate),
      createModeActive: Boolean(createModeActive),
    });
    if (tapIntent === 'place-existing-pin') {
      onPlacePin?.(x, y);
      return;
    }
    if (tapIntent === 'move-focused-pin' && focusedReserveId) {
      setMoveMode(false);
      const moveResult = await Promise.resolve(onPinMove?.(focusedReserveId, x, y));
      if (moveResult === false) return;
      const preview: PinPlacementPreview = {
        id: `move-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        planId: 'current',
        x,
        y,
        label: 'Épingle déplacée',
      };
      setMovePreview(preview);
      if (movePreviewTimerRef.current) window.clearTimeout(movePreviewTimerRef.current);
      movePreviewTimerRef.current = window.setTimeout(() => setMovePreview(null), 850);
      return;
    }
    if (tapIntent === 'clear-focus') {
      setMoveMode(false);
      onClearFocus?.();
      return;
    }
    if (tapIntent === 'create-reserve') onCreateReserveAtPin?.(x, y);
  }

  function handleDrawPointerDown(event: PointerEvent<SVGSVGElement>) {
    if (!annotationMode || !canAnnotate) return;
    if (!event.isPrimary || (event.pointerType === 'mouse' && event.button !== 0)) return;
    event.preventDefault();
    event.stopPropagation();

    if (drawTool === 'select') {
      const drawingElement = event.target instanceof Element
        ? event.target.closest<SVGGElement>('[data-plan-drawing-id]')
        : null;
      applyAnnotationSession(selectPlanDrawing(annotationSessionRef.current, drawingElement?.dataset.planDrawingId ?? null));
      return;
    }

    if (drawTool === 'text' && !drawText.trim()) return;
    drawingPointerRef.current = event.pointerId;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const point = pagePointFromEvent(event);
    const started = beginPlanDrawing(annotationSessionRef.current, {
      id: `drawing-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      tool: drawTool,
      point,
      color: drawColor,
      strokeWidth: drawWidth,
      page: pageNumber,
      text: drawTool === 'text' ? drawText : undefined,
      fontSize: drawTool === 'text' ? 18 : undefined,
      opacity: drawTool === 'highlight' ? 0.28 : undefined,
    });
    liveDrawingRef.current = started.draft ? { ...started.draft, points: [...started.draft.points] } : null;
    setLiveDrawing(liveDrawingRef.current);
  }

  function handleDrawKeyDown(event: ReactKeyboardEvent<SVGSVGElement>) {
    const drawingElement = event.target instanceof Element
      ? event.target.closest<SVGGElement>('[data-plan-drawing-id]')
      : null;
    const drawingId = drawingElement?.dataset.planDrawingId;
    if ((event.key === 'Enter' || event.key === ' ') && drawingId) {
      event.preventDefault();
      applyAnnotationSession(selectPlanDrawing(annotationSessionRef.current, drawingId));
      return;
    }
    if ((event.key === 'Delete' || event.key === 'Backspace') && drawingId === annotationSessionRef.current.selectedId) {
      event.preventDefault();
      applyAnnotationSession(deletePlanDrawing(annotationSessionRef.current, drawingId), true);
    }
  }

  function handleDrawPointerMove(event: PointerEvent<SVGSVGElement>) {
    if (drawingPointerRef.current !== event.pointerId) return;
    event.preventDefault();
    if (!liveDrawingRef.current || liveDrawingRef.current.tool === 'text') return;
    const point = pagePointFromEvent(event);
    const current = liveDrawingRef.current;
    const last = current.points[current.points.length - 1];
    if (last && Math.abs(last.x - point.x) + Math.abs(last.y - point.y) < 0.1) return;
    if (current.tool === 'pen') current.points.push(point);
    else if (current.points.length === 1) current.points.push(point);
    else current.points[1] = point;
    renderLiveDrawingSoon();
  }

  function handleDrawPointerUp(event: PointerEvent<SVGSVGElement>) {
    if (drawingPointerRef.current !== event.pointerId) return;
    event.preventDefault();
    event.stopPropagation();
    const completed = liveDrawingRef.current;
    cancelLiveDrawing(event);
    if (!completed) return;
    const next = commitPlanDrawing({ ...annotationSessionRef.current, draft: completed }, {
      text: completed.text,
      fontSize: completed.fontSize,
      opacity: completed.opacity,
    });
    applyAnnotationSession(next, true);
  }

  function undoAnnotation() {
    applyAnnotationSession(undoPlanDrawing(annotationSessionRef.current), true);
  }

  function redoAnnotation() {
    applyAnnotationSession(redoPlanDrawing(annotationSessionRef.current), true);
  }

  function deleteSelectedAnnotation() {
    const selectedId = annotationSessionRef.current.selectedId;
    if (!selectedId) return;
    applyAnnotationSession(deletePlanDrawing(annotationSessionRef.current, selectedId), true);
  }

  function deletePageAnnotations() {
    if (!window.confirm(t('plans.drawingConfirmClearPage'))) return;
    applyAnnotationSession(deletePlanDrawingsForPage(annotationSessionRef.current, pageNumber), true);
  }

  function deleteAllAnnotations() {
    if (!window.confirm(t('plans.drawingConfirmClearAll'))) return;
    applyAnnotationSession(clearPlanDrawings(annotationSessionRef.current), true);
  }

  const activePreview = placementPreview ?? movePreview;
  const pageAnnotations = filterPlanDrawingsByPage(annotationSession.drawings, pageNumber);
  const selectedPageAnnotation = pageAnnotations.find(drawing => drawing.id === annotationSession.selectedId) ?? null;
  const zoomReady = !loading && !error && scale != null && pageSize.width > 0 && pageSize.height > 0;
  const zoomLabel = zoomReady && scale != null
    ? (scale < 0.0001 ? '<0.01%' : Number((scale * 100).toFixed(scale < 0.01 ? 2 : scale < 0.1 ? 1 : 0)) + '%')
    : '—';

  function changePlanZoom(direction: -1 | 1) {
    const viewport = viewportRef.current;
    const page = pageElementRef.current;
    if (!viewport || !page || !scale || !page.clientWidth || !page.clientHeight) return;
    const minimum = Math.min(0.08, (currentFitScale() ?? scale) / 2, scale);
    const next = direction === 1 ? Math.min(3, scale * 1.25) : Math.max(minimum, scale / 1.25);
    if (next === scale) return;
    const box = viewport.getBoundingClientRect();
    const sheet = page.getBoundingClientRect();
    const cx = box.left + viewport.clientLeft + viewport.clientWidth / 2 - sheet.left - page.clientLeft;
    const cy = box.top + viewport.clientTop + viewport.clientHeight / 2 - sheet.top - page.clientTop;
    zoomAnchorRef.current = {
      x: Math.max(0, Math.min(1, cx / page.clientWidth)),
      y: Math.max(0, Math.min(1, cy / page.clientHeight)),
    };
    fitModeRef.current = 'manual';
    setScale(next);
  }

  function retryPdfLoad() {
    fitModeRef.current = 'fit';
    setError(false);
    setPageSize({ width: 0, height: 0 });
    setScale(null);
    setRetryVersion(value => value + 1);
  }

  // A managed retry must acquire a new grant before opening the file.
  // Never start a second PDF.js task on the old URL in parallel.
  const retryFailedPlan = onManualMediaRetry ?? onRetryMedia ?? retryPdfLoad;
  const openingFailed = error || (!uri && mediaStatus === 'error');

  // Only the mounted PDF.js reader may supply bytes, never a cached
  // thumbnail. The analysis reader still verifies access and file identity.
  async function currentPdf(): Promise<Blob | undefined> {
    const local = completedPdf.current;
    const sheet = paintedSheet.current;
    if (!local || !sheet || !previewCacheKey || error || mediaStatus !== 'ready' || isImage) return;
    const visible = () => completedPdf.current === local && paintedSheet.current === sheet &&
      sheet.key === previewCacheKey && sheet.page === pageNumber && sheet.source === pdfPageRef.current &&
      sheet.canvas === canvasRef.current && sheet.canvas.isConnected && sheet.canvas.dataset.visible === 'true';
    if (!visible()) return;
    try {
      const bytes = await local.pdf.getData();
      if (!visible() || bytes.byteLength !== local.length || !(bytes.buffer instanceof ArrayBuffer)) return;
      const view = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
      return new Blob([view], { type: 'application/pdf' });
    } catch { return; } // A disposed worker falls back to the authorized file.
  }

  // Capture the bare sheet on demand. Annotations and pins are separate
  // overlays, and the reader loads its own authorized pins from /file.
  function currentPage(page: number): string | undefined {
    if (page !== pageNumber || !previewCacheKey || error || mediaStatus === 'error') return;
    const source = canvasRef.current;
    const sheet = paintedSheet.current;
    const cached = cachedImage.current;
    if (page === 1 && cached?.isConnected && cached.complete && cached.naturalWidth &&
        cached.src === cachedPreview?.url && cached.src.startsWith('blob:' + window.location.origin + '/')) {
      return cached.src;
    }
    if (!source?.isConnected || source.dataset.visible !== 'true' || !source.width || !source.height ||
        sheet?.key !== previewCacheKey || sheet.page !== page) return;
    try {
      const scale = Math.min(1, 1600 / Math.max(source.width, source.height));
      let canvas = source;
      if (scale < 1) {
        canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(source.width * scale));
        canvas.height = Math.max(1, Math.round(source.height * scale));
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;
        ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      }
      const image = canvas.toDataURL('image/jpeg', 0.88);
      return image.startsWith('data:image/jpeg;base64,/9j/') ? image : undefined;
    } catch { return; } // A protected canvas must not block the normal reader.
  }

  // The scoped PDF is usable only inside this mounted reader. Opening
  // a separate tab would detach it from expiry and account changes.
  const externalUri = allowExternalOpen ? uri : '';
  const pdfShell = (
    <PlanStudio selection={studio} mountedPdf={!studio?.timing && !isImage && renderReady ? currentPdf : undefined} lang={lang} planId={String(planContext.id)}
      projectId={planContext.projectId} url={uri} page={pageNumber} fullscreen={isFullscreen}
      locked={Boolean(annotationMode || moveMode || requestedPlacement || requestedCreateMode || error || pendingAnnotationWrites)}
      onPin={onPinClick}>
    {roomOverlay => (
    <div
      className={`${styles.webPdfShell} ${workspaceStyles.reader} ${isFullscreen ? styles.webPdfShellFullscreen : ''}`}
      role={isFullscreen ? 'dialog' : undefined}
      aria-modal={isFullscreen || undefined}
      aria-label={isFullscreen ? name : undefined}
    >
      <div className={styles.webPdfToolbar} data-web-pdf-toolbar role="group" aria-label={t('plans.readerTools')}>
        <div className={styles.webPdfToolbarPrimary} data-web-pdf-primary-actions>
          <div className={styles.webPdfZoomControls}>
            <button
              type="button"
              aria-label={t('plans.zoomOut')}
              disabled={!zoomReady}
              onClick={() => changePlanZoom(-1)}
            ><WorkspaceIcon name="minus" size={18} /></button>
            <strong aria-live="polite" aria-label={t('plans.zoomLevel')}>{zoomLabel}</strong>
            <button
              type="button"
              aria-label={t('plans.zoomIn')}
              disabled={!zoomReady}
              onClick={() => changePlanZoom(1)}
            ><WorkspaceIcon name="plus" size={18} /></button>
          </div>
          <PageAction task="plan" compact projectId={planContext.projectId}
            context={{ choice: planContext.id, page: pageNumber, label: name, currentPage,
              currentPdf: !isImage && renderReady ? currentPdf : undefined }} />
          <PageAction task="chat" compact projectId={planContext.projectId}
            context={{ ...planChatContext({ ...planContext, name }), page: pageCount > 1 ? pageNumber : undefined }} />
          {pageCount > 1 && (
            <div className={styles.webPdfZoomControls} role="group" aria-label={t('plans.pages')}>
              <button type="button" aria-label={t('plans.previousPage')} disabled={pageNumber <= 1 || loading} onClick={() => {
                cancelLiveDrawing();
                setMoveMode(false);
                setPageNumber(value => value - 1);
              }}><WorkspaceIcon name="back" size={18} /></button>
              <strong aria-live="polite">{pageNumber}/{pageCount}</strong>
              <button type="button" aria-label={t('plans.nextPage')} disabled={pageNumber >= pageCount || loading} onClick={() => {
                cancelLiveDrawing();
                setMoveMode(false);
                setPageNumber(value => value + 1);
              }}><WorkspaceIcon name="chevron" size={18} /></button>
            </div>
          )}
          <button type="button" disabled={!zoomReady} onClick={activatePdfFit} title={t('plans.fit')} aria-label={t('plans.fit')}>
            <span className={styles.webPdfToolbarIcon} aria-hidden="true"><WorkspaceIcon name="fit" size={18} /></span>
            <span className={styles.webPdfToolbarLabel}>{t('plans.fit')}</span>
          </button>
          <button
            ref={fullscreenButtonRef}
            type="button"
            onClick={() => {
              setActionMenuOpen(false);
              setIsFullscreen(value => !value);
            }}
            aria-pressed={isFullscreen}
            title={isFullscreen ? t('plans.reduce') : t('plans.bigPlan')}
            aria-label={isFullscreen ? t('plans.reduce') : t('plans.bigPlan')}
          >
            <span className={styles.webPdfToolbarIcon} aria-hidden="true"><WorkspaceIcon name={isFullscreen ? 'shrink' : 'expand'} size={18} /></span>
            <span className={styles.webPdfToolbarLabel}>{isFullscreen ? t('plans.reduce') : t('plans.bigPlan')}</span>
          </button>
          {canMovePins && focusedPin && (
            <button
              type="button"
              className={`${styles.webPdfToolbarDesktopAction} ${moveMode ? styles.webPdfToolbarActive : ''}`}
              aria-pressed={moveMode}
              onClick={() => {
                setMoveMode(value => !value);
                setAnnotationMode(false);
              }}
            >
              {moveMode ? t('plans.choosePinPosition') : t('plans.movePin')}
            </button>
          )}
          {canAnnotate && (
            <button
              type="button"
              className={`${styles.webPdfToolbarDesktopAction} ${annotationMode ? styles.webPdfToolbarActive : ''}`}
              aria-pressed={annotationMode}
              aria-controls={annotationMode ? `${actionMenuId}-drawing` : undefined}
              onClick={() => {
                setAnnotationMode(value => !value);
                setMoveMode(false);
              }}
            >
              {t('plans.drawing')}
            </button>
          )}
          {externalUri ? (
            <a className={styles.webPdfToolbarDesktopAction} href={externalUri} target="_blank" rel="noreferrer">
              {t('plans.openPdf')} <span className={styles.srOnly}>({t('plans.newTab')})</span>
            </a>
          ) : null}
        </div>
        {(externalUri || canAnnotate || (canMovePins && focusedPin)) && (
          <div ref={actionMenuRef} className={styles.webPdfActionMenu}>
            <button
              ref={actionMenuButtonRef}
              type="button"
              className={styles.webPdfActionMenuButton}
              aria-expanded={actionMenuOpen}
              aria-controls={actionMenuId}
              aria-label={t('plans.moreActions')}
              title={t('plans.moreActions')}
              aria-haspopup="true"
              onClick={() => setActionMenuOpen(value => !value)}
            >
              <span aria-hidden="true"><WorkspaceIcon name="more" size={18} /></span>
              <span className={styles.webPdfToolbarLabel}>{t('plans.moreActions')}</span>
            </button>
            {actionMenuOpen && (
              <div id={actionMenuId} className={styles.webPdfActionMenuPopover} role="group" aria-label={t('plans.moreActions')}>
                {canMovePins && focusedPin && (
                  <button
                    type="button"
                    className={`${styles.webPdfActionMenuCompactOnly} ${moveMode ? styles.webPdfToolbarActive : ''}`}
                    aria-pressed={moveMode}
                    onClick={() => {
                      setMoveMode(value => !value);
                      setAnnotationMode(false);
                      setActionMenuOpen(false);
                    }}
                  >
                    {moveMode ? t('plans.choosePinPosition') : t('plans.movePin')}
                  </button>
                )}
                {canAnnotate && (
                  <button
                    type="button"
                    className={`${styles.webPdfActionMenuCompactOnly} ${annotationMode ? styles.webPdfToolbarActive : ''}`}
                    aria-pressed={annotationMode}
                    aria-controls={annotationMode ? `${actionMenuId}-drawing` : undefined}
                    onClick={() => {
                      setAnnotationMode(value => !value);
                      setMoveMode(false);
                      setActionMenuOpen(false);
                    }}
                  >
                    {t('plans.drawing')}
                  </button>
                )}
                {externalUri ? (
                  <a className={styles.webPdfActionMenuCompactOnly} href={externalUri} target="_blank" rel="noreferrer" onClick={() => setActionMenuOpen(false)}>
                    {t('plans.openPdf')} <span className={styles.srOnly}>({t('plans.newTab')})</span>
                  </a>
                ) : null}
              </div>
            )}
          </div>
        )}
      </div>
      {canAnnotate && annotationMode && (
        <div
          id={`${actionMenuId}-drawing`}
          className={styles.webPdfAnnotateControls}
          role="region"
          aria-label={t('plans.drawingTools')}
        >
          <div className={styles.webPdfDrawingToolRail} role="toolbar" aria-label={t('plans.drawingTools')}>
            <button
              type="button"
              data-drawing-tool="select"
              aria-pressed={drawTool === 'select'}
              className={drawTool === 'select' ? styles.webPdfToolbarActive : ''}
              onClick={() => setDrawTool('select')}
            >
              {t('plans.drawingSelect')}
            </button>
            {PLAN_DRAWING_TOOLS.map(tool => (
              <button
                key={tool}
                type="button"
                data-drawing-tool={tool}
                aria-pressed={drawTool === tool}
                className={drawTool === tool ? styles.webPdfToolbarActive : ''}
                onClick={() => setDrawTool(tool)}
              >
                {t(`plans.drawingTool.${tool}`)}
              </button>
            ))}
          </div>
          <div className={styles.webPdfDrawingOptions}>
            <div className={styles.webPdfDrawingOptionGroup} role="group" aria-label={t('plans.drawingColor')}>
              {WEB_PLAN_DRAWING_COLORS.map(color => (
                <button
                  key={color.value}
                  type="button"
                  className={drawColor === color.value ? styles.webPdfColorButtonActive : styles.webPdfColorButton}
                  style={{ background: color.value }}
                  onClick={() => setDrawColor(color.value)}
                  aria-label={t(color.labelKey)}
                  aria-pressed={drawColor === color.value}
                />
              ))}
            </div>
            <div className={styles.webPdfDrawingOptionGroup} role="group" aria-label={t('plans.drawingWidth')}>
              {[1, 4, 8, 14].map(width => (
                <button
                  key={width}
                  type="button"
                  className={`${styles.webPdfWidthButton} ${drawWidth === width ? styles.webPdfToolbarActive : ''}`}
                  onClick={() => setDrawWidth(width)}
                  aria-label={t('plans.drawingWidthValue', { width })}
                  aria-pressed={drawWidth === width}
                >
                  {width}
                </button>
              ))}
            </div>
            {drawTool === 'text' ? (
              <label className={styles.webPdfDrawingTextField}>
                <span>{t('plans.drawingText')}</span>
                <input
                  value={drawText}
                  maxLength={80}
                  onChange={event => setDrawText(event.target.value)}
                  placeholder={t('plans.drawingTextPlaceholder')}
                />
              </label>
            ) : null}
          </div>
          <div className={styles.webPdfDrawingActions} role="group" aria-label={t('plans.drawingActions')}>
            <button type="button" disabled={!canUndoPlanDrawing(annotationSession)} onClick={undoAnnotation}>
              {t('plans.drawingUndo')}
            </button>
            <button type="button" disabled={!canRedoPlanDrawing(annotationSession)} onClick={redoAnnotation}>
              {t('plans.drawingRedo')}
            </button>
            <button type="button" disabled={!selectedPageAnnotation} onClick={deleteSelectedAnnotation}>
              {t('plans.drawingDeleteObject')}
            </button>
            <button type="button" disabled={pageAnnotations.length === 0} onClick={deletePageAnnotations}>
              {t('plans.drawingDeletePage')}
            </button>
            <button type="button" disabled={annotationSession.drawings.length === 0} onClick={deleteAllAnnotations}>
              {t('plans.drawingDeleteAll')}
            </button>
          </div>
        </div>
      )}
      {moveMode && focusedPin && (
        <div className={styles.webPdfMoveHint}>
          Cliquez sur le plan pour repositionner l'épingle {focusedPin.number}.
        </div>
      )}
      <div
        ref={viewportRef}
        className={`${styles.webPdfViewport} ${isPanning ? styles.webPdfViewportPanning : ''}`}
        data-web-pdf-viewport
        onPointerDown={handleViewportPointerDown}
        onPointerMove={handleViewportPointerMove}
        onPointerUp={finishViewportPan}
        onPointerCancel={finishViewportPan}
      >
        <div
          ref={pageElementRef}
          className={styles.webPdfPage}
          style={{ boxSizing: 'content-box', ...(pageSize.width && pageSize.height ? pageSize : {}) }}
          onClick={handlePageClick}
          aria-label={name}
          data-plan-render-state={renderReady ? 'ready' : cachedPreview ? 'preview' : 'loading'}
        >
          {cachedPreview && !renderReady ? (
            <img
              ref={cachedImage}
              className={styles.webPdfCachedPreview}
              src={cachedPreview.url}
              alt={`Aperçu hors ligne du plan ${name}`}
              data-plan-preview-source="cache"
            />
          ) : null}
          <canvas ref={canvasRef} className={styles.webPdfCanvas}
            style={partialPaint && !cachedPreview ? { opacity: 1 } : undefined}
            data-visible={renderReady ? 'true' : 'false'} />
          {(loading || (!uri && mediaStatus === 'resolving')) && !cachedPreview && (
            <div className={partialPaint ? styles.webPdfPreviewBadge : styles.webPdfLoading}
              role="status" aria-live="polite">
              {!partialPaint && <span className={styles.webPdfLoadingSpinner} aria-hidden="true" />}
              <strong>{t('plans.loadingPdf')}</strong>
            </div>
          )}
          {cachedPreview && !renderReady && (openingFailed || mediaStatus !== 'ready') ? (
            <div className={styles.webPdfPreviewBadge} role={openingFailed ? 'alert' : 'status'}
              onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
              {openingFailed ? <>
                {lang === 'es' ? 'Vista previa · No se pudo abrir el archivo' :
                  lang === 'en' ? 'Preview only · File failed to open' : 'Aperçu uniquement · Ouverture du fichier impossible'}
                {' '}<button type="button" onClick={retryFailedPlan}>{t('plans.retry')}</button>
              </> : lang === 'es' ? 'Sincronizando el plano…' : lang === 'en' ? 'Syncing drawing…' : 'Aperçu instantané · synchronisation du plan'}
            </div>
          ) : null}
          {openingFailed && !cachedPreview && (
            <div className={styles.webPdfError} role="alert" aria-live="assertive"
              onPointerDown={event => event.stopPropagation()} onClick={event => event.stopPropagation()}>
              <div className={styles.webPdfErrorContent}>
                <span className={styles.webPdfErrorIcon} aria-hidden="true">!</span>
                <strong>{t('plans.pdfUnavailable')}</strong>
                <span>{t('plans.pdfUnavailableBody')}</span>
                <button type="button" onClick={retryFailedPlan}>{t('plans.retry')}</button>
              </div>
            </div>
          )}
          <svg
            className={`${styles.webPdfAnnotationLayer} ${annotationMode ? styles.webPdfAnnotationLayerActive : ''}`}
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
            onPointerDown={handleDrawPointerDown}
            onPointerMove={handleDrawPointerMove}
            onPointerUp={handleDrawPointerUp}
            onPointerCancel={cancelLiveDrawing}
            onKeyDown={handleDrawKeyDown}
            aria-label={t('plans.drawingCanvas')}
          >
            {pageAnnotations.map((drawing, index) => renderWebPlanDrawing(
              drawing,
              drawing.id ?? `drawing-${index}`,
              drawing.id === annotationSession.selectedId,
              annotationMode && drawTool === 'select',
              `${t('plans.drawing')} · ${t(`plans.drawingTool.${drawing.tool}`)}`,
            ))}
            {liveDrawing && renderWebPlanDrawing(liveDrawing, 'live-drawing')}
          </svg>
          {renderReady && !annotationMode && roomOverlay}
          {activePreview && (
            <div
              key={activePreview.id}
              className={styles.pinPlacementPreview}
              style={{ left: `${activePreview.x}%`, top: `${activePreview.y}%` }}
            >
              <span>{activePreview.label}</span>
            </div>
          )}
          {pins.map((pin) => (
            <button
              key={pin.reserve.id}
              className={`${styles.pin} ${focusedReserveId === pin.reserve.id ? styles.pinFocused : ''}`}
              data-volume-marker="" data-studio-selected={studio?.selectedId === pin.reserve.id || undefined}
              style={{ left: `${pin.x}%`, top: `${pin.y}%`, '--plan-pin-color': pin.color, '--plan-pin-foreground': pin.textColor } as CSSProperties}
              title={openPinOnSingleTap ? `${pin.reserve.title} · ouvrir la réserve` : `${pin.reserve.title} · double-clic pour ouvrir la réserve`}
              aria-label={openPinOnSingleTap ? `Ouvrir la réserve de l'épingle ${pin.number}.` : `Sélectionner l'épingle ${pin.number}. Double-clic pour ouvrir la réserve.`}
              onClick={event => {
                event.stopPropagation();
                onPinClick(pin.reserve.id);
                if (openPinOnSingleTap) onPinOpen(pin.reserve.id);
              }}
              onDoubleClick={event => {
                event.stopPropagation();
                if (!openPinOnSingleTap) onPinOpen(pin.reserve.id);
              }}
            >
              <span>{pin.number}</span>
            </button>
          ))}
        </div>
      </div>
    </div>
    )}
    </PlanStudio>
  );

  if (isFullscreen && typeof document !== 'undefined') {
    return createPortal(pdfShell, document.body);
  }

  return pdfShell;
}

// A stable ticket excludes stale results even when switching from A to B and
// back to A. An expired or rejected request needs an explicit new attempt.
function useWebPdfAccess(claim: WebPdfClaim | null) {
  const { owner, site, id, ref, version } = claim ?? {};
  const [attempt, setAttempt] = useState(0);
  const ticket = useMemo(() => owner && site && id && ref && version
    ? { owner, site, id, ref, version, attempt } : null, [owner, site, id, ref, version, attempt]);
  const active = useRef<typeof ticket>(null);
  const [last, setLast] = useState<{ ticket: typeof ticket; access: WebPdfAccess } | null>(null);
  useEffect(() => {
    setLast(null);
    if (!ticket) return;
    active.current = ticket;
    const run = openWebPdf(ticket, async () => {
      const { data, error } = await supabaseBrowser.auth.getSession();
      return error ? null : data.session;
    }, access => {
      if (active.current === ticket) setLast({ ticket, access });
    });
    const { data: { subscription } } = supabaseBrowser.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT' || event === 'USER_UPDATED' || event === 'PASSWORD_RECOVERY' ||
          session?.user.id !== ticket.owner || session.user.is_anonymous) run.deny();
    });
    const hide = () => { if (document.hidden) run.deny(); };
    window.addEventListener('pagehide', run.deny);
    document.addEventListener('visibilitychange', hide);
    hide();
    return () => {
      active.current = null;
      run.close();
      subscription.unsubscribe();
      window.removeEventListener('pagehide', run.deny);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [ticket]);
  const access = ticket && last?.ticket === ticket ? last.access : null;
  const media = !ticket || (access?.status === 'ready' && access.expiresAt <= Date.now())
    ? { status: 'error' as const, url: '' } : access ?? { status: 'resolving' as const, url: '' };
  function retry() {
    if (!ticket || document.hidden || active.current !== ticket) return;
    active.current = null;
    setAttempt(attempt + 1);
  }
  return { media, retry };
}

// The legacy hook must stay mounted in the same order. No reference or
// plan hint is passed to it for a delegated PDF.
function useLegacyPlanMedia(planWorkspace: { shouldLoadDetailMedia: boolean }, selectedPlan: any,
  opening?:ReturnType<typeof startVolumeRead>) {
  const source = planWorkspace.shouldLoadDetailMedia
    ? String(selectedPlan?.uri ?? selectedPlan?.url ?? '').trim()
    : '';
  const joint=useCloudflareSheet(source,selectedPlan?.id,opening);
  const selectedPlanMediaSource = planWorkspace.shouldLoadDetailMedia && !joint ? source : '';
  const selectedPlanMedia = usePrivateMediaAccess(selectedPlanMediaSource, { priority: 'critical', planId: selectedPlan?.id });
  return {source,media:{...(joint??selectedPlanMedia),joint:!!joint}};
}

function PlansView({
  searchSheet,
  syncing,
  timingEnabled,
  chooseFirst,
  mediaProfile,
  mediaDelegated,
  reportProjectName,
  inspectionOrganizationId,
  onInspectionCreated,
  authUserId,
  progressContext,
  plans,
  reserves,
  companies,
  projects,
  selectedProject,
  selectedProjectId,
  selectedPlan,
  openLinkedPlan,
  setSelectedPlanId,
  onOpenReserve,
  placementReserve,
  onPlacementDone,
  onCreateReserve,
  onCreateReserveAtPin,
  onMoveReservePin,
  onUpdatePlanAnnotations,
  onCreatePlan,
  onUpdatePlan,
  onDeletePlanFile,
  onDeletePlan,
  onCreateRevision,
  onGeneratePlansPdf,
  generatingReport,
  defaultReportLanguage,
  onReportLanguageChange,
  editable,
  canCreatePlan,
  canDeletePlan,
  canMovePlanPins,
  canExportReports,
  saving,
}: any) {
  const { lang, locale, t } = useWebI18n();
  const workspaceCopy = PLAN_RESERVE_WORKSPACE_COPY[lang].plans;
  const navigation = useResponsiveWorkspaceNavigation({
    hasDetail: Boolean(selectedPlan),
    initialDetailOpen: Boolean(openLinkedPlan && selectedPlan),
    preserveDetailOnResize: true,
    forceDetailOpen: Boolean(placementReserve && selectedPlan),
  });
  // The direct chooser opens no unrelated private PDF, inspection
  // catalog or reservation photos behind the selection dialog.
  const [picked,setPicked]=useState(false);
  const choosing=!!chooseFirst && !picked && !openLinkedPlan && !placementReserve &&
    !navigation.isCompact && !!selectedPlan && navigation.showDetail;
  const planWorkspace=choosing ? {...navigation,shouldLoadDetailMedia:false} : navigation;
  const isCompactPlanView = planWorkspace.isCompact;
  const mobilePlanOpen = planWorkspace.detailOpen;
  const [buildingQuery, setBuildingQuery] = useState('');
  const [selectedBuildingKey, setSelectedBuildingKey] = useState('all');
  const [activeFamilyKey, setActiveFamilyKey] = useState('all');
  const [buildingFamilyMenuOpen, setBuildingFamilyMenuOpen] = useState(false);
  const [buildingFamilyMenuQuery, setBuildingFamilyMenuQuery] = useState('');
  const [expandedBuildingKeys, setExpandedBuildingKeys] = useState<Set<string>>(() => new Set());
  const [compactExpandedBuildingKey, setCompactExpandedBuildingKey] = useState<string | null>(null);
  const [mobileBuildingLimit, setMobileBuildingLimit] = useState(WEB_PLAN_MOBILE_BUILDING_BATCH_SIZE);
  const [recentBuildingKeys, setRecentBuildingKeys] = useState<string[]>(() => readStoredStringList(WEB_RECENT_BUILDINGS_KEY));
  const [selectedPlanReserveId, setSelectedPlanReserveId] = useState<string | null>(null);
  const [studioMode, setStudioMode] = useState<StudioMode>('plan');
  const [launch,setLaunch]=useState<ReturnType<typeof startVolumeRead>>();
  const [splitTiming, setSplitTiming] = useState<PlanTiming>();
  useEffect(()=>{
    if(!launch)return;
    const clear=()=>{launch.dispose();setLaunch(value=>value===launch?undefined:value);};
    const hide=()=>{if(document.hidden)clear();};
    window.addEventListener('pagehide',clear);
    document.addEventListener('visibilitychange',hide);
    hide();
    return ()=>{
      launch.dispose();
      window.removeEventListener('pagehide',clear);
      document.removeEventListener('visibilitychange',hide);
    };
  },[launch]);
  const [panelPreference, setPlanReservePanelOpen] = useState<boolean | undefined>();
  const [showLate, setShowLate] = useState(false);
  const [issuePreview, setIssuePreview] = useState(false);
  const compactStudio = useMediaQuery('(max-width: 959px) and (orientation: landscape), (max-width: 959px) and (max-height: 739px), (max-width: 359px), (max-height: 480px)');
  // Avoid mounting all issue photos while opening both readers.
  const planReservePanelOpen = panelPreference ?? (!choosing && !isCompactPlanView && studioMode !== 'split' && !(launch && studioMode==='plan'));
  function changeStudioMode(next: StudioMode) {
    if(next==='plan')setLaunch(undefined);
    if (next === 'split' || studioMode === 'split') setPlanReservePanelOpen(undefined);
    setStudioMode(next);
  }
  const [libraryCollapsed, setLibraryCollapsed] = useState(true);
  const planLibraryId = useId();
  const libraryHidden = Boolean(libraryCollapsed && selectedPlan && !isCompactPlanView);
  const [planReserveNavigatorState, setPlanReserveNavigatorState] = useState(() => createPlanReserveNavigatorState('none'));
  const [focusedPlanReserveId, setFocusedPlanReserveId] = useState<string | null>(null);
  const planReservePanelId = useId();
  const planReserveHeadingId = useId();
  const [pinPlacementPreview, setPinPlacementPreview] = useState<PinPlacementPreview | null>(null);
  const plansPdfContext = JSON.stringify([authUserId, selectedProjectId, selectedPlan?.id]);
  const [plansPdfOpenFor, setPlansPdfOpenFor] = useState<string | null>(null);
  const [planModalMode, setPlanModalMode] = useState<'create' | 'edit' | 'revision' | null>(null);
  const [planDraft, setPlanDraft] = useState<any>({});
  const [planFile, setPlanFile] = useState<File | null>(null);
  const [migrateRevisionReserves, setMigrateRevisionReserves] = useState(true);
  const [planActionsOpen, setPlanActionsOpen] = useState(false);
  const [progressOpen, setProgressOpen] = useState(false);
  const [progressAction,setProgressAction] = useState<{planId:string;workId:string;blockerId:string}|null>(null);
  const [pinCreateMode, setPinCreateMode] = useState(false);
  const [cachedPlanPreview, setCachedPlanPreview] = useState<{
    ownerId: string;
    key: string;
    url: string;
    width: number;
    height: number;
  } | null>(null);
  const activePreviewOwnerRef = useRef(authUserId);
  activePreviewOwnerRef.current = authUserId;
  const pinPlacementTimerRef = useRef<number | null>(null);
  const planCanCreate = Boolean(canCreatePlan ?? editable);
  const planCanDelete = Boolean(canDeletePlan);
  const planCanMovePins = Boolean(canMovePlanPins ?? editable);
  const mediaOrg = webPdfPilot(inspectionOrganizationId, selectedPlan?.organization_id);
  const pilotPdf = mediaOrg && !!selectedPlan && (isPdfPlan(selectedPlan) ||
    !['image','dxf'].includes(selectedPlan.file_type));
  // Global reports may include a pilot PDF even with an image selected.
  const planCanExport = Boolean(canExportReports) && !mediaOrg;
  const hasPlanActions = planCanCreate || planCanDelete;

  useEffect(() => {
    if (!isCompactPlanView || mobilePlanOpen || plans.length === 0) return;
    return warmPdfJsWhenIdle();
  }, [isCompactPlanView, mobilePlanOpen, plans.length]);

  useEffect(() => {
    setLibraryCollapsed(true);
    setMobileBuildingLimit(WEB_PLAN_MOBILE_BUILDING_BATCH_SIZE);
    setCompactExpandedBuildingKey(null);
    setSelectedBuildingKey('all');
    setBuildingQuery('');
    setActiveFamilyKey('all');
    setBuildingFamilyMenuOpen(false);
    setBuildingFamilyMenuQuery('');
  }, [selectedProjectId]);

  const projectForDraft = projects.find((project: any) => project.id === (planDraft.chantier_id || selectedProjectId)) ?? selectedProject ?? projects[0] ?? null;
  const draftBuildings = projectBuildings(projectForDraft);
  const draftBuilding = draftBuildings.find((building: any) => building.id === planDraft.building_id) ?? null;
  const draftLevels = Array.isArray(draftBuilding?.levels) ? draftBuilding.levels : [];
  const splitRequest=launch && !pilotPdf && authUserId && selectedPlan?.file_type==='pdf' &&
    !selectedPlan.deleted_at && !selectedPlan.file_deleted_at && selectedPlan.is_latest_revision!==false &&
    !selectedPlan.replaced_by_plan_id && launch.matches({
      userId:authUserId,lang,projectId:getChantierId(selectedPlan),planId:String(selectedPlan.id),page:1,
      revision:String(selectedPlan.uri||selectedPlan.url),version:selectedPlan.uploaded_at ? JSON.stringify([selectedPlan.uploaded_at,selectedPlan.revision_number]) : undefined,
    }) ? launch : undefined;
  const jointRead = process.env.NEXT_PUBLIC_VERCEL_ENV==='preview' ? splitRequest : undefined;
  const legacyMedia = useLegacyPlanMedia(planWorkspace, pilotPdf ? null : selectedPlan, jointRead);
  const delegatedMedia = useWebPdfAccess(pilotPdf && planWorkspace.shouldLoadDetailMedia
    ? webPdfClaim(authUserId, mediaProfile, selectedPlan, mediaDelegated) : null);
  const hasMediaSource = pilotPdf ? planWorkspace.shouldLoadDetailMedia : !!legacyMedia.source;
  const selectedPlanMedia = pilotPdf ? delegatedMedia.media : legacyMedia.media;
  const retrySelectedMedia = pilotPdf ? delegatedMedia.retry
    : jointRead && legacyMedia.media.joint ? () => {
        if(!authUserId || !selectedPlan)return;
        setLaunch(startVolumeRead({userId:authUserId,projectId:getChantierId(selectedPlan),planId:String(selectedPlan.id),lang,
          revision:String(selectedPlan.uri||selectedPlan.url),version:JSON.stringify([selectedPlan.uploaded_at,selectedPlan.revision_number]),page:1}));
      }
    : isRegistryBackedRef(legacyMedia.source)
      ? () => retryPrivateMedia(legacyMedia.source, { priority: 'critical' })
      : undefined;
  const selectedPlanResolvedUri = selectedPlanMedia.url;
  const selectedPlanPreviewKey = selectedPlan && !pilotPdf
    ? [selectedPlan.id, selectedPlan.revision_code ?? selectedPlan.revisionCode ?? '', legacyMedia.source].join(':')
    : '';
  const selectedPlanReportSource = selectedPlan && !pilotPdf ? getPlanReportUri(selectedPlan) : '';
  const selectedPlanReportSignature = selectedPlan && !pilotPdf
    ? getPlanReportCacheKey(selectedPlan, selectedPlanReportSource, 720)
    : '';
  const activeCachedPlanPreview = !pilotPdf && !timingEnabled && cachedPlanPreview && cachedPlanPreview.ownerId === authUserId
    && cachedPlanPreview.key === selectedPlanPreviewKey
    ? cachedPlanPreview
    : null;

  useEffect(() => {
    let cancelled = false;
    let objectUrl = '';
    setCachedPlanPreview(null);
    if (timingEnabled || !authUserId || !selectedPlanPreviewKey || selectedPlan?.file_type !== 'pdf') return;
    void readPlanPreview({ userId: authUserId, planKey: selectedPlanPreviewKey }).then(preview => {
      if (cancelled || !preview) return;
      primePlanReportCacheFromPreview(selectedPlan, selectedPlanReportSource, preview.blob, 720);
      objectUrl = URL.createObjectURL(preview.blob);
      setCachedPlanPreview({ ownerId: authUserId, key: selectedPlanPreviewKey, url: objectUrl, width: preview.width, height: preview.height });
    });
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [timingEnabled, authUserId, selectedPlan?.file_type, selectedPlanPreviewKey, selectedPlanReportSignature, selectedPlanReportSource]);

  const savePlanPreview = useCallback((preview: PlanPreviewRecord) => {
    if (!authUserId || activePreviewOwnerRef.current !== authUserId || !selectedPlanPreviewKey) return;
    primePlanReportCacheFromPreview(selectedPlan, selectedPlanReportSource, preview.blob, 720);
    void writePlanPreview({
      userId: authUserId,
      planKey: selectedPlanPreviewKey,
      ...preview,
    });
  }, [authUserId, selectedPlanPreviewKey, selectedPlanReportSignature, selectedPlanReportSource]);
  const cacheSelectedPlanPreview = timingEnabled ? undefined : savePlanPreview;

  function makePlanDraft(mode: 'create' | 'edit' | 'revision', plan?: any) {
    const baseProjectId = plan?.chantier_id ?? plan?.chantierId ?? (selectedProjectId !== 'all' ? selectedProjectId : selectedProject?.id ?? projects[0]?.id ?? '');
    const baseName = mode === 'create'
      ? ''
      : mode === 'revision'
        ? String(plan?.name ?? '')
        : String(plan?.name ?? '');
    return {
      id: mode === 'edit' ? plan?.id : undefined,
      chantier_id: baseProjectId,
      name: baseName,
      building: String(plan?.building ?? '').trim(),
      level: String(plan?.level ?? '').trim(),
      building_id: plan?.building_id ?? plan?.buildingId ?? '',
      level_id: plan?.level_id ?? plan?.levelId ?? '',
      revision_code: mode === 'revision' ? '' : String(plan?.revision_code ?? '').trim(),
      revision_note: mode === 'revision' ? '' : String(plan?.revision_note ?? '').trim(),
    };
  }

  function openPlanModal(mode: 'create' | 'edit' | 'revision', plan?: any) {
    setPlanDraft(makePlanDraft(mode, plan ?? selectedPlan));
    setPlanFile(null);
    setMigrateRevisionReserves(true);
    setPlanModalMode(mode);
  }

  function updatePlanDraftProject(projectId: string) {
    const project = projects.find((item: any) => item.id === projectId);
    const buildings = projectBuildings(project);
    const firstBuilding = buildings[0] ?? null;
    const firstLevel = firstBuilding?.levels?.[0] ?? null;
    setPlanDraft((prev: any) => ({
      ...prev,
      chantier_id: projectId,
      building_id: firstBuilding?.id ?? '',
      building: firstBuilding?.name ?? '',
      level_id: firstLevel?.id ?? '',
      level: firstLevel?.name ?? '',
    }));
  }

  function updatePlanDraftBuilding(buildingId: string) {
    const building = draftBuildings.find((item: any) => item.id === buildingId);
    const firstLevel = building?.levels?.[0] ?? null;
    setPlanDraft((prev: any) => ({
      ...prev,
      building_id: building?.id ?? '',
      building: building?.name ?? '',
      level_id: firstLevel?.id ?? '',
      level: firstLevel?.name ?? '',
    }));
  }

  function updatePlanDraftLevel(levelId: string) {
    const level = draftLevels.find((item: any) => item.id === levelId);
    setPlanDraft((prev: any) => ({
      ...prev,
      level_id: level?.id ?? '',
      level: level?.name ?? '',
    }));
  }

  async function submitPlanModal(event: React.FormEvent) {
    event.preventDefault();
    if (!planModalMode) return;
    if (!planCanCreate) return;
    const patch = {
      chantier_id: planDraft.chantier_id,
      name: String(planDraft.name ?? '').trim(),
      building: String(planDraft.building ?? '').trim() || null,
      level: String(planDraft.level ?? '').trim() || null,
      building_id: planDraft.building_id || null,
      level_id: planDraft.level_id || null,
      revision_code: String(planDraft.revision_code ?? '').trim() || null,
      revision_note: String(planDraft.revision_note ?? '').trim() || null,
    };
    let result: any = null;
    if (planModalMode === 'create') {
      result = await onCreatePlan?.(patch, planFile);
    } else if (planModalMode === 'edit' && selectedPlan) {
      result = await onUpdatePlan?.(selectedPlan, patch, planFile);
    } else if (planModalMode === 'revision' && selectedPlan) {
      result = await onCreateRevision?.(selectedPlan, patch, planFile, migrateRevisionReserves);
    }
    if (result) setPlanModalMode(null);
  }

  async function handleDeleteSelectedPlanFile() {
    if (!planCanDelete || !selectedPlan?.uri) return;
    const confirmed = window.confirm(`Supprimer le fichier du plan "${selectedPlan.name}" ? Le plan restera dans la liste.`);
    if (!confirmed) return;
    await onDeletePlanFile?.(selectedPlan);
  }
  const planReserves = useMemo(
    () => selectedPlan ? reserves.filter((r: any) => getReservePlanId(r) === String(selectedPlan.id)) : [],
    [reserves, selectedPlan?.id],
  );
  const displayPlanReserves = useMemo(
    () => planReserves.filter((reserve: any) => shouldNumberReserveOnPlan(reserve, selectedPlanReserveId ?? focusedPlanReserveId)),
    [focusedPlanReserveId, planReserves, selectedPlanReserveId],
  );
  const planReserveNavigatorScopeKey = selectedPlan ? String(selectedPlan.id) : 'none';
  const syncedPlanReserveNavigatorState = syncPlanReserveNavigatorScope(
    planReserveNavigatorState,
    planReserveNavigatorScopeKey,
  );
  const planReserveNavigator = useMemo(
    () => buildPlanReserveNavigatorModel(displayPlanReserves, syncedPlanReserveNavigatorState, {
      compact: isCompactPlanView,
      selectedId: selectedPlanReserveId,
      getNumber: reserve => storedPlanNumber(reserve),
    }),
    [
      displayPlanReserves,
      isCompactPlanView,
      selectedPlanReserveId,
      syncedPlanReserveNavigatorState,
    ],
  );
  const exportableProjectReserves = useMemo(
    () => reserves.filter((reserve: any) => !isReserveArchived(reserve) && !isReserveDeleted(reserve)),
    [reserves],
  );
  const selectedPlanReserve = planReserves.find((reserve: any) => reserve.id === selectedPlanReserveId) ?? null;
  const selectedPlanBuildingKey = selectedPlan ? getPlanBuildingKey(selectedPlan) : 'all';
  const openPlanIssues = useMemo(() => reserves.filter(canReviewReserve), [reserves]);
  const reserveCountByPlanId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const reserve of openPlanIssues) {
      const id = getReservePlanId(reserve);
      if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }, [openPlanIssues]);
  const switchPlans = useMemo(() => {
    const project = projects.find((item: any) => item.id === getChantierId(selectedPlan));
    return plans.filter((plan: any) => getChantierId(plan) === getChantierId(selectedPlan)
      && (plan.id === selectedPlan?.id || (!plan.deleted_at && plan.is_latest_revision !== false)))
      .map((plan: any) => {
        const location = getPlanDisplayLocation(plan, project);
        const source = String(plan.uri ?? plan.url ?? '').trim();
        return {
          ...location, id: String(plan.id), project: String(getChantierId(plan)),
          building: location.building === 'Sans bâtiment' ? '' : location.building,
          name: String(plan.name ?? ''), revision: String(plan.revision_code ?? plan.revisionCode ?? ''),
          version: plan.uploaded_at ? JSON.stringify([plan.uploaded_at, plan.revision_number]) : undefined,
          source: plan.file_deleted_at || (webPdfPilot(inspectionOrganizationId, plan.organization_id) &&
            (isPdfPlan(plan, source) || !['image','dxf'].includes(plan.file_type))) ? '' : source,
          type: isPdfPlan(plan, source) ? 'pdf' : String(plan.file_type ?? plan.fileType ?? ''),
          count: reserveCountByPlanId.get(String(plan.id)) ?? 0,
        };
      });
  }, [plans, projects, selectedPlan, reserveCountByPlanId, inspectionOrganizationId]);
  const activeSheet = switchPlans.find((plan: { id: string }) => plan.id === String(selectedPlan?.id));
  const planLibrary = useMemo(
    () => buildPlanLibraryModel(plans, openPlanIssues, locale),
    [locale, plans, openPlanIssues],
  );
  const buildingGroups = planLibrary.groups;
  const buildingFamilies = planLibrary;
  const orderedBuildingFamilies = useMemo(
    () => [...buildingFamilies.families].sort((a, b) => (
      b.groups.length - a.groups.length
      || a.label.localeCompare(b.label, 'fr', { numeric: true, sensitivity: 'base' })
    )),
    [buildingFamilies.families],
  );
  const buildingFamilyOptions = useMemo(() => (
    buildingFamilies.useGrouping
      ? [
          { key: 'all', label: 'Tous', count: buildingGroups.length },
          ...orderedBuildingFamilies.map(family => ({
            key: family.key,
            label: family.label,
            count: family.groups.length,
          })),
        ]
      : []
  ), [buildingFamilies.useGrouping, buildingGroups.length, orderedBuildingFamilies]);
  const primaryBuildingFamilyOptions = useMemo(() => {
    const primary = buildingFamilyOptions.slice(0, 4);
    const active = buildingFamilyOptions.find(option => option.key === activeFamilyKey);
    if (!active || primary.some(option => option.key === active.key)) return primary;
    return [primary[0], ...primary.slice(1, 3), active].filter(Boolean) as typeof buildingFamilyOptions;
  }, [activeFamilyKey, buildingFamilyOptions]);
  const visibleBuildingFamilyKeys = useMemo(
    () => new Set(primaryBuildingFamilyOptions.map(option => option.key)),
    [primaryBuildingFamilyOptions],
  );
  const hiddenBuildingFamilyOptions = useMemo(
    () => buildingFamilyOptions.filter(option => option.key !== 'all' && !visibleBuildingFamilyKeys.has(option.key)),
    [buildingFamilyOptions, visibleBuildingFamilyKeys],
  );
  const filteredHiddenBuildingFamilyOptions = useMemo(() => {
    const query = normalizeSearchText(buildingFamilyMenuQuery);
    if (!query) return hiddenBuildingFamilyOptions;
    return hiddenBuildingFamilyOptions.filter(option => normalizeSearchText(option.label).includes(query));
  }, [buildingFamilyMenuQuery, hiddenBuildingFamilyOptions]);
  useEffect(() => {
    const activeFamilyUnavailable = activeFamilyKey !== 'all' && (
      !buildingFamilies.useGrouping
      || !buildingFamilies.families.some(family => family.key === activeFamilyKey)
    );
    if (activeFamilyUnavailable) {
      setActiveFamilyKey('all');
      setMobileBuildingLimit(WEB_PLAN_MOBILE_BUILDING_BATCH_SIZE);
      setCompactExpandedBuildingKey(null);
    }
  }, [activeFamilyKey, buildingFamilies]);
  useEffect(() => {
    if (buildingQuery.trim() || !buildingFamilies.useGrouping) {
      setBuildingFamilyMenuOpen(false);
      setBuildingFamilyMenuQuery('');
    }
  }, [buildingFamilies.useGrouping, buildingQuery]);
  const handleBuildingQueryChange = (value: string) => {
    setBuildingQuery(value);
    setMobileBuildingLimit(WEB_PLAN_MOBILE_BUILDING_BATCH_SIZE);
    setCompactExpandedBuildingKey(null);
  };
  const handleSelectBuildingFamily = (key: string) => {
    setActiveFamilyKey(key);
    setBuildingFamilyMenuOpen(false);
    setBuildingFamilyMenuQuery('');
    setMobileBuildingLimit(WEB_PLAN_MOBILE_BUILDING_BATCH_SIZE);
    setCompactExpandedBuildingKey(null);
  };
  const filteredBuildingGroups = useMemo(
    () => filterPlanLibraryGroups(planLibrary, buildingQuery, activeFamilyKey),
    [activeFamilyKey, buildingQuery, planLibrary],
  );
  const totalReserveCount = planLibrary.reserveCount;
  const hasBuildingSearch = Boolean(buildingQuery.trim());
  const recentBuildingGroups = recentBuildingKeys
    .map(key => buildingGroups.find(group => group.key === key))
    .filter(Boolean)
    .slice(0, 3) as typeof buildingGroups;
  const hasBuildingFamilyFilter = buildingFamilies.useGrouping && activeFamilyKey !== 'all';
  const showCompactRecentRail = isCompactPlanView && !hasBuildingSearch && !hasBuildingFamilyFilter;
  const compactSelectedBuildingKey = compactExpandedBuildingKey
    ? (selectedPlanBuildingKey === 'all' ? null : selectedPlanBuildingKey)
    : selectedBuildingKey !== 'all'
      ? selectedBuildingKey
      : (selectedPlanBuildingKey === 'all' ? null : selectedPlanBuildingKey);
  const compactBuildingOrder = useMemo(() => orderCompactBuildingGroups(
    filteredBuildingGroups,
    {
      selectedKey: compactSelectedBuildingKey,
      expandedKey: compactExpandedBuildingKey,
      recentKeys: recentBuildingKeys.slice(0, 3),
      showRecentRail: showCompactRecentRail,
    },
  ), [
    compactExpandedBuildingKey,
    compactSelectedBuildingKey,
    filteredBuildingGroups,
    recentBuildingKeys,
    showCompactRecentRail,
  ]);
  const compactBuildingBatch = takeCompactBuildingBatch(
    compactBuildingOrder.mainGroups,
    compactBuildingOrder.recentGroups.length,
    mobileBuildingLimit,
  );
  const visibleBuildingGroups = isCompactPlanView
    ? compactBuildingBatch.visibleMainGroups
    : filteredBuildingGroups;
  const visibleBuildingCount = isCompactPlanView
    ? compactBuildingBatch.visibleCount
    : filteredBuildingGroups.length;
  const hiddenBuildingGroupCount = isCompactPlanView
    ? compactBuildingBatch.hiddenCount
    : 0;
  const displayedRecentBuildingGroups = isCompactPlanView
    ? compactBuildingOrder.recentGroups
    : recentBuildingGroups;
  useEffect(() => {
    setSelectedPlanReserveId(null);
    setPlanReservePanelOpen(undefined);
    setStudioMode('plan');
    setShowLate(false);
    setIssuePreview(false);
    setFocusedPlanReserveId(null);
    setPinPlacementPreview(null);
    setPlanActionsOpen(false);
    setProgressOpen(progressAction?.planId===selectedPlan?.id);
    if(progressAction?.planId!==selectedPlan?.id)setProgressAction(null);
    setPinCreateMode(false);
  }, [selectedPlan?.id]);
  useEffect(() => {
    setPlanReserveNavigatorState(previous => syncPlanReserveNavigatorScope(
      previous,
      planReserveNavigatorScopeKey,
    ));
  }, [planReserveNavigatorScopeKey]);
  useEffect(() => {
    if (!focusedPlanReserveId) return;
    const timer = window.setTimeout(() => setFocusedPlanReserveId(null), 7000);
    return () => window.clearTimeout(timer);
  }, [focusedPlanReserveId]);
  useEffect(() => {
    return () => {
      if (pinPlacementTimerRef.current) window.clearTimeout(pinPlacementTimerRef.current);
    };
  }, []);
  const rememberBuildingGroup = (key: string) => {
    if (!key || key === 'all') return;
    setRecentBuildingKeys(prev => {
      const next = [key, ...prev.filter(item => item !== key)].slice(0, 5);
      if (typeof window !== 'undefined') window.localStorage.setItem(WEB_RECENT_BUILDINGS_KEY, JSON.stringify(next));
      return next;
    });
  };
  const openPlanFromNavigator = (planId: string) => {
    setSelectedPlanId(planId);
    if (isCompactPlanView) planWorkspace.openDetail();
  };
  const handleSelectBuildingGroup = (group: { key: string; plans: any[]; displayPlans?: any[] }) => {
    if (isCompactPlanView) {
      const nextExpandedKey = toggleCompactBuildingKey(compactExpandedBuildingKey, group.key);
      setCompactExpandedBuildingKey(nextExpandedKey);
      setSelectedBuildingKey(nextExpandedKey ?? 'all');
      return;
    }

    rememberBuildingGroup(group.key);
    setSelectedBuildingKey(group.key);
    setExpandedBuildingKeys(prev => {
      const next = new Set(prev);
      next.add(group.key);
      return next;
    });
    const sourcePlans = group.displayPlans?.length ? group.displayPlans : group.plans;
    if (!sourcePlans.some(plan => plan.id === selectedPlan?.id) && sourcePlans[0]) {
      openPlanFromNavigator(String(sourcePlans[0].id));
    }
  };
  const openReserveFromPin = (reserveId: string) => {
    onOpenReserve(reserveId);
  };
  const assignOrCreatePinAt = (x: number, y: number) => {
    if (!selectedPlan) return;
    setPinCreateMode(false);
    const nextX = planPercent(x);
    const nextY = planPercent(y);
    const preview: PinPlacementPreview = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      planId: selectedPlan.id,
      x: nextX,
      y: nextY,
      label: 'Nouvelle épingle',
    };
    setPinPlacementPreview(preview);
    if (pinPlacementTimerRef.current) window.clearTimeout(pinPlacementTimerRef.current);
    if (!planCanCreate) return;
    pinPlacementTimerRef.current = window.setTimeout(() => {
      setPinPlacementPreview(null);
      onCreateReserveAtPin(selectedPlan, { planId: selectedPlan.id, x: nextX, y: nextY });
    }, 520);
  };
  // Mode « placement » : localiser une réserve EXISTANTE sans épingle. Un clic
  // sur le plan pose sa pastille (aperçu bref, puis enregistrement via
  // onMoveReservePin qui écrit plan_id/plan_x/plan_y).
  const placementActive = Boolean(placementReserve && planCanMovePins && selectedPlan);
  const placeExistingPinAt = (x: number, y: number) => {
    if (!selectedPlan || !placementReserve) return;
    const nextX = planPercent(x);
    const nextY = planPercent(y);
    const preview: PinPlacementPreview = {
      id: `place-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      planId: selectedPlan.id,
      x: nextX,
      y: nextY,
      label: 'Pastille placée',
    };
    setPinPlacementPreview(preview);
    if (pinPlacementTimerRef.current) window.clearTimeout(pinPlacementTimerRef.current);
    const target = placementReserve;
    const targetPlan = selectedPlan;
    pinPlacementTimerRef.current = window.setTimeout(async () => {
      setPinPlacementPreview(null);
      // On sort du mode placement AVANT l'enregistrement async : un nouveau clic
      // pendant la sauvegarde ne peut donc pas relancer un second write. En cas
      // d'échec, moveReservePinWeb annule l'optimistic update et affiche l'erreur
      // (la réserve reste sans épingle, l'utilisateur peut relancer le flux).
      onPlacementDone?.();
      const ok = await onMoveReservePin?.(target, targetPlan, nextX, nextY);
      if (ok !== false) {
        setFocusedPlanReserveId(target.id);
        setSelectedPlanReserveId(target.id);
      }
    }, 450);
  };
  const planPins = useMemo(() => displayPlanReserves
    .map((reserve: any) => {
      const color = getReservePinColor(reserve, companies ?? []);
      return {
        reserve,
        number: storedPlanNumber(reserve) ?? '…',
        x: normalizePlanPercent(reserve.plan_x),
        y: normalizePlanPercent(reserve.plan_y),
        color,
        textColor: getPlanReserveMarkerTextColor(color),
      };
    })
    .filter((pin: any) => pin.x != null && pin.y != null) as PlanPin[], [displayPlanReserves, companies]);
  const activePlacementPreview = selectedPlan && pinPlacementPreview?.planId === selectedPlan.id
    ? pinPlacementPreview
    : null;
  function selectPlanReserve(reserveId: string) {
    setSelectedPlanReserveId(reserveId);
    setFocusedPlanReserveId(reserveId);
    if (!isCompactPlanView && studioMode !== 'split') {
      setPlanReservePanelOpen(true);
      setIssuePreview(true);
    }
  }

  function clearPlanReserveSelection() {
    setSelectedPlanReserveId(null);
    setFocusedPlanReserveId(null);
    setIssuePreview(false);
  }

  function revealPlanReserveOnCanvas(reserveId: string) {
    selectPlanReserve(reserveId);
    if (!isCompactPlanView || typeof window === 'undefined') return;
    window.requestAnimationFrame(() => {
      const canvas = document.querySelector<HTMLElement>('[data-prw-plan-canvas]');
      const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      canvas?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
    });
  }

  function getPlanReserveOperationalMeta(reserve: any) {
    const context = [
      reserveCompanies(reserve)[0] ?? reserve.company_name,
      reserve.zone ?? reserve.level,
      reserve.priority ? (PRIORITY_LABELS[reserve.priority] ?? reserve.priority) : null,
      reserve.deadline ? prettyDate(reserve.deadline) : null,
    ].filter(Boolean);
    return context.length > 0
      ? context.join(' · ')
      : (STATUS_LABELS[reserve.status] ?? reserve.status);
  }

  function issueImage(reserve: any) {
    const photo = reserve.photos?.[0];
    if (!photo?.uri) return null;
    return <PrivatePhotoFrame key={String(reserve.id)} photo={photo} compact fit="cover"
      className={studioUi.thumb} target={webPhotoTarget(mediaProfile, reserve)} />;
  }
  const studioText = lang === 'en' ? ['All', 'Overdue', 'View details', 'Previous', 'Next', 'No overdue issues']
    : lang === 'es' ? ['Todas', 'Atrasadas', 'Ver ficha', 'Anterior', 'Siguiente', 'Sin incidencias atrasadas']
      : ['Toutes', 'En retard', 'Voir la fiche', 'Précédente', 'Suivante', 'Aucune réserve en retard'];
  const studioPins = useMemo(() => planPins.flatMap(pin => typeof pin.number === 'number' ? [{
    id: String(pin.reserve.id), number: pin.number, x: pin.x, y: pin.y, page: 1,
    title: String(pin.reserve.title ?? ''), status: String(pin.reserve.status ?? ''),
  }] : []), [planPins]);
  const filterLate = showLate && !isCompactPlanView;
  const filteredIssues = filterLate ? planReserveNavigator.orderedRows.filter(isReserveOverdue) : planReserveNavigator.orderedRows;
  const activeIssueIndex = filteredIssues.findIndex((r: any) => r.id === selectedPlanReserveId);
  const showIssueDetail = !isCompactPlanView && issuePreview && selectedPlanReserve && studioMode !== 'split';
  const splitFooter = selectedPlanReserve && (
    <div className={studioUi.footer}>
      {issueImage(selectedPlanReserve)}
      <div>
        <strong>#{storedPlanNumber(selectedPlanReserve) ?? '…'} · {selectedPlanReserve.title}</strong>
        <small>{getPlanReserveOperationalMeta(selectedPlanReserve)}</small>
      </div>
      {([-1, 1] as const).map(step => {
        const row = filteredIssues[activeIssueIndex + step];
        return <button type="button" className={studioUi.page} key={step} disabled={!row}
          aria-label={studioText[step === -1 ? 3 : 4]} onClick={() => row && selectPlanReserve(row.id)}>
          <WorkspaceIcon name={step === -1 ? 'back' : 'chevron'} size={17} />
        </button>;
      })}
      <button type="button" onClick={() => {
        if (isCompactPlanView) { onOpenReserve(selectedPlanReserve.id); return; }
        changeStudioMode('volume'); setIssuePreview(true); setPlanReservePanelOpen(true);
      }}>{studioText[2]}</button>
    </div>
  );
  const jointError=!!jointRead && selectedPlanMedia.status==='error';
  const keepSplit=jointError || keepSplitChoice(!!splitRequest,!!planWorkspace.showDetail,selectedPlanMedia.status,legacyMedia.media.reason);
  const timing = timingEnabled && splitRequest && legacyMedia.media.joint ? splitTiming : undefined;
  useEffect(() => {
    if(launch&&!keepSplit)setLaunch(undefined);
    if (!selectedPlanResolvedUri || selectedPlanMedia.status !== 'ready' || !planWorkspace.showDetail) {
      setStudioMode('plan');
    }else if(splitRequest){
      setPlanReservePanelOpen(undefined);
      setStudioMode('split');
    }
  }, [selectedPlanResolvedUri, selectedPlanMedia.status, planWorkspace.showDetail,launch,splitRequest,keepSplit]);
  const studioSelection: StudioSelection | undefined = selectedPlan?.file_type === 'pdf'
    && selectedPlanResolvedUri && selectedPlanMedia.status === 'ready' && authUserId
    && !selectedPlan.deleted_at && !selectedPlan.file_deleted_at && selectedPlan.is_latest_revision !== false
    && !selectedPlan.replaced_by_plan_id && (selectedPlan.uri || selectedPlan.url) ? {
      mode: studioMode, change: changeStudioMode, compact: compactStudio, launch: splitRequest,
      timing,
      userId: authUserId, selectedId: selectedPlanReserveId ?? undefined,
      revision: String(selectedPlan.uri || selectedPlan.url),
      version: selectedPlan.uploaded_at ? JSON.stringify([selectedPlan.uploaded_at, selectedPlan.revision_number]) : undefined,
      level: activeSheet?.level || selectedPlan.name, building: activeSheet?.buildingId,
      choices: pilotPdf ? [] : companionSheets(activeSheet, switchPlans),
      pins: studioPins, pilot: !!pilotPdf, footer: splitFooter,
    } : undefined;

  function renderPlanReserveQuickCard(reserve: any) {
    const markerColor = getReservePinColor(reserve, companies ?? []);
    return (
      <div className={styles.planReserveQuickCard} data-prw-plan-reserve-quick-card>
        <div className={styles.planReserveQuickHeader}>
          <span
            className={styles.planReserveNumber}
            style={{ background: markerColor, color: getPlanReserveMarkerTextColor(markerColor) }}
          >
            {storedPlanNumber(reserve) ?? '…'}
          </span>
          <div>
            <strong>{reserve.title}</strong>
            <small>{getPlanReserveOperationalMeta(reserve)}</small>
          </div>
          <button type="button" onClick={clearPlanReserveSelection} aria-label={t('plans.closeReservePreview')}>
            ×
          </button>
        </div>
        {!isCompactPlanView && issueImage(reserve)}
        {isReserveOverdue(reserve) && <span className={studioUi.flair}>{studioText[1]}</span>}
        {reserve.description && <p>{reserve.description}</p>}
        <div className={styles.planReserveQuickActions}>
          <button type="button" onClick={() => onOpenReserve(reserve.id)}>
            {t('plans.openReserve')}
          </button>
          <button
            type="button"
            disabled={reserve.plan_x == null || reserve.plan_y == null}
            onClick={() => { changeStudioMode('plan'); revealPlanReserveOnCanvas(reserve.id); }}
          >
            {reserve.plan_x == null || reserve.plan_y == null
              ? t('plans.noPin')
              : t('plans.centerReserveOnPlan')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`${styles.twoCols} ${styles.plansLayout} ${workspaceStyles.planRoot} ${studioUi.root}`}
      data-testid="web-plans-workspace"
      data-has-plan={Boolean(selectedPlan)}
      data-library-hidden={libraryHidden}
      data-compact-detail={isCompactPlanView && mobilePlanOpen}
    >
      <WorkspacePageHeader
        eyebrow={workspaceCopy.eyebrow}
        title={workspaceCopy.title}
        description={workspaceCopy.description}
        metrics={[
          { label: workspaceCopy.plans, value: planLibrary.planCount, tone: 'blue' },
          { label: workspaceCopy.buildings, value: planLibrary.groups.length, tone: 'orange' },
          { label: workspaceCopy.pins, value: planLibrary.pinnedCount, tone: 'green' },
        ]}
        actions={(planCanCreate || (selectedPlan && !isCompactPlanView)) ? (
          <>
            {selectedPlan && !isCompactPlanView && (
              <button
                type="button"
                aria-expanded={!libraryHidden}
                aria-controls={planLibraryId}
                onClick={() => setLibraryCollapsed(hidden => !hidden)}
              >
                <WorkspaceIcon name="plan" size={18} />
                <span>{libraryHidden ? workspaceCopy.showList : workspaceCopy.hideList}</span>
              </button>
            )}
            {planCanCreate && (
              <button type="button" data-primary="true" onClick={() => openPlanModal('create')}>
                <WorkspaceIcon name="plus" size={19} />
                <span>{workspaceCopy.newPlan}</span>
              </button>
            )}
          </>
        ) : null}
        compactDetail={isCompactPlanView && mobilePlanOpen}
      />
        {!pilotPdf && progressOpen && selectedPlan && progressContext ? <PlanProgress
          key={selectedPlan.id} {...progressContext} plan={{...selectedPlan,building:getPlanBuildingName(selectedPlan),mepBuilding:selectedPlan.building||'',level:getPlanLevelName(selectedPlan)}} resolvedUri={selectedPlanResolvedUri ?? ''}
          initialMepAction={progressAction?.planId===selectedPlan.id?progressAction:null}
          onOpenMepAction={target=>{setProgressAction(target);setSelectedPlanId(target.planId);}}
          availablePlans={plans.filter((p:any)=>p.chantier_id===selectedPlan.chantier_id).map((p:any)=>({...p,building:getPlanBuildingName(p),level:getPlanLevelName(p)}))}
          projectName={projects.find((row: any) => row.id === selectedPlan.chantier_id)?.name ?? 'Chantier'}
          companies={companies.filter((row: any) => (!row.organization_id || row.organization_id === progressContext.organizationId) && (() => {
            const ids = projects.find((project: any) => project.id === selectedPlan.chantier_id)?.company_ids;
            return !Array.isArray(ids) || ids.length === 0 || ids.includes(row.id);
          })())}
          lots={(progressContext.lots ?? []).filter((row: any) => !row.chantier_id || row.chantier_id === selectedPlan.chantier_id)}
          onClose={() => { setProgressAction(null);setProgressOpen(false); if (isCompactPlanView && selectedPlan) planWorkspace.openDetail(); }} /> : null}
      {planWorkspace.showList && (
      <section
        id={planLibraryId}
        hidden={libraryHidden}
        className={`${styles.panel} ${styles.plansListPanel}`}
        data-prw-panel
        data-prw-plan-nav
      >
        <div className={styles.buildingRailHeaderWeb} data-prw-plan-nav-header>
          <div>
            <span>{t('plans.buildings')}</span>
            <strong>{buildingGroups.length}</strong>
          </div>
          <small>{t('plans.groupedHint')}</small>
        </div>
        <div className={styles.buildingRailStickyWeb} data-prw-plan-nav-sticky>
          <WorkspaceSearch
            value={buildingQuery}
            onChange={handleBuildingQueryChange}
            placeholder={t('plans.searchPlaceholder')}
            clearLabel={t('common.clearSearch')}
          />
        {buildingFamilies.useGrouping && !hasBuildingSearch && (
          <div className={styles.buildingFamilyToolbarWeb} data-prw-family-toolbar>
            <div className={styles.buildingFamilyRowWeb} data-prw-family-row>
              {primaryBuildingFamilyOptions.map(option => (
                <button
                  key={option.key}
                  type="button"
                  className={activeFamilyKey === option.key ? styles.buildingFamilyActiveWeb : ''}
                  data-active={activeFamilyKey === option.key}
                  onClick={() => handleSelectBuildingFamily(option.key)}
                >
                  {option.label} <em>{option.count}</em>
                </button>
              ))}
              {hiddenBuildingFamilyOptions.length > 0 && (
                <div className={styles.buildingFamilyMoreWeb}>
                  <button
                    type="button"
                    className={buildingFamilyMenuOpen ? styles.buildingFamilyMoreActiveWeb : ''}
                    aria-expanded={buildingFamilyMenuOpen}
                    aria-controls="building-family-popover"
                    onClick={() => setBuildingFamilyMenuOpen(open => !open)}
                  >
                    + {hiddenBuildingFamilyOptions.length} {hiddenBuildingFamilyOptions.length > 1 ? 'familles' : 'famille'}
                  </button>
                  {buildingFamilyMenuOpen && (
                    <div id="building-family-popover" className={styles.buildingFamilyPopoverWeb}>
                      <div className={styles.buildingFamilyPopoverHeaderWeb}>
                        <strong>Toutes les familles</strong>
                        <button
                          type="button"
                          onClick={() => {
                            setBuildingFamilyMenuOpen(false);
                            setBuildingFamilyMenuQuery('');
                          }}
                        >
                          Fermer
                        </button>
                      </div>
                      <label className={styles.buildingFamilyPopoverSearchWeb}>
                        <span>⌕</span>
                        <input
                          value={buildingFamilyMenuQuery}
                          onChange={event => setBuildingFamilyMenuQuery(event.target.value)}
                          placeholder="Rechercher une famille..."
                          autoFocus
                        />
                      </label>
                      <div className={styles.buildingFamilyPopoverListWeb}>
                        {filteredHiddenBuildingFamilyOptions.length > 0 ? (
                          filteredHiddenBuildingFamilyOptions.map(option => (
                            <button
                              key={option.key}
                              type="button"
                              className={activeFamilyKey === option.key ? styles.buildingFamilyActiveWeb : ''}
                              onClick={() => handleSelectBuildingFamily(option.key)}
                            >
                              <span>{option.label}</span>
                              <em>{option.count}</em>
                            </button>
                          ))
                        ) : (
                          <p>Aucune famille trouvée.</p>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )}
        </div>
        <button
          type="button"
          className={`${styles.buildingAllRowWeb} ${selectedBuildingKey === 'all' ? styles.buildingGroupActiveWeb : ''}`}
          data-prw-all-buildings
          data-selected={selectedBuildingKey === 'all'}
          onClick={() => {
            setSelectedBuildingKey('all');
            setCompactExpandedBuildingKey(null);
          }}
        >
          <span><WorkspaceIcon name="building" size={19} /></span>
          <strong>{t('plans.allBuildings')}</strong>
          <small>{t('plans.plansCount', { count: plans.length })} · {t('plans.reservesCount', { count: totalReserveCount })}</small>
        </button>
        <p className={styles.buildingResultCountWeb} role="status" aria-live="polite" data-prw-building-result-count>
          {isCompactPlanView && visibleBuildingCount < filteredBuildingGroups.length ? (
            t('plans.shownOfBuildings', { visible: visibleBuildingCount, total: filteredBuildingGroups.length })
          ) : (
            filteredBuildingGroups.length === 1
              ? t('plans.oneBuilding')
              : t('plans.buildingCount', { count: filteredBuildingGroups.length })
          )}
        </p>
        <div className={`${styles.list} ${styles.plansList}`} data-prw-plan-list>
          {!hasBuildingSearch && displayedRecentBuildingGroups.length > 0 && !hasBuildingFamilyFilter ? (
            <div className={styles.buildingRecentBlockWeb} data-prw-recent-building-rail role="group" aria-label={t('plans.recentBuildings')}>
              <div className={styles.buildingMiniSectionTitleWeb}>{t('plans.recent')}</div>
              {displayedRecentBuildingGroups.map(group => (
                <button
                  key={`recent-${group.key}`}
                  type="button"
                  className={`${styles.buildingRecentButtonWeb} ${selectedBuildingKey === group.key ? styles.buildingFilterActiveWeb : ''}`}
                  onClick={() => handleSelectBuildingGroup(group)}
                >
                  <span>{group.name}</span>
                  <em>{group.reserveCount}</em>
                </button>
              ))}
            </div>
          ) : null}
          {visibleBuildingGroups.map((group: any) => {
            const isSelectedGroup = selectedBuildingKey === group.key || (selectedBuildingKey === 'all' && selectedPlanBuildingKey === group.key);
            const isExpanded = isCompactPlanView
              ? compactExpandedBuildingKey === group.key
              : hasBuildingSearch || isSelectedGroup || expandedBuildingKeys.has(group.key);
            const plansRegionId = `building-plans-${encodeURIComponent(group.key)}`;
            return (
              <article
                key={group.key}
                className={`${styles.buildingGroupWeb} ${isSelectedGroup ? styles.buildingGroupActiveWeb : ''}`}
                data-prw-building-group
                data-selected={isSelectedGroup}
              >
                <button
                  type="button"
                  className={styles.buildingGroupButtonWeb}
                  data-prw-building-button
                  id={`${plansRegionId}-trigger`}
                  aria-expanded={isExpanded}
                  aria-controls={plansRegionId}
                  onClick={() => handleSelectBuildingGroup(group)}
                >
                  <span className={styles.buildingGroupIconWeb}><WorkspaceIcon name={group.key === '__none__' ? 'plan' : 'building'} size={19} /></span>
                  <div>
                    <strong>{group.name}</strong>
                    <small>
                      {group.plans.length} plans
                      {group.levels.length ? ` · ${group.levels.slice(0, 3).join(', ')}${group.levels.length > 3 ? '…' : ''}` : ''}
                    </small>
                  </div>
                  <em>{group.reserveCount}</em>
                  <span className={styles.buildingGroupChevronWeb}><WorkspaceIcon name="chevron" size={18} /></span>
                </button>
                {isExpanded && (
                  <div
                    id={plansRegionId}
                    className={styles.buildingPlanListWeb}
                    data-prw-building-plans
                    role="region"
                    aria-labelledby={`${plansRegionId}-trigger`}
                  >
                    {group.displayPlans.map((plan: any) => {
                      const planReserveCount = reserveCountByPlanId.get(plan.id) ?? 0;
                      return (
                        <button
                          key={plan.id}
                          type="button"
                          className={`${styles.buildingPlanRowWeb} ${selectedPlan?.id === plan.id ? styles.selectedRow : ''}`}
                          data-prw-plan-row
                          data-selected={selectedPlan?.id === plan.id}
                          onClick={() => {
                            setSelectedBuildingKey(group.key);
                            rememberBuildingGroup(group.key);
                            openPlanFromNavigator(String(plan.id));
                          }}
                        >
                          <span><WorkspaceIcon name="document" size={18} /></span>
                          <div>
                            <strong>{plan.name}</strong>
                            <small>{[getPlanLevelName(plan), plan.revision_code].filter(Boolean).join(' · ') || 'Plan'}</small>
                          </div>
                          <em>{planReserveCount}</em>
                        </button>
                      );
                    })}
                  </div>
                )}
              </article>
            );
          })}
          {isCompactPlanView && hiddenBuildingGroupCount > 0 && (
            <button
              type="button"
              className={styles.buildingLoadMoreWeb}
              data-prw-building-load-more
              onClick={() => setMobileBuildingLimit(limit => limit + WEB_PLAN_MOBILE_BUILDING_BATCH_SIZE)}
            >
              <strong>{hiddenBuildingGroupCount === 1
                ? t('plans.showOneMoreBuilding')
                : t('plans.showMoreBuildings', { count: Math.min(WEB_PLAN_MOBILE_BUILDING_BATCH_SIZE, hiddenBuildingGroupCount) })}</strong>
              <span>{visibleBuildingCount} / {filteredBuildingGroups.length}</span>
            </button>
          )}
          {filteredBuildingGroups.length === 0 && (
            <p className={styles.empty}>Aucun bâtiment ou plan ne correspond à cette recherche.</p>
          )}
          {!plans.length && <p className={styles.empty}>{t('empty.noPlanInScope')}</p>}
        </div>
      </section>
      )}
      {planWorkspace.showDetail && (
      <section className={`${styles.panel} ${styles.plansPreviewPanel}`} data-prw-panel data-prw-plan-preview>
        {isCompactPlanView ? (
          <WorkspaceBackButton
            label={workspaceCopy.back}
            onClick={() => {
              setPinCreateMode(false);
              planWorkspace.closeDetail();
            }}
          />
        ) : null}

        {selectedPlan ? (
          <>
            <div className={`${styles.sectionHeader} ${styles.planPreviewHeader} ${planSwitcherStyles.header}`} data-prw-plan-preview-header data-plan-controls>
              <PlanSwitcher searchSheet={searchSheet} lang={lang} owner={authUserId ?? ''} plans={switchPlans} selectedId={String(selectedPlan.id)}
                timingEnabled={timingEnabled}
                chooseFirst={choosing} onChoiceEnd={()=>setPicked(true)}
                disabled={Boolean(activePlacementPreview || planModalMode || progressOpen)}
                allowSplit={!!authUserId && !compactStudio && !pilotPdf}
                onSelect={(id,split) => {
                  const clock = timingEnabled && split ? startPlanTiming(syncing === true) : undefined;
                  const plan = plans.find((item: any) => String(item.id) === id);
                  if (!plan || getChantierId(plan) !== getChantierId(selectedPlan)) return;
                  setSplitTiming(clock);
                  // Only the explicit side-by-side action opens both readers.
                  // The independent media grant is still required before rendering.
                  const choice=split ? switchPlans.find((p: {id:string})=>p.id===id) : undefined;
                  setLaunch(authUserId && choice?.source && !compactStudio && !pilotPdf &&
                    plan.file_type==='pdf' && !plan.deleted_at && !plan.file_deleted_at &&
                    !plan.replaced_by_plan_id && plan.is_latest_revision!==false
                    ? startVolumeRead({userId:authUserId,projectId:getChantierId(plan),planId:id,lang,
                      revision:choice.source,version:choice.version,page:1},
                      {module:loadPdfJs(),download:clock ? readTimingPdf : undefined}) : undefined);
                  const key = getPlanBuildingKey(plan);
                  setSelectedBuildingKey(key);
                  rememberBuildingGroup(key);
                  if (isCompactPlanView) setCompactExpandedBuildingKey(key);
                  if (buildingQuery) setBuildingQuery('');
                  if (hasBuildingFamilyFilter && planLibrary.familyOf.get(key) !== activeFamilyKey) setActiveFamilyKey('all');
                  openPlanFromNavigator(id);
                }} />
              <div className={styles.planHeaderActions} data-prw-plan-actions>
                {!pilotPdf && planCanCreate && inspectionOrganizationId && authUserId && selectedPlanResolvedUri
                  && ['pdf','image'].includes(selectedPlan.file_type) && selectedPlan.is_latest_revision !== false && (
                  <InspectionEntry
                    key={JSON.stringify([authUserId, inspectionOrganizationId, selectedPlan.id, selectedPlan.uri])}
                    owner={authUserId + '/' + inspectionOrganizationId}
                    language={lang}
                    planId={String(selectedPlan.id)}
                    revision={String(String(selectedPlan.revision_code || '').trim() || selectedPlan.revision_number || '')}
                    planName={selectedPlan.name}
                    planUrl={selectedPlanResolvedUri}
                    fileType={selectedPlan.file_type}
                    onRefresh={onInspectionCreated}
                  />
                )}
                {!pilotPdf && progressContext && canTrackPdfPlan(selectedPlan) ? (
                  <button type="button" className={styles.planActionPrimary} title={workspaceCopy.progress}
                    onClick={() => { setProgressAction(null); setProgressOpen(true); }}>
                    <WorkspaceIcon name="check" size={18} />
                    <span>{workspaceCopy.progress}</span>
                  </button>
                ) : null}
                {planCanExport ? (
                  <button
                    type="button"
                    className={styles.planActionPrimary}
                    data-prw-export
                    title="PDF"
                    onClick={() => setPlansPdfOpenFor(plansPdfContext)}
                    disabled={Boolean(generatingReport) || !selectedPlan || exportableProjectReserves.length === 0}
                  >
                    <WorkspaceIcon name="document" size={18} />
                    <span>PDF</span>
                  </button>
                ) : null}
                {planCanCreate ? (
                  <>
                    <button type="button" className={styles.planActionPrimary} title={workspaceCopy.createReserve}
                      onClick={() => onCreateReserve(selectedPlan)}>
                      <WorkspaceIcon name="plus" size={18} />
                      <span>{workspaceCopy.createReserve}</span>
                    </button>
                    <button type="button" className={styles.planActionSecondary}
                      aria-pressed={pinCreateMode}
                      title={pinCreateMode ? workspaceCopy.placeHint : workspaceCopy.placePin}
                      onClick={() => {
                        setPinCreateMode(active => !active);
                        setFocusedPlanReserveId(null);
                      }}>
                      <WorkspaceIcon name="pin" size={18} />
                      <span>{pinCreateMode ? workspaceCopy.pinActive : workspaceCopy.placePin}</span>
                    </button>
                  </>
                ) : null}
                {!pilotPdf && selectedPlanResolvedUri ? (
                  <a className={styles.planActionSecondary} title={t('plans.openFile')} href={selectedPlanResolvedUri} target="_blank" rel="noreferrer">
                    <WorkspaceIcon name="document" size={18} />
                    <span>{t('plans.openFile')}</span>
                  </a>
                ) : null}
                {hasPlanActions ? (
                  <div className={styles.planActionMenuWrap}>
                    <button
                      type="button"
                      className={styles.planActionMenuButton}
                      data-prw-more-action
                      title={workspaceCopy.actions}
                      aria-expanded={planActionsOpen}
                      onClick={() => setPlanActionsOpen(value => !value)}
                    >
                      <WorkspaceIcon name="more" size={19} />
                      <span>{workspaceCopy.actions}</span>
                    </button>
                    {planActionsOpen && (
                      <div className={styles.planActionMenu}>
                        {planCanCreate ? (
                          <>
                            <button type="button" onClick={() => { setPlanActionsOpen(false); openPlanModal('edit', selectedPlan); }}>
                              <strong>Modifier</strong>
                              <span>Nom, bâtiment, fichier</span>
                            </button>
                            <button type="button" onClick={() => { setPlanActionsOpen(false); openPlanModal('revision', selectedPlan); }}>
                              <strong>Nouvelle révision</strong>
                              <span>Créer un nouvel indice</span>
                            </button>
                          </>
                        ) : null}
                        {planCanDelete && selectedPlan.uri ? (
                          <button type="button" onClick={() => { setPlanActionsOpen(false); handleDeleteSelectedPlanFile(); }}>
                            <strong>Supprimer le fichier</strong>
                            <span>Conserver le plan sans fichier</span>
                          </button>
                        ) : null}
                        {planCanDelete ? (
                          <button
                            type="button"
                            className={styles.planActionMenuDanger}
                            onClick={() => { setPlanActionsOpen(false); onDeletePlan?.(selectedPlan); }}
                          >
                            <strong>Supprimer le plan</strong>
                            <span>Action destructive</span>
                          </button>
                        ) : null}
                      </div>
                    )}
                  </div>
                ) : null}
              </div>
            </div>
            {planCanCreate && pinCreateMode && (
              <p className={styles.planPlacementHint} role="status">{workspaceCopy.placeHint}</p>
            )}
            {placementActive && (
              <div className={styles.planPlacementBanner} data-prw-placement-banner>
                <span className={styles.planPlacementBadge}><WorkspaceIcon name="pin" size={20} /></span>
                <div className={styles.planPlacementText}>
                  <strong>{placementReserve.id} — {placementReserve.title}</strong>
                  <small>Cliquez sur le plan pour placer sa pastille{selectedPlan?.name ? ` sur « ${selectedPlan.name} »` : ''}.</small>
                </div>
                <button type="button" className={styles.planPlacementCancel} onClick={() => onPlacementDone?.()}>
                  Annuler
                </button>
              </div>
            )}
            {timing && <PlanTimingLine timing={timing} lang={lang} />}
            <div
              className={`${styles.planWorkArea} ${planReservePanelOpen ? styles.planWorkAreaWithReservePanel : styles.planWorkAreaReserveCollapsed}`}
              data-prw-plan-workarea
              data-reserves-open={planReservePanelOpen}
            >
              <div className={styles.planCanvas} data-prw-plan-canvas data-file-type={selectedPlan.file_type}>
                {['pdf', 'image'].includes(selectedPlan.file_type) && (selectedPlanResolvedUri || activeCachedPlanPreview) ? (
                  <WebPdfPlan
                    key={JSON.stringify([authUserId, getChantierId(selectedPlan), selectedPlanPreviewKey])}
                    studio={studioSelection}
                    planContext={{ id: selectedPlan.id, projectId: getChantierId(selectedPlan),
                      building: activeSheet?.building, level: activeSheet?.level }}
                    isImage={selectedPlan.file_type === 'image'}
                    uri={selectedPlanResolvedUri}
                    name={selectedPlan.name}
                    cachedPreview={activeCachedPlanPreview}
                    previewCacheKey={selectedPlanPreviewKey}
                    mediaStatus={selectedPlanMedia.status}
                    onPreviewReady={pilotPdf ? undefined : cacheSelectedPlanPreview}
                    onRetryMedia={pilotPdf ? undefined : retrySelectedMedia}
                    onManualMediaRetry={pilotPdf ? retrySelectedMedia : undefined}
                    allowExternalOpen={!pilotPdf}
                    pins={planPins}
                    focusedReserveId={focusedPlanReserveId}
                    canCreate={planCanCreate}
                    canMovePins={planCanMovePins}
                    canAnnotate={planCanCreate}
                    annotations={Array.isArray(selectedPlan.annotations) ? selectedPlan.annotations : []}
                    placementPreview={activePlacementPreview}
                    placementActive={placementActive}
                    createModeActive={pinCreateMode}
                    openPinOnSingleTap={isCompactPlanView}
                    onPlacePin={placeExistingPinAt}
                    onCreateReserveAtPin={assignOrCreatePinAt}
                    onPinMove={(reserveId, x, y) => {
                      const reserve = planReserves.find((item: any) => item.id === reserveId);
                      if (!reserve) return false;
                      return onMoveReservePin?.(reserve, selectedPlan, x, y) ?? false;
                    }}
                    onAnnotationsChange={(next, previous) => onUpdatePlanAnnotations(selectedPlan, next, previous)}
                    onPinClick={selectPlanReserve}
                    onPinOpen={openReserveFromPin}
                    onClearFocus={() => setFocusedPlanReserveId(null)}
                  />
                ) : hasMediaSource && selectedPlanMedia.status === 'resolving' ? (
                  <div className={styles.planMediaState} role="status" aria-live="polite" style={{ color: '#14336a' }}>
                    <span className={styles.webPdfLoadingSpinner} aria-hidden="true" />
                    <strong>{t('plans.resolvingMedia')}</strong>
                    <span style={{ color: '#52647c' }}>{t('plans.resolvingMediaBody')}</span>
                    {!pilotPdf && selectedPlan.file_type === 'pdf' && (
                      <PageAction task="plan" projectId={getChantierId(selectedPlan)}
                        context={{ choice: selectedPlan.id, page: 1, label: selectedPlan.name }} />
                    )}
                  </div>
                ) : hasMediaSource && selectedPlanMedia.status === 'error' ? (
                  <div className={styles.planMediaState} role="alert" aria-live="assertive">
                    <span className={styles.webPdfErrorIcon} aria-hidden="true">!</span>
                    <strong>{t('plans.pdfUnavailable')}</strong>
                    <span>{t('plans.pdfUnavailableBody')}</span>
                    <button type="button" onClick={retrySelectedMedia}>
                      {t('plans.retry')}
                    </button>
                  </div>
                ) : selectedPlanResolvedUri && selectedPlan.file_type === 'dxf' ? (
                  <WebDxfPlan key={selectedPlan.id} uri={selectedPlanResolvedUri} name={selectedPlan.name} />
                ) : (
                  <div className={styles.planPlaceholder}>{t('plans.previewUnavailable')}</div>
                )}
                {!['pdf', 'image'].includes(selectedPlan.file_type) && (pinCreateMode || placementActive) && (
                  <button
                    type="button"
                    className={`${styles.pinClickLayer} ${styles.pinCreateLayer}`}
                    aria-label={placementActive ? 'Toucher pour placer la pastille de la réserve' : 'Toucher pour créer une réserve à cet endroit'}
                    onClick={event => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      const px = ((event.clientX - rect.left) / rect.width) * 100;
                      const py = ((event.clientY - rect.top) / rect.height) * 100;
                      if (placementActive) { placeExistingPinAt(px, py); return; }
                      if (focusedPlanReserveId) {
                        setFocusedPlanReserveId(null);
                        return;
                      }
                      if (pinCreateMode) assignOrCreatePinAt(px, py);
                    }}
                  />
                )}
                {!['pdf', 'image'].includes(selectedPlan.file_type) && planPins.map((pin) => (
                    <button
                      key={pin.reserve.id}
                      className={`${styles.pin} ${focusedPlanReserveId === pin.reserve.id ? styles.pinFocused : ''}`}
                      style={{ left: `${pin.x}%`, top: `${pin.y}%`, '--plan-pin-color': pin.color, '--plan-pin-foreground': pin.textColor } as CSSProperties}
                      title={isCompactPlanView ? `${pin.reserve.title} · ouvrir la réserve` : `${pin.reserve.title} · double-clic pour ouvrir la réserve`}
                      aria-label={isCompactPlanView ? `Ouvrir la réserve de l'épingle ${pin.number}.` : `Sélectionner l'épingle ${pin.number}. Double-clic pour ouvrir la réserve.`}
                      onClick={event => {
                        event.stopPropagation();
                        selectPlanReserve(pin.reserve.id);
                        if (isCompactPlanView) openReserveFromPin(pin.reserve.id);
                      }}
                      onDoubleClick={event => {
                        event.stopPropagation();
                        if (!isCompactPlanView) openReserveFromPin(pin.reserve.id);
                      }}
                    >
                      <span>{pin.number}</span>
                    </button>
                  ))}
                {!['pdf', 'image'].includes(selectedPlan.file_type) && activePlacementPreview && (
                  <div
                    key={activePlacementPreview.id}
                    className={styles.pinPlacementPreview}
                    style={{ left: `${activePlacementPreview.x}%`, top: `${activePlacementPreview.y}%` }}
                  >
                    <span>{activePlacementPreview.label}</span>
                  </div>
                )}
              </div>
              {planReservePanelOpen ? (
                <aside
                  id={planReservePanelId}
                  className={styles.planReservePanel}
                  data-prw-plan-reserves
                  aria-labelledby={planReserveHeadingId}
                >
                  <div className={styles.planReserveHeader}>
                    <div>
                      <h3 id={planReserveHeadingId}>
                        {t('plans.reservesPanel')}
                        <span className={styles.planReserveCount}>{planReserveNavigator.totalCount}</span>
                      </h3>
                      <span className={styles.planReserveProgress} role="status" aria-live="polite">
                        {isCompactPlanView
                          ? t('plans.visibleReserveCount', {
                              visible: planReserveNavigator.visibleCount,
                              total: planReserveNavigator.totalCount,
                            })
                          : t('plans.onPlanCount', { count: planReserveNavigator.totalCount })}
                      </span>
                      {!isCompactPlanView && (
                        <div className={studioUi.filters}>
                          {[false, true].map((late, index) => <button key={index} type="button"
                            onClick={() => { setShowLate(late); setIssuePreview(false); }}
                            aria-pressed={late === filterLate}>{studioText[index]}</button>)}
                        </div>
                      )}
                    </div>
                    <div className={styles.planReserveHeaderActions}>
                      {planPins.length !== planReserveNavigator.totalCount && (
                        <strong>{t('plans.pinnedCount', { count: planPins.length })}</strong>
                      )}
                      <button
                        type="button"
                        onClick={() => setPlanReservePanelOpen(false)}
                        aria-expanded={true}
                        aria-controls={planReservePanelId}
                        aria-label={t('plans.collapseReservePanel')}
                      >
                        <span className={styles.planReserveDisclosureIcon} aria-hidden="true">
                          <WorkspaceIcon name="chevron" size={18} />
                        </span>
                      </button>
                    </div>
                  </div>
                  {showIssueDetail ? <div className={studioUi.detail}>
                    {renderPlanReserveQuickCard(selectedPlanReserve)}
                  </div> : <>
                  <div className={styles.planReserveList} role="list" aria-label={t('plans.reservesPanel')}>
                    {planReserveNavigator.visibleRows.map((reserve: any) => {
                      if (filterLate && !isReserveOverdue(reserve)) return null;
                      const selected = selectedPlanReserveId === reserve.id;
                      const markerColor = getReservePinColor(reserve, companies ?? []);
                      return (
                        <div key={reserve.id} className={styles.planReserveListItem} role="listitem">
                          <button
                            className={`${styles.planReserveRow} ${selected ? styles.planReserveRowActive : ''}`}
                            data-prw-plan-reserve-row
                            aria-current={selected ? 'true' : undefined}
                            onClick={() => selectPlanReserve(reserve.id)}
                          >
                            {(!isCompactPlanView && issueImage(reserve)) || (
                            <span
                              className={styles.planReserveNumber}
                              style={{ background: markerColor, color: getPlanReserveMarkerTextColor(markerColor) }}
                            >
                              {storedPlanNumber(reserve) ?? '…'}
                            </span>)}
                            <span>
                              <strong>{!isCompactPlanView && reserve.photos?.[0]?.uri ? '#' + (storedPlanNumber(reserve) ?? '…') + '  ' : ''}{reserve.title}</strong>
                              <small>{getPlanReserveOperationalMeta(reserve)}</small>
                              {!isCompactPlanView && isReserveOverdue(reserve) && <span className={studioUi.flair}>{studioText[1]}</span>}
                            </span>
                          </button>
                          {isCompactPlanView && selected && renderPlanReserveQuickCard(reserve)}
                        </div>
                      );
                    })}
                    {filterLate && !!planReserveNavigator.totalCount && !filteredIssues.length &&
                      <p role="status">{studioText[5]}</p>}
                    {!planReserveNavigator.totalCount && (
                      <div className={styles.planReserveEmpty}>
                        <strong>{t('plans.noReserveOnPlan')}</strong>
                        <span>{t('plans.noReserveOnPlanBody')}</span>
                      </div>
                    )}
                  </div>
                  {planReserveNavigator.canLoadMore && (
                    <button
                      type="button"
                      className={styles.planReserveLoadMore}
                      data-prw-plan-reserve-load-more
                      onClick={() => setPlanReserveNavigatorState(previous => showNextPlanReserveBatch(
                        syncPlanReserveNavigatorScope(previous, planReserveNavigatorScopeKey),
                      ))}
                    >
                      <strong>{t('plans.showMoreReserves', { count: planReserveNavigator.nextBatchCount })}</strong>
                      <span>{t('plans.remainingReserveCount', { count: planReserveNavigator.hiddenCount })}</span>
                    </button>
                  )}
                  </>}
                </aside>
              ) : (
                <button
                  type="button"
                  className={styles.planReserveCollapsedRail}
                  data-prw-plan-reserve-rail
                  onClick={() => setPlanReservePanelOpen(true)}
                  aria-expanded={false}
                  aria-controls={planReservePanelId}
                  aria-label={t('plans.expandReservePanel', { count: planReserveNavigator.totalCount })}
                >
                  <span>{t('plans.reservesPanel')}</span>
                  <strong>{planReserveNavigator.totalCount}</strong>
                  {planPins.length !== planReserveNavigator.totalCount && (
                    <em>{t('plans.pinnedCount', { count: planPins.length })}</em>
                  )}
                  <b aria-hidden="true"><WorkspaceIcon name="chevron" size={18} /></b>
                </button>
              )}
            </div>
          </>
        ) : <p className={styles.empty}>Sélectionnez un plan.</p>}
      </section>
      )}

      {planModalMode && (
        <div className={styles.modalBackdrop} role="dialog" aria-modal="true" onMouseDown={() => !saving && setPlanModalMode(null)}>
          <section className={styles.modalPanel} onMouseDown={event => event.stopPropagation()}>
            <div className={styles.modalHeader}>
              <div>
                <p className={styles.eyebrow}>Plans</p>
                <h2>
                  {planModalMode === 'create'
                    ? 'Nouveau plan'
                    : planModalMode === 'revision'
                      ? 'Nouvelle révision'
                      : 'Modifier le plan'}
                </h2>
                <span>
                  {planModalMode === 'revision'
                    ? `Plan source : ${selectedPlan?.name ?? '—'}`
                    : 'Métadonnées, localisation et fichier du plan.'}
                </span>
              </div>
              <button type="button" onClick={() => setPlanModalMode(null)} disabled={saving}>Fermer</button>
            </div>
            <form className={styles.formGrid} onSubmit={submitPlanModal}>
              <label>
                <span>Chantier</span>
                <select
                  value={planDraft.chantier_id ?? ''}
                  onChange={event => updatePlanDraftProject(event.target.value)}
                  required
                  disabled={planModalMode !== 'create'}
                >
                  <option value="">Choisir un chantier</option>
                  {projects.map((project: any) => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </label>
              <label>
                <span>Nom du plan</span>
                <input value={planDraft.name ?? ''} onChange={event => setPlanDraft((prev: any) => ({ ...prev, name: event.target.value }))} required />
              </label>
              <label>
                <span>Bâtiment</span>
                {draftBuildings.length ? (
                  <select value={planDraft.building_id ?? ''} onChange={event => updatePlanDraftBuilding(event.target.value)}>
                    <option value="">Sans bâtiment</option>
                    {draftBuildings.map((building: any) => <option key={building.id} value={building.id}>{building.name}</option>)}
                  </select>
                ) : (
                  <input value={planDraft.building ?? ''} onChange={event => setPlanDraft((prev: any) => ({ ...prev, building: event.target.value, building_id: '' }))} placeholder="Bâtiment" />
                )}
              </label>
              <label>
                <span>Niveau</span>
                {draftLevels.length ? (
                  <select value={planDraft.level_id ?? ''} onChange={event => updatePlanDraftLevel(event.target.value)}>
                    <option value="">Sans niveau</option>
                    {draftLevels.map((level: any) => <option key={level.id} value={level.id}>{level.name}</option>)}
                  </select>
                ) : (
                  <input value={planDraft.level ?? ''} onChange={event => setPlanDraft((prev: any) => ({ ...prev, level: event.target.value, level_id: '' }))} placeholder="RDC, R+1..." />
                )}
              </label>
              <label>
                <span>{planModalMode === 'revision' ? 'Code révision' : 'Révision'}</span>
                <input
                  value={planDraft.revision_code ?? ''}
                  onChange={event => setPlanDraft((prev: any) => ({ ...prev, revision_code: event.target.value }))}
                  placeholder={planModalMode === 'revision' ? 'Automatique si vide' : 'R01, A, Indice 0...'}
                />
              </label>
              <label>
                <span>Note</span>
                <input
                  value={planDraft.revision_note ?? ''}
                  onChange={event => setPlanDraft((prev: any) => ({ ...prev, revision_note: event.target.value }))}
                  placeholder="Motif, indice, commentaire..."
                />
              </label>
              <label className={styles.fullSpan}>
                <span>{planModalMode === 'edit' ? 'Remplacer le fichier (optionnel)' : 'Fichier du plan'}</span>
                <input
                  type="file"
                  accept="application/pdf,image/*,.dxf"
                  onChange={event => setPlanFile(event.target.files?.[0] ?? null)}
                />
              </label>
              {planModalMode === 'revision' && (
                <label className={styles.checkboxRow}>
                  <input
                    type="checkbox"
                    checked={migrateRevisionReserves}
                    onChange={event => setMigrateRevisionReserves(event.target.checked)}
                  />
                  <span>Migrer les réserves non clôturées vers cette nouvelle révision</span>
                </label>
              )}
              <div className={styles.modalActions}>
                <button type="button" onClick={() => setPlanModalMode(null)} disabled={saving}>Annuler</button>
                <button type="submit" disabled={saving}>{saving ? 'Enregistrement...' : 'Enregistrer'}</button>
              </div>
            </form>
          </section>
        </div>
      )}

      {planCanExport && selectedPlan && (
        <ReportPicker
          key={plansPdfContext}
          open={plansPdfOpenFor === plansPdfContext}
          rows={exportableProjectReserves}
          plans={plans}
          planId={String(selectedPlan.id)}
          planName={selectedPlan.name}
          projectName={reportProjectName}
          language={defaultReportLanguage}
          onLanguage={onReportLanguageChange}
          uiLanguage={lang}
          hasPhoto={reportRowHasPhoto}
          busy={Boolean(generatingReport)}
          onClose={() => setPlansPdfOpenFor(null)}
          onSubmit={async (rows, scope, action, _email, meta) => {
            if (!planCanExport || generatingReport || plansPdfOpenFor !== plansPdfContext ||
                action !== 'download' || scope === 'list' || !rows.length) return;
            const planIds = new Set(rows.map(getReservePlanId));
            if (scope === 'plan' && (planIds.size !== 1 || !planIds.has(String(selectedPlan.id)))) return;
            const targetPlans = scope === 'plan'
              ? [selectedPlan]
              : plans.filter((plan: any) => planIds.has(String(plan.id)));
            await onGeneratePlansPdf(
              targetPlans, rows, defaultReportLanguage, meta.company,
              reportStatusFilterLabel(meta.statuses, defaultReportLanguage),
            );
          }}
        />
      )}
    </div>
  );
}

function VisitDetailsEditor({ visit, onSave, onClose }: {
  visit: any;
  onSave: (visit: any, patch: Record<string, any>, file?: File) => Promise<boolean>;
  onClose: () => void;
}) {
  const initial = {
    title: String(visit.title ?? ''),
    date: fieldDateInput(visit.date),
    notes: String(visit.notes ?? ''),
  };
  const [draft, setDraft] = useState(initial);
  const [file, setFile] = useState<File>();
  const [busy, setBusy] = useState(false);

  async function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft.title.trim() || busy) return;
    const patch = Object.fromEntries(Object.entries(draft)
      .filter(([key, value]) => value !== initial[key as keyof typeof initial])
      .map(([key, value]) => [key, value.trim()]));
    if (file) patch.cover_photo_uri = visit.cover_photo_uri ?? visit.coverPhotoUri ?? null;
    setBusy(true);
    try {
      if (!Object.keys(patch).length || await onSave(visit, patch, file)) onClose();
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className={styles.formGrid} aria-label="Modifier la visite" onSubmit={submit}>
      <div><label><span>Titre de la visite</span><input value={draft.title} onChange={event => setDraft({ ...draft, title: event.target.value })} required autoFocus /></label>
        <TextAssistControls compact label="titre de la visite" value={draft.title} onChange={title => setDraft(current => ({ ...current, title }))} context="description" disabled={busy} /></div>
      <label><span>Date de la visite</span><input type="date" value={draft.date} onChange={event => setDraft({ ...draft, date: event.target.value })} required /></label>
      <div className={styles.fullSpan}><label><span>Notes et objectifs</span><textarea rows={3} value={draft.notes} onChange={event => setDraft({ ...draft, notes: event.target.value })} /></label>
        <TextAssistControls compact label="notes de la visite" value={draft.notes} onChange={notes => setDraft(current => ({ ...current, notes }))} context="description" disabled={busy} /></div>
      <label className={styles.fullSpan}><span>Photo de couverture</span><input type="file" accept="image/*" onChange={event => setFile(event.target.files?.[0])} /></label>
      <div className={styles.modalActions}>
        <button type="button" onClick={onClose} disabled={busy}>Annuler</button>
        <button type="submit" disabled={busy || !draft.title.trim()}>Enregistrer la visite</button>
      </div>
    </form>
  );
}

function VisitesView({
  initialVisitId = '',
  data,
  visites,
  reserves,
  companies,
  onCreateVisit,
  onCreateReserveFromVisit,
  onOpenReserve,
  onUnlinkReserve,
  onAttachReserves,
  onArchiveReserve,
  onDeleteReserve,
  onUpdateVisit,
  onUpdateChecklistItem,
  onDeleteVisit,
  onGenerateVisitReport,
  generatingReport,
  restricted,
  editable,
  canCreate,
  canDelete,
  canExport,
  reportLanguage,
  setReportLanguage,
}: any) {
  const { t } = useWebI18n();
  const [statusFilter, setStatusFilter] = useState<'all' | 'today' | VisitDraft['status']>('all');
  const calendarDay = todayISO();
  const [visitSearch, setVisitSearch] = useState('');
  const deferredVisitSearch = useDeferredValue(visitSearch);
  const [selectedVisitId, setSelectedVisitId] = useState<string>(initialVisitId);
  const [editingVisit, setEditingVisit] = useState<any>(null);
  const [attachVisitId, setAttachVisitId] = useState<string>('');
  const [attachSearch, setAttachSearch] = useState('');
  const [attachScopeOnly, setAttachScopeOnly] = useState(true);
  const [attachSelectedIds, setAttachSelectedIds] = useState<string[]>([]);
  const [locationVisitId, setLocationVisitId] = useState('');
  const [locationSearch, setLocationSearch] = useState('');
  const [locationDraft, setLocationDraft] = useState<{
    building: string;
    level: string;
    zone: string;
    defaultPlanId: string;
    visitedLocations: VisitDraft['visitedLocations'];
  }>({ building: '', level: '', zone: '', defaultPlanId: '', visitedLocations: [] });
  const [signatureVisitId, setSignatureVisitId] = useState('');
  const [signatureTab, setSignatureTab] = useState<'conducteur' | 'entreprise'>('conducteur');
  const [signatureData, setSignatureData] = useState<{ conducteur?: string | null; entreprise?: string | null }>({});
  const signatureStrokeRef = useRef<{ pointerId: number; x: number; y: number; drawn: boolean } | null>(null);
  const [signatureReady, setSignatureReady] = useState(false);
  const [savingSignature, setSavingSignature] = useState(false);
  const [signatureName, setSignatureName] = useState('');
  const signatureCanvasRef = useRef<HTMLCanvasElement | null>(null);

  function visitStatus(visit: any): VisitDraft['status'] {
    return (visit?.status ?? 'planned') as VisitDraft['status'];
  }

  function visitType(visit: any): VisitDraft['visitType'] {
    return (visit?.visit_type ?? visit?.visitType ?? 'controle') as VisitDraft['visitType'];
  }

  function visitChecklist(visit: any): Array<{ id: string; label: string; checked: boolean }> {
    return Array.isArray(visit?.checklist_items)
      ? visit.checklist_items
      : Array.isArray(visit?.checklistItems)
        ? visit.checklistItems
        : [];
  }

  function visitParticipants(visit: any): any[] {
    return Array.isArray(visit?.participants) ? visit.participants : [];
  }

  function visitTags(visit: any): string[] {
    return Array.isArray(visit?.tags) ? visit.tags : [];
  }

  function visitReserveIds(visit: any) {
    return new Set(Array.isArray(visit?.reserve_ids) ? visit.reserve_ids : Array.isArray(visit?.reserveIds) ? visit.reserveIds : []);
  }

  function visitReserves(visit: any) {
    const ids = visitReserveIds(visit);
    return reserves.filter((reserve: any) => reserve.visite_id === visit.id || reserve.visiteId === visit.id || ids.has(reserve.id));
  }

  function visitLocationLabel(visit: any) {
    const locations = getVisitLocations(visit);
    if (locations.length) {
      const names = locations.map(location => location.buildingName || location.building_name).filter(Boolean);
      if (names.length === 1) return names[0];
      return `${names.length} bâtiments`;
    }
    return [visit.building, visit.level, visit.zone].filter(Boolean).join(' · ') || 'Périmètre chantier';
  }

  function visitCompanyNames(visit: any) {
    return getVisitCompanyIds(visit)
      .map(companyId => companies.find((company: any) => company.id === companyId)?.name)
      .filter(Boolean);
  }

  function timeRange(visit: any) {
    return [visit.start_time ?? visit.startTime, visit.end_time ?? visit.endTime].filter(Boolean).join(' → ');
  }

  const sortedVisits = useMemo(() => [...visites].sort((a: any, b: any) => {
    const dateDiff = new Date(b.date ?? b.created_at ?? 0).getTime() - new Date(a.date ?? a.created_at ?? 0).getTime();
    return dateDiff || String(a.title ?? '').localeCompare(String(b.title ?? ''), 'fr');
  }), [visites]);

  const visibleVisits = useMemo(() => {
    const query = normalizeSearchText(deferredVisitSearch);
    return sortedVisits.filter((visit: any) => {
      if (statusFilter === 'today') {
        if (visitStatus(visit) === 'completed' || fieldDateInput(visit.date) !== calendarDay) return false;
      } else if (statusFilter !== 'all' && visitStatus(visit) !== statusFilter) return false;
      if (!query) return true;
      return normalizeSearchText([
        visit.title,
        visit.conducteur,
        visit.notes,
        visit.building,
        visit.level,
        visit.zone,
        ...visitTags(visit),
        ...visitCompanyNames(visit),
        ...getVisitLocations(visit).map(location => location.buildingName || location.building_name || location.name),
      ].filter(Boolean).join(' ')).includes(query);
    });
  }, [calendarDay, companies, deferredVisitSearch, sortedVisits, statusFilter]);

  const selectedVisit = (statusFilter === 'today' ? visibleVisits : sortedVisits).find((visit: any) => visit.id === selectedVisitId)
    ?? visibleVisits[0]
    ?? (statusFilter === 'today' ? null : sortedVisits[0])
    ?? null;
  const selectedVisitReserves = selectedVisit ? visitReserves(selectedVisit) : [];
  const selectedVisitChecklist = selectedVisit ? visitChecklist(selectedVisit) : [];
  const selectedVisitChecklistDone = selectedVisitChecklist.filter(item => item.checked).length;
  const selectedVisitParticipants = selectedVisit ? visitParticipants(selectedVisit) : [];
  const visitWorkspace = useResponsiveWorkspaceNavigation({
    hasDetail: Boolean(selectedVisit),
    initialDetailOpen: Boolean(initialVisitId),
  });
  const attachVisit = sortedVisits.find((visit: any) => visit.id === attachVisitId) ?? null;
  const attachVisitReserveIds = attachVisit ? visitReserveIds(attachVisit) : new Set<string>();
  const attachVisitedNames = new Set(getVisitLocations(attachVisit).map(location => location.buildingName || location.building_name).filter(Boolean));
  if (attachVisit?.building) attachVisitedNames.add(attachVisit.building);
  const attachableReserves = reserves
    .filter((reserve: any) => {
      if (!attachVisit) return false;
      if (reserve.visite_id === attachVisit.id || reserve.visiteId === attachVisit.id || attachVisitReserveIds.has(reserve.id)) return false;
      if (attachVisit.chantier_id && reserve.chantier_id && reserve.chantier_id !== attachVisit.chantier_id) return false;
      if (attachScopeOnly && attachVisitedNames.size && reserve.building && !attachVisitedNames.has(reserve.building)) return false;
      const q = normalizeSearchText(attachSearch);
      if (!q) return true;
      return normalizeSearchText([
        reserve.id,
        reserve.title,
        reserve.description,
        reserve.company,
        ...(reserve.companies ?? []),
        reserve.building,
        reserve.level,
        reserve.zone,
      ].join(' ')).includes(q);
    })
    .slice(0, 80);

  const locationVisit = sortedVisits.find((visit: any) => visit.id === locationVisitId) ?? null;
  const locationProjectId = locationVisit?.chantier_id ?? locationVisit?.chantierId ?? '';
  const locationProject = data?.chantiers?.find((project: any) => project.id === locationProjectId) ?? null;
  const locationBuildings = projectBuildings(locationProject);
  const locationPlans = (data?.sitePlans ?? []).filter((plan: any) => getChantierId(plan) === locationProjectId);
  const locationHasHierarchy = locationBuildings.length > 0;
  const selectedLocationIds = new Set(locationDraft.visitedLocations.map(location => location.buildingId).filter(Boolean));
  const filteredLocationBuildings = locationBuildings.filter((building: any) => {
    const q = normalizeSearchText(locationSearch);
    if (!q) return true;
    return normalizeSearchText(building.name).includes(q) ||
      (building.levels ?? []).some((level: any) => normalizeSearchText(level.name).includes(q));
  });
  const signatureVisit = sortedVisits.find((visit: any) => visit.id === signatureVisitId) ?? null;

  useEffect(() => {
    if (!signatureVisit) return;
    const canvas = signatureCanvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    const width = Math.max(520, Math.floor((rect.width || 520) * ratio));
    const height = Math.max(180, Math.floor((rect.height || 180) * ratio));
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 2.6;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#0f172a';
    signatureStrokeRef.current = null;
    const source = visitSignatureImageSource(signatureData[signatureTab]);
    setSignatureReady(!source);
    if (!source) return;
    const image = new Image();
    image.onload = () => {
      ctx.drawImage(image, 0, 0, (rect.width || 520), (rect.height || 180));
      setSignatureReady(true);
    };
    image.onerror = () => setSignatureReady(true);
    image.src = source;
    return () => {
      image.onload = null;
      image.onerror = null;
    };
  }, [signatureVisit, signatureTab, signatureData]);

  const stats = {
    total: sortedVisits.length,
    today: sortedVisits.filter((visit: any) => visitStatus(visit) !== 'completed' && fieldDateInput(visit.date) === calendarDay).length,
    planned: sortedVisits.filter((visit: any) => visitStatus(visit) === 'planned').length,
    in_progress: sortedVisits.filter((visit: any) => visitStatus(visit) === 'in_progress').length,
    completed: sortedVisits.filter((visit: any) => visitStatus(visit) === 'completed').length,
  };

  function openAttachModal(visit: any) {
    setAttachVisitId(visit.id);
    setAttachSearch('');
    setAttachScopeOnly(true);
    setAttachSelectedIds([]);
  }

  function toggleAttachSelection(reserveId: string) {
    setAttachSelectedIds(prev => prev.includes(reserveId) ? prev.filter(id => id !== reserveId) : [...prev, reserveId]);
  }

  async function applyAttach() {
    if (!attachVisit || !attachSelectedIds.length) return;
    if (!await onAttachReserves(attachVisit, attachSelectedIds)) return;
    setAttachVisitId('');
    setAttachSelectedIds([]);
  }

  function toggleChecklist(visit: any, itemId: string) {
    const item = visitChecklist(visit).find(entry => entry.id === itemId);
    if (item) void onUpdateChecklistItem(visit, item.id, !item.checked);
  }

  function openLocationModal(visit: any) {
    const locations = getVisitLocations(visit)
      .map(location => ({
        buildingId: location.buildingId ?? location.building_id,
        buildingName: location.buildingName ?? location.building_name ?? location.name ?? '',
        defaultPlanId: location.defaultPlanId ?? location.default_plan_id,
      }))
      .filter(location => location.buildingName);
    setLocationVisitId(visit.id);
    setLocationSearch('');
    setLocationDraft({
      building: visit.building ?? '',
      level: visit.level ?? '',
      zone: visit.zone ?? '',
      defaultPlanId: getVisitDefaultPlanId(visit),
      visitedLocations: locations,
    });
  }

  function toggleLocationBuilding(building: any) {
    setLocationDraft(prev => {
      const exists = prev.visitedLocations.some(location => location.buildingId === building.id);
      return {
        ...prev,
        visitedLocations: exists
          ? prev.visitedLocations.filter(location => location.buildingId !== building.id)
          : [...prev.visitedLocations, { buildingId: building.id, buildingName: building.name }],
      };
    });
  }

  function selectLocationBuildings() {
    const source = locationSearch.trim() ? filteredLocationBuildings : locationBuildings;
    setLocationDraft(prev => {
      const selected = new Set(prev.visitedLocations.map(location => location.buildingId).filter(Boolean));
      const additions = source
        .filter((building: any) => !selected.has(building.id))
        .map((building: any) => ({ buildingId: building.id, buildingName: building.name }));
      return { ...prev, visitedLocations: [...prev.visitedLocations, ...additions] };
    });
  }

  function plansForLocationBuilding(building: any) {
    return locationPlans.filter((plan: any) =>
      getPlanBuildingId(plan) === building.id ||
      (!getPlanBuildingId(plan) && getPlanBuildingName(plan) === building.name)
    );
  }

  function updateLocationPlan(buildingId: string, planId: string) {
    setLocationDraft(prev => ({
      ...prev,
      visitedLocations: prev.visitedLocations.map(location =>
        location.buildingId === buildingId ? { ...location, defaultPlanId: planId || undefined } : location
      ),
    }));
  }

  async function applyLocationEdit() {
    if (!locationVisit) return;
    if (locationHasHierarchy && !locationDraft.visitedLocations.length) {
      window.alert('Sélectionnez au moins un bâtiment pour le périmètre de visite.');
      return;
    }
    const singleLocation = locationHasHierarchy && locationDraft.visitedLocations.length === 1
      ? locationDraft.visitedLocations[0]
      : null;
    await onUpdateVisit(locationVisit, {
      visited_locations: locationHasHierarchy ? locationDraft.visitedLocations : null,
      building: locationHasHierarchy ? (singleLocation?.buildingName ?? null) : (locationDraft.building || null),
      level: locationHasHierarchy ? null : (locationDraft.level || null),
      zone: locationHasHierarchy ? null : (locationDraft.zone || null),
      default_plan_id: locationHasHierarchy ? (singleLocation?.defaultPlanId ?? null) : (locationDraft.defaultPlanId || null),
    });
    setLocationVisitId('');
  }

  function openSignatureModal(visit: any) {
    setSignatureVisitId(visit.id);
    setSignatureTab('conducteur');
    setSignatureData({
      conducteur: visit.conducteur_signature ?? visit.conducteurSignature ?? null,
      entreprise: visit.entreprise_signature ?? visit.entrepriseSignature ?? null,
    });
    setSignatureName(visit.entreprise_signataire ?? visit.entrepriseSignataire ?? '');
    setSignatureReady(false);
  }

  function signaturePoint(event: PointerEvent<HTMLCanvasElement>) {
    const canvas = signatureCanvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  function beginSignature(event: PointerEvent<HTMLCanvasElement>) {
    const ctx = signatureCanvasRef.current?.getContext('2d');
    if (!ctx || !signatureReady || savingSignature || signatureStrokeRef.current || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const { x, y } = signaturePoint(event);
    signatureStrokeRef.current = { pointerId: event.pointerId, x, y, drawn: false };
    ctx.beginPath();
    ctx.moveTo(x, y);
  }

  function drawSignature(event: PointerEvent<HTMLCanvasElement>) {
    const stroke = signatureStrokeRef.current;
    const ctx = signatureCanvasRef.current?.getContext('2d');
    if (!stroke || stroke.pointerId !== event.pointerId || !ctx) return;
    const { x, y } = signaturePoint(event);
    if (!stroke.drawn && Math.hypot(x - stroke.x, y - stroke.y) < 1) return;
    ctx.lineTo(x, y);
    ctx.stroke();
    stroke.drawn = true;
  }

  function endSignature(event: PointerEvent<HTMLCanvasElement>) {
    const stroke = signatureStrokeRef.current;
    const canvas = signatureCanvasRef.current;
    if (!stroke || stroke.pointerId !== event.pointerId || !canvas) return;
    signatureStrokeRef.current = null;
    if (stroke.drawn) {
      const dataUrl = canvas.toDataURL('image/png');
      setSignatureData(prev => ({ ...prev, [signatureTab]: dataUrl }));
    }
  }

  function clearSignature() {
    signatureStrokeRef.current = null;
    const canvas = signatureCanvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (canvas && ctx) ctx.clearRect(0, 0, canvas.width, canvas.height);
    setSignatureData(prev => ({ ...prev, [signatureTab]: null }));
  }

  async function saveSignature() {
    if (!signatureVisit || savingSignature) return;
    setSavingSignature(true);
    try {
      const [conducteurInk, entrepriseInk] = await Promise.all([
        visitSignatureHasInk(signatureData.conducteur),
        visitSignatureHasInk(signatureData.entreprise),
      ]);
      if (!conducteurInk && !entrepriseInk) {
        window.alert('Ajoutez au moins une signature avant d’enregistrer.');
        return;
      }
      if (entrepriseInk && !signatureName.trim()) {
        window.alert('Renseignez le nom du signataire entreprise.');
        return;
      }
      if (await onUpdateVisit(signatureVisit, {
        conducteur_signature: conducteurInk ? signatureData.conducteur : null,
        entreprise_signature: entrepriseInk ? signatureData.entreprise : null,
        entreprise_signataire: entrepriseInk ? signatureName.trim() : null,
        signed_at: todayISO(),
        status: 'completed',
      })) setSignatureVisitId('');
    } finally {
      setSavingSignature(false);
    }
  }

  if (restricted) {
    return (
      <section className={styles.panel}>
        <div className={styles.restrictedState}>
          <span>🔒</span>
          <strong>Visites réservées à l’équipe chantier</strong>
          <p>Les sous-traitants consultent leurs réserves et échanges, mais ne pilotent pas les comptes rendus de visite.</p>
        </div>
      </section>
    );
  }

  return (
    <div
      className={styles.visitesWorkspace}
      data-testid="web-visits-workspace"
      data-compact-detail={visitWorkspace.isCompact && visitWorkspace.detailOpen ? 'true' : 'false'}
    >
      {visitWorkspace.showList && <section className={styles.visitesListPanel}>
        <div className={styles.visitPanelHeader}>
          <div>
            <p className={styles.eyebrow}>Suivi terrain</p>
            <h2>Visites chantier</h2>
            <span className={styles.visitListSummary} role="status" aria-live="polite">
              {visibleVisits.length} affichée{visibleVisits.length > 1 ? 's' : ''} sur {stats.total}
            </span>
          </div>
          {canCreate ? (
            <button type="button" onClick={onCreateVisit}>
              <WorkspaceIcon name="plus" size={18} />
              <span>Créer</span>
            </button>
          ) : null}
        </div>
        <WorkspaceSearch
          value={visitSearch}
          placeholder="Rechercher une visite…"
          clearLabel="Effacer la recherche de visites"
          onChange={setVisitSearch}
        />
        <div className={styles.visitStatusRail} role="toolbar" aria-label="Filtrer les visites par statut">
          {[
            { key: 'all' as const, label: t('visits.total'), value: stats.total },
            { key: 'today' as const, label: 'Visites du jour', value: stats.today },
            { key: 'planned' as const, label: t('visits.planned'), value: stats.planned },
            { key: 'in_progress' as const, label: t('visits.inProgress'), value: stats.in_progress },
            { key: 'completed' as const, label: t('visits.completed'), value: stats.completed },
          ].map(item => (
            <button
              key={item.key}
              type="button"
              data-active={statusFilter === item.key ? 'true' : 'false'}
              aria-pressed={statusFilter === item.key}
              onClick={() => setStatusFilter(item.key)}
            >
              <span>{item.label}</span>
              <strong>{item.value}</strong>
            </button>
          ))}
        </div>
        <div className={styles.visitCardsList}>
          {visibleVisits.map((visit: any) => {
            const type = VISIT_TYPE_OPTIONS.find(option => option.value === visitType(visit)) ?? VISIT_TYPE_OPTIONS[0];
            const status = visitStatus(visit);
            const cardReserves = visitReserves(visit);
            const checklist = visitChecklist(visit);
            const done = checklist.filter(item => item.checked).length;
            const selected = selectedVisit?.id === visit.id;
            return (
              <button
                key={visit.id}
                type="button"
                className={selected ? styles.visitCardActive : styles.visitCard}
                aria-current={selected ? 'true' : undefined}
                onClick={() => {
                  setSelectedVisitId(visit.id);
                  visitWorkspace.openDetail();
                }}
              >
                <div className={styles.visitCardTop}>
                  <span className={styles.visitTypePill} style={{ color: type.color, background: `${type.color}16` }}>{type.label}</span>
                  <span className={`${styles.visitStatusPill} ${styles[`visitStatus_${status}`] ?? ''}`}>{t(`visits.status.${status}`)}</span>
                </div>
                <strong>{visit.title}</strong>
                <small>{prettyDate(visit.date)}{timeRange(visit) ? ` · ${timeRange(visit)}` : ''}</small>
                <span>{visitLocationLabel(visit)}</span>
                <div className={styles.visitCardFooter}>
                  <em>{t('visits.reserveCount', { count: cardReserves.length })}</em>
                  <em>{checklist.length ? `${done}/${checklist.length}` : t('visits.noChecklistShort')}</em>
                </div>
              </button>
            );
          })}
          {!visibleVisits.length && (
            <p className={styles.empty}>{visitSearch.trim() ? 'Aucune visite ne correspond à cette recherche.' : t('visits.empty')}</p>
          )}
        </div>
      </section>}

      {visitWorkspace.showDetail && <section
        className={styles.visitDetailPanel}
        id={selectedVisit ? 'search-visites-' + selectedVisit.id : undefined}
        tabIndex={-1}
      >
        {selectedVisit ? (
          <>
            {visitWorkspace.isCompact ? (
              <div className={styles.visitMobileBack}>
                <WorkspaceBackButton label="Retour aux visites" onClick={visitWorkspace.closeDetail} />
              </div>
            ) : null}
            <div className={styles.visitDetailHeader}>
              <div className={styles.visitDetailHeading}>
                <p className={styles.eyebrow}>{t(`visits.type.${visitType(selectedVisit)}`)}</p>
                <h2>{selectedVisit.title}</h2>
                <span>{prettyDate(selectedVisit.date)}{timeRange(selectedVisit) ? ` · ${timeRange(selectedVisit)}` : ''}</span>
              </div>
              <div className={styles.visitDetailActions}>
                {editable ? (
                  <button type="button" className={styles.visitPrimaryAction} onClick={() => openSignatureModal(selectedVisit)}>
                    <WorkspaceIcon name="document" size={18} />
                    <span>{selectedVisit.signed_at || selectedVisit.signedAt ? 'Signatures' : 'Signer la visite'}</span>
                  </button>
                ) : null}
                <select
                  aria-label="Statut de la visite"
                  value={visitStatus(selectedVisit)}
                  onChange={event => onUpdateVisit(selectedVisit, { status: event.target.value })}
                  disabled={!editable}
                >
                  {Object.entries(VISIT_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
                {canDelete ? (
                  <details className={styles.visitDangerMenu}>
                    <summary aria-label="Autres actions sur la visite">
                      <WorkspaceIcon name="more" size={20} />
                      <span>Actions</span>
                    </summary>
                    <div>
                      <button type="button" onClick={() => onDeleteVisit(selectedVisit)}>Supprimer la visite</button>
                    </div>
                  </details>
                ) : null}
              </div>
            </div>

            <PageActions>
              <PageAction task="visit" projectId={getChantierId(selectedVisit)}
                context={{ choice: selectedVisit.id, label: selectedVisit.title }} />
              <PageAction task="chat" compact projectId={getChantierId(selectedVisit)}
                context={{ focus: { kind: 'visit', id: selectedVisit.id }, label: selectedVisit.title }} />
            </PageActions>
            {selectedVisit.cover_photo_uri || selectedVisit.coverPhotoUri ? (
              <PrivateMediaImage
                className={styles.visitCoverHero}
                source={assetUrl({ uri: selectedVisit.cover_photo_uri ?? selectedVisit.coverPhotoUri }, 'photos')}
                alt="Photo de couverture de la visite"
              />
            ) : null}

            <dl className={styles.visitInfoGrid} aria-label="Informations de la visite">
              <div><dt>Conducteur</dt><dd>{selectedVisit.conducteur || 'Non renseigné'}</dd></div>
              <div><dt>Périmètre</dt><dd>{visitLocationLabel(selectedVisit)}</dd></div>
              <div><dt>Entreprises</dt><dd>{visitCompanyNames(selectedVisit).join(', ') || 'Aucune'}</dd></div>
              <div><dt>Délai cible</dt><dd>{getVisitReserveDeadline(selectedVisit) || 'Non défini'}</dd></div>
              <div><dt>Réserves</dt><dd>{selectedVisitReserves.length}</dd></div>
              <div><dt>Signatures</dt><dd>{selectedVisit.signed_at || selectedVisit.signedAt ? 'Signée' : 'Non signée'}</dd></div>
            </dl>
            {editable ? (
              <div className={styles.visitDetailQuickActions}>
                <button type="button" onClick={() => setEditingVisit(selectedVisit)}>
                  <WorkspaceIcon name="edit" size={18} />
                  <span>Modifier la visite</span>
                </button>
                <button type="button" onClick={() => openLocationModal(selectedVisit)}>
                  <WorkspaceIcon name="pin" size={18} />
                  <span>Modifier le périmètre</span>
                </button>
              </div>
            ) : null}

            {editable && editingVisit?.id === selectedVisit.id ? (
              <VisitDetailsEditor key={selectedVisit.id} visit={editingVisit} onSave={onUpdateVisit} onClose={() => setEditingVisit(null)} />
            ) : null}

            <nav className={styles.visitSectionNav} aria-label="Sommaire de la visite">
              <a href={`#visit-checklist-${selectedVisit.id}`}>
                <span>Checklist</span>
                <strong>{selectedVisitChecklistDone}/{selectedVisitChecklist.length}</strong>
              </a>
              <a href={`#visit-participants-${selectedVisit.id}`}>
                <span>Participants</span>
                <strong>{selectedVisitParticipants.length}</strong>
              </a>
              <a href={`#visit-reserves-${selectedVisit.id}`}>
                <span>Réserves</span>
                <strong>{selectedVisitReserves.length}</strong>
              </a>
              {canExport ? (
                <a href={`#visit-report-${selectedVisit.id}`}>
                  <span>Compte-rendu</span>
                  <WorkspaceIcon name="document" size={17} />
                </a>
              ) : null}
            </nav>

            {selectedVisit.notes ? (
              <section className={`${styles.visitDetailBlock} ${styles.visitNotesBlock}`}>
                <h3>Notes et objectifs</h3>
                <p>{selectedVisit.notes}</p>
              </section>
            ) : null}

            {visitTags(selectedVisit).length ? (
              <div className={styles.visitTagList}>
                {visitTags(selectedVisit).map(tag => <span key={tag}>{tag}</span>)}
              </div>
            ) : null}

            <section id={`visit-checklist-${selectedVisit.id}`} className={styles.visitDetailBlock}>
              <div className={styles.visitBlockHeader}>
                <div>
                  <h3>Checklist de contrôle</h3>
                  <span>{selectedVisitChecklistDone}/{selectedVisitChecklist.length} points validés</span>
                </div>
              </div>
              {selectedVisitChecklist.length ? (
                <div className={styles.visitChecklistProgress}>
                  <progress
                    max={selectedVisitChecklist.length}
                    value={selectedVisitChecklistDone}
                    aria-label={`${selectedVisitChecklistDone} points validés sur ${selectedVisitChecklist.length}`}
                  />
                </div>
              ) : null}
              <div className={styles.visitChecklistWeb}>
                {selectedVisitChecklist.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    className={item.checked ? styles.visitChecklistDone : styles.visitChecklistTodo}
                    disabled={!editable}
                    aria-pressed={item.checked}
                    onClick={() => toggleChecklist(selectedVisit, item.id)}
                  >
                    <span>{item.checked ? '✓' : ''}</span>
                    {item.label}
                  </button>
                ))}
                {!selectedVisitChecklist.length && <p className={styles.empty}>{t('visits.noChecklist')}</p>}
              </div>
            </section>

            <section id={`visit-participants-${selectedVisit.id}`} className={styles.visitDetailBlock}>
              <div className={styles.visitBlockHeader}>
                <div>
                  <h3>Participants</h3>
                  <span>{selectedVisitParticipants.length} personne{selectedVisitParticipants.length > 1 ? 's' : ''}</span>
                </div>
              </div>
              <div className={styles.visitParticipantGridWeb}>
                {selectedVisitParticipants.map(participant => (
                  <article key={participant.id ?? participant.name}>
                    <span className={styles.visitParticipantAvatar} aria-hidden="true">{initials(participant.name)}</span>
                    <div>
                      <strong>{participant.name}</strong>
                      <span>{[participant.role, participant.company, participant.email].filter(Boolean).join(' · ') || 'Participant'}</span>
                    </div>
                  </article>
                ))}
                {!selectedVisitParticipants.length && <p className={styles.empty}>{t('visits.noParticipant')}</p>}
              </div>
            </section>

            <section id={`visit-reserves-${selectedVisit.id}`} className={styles.visitDetailBlock}>
              <div className={styles.visitBlockHeader}>
                <div>
                  <h3>Réserves de la visite</h3>
                  <span>{selectedVisitReserves.length} rattachée{selectedVisitReserves.length > 1 ? 's' : ''}</span>
                </div>
                {canCreate ? (
                  <div className={styles.visitInlineActions}>
                    <button type="button" onClick={() => openAttachModal(selectedVisit)}>Rattacher existante</button>
                    <button type="button" onClick={() => onCreateReserveFromVisit(selectedVisit)}>Nouvelle réserve</button>
                  </div>
                ) : null}
              </div>
              <div className={styles.visitReserveListWeb}>
                {selectedVisitReserves.map((reserve: any) => (
                  <article key={reserve.id}>
                    <button type="button" onClick={() => onOpenReserve(reserve)}>
                      <strong>{reserveReference(reserve)}</strong>
                      <span>{reserve.title}</span>
                      <small>{[STATUS_LABELS[reserve.status] ?? reserve.status, reserve.company, reserve.building].filter(Boolean).join(' · ')}</small>
                    </button>
                    {(editable || canDelete) ? (
                      <div>
                        {editable ? <button type="button" onClick={() => onUnlinkReserve(selectedVisit, reserve)}>Délier</button> : null}
                        {editable ? <button type="button" onClick={() => onArchiveReserve(reserve)}>{reserve.archived_at ? 'Désarchiver' : 'Archiver'}</button> : null}
                        {canDelete ? <button type="button" onClick={() => onDeleteReserve(reserve)}>Supprimer</button> : null}
                      </div>
                    ) : null}
                  </article>
                ))}
                {!selectedVisitReserves.length && <p className={styles.empty}>{t('visits.noLinkedReserve')}</p>}
              </div>
            </section>

            {canExport ? <section id={`visit-report-${selectedVisit.id}`} className={styles.visitReportCardWeb}>
              <div>
                <strong>Compte-rendu PDF</strong>
                 <span>Structure, checklist, réserves rattachées et signatures de la visite.</span>
              </div>
              <div className={styles.visitReportControls}>
                {(['fr', 'en', 'es'] as const).map(language => (
                  <button
                    key={language}
                    type="button"
                    className={reportLanguage === language ? styles.chipActive : styles.chip}
                    onClick={() => setReportLanguage(language)}
                  >
                    {language.toUpperCase()}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => onGenerateVisitReport(selectedVisit, reportLanguage)}
                  disabled={generatingReport === `visit_report-${reportLanguage}`}
                >
                  {generatingReport === `visit_report-${reportLanguage}` ? 'Génération...' : 'Exporter PDF'}
                </button>
              </div>
            </section> : null}
          </>
        ) : (
          <p className={styles.empty}>Sélectionnez une visite.</p>
        )}
      </section>}

      {locationVisit ? (
        <div className={styles.modalBackdrop} role="dialog" aria-modal="true">
          <div className={`${styles.modalPanel} ${styles.visitLocationModal}`}>
            <div className={styles.modalHeader}>
              <div>
                <p className={styles.eyebrow}>Périmètre de visite</p>
                <h2>Modifier la localisation</h2>
                <span>{locationVisit.title}</span>
              </div>
              <button type="button" onClick={() => setLocationVisitId('')}>Fermer</button>
            </div>
            <div className={styles.reserveModalBody}>
              {locationHasHierarchy ? (
                <>
                  <section className={styles.reserveFormSection}>
                    <div className={styles.reserveFormSectionHeader}>
                      <div>
                        <strong>Bâtiments visités</strong>
                        <span>Ce périmètre limite ensuite la création de réserves depuis cette visite.</span>
                      </div>
                      <span className={styles.reserveCountPill}>{locationDraft.visitedLocations.length} / {locationBuildings.length}</span>
                    </div>
                    <div className={styles.visitBuildingToolbar}>
                      <div className={styles.visitSearch}>
                        <span>⌕</span>
                        <input value={locationSearch} onChange={event => setLocationSearch(event.target.value)} placeholder="Rechercher bâtiment ou niveau..." />
                      </div>
                      <button type="button" onClick={selectLocationBuildings}>
                        {locationSearch.trim() ? 'Sélectionner les résultats' : 'Tout sélectionner'}
                      </button>
                      <button type="button" disabled={!locationDraft.visitedLocations.length} onClick={() => setLocationDraft(prev => ({ ...prev, visitedLocations: [] }))}>
                        Effacer
                      </button>
                    </div>
                    {locationDraft.visitedLocations.length ? (
                      <div className={styles.visitSelectedLocations}>
                        {locationDraft.visitedLocations.slice(0, 12).map(location => (
                          <button
                            key={location.buildingId ?? location.buildingName}
                            type="button"
                            onClick={() => setLocationDraft(prev => ({
                              ...prev,
                              visitedLocations: prev.visitedLocations.filter(item =>
                                location.buildingId ? item.buildingId !== location.buildingId : item.buildingName !== location.buildingName
                              ),
                            }))}
                          >
                            {location.buildingName} ×
                          </button>
                        ))}
                        {locationDraft.visitedLocations.length > 12 ? <span>+{locationDraft.visitedLocations.length - 12}</span> : null}
                      </div>
                    ) : null}
                    <div className={styles.visitBuildingGrid}>
                      {filteredLocationBuildings.map((building: any) => {
                        const active = selectedLocationIds.has(building.id);
                        return (
                          <button
                            key={building.id}
                            type="button"
                            className={active ? styles.visitBuildingCardActive : styles.visitBuildingCard}
                            onClick={() => toggleLocationBuilding(building)}
                          >
                            <span className={styles.visitBuildingIcon}>{active ? '✓' : '▦'}</span>
                            <strong>{building.name}</strong>
                            <small>{(building.levels ?? []).length} niveaux</small>
                          </button>
                        );
                      })}
                      {!filteredLocationBuildings.length ? <p className={styles.empty}>Aucun bâtiment trouvé.</p> : null}
                    </div>
                  </section>
                  {locationDraft.visitedLocations.length ? (
                    <section className={styles.reserveFormSection}>
                      <div className={styles.reserveFormSectionHeader}>
                        <div>
                          <strong>Plans par défaut</strong>
                          <span>Chaque bâtiment peut préparer le plan proposé lors de la création d’une réserve.</span>
                        </div>
                      </div>
                      <div className={styles.visitLocationPreview}>
                        {locationDraft.visitedLocations.map(location => {
                          const building = locationBuildings.find((item: any) => item.id === location.buildingId || item.name === location.buildingName);
                          const buildingPlans = building ? plansForLocationBuilding(building) : [];
                          return (
                            <div key={location.buildingId ?? location.buildingName} className={styles.visitSelectedLocationCard}>
                              <div>
                                <strong>{location.buildingName}</strong>
                                <small>{buildingPlans.length} plan{buildingPlans.length > 1 ? 's' : ''} disponible{buildingPlans.length > 1 ? 's' : ''}</small>
                              </div>
                              <select
                                value={location.defaultPlanId ?? ''}
                                disabled={!location.buildingId}
                                onChange={event => location.buildingId && updateLocationPlan(location.buildingId, event.target.value)}
                                className={styles.visitPlanSelect}
                              >
                                <option value="">Aucun plan par défaut</option>
                                {buildingPlans.map((plan: any) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
                              </select>
                            </div>
                          );
                        })}
                      </div>
                    </section>
                  ) : null}
                </>
              ) : (
                <section className={styles.reserveFormSection}>
                  <div className={styles.reserveFormSectionHeader}>
                    <div>
                      <strong>Localisation simple</strong>
                      <span>Bâtiment, niveau, zone et plan de référence.</span>
                    </div>
                  </div>
                  <div className={styles.reserveModalGrid}>
                    <label>
                      Bâtiment
                      <input value={locationDraft.building} onChange={event => setLocationDraft(prev => ({ ...prev, building: event.target.value }))} />
                    </label>
                    <label>
                      Niveau
                      <input value={locationDraft.level} onChange={event => setLocationDraft(prev => ({ ...prev, level: event.target.value }))} />
                    </label>
                    <label>
                      Zone
                      <input value={locationDraft.zone} onChange={event => setLocationDraft(prev => ({ ...prev, zone: event.target.value }))} />
                    </label>
                    <label>
                      Plan de référence
                      <select value={locationDraft.defaultPlanId} onChange={event => setLocationDraft(prev => ({ ...prev, defaultPlanId: event.target.value }))}>
                        <option value="">Aucun plan</option>
                        {locationPlans.map((plan: any) => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
                      </select>
                    </label>
                  </div>
                </section>
              )}
            </div>
            <div className={styles.modalActions}>
              <button type="button" onClick={() => setLocationVisitId('')}>Annuler</button>
              <button type="button" onClick={applyLocationEdit}>Enregistrer</button>
            </div>
          </div>
        </div>
      ) : null}

      {signatureVisit ? (
        <div className={styles.modalBackdrop} role="dialog" aria-modal="true">
          <div className={`${styles.modalPanel} ${styles.visitSignatureModal}`}>
            <div className={styles.modalHeader}>
              <div>
                <p className={styles.eyebrow}>Compte-rendu de visite</p>
                <h2>Signatures</h2>
                <span>{signatureVisit.title}</span>
              </div>
              <button type="button" onClick={() => setSignatureVisitId('')}>Fermer</button>
            </div>
            <div className={styles.reserveModalBody}>
              <div className={styles.visitSignatureTabs}>
                <button type="button" className={signatureTab === 'conducteur' ? styles.segmentedActive : ''} onClick={() => setSignatureTab('conducteur')}>
                  Conducteur
                </button>
                <button type="button" className={signatureTab === 'entreprise' ? styles.segmentedActive : ''} onClick={() => setSignatureTab('entreprise')}>
                  Entreprise
                </button>
              </div>
              <section className={styles.visitSignatureBox}>
                <div className={styles.visitSignatureHeader}>
                  <div>
                    <strong>{signatureTab === 'conducteur' ? (signatureVisit.conducteur || 'Conducteur') : 'Représentant entreprise'}</strong>
                    <span>Signez dans la zone ci-dessous, comme sur mobile.</span>
                  </div>
                  {signatureTab === 'entreprise' ? (
                    <input value={signatureName} onChange={event => setSignatureName(event.target.value)} placeholder="Nom du signataire entreprise" />
                  ) : null}
                </div>
                <canvas
                  ref={signatureCanvasRef}
                  className={styles.visitSignatureCanvas}
                  onPointerDown={beginSignature}
                  onPointerMove={drawSignature}
                  onPointerUp={endSignature}
                  onPointerCancel={endSignature}
                  aria-label="Zone de signature"
                />
                <div className={styles.visitSignatureActions}>
                  <button type="button" onClick={clearSignature} disabled={savingSignature}>Effacer cette signature</button>
                  <span>{signatureData[signatureTab] ? 'Signature présente.' : 'Tracez la signature avec la souris ou le doigt.'}</span>
                </div>
              </section>
            </div>
            <div className={styles.modalActions}>
              <button type="button" onClick={() => setSignatureVisitId('')}>Annuler</button>
              <button type="button" onClick={saveSignature} disabled={savingSignature}>Enregistrer les signatures</button>
            </div>
          </div>
        </div>
      ) : null}

      {attachVisit ? (
        <div className={styles.modalBackdrop} role="dialog" aria-modal="true">
          <div className={`${styles.modalPanel} ${styles.visitAttachModal}`}>
            <div className={styles.modalHeader}>
              <div>
                <p className={styles.eyebrow}>Réserves existantes</p>
                <h2>Rattacher à la visite</h2>
                <span>{attachVisit.title}</span>
              </div>
              <button type="button" onClick={() => setAttachVisitId('')}>Fermer</button>
            </div>
            <div className={styles.reserveModalBody}>
              <div className={styles.visitBuildingToolbar}>
                <div className={styles.visitSearch}>
                  <span>⌕</span>
                  <input value={attachSearch} onChange={event => setAttachSearch(event.target.value)} placeholder="Rechercher ID, titre, entreprise, bâtiment..." />
                </div>
                <button type="button" className={attachScopeOnly ? styles.chipActive : styles.chip} onClick={() => setAttachScopeOnly(prev => !prev)}>
                  Périmètre visite
                </button>
              </div>
              <div className={styles.visitAttachList}>
                {attachableReserves.map((reserve: any) => {
                  const active = attachSelectedIds.includes(reserve.id);
                  return (
                    <button
                      key={reserve.id}
                      type="button"
                      className={active ? styles.visitAttachReserveActive : styles.visitAttachReserve}
                      onClick={() => toggleAttachSelection(reserve.id)}
                    >
                      <span>{active ? '✓' : ''}</span>
                      <strong>{reserveReference(reserve)}</strong>
                      <div>
                        <b>{reserve.title}</b>
                        <small>{[reserve.company, reserve.building, reserve.level].filter(Boolean).join(' · ')}</small>
                        {((reserve.visite_id && reserve.visite_id !== attachVisit?.id) || visites.some((row: any) => row.id !== attachVisit?.id && Array.isArray(row.reserve_ids) && row.reserve_ids.includes(reserve.id))) ? <small>Déjà liée à une autre visite</small> : null}
                      </div>
                    </button>
                  );
                })}
                {!attachableReserves.length && <p className={styles.empty}>Aucune réserve disponible pour ce périmètre.</p>}
              </div>
            </div>
            <div className={styles.modalActions}>
              <button type="button" onClick={() => setAttachVisitId('')}>Annuler</button>
              <button type="button" onClick={applyAttach} disabled={!attachSelectedIds.length}>
                Rattacher {attachSelectedIds.length ? `(${attachSelectedIds.length})` : ''}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function PlanningView({ tasks, visites, reserves, companies, profile, editable, canCreate, onUpdateTask, onAddTaskComment, onChangeTaskComment, commentUserId, commentUserName, onDeleteTask, onCreateTask, onOpenReserve, onOpenVisit, initialTaskId, initialCompanyId, correctiveReserve, onCloseCorrectiveTask }: any) {
  const { t, locale } = useWebI18n();
  if (profile?.role === 'sous_traitant') return <RestrictedTool title="Planning" />;
  return (
    <PlanningWorkspace
      tasks={tasks}
      scheduleReview={<ScheduleReview tasks={tasks} />}
      taskReview={task => (
        <PageActions>
          {task.status !== 'done' && <PageAction task="delays" projectId={getChantierId(task)}
            context={{ focus: { kind: 'task', id: task.id }, label: task.title }} />}
          <PageAction task="chat" projectId={getChantierId(task)}
            context={{ focus: { kind: 'task', id: task.id }, label: task.title }} />
        </PageActions>
      )}
      visites={visites}
      reserves={reserves}
      companies={companies}
      editable={editable}
      canCreate={canCreate}
      locale={locale}
      emptyTaskLabel={t('empty.noTask')}
      reserveStatusLabels={STATUS_LABELS}
      visitStatusLabels={VISIT_STATUS_LABELS}
      onUpdateTask={onUpdateTask}
      onAddTaskComment={onAddTaskComment}
      onChangeTaskComment={onChangeTaskComment}
      commentUserId={commentUserId}
      commentUserName={commentUserName}
      onDeleteTask={onDeleteTask}
      onCreateTask={onCreateTask}
      onOpenReserve={onOpenReserve}
      onOpenVisit={onOpenVisit}
      initialTaskId={initialTaskId}
      initialCompanyId={initialCompanyId}
      correctiveReserve={correctiveReserve}
      onCloseCorrectiveTask={onCloseCorrectiveTask}
    />
  );
}

type GalleryPhotoDetails = { caption: string; location: string };

function GalleryPhotoForm({ title, details, busy, onSave, onCancel }: {
  title: string;
  details: GalleryPhotoDetails;
  busy: boolean;
  onSave: (details: GalleryPhotoDetails) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(details);
  return (
    <form aria-label={title} className={styles.galleryPhotoForm} onSubmit={event => { event.preventDefault(); onSave(draft); }}>
      <label><span>Légende</span><input autoFocus maxLength={500} value={draft.caption} onChange={event => setDraft({ ...draft, caption: event.target.value })} /></label>
      <TextAssistControls compact label="légende de la photo" value={draft.caption} onChange={caption => setDraft(current => ({ ...current, caption }))} context="comment" maxLength={500} disabled={busy} />
      <label><span>Emplacement</span><input maxLength={200} value={draft.location} onChange={event => setDraft({ ...draft, location: event.target.value })} /></label>
      <div className={styles.galleryFormActions}>
        <button type="button" disabled={busy} onClick={onCancel}>Annuler</button>
        <button type="submit" disabled={busy}>Enregistrer la photo</button>
      </div>
    </form>
  );
}

function MediaView({ profile, photos, documents, isSubcontractor, channels, onAddPhoto, onEditPhoto, onDeletePhoto, onSharePhoto, canExportPhoto }: {
  profile: Profile | null; photos: any[]; documents: any[]; isSubcontractor?: boolean; channels: MessageChannelRecord[];
  onAddPhoto?: (file: File, details: GalleryPhotoDetails) => Promise<void>;
  onEditPhoto?: (photo: any, details: GalleryPhotoDetails) => Promise<void>;
  onDeletePhoto?: (photo: any) => Promise<void>;
  onSharePhoto?: (photo: any, channelId: string, caption: string) => Promise<void>; canExportPhoto: boolean;
}) {
  const [query, setQuery] = useState('');
  const [authorFilter, setAuthorFilter] = useState('');
  const [sharingId, setSharingId] = useState('');
  const [draftPhoto, setDraftPhoto] = useState<File | null>(null);
  const [editingPhoto, setEditingPhoto] = useState<any>(null);
  const [channelId, setChannelId] = useState('');
  const [shareCaption, setShareCaption] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');

  async function run(action: () => Promise<void>, success?: string) {
    if (busy) return;
    setBusy(true); setError(''); setFeedback('');
    try { await action(); setFeedback(success ?? ''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Action indisponible.'); }
    finally { setBusy(false); }
  }

  async function exportPhoto(photo: any) {
    const ref = assetUrl(photo, 'photos');
    if (!ref) throw new Error('Photo indisponible.');
    const resolved = (await resolvePrivateMediaRefs([ref])).get(ref);
    if (!resolved) throw new Error('Photo indisponible.');
    const response = await fetch(resolved);
    if (!response.ok) throw new Error('Téléchargement impossible.');
    const blob = await response.blob();
    const name = safeStorageName(photo.comment || photo.name || 'photo-buildtrack');
    const filename = /\.[a-z0-9]{2,5}$/i.test(name) ? name : name + '.' + (blob.type.split('/')[1] || 'jpg');
    const file = new File([blob], filename, { type: blob.type });
    if (navigator.canShare?.({ files: [file] })) {
      try { await navigator.share({ files: [file] }); return; }
      catch (cause) {
        if (cause instanceof DOMException && cause.name === 'AbortError') return;
        if (!(cause instanceof DOMException && cause.name === 'NotAllowedError')) throw cause;
      }
    }
    downloadBlobFile(file, filename);
  }
  // Recherche différée : la frappe reste fluide même avec des centaines de photos.
  const deferredQuery = useDeferredValue(query);
  const q = deferredQuery.trim().toLowerCase();
  const authors = useMemo(() => [...new Set<string>(
    photos.map(photo => String(photo.taken_by ?? photo.takenBy ?? '').trim()).filter(Boolean),
  )].sort((a, b) => a.localeCompare(b)), [photos]);
  const activeAuthor = authors.includes(authorFilter) ? authorFilter : '';
  const filteredPhotos = useMemo(() => photos.filter(photo =>
    (!activeAuthor || String(photo.taken_by ?? photo.takenBy ?? '').trim() === activeAuthor) &&
    (!q || [photo.title, photo.name, photo.comment, photo.location, photo.taken_by, photo.takenBy].join(' ').toLowerCase().includes(q))
  ), [photos, q, activeAuthor]);
  const filteredDocuments = useMemo(() => documents.filter(document => !q || [document.title, document.name, document.file_name, document.category].join(' ').toLowerCase().includes(q)), [documents, q]);
  return (
    <div className={styles.stack}>
      <section className={styles.panel}>
        <div className={styles.panelHeaderCompact}>
          <div>
            <h2>Médias chantier</h2>
            <p>
              {isSubcontractor
                ? 'Photos liées à vos réserves.'
                : 'Photos, documents et pièces jointes synchronisés depuis le terrain.'}
            </p>
          </div>
          <input className={styles.compactSearch} value={query} onChange={event => setQuery(event.target.value)} placeholder="Rechercher média, zone, auteur..." />
        </div>
      </section>
      <section className={styles.panel}>
        <h2>Photos</h2>
        {authors.length > 0 ? <label className={styles.galleryActions}>
          Filtrer les photos par auteur
          <select value={activeAuthor} onChange={event => setAuthorFilter(event.target.value)}>
            <option value="">Tous les auteurs</option>
            {authors.map(author => <option key={author} value={author}>{author}</option>)}
          </select>
        </label> : null}
        {onAddPhoto ? <label className={styles.galleryUpload}>Ajouter une photo<input type="file" accept="image/*" capture="environment" disabled={busy} onChange={event => {
          const file = event.currentTarget.files?.[0];
          if (file) setDraftPhoto(file);
          event.currentTarget.value = '';
        }} /></label> : null}
        {draftPhoto && onAddPhoto ? (
          <GalleryPhotoForm key={draftPhoto.name + draftPhoto.lastModified} title="Informations de la nouvelle photo"
            details={{ caption: draftPhoto.name, location: '' }} busy={busy} onCancel={() => setDraftPhoto(null)}
            onSave={details => void run(async () => {
              await onAddPhoto(draftPhoto, details);
              setDraftPhoto(null);
            }, 'Photo conservée pour synchronisation.')} />
        ) : null}
        {error ? <p role="alert">{error}</p> : null}
        {feedback ? <p role="status">{feedback}</p> : null}
        <div className={styles.mediaGrid}>
          {filteredPhotos.map((photo: any) => {
            const linked = photo.reserve_id ?? photo.reserveId;
            const target = linked && webPhotoTarget(profile, { ...photo, id: linked });
            if (target) return (
              <article key={photo.id ?? photo.uri} className={styles.galleryPhoto}>
                <div className={styles.mediaCard}>
                  <PrivatePhotoFrame target={target} photo={photo} compact fit="cover" />
                  <strong>{photo.comment ?? photo.title ?? photo.name ?? 'Photo de réserve'}</strong>
                  <small>{photo.location || photo.building || 'Sans localisation'} · {prettyDate(photo.taken_at ?? photo.takenAt ?? photo.created_at, true)}</small>
                </div>
              </article>
            );
            const ref = assetUrl(photo, 'photos');
            return (
              <article key={photo.id ?? ref} className={styles.galleryPhoto}><PrivateMediaLink className={styles.mediaCard} source={ref}>
                {ref ? <PrivateMediaImage source={ref} alt={photo.comment ?? photo.title ?? 'Photo chantier'} /> : <span>Photo</span>}
                <strong>{photo.comment ?? photo.title ?? photo.name ?? 'Photo chantier'}</strong>
                <small>{photo.location || photo.building || 'Sans localisation'} · {prettyDate(photo.taken_at ?? photo.takenAt ?? photo.created_at, true)}</small>
              </PrivateMediaLink>
              <div className={styles.galleryActions}>
                {ref && onSharePhoto && channels.length ? <button type="button" onClick={() => { setSharingId(photo.id); setChannelId(''); setShareCaption(photo.comment ?? ''); }}>Partager dans un canal</button> : null}
                {ref && canExportPhoto ? <button type="button" disabled={busy} onClick={() => void run(() => exportPhoto(photo))}>Partager ou télécharger</button> : null}
                {onEditPhoto && !photo.reserve_id && !photo.reserveId ? (
                  <button type="button" disabled={busy} onClick={() => setEditingPhoto(photo)}>Modifier la légende ou l’emplacement</button>
                ) : null}
                {onDeletePhoto && !photo.reserve_id && !photo.reserveId ? <button type="button" disabled={busy} onClick={() => {
                  if (window.confirm('Retirer cette photo de la galerie ?')) void run(() => onDeletePhoto(photo), 'Photo retirée.');
                }}>Retirer</button> : null}
              </div>
              {editingPhoto?.id === photo.id && onEditPhoto ? (
                <GalleryPhotoForm key={photo.id} title="Modifier les informations de la photo"
                  details={{ caption: editingPhoto.comment ?? '', location: editingPhoto.location ?? '' }} busy={busy}
                  onCancel={() => setEditingPhoto(null)} onSave={details => void run(async () => {
                    await onEditPhoto(editingPhoto, details);
                    setEditingPhoto(null);
                  }, 'Informations conservées pour synchronisation.')} />
              ) : null}
              {sharingId === photo.id && onSharePhoto ? <form className={styles.galleryActions} onSubmit={event => {
                event.preventDefault();
                if (channelId) void run(async () => { await onSharePhoto(photo, channelId, shareCaption); setSharingId(''); }, 'Photo partagée.');
              }}>
                <label>Légende du message<input maxLength={500} value={shareCaption} onChange={event => setShareCaption(event.target.value)} /></label>
                <TextAssistControls compact label="légende du message" value={shareCaption} onChange={setShareCaption} context="comment" maxLength={500} disabled={busy} />
                <label>Canal<select required value={channelId} onChange={event => setChannelId(event.target.value)}>
                  <option value="">Choisir un canal</option>
                  {channels.map(channel => <option key={channel.id} value={channel.id}>{channel.name || channel.id}</option>)}
                </select></label>
                <button type="submit" disabled={busy || !channelId}>Envoyer la photo</button>
                <button type="button" onClick={() => setSharingId('')}>Annuler</button>
              </form> : null}</article>
            );
          })}
          {!filteredPhotos.length && <p className={styles.empty}>Aucune photo trouvée.</p>}
        </div>
      </section>
      {!isSubcontractor && (
        <section className={styles.panel}>
          <h2>Documents</h2>
          <div className={styles.documentList}>
            {filteredDocuments.map((document: any) => {
              const ref = assetUrl(document, 'documents');
              return (
                <PrivateMediaLink key={document.id ?? ref} className={styles.documentRow} source={ref}>
                  <span>{String(document.file_type ?? document.type ?? 'DOC').slice(0, 4).toUpperCase()}</span>
                  <div>
                    <strong>{document.title ?? document.name ?? document.file_name ?? 'Document'}</strong>
                    <small>{document.category ?? 'GED'} · {prettyDate(document.uploaded_at ?? document.created_at, true)}</small>
                  </div>
                </PrivateMediaLink>
              );
            })}
            {!filteredDocuments.length && <p className={styles.empty}>Aucun document trouvé.</p>}
          </div>
        </section>
      )}
    </div>
  );
}

function RapportsView({
  reportScopeKey,
  projectName,
  includeArchived,
  stats,
  reserves,
  plans,
  visites,
  incidents,
  tasks,
  companies,
  selectedReserve,
  language,
  setLanguage,
  generatingReport,
  canExport,
  onGenerate,
  onDownloadCsv,
}: any) {
  const disabled = Boolean(generatingReport) || !canExport;
  const { lang } = useWebI18n();
  const [pdfRequest, setPdfRequest] = useState<{ scope: string; type: 'global_reserves' | 'plans' } | null>(null);
  const pdfRows = useMemo(() => reserves.filter((row: any) =>
    !isReserveDeleted(row) && (includeArchived || !isReserveArchived(row))
  ), [reserves, includeArchived]);
  const pdfPlanIds = new Set(pdfRows.map(getReservePlanId));
  const pdfPlans = plans.filter((plan: any) => pdfPlanIds.has(String(plan.id)));
  const pdfPlanRows = useMemo(() => {
    const ids = new Set(plans.map((plan: any) => String(plan.id)));
    return pdfRows.filter((row: any) => ids.has(getReservePlanId(row)));
  }, [plans, pdfRows]);
  const pdfScopeLabel = localize(normalizeReportLang(lang), 'Vue filtrée', 'Filtered view', 'Vista filtrada');
  const [selectedVisitId, setSelectedVisitId] = useState('');
  const selectedVisit = visites.find((visit: any) => visit.id === selectedVisitId) ?? visites[0] ?? null;
  const [selectedIncidentId, setSelectedIncidentId] = useState('');
  const [selectedCompanyId, setSelectedCompanyId] = useState('');
  const selectedIncident = incidents.find((item: any) => item.id === selectedIncidentId) ?? incidents[0];
  const selectedCompany = companies.find((item: any) => item.id === selectedCompanyId) ?? companies[0];
  return (
    <div className={styles.stack}>
      <div className={styles.kpiGrid}>
        <Kpi title="Réserves exportables" value={pdfRows.length} hint={`${stats.closed} clôturées`} />
        <Kpi title="Plans" value={plans.length} hint="Avec réserves et épingles" tone="green" />
        <Kpi title="Visites" value={visites.length} hint="Comptes rendus" tone="amber" />
        <Kpi title="Incidents" value={incidents.length} hint="Suivi sécurité" tone="red" />
      </div>
      <section className={styles.panel}>
        <div className={styles.panelHeaderCompact}>
          <div>
            <h2>Exports et rapports</h2>
            <p>Générez les PDF depuis le web avec les mêmes données Supabase que l’application mobile.</p>
          </div>
          <div className={styles.segmented}>
            {(['fr', 'en', 'es'] as const).map(lang => (
              <button key={lang} type="button" className={language === lang ? styles.segmentedActive : ''} onClick={() => setLanguage(lang)}>
                {lang.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
        <div className={styles.reportGrid}>
          <ReportCard title="Rapport journalier" text="Présences, tâches en cours, réserves et incidents."
            disabled={disabled} loading={generatingReport === `daily-${language}`} onClick={() => onGenerate('daily')} />
          <ReportCard title="Rapport hebdomadaire" text="Synthèse du chantier, avancement par entreprise et alertes."
            disabled={disabled} loading={generatingReport === `weekly-${language}`} onClick={() => onGenerate('weekly')} />
          <article className={styles.reportCard}>
            <strong>Fiche incident</strong>
            <select aria-label="Incident à exporter" value={selectedIncident?.id ?? ''} onChange={event => setSelectedIncidentId(event.target.value)}>
              {!incidents.length && <option value="">Aucun incident</option>}
              {incidents.map((item: any) => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select>
            <button type="button" disabled={disabled || !selectedIncident} onClick={() => onGenerate('incident', { incident: selectedIncident })}>Télécharger PDF</button>
          </article>
          <article className={styles.reportCard}>
            <strong>Bon de réserves par entreprise</strong>
            <select aria-label="Entreprise à exporter" value={selectedCompany?.id ?? ''} onChange={event => setSelectedCompanyId(event.target.value)}>
              {!companies.length && <option value="">Aucune entreprise avec des réserves</option>}
              {companies.map((item: any) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
            <button type="button" disabled={disabled || !selectedCompany} onClick={() => onGenerate('company_slip', { company: selectedCompany })}>Télécharger PDF</button>
          </article>
          <article className={styles.reportCard}>
            <strong>Réserves CSV</strong>
            <p>Tableau des réserves du chantier, à ouvrir dans un tableur.</p>
            <button type="button" disabled={disabled} onClick={onDownloadCsv}>Télécharger CSV</button>
          </article>
          <ReportCard
            title="Rapport réserves"
            text="Liste détaillée, synthèse par statut et par entreprise."
            meta={`${pdfRows.length} réserves · ${pdfScopeLabel}`}
            disabled={disabled || !pdfRows.length}
            loading={generatingReport === `global_reserves-${language}`}
            actionLabel="Préparer le PDF"
            onClick={() => setPdfRequest({ scope: reportScopeKey, type: 'global_reserves' })}
          />
          <ReportCard
            title="Rapport plans"
            text="Plans, épingles et réserves associées."
            meta={`${pdfPlans.length} plans · ${pdfScopeLabel}`}
            disabled={disabled || !pdfPlanRows.length}
            loading={generatingReport === `plans-${language}`}
            actionLabel="Préparer le PDF"
            onClick={() => setPdfRequest({ scope: reportScopeKey, type: 'plans' })}
          />
          <ReportCard
            title="Fiche réserve"
            text="Export individuel de la réserve sélectionnée."
            meta={selectedReserve ? selectedReserve.id : 'Aucune réserve sélectionnée'}
            disabled={disabled || !selectedReserve}
            loading={generatingReport === `individual_reserve-${language}`}
            onClick={() => onGenerate('individual_reserve')}
          />
          <article className={styles.reportCard}>
            <strong>Compte rendu de visite</strong>
            <p>Export structuré avec informations de visite, checklist, notes et réserves rattachées.</p>
            <select value={selectedVisit?.id ?? ''} onChange={event => setSelectedVisitId(event.target.value)}>
              {visites.map((visit: any) => (
                <option key={visit.id} value={visit.id}>{visit.title}</option>
              ))}
            </select>
            <small>{visites.length} visites · {tasks.length} taches · {incidents.length} incidents</small>
            <button
              type="button"
              disabled={disabled || !selectedVisit}
              onClick={() => onGenerate('visit_report', { visit: selectedVisit })}
            >
              {generatingReport === `visit_report-${language}` ? 'Génération...' : 'Télécharger PDF'}
            </button>
          </article>
        </div>
      </section>
      {canExport && (['global_reserves', 'plans'] as const).map(type => (
        <ReportPicker
          key={JSON.stringify([reportScopeKey, type])}
          open={pdfRequest?.scope === reportScopeKey && pdfRequest?.type === type}
          rows={type === 'plans' ? pdfPlanRows : pdfRows}
          includeArchived={includeArchived}
          plans={plans}
          projectName={[pdfScopeLabel, projectName].join(' · ')}
          language={language}
          onLanguage={setLanguage}
          uiLanguage={lang}
          hasPhoto={reportRowHasPhoto}
          busy={Boolean(generatingReport)}
          onClose={() => setPdfRequest(null)}
          onSubmit={async (rows, scope, action, _email, meta) => {
            if (disabled || pdfRequest?.type !== type || pdfRequest.scope !== reportScopeKey ||
                action !== 'download' || scope !== 'list' || !rows.length) return;
            const planIds = new Set(rows.map(getReservePlanId));
            await onGenerate(type, {
              reserves: rows,
              plans: type === 'plans' ? plans.filter((plan: any) => planIds.has(String(plan.id))) : undefined,
              language,
              companyFilter: meta.company,
              statusFilter: reportStatusFilterLabel(meta.statuses, language),
              throwOnError: true,
            });
          }}
        />
      ))}
    </div>
  );
}

function ReportCard({ title, text, meta, disabled, loading, actionLabel, onClick }: any) {
  return (
    <article className={styles.reportCard}>
      <strong>{title}</strong>
      <p>{text}</p>
      <small>{meta}</small>
      <button type="button" disabled={disabled} onClick={onClick}>{loading ? 'Génération...' : (actionLabel ?? 'Télécharger PDF')}</button>
    </article>
  );
}

type TerrainHubIconName =
  | 'warning'
  | 'eye'
  | 'calendar'
  | 'shield'
  | 'clipboard'
  | 'map'
  | 'people'
  | 'camera'
  | 'document-text'
  | 'shield-checkmark'
  | 'settings';

function TerrainHubIcon({ name }: { name: TerrainHubIconName }) {
  const common = {
    vectorEffect: 'non-scaling-stroke' as const,
  };
  const icons = {
    warning: (
      <>
        <path {...common} d="M11.1 4.4 2.8 18.6A1.7 1.7 0 0 0 4.3 21h15.4a1.7 1.7 0 0 0 1.5-2.4L12.9 4.4a1 1 0 0 0-1.8 0Z" />
        <path {...common} d="M12 8.8v5.2" />
        <path {...common} d="M12 17.2h.01" />
      </>
    ),
    eye: (
      <>
        <path {...common} d="M2.5 12s3.4-6.5 9.5-6.5S21.5 12 21.5 12s-3.4 6.5-9.5 6.5S2.5 12 2.5 12Z" />
        <circle {...common} cx="12" cy="12" r="3.2" />
      </>
    ),
    calendar: (
      <>
        <rect {...common} x="3.5" y="5.2" width="17" height="15.3" rx="2.2" />
        <path {...common} d="M7.8 3.5v3.4M16.2 3.5v3.4M3.8 9.4h16.4" />
        <path {...common} d="M8 13h2M13.8 13h2M8 16.4h2M13.8 16.4h2" />
      </>
    ),
    shield: (
      <>
        <path {...common} d="M12 3.4 4.8 6.2v5.4c0 4.7 3.1 7.7 7.2 9 4.1-1.3 7.2-4.3 7.2-9V6.2L12 3.4Z" />
        <path {...common} d="M12 8.2v5.1" />
        <path {...common} d="M12 16.4h.01" />
      </>
    ),
    clipboard: (
      <>
        <path {...common} d="M9.2 4.5h5.6a2 2 0 0 1 2 2v.7H7.2v-.7a2 2 0 0 1 2-2Z" />
        <path {...common} d="M8 6.3H6.4a2.2 2.2 0 0 0-2.2 2.2v10A2.2 2.2 0 0 0 6.4 20.7h11.2a2.2 2.2 0 0 0 2.2-2.2v-10a2.2 2.2 0 0 0-2.2-2.2H16" />
        <path {...common} d="M8 12h8M8 15.5h5.5" />
      </>
    ),
    map: (
      <>
        <path {...common} d="m3.6 6.2 5.2-2 6.4 2 5.2-2v13.6l-5.2 2-6.4-2-5.2 2V6.2Z" />
        <path {...common} d="M8.8 4.2v13.6M15.2 6.2v13.6" />
      </>
    ),
    people: (
      <>
        <circle {...common} cx="9" cy="8" r="3" />
        <path {...common} d="M3.8 19.5c.7-3 2.6-4.8 5.2-4.8s4.5 1.8 5.2 4.8" />
        <circle {...common} cx="16.2" cy="9.2" r="2.4" />
        <path {...common} d="M14.6 15.1c2.8.1 4.8 1.7 5.6 4.4" />
      </>
    ),
    camera: (
      <>
        <path {...common} d="M4.4 7.6h3l1.2-2h6.8l1.2 2h3a2 2 0 0 1 2 2v8.4a2 2 0 0 1-2 2H4.4a2 2 0 0 1-2-2V9.6a2 2 0 0 1 2-2Z" />
        <circle {...common} cx="12" cy="13.8" r="3.5" />
      </>
    ),
    'document-text': (
      <>
        <path {...common} d="M6.5 3.5h7.7l3.3 3.4v13.6h-11a2 2 0 0 1-2-2v-13a2 2 0 0 1 2-2Z" />
        <path {...common} d="M14 3.8v3.6h3.4M8 11h8M8 14.5h8M8 18h5" />
      </>
    ),
    'shield-checkmark': (
      <>
        <path {...common} d="M12 3.4 4.8 6.2v5.4c0 4.7 3.1 7.7 7.2 9 4.1-1.3 7.2-4.3 7.2-9V6.2L12 3.4Z" />
        <path {...common} d="m8.8 12.4 2.2 2.2 4.4-5" />
      </>
    ),
    settings: (
      <>
        <path {...common} d="M12 8.4a3.6 3.6 0 1 1 0 7.2 3.6 3.6 0 0 1 0-7.2Z" />
        <path {...common} d="M19.4 13.7c.1-.6.1-1.1 0-1.7l2-1.6-2-3.5-2.5 1a7.4 7.4 0 0 0-1.5-.9L15 4.4h-4L10.6 7a7.4 7.4 0 0 0-1.5.9l-2.5-1-2 3.5 2 1.6a8.4 8.4 0 0 0 0 1.7l-2 1.6 2 3.5 2.5-1c.5.4 1 .7 1.5.9l.4 2.6h4l.4-2.6c.5-.2 1-.5 1.5-.9l2.5 1 2-3.5-2-1.6Z" />
      </>
    ),
  } satisfies Record<TerrainHubIconName, ReactNode>;

  return (
    <svg className={styles.terrainHubIconSvg} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {icons[name]}
    </svg>
  );
}

function TerrainView({ scoped, data, profile, canViewTeams, unreadAlertCount, setTab }: any) {
  const { t } = useWebI18n();
  const isSubcontractor = profile?.role === 'sous_traitant';
  const admin = isAdmin(profile);
  const openIncidents = scoped.incidents.filter((incident: any) => incident.status !== 'resolved' && incident.status !== 'closed').length;
  const delayedTasks = scoped.tasks.filter((task: any) => task.status === 'delayed' || task.status === 'late').length;
  const openReserves = scoped.reserves.filter((reserve: any) => !isReserveArchived(reserve) && reserve.status !== 'closed').length;
  const documentCount = scoped.documents.length + scoped.photos.length;

  type TerrainHubCard = {
    icon: TerrainHubIconName;
    title: string;
    subtitle: string;
    count?: number | string;
    tab?: TabId;
    passive?: boolean;
    tone?: 'green' | 'red' | 'amber' | 'blue';
  };
  const notifications: TerrainHubCard = { icon: 'warning', title: t('nav.notifications'), subtitle: t('alerts.shortLabel'), count: unreadAlertCount, tab: 'notifications', tone: 'amber' };

  const sections: Array<{ title: string; cards: TerrainHubCard[] }> = [
    {
      title: t('terrain.daily'),
      cards: isSubcontractor
        ? [
            { icon: 'warning', title: t('terrain.myReserves'), subtitle: t('nav.reserves'), count: openReserves, tab: 'reserves', tone: 'amber' },
            notifications,
          ]
        : [
            notifications,
            { icon: 'eye', title: t('terrain.visits'), subtitle: t('nav.visites'), count: scoped.visites.length, tab: 'visites', tone: 'blue' },
            { icon: 'clipboard', title: t('terrain.opr'), subtitle: t('nav.opr'), count: scoped.oprs.length, tab: 'opr', tone: 'blue' },
            { icon: 'document-text', title: t('terrain.journal'), subtitle: t('nav.journal'), count: scoped.journalEntries?.length ?? data.journalEntries?.length ?? 0, tab: 'journal', tone: 'green' },
            { icon: 'calendar', title: t('terrain.pointage'), subtitle: t('nav.pointage'), count: scoped.timeEntries.filter((entry: any) => entry.date === todayISO()).length, tab: 'pointage', tone: 'blue' },
            ...((profile?.role === 'conducteur' || profile?.role === 'admin' || profile?.role === 'super_admin')
              ? [{ icon: 'people' as TerrainHubIconName, title: t('nav.messages'), subtitle: t('nav.messages'), tab: 'messages' as TabId, tone: 'blue' as const }]
              : []),
            { icon: 'shield', title: t('terrain.incidents'), subtitle: t('nav.incidents'), count: openIncidents, tab: 'incidents', tone: openIncidents ? 'red' : 'green' },
          ],
    },
    {
      title: t('terrain.site'),
      cards: isSubcontractor
        ? [
            { icon: 'shield-checkmark', title: t('nav.chantiers'), subtitle: t('nav.chantiers'), count: data.chantiers.length, tab: 'chantiers', tone: 'green' },
            { icon: 'settings', title: t('nav.search'), subtitle: t('nav.search'), tab: 'search', tone: 'blue' },
          ]
        : [
            { icon: 'shield-checkmark', title: t('nav.chantiers'), subtitle: t('nav.chantiers'), count: data.chantiers.length, tab: 'chantiers', tone: 'green' },
            ...(resolveWebPermissions(profile).canViewInventory
              ? [{ icon: 'clipboard' as TerrainHubIconName, title: t('nav.inventory'), subtitle: t('nav.inventory'), tab: 'inventory' as TabId, tone: 'green' as const }]
              : []),
            { icon: 'calendar', title: t('terrain.planning'), subtitle: t('nav.planning'), count: scoped.tasks.length, tab: 'planning', tone: delayedTasks ? 'red' : 'green' },
            { icon: 'clipboard', title: t('nav.analytics'), subtitle: t('nav.analytics'), count: scoped.reserves.length, tab: 'analytics', tone: 'blue' },
            { icon: 'settings', title: t('nav.search'), subtitle: t('nav.search'), tab: 'search', tone: 'blue' },
            ...(canViewTeams
              ? [{ icon: 'people' as TerrainHubIconName, title: t('nav.equipes'), subtitle: t('nav.equipes'), count: data.companies.length, tab: 'equipes' as TabId, tone: 'green' as const }]
              : []),
          ],
    },
    {
      title: t('terrain.docs'),
      cards: [
        {
          icon: 'camera',
          title: 'Médias',
          subtitle: isSubcontractor ? 'Photos liées à mes réserves' : 'Photos terrain et documents',
          count: documentCount,
          tab: 'media',
          tone: 'green',
        },
        ...(!isSubcontractor
          ? [
              { icon: 'document-text' as TerrainHubIconName, title: 'Documents', subtitle: 'Import et GED', count: scoped.documents.length, tab: 'documents' as TabId, tone: 'blue' as const },
              { icon: 'clipboard' as TerrainHubIconName, title: 'Checklists', subtitle: 'Contrôle qualité', count: data.checklists?.length ?? 0, tab: 'checklists' as TabId, tone: 'green' as const },
              { icon: 'shield-checkmark' as TerrainHubIconName, title: 'Réglementaire', subtitle: 'PPSPS, DICT, DOE', count: scoped.regulatoryDocs.length, tab: 'reglementaire' as TabId, tone: 'amber' as const },
              { icon: 'document-text' as TerrainHubIconName, title: 'Rapports', subtitle: 'Journalier, hebdo', count: scoped.visites.length + scoped.reserves.length, tab: 'rapports' as TabId, tone: 'blue' as const },
              { icon: 'document-text' as TerrainHubIconName, title: t('nav.meetings'), subtitle: 'Comptes rendus et actions', tab: 'meetings' as TabId, tone: 'green' as const },
            ]
          : []),
      ],
    },
    {
      title: admin ? t('nav.admin') : t('terrain.account'),
      cards: [
        ...(admin
          ? [{ icon: 'shield-checkmark' as TerrainHubIconName, title: 'Administration', subtitle: 'Utilisateurs & accès', count: data.profiles.length, tab: 'admin' as TabId, tone: 'amber' as const }]
          : []),
        { icon: 'settings', title: 'Paramètres', subtitle: 'Projet & présences', tab: 'settings', tone: 'blue' },
      ],
    },
  ];

  return (
    <div className={styles.stack}>
      <section className={styles.terrainHub}>
        <div className={styles.terrainHubIntro}>
          <div>
            <p className={styles.eyebrow}>Terrain</p>
            <h2>Accès chantier</h2>
            <span>Le hub reprend la logique mobile : un seul onglet pour ouvrir les outils terrain, documents et compte.</span>
          </div>
        </div>
        {sections.map(section => (
          <div key={section.title} className={styles.terrainHubSection}>
            <h3>{section.title}</h3>
            <div className={styles.terrainHubGrid}>
              {section.cards.map(card => (
                <button
                  key={`${section.title}-${card.title}`}
                  type="button"
                  className={`${styles.terrainHubCard} ${card.passive ? styles.terrainHubCardPassive : ''} ${card.tone ? styles[`terrainHubCard_${card.tone}`] : ''}`}
                  onClick={() => card.tab && setTab(card.tab)}
                  disabled={!card.tab}
                >
                  <span className={styles.terrainHubIcon}>
                    <TerrainHubIcon name={card.icon} />
                  </span>
                  <span className={styles.terrainHubCardText}>
                    <strong>{card.title}</strong>
                    <small>{card.subtitle}</small>
                  </span>
                  {card.count !== undefined ? <em>{card.count}</em> : null}
                </button>
              ))}
            </div>
          </div>
        ))}
      </section>
    </div>
  );
}

function IncidentsView({ initialIncident, onInitialIncidentHandled, incidents, projectName, profile, canCreate, canEdit, canDelete, defaultDate, projectBuildings: incidentBuildings, onCreateReserve, onCreate, onUpdate, onDelete }: {
  initialIncident?: { id: string; description: string } | null;
  onInitialIncidentHandled?: () => void;
  incidents: any[];
  projectName: string;
  profile: any;
  canCreate?: boolean;
  canEdit?: boolean;
  canDelete: boolean;
  defaultDate: string;
  projectBuildings: (incident: IncidentSource | null) => ChantierBuilding[];
  onCreateReserve?: (incident: IncidentSummary) => void;
  onCreate?: (payload: Record<string, any>) => Promise<any>;
  onUpdate?: (incident: any, patch: Record<string, any>) => Promise<any>;
  onDelete: (incident: any) => Promise<boolean>;
}) {
  const { lang } = useWebI18n();
  if (profile?.role === 'sous_traitant') return <RestrictedTool title="Incidents" />;
  return (
    <IncidentsWorkspace
      initialIncident={initialIncident}
      onInitialIncidentHandled={onInitialIncidentHandled}
      incidents={incidents}
      projectName={projectName}
      defaultDate={defaultDate}
      projectBuildings={incidentBuildings}
      onCreateReserve={onCreateReserve}
      locale={localeForLang(lang)}
      canCreate={Boolean(canCreate)}
      canEdit={Boolean(canEdit)}
      canDelete={canDelete}
      onCreate={async payload => onCreate?.(payload)}
      onUpdate={async (incident, patch) => onUpdate?.(incident, patch)}
      onDelete={onDelete}
      renderPhoto={incident => incident.photo_uri ? <PrivateMediaImage className={styles.fieldPhoto} source={assetUrl(incident, 'photos')} alt="Photo du constat" /> : null}
    />
  );
}

function CompanyAttendanceInput({ value, disabled, onCommit }: {
  value: number;
  disabled: boolean;
  onCommit: (value: number) => Promise<void>;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return <input type="number" min={0} step={1} value={draft ?? value} disabled={disabled}
    onChange={event => setDraft(event.currentTarget.value)}
    onKeyDown={event => { if (event.key === 'Enter') event.currentTarget.blur(); }}
    onBlur={async event => {
      const raw = event.currentTarget.value;
      if (draft === null) return;
      if (raw.trim() && event.currentTarget.validity.valid) await onCommit(Number(raw));
      setDraft(current => current === raw ? null : current);
    }} />;
}

function EquipesView({ companies, reserves, tasks, editable, onUpdateCompanyField, onOpenCompanyReserves, onOpenCompanyTasks }: any) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<TeamsSort>('name');
  const visibleCompanies = useMemo(() => filterTeams(companies, reserves, query, sort), [companies, reserves, query, sort]);
  const totalActual = companies.reduce((sum: number, company: any) => sum + Number(company.actual_workers ?? 0), 0);
  const totalPlanned = companies.reduce((sum: number, company: any) => sum + Number(company.planned_workers ?? 0), 0);
  const presence = totalPlanned ? Math.round((totalActual / totalPlanned) * 100) : 0;

  return (
    <div className={styles.stack}>
      <div className={styles.kpiGrid}>
        <Kpi title="Présents" value={totalActual} hint={`${totalPlanned} planifiés`} />
        <Kpi title="Présence" value={`${presence}%`} hint="Pointage global" tone="green" />
        <Kpi title="Entreprises" value={companies.length} hint="Sous-traitants" tone="amber" />
        <Kpi title="Actions actives" value={tasks.filter((task: any) => task.status !== 'done').length} hint="Tâches non terminées" />
      </div>
      <section className={styles.panel}>
        <div className={styles.panelHeaderCompact}>
          <div>
            <h2>Équipes chantier</h2>
            <p>Pointage rapide, contacts et réserves ouvertes par entreprise.</p>
          </div>
        </div>
        <div className={styles.teamsControls}>
          <label>Rechercher une entreprise<input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Nom, lot ou zone…" /></label>
          <label>Trier les entreprises<select value={sort} onChange={event => setSort(event.target.value as TeamsSort)}>
            <option value="name">Nom A–Z</option><option value="presence">Présence %</option><option value="reserves">Réserves ouvertes</option>
          </select></label>
          {query && <button type="button" onClick={() => setQuery('')}>Effacer la recherche</button>}
          <span role="status">{`${visibleCompanies.length} entreprise(s) affichée(s)`}</span>
        </div>
        <div className={styles.companyGrid}>
          {visibleCompanies.map((company: any) => {
            const openReserves = companyOpenReserves(company, reserves);
            const activeTasks = companyActiveTasks(company, tasks);
            return (
              <article className={styles.companyCard} key={company.id}>
                <div className={styles.companyTop}>
                  <span className={styles.companyColor} style={{ backgroundColor: company.color ?? '#3b82f6' }} />
                  <div>
                    <strong>{company.name}</strong>
                    <small>{company.short_name ?? company.shortName ?? company.zone ?? 'Entreprise'}</small>
                  </div>
                </div>
                <div className={styles.companyStats}>
                  <label>
                    <span>Présents</span>
                    <CompanyAttendanceInput value={Number(company.actual_workers ?? 0)} disabled={!editable}
                      onCommit={value => onUpdateCompanyField(company.id, 'actual_workers', value)} />
                  </label>
                  <label>
                    <span>Planifiés</span>
                    <CompanyAttendanceInput value={Number(company.planned_workers ?? 0)} disabled={!editable}
                      onCommit={value => onUpdateCompanyField(company.id, 'planned_workers', value)} />
                  </label>
                </div>
                <div className={styles.companyFooter}>
                  <button type="button" onClick={() => onOpenCompanyReserves(company.name)} aria-label={'Voir les réserves de ' + company.name}>{openReserves} réserves ouvertes</button>
                  <button type="button" onClick={() => onOpenCompanyTasks(String(company.id))} aria-label={'Voir les tâches de ' + company.name}>{`${activeTasks} ${activeTasks === 1 ? 'tâche active' : 'tâches actives'}`}</button>
                  {company.email ? <a href={`mailto:${company.email}`}>Email</a> : null}
                  {company.contact ? <a href={`tel:${company.contact}`}>Appeler</a> : null}
                </div>
              </article>
            );
          })}
        </div>
        {!companies.length && <p className={styles.empty}>Aucune entreprise chargée.</p>}
        {companies.length > 0 && !visibleCompanies.length && <p className={styles.empty}>Aucune entreprise avec cette recherche.</p>}
      </section>
    </div>
  );
}

function RestrictedTool({ title }: { title: string }) {
  return (
    <section className={styles.panel}>
      <div className={styles.emptyState}>
        <strong>{title}</strong>
        <p>Accès non disponible pour le profil sous-traitant.</p>
      </div>
    </section>
  );
}

function JournalView({ onCreateIncident, profile, projectName, reportLanguage, selectedProjectId, timeEntries, canCreate, canDelete, canExport, rows, onCreate, onUpdate, onDelete, onMigrate }: any) {
  const { lang } = useWebI18n();
  // Migration one-shot des anciennes entrées localStorage vers Supabase.
  useEffect(() => {
    if (!profile || typeof window === 'undefined') return;
    const flagKey = makeWebLocalStorageKey('buildtrack-web-journal-migrated-v1', profile, selectedProjectId);
    if (window.localStorage.getItem(flagKey) === '1') return;
    const local = readWebLocalArray(makeWebLocalStorageKey('buildtrack-web-journal-v1', profile, selectedProjectId));
    if (!local.length) {
      window.localStorage.setItem(flagKey, '1');
      return;
    }
    Promise.resolve(onMigrate?.(local, selectedProjectId)).then(ok => {
      if (ok) window.localStorage.setItem(flagKey, '1');
    });
  }, [profile, selectedProjectId]);

  const entries = useMemo<any[]>(() => (rows ?? []).map(journalRowToEntry), [rows]);

  async function exportJournal() {
    const [{ fieldReportTranslator }, { buildJournalHTML }] = await Promise.all([
      import('@/lib/field-report-translation'), import('../../../lib/journalReportHtml'),
    ]);
    const t = fieldReportTranslator(reportLanguage);
    printHtmlReport(buildJournalHTML(entries, projectName, t, localeForLang(reportLanguage)),
      `BuildTrack_journal_${safeStorageName(projectName)}_${reportLanguage.toUpperCase()}.pdf`);
  }

  if (profile?.role === 'sous_traitant') return <RestrictedTool title="Journal de chantier" />;
  return (
    <JournalWorkspace
      entries={entries}
      timeEntries={timeEntries}
      projectName={projectName}
      today={todayISO()}
      selectedProjectId={selectedProjectId}
      canCreate={canCreate}
      canDelete={canDelete}
      canExport={canExport}
      onCreate={onCreate}
      onUpdate={onUpdate}
      onDelete={onDelete}
      onExport={exportJournal}
      onCreateIncident={onCreateIncident}
      getWeather={async () => {
        const [{ fetchAutoWeatherWeb }, { fieldReportTranslator }] = await Promise.all([
          import('../../../lib/journalWeather'), import('@/lib/field-report-translation'),
        ]);
        return fetchAutoWeatherWeb(fieldReportTranslator(lang));
      }}
      renderPhoto={entry => entry.photoUri ? <PrivateMediaImage className={styles.fieldPhoto} source={assetUrl(entry, 'photos')} alt="Photo du journal" /> : null}
    />
  );
}

function PointageView({ entries, companies, tasks, defaultArrivalTime, projectName, profile, editable, canDelete, onCreate, onUpdate, onDepartures, onDelete }: any) {
  const { lang } = useWebI18n();
  if (profile?.role === 'sous_traitant') return <RestrictedTool title="Pointage" />;
  return (
    <PointageWorkspace
      entries={entries}
      companies={companies}
      tasks={tasks}
      defaultArrivalTime={defaultArrivalTime}
      projectName={projectName}
      today={todayISO()}
      locale={localeForLang(lang)}
      editable={editable}
      canDelete={canDelete}
      canExport={resolveWebPermissions(profile).canExport}
      onCreate={onCreate}
      onUpdate={onUpdate}
      onDepartures={onDepartures}
      onDelete={onDelete}
    />
  );
}

function AnalyticsView({ scoped, companies, lots, projectName, reportLanguage, profile, setTab }: any) {
  if (profile?.role === 'sous_traitant') return <RestrictedTool title="Analytics" />;
  const reserves = scoped.reserves.filter((reserve: any) => !isReserveArchived(reserve));
  const closed = reserves.filter((reserve: any) => reserve.status === 'closed').length;
  const overdue = reserves.filter(isReserveOverdue).length;
  const closureRate = reserves.length ? Math.round((closed / reserves.length) * 100) : 0;
  const weekStats = (() => {
    const now = new Date();
    const weeks = new Map<string, { label: string; created: number; closed: number }>();
    for (let i = 7; i >= 0; i -= 1) {
      const date = new Date(now);
      date.setDate(date.getDate() - i * 7);
      weeks.set(getWeekKey(date), { label: getWeekLabel(date), created: 0, closed: 0 });
    }
    for (const reserve of reserves) {
      const created = getReserveCreatedDate(reserve);
      const closedDate = reserve.status === 'closed' ? getReserveClosedDate(reserve) : null;
      if (created) weeks.get(getWeekKey(created)) && (weeks.get(getWeekKey(created))!.created += 1);
      if (closedDate) weeks.get(getWeekKey(closedDate)) && (weeks.get(getWeekKey(closedDate))!.closed += 1);
    }
    return [...weeks.values()];
  })();
  const maxWeek = Math.max(1, ...weekStats.flatMap(item => [item.created, item.closed]));
  const companyStats = companies.map((company: any) => {
    const companyReserves = reserves.filter((reserve: any) => reserveMatchesCompanyIdOrName(reserve, company));
    const total = companyReserves.length;
    const companyClosed = companyReserves.filter((reserve: any) => reserve.status === 'closed').length;
    return {
      company,
      total,
      closed: companyClosed,
      overdue: companyReserves.filter(isReserveOverdue).length,
      rate: total ? Math.round((companyClosed / total) * 100) : 0,
    };
  }).sort((a: any, b: any) => b.total - a.total);

  function breakdown(label: (reserve: any) => string) {
    const groups = new Map<string, { label: string; total: number; closed: number }>();
    for (const reserve of reserves) {
      const name = label(reserve);
      const current = groups.get(name) ?? { label: name, total: 0, closed: 0 };
      current.total += 1;
      current.closed += Number(reserve.status === 'closed');
      groups.set(name, current);
    }
    return [...groups.values()].sort((left, right) => right.total - left.total || left.label.localeCompare(right.label, 'fr'));
  }
  const lotNames = new Map(lots.map((lot: LotRow) => [String(lot.id), lot.name]));
  const details = [
    { title: 'Priorités', rows: breakdown(reserve => PRIORITY_LABELS[reserve.priority] ?? reserve.priority ?? 'Sans priorité') },
    { title: 'Bâtiments', rows: breakdown(reserve => reserve.building || 'Sans bâtiment') },
    { title: 'Lots', rows: breakdown(reserve => String(lotNames.get(String(reserve.lot_id ?? reserve.lotId)) || 'Sans lot')) },
  ];

  async function printAnalytics() {
    const [{ fieldReportTranslator }, { reservePriorityLabel }] = await Promise.all([
      import('@/lib/field-report-translation'), import('../../../lib/reportLabels'),
    ]);
    const t = fieldReportTranslator(reportLanguage);
    const label = (text: string) => translateWebStaticText(text, reportLanguage);
    const exportDetails = [
      { title: t('analyticsScreen.sections.priority'), rows: breakdown(reserve => reservePriorityLabel(t, reserve.priority) || '—') },
      { title: t('analyticsScreen.sections.building'), rows: breakdown(reserve => reserve.building || label('Sans bâtiment')) },
      { title: t('analyticsScreen.sections.lot'), rows: breakdown(reserve => String(lotNames.get(String(reserve.lot_id ?? reserve.lotId)) || label('Sans lot'))) },
    ];
    const palette = getPdfCompanyPalette(companies.map((company: any) => ({ name: company.name, color: company.color })));
    const table = (title: string, headers: string[], rows: string[][]) => `<h2>${xmlEscape(title)}</h2><table>
      <thead><tr>${headers.map(heading => `<th>${xmlEscape(heading)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(row => `<tr>${row.map(cell => `<td>${cell}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    const title = t('analyticsScreen.pdf.title');
    printHtmlReport(`<!doctype html><html lang="${reportLanguage}"><head><title>${xmlEscape(title)}</title><style>
      body{font-family:Arial,sans-serif;color:#172b4d;margin:2rem}table{width:100%;border-collapse:collapse}
      th,td{padding:.45rem;border:1px solid #cdd7e4;text-align:left}h2{break-after:avoid}
      </style></head><body><h1>${xmlEscape(title)} · ${xmlEscape(projectName)}</h1>
      <p>${xmlEscape(t('analyticsScreen.reserveCount', { count: reserves.length }))} · ${t('analyticsScreen.kpis.closureRate')} ${closureRate}% · ${xmlEscape(t('analyticsScreen.overdueCount', { count: overdue }))}</p>
      ${table(t('analyticsScreen.pdf.weeklyEightWeeks'), [t('analyticsScreen.pdf.week'), t('analyticsScreen.created'), t('analyticsScreen.closed')], weekStats.map(row => [xmlEscape(row.label), String(row.created), String(row.closed)]))}
      ${table(t('analyticsScreen.sections.company'), [t('analyticsScreen.pdf.company'), t('analyticsScreen.kpis.total'), t('analyticsScreen.closed'), t('analyticsScreen.kpis.overdue')], companyStats.map((row: any) => [renderPdfCompanyLabel(row.company.name, palette), String(row.total), String(row.closed), String(row.overdue)]))}
      ${exportDetails.map(group => table(group.title, [label('Libellé'), t('analyticsScreen.kpis.total'), t('analyticsScreen.closed')], group.rows.map(row => [xmlEscape(row.label), String(row.total), String(row.closed)]))).join('')}
      </body></html>`, `BuildTrack_Analytique_${reportLanguage.toUpperCase()}.pdf`);
  }

  return (
    <div className={styles.stack}>
      <div className={styles.kpiGrid}>
        <Kpi title="Réserves" value={reserves.length} hint="Actives non archivées" />
        <Kpi title="Clôture" value={`${closureRate}%`} hint={`${closed} clôturées`} tone="green" />
        <Kpi title="Retards" value={overdue} hint="Échéance dépassée" tone={overdue ? 'red' : 'green'} />
        <Kpi title="Documents" value={(scoped.documents?.length ?? 0) + (scoped.regulatoryDocs?.length ?? 0)} hint="GED + réglementaire" tone="amber" />
      </div>
      <div className={styles.twoCols}>
        <section className={styles.panel}>
          <div className={styles.panelHeaderCompact}>
            <div>
              <h2>Tendance 8 semaines</h2>
              <p>Créations et clôtures de réserves.</p>
            </div>
            {canExport(profile) && <button type="button" onClick={printAnalytics}>Exporter PDF</button>}
          </div>
          <div className={styles.analyticsBars}>
            {weekStats.map(week => (
              <div key={week.label}>
                <span>{week.label}</span>
                <i style={{ height: `${Math.max(4, (week.created / maxWeek) * 100)}%` }} />
                <b style={{ height: `${Math.max(4, (week.closed / maxWeek) * 100)}%` }} />
              </div>
            ))}
          </div>
        </section>
        <section className={styles.panel}>
          <div className={styles.panelHeaderCompact}>
            <div>
              <h2>Entreprises</h2>
              <p>Taux de clôture, volumes et retards.</p>
            </div>
            <button type="button" onClick={() => setTab('equipes')}>Équipes</button>
          </div>
          <div className={styles.compactList}>
            {companyStats.map((item: any) => (
              <article key={item.company.id} className={styles.timelineCard}>
                <span className={styles.statusDot} style={{ background: item.company.color ?? '#003082' }} />
                <div>
                  <strong>{item.company.name}</strong>
                  <small>{item.closed}/{item.total} clôturées · {item.overdue} retard(s)</small>
                  <div className={styles.progressMini}><span style={{ width: `${item.rate}%`, background: item.company.color ?? '#003082' }} /></div>
                </div>
                <em>{item.rate}%</em>
              </article>
            ))}
            {!companyStats.length ? <p className={styles.empty}>Aucune donnée entreprise.</p> : null}
          </div>
        </section>
      </div>
      <div className={styles.reportGrid}>
        {details.map(group => (
          <section className={styles.panel} key={group.title}>
            <h2>{group.title}</h2>
            <div className={styles.compactList}>
              {group.rows.map(row => <article key={row.label} className={styles.timelineCard}>
                <div><strong>{row.label}</strong><small>{row.closed}/{row.total} clôturées</small></div>
              </article>)}
              {!group.rows.length && <p className={styles.empty}>Aucune réserve.</p>}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

function DocumentsView({ documents, projects, selectedProjectId, profile, canCreate, canDelete, saving, onCreate, onDelete }: any) {
  const [query, setQuery] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [draft, setDraft] = useState<any>({ name: '', category: 'Documents', chantier_id: selectedProjectId !== 'all' ? selectedProjectId : '' });
  const filtered = documents.filter((document: any) => {
    const q = normalizeSearchText(query);
    if (!q) return true;
    return normalizeSearchText([document.name, document.category, document.type].join(' ')).includes(q);
  });

  async function submitDocument(event: React.FormEvent) {
    event.preventDefault();
    if (!file || submitting) return;
    const form = event.currentTarget as HTMLFormElement;
    setSubmitting(true);
    try {
      const saved = await onCreate({ ...draft, name: draft.name || file.name, type: detectWebDocumentType(file) }, file);
      if (saved) {
        const input = form.querySelector<HTMLInputElement>('input[type="file"]');
        if (input) input.value = '';
        setFile(null);
        setDraft({ name: '', category: 'Documents', chantier_id: selectedProjectId !== 'all' ? selectedProjectId : '' });
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (profile?.role === 'sous_traitant') return <RestrictedTool title="Documents" />;

  return (
    <div className={styles.stack}>
      <section className={styles.panel}>
        <div className={styles.panelHeaderCompact}>
          <div>
            <h2>Documents</h2>
            <p>Import, classement, ouverture et suppression des fichiers chantier.</p>
          </div>
          <div className={styles.inlineActions}>
            <input className={styles.compactSearch} value={query} onChange={event => setQuery(event.target.value)} placeholder="Rechercher document..." />
            <PageAction task="search" context={{ question: query }} />
          </div>
        </div>
        {canCreate && (
          <form className={styles.formGrid} onSubmit={submitDocument}>
            <label><span>Nom</span><input value={draft.name} onChange={event => setDraft((prev: any) => ({ ...prev, name: event.target.value }))} placeholder={file?.name ?? 'Nom du document'} /></label>
            <label><span>Catégorie</span><input value={draft.category} onChange={event => setDraft((prev: any) => ({ ...prev, category: event.target.value }))} /></label>
            <label>
              <span>Chantier</span>
              <select value={draft.chantier_id} onChange={event => setDraft((prev: any) => ({ ...prev, chantier_id: event.target.value }))}>
                <option value="">Organisation</option>
                {projects.map((project: any) => <option key={project.id} value={project.id}>{project.name}</option>)}
              </select>
            </label>
            <label><span>Fichier</span><input type="file" onChange={event => setFile(event.target.files?.[0] ?? null)} required /></label>
            <div className={styles.modalActions}><button type="submit" disabled={saving || submitting}>{submitting ? 'Enregistrement local…' : 'Importer'}</button></div>
          </form>
        )}
      </section>
      <section className={styles.panel}>
        <h2>Bibliothèque</h2>
        <div className={styles.documentList}>
          {filtered.map((document: any) => {
            const url = assetUrl(document, 'documents');
            return (
              <article key={document.id} id={'search-documents-' + document.id} tabIndex={-1}
                className={`${styles.documentRow} ${actionStyles.document}`}>
                <span>{String(document.type ?? 'DOC').slice(0, 4).toUpperCase()}</span>
                <div>
                  <strong>{document.name ?? 'Document'}</strong>
                  <small>{document.category ?? 'Documents'} · v{document.version ?? 1} · {document.size ?? '—'} · {prettyDate(document.uploaded_at ?? document.created_at, true)}</small>
                </div>
                <div className={styles.inlineActions}>
                  {url && getChantierId(document) && (
                    <PageAction task="search" compact projectId={getChantierId(document)}
                      context={{ choice: document.id, page: 1, question: query, label: document.name }} />
                  )}
                  {url ? <PrivateMediaLink className={styles.linkButton} source={url}>Ouvrir</PrivateMediaLink> : null}
                  {canDelete ? <button type="button" onClick={() => onDelete(document)}>Supprimer</button> : null}
                </div>
              </article>
            );
          })}
          {!filtered.length ? <p className={styles.empty}>Aucun document.</p> : null}
        </div>
      </section>
    </div>
  );
}

function ChecklistsView({ profile, selectedProjectId, canCreate, canEdit, canDelete, rows, onSave, onToggle, onDelete, onMigrate }: any) {
  const { t } = useWebI18n();
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [itemsText, setItemsText] = useState('EPI conformes\nAccès sécurisé\nSignalisation en place\nZone propre\nRéserves levées');

  // Migration one-shot des anciennes checklists localStorage vers Supabase.
  useEffect(() => {
    if (!profile || typeof window === 'undefined') return;
    const flagKey = makeWebLocalStorageKey('buildtrack-web-checklists-migrated-v1', profile, selectedProjectId);
    if (window.localStorage.getItem(flagKey) === '1') return;
    const local = readWebLocalArray(makeWebLocalStorageKey('buildtrack-web-checklists-v1', profile, selectedProjectId));
    if (!local.length) {
      window.localStorage.setItem(flagKey, '1');
      return;
    }
    Promise.resolve(onMigrate?.(local, selectedProjectId)).then(ok => {
      if (ok) window.localStorage.setItem(flagKey, '1');
    });
  }, [profile, selectedProjectId]);

  const checklists = useMemo<any[]>(() => (rows ?? [])
    .filter((row: any) => selectedProjectId === 'all' || !row.chantier_id || row.chantier_id === selectedProjectId)
    .map(checklistRowToView)
    .sort((a: any, b: any) => String(b.createdAt).localeCompare(String(a.createdAt))), [rows, selectedProjectId]);

  async function createChecklist(event: React.FormEvent) {
    event.preventDefault();
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      const saved = await onSave({
        title: title.trim(),
        chantier_id: selectedProjectId !== 'all' ? selectedProjectId : null,
        items: itemsText.split('\n').map(label => label.trim()).filter(Boolean).map(label => ({ id: crypto.randomUUID(), label, done: false })),
      });
      if (saved) setTitle('');
    } finally {
      setBusy(false);
    }
  }

  function toggleItem(checklistId: string, itemId: string) {
    if (!canEdit) return;
    const checklist = checklists.find((item: any) => item.id === checklistId);
    if (!checklist) return;
    const items = checklist.items.map((item: any) => item.id === itemId ? { ...item, checked: !item.checked } : item);
    onToggle(checklistId, items);
  }

  if (profile?.role === 'sous_traitant') return <RestrictedTool title="Checklists" />;

  return (
    <div className={styles.stack}>
      <div className={styles.kpiGrid}>
        <Kpi title="Checklists" value={checklists.length} hint="Partagées (Supabase)" />
        <Kpi title="Terminées" value={checklists.filter(item => item.status === 'completed').length} hint="100% validées" tone="green" />
        <Kpi title="En cours" value={checklists.filter(item => item.status === 'in_progress').length} hint="Contrôles ouverts" tone="amber" />
        <Kpi title="Points" value={checklists.reduce((sum, item) => sum + item.items.length, 0)} hint="À contrôler" />
      </div>
      {canCreate && (
        <section className={styles.panel}>
          <div className={styles.panelHeaderCompact}><div><h2>Nouvelle checklist</h2><p>Créer un contrôle qualité personnalisé.</p></div></div>
          <form className={styles.formGrid} onSubmit={createChecklist}>
            <label><span>Titre</span><input value={title} onChange={event => setTitle(event.target.value)} required /></label>
            <label className={styles.fullSpan}><span>Points à contrôler</span><textarea rows={5} value={itemsText} onChange={event => setItemsText(event.target.value)} /></label>
            <div className={styles.modalActions}><button type="submit" disabled={busy}>{busy ? 'Création…' : 'Créer checklist'}</button></div>
          </form>
        </section>
      )}
      <section className={styles.panel}>
        <h2>Contrôles</h2>
        <div className={styles.checklistGrid}>
          {checklists.map(checklist => {
            const done = checklist.items.filter((item: any) => item.checked).length;
            const pct = checklist.items.length ? Math.round((done / checklist.items.length) * 100) : 0;
            return (
              <article key={checklist.id} className={styles.checklistCard}>
                <div className={styles.panelHeaderCompact}>
                  <div><h3>{checklist.title}</h3><p>{done}/{checklist.items.length} · {pct}%</p></div>
                  {canDelete ? <button type="button" onClick={() => onDelete(checklist)}>Supprimer</button> : null}
                </div>
                <div className={styles.progressMini}><span style={{ width: `${pct}%` }} /></div>
                {checklist.items.map((item: any) => (
                  <button key={item.id} type="button" className={item.checked ? styles.checklistItemDone : styles.checklistItem} disabled={!canEdit} onClick={() => toggleItem(checklist.id, item.id)}>
                    <span>{item.checked ? '✓' : ''}</span>{item.label}
                  </button>
                ))}
              </article>
            );
          })}
          {!checklists.length ? <p className={styles.empty}>{t('empty.noChecklist')}</p> : null}
        </div>
      </section>
    </div>
  );
}

const REGULATORY_TYPES = [
  ['ppsps', 'PPSPS'],
  ['dict', 'DICT'],
  ['doe', 'DOE'],
  ['plan_prevention', 'Plan de prévention'],
  ['declaration_prealable', 'Déclaration préalable'],
  ['dpae', 'DPAE'],
  ['autre', 'Autre'],
] as const;

const REGULATORY_STATUS_LABELS: Record<string, string> = {
  valid: 'Valide',
  expiring: 'Expire bientôt',
  expired: 'Expiré',
  missing: 'Manquant',
  in_progress: 'En cours',
};

const REGULATORY_STATUS_ORDER = ['valid', 'in_progress', 'expiring', 'expired', 'missing'];

function ReglementaireView({ docs, companies, profile, canCreate, canEdit, canDelete, onSave, onChangeStatus, onDelete }: any) {
  const [filter, setFilter] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [draft, setDraft] = useState<any>({});
  const [base, setBase] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const filtered = docs.filter((doc: any) => !filter || doc.status === filter);
  const [changingStatusId, setChangingStatusId] = useState<string | null>(null);

  async function changeStatus(doc: any) {
    if (!canEdit || changingStatusId) return;
    const index = REGULATORY_STATUS_ORDER.indexOf(doc.status);
    const next = REGULATORY_STATUS_ORDER[(index + 1) % REGULATORY_STATUS_ORDER.length];
    if (!window.confirm(`Passer « ${doc.title} » au statut « ${REGULATORY_STATUS_LABELS[next]} » ?`)) return;
    setChangingStatusId(doc.id);
    try {
      await onChangeStatus(doc, next);
    } finally {
      setChangingStatusId(null);
    }
  }

  function openDoc(doc?: any) {
    if (doc ? !canEdit : !canCreate) return;
    setBase(doc ?? null);
    setDraft(doc ? {
      id: doc.id,
      type: doc.type ?? 'autre',
      title: doc.title ?? '',
      company: doc.company ?? '',
      reference: doc.reference ?? '',
      issue_date: fieldDateInput(doc.issue_date),
      expiry_date: fieldDateInput(doc.expiry_date),
      status: doc.status ?? 'missing',
      notes: doc.notes ?? '',
      uri: doc.uri ?? null,
      created_by: doc.created_by,
    } : { type: 'ppsps', title: '', company: '', reference: '', issue_date: '', expiry_date: '', status: 'missing', notes: '' });
    setFile(null);
    setModalOpen(true);
  }

  async function submitDoc(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const saved = await onSave(draft, file, base);
      if (saved) setModalOpen(false);
    } finally {
      setBusy(false);
    }
  }

  if (profile?.role === 'sous_traitant') return <RestrictedTool title="Réglementaire" />;

  return (
    <div className={styles.stack}>
      <div className={styles.kpiGrid}>
        <Kpi title="Documents" value={docs.length} hint="Réglementaire" />
        <Kpi title="Alertes" value={docs.filter((doc: any) => ['expired', 'missing'].includes(doc.status)).length} hint="Expirés ou manquants" tone="red" />
        <Kpi title="Valides" value={docs.filter((doc: any) => doc.status === 'valid').length} hint="À jour" tone="green" />
        <Kpi title="En cours" value={docs.filter((doc: any) => doc.status === 'in_progress').length} hint="À compléter" tone="amber" />
      </div>
      <section className={styles.panel}>
        <div className={styles.panelHeaderCompact}>
          <div><h2>Documents réglementaires</h2><p>PPSPS, DICT, DOE, prévention, DPAE et autres documents obligatoires.</p></div>
          <div className={styles.inlineActions}>
            <select value={filter} onChange={event => setFilter(event.target.value)}>
              <option value="">Tous statuts</option>
              {Object.entries(REGULATORY_STATUS_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            {canCreate ? <button type="button" onClick={() => openDoc()}>Ajouter</button> : null}
          </div>
        </div>
        <div className={styles.compactList}>
          {filtered.map((doc: any) => (
            <article key={doc.id} id={'search-reglementaire-' + doc.id} tabIndex={-1} className={styles.timelineCard}>
              <span className={`${styles.statusDot} ${doc.status === 'valid' ? styles.dotDone : ['expired', 'missing'].includes(doc.status) ? styles.dotLate : ''}`} />
              <div>
                <strong>{doc.title}</strong>
                <small>{doc.company || 'Toutes entreprises'} · échéance {prettyDate(doc.expiry_date)}</small>
                {doc.issue_date ? <small>Émis le {prettyDate(doc.issue_date)}</small> : null}
                {doc.reference ? <small>Référence · {doc.reference}</small> : null}
                {!canEdit ? <small>{REGULATORY_STATUS_LABELS[doc.status] ?? doc.status}</small> : null}
                {doc.notes ? <p>{doc.notes}</p> : null}
              </div>
              <div className={styles.inlineActions}>
                {canEdit ? <button type="button" aria-label={`Changer le statut de ${doc.title} · ${REGULATORY_STATUS_LABELS[doc.status] ?? doc.status}`}
                  disabled={Boolean(changingStatusId)} onClick={() => void changeStatus(doc)}>
                  {REGULATORY_STATUS_LABELS[doc.status] ?? doc.status}
                </button> : null}
                {assetUrl(doc, 'documents') ? <PrivateMediaLink className={styles.linkButton} source={assetUrl(doc, 'documents')}>Ouvrir</PrivateMediaLink> : null}
                {canEdit ? <button type="button" onClick={() => openDoc(doc)}>Modifier</button> : null}
                {canDelete ? <button type="button" onClick={() => onDelete(doc)}>Supprimer</button> : null}
              </div>
            </article>
          ))}
          {!filtered.length ? <p className={styles.empty}>Aucun document réglementaire.</p> : null}
        </div>
      </section>
      {modalOpen && (
        <div className={styles.modalBackdrop} role="dialog" aria-modal="true" onMouseDown={() => !busy && setModalOpen(false)}>
          <section className={styles.modalPanel} onMouseDown={event => event.stopPropagation()}>
            <div className={styles.modalHeader}>
              <div><p className={styles.eyebrow}>Réglementaire</p><h2>{draft.id ? 'Modifier document' : 'Nouveau document'}</h2></div>
              <button type="button" onClick={() => setModalOpen(false)} disabled={busy}>Fermer</button>
            </div>
            <form className={styles.formGrid} onSubmit={submitDoc}>
              <label><span>Type</span><select value={draft.type} onChange={event => setDraft((prev: any) => ({ ...prev, type: event.target.value }))}>{REGULATORY_TYPES.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
              <label><span>Statut</span><select value={draft.status} onChange={event => setDraft((prev: any) => ({ ...prev, status: event.target.value }))}>{Object.entries(REGULATORY_STATUS_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
              <label className={styles.fullSpan}><span>Titre</span><input value={draft.title ?? ''} onChange={event => setDraft((prev: any) => ({ ...prev, title: event.target.value }))} required /></label>
              <label><span>Entreprise</span><input list="reg-companies" value={draft.company ?? ''} onChange={event => setDraft((prev: any) => ({ ...prev, company: event.target.value }))} /></label>
              <datalist id="reg-companies">{companies.map((company: any) => <option key={company.id} value={company.name} />)}</datalist>
              <label><span>Référence</span><input value={draft.reference ?? ''} onChange={event => setDraft((prev: any) => ({ ...prev, reference: event.target.value }))} /></label>
              <label><span>Date émission</span><input type="date" value={draft.issue_date ?? ''} onChange={event => setDraft((prev: any) => ({ ...prev, issue_date: event.target.value }))} /></label>
              <label><span>Date expiration</span><input type="date" value={draft.expiry_date ?? ''} onChange={event => setDraft((prev: any) => ({ ...prev, expiry_date: event.target.value }))} /></label>
              <label className={styles.fullSpan}><span>Notes</span><textarea rows={3} value={draft.notes ?? ''} onChange={event => setDraft((prev: any) => ({ ...prev, notes: event.target.value }))} /></label>
              <label className={styles.fullSpan}><span>Fichier optionnel</span><input type="file" onChange={event => setFile(event.target.files?.[0] ?? null)} /></label>
              <div className={styles.modalActions}><button type="button" onClick={() => setModalOpen(false)} disabled={busy}>Annuler</button><button type="submit" disabled={busy}>{busy ? 'Enregistrement...' : 'Enregistrer'}</button></div>
            </form>
          </section>
        </div>
      )}
    </div>
  );
}

const SEARCH_SHORTCUTS = [
  { id: 'open', label: 'Réserves ouvertes' },
  { id: 'planning', label: 'Planning' },
  { id: 'plans', label: 'Plans' },
  { id: 'safety', label: 'Sécurité' },
] as const;

function SearchView({ scoped, data, restricted, setTab, onOpenReserve, setSelectedPlanId, onOpenResult }: any) {
  const [query, setQuery] = useState('');
  const [shortcut, setShortcut] = useState<typeof SEARCH_SHORTCUTS[number]['id'] | null>(null);
  // Recherche différée + mémoïsée : 7 collections scannées seulement quand la frappe se stabilise.
  const deferredQuery = useDeferredValue(query);
  const q = shortcut ? '' : normalizeSearchText(deferredQuery);
  const hasSearch = q.length >= 2 || shortcut !== null;
  const results = useMemo(() => !hasSearch ? [] : [
    ...scoped.reserves.filter((item: any) => shortcut === 'open'
      ? item.status !== 'closed' && !isReserveArchived(item)
      : matchesSearchText(q, reserveReference(item), item.title, item.description, item.building, item.level, item.zone, ...reserveCompanies(item)))
      .map((item: any) => ({ type: 'Réserve', title: item.title, meta: reserveReference(item), action: () => onOpenReserve(item.id) })),
    ...scoped.plans.filter((item: any) => !item.deleted_at && !item.file_deleted_at &&
      (shortcut === 'plans' || matchesSearchText(q, item.name, item.building, item.level, item.revision_code, item.file_type, item.dxf_name)))
      .map((item: any) => ({ type: 'Plan', title: item.name, meta: getPlanDisplayLocation(item, data.chantiers.find((project: any) => project.id === item.chantier_id)).building, action: () => { setSelectedPlanId(item.id); setTab('plans'); } })),
    ...scoped.documents.filter((item: any) => matchesSearchText(q, item.name, item.category, item.type))
      .map((item: any) => ({ type: 'Document', title: item.name, meta: item.category, action: () => onOpenResult('documents', item.id) })),
    ...(restricted ? [] : scoped.incidents.filter((item: any) => shortcut === 'safety' ||
      matchesSearchText(q, item.title, item.description, item.location, item.reported_by, item.status))
      .map((item: any) => ({ type: 'Incident', title: item.title, meta: item.status, action: () => onOpenResult('incidents', item.id) }))),
    ...(restricted ? [] : scoped.visites.filter((item: any) => matchesSearchText(q, item.title, item.conducteur, item.notes, item.building, item.level,
      ...getVisitLocations(item).map(location => location?.buildingName)))
      .map((item: any) => ({ type: 'Visite', title: item.title, meta: prettyDate(item.date), action: () => onOpenResult('visites', item.id) }))),
    ...(restricted ? [] : scoped.tasks.filter((item: any) => shortcut === 'planning'
      ? !['done', 'completed', 'closed'].includes(item.status)
      : matchesSearchText(q, item.title, item.description, item.assignee, item.company, item.status))
      .map((item: any) => ({ type: 'Tâche', title: item.title, meta: item.company, action: () => onOpenResult('planning', item.id) }))),
    ...scoped.regulatoryDocs.filter((item: any) => matchesSearchText(q, item.title, item.type, item.company, item.reference, item.status))
      .map((item: any) => ({ type: 'Réglementaire', title: item.title, meta: REGULATORY_STATUS_LABELS[item.status] ?? item.status, action: () => onOpenResult('reglementaire', item.id) })),
  ].slice(0, 80), [hasSearch, q, shortcut, scoped, data.chantiers, restricted, onOpenReserve, setTab, setSelectedPlanId, onOpenResult]);

  return (
    <div className={styles.stack}>
      <section className={styles.panel}>
        <div className={styles.panelHeaderCompact}>
          <div><h2>Recherche globale</h2><p>Réserves, plans, visites, tâches, incidents, documents et réglementaire.</p></div>
          <input className={styles.compactSearch} value={query} onChange={event => { setQuery(event.target.value); setShortcut(null); }}
            placeholder="Tapez au moins 2 caractères..." autoFocus />
        </div>
        {!query.trim() && (
          <div className={styles.segmented} role="group" aria-label="Suggestions rapides">
            {SEARCH_SHORTCUTS.filter(item => !restricted || (item.id !== 'planning' && item.id !== 'safety')).map(item => (
              <button type="button" key={item.id} aria-pressed={shortcut === item.id}
                className={shortcut === item.id ? styles.segmentedActive : undefined}
                onClick={() => { setQuery(''); setShortcut(current => current === item.id ? null : item.id); }}>{item.label}</button>
            ))}
          </div>
        )}
      </section>
      <section className={styles.panel}>
        <h2>Résultats</h2>
        <div className={styles.compactList}>
          {results.map((item: any, index: number) => (
            <button key={`${item.type}-${index}`} type="button" onClick={item.action}>
              <span>{item.type} · {item.meta || '—'}</span>
              <strong>{item.title || 'Sans titre'}</strong>
            </button>
          ))}
          {!hasSearch ? <p className={styles.empty}>Tapez au moins 2 caractères pour lancer la recherche.</p> : null}
          {hasSearch && !results.length ? <p className={styles.empty}>Aucun résultat.</p> : null}
        </div>
      </section>
    </div>
  );
}

function prefValue(preferences: any[], authUser: SupabaseUser | null, field: string, fallback: any = true) {
  const row = preferences.find(item => item.user_id === authUser?.id);
  return row?.[field] ?? fallback;
}

type SettingsTabId = 'compte' | 'notifications' | 'project' | 'attendance' | 'integrations' | 'subscription';
type IonIconName =
  | 'albums-outline'
  | 'alert-circle-outline'
  | 'apps-outline'
  | 'at-outline'
  | 'business-outline'
  | 'chatbubble-outline'
  | 'chatbubbles-outline'
  | 'checkmark-circle'
  | 'checkmark-circle-outline'
  | 'chevron-down'
  | 'chevron-forward'
  | 'chevron-up'
  | 'construct-outline'
  | 'ellipse'
  | 'language-outline'
  | 'lock-closed-outline'
  | 'log-out-outline'
  | 'notifications-outline'
  | 'options-outline'
  | 'people-outline'
  | 'person-circle-outline'
  | 'person-outline'
  | 'phone-portrait-outline'
  | 'pulse-outline'
  | 'radio-button-on'
  | 'refresh'
  | 'search-outline'
  | 'send'
  | 'send-outline'
  | 'shield'
  | 'shield-checkmark-outline'
  | 'shield-outline'
  | 'time-outline'
  | 'warning'
  | 'warning-outline';

const IONICON_CODEPOINTS: Record<IonIconName, string> = {
  'albums-outline': '\uEA11',
  'alert-circle-outline': '\uEA15',
  'apps-outline': '\uEA23',
  'at-outline': '\uEA50',
  'business-outline': '\uEAC8',
  'chatbubble-outline': '\uEB16',
  'chatbubbles-outline': '\uEB19',
  'checkmark-circle': '\uEB1F',
  'checkmark-circle-outline': '\uEB20',
  'chevron-down': '\uEB33',
  'chevron-forward': '\uEB3C',
  'chevron-up': '\uEB42',
  'construct-outline': '\uEB88',
  'ellipse': '\uEBCC',
  'language-outline': '\uECAB',
  'lock-closed-outline': '\uECC9',
  'log-out-outline': '\uECD2',
  'notifications-outline': '\uED80',
  'options-outline': '\uED8C',
  'people-outline': '\uEDA4',
  'person-circle-outline': '\uEDAB',
  'person-outline': '\uEDAD',
  'phone-portrait-outline': '\uEDB6',
  'pulse-outline': '\uEDF8',
  'radio-button-on': '\uEE04',
  'refresh': '\uEE15',
  'search-outline': '\uEE64',
  'send': '\uEE66',
  'send-outline': '\uEE67',
  'shield': '\uEE78',
  'shield-checkmark-outline': '\uEE7A',
  'shield-outline': '\uEE7F',
  'time-outline': '\uEEDF',
  'warning': '\uEF29',
  'warning-outline': '\uEF2A',
};

function IonIcon({ name }: { name: IonIconName }) {
  return <i aria-hidden="true" className={styles.ionIcon}>{IONICON_CODEPOINTS[name]}</i>;
}

function SettingsView({ profile, authUser, data, scoped, attendanceSettings, selectedProjectId, preferences, languagePreference, deviceLanguage, onUpdateLanguagePreference, exportLanguage, onUpdateExportLanguage, onUpdateOwnProfile, onUpdateNotificationField, onUpdateProject, onUpdateCompanyField, onOpenTab, onOpenAdmin, onLogout }: {
  profile: Profile | null;
  authUser: SupabaseUser | null;
  data: WebState;
  scoped: any;
  attendanceSettings: ReturnType<typeof useWebAttendanceSettings>;
  selectedProjectId: string;
  preferences: any[];
  languagePreference: WebLanguagePreference;
  deviceLanguage: SupportedLang;
  onUpdateLanguagePreference: (preference: WebLanguagePreference) => void | Promise<void>;
  exportLanguage: SupportedLang;
  onUpdateExportLanguage: (language: SupportedLang) => void;
  onUpdateOwnProfile: (patch: Partial<Profile>) => Promise<void>;
  onUpdateNotificationField: (field: string, value: boolean | string) => void;
  onUpdateProject: (projectId: string, patch: Record<string, any>) => Promise<void>;
  onUpdateCompanyField: (companyId: string, field: 'planned_workers' | 'actual_workers' | 'hours_worked', value: number) => void | Promise<void>;
  onOpenTab: (tab: TabId) => void;
  onOpenAdmin: () => void;
  onLogout: () => void | Promise<void>;
}) {
  const { lang, t } = useWebI18n();
  const [settingsTab, setSettingsTab] = useState<SettingsTabId>('compte');
  const activeLanguage = WEB_LANGUAGES.find(item => item.code === lang) ?? WEB_LANGUAGES[0];
  const activeExportLanguage = WEB_LANGUAGES.find(item => item.code === exportLanguage) ?? WEB_LANGUAGES[0];
  const [displayName, setDisplayName] = useState(profile?.name ?? '');
  const [savingName, setSavingName] = useState(false);
  const [nameMessage, setNameMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const [passwordMessage, setPasswordMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const selectedProject = selectedProjectId === 'all' ? null : data.chantiers.find(project => project.id === selectedProjectId) ?? null;
  const [projectNameDraft, setProjectNameDraft] = useState(selectedProject?.name ?? '');
  const [projectDescriptionDraft, setProjectDescriptionDraft] = useState(selectedProject?.description ?? '');
  const [savingProject, setSavingProject] = useState(false);
  const [projectMessage, setProjectMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const { arrival: defaultArrivalTime, hours: standardDayHours, snapshots, update: updateAttendanceSettings } = attendanceSettings;
  const attendanceHistory = snapshots.filter(snapshot => snapshot.projectId === selectedProjectId);
  const [snapshotSaved, setSnapshotSaved] = useState('');
  const [diagnosticOpen, setDiagnosticOpen] = useState(false);
  const profileInitials = initials(profile?.name ?? authUser?.email);
  const accountEmail = profile?.email ?? authUser?.email ?? '';
  const roleLabel = profile?.role_label ?? profile?.role ?? t('common.user');
  const organization = profile?.organization_id
    ? data.organizations.find(item => String(item.id) === String(profile.organization_id)) ?? null
    : null;
  const organizationName = organization?.name ?? profile?.organization_id ?? '';
  const organizationSlug = organization?.slug
    ? `/${organization.slug}`
    : profile?.organization_id ?? '';
  const canManageProject = isAdmin(profile) || Boolean(resolveWebPermissions(profile).canEditChantier);
  const canEditAttendance = canUpdateAttendance(profile);
  const isSubcontractor = profile?.role === 'sous_traitant';
  const isWarehouseUser = profile?.role === 'magasinier';
  const settingsTabs: Array<{ id: SettingsTabId; label: string; icon: IonIconName }> = [
    { id: 'compte', label: t('settings.account'), icon: 'person-circle-outline' },
    { id: 'notifications', label: t('settings.notifications'), icon: 'notifications-outline' },
    ...(isAdmin(profile) && profile?.organization_id ? [{ id: 'subscription' as const, label: 'Abonnement', icon: 'shield-checkmark-outline' as const }] : []),
    ...(!isWarehouseUser ? [
      { id: 'project' as const, label: t('settings.project'), icon: 'construct-outline' as const },
      ...(!isSubcontractor ? [{ id: 'attendance' as const, label: t('settings.attendance'), icon: 'people-outline' as const }] : []),
      { id: 'integrations' as const, label: t('settings.integrations'), icon: 'apps-outline' as const },
    ] : []),
  ];
  const visibleCompanies = data.companies;
  const projectDisplayName = selectedProject?.name ?? (selectedProjectId === 'all' ? 'Tous les chantiers' : 'Chantier');
  const quietHoursStart = String(prefValue(preferences, authUser, 'quiet_hours_start', '19:00'));
  const quietHoursEnd = String(prefValue(preferences, authUser, 'quiet_hours_end', '07:00'));
  const projectDocumentCount = (scoped.documents?.length ?? 0) + (scoped.photos?.length ?? 0);
  const diagnosticOk = Boolean(profile && authUser);

  useEffect(() => {
    setDisplayName(profile?.name ?? '');
  }, [profile?.name]);

  useEffect(() => {
    if ((settingsTab === 'attendance' && isSubcontractor) || (isWarehouseUser && settingsTab !== 'compte' && settingsTab !== 'notifications')) {
      setSettingsTab('compte');
    }
  }, [isSubcontractor, isWarehouseUser, settingsTab]);

  useEffect(() => {
    setProjectNameDraft(selectedProject?.name ?? '');
    setProjectDescriptionDraft(selectedProject?.description ?? '');
    setProjectMessage(null);
  }, [selectedProject?.id, selectedProject?.name, selectedProject?.description]);

  async function handleSaveName(event: React.FormEvent) {
    event.preventDefault();
    const nextName = displayName.trim();
    if (!nextName || nextName === profile?.name) return;
    setSavingName(true);
    setNameMessage(null);
    try {
      await onUpdateOwnProfile({ name: nextName });
      setNameMessage({ ok: true, text: t('settings.profile.nameSaved') });
    } catch (err: any) {
      setNameMessage({ ok: false, text: err?.message ?? t('settings.profile.nameSaveError') });
    } finally {
      setSavingName(false);
    }
  }

  async function handleChangePassword(event: React.FormEvent) {
    event.preventDefault();
    if (newPassword.length < 6) {
      setPasswordMessage({ ok: false, text: t('settings.profile.passwordTooShort') });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordMessage({ ok: false, text: t('settings.profile.passwordMismatch') });
      return;
    }
    if (!accountEmail) {
      setPasswordMessage({ ok: false, text: t('settings.profile.passwordChangeError') });
      return;
    }
    setSavingPassword(true);
    setPasswordMessage(null);
    try {
      const { error: signInError } = await supabaseBrowser.auth.signInWithPassword({ email: accountEmail, password: currentPassword });
      if (signInError) {
        setPasswordMessage({ ok: false, text: t('settings.profile.currentPasswordInvalid') });
        return;
      }
      const { error: updateError } = await supabaseBrowser.auth.updateUser({ password: newPassword });
      if (updateError) throw updateError;
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setPasswordMessage({ ok: true, text: t('settings.profile.passwordChanged') });
    } catch (err: any) {
      setPasswordMessage({ ok: false, text: err?.message ?? t('settings.profile.passwordChangeError') });
    } finally {
      setSavingPassword(false);
    }
  }

  async function handleSaveProject(event: React.FormEvent) {
    event.preventDefault();
    if (!selectedProject) {
      setProjectMessage({ ok: false, text: t('settings.projectTab.selectProjectFirst') });
      return;
    }
    const nextName = projectNameDraft.trim();
    if (!nextName) {
      setProjectMessage({ ok: false, text: t('settings.projectTab.nameRequired') });
      return;
    }
    setSavingProject(true);
    setProjectMessage(null);
    try {
      await onUpdateProject(selectedProject.id, {
        name: nextName,
        description: projectDescriptionDraft.trim(),
      });
      setProjectMessage({ ok: true, text: t('settings.projectTab.savedText') });
    } catch (err: any) {
      setProjectMessage({ ok: false, text: err?.message ?? t('settings.profile.nameSaveError') });
    } finally {
      setSavingProject(false);
    }
  }

  const renderNotificationToggle = (field: string, titleKey: string, textKey: string, fallback = true) => (
    <ToggleRow
      label={t(titleKey)}
      hint={t(textKey)}
      checked={!!prefValue(preferences, authUser, field, fallback)}
      onChange={value => onUpdateNotificationField(field, value)}
    />
  );

  return (
    <div className={styles.settingsShell}>
      <div className={styles.settingsTabs} role="tablist" aria-label={t('nav.settings')}>
        {settingsTabs.map(tab => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={settingsTab === tab.id}
            className={settingsTab === tab.id ? styles.settingsTabActive : ''}
            onClick={() => setSettingsTab(tab.id)}
          >
            <span><IonIcon name={tab.icon} /></span>
            <strong>{tab.label}</strong>
          </button>
        ))}
      </div>

      {settingsTab === 'compte' && (
      <section className={styles.panel}>
        <div className={styles.sectionHeader}>
          <div>
            <p className={styles.eyebrow}>{t('settings.account')}</p>
            <h2>{profile?.name ?? authUser?.email}</h2>
            <p>{profile?.role_label ?? profile?.role} · {profile?.email ?? authUser?.email}</p>
          </div>
        </div>
        {profile?.organization_id ? (
          <div className={styles.accountInfoCard}>
            <div className={styles.accountInfoIcon}><IonIcon name="business-outline" /></div>
            <div>
              <strong>{t('settings.organization')}</strong>
              <b>{organizationName}</b>
              <span>{organizationSlug}</span>
            </div>
          </div>
        ) : null}
        <div className={styles.languageManager}>
          <div className={styles.languageManagerTitle}>
            <span><IonIcon name="language-outline" /></span>
            <strong>{t('settings.language')}</strong>
          </div>
          <p>{t('settings.languageDescription')}</p>
          <div className={styles.languageSummary}>
            <span>{activeLanguage.shortLabel}</span>
            <div>
              <strong>{activeLanguage.nativeName}</strong>
              <small>
                {languagePreference === 'auto'
                  ? `${t('common.automatic')} · ${t('settings.languageDevice')} ${deviceLanguage.toUpperCase()}`
                  : t('settings.languageSaved')}
              </small>
            </div>
          </div>
          <div className={styles.languageOptions}>
            <button
              type="button"
              className={languagePreference === 'auto' ? styles.languageOptionActive : ''}
              onClick={() => { void onUpdateLanguagePreference('auto'); }}
            >
              <span><IonIcon name="phone-portrait-outline" /></span>
              <strong>{t('common.automatic')}</strong>
            </button>
            {WEB_LANGUAGES.map(option => {
              const active = languagePreference === option.code;
              return (
                <button
                  key={option.code}
                  type="button"
                  className={active ? styles.languageOptionActive : ''}
                  onClick={() => { void onUpdateLanguagePreference(option.code); }}
                >
                  <span>{option.shortLabel}</span>
                  <strong>{option.nativeName}</strong>
                </button>
              );
            })}
          </div>
          <small className={styles.languageHint}>{t('settings.languageAutoHint')}</small>
        </div>
        <div className={styles.languageManager}>
          <div className={styles.languageManagerTitle}>
            <span><IonIcon name="albums-outline" /></span>
            <strong>{t('settings.exportLanguage')}</strong>
          </div>
          <p>{t('settings.exportLanguageDescription')}</p>
          <div className={styles.languageSummary}>
            <span>{activeExportLanguage.shortLabel}</span>
            <div>
              <strong>{activeExportLanguage.nativeName}</strong>
              <small>{t('settings.exportLanguageSaved')}</small>
            </div>
          </div>
          <div className={styles.languageOptions} role="radiogroup" aria-label={t('settings.exportLanguage')}>
            {WEB_LANGUAGES.map(option => {
              const active = exportLanguage === option.code;
              return (
                <button
                  key={`export-${option.code}`}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  className={active ? styles.languageOptionActive : ''}
                  onClick={() => onUpdateExportLanguage(option.code)}
                >
                  <span>{option.shortLabel}</span>
                  <strong>{option.nativeName}</strong>
                </button>
              );
            })}
          </div>
        </div>
        <div className={styles.accountProfileCard}>
          <div className={styles.accountAvatar}>{profileInitials}</div>
          <div>
            <strong>{profile?.name ?? authUser?.email ?? '—'}</strong>
            <span>{accountEmail || '—'}</span>
          </div>
          <em>{roleLabel}</em>
        </div>
        <div className={styles.accountFormCard}>
          <div className={styles.accountFormTitle}>
            <span><IonIcon name="person-outline" /></span>
            <strong>{t('settings.profile.title')}</strong>
          </div>
          <form onSubmit={handleSaveName}>
            <label>
              {t('settings.profile.displayName')}
              <input
                value={displayName}
                onChange={event => {
                  setDisplayName(event.target.value);
                  setNameMessage(null);
                }}
                placeholder={t('settings.profile.displayNamePlaceholder')}
                autoComplete="name"
              />
            </label>
            {nameMessage ? <p className={nameMessage.ok ? styles.accountMessageOk : styles.accountMessageError}>{nameMessage.text}</p> : null}
            <button type="submit" disabled={savingName || !displayName.trim() || displayName.trim() === profile?.name}>
              <IonIcon name={savingName ? 'refresh' : 'checkmark-circle-outline'} />
              {savingName ? t('settings.profile.saving') : t('settings.profile.saveName')}
            </button>
          </form>
          <div className={styles.accountDivider} />
          <div className={styles.accountFormTitle}>
            <span><IonIcon name="lock-closed-outline" /></span>
            <strong>{t('settings.profile.changePassword')}</strong>
          </div>
          <form onSubmit={handleChangePassword}>
            <label>
              {t('settings.profile.currentPassword')}
              <input
                value={currentPassword}
                onChange={event => {
                  setCurrentPassword(event.target.value);
                  setPasswordMessage(null);
                }}
                type="password"
                autoComplete="current-password"
              />
            </label>
            <label>
              {t('settings.profile.newPassword')}
              <input
                value={newPassword}
                onChange={event => {
                  setNewPassword(event.target.value);
                  setPasswordMessage(null);
                }}
                type="password"
                autoComplete="new-password"
              />
            </label>
            <label>
              {t('settings.profile.confirmPassword')}
              <input
                value={confirmPassword}
                onChange={event => {
                  setConfirmPassword(event.target.value);
                  setPasswordMessage(null);
                }}
                type="password"
                autoComplete="new-password"
              />
            </label>
            {passwordMessage ? <p className={passwordMessage.ok ? styles.accountMessageOk : styles.accountMessageError}>{passwordMessage.text}</p> : null}
            <button type="submit" disabled={savingPassword || !currentPassword || !newPassword || !confirmPassword}>
              <IonIcon name={savingPassword ? 'refresh' : 'shield-checkmark-outline'} />
              {savingPassword ? t('settings.profile.checking') : t('settings.profile.changePasswordAction')}
            </button>
          </form>
        </div>
        {profile?.role === 'super_admin' ? (
          <button type="button" className={styles.accountActionButton} onClick={onOpenAdmin}>
            <span><IonIcon name="shield" /></span>
            <div>
              <strong>{t('settings.superAdmin.title')}</strong>
              <small>{t('settings.superAdmin.subtitle')}</small>
            </div>
            <em><IonIcon name="chevron-forward" /></em>
          </button>
        ) : null}
        <button
          type="button"
          className={styles.accountDiagnosticToggle}
          onClick={() => setDiagnosticOpen(open => !open)}
          aria-expanded={diagnosticOpen}
        >
          <span className={diagnosticOk ? styles.diagnosticIconOk : ''}>
            <IonIcon name={diagnosticOk ? 'checkmark-circle' : 'pulse-outline'} />
          </span>
          <div>
            <strong>{t('settings.diagnostic.title')}</strong>
            <small>{diagnosticOk ? t('settings.diagnostic.allSynced') : t('settings.diagnostic.checkConsistency')}</small>
          </div>
          <em><IonIcon name={diagnosticOpen ? 'chevron-up' : 'chevron-down'} /></em>
        </button>
        {diagnosticOpen ? (
          <div className={styles.accountDiagnosticCard}>
            <dl>
              <div><dt>{t('settings.diagnostic.userId')}</dt><dd>{profile?.id ?? authUser?.id ?? '—'}</dd></div>
              <div><dt>{t('settings.diagnostic.localRole')}</dt><dd>{roleLabel}</dd></div>
              <div><dt>{t('settings.diagnostic.serverRole')}</dt><dd>{roleLabel}</dd></div>
              <div><dt>{t('settings.diagnostic.localOrg')}</dt><dd>{profile?.organization_id ?? '—'}</dd></div>
              <div><dt>{t('settings.diagnostic.serverOrg')}</dt><dd>{profile?.organization_id ?? '—'}</dd></div>
              <div><dt>{t('settings.diagnostic.session')}</dt><dd>{authUser ? t('settings.diagnostic.sessionActive') : t('settings.diagnostic.none')}</dd></div>
            </dl>
            <p className={styles.diagnosticOkBox}>
              <IonIcon name="checkmark-circle" />
              <span>{t('settings.diagnostic.profileSynced')}</span>
            </p>
            <button type="button" className={styles.diagnosticRefreshButton}>
              <IonIcon name="refresh" />
              <strong>{t('settings.diagnostic.refresh')}</strong>
            </button>
          </div>
        ) : null}
        <button type="button" className={styles.accountLogoutButton} onClick={() => { void onLogout(); }}>
          <span><IonIcon name="log-out-outline" /></span>
          <strong>{t('settings.logoutAction')}</strong>
          <em><IonIcon name="chevron-forward" /></em>
        </button>
      </section>
      )}

      {settingsTab === 'notifications' && (
      <section className={styles.panel}>
        <div className={styles.sectionHeader}>
          <div>
            <p className={styles.eyebrow}>{t('settings.notifications')}</p>
            <h2>{t('settings.channels')}</h2>
            <p>{t('settings.notifications.subtitle')}</p>
          </div>
        </div>
        <div className={styles.settingsSectionStack}>
          <div className={styles.settingsCard}>
            <div className={styles.accountFormTitle}>
              <span><IonIcon name="phone-portrait-outline" /></span>
              <strong>{t('settings.deviceState')}</strong>
            </div>
            <p className={styles.settingsMuted}>{t('settings.pushStatus.webUnavailable')}</p>
          </div>
          <div className={styles.settingsCard}>
            <div className={styles.accountFormTitle}>
              <span><IonIcon name="options-outline" /></span>
              <strong>{t('settings.channels')}</strong>
            </div>
            <div className={styles.toggleList}>
              {renderNotificationToggle('in_app_enabled', 'settings.notificationSwitches.inAppTitle', 'settings.notificationSwitches.inAppText')}
              {renderNotificationToggle('push_enabled', 'settings.notificationSwitches.pushTitle', 'settings.notificationSwitches.pushText')}
              {renderNotificationToggle('email_enabled', 'settings.notificationSwitches.emailTitle', 'settings.notificationSwitches.emailText')}
              {renderNotificationToggle('quiet_hours_enabled', 'settings.notificationSwitches.quietHoursTitle', 'settings.notificationSwitches.quietHoursText', false)}
            </div>
            {!!prefValue(preferences, authUser, 'quiet_hours_enabled', false) && (
              <div className={styles.settingsInlineFields}>
                <label>
                  {t('settings.quietHoursStart')}
                  <input type="time" value={quietHoursStart} onChange={event => onUpdateNotificationField('quiet_hours_start', event.target.value)} />
                </label>
                <label>
                  {t('settings.quietHoursEnd')}
                  <input type="time" value={quietHoursEnd} onChange={event => onUpdateNotificationField('quiet_hours_end', event.target.value)} />
                </label>
              </div>
            )}
          </div>
          <div className={styles.settingsCard}>
            <div className={styles.accountFormTitle}>
              <span><IonIcon name="chatbubbles-outline" /></span>
              <strong>{t('settings.messages')}</strong>
            </div>
            <div className={styles.toggleList}>
              {renderNotificationToggle('messages_in_app', 'settings.notificationSwitches.messagesInAppTitle', 'settings.notificationSwitches.messagesInAppText')}
              {renderNotificationToggle('messages_push', 'settings.notificationSwitches.messagesPushTitle', 'settings.notificationSwitches.messagesPushText')}
              {renderNotificationToggle('messages_email', 'settings.notificationSwitches.messagesEmailTitle', 'settings.notificationSwitches.messagesEmailText', false)}
            </div>
          </div>
          <div className={styles.settingsCard}>
            <div className={styles.accountFormTitle}>
              <span><IonIcon name="warning-outline" /></span>
              <strong>{t('settings.reserves')}</strong>
            </div>
            <div className={styles.toggleList}>
              {renderNotificationToggle('reserve_created_push', 'settings.notificationSwitches.reserveCreatedPushTitle', 'settings.notificationSwitches.reserveCreatedPushText')}
              {renderNotificationToggle('reserve_created_email', 'settings.notificationSwitches.reserveCreatedEmailTitle', 'settings.notificationSwitches.reserveCreatedEmailText')}
              {renderNotificationToggle('reserve_status_push', 'settings.notificationSwitches.reserveStatusPushTitle', 'settings.notificationSwitches.reserveStatusPushText')}
              {renderNotificationToggle('reserve_status_email', 'settings.notificationSwitches.reserveStatusEmailTitle', 'settings.notificationSwitches.reserveStatusEmailText')}
              {renderNotificationToggle('reserve_critical_in_app', 'settings.notificationSwitches.reserveCriticalInAppTitle', 'settings.notificationSwitches.reserveCriticalInAppText')}
              {renderNotificationToggle('reserve_critical_push', 'settings.notificationSwitches.reserveCriticalPushTitle', 'settings.notificationSwitches.reserveCriticalPushText')}
              {renderNotificationToggle('reserve_critical_email', 'settings.notificationSwitches.reserveCriticalEmailTitle', 'settings.notificationSwitches.reserveCriticalEmailText')}
              {renderNotificationToggle('critical_always_push', 'settings.notificationSwitches.criticalAlwaysPushTitle', 'settings.notificationSwitches.criticalAlwaysPushText')}
            </div>
          </div>
          <div className={styles.settingsCard}>
            <div className={styles.accountFormTitle}>
              <span><IonIcon name="time-outline" /></span>
              <strong>{t('settings.dueDatesAndOverdues')}</strong>
            </div>
            <div className={styles.toggleList}>
              {renderNotificationToggle('due_soon_in_app', 'settings.notificationSwitches.dueSoonInAppTitle', 'settings.notificationSwitches.dueSoonInAppText')}
              {renderNotificationToggle('reserve_overdue_in_app', 'settings.notificationSwitches.reserveOverdueInAppTitle', 'settings.notificationSwitches.reserveOverdueInAppText')}
              {renderNotificationToggle('reserve_overdue_push', 'settings.notificationSwitches.reserveOverduePushTitle', 'settings.notificationSwitches.reserveOverduePushText')}
              {renderNotificationToggle('reserve_overdue_email', 'settings.notificationSwitches.reserveOverdueEmailTitle', 'settings.notificationSwitches.reserveOverdueEmailText')}
              {renderNotificationToggle('task_late_in_app', 'settings.notificationSwitches.taskLateInAppTitle', 'settings.notificationSwitches.taskLateInAppText')}
            </div>
            <p className={styles.settingsNotice}>{t('settings.notificationSwitches.overdueEmailInfo')}</p>
          </div>
          <p className={styles.settingsNotice}>{t('settings.securityEmailsNotice')}</p>
        </div>
      </section>
      )}

      {settingsTab === 'notifications' && authUser && profile?.organization_id && <BrowserPushSettings key={`${authUser.id}:${profile.organization_id}`} />}

      {settingsTab === 'subscription' && isAdmin(profile) && profile?.organization_id && (
        <SubscriptionOverview key={profile.organization_id} orgId={profile.organization_id} organization={organizationName}
          locale={localeForLang(lang)} openAdmin={onOpenAdmin} />
      )}

      {settingsTab === 'project' && (
      <section className={styles.panel}>
        <div className={styles.sectionHeader}>
          <div>
            <p className={styles.eyebrow}>{t('settings.project')}</p>
            <h2>{projectDisplayName}</h2>
            <p>{t('settings.projectTab.projectNameInfo')}</p>
          </div>
        </div>
        <div className={styles.settingsStats}>
          <div><strong>{scoped.reserves.length}</strong><span>{t('settings.projectTab.stats.reserves')}</span></div>
          <div><strong>{visibleCompanies.length}</strong><span>{t('settings.projectTab.stats.companies')}</span></div>
          <div><strong>{projectDocumentCount}</strong><span>{t('settings.projectTab.stats.documents')}</span></div>
          <div><strong>{scoped.incidents.length}</strong><span>{t('settings.projectTab.stats.incidents')}</span></div>
        </div>
        <div className={styles.settingsSectionStack}>
          <div className={styles.settingsCard}>
            <div className={styles.accountFormTitle}>
              <span><IonIcon name="options-outline" /></span>
              <strong>{t('settings.projectTab.quickAccess')}</strong>
            </div>
            <div className={styles.settingsQuickGrid}>
              <button type="button" onClick={() => onOpenTab('equipes')}>{t('settings.projectTab.quickTeams')}</button>
              <button type="button" onClick={() => onOpenTab('rapports')}>{t('settings.projectTab.quickReports')}</button>
              <button type="button" onClick={() => onOpenTab('plans')}>{t('settings.projectTab.quickPlans')}</button>
              <button type="button" onClick={() => onOpenTab('planning')}>{t('settings.projectTab.quickPlanning')}</button>
            </div>
          </div>
          <div className={styles.accountFormCard}>
            <div className={styles.accountFormTitle}>
              <span><IonIcon name="construct-outline" /></span>
              <strong>{t('settings.projectTab.projectInfo')}</strong>
            </div>
            {canManageProject && selectedProject ? (
              <form onSubmit={handleSaveProject}>
                <label>
                  {t('settings.projectTab.projectName')}
                  <input value={projectNameDraft} onChange={event => { setProjectNameDraft(event.target.value); setProjectMessage(null); }} placeholder={t('settings.projectTab.projectNamePlaceholder')} />
                </label>
                <label>
                  {t('settings.projectTab.description')}
                  <textarea value={projectDescriptionDraft} onChange={event => { setProjectDescriptionDraft(event.target.value); setProjectMessage(null); }} placeholder={t('settings.projectTab.descriptionPlaceholder')} rows={4} />
                </label>
                {projectMessage ? <p className={projectMessage.ok ? styles.accountMessageOk : styles.accountMessageError}>{projectMessage.text}</p> : null}
                <button type="submit" disabled={savingProject || !projectNameDraft.trim()}>
                  {savingProject ? t('settings.projectTab.saving') : t('common.save')}
                </button>
              </form>
            ) : (
              <p className={styles.settingsNotice}>
                {canManageProject ? t('settings.projectTab.selectProjectFirst') : t('settings.projectTab.adminOnly')}
              </p>
            )}
          </div>
        </div>
      </section>
      )}

      {settingsTab === 'attendance' && !isSubcontractor && (
      <section className={styles.panel}>
        <div className={styles.sectionHeader}>
          <div>
            <p className={styles.eyebrow}>{t('settings.attendance')}</p>
            <h2>{t('settings.attendanceTab.todayAttendance')}</h2>
            <p>{t('settings.attendanceTab.standardDayHint')}</p>
          </div>
        </div>
        <div className={styles.settingsSectionStack}>
          <div className={styles.settingsCard}>
            <div className={styles.accountFormTitle}>
              <span><IonIcon name="time-outline" /></span>
              <strong>{t('settings.attendanceTab.preferences')}</strong>
            </div>
            <div className={styles.settingsChipBlock}>
              <span>{t('settings.attendanceTab.defaultArrival')}</span>
              <div>
                {['06:30', '07:00', '07:30', '08:00', '08:30'].map(time => (
                  <button key={time} type="button" className={defaultArrivalTime === time ? styles.settingsChipActive : ''} aria-pressed={defaultArrivalTime === time} onClick={() => updateAttendanceSettings({ arrival: time })}>{time}</button>
                ))}
              </div>
              <small>{t('settings.attendanceTab.defaultArrivalHint')}</small>
            </div>
            <div className={styles.accountDivider} />
            <div className={styles.settingsChipBlock}>
              <span>{t('settings.attendanceTab.standardDay')}</span>
              <div>
                {[6, 7, 8, 9, 10].map(hours => (
                  <button key={hours} type="button" className={standardDayHours === hours ? styles.settingsChipActive : ''} aria-pressed={standardDayHours === hours} onClick={() => updateAttendanceSettings({ hours })}>{hours}h</button>
                ))}
              </div>
            </div>
          </div>
          <div className={styles.settingsCard}>
            <div className={styles.accountFormTitle}>
              <span><IonIcon name="people-outline" /></span>
              <strong>{t('settings.attendanceTab.todayAttendance')}</strong>
            </div>
            {visibleCompanies.length ? (
              <div className={styles.attendanceTable}>
                {visibleCompanies.map(company => {
                  const actual = Number(company.actual_workers ?? company.actualWorkers ?? 0);
                  const planned = Number(company.planned_workers ?? company.plannedWorkers ?? 0);
                  const hours = actual * standardDayHours;
                  return (
                    <div key={company.id} className={styles.attendanceRow}>
                      <span style={{ backgroundColor: company.color ?? '#003082' }} />
                      <strong>{company.name}</strong>
                      <label>
                        Présents
                        <CompanyAttendanceInput value={actual} disabled={!canEditAttendance}
                          onCommit={async value => { await onUpdateCompanyField(company.id, 'actual_workers', value); }} />
                      </label>
                      <label>
                        Planifiés
                        <CompanyAttendanceInput value={planned} disabled={!canEditAttendance}
                          onCommit={async value => { await onUpdateCompanyField(company.id, 'planned_workers', value); }} />
                      </label>
                      <em>{hours}h</em>
                    </div>
                  );
                })}
              </div>
            ) : (
              <p className={styles.settingsNotice}>{t('settings.attendanceTab.noConfiguredCompany')}</p>
            )}
            <button type="button" className={styles.settingsGhostButton} disabled={!canEditAttendance || !visibleCompanies.length} onClick={() => {
              const date = todayISO();
              const companies = visibleCompanies.map(company => {
                const workers = Number(company.actual_workers ?? company.actualWorkers ?? 0);
                return { id: String(company.id), name: String(company.name ?? ''), workers, hours: workers * standardDayHours };
              });
              if (updateAttendanceSettings({ snapshots: [
                { date, projectId: selectedProjectId, companies },
                ...snapshots.filter(row => row.date !== date || row.projectId !== selectedProjectId),
              ] })) setSnapshotSaved(date);
            }}>{t('settings.attendanceTab.saveSnapshotActionFull')}</button>
            {attendanceSettings.error && <p role="alert">{attendanceSettings.error}</p>}
            {snapshotSaved && !attendanceSettings.error && <p role="status">Instantané du {prettyDate(snapshotSaved)} enregistré sur ce navigateur.</p>}
            {attendanceHistory.length ? (
              <div className={styles.settingsSectionStack}>
                <strong>Historique des présences</strong>
                {attendanceHistory.map(snapshot => <details key={snapshot.date}>
                  <summary>{prettyDate(snapshot.date)} · {snapshot.companies.reduce((total, company) => total + company.workers, 0)} présent(s)</summary>
                  <ul>{snapshot.companies.map(company => <li key={company.id}>{company.name} · {company.workers} présent(s) · {company.hours} h</li>)}</ul>
                </details>)}
              </div>
            ) : <p className={styles.settingsMuted}>{t('settings.attendanceTab.noHistoryText')}</p>}
          </div>
        </div>
      </section>
      )}

      {settingsTab === 'integrations' && (
      <section className={styles.panel}>
        <div className={styles.sectionHeader}>
          <div>
            <p className={styles.eyebrow}>{t('settings.integrations')}</p>
            <h2>{t('settings.integrationsTab.title')}</h2>
            <p>{t('settings.integrationsTab.subtitle')}</p>
          </div>
        </div>
        {!authUser || !isAdmin(profile) || !profile?.organization_id ? (
          <p className={styles.settingsNotice}>{t('settings.integrationsTab.adminOnlyText')}</p>
        ) : (
          <OrganizationWebhookSettings key={`${authUser.id}:${profile.organization_id}`} userId={authUser.id} projectId={selectedProject?.id ?? null} />
        )}
      </section>
      )}
    </div>
  );
}

function ToggleRow({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className={styles.toggleRow}>
      <span>
        <strong>{label}</strong>
        <small>{hint}</small>
      </span>
      <input type="checkbox" checked={checked} onChange={event => onChange(event.target.checked)} />
    </label>
  );
}


type PhotoAnnotationLayerFit = 'stretch' | 'contain' | 'cover';

// Rectangle réellement occupé par l'image dans son cadre (en % du cadre),
// selon le object-fit du contexte d'affichage : contain (éditeur, bandes de
// letterbox centrées) ou cover (vignettes, débordement clippé par le cadre).
function computePhotoImageRect(
  fit: 'contain' | 'cover',
  natural: { width: number; height: number },
  box: { width: number; height: number },
) {
  const scale = fit === 'contain'
    ? Math.min(box.width / natural.width, box.height / natural.height)
    : Math.max(box.width / natural.width, box.height / natural.height);
  const width = ((natural.width * scale) / box.width) * 100;
  const height = ((natural.height * scale) / box.height) * 100;
  return { left: (100 - width) / 2, top: (100 - height) / 2, width, height };
}

function PhotoAnnotationLayer({
  annotations,
  compact = false,
  fit = 'stretch',
  imageSrc,
  imageNaturalSize,
}: {
  annotations?: WebPhotoAnnotation[];
  compact?: boolean;
  // 'stretch' : le cadre moule l'image (lightbox), les % s'appliquent à toute
  // la boîte. 'contain'/'cover' : recale les annotations coordSpace 'image'
  // dans le rectangle réel de l'image du cadre.
  fit?: PhotoAnnotationLayerFit;
  imageSrc?: string;
  imageNaturalSize?: { width: number; height: number } | null;
}) {
  const layerRef = useRef<HTMLSpanElement | null>(null);
  const [resolvedNaturalSize, setResolvedNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [boxSize, setBoxSize] = useState<{ width: number; height: number } | null>(null);
  const normalized = normalizePhotoAnnotations(annotations);
  // Seules les annotations coordSpace 'image' nécessitent le rectangle réel de
  // l'image ; les annotations legacy restent rendues sur toute la surface du
  // cadre, exactement comme avant.
  const needsImageRect = fit !== 'stretch' && normalized.some(annotation => annotation.coordSpace === 'image');

  useEffect(() => {
    if (!needsImageRect || !imageSrc || imageNaturalSize) return;
    let cancelled = false;
    const image = new Image();
    image.onload = () => {
      if (!cancelled && image.naturalWidth > 0 && image.naturalHeight > 0) {
        setResolvedNaturalSize({ width: image.naturalWidth, height: image.naturalHeight });
      }
    };
    image.src = imageSrc;
    return () => {
      cancelled = true;
    };
  }, [needsImageRect, imageNaturalSize, imageSrc]);

  useEffect(() => {
    if (!needsImageRect || typeof ResizeObserver === 'undefined') return;
    const node = layerRef.current;
    if (!node) return;
    const observer = new ResizeObserver(entries => {
      const entry = entries[0];
      if (entry) setBoxSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [needsImageRect]);

  if (!normalized.length) return null;

  const naturalSize = imageNaturalSize ?? resolvedNaturalSize;
  const imageRect = needsImageRect && naturalSize && boxSize && boxSize.width > 0 && boxSize.height > 0
    ? computePhotoImageRect(fit, naturalSize, boxSize)
    : null;
  // Projette un point annoté (%) vers le cadre : identité pour le legacy (et
  // tant que les mesures ne sont pas disponibles), recalage dans le rectangle
  // réel de l'image pour coordSpace 'image'.
  const projectPoint = (point: WebPhotoAnnotationPoint, coordSpace?: 'image') =>
    coordSpace === 'image' && imageRect
      ? {
          x: imageRect.left + (point.x * imageRect.width) / 100,
          y: imageRect.top + (point.y * imageRect.height) / 100,
        }
      : point;
  // Convention commune web/mobile : la valeur du sélecteur (2/8/18) est
  // l'épaisseur à l'écran (non-scaling-stroke) dans l'éditeur et la lightbox,
  // réduite dans les vignettes compactes.
  const penScreenWidth = (strokeWidth?: number) => {
    const width = strokeWidth ?? 8;
    return compact ? Math.max(1.5, Math.min(8, width * 0.45)) : width;
  };

  return (
    <span ref={layerRef} className={styles.photoAnnotationLayer} aria-hidden="true">
      <svg className={styles.photoAnnotationSvg} viewBox="0 0 100 100" preserveAspectRatio="none">
        {normalized
          .filter(annotation => annotation.tool === 'pen' && (annotation.points?.length ?? 0) >= 1)
          .map(annotation => {
            const projected = (annotation.points ?? []).map(point => projectPoint(point, annotation.coordSpace));
            // Un trait d'un seul point = pastille de diamètre strokeWidth
            // (comme mobile) : point dupliqué + bouts arrondis = disque.
            const points = projected.length === 1
              ? [projected[0], { x: projected[0].x + 0.01, y: projected[0].y }]
              : projected;
            return (
              <polyline
                key={annotation.id}
                points={points.map(point => `${point.x},${point.y}`).join(' ')}
                fill="none"
                stroke={annotation.color}
                strokeWidth={penScreenWidth(annotation.strokeWidth)}
                strokeLinecap="round"
                strokeLinejoin="round"
                vectorEffect="non-scaling-stroke"
              />
            );
          })}
      </svg>
      {normalized
        .filter(annotation => annotation.tool !== 'pen')
        .map(annotation => {
          const position = projectPoint({ x: annotation.x, y: annotation.y }, annotation.coordSpace);
          return (
            <span
              key={annotation.id}
              className={[
                styles.photoAnnotationMarker,
                annotation.tool === 'text' ? styles.photoAnnotationMarkerText : '',
                annotation.tool === 'rect' ? styles.photoAnnotationMarkerRect : '',
                annotation.tool === 'measure' ? styles.photoAnnotationMarkerMeasure : '',
              ].filter(Boolean).join(' ')}
              style={{
                left: `${position.x}%`,
                top: `${position.y}%`,
                '--marker-color': annotation.color,
              } as React.CSSProperties}
            >
              {annotation.tool === 'text'
                ? annotation.label
                : annotation.tool === 'arrow'
                  ? '↗'
                  : annotation.tool === 'rect'
                    ? ''
                    : annotation.tool === 'measure'
                      ? '↔'
                      : annotation.label.slice(0, 2)}
            </span>
          );
        })}
    </span>
  );
}

function PhotoAnnotatorModal({
  photo,
  onClose,
  onSave,
}: {
  photo: WebPhotoDraft;
  onClose: () => void;
  onSave: (annotations: WebPhotoAnnotation[]) => void;
}) {
  const [annotations, setAnnotations] = useState<WebPhotoAnnotation[]>(() => normalizePhotoAnnotations(photo.annotations));
  const [activeTool, setActiveTool] = useState<WebPhotoAnnotationTool>('dot');
  const [selectedColor, setSelectedColor] = useState(PHOTO_ANNOTATION_COLORS[0]);
  const [strokeWidth, setStrokeWidth] = useState(8);
  const [currentStroke, setCurrentStroke] = useState<WebPhotoAnnotation | null>(null);
  const currentStrokeRef = useRef<WebPhotoAnnotation | null>(null);
  const stageRef = useRef<HTMLButtonElement | null>(null);
  const [imageNaturalSize, setImageNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const photoMedia = usePrivateMediaAccess(photo.uri, { priority: 'critical' });
  const photoSrc = photoMedia.url || EMPTY_MEDIA_IMAGE;

  // Rectangle réellement occupé par l'image (object-fit: contain) dans le
  // stage, en pixels viewport : les bandes de letterbox n'en font pas partie.
  function stageImageRect() {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    // Tant que les dimensions naturelles sont inconnues, on retombe sur le cadre entier.
    if (!imageNaturalSize) return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
    const scale = Math.min(rect.width / imageNaturalSize.width, rect.height / imageNaturalSize.height);
    const width = imageNaturalSize.width * scale;
    const height = imageNaturalSize.height * scale;
    return {
      left: rect.left + (rect.width - width) / 2,
      top: rect.top + (rect.height - height) / 2,
      width,
      height,
    };
  }

  function pointFromEvent(event: PointerEvent<HTMLButtonElement>): WebPhotoAnnotationPoint {
    const rect = stageImageRect();
    if (!rect) return { x: 50, y: 50 };
    return {
      x: Number(clampPercent(((event.clientX - rect.left) / Math.max(1, rect.width)) * 100).toFixed(2)),
      y: Number(clampPercent(((event.clientY - rect.top) / Math.max(1, rect.height)) * 100).toFixed(2)),
    };
  }

  function eventInsideImage(event: PointerEvent<HTMLButtonElement>) {
    const rect = stageImageRect();
    if (!rect) return false;
    return event.clientX >= rect.left && event.clientX <= rect.left + rect.width
      && event.clientY >= rect.top && event.clientY <= rect.top + rect.height;
  }

  function shouldAppendPoint(points: WebPhotoAnnotationPoint[], point: WebPhotoAnnotationPoint) {
    const last = points[points.length - 1];
    if (!last) return true;
    return Math.hypot(point.x - last.x, point.y - last.y) >= 0.35;
  }

  function beginStroke(event: PointerEvent<HTMLButtonElement>) {
    const point = pointFromEvent(event);
    const stroke: WebPhotoAnnotation = {
      id: createPhotoAnnotationId(),
      x: point.x,
      y: point.y,
      color: selectedColor,
      label: 'Crayon',
      tool: 'pen',
      points: [point],
      strokeWidth,
      coordSpace: 'image',
    };
    currentStrokeRef.current = stroke;
    setCurrentStroke(stroke);
  }

  function moveStroke(event: PointerEvent<HTMLButtonElement>) {
    const stroke = currentStrokeRef.current;
    if (!stroke) return;
    const point = pointFromEvent(event);
    const points = stroke.points ?? [];
    if (!shouldAppendPoint(points, point)) return;
    const next = { ...stroke, points: [...points, point] };
    currentStrokeRef.current = next;
    setCurrentStroke(next);
  }

  function finishStroke() {
    const stroke = currentStrokeRef.current;
    if (!stroke) return;
    // Un seul point suffit : un tap = pastille de diamètre strokeWidth (comme
    // mobile), et un pointercancel (geste tactile intercepté par le
    // navigateur) committe le trait en cours plutôt que de le perdre.
    if ((stroke.points?.length ?? 0) >= 1) {
      setAnnotations(prev => [...prev, stroke]);
    }
    currentStrokeRef.current = null;
    setCurrentStroke(null);
  }

  async function addAnnotation(point: WebPhotoAnnotationPoint) {
    if (activeTool === 'text') {
      const text = await askTextDialog("Texte de l'annotation");
      if (!text?.trim()) return;
      setAnnotations(prev => [
        ...prev,
        {
          id: createPhotoAnnotationId(),
          x: point.x,
          y: point.y,
          color: selectedColor,
          label: text.trim(),
          text: text.trim(),
          tool: 'text',
          coordSpace: 'image',
        },
      ]);
      return;
    }

    setAnnotations(prev => [
      ...prev,
      {
        id: createPhotoAnnotationId(),
        x: point.x,
        y: point.y,
        color: selectedColor,
        label: activeTool === 'measure'
          ? `M${prev.filter(item => item.tool === 'measure').length + 1}`
          : String(prev.filter(item => item.tool !== 'pen').length + 1),
        tool: activeTool,
        coordSpace: 'image',
      },
    ]);
  }

  function handlePointerDown(event: PointerEvent<HTMLButtonElement>) {
    event.preventDefault();
    stageRef.current?.setPointerCapture?.(event.pointerId);
    if (activeTool === 'pen') {
      beginStroke(event);
      return;
    }
    // Les clics de placement dans les bandes de letterbox (hors photo) sont ignorés.
    if (!eventInsideImage(event)) return;
    addAnnotation(pointFromEvent(event));
  }

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div className={styles.photoAnnotatorBackdrop} role="dialog" aria-modal="true">
      <div className={styles.photoAnnotatorPanel}>
        <div className={styles.photoAnnotatorHeader}>
          <div>
            <p className={styles.eyebrow}>Photo</p>
            <h2>Annoter la photo</h2>
            <span>{photo.name ?? 'Photo réserve'}</span>
          </div>
          <button type="button" onClick={onClose}>Fermer</button>
        </div>
        <div className={styles.photoAnnotatorToolbar}>
          <div className={styles.photoAnnotatorTools}>
            {[
              ['dot', 'Point'],
              ['text', 'Texte'],
              ['arrow', 'Flèche'],
              ['rect', 'Zone'],
              ['measure', 'Mesure'],
              ['pen', 'Crayon'],
            ].map(([tool, label]) => (
              <button
                key={tool}
                type="button"
                className={activeTool === tool ? styles.photoAnnotatorToolActive : ''}
                onClick={() => setActiveTool(tool as WebPhotoAnnotationTool)}
              >
                {label}
              </button>
            ))}
          </div>
          <div className={styles.photoAnnotatorSwatches}>
            {PHOTO_ANNOTATION_COLORS.map(color => (
              <button
                key={color}
                type="button"
                className={selectedColor === color ? styles.photoAnnotatorSwatchActive : ''}
                style={{ background: color }}
                onClick={() => setSelectedColor(color)}
                aria-label={`Couleur ${color}`}
              />
            ))}
          </div>
          {activeTool === 'pen' ? (
            <div className={styles.photoAnnotatorStrokes}>
              {PHOTO_ANNOTATION_STROKES.map(size => (
                <button
                  key={size}
                  type="button"
                  className={strokeWidth === size ? styles.photoAnnotatorStrokeActive : ''}
                  onClick={() => setStrokeWidth(size)}
                >
                  <span style={{ height: size, background: selectedColor }} />
                  {size}
                </button>
              ))}
            </div>
          ) : null}
        </div>
        <button
          type="button"
          ref={stageRef}
          className={styles.photoAnnotatorStage}
          onPointerDown={handlePointerDown}
          onPointerMove={event => {
            if (activeTool === 'pen' && currentStrokeRef.current) moveStroke(event);
          }}
          onPointerUp={finishStroke}
          onPointerCancel={finishStroke}
          onPointerLeave={finishStroke}
        >
          <img
            src={photoSrc}
            alt={photo.name ?? 'Photo réserve'}
            draggable={false}
            aria-busy={photoMedia.status === 'resolving' || photoMedia.status === 'idle'}
            onLoad={event => {
              const image = event.currentTarget;
              if (image.naturalWidth > 0 && image.naturalHeight > 0) {
                setImageNaturalSize({ width: image.naturalWidth, height: image.naturalHeight });
              }
            }}
          />
          {photoMedia.url ? (
            <PhotoAnnotationLayer annotations={[...annotations, ...(currentStroke ? [currentStroke] : [])]} fit="contain" imageSrc={photoMedia.url} />
          ) : null}
        </button>
        <div className={styles.photoAnnotatorFooter}>
          <button type="button" onClick={() => setAnnotations(prev => prev.slice(0, -1))} disabled={!annotations.length}>
            Annuler le dernier
          </button>
          <button type="button" onClick={() => setAnnotations([])} disabled={!annotations.length}>
            Effacer
          </button>
          <button type="button" onClick={() => onSave(normalizePhotoAnnotations(annotations))}>
            Valider
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function suggestionBuildings(project: any, visit: any) {
  const locations = getVisitLocations(visit);
  return projectBuildings(project).flatMap(building => {
    const location = locations.find(row => (building.id && building.id === (row.buildingId || row.building_id))
      || sameName(building.name, row.buildingName || row.building_name));
    if (locations.length && !location) return [];
    const levels = Array.isArray(building.levels) ? building.levels : [];
    const allowed = location?.levelIds ?? location?.level_ids ?? [];
    return [{ ...building, levels: allowed.length ? levels.filter((level: any) => allowed.includes(level.id)) : levels }];
  });
}

function ReserveModal({ profile, mode, editingId, reviewNotice, draft, setDraft, data, selectedProjectId, saving, recoveryNotice, onClose, onSubmit, onToggleCompany }: {
  profile: Profile | null;
  editingId?: string;
  reviewNotice?: boolean;
  mode: 'create' | 'edit';
  draft: ReserveDraft;
  setDraft: React.Dispatch<React.SetStateAction<ReserveDraft>>;
  data: WebState;
  selectedProjectId: string;
  saving: boolean;
  recoveryNotice?: string;
  onClose: () => void;
  onSubmit: (event: React.FormEvent) => void;
  onToggleCompany: (companyName: string) => void;
}) {
  const assistance = useContext(Assistance);
  const [formId] = useState(createPhotoAnnotationId);
  const current = currentFields(draft);
  const scopeKey = JSON.stringify([formId, current, draft.planId, draft.visiteId]);
  const photoTarget = webPhotoTarget(profile, data.reserves.find(row => row.id === editingId));
  const existingPhoto = draft.photos.find(photo => photo.kind !== 'resolution' &&
    (photo.file || (!photoTarget && isRegistryBackedRef(photo.uri))));
  const [showTemplates, setShowTemplates] = useState(false);
  const [annotatingPhoto, setAnnotatingPhoto] = useState<WebPhotoDraft | null>(null);
  useEscapeClose(!saving && !annotatingPhoto, onClose);
  const projectId = draft.chantierId || (selectedProjectId !== 'all' ? selectedProjectId : data.chantiers[0]?.id ?? '');
  const project = data.chantiers.find(item => item.id === projectId) ?? null;
  const candidates = useMemo(() => data.reserves
    .filter(row => getChantierId(row) === projectId && canReviewReserve(row) && row.id !== editingId)
    .map(row => row.chantier_id ? row : { ...row, chantier_id: projectId }), [data.reserves, editingId, projectId]);
  const plans = data.sitePlans.filter(plan => getChantierId(plan) === projectId);
  const visits = data.visites.filter(visit => getChantierId(visit) === projectId);
  const keepPlan = mode === 'edit' && webPlanWriteScope(profile?.organization_id);
  const lots = data.lots.filter(lot => {
    const owner = lot.company_id ?? lot.companyId;
    if (keepPlan && owner && !data.companies.some(c => c.id === owner && draft.companies.includes(c.name))) return false;
    const lotProjectId = getChantierId(lot);
    return !lotProjectId || lotProjectId === projectId;
  });
  const selectedVisit = visits.find(visit => visit.id === draft.visiteId) ?? null;
  const visitLocations = getVisitLocations(selectedVisit);
  const visitScopedBuildingIds = new Set(visitLocations.map(location => location.buildingId ?? location.building_id).filter(Boolean));
  const visitScopedBuildingNames = new Set(visitLocations.map(location => location.buildingName ?? location.building_name).filter(Boolean));
  const buildings = projectBuildings(project);
  const buildingOptions = visitLocations.length
    ? buildings.filter(building => visitScopedBuildingIds.has(building.id) || visitScopedBuildingNames.has(building.name))
    : buildings;
  const selectedBuilding = buildingOptions.find(building =>
    (draft.buildingId && building.id === draft.buildingId) || sameName(building.name, draft.building)
  ) ?? null;
  const visitLocationForBuilding = visitLocations.find(location =>
    (selectedBuilding?.id && (location.buildingId === selectedBuilding.id || location.building_id === selectedBuilding.id)) ||
    sameName(location.buildingName ?? location.building_name, selectedBuilding?.name ?? draft.building)
  );
  const allowedLevelIds = new Set((visitLocationForBuilding?.levelIds ?? visitLocationForBuilding?.level_ids ?? []).filter(Boolean));
  const levelOptions = selectedBuilding?.levels
    ? selectedBuilding.levels.filter((level: any) => allowedLevelIds.size === 0 || allowedLevelIds.has(level.id))
    : [];
  const selectedLot = lots.find(lot => lot.id === draft.lotId) ?? null;
  const selectedPlan = plans.find(plan => plan.id === draft.planId) ?? null;
  const filteredPlans = plans.filter(plan => {
    const location = getPlanDisplayLocation(plan, project);
    if (visitLocations.length > 0 && location.building) {
      const inScope = (location.buildingId && visitScopedBuildingIds.has(location.buildingId)) || visitScopedBuildingNames.has(location.building);
      if (!inScope) return false;
    }
    if (keepPlan && plan.id === draft.planId) return true;
    if (!draft.building && !draft.level) return true;
    const matchesBuilding = !location.building || !draft.building
      ? true
      : location.buildingId && draft.buildingId
        ? location.buildingId === draft.buildingId
        : sameName(location.building, draft.building);
    const matchesLevel = !location.level || !draft.level
      ? true
      : location.levelId && draft.levelId
        ? location.levelId === draft.levelId
        : sameName(location.level, draft.level);
    return matchesBuilding && matchesLevel;
  });
  const previewId = mode === 'edit'
    ? draft.title ? 'Réserve existante' : 'Modification'
    : generateReserveId(data.reserves, data.lots, draft.lotId);
  const selectedCompanyCount = draft.companies.length;
  const hasCapturedPin = Boolean(draft.planId && draft.planX != null && draft.planY != null);

  function updateTitle(value: string) {
    setDraft(prev => {
      const shouldMirrorDescription = !prev.description.trim() || prev.description === prev.title;
      return { ...prev, title: value, description: shouldMirrorDescription ? value : prev.description };
    });
  }

  function reuseTitleAsDescription() {
    setDraft(prev => ({ ...prev, description: prev.title.trim() }));
  }

  function applyTemplate(item: { title: string; description: string }) {
    setDraft(prev => ({ ...prev, title: item.title, description: item.description }));
    setShowTemplates(false);
  }

  function addPhotoFiles(files: FileList | null) {
    const selectedFiles = Array.from(files ?? []).filter(file => file.type.startsWith('image/')).slice(0, Math.max(0, 6 - draft.photos.length));
    if (!selectedFiles.length) return;
    setDraft(prev => ({
      ...prev,
      photos: [
        ...prev.photos,
        ...selectedFiles.map(file => ({
          id: crypto.randomUUID(),
          uri: URL.createObjectURL(file),
          name: file.name,
          kind: 'defect' as const,
          file,
          annotations: [],
        })),
      ],
    }));
  }

  function removePhoto(photoId: string) {
    setDraft(prev => ({ ...prev, photos: prev.photos.filter(photo => photo.id !== photoId) }));
  }

  function togglePhotoKind(photoId: string) {
    setDraft(prev => ({
      ...prev,
      photos: prev.photos.map(photo =>
        photo.id === photoId
          ? { ...photo, kind: photo.kind === 'resolution' ? 'defect' : 'resolution' }
          : photo
      ),
    }));
  }

  function savePhotoAnnotations(photoId: string, annotations: WebPhotoAnnotation[]) {
    setDraft(prev => ({
      ...prev,
      photos: prev.photos.map(photo =>
        photo.id === photoId
          ? { ...photo, annotations: normalizePhotoAnnotations(annotations) }
          : photo
      ),
    }));
    setAnnotatingPhoto(null);
  }

  function applyBuilding(buildingId: string) {
    const building = buildingOptions.find(item => item.id === buildingId);
    setDraft(prev => ({
      ...prev,
      buildingId,
      building: building?.name ?? '',
      level: '',
      levelId: '',
      ...(keepPlan ? {} : {planId:'',planX:null,planY:null}),
    }));
  }

  function applyLevel(levelId: string) {
    const level = levelOptions.find((item: any) => item.id === levelId);
    setDraft(prev => ({
      ...prev,
      levelId,
      level: level?.name ?? '',
      ...(keepPlan ? {} : {planId:'',planX:null,planY:null}),
    }));
  }

  function applyPlan(planId: string) {
    const plan = plans.find(item => item.id === planId);
    const location = plan ? getPlanDisplayLocation(plan, project) : null;
    setDraft(prev => ({
      ...prev,
      planId,
      building: location?.building || prev.building,
      buildingId: location?.buildingId || prev.buildingId,
      level: location?.level || prev.level,
      levelId: location?.levelId || prev.levelId,
      planX: prev.planId === planId ? prev.planX : null,
      planY: prev.planId === planId ? prev.planY : null,
    }));
  }

  function applyVisit(visitId: string) {
    const visit = visits.find(item => item.id === visitId);
    if (!visit) {
      setDraft(prev => ({ ...prev, visiteId: '', deadline: '', planId: '', planX: null, planY: null }));
      return;
    }
    const visitCompanyNames = getVisitCompanyIds(visit)
      .map(companyId => data.companies.find(company => company.id === companyId)?.name)
      .filter((name): name is string => !!name);
    const locations = getVisitLocations(visit);
    const singleLocation = locations.length === 1 ? locations[0] : null;
    const buildingId = singleLocation?.buildingId ?? singleLocation?.building_id ?? '';
    const buildingName = singleLocation?.buildingName ?? singleLocation?.building_name ?? visit.building ?? '';
    const defaultPlanId = singleLocation?.defaultPlanId ?? singleLocation?.default_plan_id ?? getVisitDefaultPlanId(visit);
    const defaultPlan = plans.find(plan => plan.id === defaultPlanId);
    const defaultLocation = defaultPlan ? getPlanDisplayLocation(defaultPlan, project) : null;
    setDraft(prev => ({
      ...prev,
      visiteId: visit.id,
      deadline: getVisitReserveDeadline(visit) || prev.deadline,
      companies: visitCompanyNames.length ? visitCompanyNames : prev.companies,
      building: defaultLocation?.building || buildingName || (locations.length > 1 ? '' : visit.building || prev.building),
      buildingId: defaultLocation?.buildingId || buildingId || (locations.length > 1 ? '' : prev.buildingId),
      level: defaultLocation?.level || (locations.length > 1 ? '' : visit.level || prev.level),
      levelId: defaultLocation?.levelId || (locations.length > 1 ? '' : prev.levelId),
      zone: visit.zone ?? prev.zone,
      planId: defaultPlanId || prev.planId,
      planX: null,
      planY: null,
    }));
  }

  function applyLot(lotId: string) {
    const lot = lots.find(item => item.id === lotId);
    const companyId = lot?.company_id ?? lot?.companyId;
    const companyName = companyId ? data.companies.find(company => company.id === companyId)?.name : '';
    setDraft(prev => ({
      ...prev,
      lotId,
      companies: companyName && !keepPlan ? [companyName] : prev.companies,
    }));
  }

  function applyDeadlinePreset(days: number) {
    const date = new Date();
    date.setDate(date.getDate() + days);
    setDraft(prev => ({ ...prev, deadline: date.toISOString().slice(0, 10) }));
  }

  function applyPriority(value: string) {
    setDraft(prev => ({
      ...prev,
      priority: value,
      deadline: prev.deadline || suggestedDeadlineForPriority(value),
    }));
  }

  return (
    <div className={styles.modalBackdrop} role="dialog" aria-modal="true">
      <form className={`${styles.modalPanel} ${styles.reserveModalPanel}`} onSubmit={onSubmit}>
        <div className={styles.modalHeader}>
          <div>
            <p className={styles.eyebrow}>{mode === 'edit' ? 'Modification' : 'Création'}</p>
            <h2>{recoveryNotice ? 'Vérifier le brouillon' : mode === 'edit' ? 'Modifier la réserve' : 'Nouvelle réserve'}</h2>
            {recoveryNotice && <p role="status">{recoveryNotice}</p>}
            {draft.prefillSource && <p>{draft.prefillSource}</p>}
            <span>{project?.name ?? 'Chantier'} · {previewId}</span>
          </div>
          <button type="button" onClick={onClose}>Fermer</button>
        </div>
        <div className={styles.reserveModalBody}>
          <section className={styles.reserveFormSection}>
            <div className={styles.reserveFormSectionHeader}>
              <div>
                <strong>Constat</strong>
                <span>Titre, description et type de saisie.</span>
              </div>
              <div className={styles.segmented}>
                {[
                  ['reserve', 'Réserve'],
                  ['observation', 'Observation'],
                ].map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    className={draft.kind === value ? styles.segmentedActive : ''}
                    onClick={() => setDraft(prev => ({ ...prev, kind: value as ReserveDraft['kind'] }))}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            {assistance?.canCreate && !saving && (
              <PageActions paired>
                <PageAction task="dictate" projectId={projectId} context={{ scopeKey, current }}
                  label={{ fr: 'Dicter', en: 'Dictate', es: 'Dictar' }[assistance.lang]} />
                {(existingPhoto || draft.photos.length < 6) && (
                  <PageAction task="photo" projectId={projectId}
                    label={{ fr: 'Analyser la photo', en: 'Analyze photo', es: 'Analizar foto' }[assistance.lang]}
                    context={{ current,
                    scopeKey: existingPhoto ? scopeKey + ':' + existingPhoto.id : scopeKey,
                    file: existingPhoto?.file, photoRef: existingPhoto?.file ? undefined : existingPhoto?.uri,
                    label: existingPhoto?.name }} />
                )}
              </PageActions>
            )}
            {reviewNotice && assistance && <p role="status" data-bt-i18n-skip="true">
              {{ fr: 'Certaines propositions ne correspondent pas au chantier ou à la fiche. Vérifiez les champs avant d’enregistrer.',
                en: 'Some suggestions did not match this site or form. Check the fields before saving.',
                es: 'Algunas sugerencias no coinciden con la obra o la ficha. Revisa los campos antes de guardar.' }[assistance.lang]}
            </p>}
            <div className={styles.reserveModalGrid}>
              <label className={styles.formWide}>
                Titre *
                <input value={draft.title} onChange={event => updateTitle(event.target.value)} placeholder="Ex: Finition mur à reprendre" required />
                <TextAssistControls
                  value={draft.title}
                  onChange={value => updateTitle(value)}
                  context="reserve title"
                />
              </label>
              {assistance && draft.kind === 'reserve' && draft.title.trim() && !saving && (
                <div className={`${styles.formWide} ${actionStyles.hint}`}>
                  <DuplicateHint lang={assistance.lang} rows={candidates} projectId={projectId}
                    excludeId={editingId} title={draft.title} location={draft.zone} building={draft.building}
                    level={draft.level} lotId={draft.lotId}
                    onInspect={(_, question, matches) => assistance.open('duplicates', {
                      matches, matchText: question, question, scopeKey: JSON.stringify([scopeKey, question, matches]),
                    }, projectId)} />
                </div>
              )}
              <label className={styles.formWide}>
                <span className={styles.reserveLabelRow}>
                  Description
                  {draft.title.trim() && draft.description.trim() !== draft.title.trim() ? (
                    <button type="button" onClick={reuseTitleAsDescription}>Copier le titre</button>
                  ) : null}
                </span>
                <textarea value={draft.description} onChange={event => setDraft(prev => ({ ...prev, description: event.target.value }))} rows={4} />
                <TextAssistControls
                  value={draft.description}
                  onChange={value => setDraft(prev => ({ ...prev, description: value }))}
                  context="reserve description"
                />
              </label>
            </div>
            <div className={styles.reserveTemplateBox}>
              <button type="button" className={styles.reserveTemplateHeader} onClick={() => setShowTemplates(open => !open)}>
                <span>Templates rapides</span>
                <strong>{RESERVE_TEMPLATE_GROUPS.reduce((sum, group) => sum + group.items.length, 0)}</strong>
              </button>
              {showTemplates ? (
                <div className={styles.reserveTemplateGrid}>
                  {RESERVE_TEMPLATE_GROUPS.map(group => (
                    <div key={group.category} className={styles.reserveTemplateGroup}>
                      <strong>{group.category}</strong>
                      {group.items.map(item => (
                        <button key={`${group.category}-${item.title}`} type="button" onClick={() => applyTemplate(item)}>
                          <span>{item.title}</span>
                          <small>{item.description}</small>
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              ) : (
                <small>Choisissez un modèle pour pré-remplir le titre et la description.</small>
              )}
            </div>
            <div className={styles.reservePhotoBox}>
              <div className={styles.reservePhotoHeader}>
                <div>
                  <strong>Photos ({draft.photos.length}/6)</strong>
                  <span>Ajoutez des photos de constat ou de levée.</span>
                </div>
                <label>
                  Ajouter
                  <input type="file" accept="image/*" capture="environment" multiple onChange={event => addPhotoFiles(event.target.files)} />
                </label>
              </div>
              {draft.photos.length ? (
                <div className={styles.reservePhotoGrid}>
                  {draft.photos.map(photo => (
                    <div key={photo.id} className={styles.reservePhotoItem}>
                      <button
                        type="button"
                        className={styles.reservePhotoPreviewButton}
                        disabled={!!photoTarget && !photo.file}
                        onClick={() => setAnnotatingPhoto(photo)}
                      >
                        <PrivatePhotoFrame target={photo.file ? null : photoTarget} photo={photo} compact fit="cover" />
                      </button>
                      <div className={styles.reservePhotoActions}>
                        {!saving && (photo.file || (!photoTarget && isRegistryBackedRef(photo.uri))) && (
                          <PageAction task="photo" compact projectId={projectId}
                            context={{ current, scopeKey: scopeKey + ':' + photo.id,
                              file: photo.file, photoRef: photo.file ? undefined : photo.uri, label: photo.name }} />
                        )}
                        {(!photoTarget || photo.file) && <button type="button" onClick={() => setAnnotatingPhoto(photo)}>Annoter</button>}
                        <button type="button" onClick={() => togglePhotoKind(photo.id)}>
                          {photo.kind === 'resolution' ? 'Levée' : 'Constat'}
                        </button>
                        <button type="button" onClick={() => removePhoto(photo.id)}>Retirer</button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : null}
            </div>
          </section>

          <section className={styles.reserveFormSection}>
            <div className={styles.reserveFormSectionHeader}>
              <div>
                <strong>Contexte chantier</strong>
                <span>La visite peut limiter les bâtiments et reprendre l’échéance.</span>
              </div>
            </div>
            <div className={styles.reserveModalGrid}>
              <label>
                Chantier
                <select value={projectId} onChange={event => setDraft(prev => ({ ...prev, chantierId: event.target.value, building: '', buildingId: '', level: '', levelId: '', planId: '', planX: null, planY: null, visiteId: '' }))}>
                  {data.chantiers.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </label>
              <label>
                Visite associée
                <select value={draft.visiteId} onChange={event => applyVisit(event.target.value)}>
                  <option value="">Aucune visite</option>
                  {visits.map(visit => <option key={visit.id} value={visit.id}>{visit.title}</option>)}
                </select>
              </label>
              {visitLocations.length > 0 ? (
                <div className={styles.formWide}>
                  <div className={styles.reserveNotice}>
                    <strong>Périmètre de visite</strong>
                    <span>{visitLocations.length} bâtiment{visitLocations.length > 1 ? 's' : ''} autorisé{visitLocations.length > 1 ? 's' : ''}. Les autres bâtiments sont masqués, comme sur mobile.</span>
                  </div>
                </div>
              ) : null}
            </div>
          </section>

          <section className={styles.reserveFormSection}>
            <div className={styles.reserveFormSectionHeader}>
              <div>
                <strong>Localisation et plan</strong>
                <span>Le plan est filtré selon le bâtiment et le niveau sélectionnés.</span>
              </div>
            </div>
            <div className={styles.reserveModalGrid}>
              {buildingOptions.length ? (
                <label>
                  Bâtiment *
                  <select value={draft.buildingId || selectedBuilding?.id || ''} onChange={event => applyBuilding(event.target.value)}>
                    <option value="">Sélectionner...</option>
                    {buildingOptions.map(building => <option key={building.id} value={building.id}>{building.name}</option>)}
                  </select>
                </label>
              ) : (
                <label>
                  Bâtiment *
                  <input value={draft.building} onChange={event => setDraft(prev => ({ ...prev, building: event.target.value, buildingId: '' }))} />
                </label>
              )}
              {levelOptions.length ? (
                <label>
                  Niveau *
                  <select value={draft.levelId || ''} onChange={event => applyLevel(event.target.value)}>
                    <option value="">Sélectionner...</option>
                    {levelOptions.map((level: any) => <option key={level.id} value={level.id}>{level.name}</option>)}
                  </select>
                </label>
              ) : (
                <label>
                  Niveau *
                  <input value={draft.level} onChange={event => setDraft(prev => ({ ...prev, level: event.target.value, levelId: '' }))} />
                </label>
              )}
              <label>
                Zone
                <input value={draft.zone} onChange={event => setDraft(prev => ({ ...prev, zone: event.target.value }))} placeholder="Ex: couloir, local, façade..." />
              </label>
              <label>
                Plan associé
                <select value={draft.planId} onChange={event => applyPlan(event.target.value)}>
                  <option value="">Aucun plan</option>
                  {filteredPlans.map(plan => {
                    const location = getPlanDisplayLocation(plan, project);
                    return (
                      <option key={plan.id} value={plan.id}>
                        {plan.name}{location.building ? ` · ${location.building}${location.level ? ` / ${location.level}` : ''}` : ''}
                      </option>
                    );
                  })}
                </select>
              </label>
              {draft.planId && hasCapturedPin ? (
                <div className={`${styles.formWide} ${styles.reservePinCaptured}`}>
                  <div>
                    <strong>{mode === 'edit' ? 'Position actuelle sur le plan' : 'Épingle capturée sur le plan'}</strong>
                    <small>
                      {mode === 'edit'
                        ? 'Cette réserve est déjà localisée sur ce plan. Retirer supprimera l’épingle lors de l’enregistrement.'
                        : `La réserve sera créée directement à cette position${draft.planX != null && draft.planY != null ? ` (${planPercent(draft.planX)} %, ${planPercent(draft.planY)} %).` : '.'}`}
                    </small>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDraft(prev => ({
                      ...prev,
                      planX: null,
                      planY: null,
                    }))}
                  >
                    Retirer
                  </button>
                </div>
              ) : draft.planId ? (
                <div className={`${styles.formWide} ${styles.reservePinFollowUp}`}>
                  <span>
                    <strong>Plan associé sans épingle</strong>
                    <small>
                      {mode === 'edit'
                        ? 'Cette réserve restera associée au plan, sans position précise. Sur web, un clic sur le PDF crée une nouvelle réserve épinglée.'
                        : 'Pour créer une réserve déjà localisée, utilisez la page Plans et cliquez directement sur le PDF.'}
                    </small>
                  </span>
                </div>
              ) : (
                <div className={styles.formWide}>
                  <div className={styles.reserveNoticeWarning}>
                    {mode === 'edit'
                      ? 'Sans plan associé, cette réserve ne sera plus localisée sur un plan.'
                      : 'Sans plan associé, la réserve sera créée hors plan.'}
                  </div>
                </div>
              )}
            </div>
          </section>

          <section className={styles.reserveFormSection}>
            <div className={styles.reserveFormSectionHeader}>
              <div>
                <strong>Responsables et suivi</strong>
                <span>Entreprise, lot, priorité et délai cible.</span>
              </div>
              <span className={styles.reserveCountPill}>{selectedCompanyCount} sélectionnée{selectedCompanyCount > 1 ? 's' : ''}</span>
            </div>
            <div className={styles.reserveModalGrid}>
              <label>
                Lot
                <select value={draft.lotId} onChange={event => applyLot(event.target.value)}>
                  <option value="">Aucun lot</option>
                  {lots.map(lot => <option key={lot.id} value={lot.id}>{lot.code ? `${lot.code} · ${lot.name}` : lot.name}</option>)}
                </select>
              </label>
              <label>
                Échéance
                <input type="date" value={draft.deadline} onChange={event => setDraft(prev => ({ ...prev, deadline: event.target.value }))} />
              </label>
              <div className={styles.formWide}>
                <span className={styles.fieldLabel}>Priorité</span>
                <div className={styles.chipGrid}>
                  {Object.entries(PRIORITY_LABELS).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      className={draft.priority === value ? styles.chipActive : styles.chip}
                      onClick={() => applyPriority(value)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className={styles.formWide}>
                <span className={styles.fieldLabel}>Délai rapide</span>
                <div className={styles.chipGrid}>
                  {[7, 15, 30, 60].map(days => (
                    <button key={days} type="button" className={styles.chip} onClick={() => applyDeadlinePreset(days)}>
                      {days} j
                    </button>
                  ))}
                </div>
              </div>
              {mode === 'edit' ? (
                <label>
                  Statut
                  <select value={draft.status} onChange={event => setDraft(prev => ({ ...prev, status: event.target.value }))}>
                    {STATUS_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                  </select>
                </label>
              ) : null}
              <div className={styles.formWide}>
                <span className={styles.fieldLabel}>Entreprises responsables *</span>
                <div className={styles.reserveCompanyGrid}>
                  {data.companies.map(company => (
                    <button
                      key={company.id}
                      type="button"
                      className={draft.companies.includes(company.name) ? styles.reserveCompanyChipActive : styles.reserveCompanyChip}
                      onClick={() => onToggleCompany(company.name)}
                    >
                      <span style={{ background: company.color ?? '#94a3b8' }} />
                      <strong>{company.short_name ?? company.shortName ?? company.name}</strong>
                      <small>{company.name}</small>
                    </button>
                  ))}
                </div>
                {!data.companies.length ? <p className={styles.empty}>Aucune entreprise configurée.</p> : null}
              </div>
            </div>
          </section>
        </div>
        <div className={styles.modalActions}>
          <button type="button" onClick={onClose}>Annuler</button>
          <button type="submit" disabled={saving}>{saving ? 'Enregistrement...' : mode === 'edit' ? 'Enregistrer' : 'Créer'}</button>
        </div>
        {annotatingPhoto && (!photoTarget || annotatingPhoto.file) ? (
          <PhotoAnnotatorModal
            photo={annotatingPhoto}
            onClose={() => setAnnotatingPhoto(null)}
            onSave={annotations => savePhotoAnnotations(annotatingPhoto.id, annotations)}
          />
        ) : null}
      </form>
    </div>
  );
}

function VisitModal({ draft, setDraft, data, selectedProjectId, saving, currentUserId, onClose, onSubmit, onToggleCompany }: {
  draft: VisitDraft;
  setDraft: React.Dispatch<React.SetStateAction<VisitDraft>>;
  data: WebState;
  selectedProjectId: string;
  saving: boolean;
  currentUserId?: string;
  onClose: () => void;
  onSubmit: (event: React.FormEvent) => void;
  onToggleCompany: (companyId: string) => void;
}) {
  const { lang } = useWebI18n();
  const visitTitleId = useId();
  useEscapeClose(!saving, onClose);
  const [buildingQuery, setBuildingQuery] = useState('');
  const [newChecklistLabel, setNewChecklistLabel] = useState('');
  const [participantSearch, setParticipantSearch] = useState('');
  const [participantName, setParticipantName] = useState('');
  const [participantRole, setParticipantRole] = useState('');
  const [participantCompanyId, setParticipantCompanyId] = useState('');
  const [participantCompanyFree, setParticipantCompanyFree] = useState('');
  const [newTag, setNewTag] = useState('');
  const projectId = draft.chantierId || (selectedProjectId !== 'all' ? selectedProjectId : data.chantiers[0]?.id ?? '');
  const project = data.chantiers.find(item => item.id === projectId);
  const buildings = projectBuildings(project);
  const plans = data.sitePlans.filter(plan => getChantierId(plan) === projectId);
  const hasBuildingHierarchy = buildings.length > 0;
  const selectedBuildingIds = new Set(draft.visitedLocations.map(location => location.buildingId).filter(Boolean));
  const filteredBuildings = buildings.filter((building: any) => {
    const q = normalizeSearchText(buildingQuery);
    if (!q) return true;
    return normalizeSearchText(building.name).includes(q) ||
      (building.levels ?? []).some((level: any) => normalizeSearchText(level.name).includes(q));
  });
  const selectedLocations = draft.visitedLocations.slice(0, 8);
  const hiddenSelectedCount = Math.max(0, draft.visitedLocations.length - selectedLocations.length);
  const companyById = new Map(data.companies.map(company => [company.id, company]));
  const selectedCompanyCount = draft.companyIds.length;
  const checklistDone = draft.checklistItems.filter(item => item.checked).length;
  const suggestedTitle = autoVisitTitle(draft.visitType, draft.date || todayISO(), lang);
  const canUseSuggestedTitle = draft.title.trim() !== suggestedTitle;
  const existingUserParticipants = useMemo(() => {
    const query = normalizeSearchText(participantSearch);
    return data.profiles
      .filter(profile => profile.id !== currentUserId)
      .filter(profile => {
        if (project?.organization_id && profile.organization_id && profile.organization_id !== project.organization_id) return false;
        const label = profile.name || profile.email || 'Utilisateur';
        const exists = draft.participants.some(participant => {
          if (participant.profileId && participant.profileId === profile.id) return true;
          if (participant.email && profile.email && participant.email.toLowerCase() === profile.email.toLowerCase()) return true;
          return normalizeSearchText(participant.name) === normalizeSearchText(label);
        });
        if (exists) return false;
        if (!query) return true;
        const companyName = profile.company_id ? companyById.get(profile.company_id)?.name : '';
        return normalizeSearchText([label, profile.email, ROLE_LABELS[String(profile.role)] ?? profile.role_label ?? profile.role, companyName].join(' ')).includes(query);
      })
      .sort((a, b) => String(a.name || a.email || '').localeCompare(String(b.name || b.email || ''), 'fr'));
  }, [companyById, currentUserId, data.profiles, draft.participants, participantSearch, project?.organization_id]);
  const visibleUserParticipants = existingUserParticipants.slice(0, 12);

  function updateProject(nextProjectId: string) {
    setDraft(prev => ({
      ...prev,
      chantierId: nextProjectId,
      building: '',
      level: '',
      zone: '',
      defaultPlanId: '',
      visitedLocations: [],
    }));
  }

  function updateVisitType(type: VisitDraft['visitType']) {
    setDraft(prev => {
      const previousAutoTitle = autoVisitTitle(prev.visitType, prev.date || todayISO(), lang);
      const shouldRefreshTitle = !prev.title.trim() || prev.title.trim() === previousAutoTitle;
      return {
        ...prev,
        visitType: type,
        title: shouldRefreshTitle ? autoVisitTitle(type, prev.date || todayISO(), lang) : prev.title,
        checklistItems: makeVisitChecklist(type, lang),
      };
    });
  }

  function updateVisitDate(date: string) {
    setDraft(prev => {
      const previousAutoTitle = autoVisitTitle(prev.visitType, prev.date || todayISO(), lang);
      const shouldRefreshTitle = !prev.title.trim() || prev.title.trim() === previousAutoTitle;
      return {
        ...prev,
        date,
        title: shouldRefreshTitle ? autoVisitTitle(prev.visitType, date || todayISO(), lang) : prev.title,
      };
    });
  }

  function plansForBuilding(building: any) {
    return plans.filter(plan =>
      getPlanBuildingId(plan) === building.id ||
      (!getPlanBuildingId(plan) && getPlanBuildingName(plan) === building.name)
    );
  }

  function toggleVisitedBuilding(building: any) {
    setDraft(prev => {
      const exists = prev.visitedLocations.some(location => location.buildingId === building.id);
      return {
        ...prev,
        visitedLocations: exists
          ? prev.visitedLocations.filter(location => location.buildingId !== building.id)
          : [...prev.visitedLocations, { buildingId: building.id, buildingName: building.name }],
      };
    });
  }

  function selectVisibleBuildings() {
    const source = buildingQuery.trim() ? filteredBuildings : buildings;
    setDraft(prev => {
      const existing = new Set(prev.visitedLocations.map(location => location.buildingId).filter(Boolean));
      const additions = source
        .filter((building: any) => !existing.has(building.id))
        .map((building: any) => ({ buildingId: building.id, buildingName: building.name }));
      return { ...prev, visitedLocations: [...prev.visitedLocations, ...additions] };
    });
  }

  function removeVisitedBuilding(buildingId?: string, buildingName?: string) {
    setDraft(prev => ({
      ...prev,
      visitedLocations: prev.visitedLocations.filter(location =>
        buildingId ? location.buildingId !== buildingId : location.buildingName !== buildingName
      ),
    }));
  }

  function updateLocationPlan(buildingId: string, planId: string) {
    setDraft(prev => ({
      ...prev,
      visitedLocations: prev.visitedLocations.map(location =>
        location.buildingId === buildingId
          ? { ...location, defaultPlanId: planId || undefined }
          : location
      ),
    }));
  }

  function addChecklistItem() {
    const label = newChecklistLabel.trim();
    if (!label) return;
    setDraft(prev => ({
      ...prev,
      checklistItems: [...prev.checklistItems, { id: crypto.randomUUID(), label, checked: false }],
    }));
    setNewChecklistLabel('');
  }

  function addParticipant() {
    const name = participantName.trim();
    if (!name) return;
    const company = participantCompanyId ? companyById.get(participantCompanyId) : null;
    const freeCompany = participantCompanyFree.trim();
    setDraft(prev => {
      if (prev.participants.some(participant => normalizeSearchText(participant.name) === normalizeSearchText(name))) return prev;
      return {
        ...prev,
        participants: [
          ...prev.participants,
          {
            id: crypto.randomUUID(),
            name,
            role: participantRole.trim() || undefined,
            companyId: participantCompanyId || undefined,
            company: company?.name ?? (freeCompany || undefined),
          },
        ],
      };
    });
    setParticipantName('');
    setParticipantRole('');
    setParticipantCompanyId('');
    setParticipantCompanyFree('');
  }

  function setCoverPhoto(file: File | null) {
    if (!file || !file.type.startsWith('image/')) return;
    setDraft(prev => ({
      ...prev,
      coverPhoto: {
        id: crypto.randomUUID(),
        uri: URL.createObjectURL(file),
        name: file.name,
        kind: 'defect',
        file,
      },
    }));
  }

  function addUserParticipant(profile: Profile) {
    const label = profile.name || profile.email || 'Utilisateur';
    const role = ROLE_LABELS[String(profile.role)] ?? profile.role_label ?? profile.role;
    const company = profile.company_id ? companyById.get(profile.company_id) : null;
    setDraft(prev => {
      const exists = prev.participants.some(participant => {
        if (participant.profileId && participant.profileId === profile.id) return true;
        if (participant.email && profile.email && participant.email.toLowerCase() === profile.email.toLowerCase()) return true;
        return normalizeSearchText(participant.name) === normalizeSearchText(label);
      });
      if (exists) return prev;
      return {
        ...prev,
        participants: [
          ...prev.participants,
          {
            id: `profile-${profile.id}`,
            profileId: profile.id,
            name: label,
            email: profile.email || undefined,
            role: role || undefined,
            companyId: profile.company_id || undefined,
            company: company?.name,
          },
        ],
      };
    });
    setParticipantSearch('');
  }

  function addTag() {
    const tag = newTag.trim();
    if (!tag || draft.tags.includes(tag)) return;
    setDraft(prev => ({ ...prev, tags: [...prev.tags, tag] }));
    setNewTag('');
  }

  return (
    <div className={styles.modalBackdrop} role="dialog" aria-modal="true">
      <form className={`${styles.modalPanel} ${styles.reserveModalPanel}`} onSubmit={onSubmit}>
        <div className={styles.modalHeader}>
          <div>
            <p className={styles.eyebrow}>Visite chantier</p>
            <h2>Nouvelle visite</h2>
            <span>Préparez le périmètre, les entreprises et le modèle de contrôle comme sur mobile.</span>
          </div>
          <button type="button" onClick={onClose}>Fermer</button>
        </div>
        <div className={styles.reserveModalBody}>
          <section className={styles.reserveFormSection}>
            <div className={styles.reserveFormSectionHeader}>
              <div>
                <strong>Type de visite</strong>
                <span>Le type charge automatiquement un modèle de checklist adapté.</span>
              </div>
            </div>
            <div className={styles.visitTypeGrid}>
              {VISIT_TYPE_OPTIONS.map(option => {
                const active = draft.visitType === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    className={active ? styles.visitTypeCardActive : styles.visitTypeCard}
                    style={active ? { borderColor: option.color, background: `${option.color}15`, color: option.color } : undefined}
                    onClick={() => updateVisitType(option.value)}
                  >
                    <span>{option.icon}</span>
                    <strong>{option.label}</strong>
                  </button>
                );
              })}
            </div>
          </section>

          <section className={styles.reserveFormSection}>
            <div className={styles.reserveFormSectionHeader}>
              <div>
                <strong>Informations générales</strong>
                <span>Titre, conducteur, date et statut initial de la visite.</span>
              </div>
            </div>
            <div className={styles.reserveModalGrid}>
              <label>
                Chantier
                <select value={projectId} onChange={event => updateProject(event.target.value)}>
                  {data.chantiers.map(project => <option key={project.id} value={project.id}>{project.name}</option>)}
                </select>
              </label>
              <label>
                Conducteur
                <input value={draft.conducteur} onChange={event => setDraft(prev => ({ ...prev, conducteur: event.target.value }))} />
              </label>
              <div className={styles.formWide}>
                <span className={styles.reserveLabelRow}>
                  <label htmlFor={visitTitleId}>Titre de la visite *</label>
                  {canUseSuggestedTitle ? (
                    <button type="button" onClick={() => setDraft(prev => ({ ...prev, title: suggestedTitle }))}>Utiliser la suggestion</button>
                  ) : null}
                </span>
                <input id={visitTitleId} value={draft.title} onChange={event => setDraft(prev => ({ ...prev, title: event.target.value }))} placeholder={suggestedTitle} required />
              <TextAssistControls compact label="titre de la visite" value={draft.title} onChange={title => setDraft(current => ({ ...current, title }))} context="description" disabled={saving} /></div>
              <label>
                Date
                <input type="date" value={draft.date} onChange={event => updateVisitDate(event.target.value)} />
              </label>
              <label>
                Statut initial
                <select value={draft.status} onChange={event => setDraft(prev => ({ ...prev, status: event.target.value as VisitDraft['status'] }))}>
                  {Object.entries(VISIT_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label>
                Début
                <input type="time" value={draft.startTime} onChange={event => setDraft(prev => ({ ...prev, startTime: event.target.value }))} />
              </label>
              <label>
                Fin
                <input type="time" value={draft.endTime} onChange={event => setDraft(prev => ({ ...prev, endTime: event.target.value }))} />
              </label>
              <div className={styles.formWide}>
                <div className={styles.visitCoverBox}>
                  <div>
                    <strong>Photo de couverture</strong>
                    <span>Optionnelle, visible dans le compte rendu de visite.</span>
                  </div>
                  {draft.coverPhoto ? (
                    <div className={styles.visitCoverPreview}>
                      <PrivateMediaImage source={draft.coverPhoto.uri} alt="Photo de couverture" immediate />
                      <button type="button" onClick={() => setDraft(prev => ({ ...prev, coverPhoto: null }))}>Retirer</button>
                    </div>
                  ) : null}
                  <label>
                    Ajouter une photo
                    <input type="file" accept="image/*" capture="environment" onChange={event => setCoverPhoto(event.target.files?.[0] ?? null)} />
                  </label>
                </div>
              </div>
            </div>
          </section>

          <section className={styles.reserveFormSection}>
            <div className={styles.reserveFormSectionHeader}>
              <div>
                <strong>Périmètre de visite</strong>
                <span>Les réserves créées depuis cette visite seront limitées aux bâtiments sélectionnés.</span>
              </div>
              {hasBuildingHierarchy ? <span className={styles.reserveCountPill}>{draft.visitedLocations.length} / {buildings.length}</span> : null}
            </div>
            {hasBuildingHierarchy ? (
              <>
                <div className={styles.visitBuildingToolbar}>
                  <div className={styles.visitSearch}>
                    <span>⌕</span>
                    <input value={buildingQuery} onChange={event => setBuildingQuery(event.target.value)} placeholder="Rechercher bâtiment ou niveau..." />
                  </div>
                  <button type="button" onClick={selectVisibleBuildings}>
                    {buildingQuery.trim() ? 'Sélectionner les résultats' : 'Tout sélectionner'}
                  </button>
                  <button type="button" onClick={() => setDraft(prev => ({ ...prev, visitedLocations: [] }))} disabled={!draft.visitedLocations.length}>
                    Effacer
                  </button>
                </div>
                {draft.visitedLocations.length ? (
                  <div className={styles.visitSelectedLocations}>
                    {selectedLocations.map(location => (
                      <button
                        key={location.buildingId ?? location.buildingName}
                        type="button"
                        onClick={() => removeVisitedBuilding(location.buildingId, location.buildingName)}
                      >
                        {location.buildingName} ×
                      </button>
                    ))}
                    {hiddenSelectedCount ? <span>+{hiddenSelectedCount}</span> : null}
                  </div>
                ) : null}
                <div className={styles.visitBuildingGrid}>
                  {filteredBuildings.map((building: any) => {
                    const active = selectedBuildingIds.has(building.id);
                    return (
                      <button
                        key={building.id}
                        type="button"
                        className={active ? styles.visitBuildingCardActive : styles.visitBuildingCard}
                        onClick={() => toggleVisitedBuilding(building)}
                      >
                        <span className={styles.visitBuildingIcon}>{active ? '✓' : '▦'}</span>
                        <strong>{building.name}</strong>
                        <small>{(building.levels ?? []).length} niveaux</small>
                      </button>
                    );
                  })}
                  {!filteredBuildings.length ? <p className={styles.empty}>Aucun bâtiment trouvé.</p> : null}
                </div>
                {draft.visitedLocations.length ? (
                  <div className={styles.visitLocationPreview}>
                    {draft.visitedLocations.map(location => {
                      const building = buildings.find((item: any) => item.id === location.buildingId || item.name === location.buildingName);
                      const buildingPlans = building ? plansForBuilding(building) : [];
                      return (
                        <div key={location.buildingId ?? location.buildingName} className={styles.visitSelectedLocationCard}>
                          <div>
                            <strong>{location.buildingName}</strong>
                            <small>{buildingPlans.length} plan{buildingPlans.length > 1 ? 's' : ''} disponible{buildingPlans.length > 1 ? 's' : ''}</small>
                          </div>
                          <select
                            value={location.defaultPlanId ?? ''}
                            onChange={event => location.buildingId && updateLocationPlan(location.buildingId, event.target.value)}
                            className={styles.visitPlanSelect}
                          >
                            <option value="">Aucun plan par défaut</option>
                            {buildingPlans.map(plan => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
                          </select>
                        </div>
                      );
                    })}
                  </div>
                ) : null}
              </>
            ) : (
              <div className={styles.reserveModalGrid}>
                <label>
                  Bâtiment
                  <input value={draft.building} onChange={event => setDraft(prev => ({ ...prev, building: event.target.value }))} />
                </label>
                <label>
                  Niveau
                  <input value={draft.level} onChange={event => setDraft(prev => ({ ...prev, level: event.target.value }))} />
                </label>
                <label>
                  Zone
                  <input value={draft.zone} onChange={event => setDraft(prev => ({ ...prev, zone: event.target.value }))} />
                </label>
                <label>
                  Plan de référence
                  <select value={draft.defaultPlanId} onChange={event => setDraft(prev => ({ ...prev, defaultPlanId: event.target.value }))}>
                    <option value="">Aucun plan</option>
                    {plans.map(plan => <option key={plan.id} value={plan.id}>{plan.name}</option>)}
                  </select>
                </label>
              </div>
            )}
          </section>

          <section className={styles.reserveFormSection}>
            <div className={styles.reserveFormSectionHeader}>
              <div>
                <strong>Entreprises concernées</strong>
                <span>Entreprises inspectées pendant cette visite.</span>
              </div>
              <span className={styles.reserveCountPill}>{selectedCompanyCount} sélectionnée{selectedCompanyCount > 1 ? 's' : ''}</span>
            </div>
            <div className={styles.reserveCompanyGrid}>
              {data.companies.map(company => (
                <button
                  key={company.id}
                  type="button"
                  className={draft.companyIds.includes(company.id) ? styles.reserveCompanyChipActive : styles.reserveCompanyChip}
                  onClick={() => onToggleCompany(company.id)}
                >
                  <span style={{ background: company.color ?? '#94a3b8' }} />
                  <strong>{company.short_name ?? company.shortName ?? company.name}</strong>
                  <small>{company.name}</small>
                </button>
              ))}
            </div>
            {!data.companies.length ? <p className={styles.empty}>Aucune entreprise configurée.</p> : null}
          </section>

          <section className={styles.reserveFormSection}>
            <div className={styles.reserveFormSectionHeader}>
              <div>
                <strong>Checklist de contrôle</strong>
                <span>{draft.checklistItems.length ? `${checklistDone}/${draft.checklistItems.length} points validés.` : 'Choisissez un type ou ajoutez vos propres points.'}</span>
              </div>
              <button type="button" className={styles.secondaryBtn} onClick={() => setDraft(prev => ({ ...prev, checklistItems: makeVisitChecklist(prev.visitType, lang) }))}>
                Recharger le modèle
              </button>
            </div>
            <div className={styles.visitChecklistList}>
              {draft.checklistItems.map(item => (
                <div key={item.id} className={styles.visitChecklistRow}>
                  <button
                    type="button"
                    className={item.checked ? styles.visitCheckboxChecked : styles.visitCheckbox}
                    onClick={() => setDraft(prev => ({ ...prev, checklistItems: prev.checklistItems.map(row => row.id === item.id ? { ...row, checked: !row.checked } : row) }))}
                  >
                    {item.checked ? '✓' : ''}
                  </button>
                  <input
                    value={item.label}
                    onChange={event => setDraft(prev => ({ ...prev, checklistItems: prev.checklistItems.map(row => row.id === item.id ? { ...row, label: event.target.value } : row) }))}
                  />
                  <button
                    type="button"
                    onClick={() => setDraft(prev => ({ ...prev, checklistItems: prev.checklistItems.filter(row => row.id !== item.id) }))}
                    aria-label="Retirer ce point"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
            <div className={styles.visitInlineAdd}>
              <input
                value={newChecklistLabel}
                onChange={event => setNewChecklistLabel(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    addChecklistItem();
                  }
                }}
                placeholder="Ajouter un point de contrôle..."
              />
              <button type="button" onClick={addChecklistItem} disabled={!newChecklistLabel.trim()}>Ajouter</button>
            </div>
          </section>

          <section className={styles.reserveFormSection}>
            <div className={styles.reserveFormSectionHeader}>
              <div>
                <strong>Délai de levée des réserves</strong>
                <span>Date limite appliquée par défaut aux réserves créées depuis cette visite.</span>
              </div>
            </div>
            <div className={styles.visitDeadlineRow}>
              {VISIT_DEADLINE_SUGGESTIONS.map(suggestion => {
                const value = addDaysISO(todayISO(), suggestion.days);
                return (
                  <button
                    key={suggestion.days}
                    type="button"
                    className={draft.reserveDeadlineDate === value ? styles.chipActive : styles.chip}
                    onClick={() => setDraft(prev => ({ ...prev, reserveDeadlineDate: value }))}
                  >
                    {suggestion.label}
                  </button>
                );
              })}
              <input type="date" value={draft.reserveDeadlineDate} onChange={event => setDraft(prev => ({ ...prev, reserveDeadlineDate: event.target.value }))} />
            </div>
          </section>

          <section className={styles.reserveFormSection}>
            <div className={styles.reserveFormSectionHeader}>
              <div>
                <strong>Participants, notes et diffusion</strong>
                <span>Sélectionnez les utilisateurs BuildTrack présents, puis ajoutez des invités externes si besoin.</span>
              </div>
            </div>
            {draft.participants.length ? (
              <div className={styles.visitParticipantList}>
                {draft.participants.map(participant => (
                  <div key={participant.id} className={styles.visitParticipantRow}>
                    <span className={styles.visitParticipantAvatar}>{initials(participant.name)}</span>
                    <div>
                      <strong>{participant.name}</strong>
                      <span>{[participant.role, participant.company].filter(Boolean).join(' · ') || 'Participant'}</span>
                    </div>
                    <button type="button" onClick={() => setDraft(prev => ({ ...prev, participants: prev.participants.filter(item => item.id !== participant.id) }))}>×</button>
                  </div>
                ))}
              </div>
            ) : null}
            <div className={styles.visitTeamPicker}>
              <div className={styles.visitTeamPickerHeader}>
                <div>
                  <strong>Utilisateurs de l’équipe</strong>
                  <span>Ajout rapide depuis les comptes existants du chantier.</span>
                </div>
                <span>{existingUserParticipants.length} disponible{existingUserParticipants.length > 1 ? 's' : ''}</span>
              </div>
              <input
                className={styles.visitTeamSearch}
                value={participantSearch}
                onChange={event => setParticipantSearch(event.target.value)}
                placeholder="Rechercher un utilisateur, rôle ou entreprise..."
              />
              <div className={styles.visitTeamList}>
                {visibleUserParticipants.map(profile => {
                  const label = profile.name || profile.email || 'Utilisateur';
                  const role = ROLE_LABELS[String(profile.role)] ?? profile.role_label ?? profile.role;
                  const company = profile.company_id ? companyById.get(profile.company_id) : null;
                  return (
                    <button
                      key={profile.id}
                      type="button"
                      className={styles.visitTeamOption}
                      onClick={() => addUserParticipant(profile)}
                    >
                      <span className={styles.visitTeamAvatar}>{initials(label)}</span>
                      <span>
                        <strong>{label}</strong>
                        <small>{[role, company?.name, profile.email].filter(Boolean).join(' · ')}</small>
                      </span>
                      <em>Ajouter</em>
                    </button>
                  );
                })}
                {!visibleUserParticipants.length ? (
                  <p className={styles.visitTeamEmpty}>
                    {participantSearch ? 'Aucun utilisateur ne correspond à cette recherche.' : data.profiles.length ? 'Tous les utilisateurs disponibles sont déjà ajoutés.' : 'Aucun utilisateur BuildTrack disponible pour ce chantier.'}
                  </p>
                ) : null}
              </div>
            </div>
            <div className={styles.visitManualParticipant}>
              <div className={styles.visitManualParticipantHeader}>
                <strong>Ajouter un participant externe</strong>
                <span>Pour un intervenant non inscrit dans BuildTrack.</span>
              </div>
              <div className={styles.reserveModalGrid}>
                <label>
                  Nom participant
                  <input value={participantName} onChange={event => setParticipantName(event.target.value)} placeholder="Nom" />
                </label>
                <label>
                  Rôle
                  <input value={participantRole} onChange={event => setParticipantRole(event.target.value)} placeholder="Conducteur, chef d'équipe..." />
                </label>
                <label>
                  Entreprise
                  <select value={participantCompanyId} onChange={event => setParticipantCompanyId(event.target.value)}>
                    <option value="">Aucune / interne</option>
                    {data.companies.map(company => <option key={company.id} value={company.id}>{company.name}</option>)}
                  </select>
                </label>
                <label>
                  Entreprise libre
                  <input value={participantCompanyFree} onChange={event => setParticipantCompanyFree(event.target.value)} placeholder="Nom entreprise externe" />
                </label>
                <div className={styles.visitInlineAdd}>
                  <button type="button" onClick={addParticipant} disabled={!participantName.trim()}>Ajouter le participant</button>
                </div>
              </div>
            </div>
            <div className={styles.reserveModalGrid}>
              <div className={styles.formWide}><label>
                Notes et objectifs
                <textarea value={draft.notes} onChange={event => setDraft(prev => ({ ...prev, notes: event.target.value }))} rows={4} placeholder="Objectif de la visite, points à contrôler, consignes..." />
              </label><TextAssistControls compact label="notes de la visite" value={draft.notes} onChange={notes => setDraft(current => ({ ...current, notes }))} context="description" disabled={saving} /></div>
            </div>
            <div className={styles.visitTagRow}>
              {draft.tags.map(tag => (
                <button key={tag} type="button" onClick={() => setDraft(prev => ({ ...prev, tags: prev.tags.filter(item => item !== tag) }))}>
                  {tag} ×
                </button>
              ))}
              <input
                value={newTag}
                onChange={event => setNewTag(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    addTag();
                  }
                }}
                placeholder="Ajouter un tag..."
              />
              <button type="button" onClick={addTag} disabled={!newTag.trim()}>Ajouter</button>
            </div>
          </section>

          <section className={styles.reserveFormSection}>
            <div className={styles.reserveFormSectionHeader}>
              <div>
                <strong>Récurrence</strong>
                <span>Créez une visite unique ou une petite série planifiée.</span>
              </div>
            </div>
            <div className={styles.visitTypeGrid}>
              {VISIT_RECURRENCE_OPTIONS.map(option => {
                const active = draft.recurrence === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    className={active ? styles.visitTypeCardActive : styles.visitTypeCard}
                    onClick={() => setDraft(prev => ({ ...prev, recurrence: option.value }))}
                  >
                    <strong>{option.label}</strong>
                    <small>{option.desc}</small>
                  </button>
                );
              })}
            </div>
          </section>

          <section className={styles.visitSummary}>
            <strong>Résumé</strong>
            <span>{draft.title || suggestedTitle}</span>
            <small>
              {VISIT_TYPE_LABELS[draft.visitType]} · {prettyDate(draft.date)} · {draft.visitedLocations.length || (draft.building ? 1 : 0)} bâtiment(s) · {selectedCompanyCount} entreprise(s)
            </small>
          </section>
        </div>
        <div className={styles.modalActions}>
          <button type="button" onClick={onClose}>Annuler</button>
          <button type="submit" disabled={saving}>{saving ? 'Création...' : draft.recurrence === 'none' ? 'Créer la visite' : 'Créer la série'}</button>
        </div>
      </form>
    </div>
  );
}

function OperatorCockpit({ data, onEnterSupport }: { data: WebState; onEnterSupport?: (org: { id: string; name: string }) => void }) {
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const [adminEmail, setAdminEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const orgs = (data.organizations ?? []).filter(org => {
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    return String(org.name ?? '').toLowerCase().includes(needle) || String(org.slug ?? '').toLowerCase().includes(needle);
  });
  return (
    <div className={styles.stack}>
      <section className={styles.panel}>
        <div className={styles.panelHeaderCompact}>
          <div>
            <h2>Clients BuildTrack</h2>
            <p>Cockpit plateforme. Les données chantier ne sont plus mélangées ici.</p>
          </div>
          <input className={styles.compactSearch} value={query} onChange={event => setQuery(event.target.value)} placeholder="Rechercher un client..." />
        </div>
        <form
          className={styles.formGrid}
          onSubmit={async event => {
            event.preventDefault();
            if (!name.trim()) return;
            setBusy(true);
            setNotice('');
            const { error } = await supabaseBrowser.rpc('platform_create_organization', {
              p_name: name.trim(),
              p_admin_email: adminEmail.trim() || null,
            });
            setBusy(false);
            if (error) return setNotice(error.message);
            setName('');
            setAdminEmail('');
            setNotice('Organisation créée.');
          }}
        >
          <label>Nouveau client<input value={name} onChange={event => setName(event.target.value)} required /></label>
          <label>Admin (email)<input value={adminEmail} onChange={event => setAdminEmail(event.target.value)} type="email" placeholder="optionnel" /></label>
          <button type="submit" disabled={busy}>{busy ? 'Création…' : 'Créer'}</button>
        </form>
        {notice ? <p className={styles.empty}>{notice}</p> : null}
        <div className={styles.dataTable} style={{ marginTop: 16 }}>
          <div className={styles.tableHead}><span>Client</span><span>Slug</span><span>Action</span></div>
          {orgs.map(org => (
            <div key={org.id} className={styles.tableRow}>
              <strong>{org.name}</strong>
              <span>{org.slug}</span>
              <button type="button" onClick={() => onEnterSupport?.({ id: String(org.id), name: String(org.name ?? org.slug ?? org.id) })}>Support</button>
            </div>
          ))}
          {orgs.length === 0 ? <p className={styles.empty}>Aucun client.</p> : null}
        </div>
      </section>
    </div>
  );
}

function PilotageSelect({
  value,
  options,
  disabled,
  placeholder,
  onChange,
}: {
  value: string;
  options: Array<{ value: string; label: string }>;
  disabled?: boolean;
  placeholder?: string;
  onChange: (value: string) => void;
}) {
  const { t } = useWebI18n();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const rootRef = useRef<HTMLDivElement | null>(null);
  const current = options.find(option => option.value === value)?.label || placeholder || '—';
  const needle = query.trim().toLowerCase();
  const visible = options.filter(option => !needle || option.label.toLowerCase().includes(needle));
  useEffect(() => {
    if (!open) {
      setQuery('');
      return;
    }
    const close = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [open]);
  return (
    <div className={styles.pilotageSelect} ref={rootRef} data-open={open ? 'true' : 'false'} data-disabled={disabled ? 'true' : 'false'}>
      <button type="button" disabled={disabled} onClick={event => { event.stopPropagation(); if (!disabled) setOpen(value => !value); }}>
        <span>{current}</span>
        <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M4 6.2 8 10l4-3.8" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </button>
      {open ? (
        <div className={styles.pilotageSelectMenu} onClick={event => event.stopPropagation()}>
          <input
            autoFocus
            value={query}
            onChange={event => setQuery(event.target.value)}
            placeholder={t('common.search')}
          />
          <ul>
            {visible.map(option => (
              <li key={option.value || 'empty'}>
                <button type="button" data-active={option.value === value ? 'true' : 'false'} onClick={() => { onChange(option.value); setOpen(false); }}>
                  {option.label}
                </button>
              </li>
            ))}
            {!visible.length ? <li className={styles.pilotageSelectEmpty}>{t('pilotage.noMember')}</li> : null}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

function AdminView({ data, profile, onUpdateProfile, onEnterSupport, onCreateCompany, onUpdateCompany, onDeleteCompany, onRemoveUser }: {
  data: WebState;
  profile: Profile | null;
  onUpdateProfile: (userId: string, patch: Partial<Profile>) => Promise<void> | void;
  onEnterSupport?: (org: { id: string; name: string }) => void;
  onCreateCompany?: (payload: { name: string; email?: string; contact?: string; siret?: string; short_name?: string; insurance?: string; lots?: string[]; color?: string; logo_url?: string | null }) => Promise<any>;
  onUpdateCompany?: (companyId: string, payload: Record<string, any>) => Promise<boolean>;
  onDeleteCompany?: (companyId: string) => Promise<void> | void;
  onRemoveUser?: (userId: string) => Promise<void> | void;
}) {
  const { t } = useWebI18n();
  const [query, setQuery] = useState('');
  const [expandedUserId, setExpandedUserId] = useState<string | null>(null);
  const [pilotageTab, setPilotageTab] = useState<'users' | 'companies' | 'license'>('users');
  const [roleFilter, setRoleFilter] = useState('all');
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState('observateur');
  const [inviteCompanyId, setInviteCompanyId] = useState('');
  const [inviteStep, setInviteStep] = useState<1 | 2 | 3>(1);
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteNotice, setInviteNotice] = useState('');
  const [inviteLink, setInviteLink] = useState('');
  const emptyCompanyDraft = { name: '', short_name: '', email: '', contact: '', siret: '', insurance: '', lots: [] as string[], color: '#003082', logo_url: '', logoFile: null as File | null, logoPreview: '' };
  const [companyDraft, setCompanyDraft] = useState(emptyCompanyDraft);
  const [editingCompanyId, setEditingCompanyId] = useState<string | null>(null);
  const [companySheetOpen, setCompanySheetOpen] = useState(false);
  const [companySheetBusy, setCompanySheetBusy] = useState(false);
  const [companySheetError, setCompanySheetError] = useState('');
  const [rightsUserId, setRightsUserId] = useState<string | null>(null);
  const [license, setLicense] = useState<{ status: string; planName: string; maxUsers: number; trialEndsAt?: string | null; startedAt?: string | null } | null>(null);
  const [pendingInvites, setPendingInvites] = useState<Array<{ id: string; email: string; role: string; expires_at?: string; company_id?: string | null; resend_count?: number; last_resent_at?: string | null }>>([]);
  const loadInvites = useCallback(async () => {
    const { data: rows } = await supabaseBrowser.from('invitations').select('id,email,role,expires_at,company_id,status,resend_count,last_resent_at').eq('status', 'pending').order('created_at', { ascending: false });
    setPendingInvites((rows ?? []).map((row: any) => ({
      id: String(row.id),
      email: String(row.email ?? ''),
      role: String(row.role ?? 'observateur'),
      expires_at: row.expires_at,
      company_id: row.company_id ?? null,
      resend_count: Number(row.resend_count ?? 0),
      last_resent_at: row.last_resent_at ?? null,
    })));
  }, []);
  useEffect(() => { void loadInvites(); }, [loadInvites]);
  const sendPilotageInvitationEmail = useCallback(async (payload: {
    email: string;
    role: string;
    token: string;
    expiresAt: string;
    companyId?: string | null;
  }) => {
    const { data: authData } = await supabaseBrowser.auth.getSession();
    const orgName = data.organizations.find(item => String(item.id) === String(profile?.organization_id))?.name ?? 'BuildTrack';
    const companyName = payload.companyId
      ? data.companies.find(item => String(item.id) === String(payload.companyId))?.name
      : undefined;
    const mail = await fetch('/api/send-email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(authData.session?.access_token ? { Authorization: `Bearer ${authData.session.access_token}` } : {}),
      },
      body: JSON.stringify({
        type: 'invitation',
        email: payload.email,
        invitedByName: profile?.name ?? 'Admin',
        organizationName: orgName,
        role: payload.role,
        token: payload.token,
        expiresAt: payload.expiresAt,
        companyName,
      }),
    }).catch(() => undefined);
    if (!mail) return { ok: false as const };
    const body = await mail.json().catch(() => ({} as { success?: boolean; simulated?: boolean; error?: string }));
    return { ok: Boolean(mail.ok && body.success && !body.simulated), error: body.error };
  }, [data.companies, data.organizations, profile]);
  useEffect(() => {
    if (!profile?.organization_id) return;
    void (async () => {
      const { data: sub } = await supabaseBrowser.from('subscriptions').select('status, plan_id, started_at, trial_ends_at').eq('organization_id', profile.organization_id).maybeSingle();
      if (!sub) return;
      const { data: plan } = await supabaseBrowser.from('plans').select('name, max_users').eq('id', sub.plan_id).maybeSingle();
      setLicense({
        status: String(sub.status ?? 'active'),
        planName: String(plan?.name ?? 'Entreprise'),
        maxUsers: Number(plan?.max_users ?? -1),
        trialEndsAt: sub.trial_ends_at ?? null,
        startedAt: sub.started_at ?? null,
      });
    })();
  }, [profile?.organization_id]);
  if (profile?.role === 'super_admin') {
    return <OperatorCockpit data={data} onEnterSupport={onEnterSupport} />;
  }
  if (!isAdmin(profile)) {
    return <section className={styles.panel}><p className={styles.empty}>Accès réservé aux administrateurs.</p></section>;
  }
  const q = query.trim().toLowerCase();
  const users = data.profiles.filter(user => {
    if (roleFilter !== 'all' && user.role !== roleFilter) return false;
    return !q || [user.name, user.email, user.role, user.role_label].join(' ').toLowerCase().includes(q);
  }).sort((a, b) => String(a.name || a.email || '').localeCompare(String(b.name || b.email || ''), 'fr', { sensitivity: 'base' }));
  const editorIsSuperAdmin = profile?.role === 'super_admin';
  const roleCounts = data.profiles.reduce((acc: Record<string, number>, user) => {
    const role = String(user.role ?? 'observateur');
    acc[role] = (acc[role] ?? 0) + 1;
    return acc;
  }, {});
  const seatUsed = data.profiles.filter(user => user.role && user.role !== 'observateur').length;
  const seatMax = license?.maxUsers ?? -1;
  const seatsLabel = seatMax === -1 ? `${data.profiles.length}` : `${seatUsed}/${seatMax}`;

  return (
    <div className={styles.stack}>
      <div className={styles.kpiGrid}>
        <button type="button" className={styles.pilotageKpiBtn} onClick={() => setPilotageTab('users')}>
          <Kpi title={t('pilotage.invitations')} value={pendingInvites.length} hint={t('pilotage.toHandle')} tone={pendingInvites.length ? 'amber' : undefined} />
        </button>
        <button type="button" className={styles.pilotageKpiBtn} onClick={() => setPilotageTab('license')}>
          <Kpi title={t('pilotage.seats')} value={seatsLabel} hint={license?.planName ?? t('pilotage.license')} />
        </button>
        <button type="button" className={styles.pilotageKpiBtn} onClick={() => setPilotageTab('companies')}>
          <Kpi title={t('pilotage.companies')} value={data.companies.length} hint={t('pilotage.orgSheets')} tone="green" />
        </button>
        <button type="button" className={styles.pilotageKpiBtn} onClick={() => setPilotageTab('license')}>
          <Kpi title={t('pilotage.license')} value={license?.status === 'active' ? t('pilotage.active') : license?.status ?? '—'} hint={`${data.chantiers.length} ${t('nav.chantiers').toLowerCase()}`} tone={license?.status === 'suspended' ? 'red' : undefined} />
        </button>
      </div>
      <div className={styles.pilotageTabs}>
        <button type="button" data-active={pilotageTab === 'users' ? 'true' : 'false'} onClick={() => setPilotageTab('users')}>{t('pilotage.members')}</button>
        <button type="button" data-active={pilotageTab === 'companies' ? 'true' : 'false'} onClick={() => setPilotageTab('companies')}>{t('pilotage.companies')}</button>
        <button type="button" data-active={pilotageTab === 'license' ? 'true' : 'false'} onClick={() => setPilotageTab('license')}>{t('pilotage.license')}</button>
      </div>
      {pilotageTab === 'users' ? <>
      <section className={`${styles.panel} ${styles.pilotagePanel}`}>
        <div className={styles.panelHeaderCompact}>
          <div>
            <h2>{t('pilotage.inviteTitle')}</h2>
            <p>{t('pilotage.inviteHint')}</p>
          </div>
          <ol className={styles.pilotageSteps}>
            <li data-active={inviteStep === 1 ? 'true' : 'false'}>{t('pilotage.stepEmail')}</li>
            <li data-active={inviteStep === 2 ? 'true' : 'false'}>{t('pilotage.stepRole')}</li>
            <li data-active={inviteStep === 3 ? 'true' : 'false'}>{t('pilotage.stepCompany')}</li>
          </ol>
        </div>
        <form
          className={styles.pilotageInviteForm}
          onSubmit={async event => {
            event.preventDefault();
            if (inviteStep === 1) {
              if (!inviteEmail.includes('@')) return setInviteNotice(t('pilotage.invalidEmail'));
              setInviteNotice('');
              setInviteStep(2);
              return;
            }
            if (inviteStep === 2) {
              setInviteStep(inviteRole === 'admin' ? 3 : 3);
              return;
            }
            const email = inviteEmail.trim().toLowerCase();
            if (!email.includes('@')) return setInviteNotice(t('pilotage.invalidEmail'));
            if (inviteRole === 'sous_traitant' && !inviteCompanyId) return setInviteNotice(t('pilotage.companyRequiredSt'));
            if (seatMax !== -1 && seatUsed >= seatMax) return setInviteNotice(t('pilotage.seatQuota', { used: seatUsed, max: seatMax }));
            setInviteBusy(true);
            setInviteNotice('');
            setInviteLink('');
            const { data, error } = await supabaseBrowser.rpc('admin_create_invitation', {
              p_email: email,
              p_role: inviteRole,
              p_company_id: inviteCompanyId || null,
              p_expires_at: null,
            });
            if (error || !data) {
              setInviteBusy(false);
              return setInviteNotice(error?.message ?? 'Impossible de créer l’invitation.');
            }
            const mail = await sendPilotageInvitationEmail({
              email,
              role: inviteRole,
              token: data.token,
              expiresAt: data.expires_at,
              companyId: inviteCompanyId || data.company_id,
            });
            const link = `${window.location.origin}/invite?token=${encodeURIComponent(data.token)}`;
            setInviteEmail('');
            setInviteBusy(false);
            setInviteStep(1);
            setInviteLink(link);
            setInviteNotice(mail.ok ? t('pilotage.inviteSent', { email }) : t('pilotage.inviteCreatedNoEmail'));
            void loadInvites();
          }}
        >
          <div className={styles.pilotageInviteRow}>
            {inviteStep === 1 ? (
              <label>{t('pilotage.stepEmail')}<input value={inviteEmail} onChange={event => setInviteEmail(event.target.value)} type="email" required placeholder="prenom.nom@exemple.fr" /></label>
            ) : null}
            {inviteStep === 2 ? (
              <label>{t('pilotage.stepRole')}
                <select value={inviteRole} onChange={event => setInviteRole(event.target.value)}>
                  {Object.entries(ROLE_LABELS).filter(([value]) => value !== 'super_admin').map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </select>
              </label>
            ) : null}
            {inviteStep === 3 ? (
              <label>{t('pilotage.stepCompany')}
                <select value={inviteCompanyId} onChange={event => setInviteCompanyId(event.target.value)}>
                  <option value="">{t('pilotage.noneCompany')}</option>
                  {data.companies.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
                </select>
              </label>
            ) : null}
            <div className={styles.pilotageInviteActions}>
              {inviteStep > 1 ? <button type="button" className={styles.pilotageGhost} onClick={() => setInviteStep(inviteStep === 3 ? 2 : 1)}>{t('pilotage.back')}</button> : null}
              <button type="submit" className={styles.pilotagePrimary} disabled={inviteBusy}>{inviteBusy ? '…' : inviteStep < 3 ? t('pilotage.continue') : t('pilotage.invite')}</button>
            </div>
          </div>
        </form>
        {inviteNotice ? <p className={styles.pilotageNotice}>{inviteNotice}</p> : null}
        {inviteLink ? (
          <div className={styles.pilotageInviteLink}>
            <input readOnly value={inviteLink} />
            <button type="button" className={styles.pilotageGhost} onClick={() => void navigator.clipboard.writeText(inviteLink)}>{t('pilotage.copyLink')}</button>
          </div>
        ) : null}
        {pendingInvites.length ? (
          <div className={styles.pilotageInviteList}>
            {pendingInvites.map(invite => (
              <article key={invite.id} className={styles.pilotageInviteCard}>
                <div>
                  <strong>{invite.email}</strong>
                  <span>
                    {ROLE_LABELS[invite.role] ?? invite.role}
                    {invite.expires_at ? ` · ${t('pilotage.expires', { date: prettyDate(invite.expires_at) })}` : ''}
                    {invite.resend_count ? ` · ${t('pilotage.resends', { count: invite.resend_count })}` : ''}
                  </span>
                </div>
                <div className={styles.pilotageInviteActions}>
                  <button type="button" className={styles.pilotageGhost} onClick={async () => {
                    const { data, error } = await supabaseBrowser.rpc('admin_resend_invitation', { p_invitation_id: invite.id });
                    if (error || !data) {
                      setInviteNotice(error?.message ?? t('pilotage.inviteCreatedNoEmail'));
                      return;
                    }
                    const mail = await sendPilotageInvitationEmail({
                      email: data.email,
                      role: data.role,
                      token: data.token,
                      expiresAt: data.expires_at,
                      companyId: data.company_id ?? invite.company_id,
                    });
                    setInviteLink(`${window.location.origin}/invite?token=${encodeURIComponent(data.token)}`);
                    setInviteNotice(mail.ok ? t('pilotage.inviteSent', { email: data.email }) : t('pilotage.inviteCreatedNoEmail'));
                    void loadInvites();
                  }}>{t('pilotage.resend')}</button>
                  <button type="button" className={styles.pilotageDanger} onClick={async () => {
                    await supabaseBrowser.rpc('admin_delete_invitation', { p_invitation_id: invite.id });
                    void loadInvites();
                  }}>{t('pilotage.cancelInvite')}</button>
                </div>
              </article>
            ))}
          </div>
        ) : null}
      </section>
      <section className={`${styles.panel} ${styles.pilotagePanel}`}>
        <div className={styles.panelHeaderCompact}>
          <div>
            <h2>{t('pilotage.members')}</h2>
            <p>{t('pilotage.membersHint')}</p>
          </div>
          <input className={styles.compactSearch} value={query} onChange={event => setQuery(event.target.value)}             placeholder={t('pilotage.searchMember')} />
        </div>
        <div className={styles.pilotageRoleChips} role="tablist" aria-label="Filtrer par rôle">
          <button type="button" data-active={roleFilter === 'all' ? 'true' : 'false'} onClick={() => setRoleFilter('all')}>
            {t('pilotage.allRoles')} <b>{data.profiles.length}</b>
          </button>
          {Object.entries(ROLE_LABELS).filter(([value]) => value !== 'super_admin').map(([value, label]) => (
            <button key={value} type="button" data-active={roleFilter === value ? 'true' : 'false'} onClick={() => setRoleFilter(value)}>
              {label} <b>{roleCounts[value] ?? 0}</b>
            </button>
          ))}
        </div>
        <div className={styles.adminPermissionLegend}>
          <span><i className={styles.permissionDefaultDot} /> Défaut du rôle</span>
          <span><i className={styles.permissionEnabledDot} /> Accord manuel</span>
          <span><i className={styles.permissionDisabledDot} /> Retrait manuel</span>
        </div>
        <div className={styles.pilotageMembers}>
          {users.map(user => {
            const targetEditable = editorIsSuperAdmin || (user.role !== 'admin' && user.role !== 'super_admin');
            const permissionsEditable = targetEditable && user.role !== 'super_admin';
            const overrides = profilePermissionsOverride(user) ?? {};
            const overrideCount = Object.keys(overrides).length;
            const roleDefaults = WEB_ROLE_PERMISSIONS[String(user.role)] ?? WEB_ROLE_PERMISSIONS.observateur;
            const expanded = expandedUserId === user.id;
            const roleOptions = Object.entries(ROLE_LABELS).filter(([value]) => editorIsSuperAdmin || (value !== 'admin' && value !== 'super_admin'));

            const updatePermission = (key: keyof WebPermissions) => {
              if (!permissionsEditable) return;
              const next = { ...overrides };
              const nextValue = cyclePermissionOverride(next[key]);
              if (nextValue === undefined) delete next[key];
              else next[key] = nextValue;
              void onUpdateProfile(user.id, { permissions_override: next });
            };

            return (
              <div key={user.id} className={styles.pilotageMember}>
                <div className={styles.pilotageMemberMain} role="button" tabIndex={0} onClick={() => setExpandedUserId(expanded ? null : user.id)} onKeyDown={event => { if (event.key === 'Enter') setExpandedUserId(expanded ? null : user.id); }}>
                  <span className={styles.pilotageAvatar}>{(user.name || user.email || '?').slice(0, 1).toUpperCase()}</span>
                  <div className={styles.pilotageMemberId}>
                    <strong>{user.name || 'Sans nom'}</strong>
                    <span>{user.email}</span>
                  </div>
                  <PilotageSelect
                    disabled={!targetEditable}
                    value={user.role ?? ''}
                    options={roleOptions.map(([value, label]) => ({ value, label }))}
                    onChange={value => void onUpdateProfile(user.id, { role: value })}
                  />
                  <PilotageSelect
                    disabled={!targetEditable}
                    value={user.company_id ?? ''}
                    placeholder={t('pilotage.noneCompany')}
                    options={[{ value: '', label: t('pilotage.noneCompany') }, ...data.companies.map(item => ({ value: item.id, label: item.name }))]}
                    onChange={value => void onUpdateProfile(user.id, { company_id: value || null })}
                  />
                  <button
                    type="button"
                    className={styles.adminPermissionsButton}
                    onClick={event => { event.stopPropagation(); setRightsUserId(user.id); }}
                  >
                    {user.role === 'super_admin' ? t('pilotage.fixedRights') : t('pilotage.rights')}
                  </button>
                  {targetEditable && user.id !== profile?.id ? (
                    <button type="button" className={styles.pilotageDanger} onClick={event => {
                      event.stopPropagation();
                      if (window.confirm(t('pilotage.removeConfirm', { name: user.name || user.email }))) void onRemoveUser?.(user.id);
                    }}>{t('pilotage.remove')}</button>
                  ) : null}
                </div>
                {false && expanded ? (
                  <div className={styles.adminPermissionsPanel}>
                    <div className={styles.adminPermissionsHeader}>
                      <div><strong>Permissions de {user.name}</strong><span>Cliquer : défaut → accordé → retiré → défaut</span></div>
                      {permissionsEditable && overrideCount > 0 ? <button type="button" onClick={() => void onUpdateProfile(user.id, { permissions_override: {} })}>Réinitialiser</button> : null}
                    </div>
              <h3>{t('pilotage.stockModule')}</h3>
                    <div className={styles.adminPermissionsGrid}>
                      {WEB_PERMISSION_DEFS.filter(item => item.inventory).map(item => {
                        const override = overrides[item.key];
                        const effective = override ?? roleDefaults[item.key];
                        return (
                          <button key={item.key} type="button" disabled={!permissionsEditable} className={override === true ? styles.permissionOverrideEnabled : override === false ? styles.permissionOverrideDisabled : styles.permissionRoleDefault} onClick={() => updatePermission(item.key)}>
                            <i className={effective ? styles.permissionEffectiveOn : styles.permissionEffectiveOff} />
                            <span><strong>{item.label}</strong><small>{item.description}</small></span>
                            <b>{override === true ? t('pilotage.granted') : override === false ? t('pilotage.revoked') : roleDefaults[item.key] ? t('pilotage.byRole') : t('pilotage.disabled')}</b>
                          </button>
                        );
                      })}
                    </div>
              <h3>{t('pilotage.otherModules')}</h3>
                    <div className={styles.adminPermissionsGrid}>
                      {WEB_PERMISSION_DEFS.filter(item => !item.inventory).map(item => {
                        const override = overrides[item.key];
                        const effective = override ?? roleDefaults[item.key];
                        return (
                          <button key={item.key} type="button" disabled={!permissionsEditable} className={override === true ? styles.permissionOverrideEnabled : override === false ? styles.permissionOverrideDisabled : styles.permissionRoleDefault} onClick={() => updatePermission(item.key)}>
                            <i className={effective ? styles.permissionEffectiveOn : styles.permissionEffectiveOff} />
                            <span><strong>{item.label}</strong><small>{item.description}</small></span>
                            <b>{override === true ? t('pilotage.granted') : override === false ? t('pilotage.revoked') : roleDefaults[item.key] ? t('pilotage.byRole') : t('pilotage.disabled')}</b>
                          </button>
                        );
                      })}
                    </div>
                    {user.role === 'magasinier' ? <p className={styles.adminWarehouseNote}>L’interface magasinier reste limitée au Stock et aux paramètres personnels, même si une permission d’un autre module est accordée par erreur.</p> : null}
                  </div>
                ) : null}
              </div>
            );
          })}
          {!users.length && <p className={styles.empty}>{t('pilotage.noMember')}</p>}
        </div>
      </section>
      </> : null}
      {rightsUserId ? (() => {
        const user = data.profiles.find(item => item.id === rightsUserId);
        if (!user) return null;
        const targetEditable = editorIsSuperAdmin || (user.role !== 'admin' && user.role !== 'super_admin');
        const permissionsEditable = targetEditable && user.role !== 'super_admin';
        const overrides = profilePermissionsOverride(user) ?? {};
        const overrideCount = Object.keys(overrides).length;
        const roleDefaults = WEB_ROLE_PERMISSIONS[String(user.role)] ?? WEB_ROLE_PERMISSIONS.observateur;
        const updatePermission = (key: keyof WebPermissions) => {
          if (!permissionsEditable) return;
          const next = { ...overrides };
          const nextValue = cyclePermissionOverride(next[key]);
          if (nextValue === undefined) delete next[key];
          else next[key] = nextValue;
          void onUpdateProfile(user.id, { permissions_override: next });
        };
        return (
          <div className={styles.pilotageRightsOverlay} role="dialog" aria-modal="true">
            <section className={styles.pilotageRightsSheet}>
              <header>
                <div>
                  <h2>{t('pilotage.rightsOf', { name: user.name || user.email })}</h2>
                  <p>{t('pilotage.rightsHint')}</p>
                </div>
                <div className={styles.pilotageInviteActions}>
                  {permissionsEditable && overrideCount > 0 ? <button type="button" className={styles.pilotageGhost} onClick={() => void onUpdateProfile(user.id, { permissions_override: {} })}>{t('pilotage.reset')}</button> : null}
                  <button type="button" className={styles.pilotagePrimary} onClick={() => setRightsUserId(null)}>{t('pilotage.close')}</button>
                </div>
              </header>
              <h3>Module Stock</h3>
              <div className={styles.adminPermissionsGrid}>
                {WEB_PERMISSION_DEFS.filter(item => item.inventory).map(item => {
                  const override = overrides[item.key];
                  const effective = override ?? roleDefaults[item.key];
                  return (
                    <button key={item.key} type="button" disabled={!permissionsEditable} className={override === true ? styles.permissionOverrideEnabled : override === false ? styles.permissionOverrideDisabled : styles.permissionRoleDefault} onClick={() => updatePermission(item.key)}>
                      <i className={effective ? styles.permissionEffectiveOn : styles.permissionEffectiveOff} />
                      <span><strong>{item.label}</strong><small>{item.description}</small></span>
                      <b>{override === true ? t('pilotage.granted') : override === false ? t('pilotage.revoked') : roleDefaults[item.key] ? t('pilotage.byRole') : t('pilotage.disabled')}</b>
                    </button>
                  );
                })}
              </div>
              <h3>Autres modules BuildTrack</h3>
              <div className={styles.adminPermissionsGrid}>
                {WEB_PERMISSION_DEFS.filter(item => !item.inventory).map(item => {
                  const override = overrides[item.key];
                  const effective = override ?? roleDefaults[item.key];
                  return (
                    <button key={item.key} type="button" disabled={!permissionsEditable} className={override === true ? styles.permissionOverrideEnabled : override === false ? styles.permissionOverrideDisabled : styles.permissionRoleDefault} onClick={() => updatePermission(item.key)}>
                      <i className={effective ? styles.permissionEffectiveOn : styles.permissionEffectiveOff} />
                      <span><strong>{item.label}</strong><small>{item.description}</small></span>
                      <b>{override === true ? t('pilotage.granted') : override === false ? t('pilotage.revoked') : roleDefaults[item.key] ? t('pilotage.byRole') : t('pilotage.disabled')}</b>
                    </button>
                  );
                })}
              </div>
            </section>
          </div>
        );
      })() : null}

      {pilotageTab === 'companies' ? (
        <section className={`${styles.panel} ${styles.pilotagePanel}`}>
          <div className={styles.panelHeaderCompact}>
            <div>
              <h2>{t('pilotage.companies')}</h2>
              <p>{t('pilotage.orgSheets')}</p>
            </div>
            <button type="button" className={styles.pilotagePrimary} onClick={() => {
              setEditingCompanyId(null);
              setCompanyDraft(emptyCompanyDraft);
              setCompanySheetError('');
              setCompanySheetOpen(true);
            }}>{t('pilotage.newCompany')}</button>
          </div>
          <div className={styles.pilotageCompanyGrid}>
            {data.companies.map(company => {
              const lotNames = (Array.isArray(company.lots) ? company.lots : [])
                .map((id: string) => data.lots.find((lot: any) => String(lot.id) === String(id))?.name)
                .filter(Boolean);
              return (
                <article key={company.id} className={styles.pilotageCompanyCard}>
                  <div className={styles.pilotageCompanyMark} style={{ background: company.color || '#003082' }}>
                    {company.logo_url ? <PrivateMediaImage source={assetUrl({ uri: company.logo_url }, 'photos')} alt="" /> : (company.short_name || company.name || '?').slice(0, 3).toUpperCase()}
                  </div>
                  <div>
                    <strong>{company.name}</strong>
                    <span>{[company.email, company.contact].filter(Boolean).join(' · ') || t('pilotage.noContact')}</span>
                    {company.siret || company.insurance ? <small>{[company.siret && `SIRET ${company.siret}`, company.insurance].filter(Boolean).join(' · ')}</small> : null}
                    {lotNames.length ? <em>{lotNames.join(' · ')}</em> : null}
                  </div>
                  <div className={styles.pilotageInviteActions}>
                    <button type="button" className={styles.pilotageGhost} onClick={() => {
                      setEditingCompanyId(company.id);
                      setCompanyDraft({
                        name: company.name ?? '',
                        short_name: company.short_name ?? '',
                        email: company.email ?? '',
                        contact: company.contact ?? '',
                        siret: company.siret ?? '',
                        insurance: company.insurance ?? '',
                        lots: Array.isArray(company.lots) ? company.lots.map(String) : [],
                        color: company.color || '#003082',
                        logo_url: company.logo_url || '',
                        logoFile: null,
                        logoPreview: company.logo_url ? assetUrl({ uri: company.logo_url }, 'photos') : '',
                      });
                      setCompanySheetError('');
                      setCompanySheetOpen(true);
                    }}>{t('common.edit')}</button>
                    <button type="button" className={styles.pilotageDanger} onClick={() => {
                      if (window.confirm(t('pilotage.deleteCompany', { name: company.name }))) void onDeleteCompany?.(company.id);
                    }}>{t('common.delete')}</button>
                  </div>
                </article>
              );
            })}
            {!data.companies.length ? <p className={styles.empty}>{t('pilotage.noCompany')}</p> : null}
          </div>
        </section>
      ) : null}

      {companySheetOpen ? (
        <div className={styles.pilotageRightsOverlay} role="dialog" aria-modal="true">
          <form className={styles.pilotageCompanySheet} onSubmit={async event => {
            event.preventDefault();
            if (!companyDraft.name.trim() || companySheetBusy) return;
            setCompanySheetBusy(true);
            setCompanySheetError('');
            try {
              let logoUrl = companyDraft.logo_url || '';
              if (companyDraft.logoFile) {
                logoUrl = await uploadWebFile('photos', companyDraft.logoFile, `company_logo_${editingCompanyId ?? 'new'}`);
                setCompanyDraft(previous => ({ ...previous, logo_url: logoUrl, logoFile: null }));
              }
              const payload = {
                name: companyDraft.name.trim(),
                short_name: companyDraft.short_name.trim() || companyDraft.name.trim().slice(0, 3).toUpperCase(),
                email: companyDraft.email,
                contact: companyDraft.contact,
                siret: companyDraft.siret,
                insurance: companyDraft.insurance,
                lots: companyDraft.lots,
                color: companyDraft.color,
                logo_url: logoUrl || null,
              };
              const saved = editingCompanyId
                ? await onUpdateCompany?.(editingCompanyId, payload)
                : await onCreateCompany?.(payload);
              if (!saved) throw new Error('L’entreprise n’a pas été enregistrée. Vérifiez les informations et réessayez.');
              setCompanyDraft(emptyCompanyDraft);
              setEditingCompanyId(null);
              setCompanySheetOpen(false);
            } catch (cause) {
              setCompanySheetError(cause instanceof Error ? cause.message : 'Enregistrement de l’entreprise impossible.');
            } finally {
              setCompanySheetBusy(false);
            }
          }}>
            <header>
              <div>
                <p>{editingCompanyId ? t('common.edit') : t('pilotage.newCompany')}</p>
                <h2>{editingCompanyId ? t('pilotage.editCompany') : t('pilotage.newCompany')}</h2>
              </div>
              <button type="button" disabled={companySheetBusy} className={styles.pilotageGhost} onClick={() => { setCompanySheetOpen(false); setEditingCompanyId(null); }}>Fermer</button>
            </header>
            {companySheetError ? <p role="alert">{companySheetError}</p> : null}
            <div className={styles.pilotageCompanyLayout}>
              <aside className={styles.pilotageCompanyPreview}>
                <div className={styles.pilotageCompanyPreviewCard} style={{ '--company-color': companyDraft.color } as any}>
                  <label className={styles.pilotageLogoUpload}>
                    <div className={styles.pilotageCompanyMark} style={{ background: companyDraft.color }}>
                      {companyDraft.logoPreview ? <PrivateMediaImage source={companyDraft.logoPreview} alt="" /> : (companyDraft.short_name || companyDraft.name || '…').slice(0, 3).toUpperCase()}
                    </div>
                    <input type="file" accept="image/*" hidden onChange={event => {
                      const file = event.target.files?.[0];
                      if (!file) return;
                      setCompanyDraft(prev => ({ ...prev, logoFile: file, logoPreview: URL.createObjectURL(file) }));
                    }} />
                    <span>{t('pilotage.addLogo')}</span>
                  </label>
                  <strong>{companyDraft.name.trim() || t('pilotage.companyPreview')}</strong>
                  <span>{companyDraft.email || companyDraft.contact || t('pilotage.contactTodo')}</span>
                  {companyDraft.lots.length ? <em>{t('pilotage.nLots', { count: companyDraft.lots.length })}</em> : <em>{t('pilotage.noLots')}</em>}
                </div>
                <div className={styles.pilotageColorRow}>
                  {['#003082', '#3B82F6', '#0F766E', '#B45309', '#BE123C', '#6D28D9', '#0369A1', '#15803D'].map(color => (
                    <button key={color} type="button" className={styles.pilotageColorDot} data-active={companyDraft.color === color ? 'true' : 'false'} style={{ background: color }} onClick={() => setCompanyDraft(prev => ({ ...prev, color }))} aria-label={color} />
                  ))}
                </div>
              </aside>
              <div className={styles.pilotageCompanyFormCols}>
                <section>
                  <h3>{t('pilotage.identity')}</h3>
                  <div className={styles.pilotageCompanyFields}>
                    <label>{t('pilotage.companyName')}<input value={companyDraft.name} onChange={event => setCompanyDraft(prev => ({ ...prev, name: event.target.value, short_name: prev.short_name || event.target.value.replace(/[^A-Za-zÀ-ÿ0-9]/g, '').slice(0, 3).toUpperCase() }))} required /></label>
                    <label>{t('pilotage.shortName')}<input value={companyDraft.short_name} onChange={event => setCompanyDraft(prev => ({ ...prev, short_name: event.target.value.toUpperCase() }))} maxLength={6} /></label>
                  </div>
                </section>
                <section>
                  <h3>{t('pilotage.contact')}</h3>
                  <div className={styles.pilotageCompanyFields}>
                    <label>{t('pilotage.stepEmail')}<input value={companyDraft.email} onChange={event => setCompanyDraft(prev => ({ ...prev, email: event.target.value }))} type="email" /></label>
                    <label>{t('pilotage.phone')}<input value={companyDraft.contact} onChange={event => setCompanyDraft(prev => ({ ...prev, contact: event.target.value }))} /></label>
                  </div>
                </section>
                <section>
                  <h3>{t('pilotage.adminSection')}</h3>
                  <div className={styles.pilotageCompanyFields}>
                    <label>{t('pilotage.siret')}<input value={companyDraft.siret} onChange={event => setCompanyDraft(prev => ({ ...prev, siret: event.target.value }))} /></label>
                    <label>{t('pilotage.insurance')}<input value={companyDraft.insurance} onChange={event => setCompanyDraft(prev => ({ ...prev, insurance: event.target.value }))} /></label>
                  </div>
                </section>
                {data.lots.length ? (
                  <section>
                    <h3>{t('pilotage.lots')}</h3>
                    <div className={styles.pilotageLotPicker}>
                      {data.lots.map((lot: any) => {
                        const id = String(lot.id);
                        const active = companyDraft.lots.includes(id);
                        return (
                          <button key={id} type="button" data-active={active ? 'true' : 'false'} onClick={() => setCompanyDraft(prev => ({
                            ...prev,
                            lots: active ? prev.lots.filter(item => item !== id) : [...prev.lots, id],
                          }))}>{lot.code ? `${lot.code} · ${lot.name}` : lot.name}</button>
                        );
                      })}
                    </div>
                  </section>
                ) : null}
              </div>
            </div>
            <footer>
              <button type="button" className={styles.pilotageGhost} onClick={() => { setCompanySheetOpen(false); setEditingCompanyId(null); }}>Annuler</button>
              <button type="submit" disabled={companySheetBusy} className={styles.pilotagePrimary}>{editingCompanyId ? t('pilotage.saveCompany') : t('pilotage.createCompany')}</button>
            </footer>
          </form>
        </div>
      ) : null}

      {pilotageTab === 'license' ? (
        <section className={`${styles.panel} ${styles.pilotagePanel}`}>
          <div className={styles.panelHeaderCompact}>
            <div>
              <h2>{t('pilotage.license')}</h2>
              <p>{license?.planName ?? 'Plan'} · {license?.status ?? 'inconnu'}</p>
            </div>
          </div>
          {license?.status === 'trial' || license?.status === 'suspended' || license?.status === 'expired' ? (
            <div className={styles.pilotageLicenseBanner} data-tone={license.status}>
              <strong>{license.status === 'trial' ? t('pilotage.trial') : license.status === 'suspended' ? t('pilotage.suspended') : t('pilotage.expired')}</strong>
              <span>
                {license.status === 'trial' && license.trialEndsAt
                  ? t('pilotage.trialEnds', { date: prettyDate(license.trialEndsAt) })
                  : license.status === 'suspended'
                    ? 'Les invitations et certains accès peuvent être bloqués. Contactez le support.'
                    : 'Renouvelez la licence pour continuer à inviter des membres.'}
              </span>
            </div>
          ) : null}
          <div className={styles.pilotageLicense}>
            <article>
              <span>{t('pilotage.seats')}</span>
              <strong>{seatsLabel}</strong>
              <small>{t('pilotage.observersOut')}</small>
            </article>
            <article>
              <span>{t('pilotage.members')}</span>
              <strong>{data.profiles.length}</strong>
              <small>{data.companies.length} entreprises</small>
            </article>
            <article>
              <span>{t('pilotage.app')}</span>
              <a href="https://github.com/Admin-Adher/ApplicationMobile/releases/latest/download/buildtrack-release.apk">{t('pilotage.downloadApk')}</a>
            </article>
          </div>
        </section>
      ) : null}
    </div>
  );
}

function SimpleColumn({ title, rows, primary, secondary }: { title: string; rows: any[]; primary: string; secondary: string }) {
  return (
    <div>
      <h3>{title}</h3>
      <div className={styles.compactList}>
        {rows.slice(0, 8).map(row => (
          <button key={row.id}>
            <span>{row[secondary] ? prettyDate(row[secondary]) : '—'}</span>
            <strong>{row[primary] ?? row.name ?? row.id}</strong>
          </button>
        ))}
        {!rows.length && <small>Aucun élément.</small>}
      </div>
    </div>
  );
}
