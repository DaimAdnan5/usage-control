import { expect, test } from 'claude-code/testing'
import { addSample, asHistory, costBetween, DAY, dailyBudget, dailyUse, fmtPoints, fmtTime, fmtTokens, isLargeContext, runsOutAt } from '../hooks/history.ts'
import type { Sample } from '../hooks/history.ts'

const MIN = 60_000
const noon = new Date(2026, 11, 21, 12, 0).getTime()
const s = (at: number, five: number, week: number, fiveReset = noon + 180 * MIN, weekReset = noon + 3 * DAY): Sample => ({ at, five, week, fiveReset, weekReset })

test('history keeps rises only, survives late readings, and starts over at a reset', () => {
  let h = addSample([], s(noon, 10, 40))
  h = addSample(h, s(noon + 1, 12, 41))
  expect(addSample(h, s(noon + 2, 12, 41))).toBe(h)
  // another session reporting an older figure, or one from the window before
  expect(addSample(h, s(noon + 2, 10, 40))).toBe(h)
  expect(addSample(h, s(noon + 2, 90, 41, noon - 60 * MIN))).toBe(h)
  h = addSample(h, s(noon + 3, 1, 41, noon + 480 * MIN))
  expect(h.map(x => x.five)).toEqual([10, 12, 1])
  expect(addSample([s(noon - 9 * DAY, 1, 1)], s(noon, 2, 2)).length).toBe(1)
  expect(asHistory([{ at: 1 }, null, 'x', s(1, 2, 3)]).length).toBe(1)
  expect(asHistory('x')).toEqual([])
})

test('forecast: only when it runs out before the reset, and with enough to go on', () => {
  // 30 points in 30 minutes, 40 left: 40 minutes
  expect(runsOutAt([s(noon - 30 * MIN, 30, 1), s(noon, 60, 2)], noon)).toBe(noon + 40 * MIN)
  expect(runsOutAt([s(noon - 30 * MIN, 30, 1), s(noon, 33, 2)], noon)).toBeUndefined()
  expect(runsOutAt([s(noon - 5 * MIN, 30, 1), s(noon, 60, 2)], noon)).toBeUndefined()
  // the last hour counts, not a burst before it
  expect(runsOutAt([s(noon - 100 * MIN, 5, 1), s(noon - 90 * MIN, 70, 1), s(noon - 1, 71, 1)], noon)).toBeUndefined()
  // the window before the reset does not
  expect(runsOutAt([s(noon - 30 * MIN, 0, 1, noon - 20 * MIN), s(noon, 50, 2)], noon)).toBeUndefined()
  expect(runsOutAt([], noon)).toBeUndefined()
})

test('days: rises are summed per local day, across a weekly reset too', () => {
  const later = noon + 7 * DAY
  const h = [s(noon - 2 * DAY, 1, 80), s(noon - DAY, 1, 90), s(noon - MIN, 1, 3, undefined, later), s(noon, 1, 5, undefined, later)]
  const days = dailyUse(h, noon)
  expect(days.length).toBe(7)
  expect(days.map(d => d.used)).toEqual([undefined, undefined, undefined, undefined, 0, 10, 5])
})

test('budget shares what the week had left this morning', () => {
  const start = noon - 12 * 60 * MIN
  expect(dailyBudget(50, 10, start + 3 * DAY, start)).toBe(20)
  expect(dailyBudget(100, 0, start + 3 * DAY, start)).toBe(0)
  expect(dailyBudget(90, 0, start + DAY / 4, start)).toBe(10)
})

test('reply cost, formats, large context', () => {
  expect(costBetween(s(noon, 10, 1), s(noon + 1, 12, 1))).toBe(2)
  expect(costBetween(s(noon, 90, 1), s(noon + 1, 2, 1, noon + 480 * MIN))).toBeUndefined()
  expect(costBetween(undefined, s(noon, 1, 1))).toBeUndefined()
  expect(fmtTime(new Date(2026, 0, 1, 16, 20).getTime())).toBe('4:20pm')
  expect(fmtTime(new Date(2026, 0, 1, 0, 5).getTime())).toBe('12:05am')
  expect([0, 0.4, 2.4].map(fmtPoints)).toEqual(['0%', 'under 1%', '2%'])
  expect([950, 120_400, 1_000_000].map(fmtTokens)).toEqual(['950', '120k', '1M'])
  expect(isLargeContext(210_000, 21, 200_000)).toBe(true)
  expect(isLargeContext(160_000, 80, 200_000)).toBe(true)
  expect(isLargeContext(90_000, 45, 200_000)).toBe(false)
})
