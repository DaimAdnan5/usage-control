/**
 * Usage-Control: the 5-hour and weekly limits of a Claude subscription above the
 * prompt, whether they will last, and more in the /limits pane.
 *
 * The figures are the engine's own: `$.session.usage()` at the start, then
 * `session.measure`. They come with each API response, so the last reading and
 * eight days of changes are kept in `$.store`, which sessions on this machine
 * share: a new session shows them at once, and a 30-second clock picks up what
 * others wrote. Rules live in ./limits.ts and ./history.ts.
 *
 * Adapted from prompt-cache-control (claude-code-templates).
 */
import type { EngineInterface, Register, SessionContextUsage, SessionPromptCache } from 'claude-code'
import { addSample, asHistory, costBetween, dailyBudget, dailyUse, fmtDay, fmtPoints, fmtTime, fmtTokens, isLargeContext, isSameWindow, runsOutAt, sampleOf } from './history.ts'
import type { Sample } from './history.ts'
import { ageNote, asReading, CRITICAL, crossed, fmtLeft, levelColor, limitsOf, numberOr, summary, warnPercent, WINDOWS } from './limits.ts'
import type { Limit, Reading } from './limits.ts'

const PANE = 'limits'
const COMMAND = 'limits'
const READING = 'reading'
const HISTORY = 'history'
const RESET_ALERT = 'resetAlert'
const RUN = 'Run it'
const SKIP = 'Skip it'

let reading: Reading | undefined
let history: Sample[] = []
let context: SessionContextUsage | undefined
let cache: SessionPromptCache | undefined
let turnStart: Sample | undefined
let lastCost: number | undefined
// the answer to the limit guard, asked once per turn
let guardAnswer: Promise<string> | undefined
let timer: { cancel: () => void } | undefined
let lastText = ''

const current = (now: number) => limitsOf(reading?.windows ?? [], now)

// what any session on this machine has stored since
async function syncStored($: EngineInterface): Promise<void> {
  const stored = asReading(await $.store.get(READING).catch(() => undefined))
  if (stored && stored.at > (reading?.at ?? 0)) reading = stored
  const past = asHistory(await $.store.get(HISTORY).catch(() => undefined))
  if ((past.at(-1)?.at ?? 0) >= (history.at(-1)?.at ?? 0)) history = past
}

async function keep($: EngineInterface, windows: Reading['windows']): Promise<void> {
  const now = Date.now()
  reading = { at: now, windows }
  const sample = sampleOf(windows, now)
  try {
    await $.store.set(READING, reading)
    // sessions write the same history: try again on what another one just wrote
    for (let i = 0; sample && i < 4; i++) {
      const held = await $.store.get(HISTORY, { isVersioned: true })
      const past = asHistory(held.value)
      history = addSample(past, sample)
      if (history === past) return
      if ((await $.store.set(HISTORY, history, { ifVersion: held.version })).isSet) return
    }
  } catch (err) {
    $.ui.log(`usage-control: reading not saved: ${err}`, { to: 'debug' })
  }
}

// once per reset across every open session: the one whose write lands announces it
async function announceReset($: EngineInterface, now: number): Promise<void> {
  const five = reading?.windows.find(w => w.kind === 'five_hour')
  const at = five?.resetsAt ? Date.parse(five.resetsAt) : NaN
  if (!five || five.percentUsed < CRITICAL || !(at <= now) || now - at > 3_600_000) return
  const held = await $.store.get(RESET_ALERT, { isVersioned: true })
  if (typeof held.value === 'number' && isSameWindow(held.value, at)) return
  if (!(await $.store.set(RESET_ALERT, at, { ifVersion: held.version })).isSet) return
  const text = 'Your 5-hour limit has reset. You can carry on.'
  $.ui.toast(text)
  await $.ui.notify(text, { title: 'Claude usage' })
}

// Asks before heavy work near a limit. A question that is dismissed, or that
// nobody can be shown, lets the work go on: a guard must not strand a run.
async function refusal($: EngineInterface, guardAt: number): Promise<string | undefined> {
  const limit = guardAt > 0 ? current(Date.now()).find(l => l.percent >= guardAt) : undefined
  if (!limit) return undefined
  const reset = limit.leftMs === undefined ? '' : ` and resets in ${fmtLeft(limit.leftMs)}`
  guardAnswer ??= $.ui
    .ask(`Your ${limit.label} limit is at ${limit.percent}%${reset}. Start subagents anyway?`, { options: [RUN, SKIP], header: 'Usage' })
    .catch(() => RUN)
  const answer = await guardAnswer
  if (answer === RUN) return undefined
  const own = answer === SKIP ? '' : ` They said: ${answer}`
  return `The user chose not to start subagents this turn because their ${limit.label} usage limit is at ${limit.percent}%.${own} Continue without subagents.`
}

export const register: Register = (on, options) => {
  const warn = warnPercent(options.warnPercent)
  const guardAt = numberOr(options.guardPercent, 90)
  const contextWarn = numberOr(options.contextWarnTokens, 200_000)
  const showBand = options.band !== false
  const showStatus = options.status === true
  const wantToast = options.toast !== false
  const wantResetAlert = options.resetAlert !== false
  const showCache = options.cacheTimer === true

  const forecast = (now: number) => {
    const at = runsOutAt(history, now)
    return at === undefined ? undefined : `At this pace, 5-hour runs out around ${fmtTime(at)}`
  }
  const isContextLarge = () =>
    context?.tokens !== undefined && isLargeContext(context.tokens, (context.tokens / context.window) * 100, contextWarn)
  const contextText = () => {
    if (context?.tokens === undefined) return undefined
    const size = `Context ${fmtTokens(context.tokens)} of ${fmtTokens(context.window)}`
    return isContextLarge() ? `${size}: try /compact, or /clear for a new task` : size
  }
  const cacheText = (now: number) => {
    const left = (cache?.expiresAt ?? 0) - now
    return left > 0 ? `Cache ${fmtLeft(left)}` : undefined
  }

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await syncStored($)
    const usage = await $.session.usage().catch(() => undefined)
    const live = usage?.rateLimits ?? []
    context = usage?.context
    cache = usage?.promptCache
    lastCost = undefined
    // unchanged figures keep the time they were first read at
    if (live.length > 0 && JSON.stringify(live) !== JSON.stringify(reading?.windows)) await keep($, live)
    lastText = ''
    await $.command
      .register({
        name: COMMAND,
        description: 'Plan usage: limits, forecast, today and the last 7 days (stop closes)',
        argumentHint: '[stop]',
        immediate: true,
      })
      .catch(err => $.ui.log(`/${COMMAND} not registered: ${err}`))
    const redraw = async () => {
      await syncStored($)
      const now = Date.now()
      if (wantResetAlert) await announceReset($, now).catch(() => undefined)
      const text = [summary(current(now)), reading && ageNote(reading.at, now), forecast(now), cacheText(now), history.length, fmtDay(now)].join('|')
      if (text === lastText) return
      lastText = text
      if (showStatus && reading) $.ui.status(summary(current(now)))
      $.ui.invalidate('ui.render')
    }
    await redraw()
    timer?.cancel()
    timer = $.clock.every(30_000, redraw)
    return r
  })

  on('session.end', async ($, e, next) => {
    // /clear keeps the process, and the plan limits with it
    if (e.reason !== 'clear') {
      timer?.cancel()
      timer = undefined
    }
    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    context = e.context
    cache = e.promptCache
    if (e.changed.includes('rateLimits') && e.rateLimits.length > 0) {
      const now = Date.now()
      const before = current(now)
      await keep($, e.rateLimits)
      const limits = current(now)
      for (const limit of limits) {
        const was = before.find(l => l.kind === limit.kind)
        // the first reading is where we came in, not a crossing
        const mark = was && crossed(was.percent, limit.percent, warn)
        if (wantToast && mark !== undefined) $.ui.toast(summary([limit]))
      }
      if (showStatus) $.ui.status(summary(limits))
    }
    lastText = ''
    $.ui.invalidate('ui.render')
    return next(e)
  })

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    guardAnswer = undefined
    turnStart = reading && sampleOf(reading.windows, reading.at)
    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    const live = (await $.session.usage().catch(() => undefined))?.rateLimits ?? []
    lastCost = costBetween(turnStart, sampleOf(live, Date.now()))
    $.ui.invalidate('ui.render')
    return next(e)
  })

  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const deny = await refusal($, guardAt)
    return deny ? { deny } : next(e)
  })
  on('tool.call', { tool: 'Workflow' }, async ($, e, next) => {
    const deny = await refusal($, guardAt)
    return deny ? { deny } : next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    if (e.args.trim().toLowerCase() === 'stop') {
      await $.ui.close({ id: PANE }).catch(() => undefined)
      return { text: 'Limits closed' }
    }
    await $.ui.open({ id: PANE, title: 'Plan limits', focus: true })
    $.ui.invalidate('ui.render')
    return { text: summary(current(Date.now())) }
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (!showBand || e.props.hasSurvey) return next(e)
    const now = Date.now()
    const limits = current(now)
    const note = reading ? ageNote(reading.at, now) : undefined
    const { Box, Text } = $.ui.resolve(e)
    const isTerminal = e.surface === 'terminal'
    const columns = e.viewport?.columns ?? 100
    const barWidth = columns >= 90 ? 12 : 6
    const isWide = columns >= 60
    const row = (l: Limit) => {
      const color = levelColor(l.percent, warn)
      return (
        <Box key={l.kind} flexDirection="row" columnGap={1} alignItems="center">
          <Text dimColor>{l.label}</Text>
          <Box width={barWidth} height={isTerminal ? 1 : 0.3} backgroundColor={isTerminal ? 'userMessageBackground' : 'promptBorder'}>
            <Box width={`${Math.min(100, l.percent)}%`} height={isTerminal ? 1 : 0.3} backgroundColor={color} />
          </Box>
          <Text bold color={color}>{`${l.percent}%`}</Text>
          {isWide && l.leftMs !== undefined ? <Text dimColor>{`resets in ${fmtLeft(l.leftMs)}`}</Text> : null}
        </Box>
      )
    }
    const soon = forecast(now)
    const chat = contextText()
    const isLarge = isContextLarge()
    const cost = lastCost !== undefined && lastCost >= 1 ? `Last reply +${fmtPoints(lastCost)} of 5-hour` : undefined
    const cached = showCache ? cacheText(now) : undefined
    // whatever the plugins beneath draw stays, under these lines
    const below = await next(e)
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" flexWrap="wrap" columnGap={3}>
          {limits.length > 0 ? limits.map(row) : <Text dimColor>{`${WINDOWS.map(([, label]) => `${label} --%`).join('   ')}   waiting for usage`}</Text>}
          {isWide && note ? <Text dimColor>{note}</Text> : null}
        </Box>
        {soon || chat || cost || cached ? (
          <Box flexDirection="row" flexWrap="wrap" columnGap={3}>
            {soon ? <Text color="yellow">{soon}</Text> : null}
            {chat ? <Text color={isLarge ? 'yellow' : undefined} dimColor={!isLarge}>{chat}</Text> : null}
            {cost ? <Text dimColor>{cost}</Text> : null}
            {cached ? <Text dimColor>{cached}</Text> : null}
          </Box>
        ) : null}
        {below}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const isTerminal = e.surface === 'terminal'
    const now = Date.now()
    const limits = current(now)
    const note = reading ? ageNote(reading.at, now) : undefined
    const soon = forecast(now)
    const days = dailyUse(history, now)
    const today = days.at(-1)
    const week = limits.find(l => l.kind === 'seven_day')
    const budget =
      today?.used !== undefined && week?.leftMs !== undefined ? dailyBudget(week.percent, today.used, now + week.leftMs, today.start) : undefined
    const most = Math.max(1, ...days.map(d => d.used ?? 0))
    const chat = contextText()
    const cached = cacheText(now)
    const bar = (percent: number, color: 'green' | 'yellow' | 'red' | 'cyan') => (
      <Box flexGrow={1} height={isTerminal ? 1 : 0.3} backgroundColor={isTerminal ? 'userMessageBackground' : 'promptBorder'}>
        <Box width={`${Math.round(Math.min(100, percent))}%`} height={isTerminal ? 1 : 0.3} backgroundColor={color} />
      </Box>
    )
    return (
      <Box flexDirection="column" rowGap={1}>
        {limits.length === 0 ? <Text dimColor>{summary(limits)}</Text> : null}
        {limits.map(l => {
          const color = levelColor(l.percent, warn)
          return (
            <Box key={l.kind} flexDirection="column">
              <Box flexDirection="row" justifyContent="space-between">
                <Text bold>{`${l.label} limit`}</Text>
                <Text bold color={color}>{`${l.percent}% used`}</Text>
              </Box>
              <Box flexDirection="row">{bar(l.percent, color)}</Box>
              {l.leftMs !== undefined ? <Text dimColor>{`Resets in ${fmtLeft(l.leftMs)}`}</Text> : null}
              {l.kind === 'five_hour' && soon ? <Text color="yellow">{soon}</Text> : null}
            </Box>
          )
        })}
        {note ? <Text dimColor>{note}</Text> : null}
        {history.length > 0 ? (
          <Box key="days" flexDirection="column">
            <Text bold>Weekly limit used per day</Text>
            {days.map(d => (
              <Box key={String(d.start)} flexDirection="row" columnGap={1} alignItems="center">
                <Box width={6} flexShrink={0}><Text dimColor={d !== today}>{d === today ? 'Today' : fmtDay(d.start)}</Text></Box>
                {bar(((d.used ?? 0) / most) * 100, 'cyan')}
                <Box width={9} flexShrink={0} justifyContent="flex-end"><Text dimColor={d !== today}>{d.used === undefined ? 'no data' : fmtPoints(d.used)}</Text></Box>
              </Box>
            ))}
            {budget !== undefined ? <Text dimColor>{`To last until the reset, use up to ${fmtPoints(budget)} today`}</Text> : null}
          </Box>
        ) : null}
        {chat || lastCost !== undefined || cached ? (
          <Box key="session" flexDirection="column">
            {chat ? <Text color={isContextLarge() ? 'yellow' : undefined}>{chat}</Text> : null}
            {lastCost !== undefined ? <Text dimColor>{`Last reply used ${fmtPoints(lastCost)} of the 5-hour limit`}</Text> : null}
            {cached ? <Text dimColor>{`${cached} until this chat costs more to resume`}</Text> : null}
          </Box>
        ) : null}
        <Button key="close" label="Close" onPress={() => $.ui.close({ id: PANE })} />
      </Box>
    )
  })
}
