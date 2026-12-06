import { escHtml as esc, notesHtml, transcriptHtml, whoSaid } from './exportNotes'
import { LOCALES, language, t } from './i18n'
import { clock } from './transcript'
import type { Meeting, Segment } from './types'

/**
 * The PDF report of one meeting: numbers for its graphics (reportStats) and one printable page (reportHtml) that main
 * prints with printToPDF (share.ts). Charts are plain SVG, so the page needs no script and no library.
 */

/** six colours apart in hue and in lightness, so a greyscale print still tells them apart */
export const PALETTE: readonly string[] = ['#1d4ed8', '#f59e0b', '#047857', '#db2777', '#6d28d9', '#0e7490']
export const OTHERS_COLOR = '#9ca3af'
const TOP = 6
/** two lines of one voice closer than this are one bar on the timeline */
const MERGE_MS = 1000

export type SpeakerStat = { name: string; ms: number; share: number; color: string; bars: Array<[startMs: number, endMs: number]> }
export type ReportStats = { durationMs: number; attendees: number; speakers: number; words: number; talkMs: number; people: SpeakerStat[] }

const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' })
const wordsIn = (s: string) => { let n = 0; for (const p of segmenter.segment(s)) if (p.isWordLike) n++; return n }

/** sorted, clipped to [0, end], with near neighbours joined */
function mergeBars(bars: Array<[number, number]>, end: number): Array<[number, number]> {
  const out: Array<[number, number]> = []
  for (const [a0, b0] of [...bars].sort((x, y) => x[0] - y[0])) {
    const a = Math.max(0, a0), b = Math.min(end, b0)
    if (b <= a) continue
    const last = out.at(-1)
    if (last && a - last[1] < MERGE_MS) last[1] = Math.max(last[1], b)
    else out.push([a, b])
  }
  return out
}

export function reportStats(meeting: Meeting, segments: Segment[]): ReportStats {
  const lastEnd = segments.reduce((m, s) => Math.max(m, s.endMs), 0)
  const durationMs = meeting.durationMs ?? (meeting.endedAt != null ? meeting.endedAt - meeting.startedAt : lastEnd)
  const by = new Map<string, { ms: number; bars: Array<[number, number]> }>()
  let words = 0
  for (const s of segments) {
    const name = whoSaid(s)
    const p = by.get(name) ?? { ms: 0, bars: [] }
    p.ms += Math.max(0, s.endMs - s.startMs)
    p.bars.push([s.startMs, s.endMs])
    by.set(name, p)
    words += wordsIn(s.text)
  }
  const talkMs = [...by.values()].reduce((n, p) => n + p.ms, 0)
  const ranked = [...by.entries()].sort((a, b) => b[1].ms - a[1].ms)
  const groups: Array<[string, { ms: number; bars: Array<[number, number]> }, string]> = ranked.slice(0, TOP).map(([n, p], i) => [n, p, PALETTE[i]])
  const rest = ranked.slice(TOP)
  if (rest.length) groups.push([t('Others'), { ms: rest.reduce((n, [, p]) => n + p.ms, 0), bars: rest.flatMap(([, p]) => p.bars) }, OTHERS_COLOR])
  return {
    durationMs, attendees: meeting.attendees.length, speakers: by.size, words, talkMs,
    people: groups.map(([name, p, color]) => ({ name, ms: p.ms, share: talkMs ? p.ms / talkMs : 0, color, bars: mergeBars(p.bars, durationMs) })),
  }
}

/** minutes between timeline ticks: the smallest step that gives at most eight */
export function tickStep(durationMs: number): number {
  const min = durationMs / 60_000
  return [1, 5, 10, 15, 30].find((step) => Math.floor(min / step) <= 8) ?? 30
}

// ---------- page ----------

const card = (label: string, value: string) => `<div class="card"><div class="value">${esc(value)}</div><div class="label">${esc(label)}</div></div>`

/** one stroked circle per slice: a single speaker is simply the whole ring */
function donut(people: SpeakerStat[]): string {
  const r = 52, c = 2 * Math.PI * r
  let at = 0
  const rings = people.map((p) => {
    const ring = `<circle cx="70" cy="70" r="${r}" fill="none" stroke="${p.color}" stroke-width="26" stroke-dasharray="${(p.share * c).toFixed(2)} ${c.toFixed(2)}" stroke-dashoffset="${(-at * c).toFixed(2)}" transform="rotate(-90 70 70)"/>`
    at += p.share
    return ring
  }).join('')
  const legend = people.map((p) => `<li><span class="dot" style="background:${p.color}"></span><span class="who">${esc(p.name)}</span><span class="num">${clock(p.ms)} · ${Math.round(p.share * 100)}%</span></li>`).join('')
  return `<section data-part="donut" class="block"><h2>${esc(t('Talk time'))}</h2><div class="donut"><svg viewBox="0 0 140 140" width="140" height="140" role="img">${rings}</svg><ul class="legend">${legend}</ul></div></section>`
}

function timeline(people: SpeakerStat[], durationMs: number): string {
  const left = 130, width = 540, lane = 18, gap = 8, top = 6
  const dur = Math.max(durationMs, 1)
  const x = (ms: number) => (left + (ms / dur) * width).toFixed(1)
  const height = top + people.length * (lane + gap) + 18
  const lanes = people.map((p, i) => {
    const y = top + i * (lane + gap)
    const bars = p.bars.map(([a, b]) => `<rect x="${x(a)}" y="${y}" width="${Math.max(0.6, ((b - a) / dur) * width).toFixed(1)}" height="${lane}" fill="${p.color}"/>`).join('')
    return `<text x="${left - 8}" y="${y + 13}" text-anchor="end" class="lane">${esc(p.name)}</text><rect x="${left}" y="${y}" width="${width}" height="${lane}" fill="#f3f4f6"/>${bars}`
  }).join('')
  const step = tickStep(durationMs) * 60_000, axis = height - 4
  const ticks: string[] = []
  for (let ms = 0; ms <= dur; ms += step) ticks.push(`<line x1="${x(ms)}" x2="${x(ms)}" y1="${top}" y2="${axis - 10}" stroke="#d1d5db" stroke-width="0.5"/><text x="${x(ms)}" y="${axis}" text-anchor="middle" class="tick">${clock(ms)}</text>`)
  return `<section data-part="timeline" class="block"><h2>${esc(t('Timeline'))}</h2><svg viewBox="0 0 ${left + width + 10} ${height}" width="100%" role="img" direction="ltr">${ticks.join('')}${lanes}</svg></section>`
}

const CSS = `@page{size:A4;margin:16mm 14mm 18mm}
*{box-sizing:border-box}body{font-family:system-ui,sans-serif;color:#111827;font-size:11pt;line-height:1.5;margin:0}
h1{font-size:20pt;margin:0 0 4px}h2{font-size:13pt;margin:18px 0 8px}h3{font-size:11pt}
.meta{color:#4b5563;margin:0}.credit{color:#767676;font-size:9pt}
.cards{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin:18px 0}
.card{border:1px solid #e5e7eb;border-radius:10px;padding:10px 12px;background:#f9fafb}
.value{font-size:18pt;font-weight:600}.label{color:#4b5563;font-size:9pt}
.block{break-inside:avoid}.donut{display:flex;align-items:center;gap:24px}
.legend{list-style:none;margin:0;padding:0;flex:1}.legend li{display:flex;align-items:center;gap:8px;margin:3px 0}
.dot{width:10px;height:10px;border-radius:3px;flex:none}.who{flex:1}.num{color:#4b5563;font-variant-numeric:tabular-nums}
svg text{font-family:system-ui,sans-serif}.lane{font-size:10px;fill:#374151}.tick{font-size:8px;fill:#6b7280}
.page{break-before:page}.empty{color:#6b7280;font-style:italic}a{color:inherit}`

export function reportHtml(meeting: Meeting, notesMd: string, segments: Segment[], includeCredit: boolean): string {
  const s = reportStats(meeting, segments)
  const lang = language()
  const dir = LOCALES.find((l) => l.id === lang)?.rtl ? 'rtl' : 'ltr'
  const when = new Date(meeting.startedAt).toLocaleString(lang, { dateStyle: 'long', timeStyle: 'short' })
  const people = meeting.attendees.map((a) => a.name.trim()).filter(Boolean)
  const num = (n: number) => n.toLocaleString(lang)
  const head = [
    `<h1>${esc(meeting.title.replace(/\s+/g, ' ').trim())}</h1>`,
    `<p class="meta">${esc(when)}</p>`,
    people.length ? `<p class="meta">${esc(t('With: {names}', { names: people.join(', ') }))}</p>` : '',
    includeCredit ? `<p class="credit">${esc(t('Recorded with {app}', { app: 'Yogurt' }))}</p>` : '',
  ].join('')
  const cards = `<section data-part="stats" class="cards">${card(t('Duration'), clock(s.durationMs))}${card(t('Attendees'), num(s.attendees))}${card(t('Speakers'), num(s.speakers))}${card(t('Words'), num(s.words))}</section>`
  const graphics = s.people.length ? donut(s.people) + timeline(s.people, s.durationMs) : `<p data-part="no-transcript" class="empty">${esc(t('No transcript'))}</p>`
  const notes = notesMd.trim() ? `<section data-part="notes" class="page">${notesHtml(notesMd)}</section>` : ''
  const transcript = segments.length ? `<section data-part="transcript" class="page"><h2>${esc(t('Transcript'))}</h2>${transcriptHtml(segments)}</section>` : ''
  return `<!doctype html><html lang="${esc(lang)}" dir="${dir}"><head><meta charset="utf-8"><title>${esc(meeting.title)}</title><style>${CSS}</style></head><body>${head}${cards}${graphics}${notes}${transcript}</body></html>`
}

/** printToPDF's footer: the title and page X/Y on every page (Chromium fills the two spans) */
export function reportFooter(title: string): string {
  return `<div style="font-family:system-ui,sans-serif;font-size:8px;color:#767676;width:100%;padding:0 14mm;display:flex;justify-content:space-between"><span>${esc(title)}</span><span><span class="pageNumber"></span>/<span class="totalPages"></span></span></div>`
}
