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
  on('store.get', (_, e) => ({ value: store[e.key], version: 1 }) as never)
  on('store.set', (_, e) => {
    store[e.key] = e.value
    return { value: { isSet: true, version: 2 } } as never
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
    expect(await ui.find({ type: 'Text', text: /^Weekly$/ })).toBeDefined()
    expect(await ui.find({ type: 'Text', text: /^24%$/ })).toBeDefined()
    await ui.unmount()
  }
})

test('forecast, context, reply cost and the last days are drawn', async ($, on) => {
  const now = Date.now()
  const reset = { fiveReset: now + 2 * HOUR, weekReset: now + 76 * HOUR }
  const store: Record<string, unknown> = {
    reading: { at: now, windows: plan(60, 41) },
    history: [{ at: now - HOUR / 2, five: 30, week: 38, ...reset }, { at: now - 1000, five: 60, week: 41, ...reset }],
  }
  const live = plan(60, 41)
  fakeEngine(on, live, [], [], store)
  on('turn.start', (_, e) => ({ turnId: e.turnId }))
  on('turn.complete', () => ({ text: '' }) as never)
  await $.session.start(START)
  await $.turn.start({ text: 'hi', turnId: 't1' } as never)
  live.splice(0, live.length, ...plan(63, 42))
  await $.turn.complete({ turnId: 't1', answer: '', durationMs: 1, isAborted: false, reason: 'answer' } as never)
  await $.session.measure({ context: { tokens: 210_000, window: 1_000_000 }, rateLimits: plan(63, 42), changed: ['context', 'rateLimits'] } as never)
  const ui = await $.ui.mount({ ...BAND, surface: 'vscode' })
  expect(await ui.find({ type: 'Text', text: /^runs out ~\d+:\d\d[ap]m$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /^210k \(21%\)$/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /compact/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /Last reply/ })).toBeUndefined()
  await ui.unmount()
  for (const surface of ['terminal', 'desktop', 'vscode', 'mobile'] as const) {
    const pane = await $.ui.mount({
      plugin: 'usage-control', component: 'Pane', requestId: 'limits', surface,
      props: { title: 'Plan limits', isFocused: false, bodyColumns: 40, placement: 'dock', scroll: { offset: 0, bodyRows: 20 }, view: {} },
    } as never)
    expect(await pane.find({ type: 'Text', text: /^Today$/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /today's budget \d+%/ })).toBeDefined()
    expect(await pane.find({ type: 'Text', text: /Last reply 3% of 5-hour/ })).toBeDefined()
    await pane.unmount()
  }
})

const agent = { tool: 'Agent', description: 'x', prompt: 'x' } as never
const toolOf = (e: unknown) => (e as { tool: string }).tool

test('the guard asks once per turn near a limit; Skip refuses', async ($, on) => {
  fakeEngine(on, plan(92, 41), [])
  let asked = 0
  let ran = 0
  on('tool.call', (_, e) => {
    if (toolOf(e) !== 'AskUserQuestion') {
      ran += 1
      return { result: {} } as never
    }
    asked += 1
    const { questions } = e as unknown as { questions: { question: string }[] }
    return { result: { questions, answers: { [questions[0]?.question ?? '']: 'Skip it' } } } as never
  })
  await $.session.start(START)
  const first = await $.tool.call(agent)
  await $.tool.call(agent)
  expect(String((first as { deny?: string }).deny)).toContain('5-hour usage limit is at 92%')
  expect(asked).toBe(1)
  expect(ran).toBe(0)
})

test('the guard lets work run below the mark, and when nobody can answer', async ($, on) => {
  fakeEngine(on, plan(50, 41), [])
  let asked = 0
  let ran = 0
  on('tool.call', (_, e) => {
    if (toolOf(e) === 'AskUserQuestion') {
      asked += 1
      return { deny: 'no one to ask' } as never
    }
    ran += 1
    return { result: {} } as never
  })
  await $.session.start(START)
  await $.tool.call(agent)
  expect([asked, ran]).toEqual([0, 1])
  await $.session.measure({ context: {}, rateLimits: plan(95, 41), changed: ['rateLimits'] } as never)
  await $.tool.call(agent)
  expect([asked, ran]).toEqual([1, 2])
})

test('a reset after the limit was nearly used is announced once', async ($, on) => {
  const toasts: string[] = []
  const sent: string[] = []
  const store: Record<string, unknown> = { reading: { at: Date.now(), windows: [{ kind: 'five_hour', percentUsed: 100, resetsAt: at(-60_000) }] } }
  fakeEngine(on, [], toasts, [], store)
  on('ui.notify', (_, e) => {
    sent.push(String((e as { text: unknown }).text))
    return { value: { isSent: true, channel: 'client' } } as never
  })
  await $.session.start(START)
  await $.session.start(START)
  expect(toasts.length).toBe(1)
  expect(sent.length).toBe(1)
  expect(sent[0]).toContain('has reset')
})
