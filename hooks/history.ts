/** history.ts: what past readings say. Pure: no `$`, no engine. */
import type { Window } from './limits.ts'

/** One change of the plan windows; times are ms since the epoch. */
export type Sample = { at: number; five: number; week: number; fiveReset?: number; weekReset?: number }

const MINUTE = 60_000
export const DAY = 86_400_000
const KEEP_MS = 8 * DAY
const KEEP_MAX = 4000
// reset times of one window can differ slightly between responses
const JITTER = 30 * MINUTE

const time = (iso: string | undefined): number | undefined => {
  const t = iso ? Date.parse(iso) : NaN
  return Number.isNaN(t) ? undefined : t
}

export const isSameWindow = (a: number | undefined, b: number | undefined) =>
  a === undefined || b === undefined || Math.abs(a - b) < JITTER

/** A sample of the windows; undefined unless both plan windows are there. */
export function sampleOf(windows: readonly Window[], at: number): Sample | undefined {
  const five = windows.find(w => w.kind === 'five_hour')
  const week = windows.find(w => w.kind === 'seven_day')
  if (!five || !week) return undefined
  return { at, five: five.percentUsed, week: week.percentUsed, fiveReset: time(five.resetsAt), weekReset: time(week.resetsAt) }
}

export function asHistory(v: unknown): Sample[] {
  if (!Array.isArray(v)) return []
  return v.filter(s => s && [s.at, s.five, s.week].every(n => typeof n === 'number' && Number.isFinite(n)))
}

/**
 * One window's next value: it only rises until it resets, so a lower or older
 * reading (another session reporting late) keeps the value already held.
 */
function step(was: number, wasReset: number | undefined, now: number, nowReset: number | undefined): [number, number | undefined] {
  if (isSameWindow(wasReset, nowReset)) return [Math.max(was, now), nowReset ?? wasReset]
  return (nowReset ?? 0) > (wasReset ?? 0) ? [now, nowReset] : [was, wasReset]
}

/** The history with a sample added; the same array when nothing moved. */
export function addSample(history: Sample[], next: Sample): Sample[] {
  const last = history[history.length - 1]
  if (!last) return [next]
  if (next.at < last.at) return history
  const [five, fiveReset] = step(last.five, last.fiveReset, next.five, next.fiveReset)
  const [week, weekReset] = step(last.week, last.weekReset, next.week, next.weekReset)
  const isUnmoved =
    five === last.five && week === last.week && isSameWindow(last.fiveReset, fiveReset) && isSameWindow(last.weekReset, weekReset)
  if (isUnmoved) return history
  return [...history, { at: next.at, five, week, fiveReset, weekReset }].filter(s => next.at - s.at < KEEP_MS).slice(-KEEP_MAX)
}

/**
 * When the 5-hour limit runs out at the pace of the last hour; undefined when
 * it resets first, or there is too little to go on (10 minutes and 2 points).
 */
export function runsOutAt(history: readonly Sample[], now: number): number | undefined {
  const last = history[history.length - 1]
  if (!last?.fiveReset || last.fiveReset <= now || last.five >= 100) return undefined
  const points = history.filter(s => isSameWindow(s.fiveReset, last.fiveReset))
  const cut = now - 60 * MINUTE
  const before = points.filter(s => s.at <= cut).at(-1)
  const from = before ? { at: cut, five: before.five } : points[0]
  if (!from) return undefined
  const elapsed = now - from.at
  const rise = last.five - from.five
  if (elapsed < 10 * MINUTE || rise < 2) return undefined
  const at = now + ((100 - last.five) / rise) * elapsed
  return at < last.fiveReset ? at : undefined
}

/** `used` is a share of the weekly limit; undefined before the first reading. */
export type DayUse = { start: number; used?: number }

/** Weekly-limit use per local calendar day, oldest first, today last. */
export function dailyUse(history: readonly Sample[], now: number, days = 7): DayUse[] {
  const today = new Date(now)
  const starts = Array.from({ length: days + 1 }, (_, i) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() - (days - 1) + i).getTime())
  const first = history[0]
  return starts.slice(0, days).map((start, i) => {
    const end = starts[i + 1] ?? now
    if (!first || first.at >= end) return { start }
    let used = 0
    history.forEach((s, j) => {
      const prev = history[j - 1]
      if (!prev || s.at < start || s.at >= end) return
      used += isSameWindow(prev.weekReset, s.weekReset) ? Math.max(0, s.week - prev.week) : s.week
    })
    return { start, used }
  })
}

/** Today's even share of what the week had left this morning, in percent of the weekly limit. */
export function dailyBudget(weekPercent: number, todayUsed: number, resetAt: number, dayStart: number): number {
  const left = 100 - Math.max(0, weekPercent - todayUsed)
  return Math.max(0, left) / Math.max(1, (resetAt - dayStart) / DAY)
}

/** Points of the 5-hour limit used between two samples; undefined across a reset. */
export function costBetween(from: Sample | undefined, to: Sample | undefined): number | undefined {
  if (!from || !to || !isSameWindow(from.fiveReset, to.fiveReset)) return undefined
  return Math.max(0, to.five - from.five)
}

/** "4:20pm", local time. */
export function fmtTime(at: number): string {
  const d = new Date(at)
  const h = d.getHours()
  return `${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}${h < 12 ? 'am' : 'pm'}`
}

export const fmtDay = (at: number) => ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][new Date(at).getDay()] ?? ''

export const fmtPoints = (n: number) => (n > 0 && n < 1 ? 'under 1%' : `${Math.round(n)}%`)

export function fmtTokens(n: number): string {
  if (n < 1000) return String(n)
  return n < 999_500 ? `${Math.round(n / 1000)}k` : `${(n / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`
}

/** Large by size, or close to full for the model's window. */
export const isLargeContext = (tokens: number, percent: number, warnTokens: number) => tokens >= warnTokens || percent >= 75
