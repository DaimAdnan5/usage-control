/** limits.ts: the pure half of the plan-limit meter. No `$`, no engine. */

/** A rate-limit window as `$.session.usage()` and `session.measure` report it. */
export type Window = { kind: string; percentUsed: number; resetsAt?: string }

/** The windows as last reported, and when (ms since the epoch). Kept in `$.store`. */
export type Reading = { at: number; windows: Window[] }

export type Limit = {
  kind: string
  label: string
  /** whole percent, as drawn */
  percent: number
  /** ms until the window resets; undefined when the API gave no time */
  leftMs?: number
}

export type LevelColor = 'green' | 'yellow' | 'red'

/** Percent at which a limit turns red and the second toast fires. */
export const CRITICAL = 95

export const WINDOWS: readonly (readonly [kind: string, label: string])[] = [
  ['five_hour', '5-hour'],
  ['seven_day', 'Weekly'],
]

/**
 * The plan windows in drawing order. A window whose reset time has passed
 * reads 0%: the last reading belongs to the window before it.
 */
export function limitsOf(windows: readonly Window[], now: number): Limit[] {
  return WINDOWS.flatMap(([kind, label]) => {
    const w = windows.find(x => x.kind === kind)
    if (!w) return []
    const at = w.resetsAt ? Date.parse(w.resetsAt) : NaN
    if (Number.isNaN(at)) return [{ kind, label, percent: Math.round(w.percentUsed) }]
    if (at <= now) return [{ kind, label, percent: 0 }]
    return [{ kind, label, percent: Math.round(w.percentUsed), leftMs: at - now }]
  })
}

/** "3d 4h", "2h 05m" or "12m". */
export function fmtLeft(ms: number): string {
  const mins = Math.max(1, Math.ceil(ms / 60_000))
  const d = Math.floor(mins / 1440)
  const h = Math.floor((mins % 1440) / 60)
  const m = mins % 60
  if (d > 0) return `${d}d ${h}h`
  return h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m}m`
}

/** A stored value as a Reading; undefined for anything else. */
export function asReading(v: unknown): Reading | undefined {
  if (typeof v !== 'object' || v === null) return undefined
  const { at, windows } = v as Partial<Reading>
  if (typeof at !== 'number' || !Array.isArray(windows) || windows.length === 0) return undefined
  const ok = windows.every(w => typeof w?.kind === 'string' && typeof w.percentUsed === 'number')
  return ok ? { at, windows } : undefined
}

/** "as of 3h 00m ago" once a reading is over ten minutes old. */
export function ageNote(at: number, now: number): string | undefined {
  return now - at > 600_000 ? `as of ${fmtLeft(now - at)} ago` : undefined
}

export function levelColor(percent: number, warn: number): LevelColor {
  if (percent >= CRITICAL) return 'red'
  return percent >= warn ? 'yellow' : 'green'
}

/** The highest threshold crossed between two readings; undefined when none was. */
export function crossed(before: number, after: number, warn: number): number | undefined {
  return [CRITICAL, warn].find(mark => before < mark && after >= mark)
}

/** One line for the status entry and the command's reply. */
export function summary(limits: readonly Limit[]): string {
  if (limits.length === 0) return 'No plan limits reported yet. They arrive with a reply on a Claude subscription.'
  return limits
    .map(l => `${l.label} ${l.percent}%${l.leftMs === undefined ? '' : `, resets in ${fmtLeft(l.leftMs)}`}`)
    .join(' · ')
}

export function warnPercent(v: unknown): number {
  return typeof v === 'number' && v > 0 && v <= 100 ? v : 80
}

/** An option that is zero or more, else its default. */
export function numberOr(v: unknown, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback
}
