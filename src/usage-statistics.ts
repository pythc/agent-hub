import { normalizeUsage, type ModelUsage } from './model-usage.ts'
import { mergeUsageReadings } from './usage-contract.ts'
import type { ModelUsageVolume, UsageDay, UsagePeriod, UsageStatistics, UsageVolume, UsageOverview, UsageDetail } from './usage-contract.ts'
import type { UsageRecord } from './usage-ledger.ts'

export function isUsageTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', {timeZone: value})
    return true
  } catch {
    return false
  }
}

const dayMs = 86_400_000

export function usageCalendar(period: UsagePeriod | 365, timeZone: string, now: number) {
  const formatter = new Intl.DateTimeFormat('en', {timeZone, year: 'numeric', month: '2-digit', day: '2-digit'})
  const localDate = (at: number) => {
    const parts = Object.fromEntries(formatter.formatToParts(at).map(part => [part.type, part.value]))
    return parts.year + '-' + parts.month + '-' + parts.day
  }
  const first = Date.parse(localDate(now) + 'T00:00:00Z') - (period - 1) * dayMs
  const dates = Array.from({length: period}, (_, index) => new Date(first + index * dayMs).toISOString().slice(0, 10))
  // Calendar keys, not elapsed 24-hour windows. Pad the SQL cutoff for the local offset.
  return {localDate, dates, since: first - dayMs, now}
}

const emptyVolume = (): UsageVolume => ({calls: 0, incompleteCalls: 0, tokens: null})
const emptyTokens = () => ({total: 0, input: 0, output: 0, unsplit: 0})

function collectReadings(row: UsageDetail, usage?: ModelUsage, split = true) {
  // A reported total and one component do not give a complete split.
  // Preserve the measured component without inventing the remainder.
  const withinTotal = (n?: number) =>
    n === undefined || (usage?.totalTokens !== undefined && n > usage.totalTokens) ? undefined : n
  const input = withinTotal(usage?.inputTokens)
  const output = withinTotal(usage?.outputTokens)
  const cache = withinTotal(usage?.cachedInputTokens)
  row.coverage = mergeUsageReadings(row.coverage, {
    total: usage?.totalTokens !== undefined ? 'complete' : input !== undefined || output !== undefined ? 'partial' : 'missing',
    input: input !== undefined ? 'complete' : 'missing',
    output: output !== undefined ? 'complete' : 'missing',
    cached: cache !== undefined ? 'complete' : 'missing',
  })
  if (split && input !== undefined) {
    row.cached += cache ?? 0
    row.input += input - (cache ?? 0)
  } else if (cache !== undefined || (!split && (input !== undefined || output !== undefined))) {
    const extra = row.unallocated ??= {input:0, cached:0, output:0}
    extra.cached += cache ?? 0
    if (!split) {
      extra.input += input ?? 0
      extra.output += output ?? 0
    }
  }
}

function callVolume(record: UsageRecord, row?: UsageDetail): UsageVolume {
  const steps = Object.values(record.steps ?? {})
  const volume: UsageVolume = {calls: 1, incompleteCalls: steps.length ? 0 : 1, tokens: null}
  if (row && !steps.length) collectReadings(row)
  for (const step of steps) {
    const usage = normalizeUsage(step)
    const unsplit = usage?.inputTokens === undefined || usage.outputTokens === undefined ? usage?.totalTokens : undefined
    if (row) collectReadings(row, usage, unsplit === undefined)
    if (usage?.totalTokens === undefined) volume.incompleteCalls = 1
    if (!usage || (usage.totalTokens === undefined && usage.inputTokens === undefined && usage.outputTokens === undefined)) continue
    const tokens = volume.tokens ??= emptyTokens()
    tokens.total += usage.totalTokens ?? ((usage.inputTokens ?? 0) + (usage.outputTokens ?? 0))
    // Cached input and reasoning output are already part of their parent counts.
    if (unsplit === undefined) {
      tokens.input += usage.inputTokens ?? 0
      tokens.output += usage.outputTokens ?? 0
    } else {
      tokens.unsplit += unsplit
    }
  }
  if (row) {
    row.calls++
    if (volume.tokens) {
      row.output += volume.tokens.output
      row.unsplit += volume.tokens.unsplit
      row.total = (row.total ?? 0) + volume.tokens.total
    }
  }
  return volume
}

function addVolume(target: UsageVolume, addition: UsageVolume) {
  target.calls += addition.calls
  target.incompleteCalls += addition.incompleteCalls
  if (addition.tokens) {
    const tokens = target.tokens ??= emptyTokens()
    tokens.total += addition.tokens.total
    tokens.input += addition.tokens.input
    tokens.output += addition.tokens.output
    tokens.unsplit += addition.tokens.unsplit
  }
}

function addModel(models: Map<string | null, ModelUsageVolume>, model: string | null, volume: UsageVolume) {
  let entry = models.get(model)
  if (!entry) models.set(model, entry = {model, ...emptyVolume()})
  addVolume(entry, volume)
}

function safeVolume(volume: UsageVolume) {
  if (volume.tokens && !Number.isSafeInteger(volume.tokens.total)) {
    volume.tokens = null
    volume.incompleteCalls = volume.calls
  }
}

export function aggregateUsage(records: UsageRecord[], calendar: ReturnType<typeof usageCalendar>): UsageStatistics {
  const total = emptyVolume()
  const models = new Map<string | null, ModelUsageVolume>()
  const days = new Map(calendar.dates.map(date => [date, {
    volume: {date, ...emptyVolume(), models: []} satisfies UsageDay,
    models: new Map<string | null, ModelUsageVolume>(),
  }]))
  for (const record of records) {
    if (!Number.isFinite(record.at) || record.at < calendar.since || record.at > calendar.now) continue
    const day = days.get(calendar.localDate(record.at))
    if (!day) continue
    const volume = callVolume(record)
    const model = record.model?.trim().slice(0, 200) || null
    addVolume(day.volume, volume)
    addVolume(total, volume)
    addModel(day.models, model, volume)
    addModel(models, model, volume)
  }
  safeVolume(total)
  for (const volume of models.values()) safeVolume(volume)
  return {
    total,
    days: Array.from(days.values(), ({volume, models}) => {
      safeVolume(volume)
      for (const model of models.values()) safeVolume(model)
      return {...volume, models: [...models.values()]}
    }),
    models: [...models.values()],
  }
}

/** A single calendar for the heatmap and both trend windows. Never expose raw call identifiers. */
export function usageOverview(records: UsageRecord[], calendar: ReturnType<typeof usageCalendar>, period: UsagePeriod = 30): UsageStatistics {
  const lastMonth = calendar.dates.slice(-period)
  const activity = new Map(calendar.dates.map(date => [date, {date, ...emptyVolume()}]))
  const details = new Map(lastMonth.map(date => [date, new Map<string, UsageDetail>()]))
  let longestTurnMs: number | null = null
  const recent: UsageRecord[] = []
  for (const record of records) {
    if (!Number.isFinite(record.at) || record.at < calendar.since || record.at > calendar.now) continue
    const date = calendar.localDate(record.at)
    const day = activity.get(date)
    if (!day) continue
    if (record.purpose === 'direct' && record.endedAt != null &&
        record.endedAt >= record.at && record.endedAt <= calendar.now)
      longestTurnMs = Math.max(longestTurnMs ?? 0, record.endedAt - record.at)
    const group = details.get(date)
    if (!group) {
      addVolume(day, callVolume(record))
      continue
    }
    recent.push(record)
    const model = record.model?.trim().slice(0, 200) || null
    const backend = record.backend?.slice(0, 120) || null
    const purpose = record.purpose ?? 'auxiliary'
    const key = JSON.stringify([model, backend, purpose])
    const row = group.get(key) ?? {model, backend, purpose, calls:0, total:null, cached:0, input:0, output:0, unsplit:0}
    addVolume(day, callVolume(record, row))
    group.set(key, row)
  }
  for (const groups of details.values()) for (const row of groups.values()) {
    if (row.total !== null && !Number.isSafeInteger(row.total)) {
      row.total = null
      delete row.unallocated
      row.input = row.output = row.cached = row.unsplit = 0
      row.coverage = {total:'missing',input:'missing',output:'missing',cached:'missing'}
    }
  }
  const overview: UsageOverview = {
    activity: [...activity.values()].map(day => {
      safeVolume(day)
      return {date: day.date, calls: day.calls, tokens: day.tokens?.total ?? null,
        ...(day.incompleteCalls && {incompleteCalls: day.incompleteCalls})}
    }),
    longestTurnMs,
    breakdown: Object.fromEntries([...details].map(([date, groups]) => [date, [...groups.values()]])),
  }
  return {...aggregateUsage(recent, {...calendar, dates:lastMonth}), overview}
}
