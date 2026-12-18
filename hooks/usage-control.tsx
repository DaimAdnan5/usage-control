/**
 * Plan-limit meter: the 5-hour and weekly limits of a Claude subscription,
 * above the prompt and in the /limits pane.
 *
 * The figures are the engine's own: `$.session.usage()` at the start, then
 * `session.measure`, which fires when a window moves a whole point. They come
 * with each API response, so the last reading is kept in `$.store`: a new session
 * shows it at once, and a 30-second clock picks up newer ones written by other
 * sessions on this machine and moves the reset countdowns.
 *
 * Adapted from prompt-cache-control (claude-code-templates), which metered the
 * prompt cache.
 */
import type { EngineInterface, Register } from 'claude-code'
import { ageNote, asReading, crossed, fmtLeft, levelColor, limitsOf, summary, warnPercent, WINDOWS } from './limits.ts'
import type { Limit, Reading } from './limits.ts'

const PANE = 'limits'
const COMMAND = 'limits'
const STORED = 'reading'

let reading: Reading | undefined
let timer: { cancel: () => void } | undefined
let lastText = ''

const current = (now: number) => limitsOf(reading?.windows ?? [], now)

// the newest reading any session on this machine has stored
async function syncStored($: EngineInterface): Promise<void> {
  const stored = asReading(await $.store.get(STORED).catch(() => undefined))
  if (stored && stored.at > (reading?.at ?? 0)) reading = stored
}

async function keep($: EngineInterface, windows: Reading['windows']): Promise<void> {
  reading = { at: Date.now(), windows }
  await $.store.set(STORED, reading).catch(err => $.ui.log(`usage-control: reading not saved: ${err}`, { to: 'debug' }))
}

export const register: Register = (on, options) => {
  const warn = warnPercent(options.warnPercent)
  const showBand = options.band !== false
  const showStatus = options.status === true
  const wantToast = options.toast !== false

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    await syncStored($)
    const live = (await $.session.usage().catch(() => undefined))?.rateLimits ?? []
    // unchanged figures keep the time they were first read at
    if (live.length > 0 && JSON.stringify(live) !== JSON.stringify(reading?.windows)) await keep($, live)
    lastText = ''
    await $.command
      .register({
        name: COMMAND,
        description: 'Plan usage: the 5-hour and weekly limits and when they reset (stop closes)',
        argumentHint: '[stop]',
        immediate: true,
      })
      .catch(err => $.ui.log(`/${COMMAND} not registered: ${err}`))

    const redraw = async () => {
      await syncStored($)
      const now = Date.now()
      const text = `${summary(current(now))}|${reading ? ageNote(reading.at, now) : ''}`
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
      lastText = ''
      if (showStatus) $.ui.status(summary(limits))
      $.ui.invalidate('ui.render')
    }
    return next(e)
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
    // whatever the plugins beneath draw stays, under this line
    const below = await next(e)
    return (
      <Box flexDirection="column">
        <Box flexDirection="row" columnGap={3}>
          {limits.length > 0 ? limits.map(row) : <Text dimColor>{`${WINDOWS.map(([, label]) => `${label} --%`).join('   ')}   waiting for usage`}</Text>}
          {isWide && note ? <Text dimColor>{note}</Text> : null}
        </Box>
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
              <Box width="100%" height={isTerminal ? 1 : 0.3} backgroundColor={isTerminal ? 'userMessageBackground' : 'promptBorder'}>
                <Box width={`${Math.min(100, l.percent)}%`} height={isTerminal ? 1 : 0.3} backgroundColor={color} />
              </Box>
              {l.leftMs !== undefined ? <Text dimColor>{`Resets in ${fmtLeft(l.leftMs)}`}</Text> : null}
            </Box>
          )
        })}
        {note ? <Text dimColor>{note}</Text> : null}
        <Button key="close" label="Close" onPress={() => $.ui.close({ id: PANE })} />
      </Box>
    )
  })
}
