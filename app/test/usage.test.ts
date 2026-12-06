import { describe, expect, it } from 'vitest'
import { cpuShare, createUsage } from '../src/main/asr/usage'

describe('process usage', () => {
  it('processor share is time used over time passed, over all cores, and nothing on a first look', () => {
    expect(cpuShare(undefined, 5, 1000, 8)).toBeNull()
    // 2 s of processor time in 1 s on 8 cores: 25 %
    expect(cpuShare({ cpu: 10, at: 0 }, 12, 1000, 8)).toBe(25)
    expect(cpuShare({ cpu: 10, at: 0 }, null, 1000, 8)).toBeNull()
    expect(cpuShare({ cpu: 10, at: 0 }, 100, 1000, 8)).toBe(100)
  })
  it('reads nothing off Windows', async () => {
    expect(await createUsage({ platform: 'darwin' }).read([process.pid])).toEqual({})
  })
  it.runIf(process.platform === 'win32')('reads this process on Windows: memory now, processor from the second look', { timeout: 60_000 }, async () => {
    const usage = createUsage()
    try {
      const first = (await usage.read([process.pid]))[process.pid]
      expect(first.ramMb).toBeGreaterThan(10)
      expect(first.cpu).toBeNull()
      const second = (await usage.read([process.pid, 999_999]))
      expect(second[process.pid].cpu).toBeTypeOf('number')
      expect(second[999_999]).toBeUndefined()
    } finally { usage.stop() }
  })
})
