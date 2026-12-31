import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const core = vi.hoisted(() => ({
  updateStanding: vi.fn(),
  lookForUpdate: vi.fn(),
  setUpdateChannel: vi.fn(),
  setDailyLook: vi.fn(),
}))
vi.mock('./core', () => core)
const { updates } = await import('./updates')

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

it('looks a while after the window is up, and every hour as long as it is open', async () => {
  core.updateStanding.mockResolvedValue({ newer: '1.4.9' })
  core.lookForUpdate.mockResolvedValue({ newer: '1.5.0' })
  const stop = updates.keepLooking()
  await vi.advanceTimersByTimeAsync(10_000)
  // What yesterday's look heard is said at once: nobody has to be asked.
  expect(updates.current().standing?.newer).toBe('1.4.9')
  expect(core.lookForUpdate).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(10_000)
  // Not asked: whether a day has passed is the core's to say.
  expect(core.lookForUpdate.mock.calls).toEqual([[false]])
  expect(updates.current().standing?.newer).toBe('1.5.0')

  // No answer is nothing to say, and does not end the looking.
  core.lookForUpdate.mockRejectedValue(new Error('no network'))
  await vi.advanceTimersByTimeAsync(2 * 60 * 60 * 1000)
  expect(core.lookForUpdate).toHaveBeenCalledTimes(3)
  expect(updates.current().problem).toBeNull()

  stop()
  await vi.advanceTimersByTimeAsync(5 * 60 * 60 * 1000)
  expect(core.lookForUpdate).toHaveBeenCalledTimes(3)
})
