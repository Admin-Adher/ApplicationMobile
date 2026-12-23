import SiteAction from '@/components/copilot/MobileCopilot';
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, TextInput, RefreshControl, Platform,
} from 'react-native';
import { showAlert } from '@/lib/appAlert';
import PageContainer from '@/components/PageContainer';
import { Ionicons } from '@expo/vector-icons';
import { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';
import { goBack } from '@/lib/nav';
import { useTranslation } from 'react-i18next';
import { C } from '@/constants/colors';
import { useApp } from '@/context/AppContext';
import { useAuth } from '@/context/AuthContext';
import { usePointage } from '@/context/PointageContext';
import { useLanguage } from '@/context/LanguageContext';
import { Task, TaskStatus } from '@/constants/types';
import Header from '@/components/Header';
import { parseDeadline, formatDate } from '@/lib/reserveUtils';
import BottomNavBar from '@/components/BottomNavBar';

// ─── Constants ───────────────────────────────────────────────────────────────

const STATUS_CFG: Record<TaskStatus, { labelKey: string; color: string }> = {
  todo: { labelKey: 'taskLabels.status.todo', color: C.textMuted },
  in_progress: { labelKey: 'taskLabels.status.in_progress', color: C.inProgress },
  done: { labelKey: 'taskLabels.status.done', color: C.closed },
  delayed: { labelKey: 'taskLabels.status.delayed', color: C.waiting },
};

const PRIORITY_CFG: Record<string, { labelKey: string; color: string }> = {
  low: { labelKey: 'taskLabels.priority.low', color: '#22C55E' },
  medium: { labelKey: 'taskLabels.priority.medium', color: '#F59E0B' },
  high: { labelKey: 'taskLabels.priority.high', color: '#EF4444' },
  critical: { labelKey: 'taskLabels.priority.critical', color: '#7C3AED' },
};

const PRIORITY_ORDER: Record<string, number> = { critical: 0, high: 1, medium: 2, low: 3 };

type ViewMode = 'list' | 'calendar' | 'gantt';
type GroupMode = 'company' | 'status' | 'priority';
type Granularity = 'week' | 'month';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function sod(d: Date): Date {
  const r = new Date(d); r.setHours(0, 0, 0, 0); return r;
}
function addDays(d: Date, n: number): Date {
  return new Date(d.getTime() + n * 86400000);
}
function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}
function toDateKey(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function localeForLanguage(language: string): string {
  if (language === 'en') return 'en-US';
  if (language === 'es') return 'es-ES';
  return 'fr-FR';
}
function dayLabel(d: Date, today: Date, t: (key: string) => string, locale: string): string {
  const formatted = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' }).format(d);
  if (isSameDay(d, today)) return `${t('planningScreen.today')} · ${formatted}`;
  if (isSameDay(d, addDays(today, 1))) return `${t('planningScreen.tomorrow')} · ${formatted}`;
  return formatted;
}
function shortMonth(d: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, { month: 'short' }).format(d);
}
function getTaskStartDate(task: Task): Date {
  if (task.startDate) { const p = parseDeadline(task.startDate); if (p) return p; }
  const dl = parseDeadline(task.deadline);
  if (!dl) return new Date();
  const dur = task.status === 'done' ? 14 : Math.max(7, Math.round((1 - task.progress / 100) * 21 + 7));
  return new Date(dl.getTime() - dur * 86400000);
}

// ─── TaskCard ────────────────────────────────────────────────────────────────

function TaskCard({ task, onDelete, canEdit, onPress }: {
  task: Task; onDelete: () => void; canEdit: boolean; onPress?: () => void;
}) {
  const { t } = useTranslation();
  const { companies } = useApp();
  const { entries } = usePointage();
  const cfg = STATUS_CFG[task.status];
  const co = companies.find(c => c.id === task.company || c.name === task.company);

  const loggedHours = useMemo(() => {
    const taskEntries = entries.filter(e => e.taskId === task.id);
    return taskEntries.reduce((acc, e) => {
      if (!e.departureTime) return acc;
      const [ah, am] = e.arrivalTime.split(':').map(Number);
      const [dh, dm] = e.departureTime.split(':').map(Number);
      const diff = (dh * 60 + dm) - (ah * 60 + am);
      return acc + (diff > 0 ? Math.round((diff / 60) * 10) / 10 : 0);
    }, 0);
  }, [entries, task.id]);
  const companyName = co?.name ?? task.company ?? t('planningScreen.noCompany');
  const deadline = parseDeadline(task.deadline);
  const today = sod(new Date());
  const isOverdue = deadline && sod(deadline) < today && task.status !== 'done';
  const daysLeft = deadline ? Math.ceil((sod(deadline).getTime() - today.getTime()) / 86400000) : null;

  return (
    <TouchableOpacity style={[styles.taskCard, { borderLeftColor: cfg.color }]} onPress={onPress} activeOpacity={0.75}>

      {/* Ligne 1 : badges + deadline en haut à droite */}
      <View style={styles.taskTop}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap', flex: 1 }}>
          <View style={[styles.statusBadge, { backgroundColor: cfg.color + '20' }]}>
            <Text style={[styles.statusText, { color: cfg.color }]}>{t(cfg.labelKey)}</Text>
          </View>
          {task.priority && PRIORITY_CFG[task.priority] && (
            <View style={[styles.statusBadge, { backgroundColor: PRIORITY_CFG[task.priority].color + '15', flexDirection: 'row', alignItems: 'center', gap: 4 }]}>
              <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: PRIORITY_CFG[task.priority].color }} />
              <Text style={[styles.statusText, { color: PRIORITY_CFG[task.priority].color }]}>{t(PRIORITY_CFG[task.priority].labelKey)}</Text>
            </View>
          )}
        </View>

        {/* Deadline — visible immédiatement, en haut à droite */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {task.deadline ? (
            <View style={[
              styles.deadlinePill,
              isOverdue
                ? styles.deadlinePillOverdue
                : daysLeft !== null && daysLeft <= 3
                  ? styles.deadlinePillSoon
                  : styles.deadlinePillNormal,
            ]}>
              <Ionicons
                name="calendar-outline"
                size={11}
                color={isOverdue ? C.open : daysLeft !== null && daysLeft <= 3 ? C.waiting : C.textSub}
              />
              <Text style={[
                styles.deadlinePillText,
                isOverdue
                  ? { color: C.open, fontFamily: 'Inter_700Bold' }
                  : daysLeft !== null && daysLeft <= 3
                    ? { color: C.waiting, fontFamily: 'Inter_600SemiBold' }
                    : { color: C.textSub },
              ]}>
                {isOverdue
                  ? t('planningScreen.overdueDate', { date: formatDate(task.deadline) })
                  : daysLeft === 0
                    ? t('planningScreen.today')
                    : daysLeft === 1
                      ? t('planningScreen.tomorrow')
                      : formatDate(task.deadline)}
              </Text>
            </View>
          ) : null}
          {canEdit && (
            <TouchableOpacity onPress={onDelete} hitSlop={8}>
              <Ionicons name="trash-outline" size={15} color={C.textMuted} />
            </TouchableOpacity>
          )}
        </View>
      </View>

      {/* Ligne 2 : titre */}
      <Text style={styles.taskTitle}>{task.title}</Text>

      {/* Ligne 3 : entreprise + responsable */}
      <View style={styles.taskMeta}>
        {co && <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: co.color }} />}
        <Text style={styles.taskMetaText} numberOfLines={1}>
          {companyName}
          {task.assignee ? ` · ${task.assignee}` : ''}
        </Text>
      </View>

      {/* Ligne 4 : barre de progression + % */}
      <View style={styles.taskProgressRow}>
        <View style={[styles.taskBarBg, { flex: 1 }]}>
          <View style={[styles.taskBarFill, { width: `${task.progress}%` as any, backgroundColor: cfg.color }]} />
        </View>
        <Text style={[styles.taskPct, { color: cfg.color }]}>{task.progress}%</Text>
      </View>

      {/* Ligne 5 : heures pointées (si existantes) */}
      {loggedHours > 0 && (
        <View style={styles.loggedHoursRow}>
          <Ionicons name="time-outline" size={11} color={C.inProgress} />
          <Text style={styles.loggedHoursText}>{t('planningScreen.loggedHours', { hours: loggedHours })}</Text>
        </View>
      )}

    </TouchableOpacity>
  );
}

// ─── AgendaView — Calendrier tab ─────────────────────────────────────────────

function AgendaView({ tasks, onTaskPress }: { tasks: Task[]; onTaskPress: (id: string) => void }) {
  const { t: tr } = useTranslation();
  const { effectiveLanguage } = useLanguage();
  const { companies } = useApp();
  const today = useMemo(() => sod(new Date()), []);
  const todayKey = toDateKey(today);
  const locale = localeForLanguage(effectiveLanguage);

  type Section = {
    key: string; label: string; icon?: string;
    isOverdue?: boolean; isToday?: boolean; tasks: Task[];
  };

  const sections = useMemo((): Section[] => {
    const overdueTasks: Task[] = [];
    const byDay: Record<string, Task[]> = {};
    const laterTasks: Task[] = [];
    const noDateTasks: Task[] = [];

    for (const t of tasks) {
      const dl = parseDeadline(t.deadline);
      if (!dl) { noDateTasks.push(t); continue; }
      const d = sod(dl);
      if (d < today && t.status !== 'done') {
        overdueTasks.push(t);
      } else {
        const key = toDateKey(d);
        if (!byDay[key]) byDay[key] = [];
        byDay[key].push(t);
      }
    }

    const result: Section[] = [];

    if (overdueTasks.length > 0) {
      overdueTasks.sort((a, b) =>
        (parseDeadline(a.deadline)?.getTime() ?? 0) - (parseDeadline(b.deadline)?.getTime() ?? 0)
      );
      result.push({
        key: 'overdue',
        label: tr('planningScreen.overdueSection', { count: overdueTasks.length }),
        icon: 'alert-circle',
        isOverdue: true,
        tasks: overdueTasks,
      });
    }

    const todayTasks = (byDay[todayKey] ?? []).sort(
      (a, b) => (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9)
    );
    result.push({ key: todayKey, label: dayLabel(today, today, tr, locale), isToday: true, tasks: todayTasks });

    const futureKeys = Object.keys(byDay).filter(k => k > todayKey).sort();
    for (const key of futureKeys) {
      const [y, m, d] = key.split('-').map(Number);
      const date = new Date(y, m - 1, d);
      const diffDays = Math.round((date.getTime() - today.getTime()) / 86400000);
      if (diffDays > 60) {
        laterTasks.push(...byDay[key]);
      } else {
        result.push({
          key,
          label: dayLabel(date, today, tr, locale),
          tasks: byDay[key].sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9)),
        });
      }
    }

    if (laterTasks.length > 0) {
      laterTasks.sort((a, b) =>
        (parseDeadline(a.deadline)?.getTime() ?? 0) - (parseDeadline(b.deadline)?.getTime() ?? 0)
      );
      result.push({ key: 'later', label: tr('planningScreen.later'), icon: 'time-outline', tasks: laterTasks });
    }
    if (noDateTasks.length > 0) {
      result.push({ key: 'nodate', label: tr('planningScreen.noDeadline'), icon: 'help-circle-outline', tasks: noDateTasks });
    }

    return result;
  }, [tasks, today, todayKey, tr, locale]);

  if (tasks.length === 0) {
    return (
      <View style={aStyles.empty}>
        <Ionicons name="today-outline" size={40} color={C.textMuted} />
        <Text style={aStyles.emptyText}>{tr('planningScreen.noTaskToDisplay')}</Text>
        <Text style={aStyles.emptyHint}>{tr('planningScreen.createFromList')}</Text>
      </View>
    );
  }

  return (
    <View style={{ gap: 20 }}>
      {sections.map(section => (
        <View key={section.key}>
          <View style={[
            aStyles.sectionHeader,
            section.isOverdue && aStyles.sectionHeaderOverdue,
            section.isToday && aStyles.sectionHeaderToday,
          ]}>
            {section.isToday && !section.icon && (
              <View style={aStyles.todayDot} />
            )}
            {section.icon && (
              <Ionicons
                name={section.icon as any}
                size={13}
                color={section.isOverdue ? C.open : section.isToday ? C.primary : C.textSub}
              />
            )}
            <Text style={[
              aStyles.sectionHeaderText,
              section.isOverdue && { color: C.open },
              section.isToday && { color: C.primary, fontFamily: 'Inter_700Bold' },
            ]}>
              {section.label}
            </Text>
          </View>

          {section.tasks.length === 0 && section.isToday && (
            <View style={aStyles.emptyToday}>
              <Ionicons name="checkmark-circle-outline" size={15} color={C.textMuted} />
              <Text style={aStyles.emptyTodayText}>{tr('planningScreen.emptyToday')}</Text>
            </View>
          )}

          {section.tasks.length > 0 && (
            <View style={{ gap: 8, marginTop: 8 }}>
              {section.tasks.map(t => {
                const cfg = STATUS_CFG[t.status];
                const co = companies.find(c => c.id === t.company || c.name === t.company);
                const dl = parseDeadline(t.deadline);
                const isLate = dl && sod(dl) < today && t.status !== 'done';
                return (
                  <TouchableOpacity
                    key={t.id}
                    style={[aStyles.taskRow, { borderLeftColor: cfg.color }]}
                    onPress={() => onTaskPress(t.id)}
                    activeOpacity={0.75}
                  >
                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 5, flexWrap: 'wrap' }}>
                        <View style={[aStyles.statusPill, { backgroundColor: cfg.color + '20' }]}>
                          <Text style={[aStyles.statusPillText, { color: cfg.color }]}>{tr(cfg.labelKey)}</Text>
                        </View>
                        {t.priority && PRIORITY_CFG[t.priority] && (
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                            <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: PRIORITY_CFG[t.priority].color }} />
                            <Text style={{ fontSize: 10, fontFamily: 'Inter_500Medium', color: PRIORITY_CFG[t.priority].color }}>
                              {tr(PRIORITY_CFG[t.priority].labelKey)}
                            </Text>
                          </View>
                        )}
                        {isLate && (
                          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
                            <Ionicons name="warning" size={10} color={C.open} />
                            <Text style={{ fontSize: 10, fontFamily: 'Inter_600SemiBold', color: C.open }}>
                              {formatDate(t.deadline)}
                            </Text>
                          </View>
                        )}
                      </View>
                      <Text style={aStyles.taskTitle}>{t.title}</Text>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 4, flexWrap: 'wrap' }}>
                        <Ionicons name="people-outline" size={11} color={C.textMuted} />
                        <Text style={aStyles.taskMeta}>{t.assignee}</Text>
                        {co && (
                          <>
                            <View style={{ width: 3, height: 3, borderRadius: 2, backgroundColor: C.textMuted }} />
                            <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: co.color }} />
                            <Text style={[aStyles.taskMeta, { color: co.color }]}>{co.shortName}</Text>
                          </>
                        )}
                      </View>
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6 }}>
                        <View style={aStyles.progressBg}>
                          <View style={[aStyles.progressFill, { width: `${t.progress}%` as any, backgroundColor: cfg.color }]} />
                        </View>
                        <Text style={[aStyles.progressText, { color: cfg.color }]}>{t.progress}%</Text>
                      </View>
                    </View>
                    <Ionicons name="chevron-forward" size={14} color={C.textMuted} style={{ marginLeft: 10 }} />
                  </TouchableOpacity>
                );
              })}
            </View>
          )}
        </View>
      ))}
    </View>
  );
}

// ─── GanttView — Gantt tab ───────────────────────────────────────────────────

const G_LABEL = 130;
const G_CO_H = 30;
const G_TASK_H = 50;
const G_HEADER_H = 32;
const G_MILESTONE_H = 22;
const DAY_W: Record<Granularity, number> = { week: 26, month: 9 };

function GanttView({ tasks, onTaskPress }: { tasks: Task[]; onTaskPress: (id: string) => void }) {
  const { t } = useTranslation();
  const { effectiveLanguage } = useLanguage();
  const { companies, chantiers } = useApp();
  const [granularity, setGranularity] = useState<Granularity>('month');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const today = useMemo(() => sod(new Date()), []);
  const locale = localeForLanguage(effectiveLanguage);
  const DPX = DAY_W[granularity];

  const grouped = useMemo(() => {
    const coMap = new Map<string, { co: typeof companies[0] | null; items: { task: Task; start: Date; end: Date }[] }>();
    for (const t of tasks) {
      const co = companies.find(c => c.id === t.company || c.name === t.company);
      const key = co?.id ?? t.company ?? '__none';
      if (!coMap.has(key)) coMap.set(key, { co: co ?? null, items: [] });
      const end = sod(parseDeadline(t.deadline) ?? addDays(today, 7));
      const start = sod(getTaskStartDate(t));
      coMap.get(key)?.items.push({ task: t, start, end });
    }
    return [...coMap.entries()]
      .map(([key, { co, items }]) => ({
        key, co,
        items: items.sort((a, b) => a.start.getTime() - b.start.getTime()),
      }))
      .sort((a, b) => (a.co?.name ?? a.key).localeCompare(b.co?.name ?? b.key));
  }, [tasks, companies, today]);

  const { minDate, maxDate } = useMemo(() => {
    const dates: number[] = [today.getTime()];
    for (const { items } of grouped) {
      for (const { start, end } of items) dates.push(start.getTime(), end.getTime());
    }
    for (const ch of chantiers) {
      if (ch.startDate) { const d = parseDeadline(ch.startDate); if (d) dates.push(d.getTime()); }
      if (ch.endDate) { const d = parseDeadline(ch.endDate); if (d) dates.push(d.getTime()); }
    }
    const minD = sod(new Date(Math.min(...dates)));
    minD.setDate(minD.getDate() - 4);
    const maxD = sod(new Date(Math.max(...dates)));
    maxD.setDate(maxD.getDate() + 6);
    return { minDate: minD, maxDate: maxD };
  }, [grouped, chantiers, today]);

  const totalDays = Math.ceil((maxDate.getTime() - minDate.getTime()) / 86400000);
  const totalW = totalDays * DPX;

  function dx(d: Date): number {
    return Math.floor((sod(d).getTime() - minDate.getTime()) / 86400000) * DPX;
  }

  const todayX = dx(today);

  const markers = useMemo(() => {
    const result: { label: string; x: number }[] = [];
    if (granularity === 'week') {
      const cur = new Date(minDate);
      while (cur.getDay() !== 1) cur.setDate(cur.getDate() + 1);
      while (cur <= maxDate) {
        result.push({ label: `${cur.getDate()} ${shortMonth(cur, locale)}`, x: dx(cur) });
        cur.setDate(cur.getDate() + 7);
      }
    } else {
      const cur = new Date(minDate.getFullYear(), minDate.getMonth(), 1);
      while (cur <= maxDate) {
        result.push({ label: `${shortMonth(cur, locale)} ${cur.getFullYear()}`, x: dx(cur) });
        cur.setMonth(cur.getMonth() + 1);
      }
    }
    return result;
  }, [granularity, minDate, maxDate, DPX, locale]);

  const milestonesWithX = useMemo(() => {
    const list: { label: string; x: number; color: string; icon: string }[] = [];
    for (const ch of chantiers) {
      if (ch.startDate) {
        const d = parseDeadline(ch.startDate);
        if (d) list.push({ label: ch.name, x: dx(d), color: C.closed, icon: '▶' });
      }
      if (ch.endDate) {
        const d = parseDeadline(ch.endDate);
        if (d) list.push({ label: ch.name, x: dx(d), color: '#DC2626', icon: '◆' });
      }
    }
    return list;
  }, [chantiers, DPX, minDate]);

  const hasMilestones = milestonesWithX.length > 0;
  const headerH = G_HEADER_H + (hasMilestones ? G_MILESTONE_H : 0);

  // Web desktop : la molette verticale fait défiler la timeline horizontalement
  // (sinon il faut deviner Shift+molette ou saisir la fine barre de défilement).
  const timelineRef = useRef<ScrollView>(null);
  const timelineX = useRef(0);
  const wheelHostRef = useRef<View>(null);
  const isEmpty = grouped.length === 0;
  useEffect(() => {
    if (Platform.OS !== 'web' || isEmpty) return;
    const node = wheelHostRef.current as unknown as HTMLElement | null;
    if (!node || typeof node.addEventListener !== 'function') return;
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      e.preventDefault();
      const next = Math.max(0, timelineX.current + e.deltaY);
      timelineX.current = next;
      timelineRef.current?.scrollTo({ x: next, animated: false });
    };
    node.addEventListener('wheel', onWheel, { passive: false });
    return () => node.removeEventListener('wheel', onWheel);
  }, [isEmpty]);

  const timelineContentH = headerH + grouped.reduce((h, g) => {
    return h + G_CO_H + (collapsed.has(g.key) ? 0 : g.items.length * G_TASK_H);
  }, 0);

  function toggleCollapse(key: string) {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  if (grouped.length === 0) {
    return (
      <View style={gStyles.empty}>
        <Ionicons name="bar-chart-outline" size={40} color={C.textMuted} />
        <Text style={gStyles.emptyText}>{t('planningScreen.noTaskToDisplay')}</Text>
      </View>
    );
  }

  return (
    <View>
      <View style={gStyles.granRow}>
        <Text style={gStyles.granLabel}>{t('planningScreen.scale')}</Text>
        {(['week', 'month'] as Granularity[]).map(g => (
          <TouchableOpacity
            key={g}
            style={[gStyles.granBtn, granularity === g && gStyles.granBtnActive]}
            onPress={() => setGranularity(g)}
          >
            <Text style={[gStyles.granBtnText, granularity === g && gStyles.granBtnTextActive]}>
              {g === 'week' ? t('planningScreen.week') : t('planningScreen.month')}
            </Text>
          </TouchableOpacity>
        ))}
        <View style={{ flex: 1 }} />
        <Text style={gStyles.scrollHint}>{t('planningScreen.scrollHint')}</Text>
      </View>

      <View
        ref={wheelHostRef}
        style={{ flexDirection: 'row', borderWidth: 1, borderColor: C.border, borderRadius: 10, overflow: 'hidden' }}
      >
        {/* Fixed left label column */}
        <View style={{ width: G_LABEL, borderRightWidth: 1, borderRightColor: C.border, backgroundColor: C.surface }}>
          <View style={[gStyles.leftHeader, { height: headerH }]}>
            <Text style={gStyles.leftHeaderText}>{t('planningScreen.ganttLeftHeader')}</Text>
          </View>
          {grouped.map(({ key, co, items }) => {
            const color = co?.color ?? C.primary;
            const name = co?.shortName ?? co?.name ?? t('planningScreen.noCompany');
            const isCollapsed = collapsed.has(key);
            return (
              <View key={key}>
                <TouchableOpacity
                  style={[gStyles.coLabelRow, { backgroundColor: color + '18', borderLeftColor: color }]}
                  onPress={() => toggleCollapse(key)}
                  activeOpacity={0.7}
                >
                  <View style={[gStyles.coDot, { backgroundColor: color }]} />
                  <Text style={[gStyles.coName, { color, flex: 1 }]} numberOfLines={1}>{name}</Text>
                  <Ionicons name={isCollapsed ? 'chevron-down' : 'chevron-up'} size={11} color={color} />
                </TouchableOpacity>
                {!isCollapsed && items.map(({ task: t }) => (
                  <TouchableOpacity
                    key={t.id}
                    style={gStyles.taskLabelRow}
                    onPress={() => onTaskPress(t.id)}
                    activeOpacity={0.75}
                  >
                    <View style={[gStyles.taskDot, { backgroundColor: STATUS_CFG[t.status].color }]} />
                    <Text style={gStyles.taskLabelText} numberOfLines={2}>{t.title}</Text>
                  </TouchableOpacity>
                ))}
              </View>
            );
          })}
        </View>

        {/* Scrollable timeline */}
        <ScrollView
          ref={timelineRef}
          horizontal
          showsHorizontalScrollIndicator={true}
          style={{ flex: 1 }}
          bounces={false}
          scrollEventThrottle={16}
          onScroll={e => { timelineX.current = e.nativeEvent.contentOffset.x; }}
        >
          <View style={{ width: totalW + 20, minHeight: timelineContentH, position: 'relative', backgroundColor: C.surface }}>
            {/* Today vertical line */}
            {todayX >= 0 && todayX <= totalW && (
              <View style={[gStyles.todayLine, { left: todayX, height: timelineContentH }]} />
            )}
            {/* Week separators */}
            {granularity === 'week' && markers.map((m, i) => (
              <View key={i} style={[gStyles.weekSep, { left: m.x, height: timelineContentH }]} />
            ))}

            {/* Time axis */}
            <View style={[gStyles.timeHeader, { height: G_HEADER_H }]}>
              {markers.map((m, i) => (
                <View key={i} style={[gStyles.marker, { left: m.x }]}>
                  <Text style={gStyles.markerText}>{m.label}</Text>
                </View>
              ))}
            </View>

            {/* Milestones row */}
            {hasMilestones && (
              <View style={{ height: G_MILESTONE_H, borderBottomWidth: 1, borderBottomColor: C.border, position: 'relative' }}>
                {milestonesWithX.map((m, i) => (
                  <View key={i} style={[gStyles.milestonePin, { left: Math.max(0, m.x) }]}>
                    <Text style={[gStyles.milestoneIcon, { color: m.color }]}>{m.icon}</Text>
                    <Text style={[gStyles.milestoneText, { color: m.color }]} numberOfLines={1}>{m.label}</Text>
                  </View>
                ))}
              </View>
            )}

            {/* Groups */}
            {grouped.map(({ key, co, items }) => {
              const color = co?.color ?? C.primary;
              const isCollapsed = collapsed.has(key);
              return (
                <View key={key}>
                  <View style={[gStyles.coTimelineRow, { backgroundColor: color + '15', borderBottomColor: color + '40' }]} />
                  {!isCollapsed && items.map(({ task: t, start, end }) => {
                    const cfg = STATUS_CFG[t.status];
                    const left = Math.max(0, dx(start));
                    const rawW = Math.max(DPX * 1.5, (end.getTime() - start.getTime()) / 86400000 * DPX);
                    const progressW = rawW * (t.progress / 100);
                    return (
                      <View key={t.id} style={gStyles.taskTimeRow}>
                        <TouchableOpacity
                          accessibilityRole="button" hitSlop={{ top: 11, bottom: 11, left: 8, right: 8 }}
                          style={[gStyles.bar, { left, width: rawW, backgroundColor: cfg.color + '22', borderColor: cfg.color }]}
                          onPress={() => onTaskPress(t.id)}
                          activeOpacity={0.75}
                        >
                          <View style={[gStyles.barFill, { width: progressW, backgroundColor: cfg.color + '55' }]} />
                          <Text style={[gStyles.barLabel, { color: cfg.color }]} numberOfLines={1}>{t.progress}%</Text>
                        </TouchableOpacity>
                      </View>
                    );
                  })}
                </View>
              );
            })}
          </View>
        </ScrollView>
      </View>
    </View>
  );
}

// ─── GroupedList — Liste tab ──────────────────────────────────────────────────

function GroupedList({ tasks, groupBy, canEdit, onDelete, onPress }: {
  tasks: Task[];
  groupBy: GroupMode;
  canEdit: boolean;
  onDelete: (id: string, title: string) => void;
  onPress: (id: string) => void;
}) {
  const { t } = useTranslation();
  const { companies } = useApp();
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  type Group = { key: string; label: string; color: string; tasks: Task[] };

  const groups: Group[] = useMemo(() => {
    if (groupBy === 'company') {
      const coMap = new Map<string, Task[]>();
      for (const t of tasks) {
        const co = companies.find(c => c.id === t.company || c.name === t.company);
        const key = co?.id ?? t.company ?? '__none';
        if (!coMap.has(key)) coMap.set(key, []);
        coMap.get(key)?.push(t);
      }
      return [...coMap.entries()].map(([key, ts]) => {
        const co = companies.find(c => c.id === key);
        return {
          key,
          label: co?.name ?? ts[0]?.company ?? t('planningScreen.noCompany'),
          color: co?.color ?? C.textMuted,
          tasks: ts.sort((a, b) => (PRIORITY_ORDER[a.priority] ?? 9) - (PRIORITY_ORDER[b.priority] ?? 9)),
        };
      }).sort((a, b) => a.label.localeCompare(b.label));
    }

    if (groupBy === 'priority') {
      const ORDER = ['critical', 'high', 'medium', 'low'] as const;
      return ORDER.map(p => ({
        key: p,
        label: t(PRIORITY_CFG[p]?.labelKey ?? p),
        color: PRIORITY_CFG[p]?.color ?? C.textMuted,
        tasks: tasks.filter(t => t.priority === p),
      })).filter(g => g.tasks.length > 0);
    }

    const ORDER: TaskStatus[] = ['delayed', 'in_progress', 'todo', 'done'];
    return ORDER.map(s => ({
      key: s,
      label: t(STATUS_CFG[s].labelKey),
      color: STATUS_CFG[s].color,
      tasks: tasks.filter(t => t.status === s),
    })).filter(g => g.tasks.length > 0);
  }, [tasks, groupBy, companies, t]);

  function toggleCollapse(key: string) {
    setCollapsed(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  if (groups.length === 0) {
    return (
      <View style={styles.empty}>
        <Ionicons name="checkmark-done-outline" size={40} color={C.textMuted} />
        <Text style={styles.emptyText}>{t('planningScreen.emptyCategory')}</Text>
      </View>
    );
  }

  return (
    <View style={{ gap: 16 }}>
      {groups.map(g => {
        const isCollapsed = collapsed.has(g.key);
        return (
          <View key={g.key}>
            <TouchableOpacity
              style={[lStyles.groupHeader, { borderLeftColor: g.color, backgroundColor: g.color + '10' }]}
              onPress={() => toggleCollapse(g.key)}
              activeOpacity={0.75}
            >
              <View style={[lStyles.groupDot, { backgroundColor: g.color }]} />
              <Text style={[lStyles.groupLabel, { color: g.color, flex: 1 }]}>{g.label}</Text>
              <View style={[lStyles.groupCount, { backgroundColor: g.color + '20' }]}>
                <Text style={[lStyles.groupCountText, { color: g.color }]}>{g.tasks.length}</Text>
              </View>
              <Ionicons name={isCollapsed ? 'chevron-down' : 'chevron-up'} size={14} color={g.color} />
            </TouchableOpacity>
            {!isCollapsed && (
              <View style={{ gap: 8, marginTop: 8 }}>
                {g.tasks.map(t => (
                  <TaskCard
                    key={t.id}
                    task={t}
                    canEdit={canEdit}
                    onDelete={() => onDelete(t.id, t.title)}
                    onPress={() => onPress(t.id)}
                  />
                ))}
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}

// ─── Main Screen ──────────────────────────────────────────────────────────────

export default function PlanningScreen() {
  const { t } = useTranslation();
  const { tasks, deleteTask, companies, reload, activeChantierId } = useApp();
  const { permissions, user } = useAuth();
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try { await Promise.resolve(reload()); } finally { setRefreshing(false); }
  }, [reload]);
  const router = useRouter();
  const [viewMode, setViewMode] = useState<ViewMode>('list');
  const [groupMode, setGroupMode] = useState<GroupMode>('company');
  const [filterStatus, setFilterStatus] = useState<TaskStatus | 'all'>('all');
  const [filterCompany, setFilterCompany] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [showSearch, setShowSearch] = useState(false);

  const siteTasks = useMemo(
    () => tasks.filter(task => !activeChantierId || task.chantierId === activeChantierId),
    [tasks, activeChantierId],
  );

  const isLateTask = useCallback((task: Task) => {
    if (task.status === 'done') return false;
    if (task.status === 'delayed') return true;
    const deadline = parseDeadline(task.deadline);
    if (!deadline) return false;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return deadline < today;
  }, []);

  const delayed = siteTasks.filter(isLateTask).length;
  const inP = siteTasks.filter(t => t.status === 'in_progress').length;

  const activeCompanies = useMemo(() =>
    companies.filter(co =>
      siteTasks.some(t =>
        (t.company === co.id || t.company === co.name) &&
        (t.status === 'in_progress' || t.status === 'delayed' || isLateTask(t))
      )
    ).length,
    [companies, siteTasks, isLateTask]
  );

  const avgProgress = useMemo(() => {
    const active = siteTasks.filter(t => t.status !== 'done');
    if (active.length === 0) return siteTasks.length > 0 ? 100 : 0;
    return Math.round(active.reduce((s, t) => s + t.progress, 0) / active.length);
  }, [siteTasks]);

  const filtered = useMemo(() => {
    let list = filterStatus === 'all'
      ? siteTasks
      : filterStatus === 'delayed'
        ? siteTasks.filter(isLateTask)
        : siteTasks.filter(t => t.status === filterStatus);
    if (filterCompany !== 'all') {
      list = list.filter(t => {
        const co = companies.find(c => c.id === t.company || c.name === t.company);
        return (co?.id ?? t.company) === filterCompany;
      });
    }
    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter(t =>
        String(t.title ?? '').toLowerCase().includes(q) ||
        String(t.assignee ?? '').toLowerCase().includes(q) ||
        String(t.description ?? '').toLowerCase().includes(q)
      );
    }
    return list;
  }, [siteTasks, filterStatus, filterCompany, search, companies, isLateTask]);

  if (user?.role === 'sous_traitant') {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: C.bg, padding: 32 }}>
        <Ionicons name="lock-closed-outline" size={48} color={C.textMuted} />
        <Text style={{ fontSize: 17, fontFamily: 'Inter_600SemiBold', color: C.text, marginTop: 16, marginBottom: 8 }}>{t('taskDetail.restrictedTitle')}</Text>
        <Text style={{ fontSize: 14, fontFamily: 'Inter_400Regular', color: C.textMuted, textAlign: 'center', marginBottom: 24 }}>
          {t('taskDetail.restrictedText')}
        </Text>
        <TouchableOpacity onPress={() => goBack()} style={{ paddingHorizontal: 24, paddingVertical: 12, backgroundColor: C.primaryBg, borderRadius: 10, borderWidth: 1, borderColor: C.primary + '40' }}>
          <Text style={{ fontSize: 14, fontFamily: 'Inter_600SemiBold', color: C.primary }}>{t('visits.back')}</Text>
        </TouchableOpacity>
      </View>
    );
  }

  function handleDelete(id: string, title: string) {
    showAlert(t('taskDetail.deleteTaskTitle'), t('taskDetail.deleteTaskText', { title }), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('common.delete'), style: 'destructive', onPress: () => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
          deleteTask(id);
        },
      },
    ]);
  }

  const VIEW_TABS = [
    { key: 'list' as const, label: t('planningScreen.list'), icon: 'list-outline' },
    { key: 'calendar' as const, label: t('planningScreen.agenda'), icon: 'today-outline' },
    { key: 'gantt' as const, label: t('planningScreen.gantt'), icon: 'reorder-four-outline' },
  ];

  return (
    <View style={styles.container}>
      <Header
        title={t('planningScreen.title')}
        subtitle={t('planningScreen.totalTasks', { count: siteTasks.length })}
        showBack
        rightLabel={permissions.canCreate ? t('planningScreen.newTask') : undefined}
        onRightPress={permissions.canCreate ? () => router.push('/task/new' as any) : undefined}
      />

      <PageContainer maxWidth={1100}>
      {/* View mode tabs + search toggle */}
      <View style={styles.viewToggle}>
        {VIEW_TABS.map(tab => (
          <TouchableOpacity
            key={tab.key}
            style={[styles.toggleBtn, viewMode === tab.key && styles.toggleBtnActive]}
            onPress={() => setViewMode(tab.key)}
          >
            <Ionicons name={tab.icon as any} size={15} color={viewMode === tab.key ? C.primary : C.textSub} />
            <Text style={[styles.toggleLabel, viewMode === tab.key && styles.toggleLabelActive]}>{tab.label}</Text>
          </TouchableOpacity>
        ))}
        <TouchableOpacity
          style={[styles.searchToggleBtn, (showSearch || search.length > 0) && styles.searchToggleBtnActive]}
          onPress={() => { setShowSearch(v => !v); if (showSearch) setSearch(''); }}
          hitSlop={6}
        >
          <Ionicons
            name={showSearch || search.length > 0 ? 'close' : 'search-outline'}
            size={17}
            color={(showSearch || search.length > 0) ? C.primary : C.textSub}
          />
        </TouchableOpacity>
        {Platform.OS === 'web' && (
          // Sur web, pas de pull-to-refresh à la souris : bouton d'actualisation explicite.
          <TouchableOpacity
            style={styles.searchToggleBtn}
            onPress={onRefresh}
            disabled={refreshing}
            hitSlop={6}
            accessibilityRole="button"
            accessibilityLabel={t('planningScreen.refresh', { defaultValue: 'Actualiser' })}
          >
            <Ionicons name="refresh-outline" size={17} color={refreshing ? C.textMuted : C.textSub} />
          </TouchableOpacity>
        )}
      </View>

      {/* Search bar — dépliable */}
      {(showSearch || search.length > 0) && (
        <View style={styles.searchRow}>
          <Ionicons name="search-outline" size={15} color={C.textMuted} />
          <TextInput
            style={styles.searchInput}
            placeholder={t('planningScreen.searchPlaceholder')}
            placeholderTextColor={C.textMuted}
            value={search}
            onChangeText={setSearch}
            returnKeyType="search"
            autoFocus
          />
          {search.length > 0 && (
            <TouchableOpacity onPress={() => setSearch('')} hitSlop={8}>
              <Ionicons name="close-circle" size={15} color={C.textMuted} />
            </TouchableOpacity>
          )}
        </View>
      )}

      <ScrollView
        contentContainerStyle={styles.content}
        showsVerticalScrollIndicator={false}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={C.primary} colors={[C.primary]} />}
      >
        {activeChantierId && <View style={{flexDirection:'row',flexWrap:'wrap',gap:8,marginBottom:12}}>
          <SiteAction task="delays" accent projectId={activeChantierId}
            focus={filtered.length===1 ? {kind:'task',id:filtered[0].id} : undefined}
            contextLabel={filtered.length===1 ? filtered[0].title : undefined}/>
          <SiteAction task="chat" projectId={activeChantierId}
            focus={filtered.length===1 ? {kind:'task',id:filtered[0].id} : undefined}
            contextLabel={filtered.length===1 ? filtered[0].title : undefined}/>
        </View>}
        {/* KPIs terrain — orientés entreprise */}
        <View style={styles.statsRow}>
          <View style={[styles.statCard, { borderTopColor: C.primary }]}>
            <Text style={[styles.statVal, { color: C.primary }]}>{activeCompanies}</Text>
            <Text style={styles.statLabel}>{t('planningScreen.activeCompanies')}</Text>
          </View>

          <TouchableOpacity
            style={[styles.statCard, { borderTopColor: C.waiting }, filterStatus === 'delayed' && { borderColor: C.waiting + '40', backgroundColor: C.waiting + '08' }]}
            onPress={() => setFilterStatus(filterStatus === 'delayed' ? 'all' : 'delayed')}
          >
            <Text style={[styles.statVal, { color: delayed > 0 ? C.waiting : C.textMuted }]}>{delayed}</Text>
            <Text style={styles.statLabel}>{t('planningScreen.overdueStat')}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.statCard, { borderTopColor: C.inProgress }, filterStatus === 'in_progress' && { borderColor: C.inProgress + '40', backgroundColor: C.inProgress + '08' }]}
            onPress={() => setFilterStatus(filterStatus === 'in_progress' ? 'all' : 'in_progress')}
          >
            <Text style={[styles.statVal, { color: C.inProgress }]}>{inP}</Text>
            <Text style={styles.statLabel}>{t('planningScreen.inProgressStat')}</Text>
          </TouchableOpacity>

          <View style={[styles.statCard, { borderTopColor: C.closed }]}>
            <Text style={[styles.statVal, { color: avgProgress >= 80 ? C.closed : avgProgress >= 40 ? C.inProgress : C.textMuted }]}>
              {avgProgress}%
            </Text>
            <Text style={styles.statLabel}>{t('planningScreen.avgProgress')}</Text>
          </View>
        </View>

        {/* Company filter chips */}
        {companies.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
            <View style={styles.companyFilterRow}>
              <TouchableOpacity
                style={[styles.companyChip, filterCompany === 'all' && styles.companyChipActive]}
                onPress={() => setFilterCompany('all')}
              >
                <Text style={[styles.companyChipText, filterCompany === 'all' && styles.companyChipTextActive]}>{t('reservesScreen.allFem')}</Text>
              </TouchableOpacity>
              {companies.map(co => (
                <TouchableOpacity
                  key={co.id}
                  style={[styles.companyChip, filterCompany === co.id && { borderColor: co.color, backgroundColor: co.color + '15' }]}
                  onPress={() => setFilterCompany(filterCompany === co.id ? 'all' : co.id)}
                >
                  <View style={[styles.companyDot, { backgroundColor: co.color }]} />
                  <Text style={[styles.companyChipText, filterCompany === co.id && { color: co.color }]}>{co.shortName}</Text>
                </TouchableOpacity>
              ))}
            </View>
          </ScrollView>
        )}

        {/* ── LISTE ── */}
        {viewMode === 'list' && (
          <>
            {tasks.length === 0 && permissions.canCreate ? (
              <View style={styles.emptyState}>
                <View style={styles.emptyIconWrap}>
                  <Ionicons name="clipboard-outline" size={48} color={C.primary + '60'} />
                </View>
                <Text style={styles.emptyTitle}>{t('planningScreen.noTaskYet')}</Text>
                <Text style={styles.emptyHint}>{t('planningScreen.noTaskYetHint')}</Text>
                <TouchableOpacity
                  style={styles.emptyCreateBtn}
                  onPress={() => router.push('/task/new' as any)}
                  activeOpacity={0.82}
                >
                  <Ionicons name="add-circle" size={20} color="#fff" />
                  <Text style={styles.emptyCreateBtnText}>{t('taskForm.createTask')}</Text>
                </TouchableOpacity>
              </View>
            ) : (
              <>
                <View style={lStyles.modeBar}>
                  {([
                    { key: 'company' as const, label: t('taskForm.company'), icon: 'business-outline' },
                    { key: 'priority' as const, label: t('taskForm.priority'), icon: 'flag-outline' },
                  ]).map(opt => (
                    <TouchableOpacity
                      key={opt.key}
                      style={[lStyles.modeBtn, groupMode === opt.key && lStyles.modeBtnActive]}
                      onPress={() => setGroupMode(opt.key)}
                    >
                      <Ionicons name={opt.icon as any} size={12} color={groupMode === opt.key ? C.primary : C.textSub} />
                      <Text style={[lStyles.modeBtnText, groupMode === opt.key && lStyles.modeBtnTextActive]}>{opt.label}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
                <GroupedList
                  tasks={filtered}
                  groupBy={groupMode}
                  canEdit={permissions.canEdit}
                  onDelete={handleDelete}
                  onPress={(id) => router.push(`/task/${id}` as any)}
                />
              </>
            )}
          </>
        )}

        {/* ── AGENDA ── */}
        {viewMode === 'calendar' && (
          <View style={styles.card}>
            <AgendaView tasks={filtered} onTaskPress={(id) => router.push(`/task/${id}` as any)} />
          </View>
        )}

        {/* ── GANTT ── */}
        {viewMode === 'gantt' && (
          <View style={styles.card}>
            <GanttView tasks={filtered} onTaskPress={(id) => router.push(`/task/${id}` as any)} />
          </View>
        )}
      </ScrollView>
      </PageContainer>
      <BottomNavBar />
    </View>
  );
}

// ─── Styles ───────────────────────────────────────────────────────────────────

const aStyles = StyleSheet.create({
  empty: { alignItems: 'center', paddingVertical: 40, gap: 10 },
  emptyText: { fontSize: 14, fontFamily: 'Inter_500Medium', color: C.textMuted },
  emptyHint: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textMuted },
  emptyToday: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingVertical: 14, paddingHorizontal: 14,
    backgroundColor: C.surface2, borderRadius: 10, marginTop: 8,
    borderWidth: 1, borderColor: C.border,
  },
  emptyTodayText: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textMuted, flex: 1 },
  sectionHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingVertical: 9, paddingHorizontal: 14,
    borderRadius: 10, backgroundColor: C.surface2,
    borderWidth: 1, borderColor: C.border,
  },
  sectionHeaderOverdue: { backgroundColor: '#FEF2F2', borderColor: C.open + '50' },
  sectionHeaderToday: { backgroundColor: C.primaryBg, borderColor: C.primary + '50' },
  sectionHeaderText: { fontSize: 13, fontFamily: 'Inter_600SemiBold', color: C.textSub, flex: 1 },
  todayDot: { width: 8, height: 8, borderRadius: 4, backgroundColor: C.primary },
  taskRow: {
    flexDirection: 'row', alignItems: 'center',
    backgroundColor: C.surface, borderRadius: 12,
    padding: 14, borderWidth: 1, borderColor: C.border, borderLeftWidth: 4,
  },
  statusPill: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20 },
  statusPillText: { fontSize: 10, fontFamily: 'Inter_600SemiBold' },
  taskTitle: { fontSize: 14, fontFamily: 'Inter_600SemiBold', color: C.text },
  taskMeta: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textSub },
  progressBg: { flex: 1, height: 4, backgroundColor: C.border, borderRadius: 2, overflow: 'hidden' },
  progressFill: { height: 4, borderRadius: 2 },
  progressText: { fontSize: 11, fontFamily: 'Inter_700Bold', minWidth: 30, textAlign: 'right' },
});

const lStyles = StyleSheet.create({
  modeBar: {
    flexDirection: 'row', alignItems: 'center', gap: 6,
    marginBottom: 14, flexWrap: 'wrap',
  },
  modeBarLabel: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textMuted, marginRight: 2 },
  modeBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: 20,
    borderWidth: 1, borderColor: C.border, backgroundColor: C.surface,
  },
  modeBtnActive: { backgroundColor: C.primaryBg, borderColor: C.primary },
  modeBtnText: { fontSize: 11, fontFamily: 'Inter_500Medium', color: C.textSub },
  modeBtnTextActive: { color: C.primary },
  groupHeader: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    paddingVertical: 10, paddingHorizontal: 14,
    borderRadius: 10, borderWidth: 1, borderColor: C.border, borderLeftWidth: 4,
  },
  groupDot: { width: 9, height: 9, borderRadius: 5 },
  groupLabel: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  groupCount: { paddingHorizontal: 8, paddingVertical: 2, borderRadius: 12 },
  groupCountText: { fontSize: 12, fontFamily: 'Inter_700Bold' },
});

const gStyles = StyleSheet.create({
  empty: { alignItems: 'center', paddingVertical: 32, gap: 10 },
  emptyText: { fontSize: 14, fontFamily: 'Inter_400Regular', color: C.textMuted },
  granRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10 },
  granLabel: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textMuted },
  granBtn: {
    paddingHorizontal: 12, paddingVertical: 6, borderRadius: 20,
    borderWidth: 1, borderColor: C.border, backgroundColor: C.surface,
  },
  granBtnActive: { backgroundColor: C.primaryBg, borderColor: C.primary },
  granBtnText: { fontSize: 12, fontFamily: 'Inter_500Medium', color: C.textSub },
  granBtnTextActive: { color: C.primary },
  scrollHint: { fontSize: 11, fontFamily: 'Inter_400Regular', color: C.textMuted },
  todayLine: { position: 'absolute', top: 0, width: 2, backgroundColor: C.open + '80', zIndex: 10 },
  weekSep: { position: 'absolute', top: 0, width: 1, backgroundColor: C.border, zIndex: 1 },
  timeHeader: { position: 'relative', borderBottomWidth: 1, borderBottomColor: C.border },
  marker: { position: 'absolute', top: 8 },
  markerText: {
    fontSize: 10, fontFamily: 'Inter_600SemiBold', color: C.textSub,
    backgroundColor: C.surface, paddingHorizontal: 2,
  },
  milestonePin: { position: 'absolute', top: 3, flexDirection: 'row', alignItems: 'center', gap: 2 },
  milestoneIcon: { fontSize: 9, fontFamily: 'Inter_700Bold' },
  milestoneText: { fontSize: 9, fontFamily: 'Inter_500Medium', maxWidth: 80 },
  leftHeader: {
    borderBottomWidth: 1, borderBottomColor: C.border,
    justifyContent: 'flex-end', paddingHorizontal: 8, paddingBottom: 6,
  },
  leftHeaderText: { fontSize: 9, fontFamily: 'Inter_600SemiBold', color: C.textMuted, letterSpacing: 0.5 },
  coLabelRow: {
    height: G_CO_H, flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 8, borderLeftWidth: 3,
    borderBottomWidth: 1, borderBottomColor: C.border,
  },
  coDot: { width: 8, height: 8, borderRadius: 4, flexShrink: 0 },
  coName: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  coTimelineRow: {
    height: G_CO_H, borderBottomWidth: 1, position: 'relative',
  },
  taskLabelRow: {
    height: G_TASK_H, flexDirection: 'row', alignItems: 'center', gap: 6,
    paddingHorizontal: 8, paddingLeft: 16,
    borderBottomWidth: 1, borderBottomColor: C.border + '60',
  },
  taskDot: { width: 6, height: 6, borderRadius: 3, flexShrink: 0 },
  taskLabelText: { fontSize: 10, fontFamily: 'Inter_400Regular', color: C.text, flex: 1 },
  taskTimeRow: {
    height: G_TASK_H, position: 'relative',
    borderBottomWidth: 1, borderBottomColor: C.border + '60',
  },
  bar: {
    position: 'absolute', top: 12, height: 26, borderRadius: 6,
    borderWidth: 1, overflow: 'hidden', justifyContent: 'center', minWidth: 32,
  },
  barFill: { position: 'absolute', left: 0, top: 0, bottom: 0, borderRadius: 6 },
  barLabel: { paddingHorizontal: 6, fontSize: 10, fontFamily: 'Inter_700Bold', zIndex: 1 },
});

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: C.bg },
  viewToggle: {
    flexDirection: 'row', gap: 6, paddingHorizontal: 16, paddingVertical: 10,
    borderBottomWidth: 1, borderBottomColor: C.border, backgroundColor: C.surface,
  },
  toggleBtn: {
    flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center',
    gap: 5, paddingVertical: 8, borderRadius: 10, backgroundColor: C.surface2,
    borderWidth: 1, borderColor: C.border,
  },
  toggleBtnActive: { backgroundColor: C.primaryBg, borderColor: C.primary },
  toggleLabel: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.textSub },
  toggleLabelActive: { color: C.primary },
  searchToggleBtn: {
    width: 44, alignItems: 'center', justifyContent: 'center',
    borderRadius: 10, backgroundColor: C.surface2,
    borderWidth: 1, borderColor: C.border, paddingVertical: 8,
  },
  searchToggleBtnActive: { backgroundColor: C.primaryBg, borderColor: C.primary },
  content: { padding: 16, paddingBottom: 110 },
  statsRow: { flexDirection: 'row', gap: 8, marginBottom: 14 },
  statCard: {
    flex: 1, backgroundColor: C.surface, borderRadius: 12, padding: 10,
    borderTopWidth: 3, borderWidth: 1, borderColor: C.border, alignItems: 'center',
  },
  statVal: { fontSize: 22, fontFamily: 'Inter_700Bold' },
  statLabel: { fontSize: 10, fontFamily: 'Inter_400Regular', color: C.textSub, marginTop: 2, textAlign: 'center' },
  card: {
    backgroundColor: C.surface, borderRadius: 14, padding: 14,
    marginBottom: 16, borderWidth: 1, borderColor: C.border,
  },
  searchRow: {
    flexDirection: 'row', alignItems: 'center', backgroundColor: C.surface,
    borderRadius: 12, borderWidth: 1, borderColor: C.border,
    paddingHorizontal: 12, marginBottom: 12, gap: 8,
  },
  searchInput: { flex: 1, height: 42, fontSize: 14, fontFamily: 'Inter_400Regular', color: C.text },
  addBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20,
    backgroundColor: C.primaryBg, borderWidth: 1, borderColor: C.primary,
    marginLeft: 4,
  },
  addBtnText: { fontSize: 12, fontFamily: 'Inter_600SemiBold', color: C.primary },
  taskCard: {
    backgroundColor: C.surface, borderRadius: 12, padding: 14,
    borderWidth: 1, borderColor: C.border, borderLeftWidth: 4,
  },
  taskTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 },
  statusBadge: { paddingHorizontal: 10, paddingVertical: 4, borderRadius: 20 },
  statusText: { fontSize: 11, fontFamily: 'Inter_600SemiBold' },
  taskPct: { fontSize: 12, fontFamily: 'Inter_700Bold', minWidth: 32, textAlign: 'right' },
  taskTitle: { fontSize: 15, fontFamily: 'Inter_600SemiBold', color: C.text, marginBottom: 6 },
  taskMeta: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 10 },
  taskMetaText: { fontSize: 12, fontFamily: 'Inter_400Regular', color: C.textSub, flex: 1 },
  taskProgressRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  taskBarBg: { height: 5, backgroundColor: C.border, borderRadius: 3, overflow: 'hidden' },
  taskBarFill: { height: 5, borderRadius: 3 },
  loggedHoursRow: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    marginTop: 6, paddingTop: 6,
    borderTopWidth: 1, borderTopColor: C.border,
  },
  loggedHoursText: { fontSize: 11, fontFamily: 'Inter_500Medium', color: C.inProgress },
  deadlinePill: {
    flexDirection: 'row', alignItems: 'center', gap: 4,
    paddingHorizontal: 8, paddingVertical: 3, borderRadius: 20, borderWidth: 1,
  },
  deadlinePillNormal: { backgroundColor: C.surface2, borderColor: C.border },
  deadlinePillSoon: { backgroundColor: C.waiting + '15', borderColor: C.waiting + '60' },
  deadlinePillOverdue: { backgroundColor: C.open + '12', borderColor: C.open + '50' },
  emptyState: {
    alignItems: 'center', justifyContent: 'center',
    paddingVertical: 60, paddingHorizontal: 24, gap: 12,
  },
  emptyIconWrap: {
    width: 88, height: 88, borderRadius: 44,
    backgroundColor: C.primaryBg,
    alignItems: 'center', justifyContent: 'center',
    marginBottom: 4,
  },
  emptyTitle: {
    fontSize: 17, fontFamily: 'Inter_700Bold', color: C.text, textAlign: 'center',
  },
  emptyHint: {
    fontSize: 13, fontFamily: 'Inter_400Regular', color: C.textSub,
    textAlign: 'center', lineHeight: 20, maxWidth: 280,
  },
  emptyCreateBtn: {
    flexDirection: 'row', alignItems: 'center', gap: 8,
    backgroundColor: C.primary, borderRadius: 14,
    paddingVertical: 14, paddingHorizontal: 28,
    marginTop: 8,
    shadowColor: C.primary, shadowOpacity: 0.3, shadowOffset: { width: 0, height: 4 }, shadowRadius: 10,
    elevation: 4,
  },
  emptyCreateBtnText: {
    fontSize: 15, fontFamily: 'Inter_700Bold', color: '#fff',
  },
  deadlinePillText: { fontSize: 11, fontFamily: 'Inter_500Medium' },
  empty: { alignItems: 'center', paddingVertical: 40, gap: 10 },
  emptyText: { fontSize: 14, fontFamily: 'Inter_400Regular', color: C.textMuted },
  companyFilterRow: { flexDirection: 'row', gap: 6, paddingHorizontal: 2, alignItems: 'center' },
  companyChip: {
    flexDirection: 'row', alignItems: 'center', gap: 5,
    paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16,
    borderWidth: 1, borderColor: C.border, backgroundColor: C.surface,
  },
  companyChipActive: { borderColor: C.primary, backgroundColor: C.primaryBg },
  companyChipText: { fontSize: 12, fontFamily: 'Inter_500Medium', color: C.textSub },
  companyChipTextActive: { color: C.primary },
  companyDot: { width: 7, height: 7, borderRadius: 4 },
});
