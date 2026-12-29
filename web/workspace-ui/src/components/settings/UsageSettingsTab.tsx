import React, { useMemo, useState } from 'react';
import { motion, useReducedMotionConfig } from 'framer-motion';
import type { UsageCoverage, UsageOverview, UsagePurpose } from '../../../../../src/usage-contract';
import { addDetail, emptyUsage, streakBounds, summarizeActivity, type UsageTotals } from '../../live/usage-overview';
import { useUsageText } from '../../live/usage-text';
import type { BackendSettings } from './settings-data';
import { ArrowUpRight, X } from 'lucide-react';
import { contextWindowLabel, type ContextUsageSnapshot } from '../../data/harness';
import {
  ROPPO_SPRING_SNAPPY,
  RoppoButton,
  RoppoSegmented,
} from '../ui/RoppoPrimitives';
import { resolveBrandKey, type BrandKey, BrandMark, ConnectionTypeBadge } from './BrandMark';
import './usage-settings.css';

type ActivityView = 'daily' | 'weekly' | 'cumulative';
type UsagePeriod = '7d' | '30d';
type UsageMetric = 'tokens' | 'calls';

interface UsageDayPoint extends UsageTotals {
  date: string;
  shortLabel: string;
}

interface HeatmapCell {
  source: UsageOverview['activity'][number];
  dateLabel: string;
  calls: number;
  coverage: UsageCoverage;
  tokens: number;
  level: 0 | 1 | 2 | 3 | 4;
}

interface ModelUsageBreakdown extends UsageTotals {
  id: string;
  model: string;
  provider: string;
  brand: BrandKey;
  kind?: 'api' | 'cli' | 'subscription';
}

const purposes: Record<UsagePurpose, string> = {
  direct: '主助理', router: '协调者', worker: '执行助理', subagent: '子助理', verification: '验证',
  replanning: '重新规划', plan_review: '计划审查', memory: '记忆', auxiliary: '辅助任务', watchdog: '后台监测',
  workflow: '工作流', workflow_distill: '工作流提炼',
};
const MONTHS = 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec'.split(' ');
// The calendar and its legend must use the same ordered intensity scale.
const HEATMAP_FILLS = [
  'var(--usage-empty)', 'var(--usage-low)', 'var(--usage-medium)', 'var(--usage-high)', 'var(--usage-peak)',
] as const;

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(n);
}

function formatWan(n: number): string {
  if (n >= 100_000_000) return `${(n / 100_000_000).toFixed(2)} 亿`;
  if (n >= 10_000) return `${(n / 10_000).toFixed(1)} 万`;
  return n.toLocaleString('zh-CN');
}

interface Props {
  activeBotName: string;
  currentUsage: ContextUsageSnapshot;
  overview: UsageOverview;
  backends: Record<string, BackendSettings>;
  onOpenContextInspector?: () => void;
}
export function UsageSettingsTab({ activeBotName, currentUsage, overview, backends, onOpenContextInspector }: Props) {
  const { t, en, calls, days: dayCount } = useUsageText();
  const reduced = useReducedMotionConfig();
  const format = en ? formatCompact : formatWan;
  const reading = (n: number, coverage?: UsageCoverage, formatter = formatCompact) => {
    if (!coverage || coverage === 'missing' || !Number.isSafeInteger(n)) return '—';
    return formatter(n) + (coverage !== 'partial' ? '' : en ? ' (partial)' : '（部分）');
  };
  const activityLabel = (cell: Pick<HeatmapCell, 'calls' | 'tokens' | 'coverage'>) => {
    if (!cell.calls) return t('暂无调用');
    if (cell.coverage === 'missing') return t('未上报');
    return reading(cell.tokens, cell.coverage, format) + ' tokens';
  };
  const [activityView, setActivityView] = useState<ActivityView>('daily');
  const [hoveredCell, setHoveredCell] = useState<HeatmapCell | null>(null);
  const [hoveredWeekIdx, setHoveredWeekIdx] = useState<number | null>(null);

  const [period, setPeriod] = useState<UsagePeriod>('7d');
  const [metric, setMetric] = useState<UsageMetric>('tokens');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [hoveredDate, setHoveredDate] = useState<string | null>(null);

  const { heatmap, MONTH_LABELS } = useMemo(() => {
    const peak = Math.max(1, ...overview.activity.map(d => d.tokens ?? 0));
    const heatmap: HeatmapCell[][] = [];
    const names: string[] = [];
    for (const day of overview.activity) {
      const tokens = day.tokens ?? 0;
      const monthIndex = Number(day.date.slice(5, 7)) - 1;
      const month = en ? MONTHS[monthIndex] : (monthIndex + 1) + '月';
      if (names.at(-1) !== month) names.push(month);
      // The host already supplies local calendar dates. Read their ISO weekdays
      // without applying the browser offset a second time.
      if (!heatmap.length || new Date(day.date).getUTCDay() === 1) heatmap.push([]);
      heatmap.at(-1)!.push({ source: day, dateLabel: day.date, ...summarizeActivity([day]),
        level: Math.ceil(4 * tokens / peak) as HeatmapCell['level'] });
    }
    return { heatmap, MONTH_LABELS: names.slice(0,12) };
  }, [overview, en]);

  const headlineStats = useMemo(() => ({
    ...summarizeActivity(overview.activity),
    ...streakBounds(overview.activity),
    peak: Math.max(0, ...overview.activity.map(day => day.tokens ?? 0)),
    longestSessionMin: overview.longestTurnMs == null ? null : Math.ceil(overview.longestTurnMs / 60000),
  }), [overview]);

  const noReadings = headlineStats.coverage === 'missing' || !Number.isSafeInteger(headlineStats.tokens);
  const streak = (days: number, possible: number) =>
    noReadings || (!days && possible) ? '—' : (days < possible ? '≥ ' : '') + dayCount(days);
  const annualTotal = noReadings ? '—' : format(headlineStats.tokens);
  const weeklyRollup = useMemo(() => {
    const recent16 = heatmap.slice(-16);
    return recent16.map((col, i) => ({
      idx: i,
      label: col[0].dateLabel,
      range: col[0].dateLabel + ' – ' + col.at(-1)!.dateLabel,
      ...summarizeActivity(col.map(cell => cell.source)),
    }));
  }, [heatmap]);

  const maxWeeklyTokens = Math.max(
    1,
    ...weeklyRollup.map((w) => w.tokens)
  );

  const cumulativePoints = useMemo(() => {
    let acc = 0;
    return heatmap.map((col, idx) => {
      acc += col.reduce((s, c) => s + c.tokens, 0);
      return { idx, label: col.at(-1)!.dateLabel, cumulative: acc };
    });
  }, [heatmap]);

  const days = useMemo<UsageDayPoint[]>(() => overview.activity.slice(period === '7d' ? -7 : -30).map(day => {
    const sums = (overview.breakdown[day.date] ?? []).reduce(addDetail, emptyUsage());
    if (sums.coverage && day.tokens == null) sums.coverage = { ...sums.coverage, total: 'missing' };
    return { ...sums, date: day.date, calls: day.calls, total: day.tokens ?? 0,
      shortLabel: day.date === overview.activity.at(-1)?.date ? t('今天') : day.date.slice(5).replace('-', '/') };
  }), [overview, period, en]);
  const { modelRows, assistantRows, legacy, gaps, hasConnection } = useMemo(() => {
    const models = new Map<string, ModelUsageBreakdown>();
    const actors = new Map<string, UsageTotals & {id:string; name:string}>();
    let legacy = false, gaps = false, hasConnection = false;
    for (const day of days) {
      if (selectedDate && selectedDate !== day.date) continue;
      for (const detail of overview.breakdown[day.date] ?? []) {
        if (!detail.coverage) legacy = true;
        else if (Object.values(detail.coverage).some(state => state !== 'complete')) gaps = true;
        const def = detail.backend && Object.hasOwn(backends, detail.backend) ? backends[detail.backend] : undefined;
        hasConnection ||= !!def;
        const id = JSON.stringify([detail.backend, detail.model]);
        const model = detail.model ?? t('未记录模型');
        const provider = def?.label ?? detail.backend ?? t('未记录连接');
        const row: ModelUsageBreakdown = models.get(id) ?? { id, model, provider, brand: resolveBrandKey(provider + ' ' + model),
          kind: !def || def.kind === 'plugin' ? undefined : def.subscription ? 'subscription'
            : def.kind === 'codex' || def.baseUrl === 'opencode://local' ? 'cli' : 'api',
          ...emptyUsage() };
        addDetail(row, detail);
        models.set(id, row);
        const actor = actors.get(detail.purpose) ?? { id: detail.purpose, name: t(purposes[detail.purpose]), ...emptyUsage() };
        addDetail(actor, detail);
        actors.set(actor.id, actor);
      }
    }
    return {
      legacy, gaps, hasConnection,
      modelRows: [...models.values()].sort((a, b) => b.total - a.total),
      assistantRows: [...actors.values()].sort((a, b) => b.total - a.total),
    };
  }, [overview, days, selectedDate, backends, en]);
  const maxValue = useMemo(() => {
    const vals = days.map((d) =>
      metric === 'tokens' ? d.total : d.calls
    );
    return Math.max(1, ...vals);
  }, [days, metric]);

  const focusedDay = useMemo(() => {
    const target = hoveredDate ?? selectedDate;
    return target ? days.find((d) => d.date === target) ?? null : null;
  }, [days, hoveredDate, selectedDate]);
  const totalModelTokens = useMemo(
    () =>
      Math.max(
        1,
        modelRows.reduce(
          (acc, m) => acc + m.total,
          0
        )
      ),
    [modelRows]
  );
  const maxAssistantTokens = Math.max(
    1,
    ...assistantRows.map((a) => a.total)
  );

  const dayLabel = (day: UsageDayPoint) => {
    if (metric === 'calls') return calls(day.calls);
    if (!day.calls) return t('暂无调用');
    if (!day.coverage || day.coverage.total === 'missing') {
      return day.coverage && day.coverage.cached !== 'missing'
        ? t('总量未上报') + ' · ' + t('缓存') + ' ' + reading(day.reported.cached, day.coverage.cached) : t('未上报');
    }
    return [reading(day.total, day.coverage.total) + ' tokens',
      t('缓存') + ' ' + reading(day.reported.cached, day.coverage.cached),
      t('输出') + ' ' + reading(day.reported.output, day.coverage.output)].join(' · ');
  };
  const liveInput = currentUsage.inputTokens ?? 0;
  const liveCap = currentUsage.capacity ?? 0;
  const livePct = Math.min(
    100,
    Math.round((liveInput / Math.max(1, liveCap)) * 100)
  );

  // Build SVG path for cumulative view
  const cumMax = Math.max(
    1,
    cumulativePoints[cumulativePoints.length - 1]?.cumulative ?? 1
  );
  const cumSvgLine = cumulativePoints
    .map((pt, i) => {
      const x = (i / Math.max(1, cumulativePoints.length - 1)) * 560;
      const y = 84 - (pt.cumulative / cumMax) * 74;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${y.toFixed(1)}`;
    })
    .join(' ');
  const cumSvgArea = `${cumSvgLine} L560,88 L0,88 Z`;

  return (
    <div className="settings-usage">
      {/* 1. Five-Metric Overview Strip */}
      <div className="usage-summary">
        {[
          { label: t('近 365 天 Token 数'), value: noReadings ? t(headlineStats.calls ? '未上报' : '暂无调用') : annualTotal },
          { label: t('峰值 Token 数'), value: noReadings ? '—' : format(headlineStats.peak) },
          {
            label: t('最长主会话调用'),
            value: headlineStats.longestSessionMin == null ? '—' : headlineStats.longestSessionMin + (en ? ' min' : ' 分钟'),
          },
          {
            label: t('当前连续天数'),
            value: streak(headlineStats.current, headlineStats.possible),
          },
          {
            label: t('最长连续天数'),
            value: streak(headlineStats.longest, headlineStats.possibleLongest),
          },
        ].map(stat => (
          <div key={stat.label}>
            <div
              style={{
                fontSize: 15.5,
                fontWeight: 650,
                color: 'var(--settings-ink)',
                fontVariantNumeric: 'tabular-nums',
                letterSpacing: '-0.02em',
              }}
            >
              {stat.value}
            </div>
            <div style={{ fontSize: 11, color: 'var(--settings-muted)', marginTop: 4 }}>
              {stat.label}
            </div>
          </div>
        ))}
      </div>

      {/* 2. Token Activity Heatmap Card (每日 / 每周 / 累计) */}
      <div
        style={{
          background: 'var(--settings-paper)',
          border: '1px solid var(--settings-line)',
          borderRadius: 16,
          padding: '14px 16px 13px',
          boxShadow: '0 1px 3px rgba(0, 0, 0, 0.018)',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            marginBottom: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
            <span style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--settings-ink)' }}>
              {t('Token 活动')}
            </span>
            {activityView === 'daily' && hoveredCell && (
              <span
                style={{
                  fontSize: 11.2,
                  color: 'var(--settings-ink)',
                  background: 'var(--settings-track)',
                  padding: '2px 8px',
                  borderRadius: 999,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {hoveredCell.dateLabel} ·{' '}
                {activityLabel(hoveredCell)}
              </span>
            )}
            {activityView === 'weekly' && hoveredWeekIdx !== null && (
              <span
                style={{
                  fontSize: 11.2,
                  color: 'var(--settings-ink)',
                  background: 'var(--settings-track)',
                  padding: '2px 8px',
                  borderRadius: 999,
                  fontVariantNumeric: 'tabular-nums',
                }}
              >
                {weeklyRollup[hoveredWeekIdx]?.range} ·{' '}
                {activityLabel(weeklyRollup[hoveredWeekIdx])}
              </span>
            )}
          </div>

          <RoppoSegmented
            id="token-activity-mode"
            value={activityView}
            onChange={(v) => setActivityView(v as ActivityView)}
            items={[
              { value: 'daily', label: t('每日') },
              { value: 'weekly', label: t('每周') },
              { value: 'cumulative', label: t('累计') },
            ]}
          />
        </div>

        {/* Daily 50-week × 7-day Heatmap */}
        {activityView === 'daily' && (
          <div>
            <div
              onMouseLeave={() => setHoveredCell(null)}
              style={{
                display: 'grid',
                gridTemplateColumns: `repeat(${heatmap.length}, minmax(0, 1fr))`,
                gap: 2.5,
              }}
            >
              {heatmap.map((col, wIdx) => (
                <div
                  key={wIdx}
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    justifyContent: wIdx === 0 ? 'flex-end' : 'flex-start',
                    gap: 2.5,
                  }}
                >
                  {col.map((cell, dIdx) => (
                    <span
                      key={dIdx}
                      data-usage-level={cell.level}
                      onMouseEnter={() => setHoveredCell(cell)}
                      title={cell.dateLabel + ' · ' + activityLabel(cell)}
                      data-readings={cell.calls ? cell.coverage : undefined}
                      style={{
                        width: '100%',
                        aspectRatio: '1 / 1',
                        borderRadius: 2.5,
                        background: HEATMAP_FILLS[cell.level],
                        display: 'block',
                        transition: 'transform 120ms ease',
                      }}
                    />
                  ))}
                </div>
              ))}
            </div>

            {/* Months + Activity Legend */}
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                marginTop: 8,
                gap: 8,
              }}
            >
              <div className="usage-months">
                {MONTH_LABELS.map((m) => (
                  <span key={m}>{m}</span>
                ))}
              </div>
              <div
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 3,
                  fontSize: 10.5,
                  color: 'var(--settings-muted)',
                  marginLeft: 10,
                  flexShrink: 0,
                }}
              >
                <span>{t('少')}</span>
                {([0, 1, 2, 3, 4] as const).map((lvl) => (
                  <span
                    key={lvl}
                    data-legend-level={lvl}
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: 2,
                      background: HEATMAP_FILLS[lvl],
                      display: 'inline-block',
                    }}
                  />
                ))}
                <span>{t('多')}</span>
              </div>
            </div>
          </div>
        )}

        {/* Weekly Rollup Bars */}
        {activityView === 'weekly' && (
          <div>
            <div
              onMouseLeave={() => setHoveredWeekIdx(null)}
              style={{
                height: 92,
                display: 'grid',
                gridTemplateColumns: `repeat(${weeklyRollup.length}, minmax(0, 1fr))`,
                gap: 6,
                alignItems: 'end',
                borderBottom: '1px solid var(--settings-line)',
                paddingBottom: 6,
              }}
            >
              {weeklyRollup.map((w) => {
                const h = w.tokens === 0 ? 0 : Math.max(
                  6,
                  Math.round((w.tokens / maxWeeklyTokens) * 100)
                );
                const dimmed =
                  hoveredWeekIdx !== null && hoveredWeekIdx !== w.idx;
                return (
                  <div
                    key={w.idx}
                    onMouseEnter={() => setHoveredWeekIdx(w.idx)}
                    title={w.range + ' · ' + activityLabel(w)}
                    style={{
                      height: '100%',
                      display: 'flex',
                      alignItems: 'flex-end',
                      opacity: dimmed ? 0.35 : 1,
                      transition: 'opacity 140ms ease',
                      cursor: 'pointer',
                    }}
                  >
                    <div
                      style={{
                        width: '100%',
                        height: `${h}%`,
                        borderRadius: '5px 5px 2px 2px',
                        background:
                          w.idx === weeklyRollup.length - 1
                            ? 'var(--usage-input)'
                            : 'var(--usage-cache)',
                      }}
                    />
                  </div>
                );
              })}
            </div>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                marginTop: 6,
                fontSize: 10.8,
                color: 'var(--settings-muted)',
              }}
            >
              <span>{weeklyRollup[0]?.label}</span>
              <span>{weeklyRollup[Math.floor(weeklyRollup.length / 2)]?.label}</span>
              <span>{t('本周')}</span>
            </div>
          </div>
        )}

        {/* Cumulative Trajectory Curve */}
        {activityView === 'cumulative' && (
          <div>
            <svg
              viewBox="0 0 560 92"
              width="100%"
              height={92}
              preserveAspectRatio="none"
              style={{ display: 'block' }}
            >
              <defs>
                <linearGradient id="cumGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="var(--settings-ink)" stopOpacity="0.14" />
                  <stop offset="100%" stopColor="var(--settings-ink)" stopOpacity="0.01" />
                </linearGradient>
              </defs>
              {!noReadings && <path d={cumSvgArea} fill="url(#cumGrad)" />}
              {!noReadings && <path
                d={cumSvgLine}
                fill="none"
                stroke="var(--settings-ink)"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />}
            </svg>
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                marginTop: 4,
                fontSize: 10.8,
                color: 'var(--settings-muted)',
                fontVariantNumeric: 'tabular-nums',
              }}
            >
              <span>{t('近 365 天')}</span>
              <span>{t('当前总计')} {annualTotal}{!noReadings && ' tokens'}</span>
            </div>
          </div>
        )}
      </div>

      {headlineStats.coverage === 'partial' && <p className="usage-coverage-note">{t('部分用量缺失，仅统计已上报的 Token。')}</p>}

      {/* 3. Live Current Session Context Link Banner */}
      <div className="usage-context">
        <div style={{ minWidth: 0, flex: '1 1 190px' }}>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 7,
              flexWrap: 'wrap',
            }}
          >
            <span
              style={{
                width: 7,
                height: 7,
                borderRadius: 999,
                background: 'var(--settings-ink)',
                display: 'inline-block',
              }}
            />
            <span style={{ fontSize: 12.6, fontWeight: 600, color: 'var(--settings-ink)' }}>
              {t('当前会话上下文')} · {activeBotName}
            </span>
            {currentUsage.model && <span className="usage-context-model">{currentUsage.model}</span>}
          </div>
          <div
            style={{
              fontSize: 11.5,
              color: 'var(--settings-muted)',
              marginTop: 2,
              fontVariantNumeric: 'tabular-nums',
            }}
          >
            {liveCap ? (currentUsage.inputTokens == null ? t('窗口上限') + ' ' + liveCap.toLocaleString() + ' tokens'
              : t('窗口占用') + ' ' + liveInput.toLocaleString() + ' / ' + liveCap.toLocaleString() + ' (' + livePct + '%)')
              : currentUsage.inputTokens != null ? t('已用') + ' ' + liveInput.toLocaleString() + ' tokens · ' + t('窗口上限未知') : t('暂无上下文窗口数据')}
            {currentUsage.previous && ' · ' + t('上次记录')}
            {currentUsage.preflight && ' · ' + t('发送前计数')}
            {currentUsage.capacitySource && ' · ' + t(contextWindowLabel(currentUsage.capacitySource) ?? '')}
            {!currentUsage.preflight && (currentUsage.inputTokens != null || currentUsage.cachedInputTokens != null) &&
              ' · ' + t('缓存命中') + ' ' + (currentUsage.cachedInputTokens == null ? t('未上报') : formatCompact(currentUsage.cachedInputTokens))}
          </div>
        </div>

        <RoppoButton
          variant="outline"
          size="sm"
          icon={<ArrowUpRight size={13} />}
          onClick={onOpenContextInspector} disabled={!onOpenContextInspector}
        >
          {t('打开上下文明细')}
        </RoppoButton>
      </div>

      {/* 4. Interactive Daily Bar Chart (Period + Metric Switcher) */}
      <div
        style={{
          background: 'var(--settings-paper)',
          border: '1px solid var(--settings-line)',
          borderRadius: 16,
          padding: '14px 16px 12px',
        }}
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 8,
            marginBottom: 12,
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
            <RoppoSegmented
              id="usage-period"
              value={period}
              onChange={(v) => {
                setPeriod(v as UsagePeriod);
                setHoveredDate(null);
                setSelectedDate(null);
              }}
              items={[
                { value: '7d', label: t('近 7 天') },
                { value: '30d', label: t('近 30 天') },
              ]}
            />
            {selectedDate && (
              <motion.button
                type="button"
                title={selectedDate}
                aria-label={t('清除日期筛选') + ' · ' + selectedDate}
                initial={reduced ? false : { opacity: 0, scale: 0.9 }}
                animate={{ opacity: 1, scale: 1 }}
                whileTap={reduced ? undefined : { scale: 0.95 }}
                onClick={() => setSelectedDate(null)}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  height: 26,
                  padding: '0 9px',
                  borderRadius: 999,
                  background: 'var(--settings-ink)',
                  color: 'var(--settings-paper)',
                  fontSize: 11.5,
                  fontWeight: 500,
                }}
              >
                <span>{selectedDate.slice(5).replace('-', '/')}</span>
                <X size={11.5} />
              </motion.button>
            )}
          </div>

          <RoppoSegmented
            id="usage-metric"
            value={metric}
            onChange={(v) => setMetric(v as UsageMetric)}
            items={[
              { value: 'tokens', label: 'Token' },
              { value: 'calls', label: t('调用次数') },
            ]}
          />
        </div>

        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '4px 10px',
            flexWrap: 'wrap',
            marginBottom: 10,
            minHeight: 20,
          }}
        >
          <span style={{ fontSize: 12.2, fontWeight: 600, color: 'var(--settings-muted)' }}>
            {t(metric === 'tokens' ? '输入 / 输出 / 缓存明细' : '模型调用次数')}
          </span>
          {focusedDay ? (
            <span
              className="usage-day-reading"
              style={{
                fontSize: 11.4,
                color: 'var(--settings-ink)',
                fontVariantNumeric: 'tabular-nums',
                background: 'var(--settings-track)',
                padding: '2px 9px',
                borderRadius: 10,
              }}
            >
              {focusedDay.shortLabel} ·{' '}
              {dayLabel(focusedDay)}
            </span>
          ) : (
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '4px 10px',
                flexWrap: 'wrap',
                fontSize: 11,
                color: 'var(--settings-muted)',
              }}
            >
              {metric === 'tokens' ? (
                <>
                  {days.some(day => day.unsplit > 0) && <LegendDot color="var(--usage-unsplit)" label={t('未拆分')} />}
                  <LegendDot color="var(--usage-input)" label={t('其他输入')} />
                  <LegendDot color="var(--usage-output)" label={t('输出')} />
                  <LegendDot color="var(--usage-cache)" label={t('缓存命中')} />
                </>
              ) : (
                <LegendDot color="var(--usage-input)" label={t('调用次数')} />
              )}
            </div>
          )}
        </div>

        <div
          onMouseLeave={() => setHoveredDate(null)}
          className="usage-days" role="group" aria-label={t('按日期查看用量')}
          style={{
            height: 110,
            display: 'grid',
            gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))`,
            gap: period === '7d' ? 10 : 3,
            alignItems: 'end',
            paddingTop: 4,
            borderBottom: '1px solid var(--settings-line)',
            paddingBottom: 6,
          }}
        >
          {days.map((d, i) => {
            const val = metric === 'tokens' ? d.total : d.calls;
            const pct = !val ? 0 : Math.max(4, Math.round((val / maxValue) * 100));
            const isSelected = selectedDate === d.date;
            const isHovered = hoveredDate === d.date;
            const dimmed =
              (hoveredDate !== null && !isHovered) ||
              (hoveredDate === null && selectedDate !== null && !isSelected);


            return (
              <button
                key={d.date}
                type="button"
                className="usage-day"
                data-empty={metric === 'tokens' && d.calls && !val ? d.coverage?.total : undefined}
                aria-pressed={isSelected}
                tabIndex={isSelected || (!selectedDate && i === days.length - 1) ? 0 : -1}
                onKeyDown={event => {
                  const next = event.key === 'ArrowLeft' ? i - 1 : event.key === 'ArrowRight' ? i + 1
                    : event.key === 'Home' ? 0 : event.key === 'End' ? days.length - 1 : undefined;
                  if (next === undefined || event.altKey || event.metaKey || event.ctrlKey) return;
                  event.preventDefault();
                  event.currentTarget.parentElement?.querySelectorAll('button')[next]?.focus();
                }}
                onFocus={() => setHoveredDate(d.date)}
                onBlur={() => setHoveredDate(null)}
                onMouseEnter={() => setHoveredDate(d.date)}
                onClick={() =>
                  setSelectedDate((cur) => (cur === d.date ? null : d.date))
                }
                title={d.shortLabel + ' · ' + dayLabel(d)}
                aria-label={d.date + ' · ' + dayLabel(d)}
                style={{
                  height: '100%',
                  display: 'flex',
                  alignItems: 'flex-end',
                  justifyContent: 'center',
                  opacity: dimmed ? 0.35 : 1,
                }}
              >
                <motion.div
                  layout={!reduced}
                  transition={ROPPO_SPRING_SNAPPY}
                  style={{
                    width: period === '7d' ? '62%' : '82%',
                    maxWidth: 34,
                    height: `${pct}%`,
                    borderRadius:
                      period === '7d' ? '7px 7px 3px 3px' : '4px 4px 2px 2px',
                    overflow: 'hidden',
                    display: 'flex',
                    flexDirection: 'column',
                    boxShadow: isSelected ? '0 0 0 2px var(--settings-focus)' : undefined,
                  }}
                >
                  {metric === 'tokens' ? (
                    <>
                      {d.unsplit > 0 && <span style={{flexGrow: d.unsplit, background: 'var(--usage-unsplit)'}} />}
                      <span
                        style={{
                          flexGrow: d.cachedTokens,
                          background: 'var(--usage-cache)',
                          display: 'block',
                        }}
                      />
                      <span
                        style={{
                          flexGrow: d.outputTokens,
                          background: 'var(--usage-output)',
                          display: 'block',
                        }}
                      />
                      <span
                        style={{
                          flexGrow: d.inputTokens,
                          background: 'var(--usage-input)',
                          display: 'block',
                        }}
                      />
                    </>
                  ) : (
                    <span
                      style={{
                        flex: 1,
                        background: 'var(--usage-input)',
                        display: 'block',
                      }}
                    />
                  )}
                </motion.div>
              </button>
            );
          })}
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            marginTop: 6,
            fontSize: 11,
            color: 'var(--settings-muted)',
            fontVariantNumeric: 'tabular-nums',
          }}
        >
          {period === '7d'
            ? days.map((d) => (
                <span key={d.date} style={{ flex: 1, textAlign: 'center' }}>
                  {d.shortLabel}
                </span>
              ))
            : [0, 7, 14, 21, 29].map((i) => (
                <span key={i}>{days[i]?.shortLabel}</span>
              ))}
        </div>
      </div>

      {(legacy || gaps) && <p className="usage-coverage-note">
        {t(legacy ? '旧版记录无法区分明细中的零值和缺失值，均显示为 —。' : '— 表示没有明细，部分数据仅统计已上报的值。')}
      </p>}

      {/* 5. Model Breakdown */}
      <div>
        <div
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--settings-muted)',
            marginBottom: 8,
            padding: '0 2px',
            display: 'flex',
            alignItems: 'baseline',
            flexWrap: 'wrap',
            gap: '2px 10px',
          }}
        >
          {t('按模型与连接拆解')}
          {hasConnection && <span style={{ fontSize: 11.5, fontWeight: 400 }}>{t('连接名称和类型来自当前设置')}</span>}
        </div>
        <div
          style={{
            background: 'var(--settings-paper)',
            border: '1px solid var(--settings-line)',
            borderRadius: 16,
          }}
        >
          {!modelRows.length && <p className="settings-loading">{t('这个时间范围内还没有模型调用')}</p>}
          {modelRows.map((m, idx) => {
            const total = m.total;
            const share = Math.round((total / totalModelTokens) * 100);
            return (
              <div
                key={m.id}
                style={{
                  padding: '12px 15px',
                  borderTop: idx > 0 ? '1px solid var(--settings-line)' : undefined,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                }}
              >
                <div className="usage-model-info">
                  <div className="usage-model-name">
                    <BrandMark brand={m.brand} size={17} />
                    <div>
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 6,
                          flexWrap: 'wrap',
                        }}
                      >
                        <span
                          style={{
                            fontSize: 13,
                            fontWeight: 600,
                            color: 'var(--settings-ink)',
                            fontFamily: 'SF Mono, ui-monospace, monospace',
                          }}
                        >
                          {m.model}
                        </span>
                        {m.kind && <ConnectionTypeBadge kind={m.kind} />}
                      </div>
                      <div
                        style={{
                          fontSize: 11.5,
                          color: 'var(--settings-muted)',
                          marginTop: 1,
                        }}
                      >
                        {m.provider} · {calls(m.calls)}
                      </div>
                    </div>
                  </div>
                  <div className="usage-model-count"
                    style={{
                      textAlign: 'right',
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    <div
                      style={{
                        fontSize: 13,
                        fontWeight: 600,
                        color: 'var(--settings-ink)',
                      }}
                    >
                      {m.coverage?.total === 'missing' ? t('未上报') : reading(total, m.coverage?.total)}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--settings-muted)' }}>
                      {t('输入')} {reading(m.reported.input, m.coverage?.input)} ·{' '}
                      {t(m.coverage?.input === 'complete' ? '其中缓存' : '缓存')} {reading(m.reported.cached, m.coverage?.cached)}
                    </div>
                  </div>
                </div>
                <div
                  style={{
                    height: 5,
                    borderRadius: 999,
                    background: 'var(--settings-track)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${share}%`,
                      height: '100%',
                      borderRadius: 999,
                      background: 'var(--usage-input)',
                    }}
                  />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* 6. Assistant Breakdown */}
      <div>
        <div
          style={{
            fontSize: 12,
            fontWeight: 600,
            color: 'var(--settings-muted)',
            marginBottom: 8,
            padding: '0 2px',
          }}
        >
          {t('按助理角色与任务拆解')}
        </div>
        <div
          style={{
            background: 'var(--settings-paper)',
            border: '1px solid var(--settings-line)',
            borderRadius: 16,
            padding: '6px 0',
          }}
        >
          {!assistantRows.length && <p className="settings-loading">{t('暂无角色用量')}</p>}
          {assistantRows.map((a, idx) => {
            const barPct = Math.round(
              (a.total / maxAssistantTokens) * 100
            );
            return (
              <div
                key={a.id}
                style={{
                  padding: '9px 15px',
                  borderTop: idx > 0 ? '1px solid var(--settings-line)' : undefined,
                  display: 'grid',
                  gridTemplateColumns: 'minmax(78px, 116px) minmax(16px, 1fr) auto',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <span
                  style={{
                    fontSize: 12.6,
                    fontWeight: 550,
                    color: 'var(--settings-ink)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  {a.name}
                </span>
                <div
                  style={{
                    height: 6,
                    borderRadius: 999,
                    background: 'var(--settings-track)',
                    overflow: 'hidden',
                  }}
                >
                  <div
                    style={{
                      width: `${barPct}%`,
                      height: '100%',
                      borderRadius: 999,
                      background: idx === 0 ? 'var(--usage-input)' : 'var(--usage-cache)',
                    }}
                  />
                </div>
                <span
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--settings-ink)',
                    textAlign: 'right',
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  {a.coverage?.total === 'missing' ? t('未上报') : reading(a.total, a.coverage?.total)}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
};

const LegendDot: React.FC<{ color: string; label: string }> = ({
  color,
  label,
}) => (
  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, whiteSpace: 'nowrap' }}>
    <span
      style={{
        width: 7,
        height: 7,
        borderRadius: 999,
        background: color,
        display: 'inline-block',
      }}
    />
    {label}
  </span>
);
