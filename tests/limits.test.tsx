import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'
import { ageNote, asReading, crossed, fmtLeft, levelColor, limitsOf, summary, warnPercent } from '../hooks/limits.ts'
import type { Window } from '../hooks/limits.ts'

const HOUR = 3_600_000
const at = (ms: number) => new Date(Date.now() + ms).toISOString()
const plan = (five: number, week: number): Window[] => [
  { kind: 'seven_day', percentUsed: week, resetsAt: at(76 * HOUR - 30_000) },
  { kind: 'five_hour', percentUsed: five, resetsAt: at(2 * HOUR - 30_000) },
  { kind: 'spend_limit', percentUsed: 99 },
]

test('windows: 5-hour first, others left out, a passed reset reads 0%', () => {
  expect(limitsOf(plan(23.5, 41), Date.now()).map(l => [l.label, l.percent])).toEqual([['5-hour', 24], ['Weekly', 41]])
  const old = limitsOf([{ kind: 'five_hour', percentUsed: 90, resetsAt: at(-1000) }], Date.now())
  expect(old).toEqual([{ kind: 'five_hour', label: '5-hour', percent: 0 }])
  expect(summary([])).toContain('No plan limits')
})

test('countdown, colours, thresholds', () => {
  expect(fmtLeft(76 * HOUR)).toBe('3d 4h')
  expect(fmtLeft(2 * HOUR + 300_000)).toBe('2h 05m')
  expect(fmtLeft(1)).toBe('1m')
  expect([10, 80, 95].map(p => levelColor(p, 80))).toEqual(['green', 'yellow', 'red'])
  expect(crossed(79, 80, 80)).toBe(80)
  expect(crossed(79, 97, 80)).toBe(95)
  expect(crossed(81, 85, 80)).toBeUndefined()
  expect(warnPercent(0)).toBe(80)
})

function fakeEngine(on: On, start: Window[], toasts: string[], statuses: (string | undefined)[] = [], store: Record<string, unknown> = {}) {
  on('store.get', (_, e) => ({ value: store[e.key] }) as never)
  on('store.set', (_, e) => {
    store[e.key] = e.value
    return { value: undefined } as never
  })
  on('session.usage', () => ({ value: { startedAt: 0, context: {}, rateLimits: start } }) as never)
  on('session.start', (_, e) => ({ cwd: e.cwd }) as never)
  on('session.measure', (_, e) => ({ changed: e.changed }))
  on('command.register', () => ({ value: undefined }) as never)
  on('clock.every', () => ({ value: undefined }) as never)
  on('ui.open', () => ({ value: { isPlaced: true } }) as never)
  on('ui.invalidate', () => ({ value: undefined }) as never)
  on('ui.toast', (_, e) => {
    toasts.push(String((e as { text: unknown }).text))
    return { value: undefined } as never
  })
  on('ui.status', (_, e) => {
    statuses.push((e as { text?: string }).text)
    return { value: undefined } as never
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>beneath</Text>
  })
}

const START = { cwd: '/', surface: 'vscode', isInteractive: true } as never
const BAND = { plugin: 'usage-control', component: 'AbovePrompt', props: { hasSurvey: false } as never } as const

test('the band shows both limits on every surface, then follows a measurement', async ($, on) => {
  const toasts: string[] = []
  fakeEngine(on, plan(24, 41), toasts)
  await $.session.start(START)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect(await ui.find({ type: 'Text', text: /^24%$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^41%$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /beneath/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /cache/ })).toBeUndefined()
    await ui.unmount()
  }
  await $.session.measure({ context: {}, rateLimits: plan(82, 42), changed: ['rateLimits'] } as never)
  const ui = await $.ui.mount({ ...BAND, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /^82%$/ })).toBeDefined()
  await ui.unmount()
  expect(toasts.length).toBe(1)
  expect(toasts[0]).toContain('5-hour 82%')
})

test('no reading: the band shows placeholders, and the first one is no crossing', { options: { status: true } }, async ($, on) => {
  const toasts: string[] = []
  const statuses: (string | undefined)[] = []
  fakeEngine(on, [], toasts, statuses)
  await $.session.start(START)
  const ui = await $.ui.mount({ ...BAND, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /5-hour --%.*Weekly --%.*waiting/ })).toBeDefined()
  await ui.unmount()
  await $.session.measure({ context: {}, rateLimits: plan(90, 97), changed: ['rateLimits'] } as never)
  expect(toasts).toEqual([])
  expect(statuses.at(-1)).toContain('Weekly 97%')
})

test('a new session shows the last stored reading at once, and saves newer ones', async ($, on) => {
  const store: Record<string, unknown> = { reading: { at: Date.now() - 3 * HOUR, windows: plan(33, 44) } }
  fakeEngine(on, [], [], [], store)
  await $.session.start(START)
  let ui = await $.ui.mount({ ...BAND, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /^33%$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /as of 3h/ })).toBeDefined()
  await ui.unmount()
  await $.session.measure({ context: {}, rateLimits: plan(35, 45), changed: ['rateLimits'] } as never)
  expect(asReading(store.reading)?.windows[1]?.percentUsed).toBe(35)
  ui = await $.ui.mount({ ...BAND, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /^35%$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /as of/ })).toBeUndefined()
  await ui.unmount()
})

test('a malformed stored value is ignored; a fresh reading has no age note', () => {
  for (const bad of [undefined, null, 'x', {}, { at: 1, windows: [] }, { at: 1, windows: [{}] }]) expect(asReading(bad)).toBeUndefined()
  expect(ageNote(0, 60_000)).toBeUndefined()
})

test('the /limits pane draws on every surface', async ($, on) => {
  fakeEngine(on, plan(24, 41), [])
  await $.session.start(START)
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({
      plugin: 'usage-control', component: 'Pane', requestId: 'limits', surface,
      props: { title: 'Plan limits', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
    } as never)
    expect(await ui.find({ type: 'Text', text: /Weekly limit/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /24% used/ })).toBeDefined()
    await ui.unmount()
  }
})
