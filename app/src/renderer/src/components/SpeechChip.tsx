import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { t } from '../../../shared/i18n'
import type { AsrStatus, ProcessUse } from '../../../shared/types'
import { usePopoverPresence } from '../motion'
import { AudioLines, Check, Mic } from './Icons'

/** polls while `on`: what reads speech here, and the processes doing Yogurt's work with what they use */
function usePoll<T>(on: boolean, read: () => Promise<T>, everyMs: number): T | undefined {
  const [value, setValue] = useState<T>()
  useEffect(() => {
    if (!on) return
    let stopped = false, timer: ReturnType<typeof setTimeout>
    const refresh = async () => {
      try { const next = await read(); if (!stopped) setValue(next) } catch { /* kept as it was */ }
      finally { if (!stopped) timer = setTimeout(() => void refresh(), everyMs) }
    }
    void refresh()
    return () => { stopped = true; clearTimeout(timer) }
  }, [on])
  return value
}

const KIND: Record<ProcessUse['kind'], () => string> = {
  whisper: () => t('Main speech model'), parakeet: () => 'Parakeet', lid: () => t('Language detection'), notes: () => t('Notes model'), app: () => 'Yogurt',
}
const size = (mb: number) => mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${mb} MB`

/** what a process uses: RAM, processor and graphics card, each only where it could be read */
export function usageLine(p: ProcessUse): string {
  return [
    p.ramMb != null ? `RAM ${size(p.ramMb)}` : '',
    p.cpu != null ? `CPU ${Math.round(p.cpu)}%` : '',
    p.gpuMb ? `GPU ${size(p.gpuMb)}${p.gpu ? ` · ${p.gpu}%` : ''}` : '',
    `PID ${p.pid}`,
  ].filter(Boolean).join(' · ')
}

/**
 * The note's speech chip, beside its folders: which whisper model reads meetings (the speed check's, or one picked
 * here), Transcribe again with it, and the processes doing Yogurt's work now with their RAM, processor and graphics.
 */
export function SpeechChip({ again }: { again?: { reason?: string; run(): void } }) {
  const [open, setOpen] = useState(false)
  const presence = usePopoverPresence(open)
  const root = useRef<HTMLDivElement>(null)
  const chip = useRef<HTMLButtonElement>(null)
  const [picking, setPicking] = useState(false)
  // the pick made here shows at once, before the next status poll
  const [mine, setMine] = useState<string | null>()
  const status = usePoll<AsrStatus>(true, () => window.yogurt.models.asr(), open ? 1500 : 10_000)
  const procs = usePoll<ProcessUse[]>(open, () => window.yogurt.models.usage(), 1500)
  useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    // a pick disables its row for a moment, which sends focus out of the menu: Escape still closes it
    const escape = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape' && !root.current?.contains(document.activeElement)) { setOpen(false); chip.current?.focus() } }
    document.addEventListener('mousedown', away)
    document.addEventListener('keydown', escape)
    return () => { document.removeEventListener('mousedown', away); document.removeEventListener('keydown', escape) }
  }, [open])
  if (!status) return null
  const about = status.about ?? {}
  const choice = mine !== undefined ? mine : status.choice ?? null
  const active = choice ?? status.picked.whisper ?? null
  const name = (file: string | null) => (file && about[file]?.name) || file || t('Speech engines')
  const speed = (file: string) => about[file]?.rtf ? t('Reads a minute of speech in {seconds} s on this computer.', { seconds: Math.max(1, Math.round(about[file].rtf! * 60)) }) : ''
  const pick = async (file: string | null) => {
    setPicking(true)
    try { if (await window.yogurt.models.choose(file)) setMine(file) } finally { setPicking(false) }
  }
  const key = (e: KeyboardEvent) => {
    const list = Array.from(root.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitem"]') ?? [])
    const at = list.indexOf(document.activeElement as HTMLElement)
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setOpen(false); chip.current?.focus() }
    else if (e.key === 'ArrowDown') { e.preventDefault(); list[(at + 1) % list.length]?.focus() }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list[(at - 1 + list.length) % list.length]?.focus() }
    else if (e.key === 'Tab') setOpen(false)
  }
  const option = (file: string | null, label: string, detail: string) => (
    <button key={file ?? 'auto'} role="menuitemradio" aria-checked={choice === file} disabled={picking} data-testid={`speech-choice-${file ?? 'auto'}`}
      onClick={() => void pick(file)} className="flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-start hover:bg-[var(--control-hover)] disabled:opacity-60">
      <Check size={14} aria-hidden="true" className={`mt-0.5 shrink-0 ${choice === file ? '' : 'invisible'}`} />
      <span className="min-w-0"><span className="block text-[13px] text-ink">{label}</span>{detail && <span className="block text-xs text-muted">{detail}</span>}</span>
    </button>
  )
  const picked = status.picked.whisper ?? null
  return (
    <div ref={root} className="relative">
      <button ref={chip} data-testid="note-speech" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(o => !o)} title={t('Speech engines')}
        className="note-chip flex max-w-64 items-center gap-1.5 rounded-md border border-line px-2.5 text-[13px] text-muted">
        <Mic size={14} aria-hidden="true" className="shrink-0" /><span className="truncate">{name(active)}</span>
      </button>
      {presence.value && <div data-testid="speech-menu" {...presence.props} data-anchor="start" role="menu" aria-label={t('Speech engines')} onKeyDown={key}
        className="menu-entry absolute start-0 top-full z-30 mt-2 max-h-[70vh] w-96 overflow-y-auto rounded-xl border border-line bg-float p-1.5 shadow-[var(--shadow)]">
        <p className="px-2 pb-1 pt-1.5 text-xs font-medium text-muted">{t('Main speech model')}</p>
        {option(null, t('Automatic'), picked && !choice ? [name(picked), speed(picked)].filter(Boolean).join(' · ') : t('Picked by the speed check on this computer.'))}
        {(status.choices ?? []).map(file => option(file, name(file), [speed(file), file].filter(Boolean).join(' · ')))}
        <p className="px-2 pb-1.5 text-xs text-muted">{t('Used from the next recording or transcription.')}</p>
        {again && <button role="menuitem" data-testid="speech-transcribe-again" aria-disabled={!!again.reason} title={again.reason}
          onClick={() => { if (again.reason) return; setOpen(false); again.run() }}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-[13px] text-ink hover:bg-[var(--control-hover)] aria-disabled:opacity-50">
          <AudioLines size={14} aria-hidden="true" className="text-muted" />{t('Transcribe again')}{again.reason && <span className="ms-auto text-xs text-muted">{again.reason}</span>}
        </button>}
        <div className="my-1.5 border-t border-line" />
        <p className="px-2 pb-1 text-xs font-medium text-muted">{t('Running now')}</p>
        <div data-testid="speech-processes">
          {!procs ? <p className="px-2 py-1 text-xs text-muted">…</p> : procs.map(p => <div key={p.pid} className="px-2 py-1" data-testid={`speech-process-${p.kind}`}>
            <p className="text-[13px] text-ink">{KIND[p.kind]()}<span className="text-muted">{[p.name === KIND[p.kind]() ? '' : p.name, p.model ? about[p.model]?.name ?? p.model : ''].filter(Boolean).map(x => ` · ${x}`).join('')}</span></p>
            <p className="text-xs text-muted tabular-nums">{usageLine(p)}</p>
          </div>)}
          {procs && !procs.some(p => p.kind === 'whisper' || p.kind === 'parakeet' || p.kind === 'lid') && <p className="px-2 py-1 text-xs text-muted">{t('No speech engine is running right now.')}</p>}
        </div>
      </div>}
    </div>
  )
}
