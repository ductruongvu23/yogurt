import { afterEach, describe, expect, it } from 'vitest'
import { OTHERS_COLOR, reportFooter, reportHtml, reportStats, tickStep } from '../src/shared/pdfReport'
import { setLanguage, t } from '../src/shared/i18n'
import type { Meeting, Segment } from '../src/shared/types'

const meeting = (o: Partial<Meeting> = {}): Meeting => ({ id: 'm', title: 'Sync', startedAt: 0, endedAt: 1_200_000, eventId: null, app: null, attendees: [], state: 'done', language: null, titleSource: 'user', ...o } as Meeting)
let id = 0
const seg = (speaker: string | null, startMs: number, endMs: number, text = 'hello there'): Segment =>
  ({ id: id++, meetingId: 'm', track: speaker ? 'them' : 'me', startMs, endMs, text, speaker })

afterEach(() => setLanguage('en'))

describe('reportStats', () => {
  it('duration uses durationMs, then endedAt − startedAt, then the last segment end', () => {
    expect(reportStats(meeting({ durationMs: 3_600_000 }), []).durationMs).toBe(3_600_000)
    expect(reportStats(meeting({ startedAt: 1000, endedAt: 1_201_000 }), []).durationMs).toBe(1_200_000)
    expect(reportStats(meeting({ endedAt: null }), [seg('A', 0, 95_000)]).durationMs).toBe(95_000)
  })
  it('talk time per speaker, sorted, shares sum to 1', () => {
    const s = reportStats(meeting(), [seg('B', 0, 20_000), seg('A', 30_000, 90_000)])
    expect(s.people.map((p) => p.name)).toEqual(['A', 'B'])
    expect(s.people[0].share).toBeCloseTo(0.75)
    expect(s.people[1].share).toBeCloseTo(0.25)
  })
  it('seventh speaker and beyond fold into Others', () => {
    const s = reportStats(meeting(), Array.from({ length: 8 }, (_, i) => seg(`P${i}`, i * 10_000, i * 10_000 + (8 - i) * 1000)))
    expect(s.speakers).toBe(8)
    expect(s.people).toHaveLength(7)
    expect(s.people[6].name).toBe(t('Others'))
    expect(s.people[6].color).toBe(OTHERS_COLOR)
  })
  it('words count Vietnamese and Japanese', () => {
    expect(reportStats(meeting(), [seg('A', 0, 1, 'Xin chào các bạn')]).words).toBe(4)
    expect(reportStats(meeting(), [seg('A', 0, 1, '今日は会議です')]).words).toBeGreaterThan(1)
  })
  it('endMs before startMs adds 0 and bars are clipped to the duration', () => {
    const s = reportStats(meeting({ durationMs: 60_000 }), [seg('A', 0, 10_000), seg('A', 20_000, 15_000), seg('A', 50_000, 90_000)])
    expect(s.talkMs).toBe(50_000)
    expect(s.people[0].bars.at(-1)).toEqual([50_000, 60_000])
  })
  it('close bars merge', () => {
    const near = Array.from({ length: 5000 }, (_, i) => seg('A', i * 1500, i * 1500 + 1000))
    expect(reportStats(meeting({ durationMs: 10_000_000 }), near).people[0].bars).toHaveLength(1)
    const far = Array.from({ length: 5000 }, (_, i) => seg('A', i * 3000, i * 3000 + 1000))
    expect(reportStats(meeting({ durationMs: 20_000_000 }), far).people[0].bars).toHaveLength(5000)
  })
  it('tickStep', () => {
    expect(tickStep(5 * 60_000)).toBe(1)
    expect(tickStep(45 * 60_000)).toBe(10)
    expect(tickStep(180 * 60_000)).toBe(30)
  })
  it('no segments', () => {
    const s = reportStats(meeting(), [])
    expect([s.speakers, s.words, s.people.length]).toEqual([0, 0, 0])
  })
})

describe('reportHtml', () => {
  const at = (html: string, part: string) => html.indexOf(`data-part="${part}"`)
  it('escapes user text', () => {
    const html = reportHtml(meeting({ title: '<script>x</script> & co' }), '', [seg('A', 0, 1000, '<img>')], false)
    expect(html).not.toContain('<script>x')
    expect(html).not.toContain('<img>')
    expect(html).toContain('&lt;script&gt;')
    expect(html).toContain('&amp; co')
    expect(reportFooter('<b>&')).toContain('&lt;b&gt;&amp;')
  })
  it('with a transcript: all three graphics, notes then transcript in order', () => {
    const html = reportHtml(meeting(), '## Plan\n- ship', [seg('A', 0, 1000), seg(null, 2000, 3000)], false)
    const order = ['stats', 'donut', 'timeline', 'notes', 'transcript'].map((p) => at(html, p))
    expect(order.every((i) => i >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(at(html, 'no-transcript')).toBe(-1)
  })
  it('without a transcript: stats only and a No transcript line', () => {
    const html = reportHtml(meeting(), 'notes', [], false)
    expect(at(html, 'donut')).toBe(-1)
    expect(at(html, 'timeline')).toBe(-1)
    expect(at(html, 'stats')).toBeGreaterThan(-1)
    expect(at(html, 'no-transcript')).toBeGreaterThan(-1)
  })
  it('one speaker draws a full ring', () => {
    const html = reportHtml(meeting(), '', [seg('A', 0, 1000)], false)
    const ring = html.slice(at(html, 'donut'), at(html, 'timeline'))
    expect(ring).toContain('<circle')
    expect(ring).not.toContain('<path')
    expect(ring).toContain('100%')
  })
  it('still recording: no NaN', () => {
    expect(reportHtml(meeting({ endedAt: null }), '', [seg('A', 0, 4000)], false)).not.toContain('NaN')
    expect(reportHtml(meeting({ endedAt: null }), '', [], false)).not.toContain('NaN')
  })
  it('RTL language', () => {
    setLanguage('ar')
    expect(reportHtml(meeting(), '', [], false)).toContain('dir="rtl"')
  })
  it('credit follows the setting', () => {
    expect(reportHtml(meeting(), '', [], true)).toContain('Yogurt')
    expect(reportHtml(meeting(), '', [], false)).not.toContain('class="credit"')
  })
})
