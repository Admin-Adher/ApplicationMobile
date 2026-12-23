import React, { useEffect, useMemo, useState } from 'react';
import { Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useApp } from '../../context/AppContext';
import { useLanguage } from '../../context/LanguageContext';
import type { Company, Reserve } from '../../constants/types';
import { C } from '../../constants/colors';
import { nearby, siteStats, type Probe, type Defaults } from '../../lib/copilot/mobileContext';
import type { Proposal } from '../../lib/copilot/mobileModel';
import { mobileCopy } from './mobileCopy';
import SiteAction, { useSiteAccess } from './MobileCopilot';
import { Breakdown } from './MobileVisuals';
import { Action, s } from './MobileControls';

export function TodayOverview({ projectId, rows, companies, lateTasks, isLate }: {
  projectId: string; rows: Reserve[]; companies: Company[]; lateTasks: number; isLate: (r: Reserve) => boolean;
}) {
  const router = useRouter();
  const { effectiveLanguage } = useLanguage();
  const access = useSiteAccess(projectId);
  if (!access) return null;
  const copy = mobileCopy(effectiveLanguage);
  const stats = siteStats(rows, projectId, isLate);
  const urgent = rows.find(row => row.chantierId === projectId && !row.archivedAt && !row.deletedAt &&
    row.kind !== 'observation' && row.status !== 'closed' && row.status !== 'verification' && isLate(row));
  const candidates = urgent && companies.filter(c => (urgent.companies?.length ? urgent.companies : [urgent.company]).includes(c.name));
  const company = candidates?.length === 1 && access.permissions.canCreate ? candidates[0] : undefined;
  return <View style={[s.panel, s.spacing, { marginBottom: 12 }]}>
    <View style={s.wrap}>
      <Ionicons name="stats-chart-outline" color={C.primary} size={19} />
      <Text style={s.heading} accessibilityRole="header">{copy.today}</Text>
    </View>
    <Breakdown stats={{ ...stats, lateTasks }} copy={copy} />
    {urgent && <View style={[s.inset, { backgroundColor: '#fff5e7' }]}>
      <TouchableOpacity style={[s.item, { paddingVertical: 4 }]} accessibilityRole="button"
        onPress={() => router.push({ pathname: '/reserve/[id]', params: { id: urgent.id } } as any)}>
        <Ionicons name="time-outline" size={20} color="#844603" />
        <View style={s.grow}>
          <Text style={s.strong} numberOfLines={2}>{urgent.title}</Text>
          <Text style={s.sub}>{[company?.name, urgent.zone, urgent.deadline].filter(Boolean).join(' · ')}</Text>
        </View>
        <Ionicons name="chevron-forward" size={17} color={C.primary} />
      </TouchableOpacity>
      {company && <View style={s.wrap}><SiteAction task="reminder" projectId={projectId} targetId={company.id}
        focus={{ kind: 'reserve', id: urgent.id }} contextLabel={company.name + ' · ' + urgent.title} /></View>}
    </View>}
    <View style={s.wrap}>
      <SiteAction task="summary" accent projectId={projectId} />
      <SiteAction task="chat" projectId={projectId} />
    </View>
    <Text style={[s.sub, { fontSize: 12, lineHeight: 16 }]}>{copy.summaryNotice}</Text>
    {lateTasks > 0 && <View style={s.wrap}><SiteAction task="delays" projectId={projectId} /></View>}
  </View>;
}

export function DraftActions(props: {
  projectId: string; apply: (proposal: Proposal) => void; defaults: Defaults; disabled: boolean;
  photos: Reserve['photos']; draftNote: string;
}) {
  return <View style={[s.wrap, { marginBottom: 12 }]}>
    <SiteAction task="dictate" accent {...props} />
    <SiteAction task="photo" {...props} />
  </View>;
}

export function DuplicateHint({ projectId, probe }: { projectId: string; probe: Probe }) {
  const { reserves } = useApp();
  const allowed = useSiteAccess(projectId)?.permissions.canCreate;
  const { effectiveLanguage } = useLanguage();
  const copy = mobileCopy(effectiveLanguage);
  const router = useRouter();
  // Avoid rebuilding every signature for every keystroke or dictation event.
  const key = JSON.stringify(probe);
  const [stable, setStable] = useState('');
  const [dismissed, setDismissed] = useState<string[]>([]);
  useEffect(() => {
    const timer = setTimeout(() => setStable(key), 240);
    return () => clearTimeout(timer);
  }, [key]);
  const matches = useMemo(() => allowed && stable
    ? nearby(projectId, reserves, JSON.parse(stable)) : [], [allowed, stable, reserves, projectId]);
  if (!matches.length || key !== stable) return null;
  const current = matches.find(m => !dismissed.includes(m.row.id));
  if (!current) return <Action title={copy.distinct} icon="arrow-undo-outline" onPress={() => setDismissed([])} />;
  const { row, score } = current;
  return <View style={[s.inset, { backgroundColor: '#fff5e7', marginTop: 8 }]}>
    <View style={s.wrap}>
      <Ionicons name="copy-outline" size={16} color="#844603" />
      <Text style={[s.eyebrow, { color: '#844603' }]}>{copy.same} · {score}%</Text>
    </View>
    <TouchableOpacity style={[s.item, { paddingVertical: 4 }]} accessibilityRole="button"
      onPress={() => router.push({ pathname: '/reserve/[id]', params: { id: row.id } } as any)}>
      <View style={s.grow}>
        <Text style={s.strong}>{row.title}</Text>
        <Text style={s.sub}>{[row.building, row.level, row.zone, row.company].filter(Boolean).join(' · ')}</Text>
        <Text style={s.sub} numberOfLines={3}>{row.description}</Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={C.primary} />
    </TouchableOpacity>
    <Text style={s.sub}>{copy.protectedNote}</Text>
    <Action icon="close-outline" title={copy.reject} onPress={() => setDismissed(prev => [...prev, row.id])} />
  </View>;
}
