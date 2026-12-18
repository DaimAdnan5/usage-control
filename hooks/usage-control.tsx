/**
 * Plan-limit meter: the 5-hour and weekly limits of a Claude subscription,
 * above the prompt and in the /limits pane.
 *
 * The figures are the engine's own: `$.session.usage()` at the start, then
 * `session.measure`, which fires when a window moves a whole point. They come
 * with each API response, so use from another session or device shows after the
 * next reply here. A 30-second clock only moves the reset countdowns.
 *
 * Adapted from prompt-cache-control (claude-code-templates), which metered the
 * prompt cache.
 */
import type { Register } from 'claude-code'
import { crossed, fmtLeft, levelColor, limitsOf, summary, warnPercent } from './limits.ts'
import type { Limit, Window } from './limits.ts'

const PANE = 'limits'
const COMMAND = 'limits'

let windows: readonly Window[] = []
let timer: { cancel: () => void } | undefined
let lastText = ''
let isPaneOpen = false

export const register: Register = (on, options) => {
  const warn = warnPercent(options.warnPercent)
  const showBand = options.band !== false
  const showStatus = options.status === true
  const wantToast = options.toast !== false

  on('session.start', async ($, e, next) => {
    const r = await next(e)
    windows = (await $.session.usage().catch(() => undefined))?.rateLimits ?? []
    lastText = ''
    await $.command
      .register({
        name: COMMAND,
        description: 'Plan usage: the 5-hour and weekly limits and when they reset (stop closes)',
        argumentHint: '[stop]',
        immediate: true,
      })
      .catch(err => $.ui.log(`/${COMMAND} not registered: ${err}`))

    const redraw = () => {
      const text = summary(limitsOf(windows, Date.now()))
      if (text === lastText) return
      lastText = text
      if (showStatus && windows.length > 0) $.ui.status(text)
      $.ui.invalidate('ui.render')
    }
    redraw()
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
    if (e.changed.includes('rateLimits')) {
      const now = Date.now()
      const before = limitsOf(windows, now)
      windows = e.rateLimits
      const limits = limitsOf(windows, now)
      for (const limit of limits) {
        const was = before.find(l => l.kind === limit.kind)
        // the first reading is where we came in, not a crossing
        const mark = was && crossed(was.percent, limit.percent, warn)
        if (wantToast && mark !== undefined) $.ui.toast(summary([limit]))
      }
      lastText = summary(limits)
      if (showStatus) $.ui.status(limits.length > 0 ? lastText : undefined)
      $.ui.invalidate('ui.render')
    }
    return next(e)
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    if (e.args.trim().toLowerCase() === 'stop') {
      await $.ui.close({ id: PANE }).catch(() => undefined)
      isPaneOpen = false
      return { text: 'Limits closed' }
    }
    await $.ui.open({ id: PANE, title: 'Plan limits', focus: true })
    isPaneOpen = true
    $.ui.invalidate('ui.render')
    return { text: summary(limitsOf(windows, Date.now())) }
  })

  on('ui.close', async ($, e, next) => {
    if (e.id === PANE) {
      isPaneOpen = false
      $.ui.invalidate('ui.render')
    }
    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const limits = limitsOf(windows, Date.now())
    if (!showBand || e.props.hasSurvey || isPaneOpen || limits.length === 0) return next(e)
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
        <Box flexDirection="row" columnGap={3}>{limits.map(row)}</Box>
        {below}
      </Box>
    )
  })

  on('ui.render', { component: 'Pane' }, async ($, e, next) => {
    if (e.requestId !== PANE) return next(e)
    const { Box, Text, Button } = $.ui.resolve(e)
    const isTerminal = e.surface === 'terminal'
    const limits = limitsOf(windows, Date.now())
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
        <Button key="close" label="Close" onPress={() => $.ui.close({ id: PANE })} />
      </Box>
    )
  })
}
