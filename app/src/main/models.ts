import type { Catalog } from '@yogurt/picker'
import { lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import type { LocalModel, ModelInventory, RemoveModelResult } from '../shared/models'
import { msg } from '../shared/i18n'
import type { Installed } from './setup'
import { fileNameFor } from './downloader'

type ModelFile = { id: string; name: string; purpose: string; file: string; sha256: string }
export type ModelActivity = { inUse: string[]; downloads: ReadonlyMap<string, number>; busy: boolean; installed?: Installed; parakeetOff?: boolean }

/**
 * Whisper models picked only by hand (a meeting's speech chip), never by the speed check: made on this computer, so
 * they are there only where someone put them in models/asr with their .ok (the file's sha256).
 */
export const HAND_PICKED_ASR: ReadonlyArray<{ id: string; name: string; file: string; sha256: string; purpose: string }> = [
  { id: 'whisper-large-v3-q8_0', name: 'Whisper large-v3 (q8_0)', file: 'ggml-large-v3-q8_0.bin', sha256: '24bc434f372355688ab9a623077a63e5361a1c41f4d8d648977e39f9b060f09e',
    purpose: msg('Less compressed than the usual large-v3: a little more accurate, about as fast on a graphics card.') },
  // vinai/PhoWhisper-large (BSD-3-Clause), converted with whisper.cpp's convert-h5-to-ggml.py and quantized to q8_0
  { id: 'phowhisper-large-q8_0', name: 'PhoWhisper large (VinAI)', file: 'ggml-phowhisper-large-q8_0.bin', sha256: 'd72b0693d332453c79af9e56a94bd4768fa2e7dc055afacc86fe002a5a9841ad',
    purpose: msg('Vietnamese only, by VinAI: no punctuation, numbers in words, English terms in lower case, and it can drop a whole stretch.') },
]

/** The catalog owns names and files; a new model family only needs an entry here. */
export function modelFiles(catalog: Catalog, installed?: Installed, parakeetOff = false): ModelFile[] {
  const whisperPurpose = (file: string) => {
    const is = (path?: string) => !!path && basename(path) === file
    if (!installed) return msg('Transcribes your meetings.')
    const parakeet = installed.parakeet && installed.lid && !parakeetOff
    if (parakeet && is(installed.lid)) return is(installed.asr)
      ? msg('Detects the language and transcribes when Parakeet can’t.')
      : msg('Detects the spoken language for transcription.')
    if (is(installed.asrMulti)) return msg('Transcribes other languages after the meeting.')
    if (is(installed.asr)) {
      if (parakeet) return msg('Transcribes languages Parakeet doesn’t cover and takes over if needed.')
      if (installed.asrMulti) return msg('Transcribes English.')
      return installed.asrAfterMeeting ? msg('Transcribes recordings after the meeting.') : msg('Transcribes your meetings.')
    }
    if (is(installed.lid)) return msg('Detects the spoken language for transcription.')
    if (installed.smallerAsr?.some(is)) return msg('Takes over if a larger transcription model is too slow.')
    return msg('A transcription model Yogurt isn’t using.')
  }
  return [
    ...(catalog.parakeet ? [{ id: catalog.parakeet.id, name: catalog.parakeet.name,
      purpose: msg('Transcribes English and 24 other languages.'), file: join('asr', fileNameFor(catalog.parakeet.url)), sha256: catalog.parakeet.sha256 }] : []),
    ...catalog.asr.map(m => ({
      id: m.id, name: m.name, purpose: whisperPurpose(fileNameFor(m.url)), file: join('asr', fileNameFor(m.url)), sha256: m.sha256,
    })),
    ...HAND_PICKED_ASR.map(m => ({ id: m.id, name: m.name, purpose: m.purpose, file: join('asr', m.file), sha256: m.sha256 })),
    ...catalog.models.flatMap(m => m.builds.map(b => ({
      id: `${m.id}/${b.quant}`, name: m.builds.length > 1 ? `${m.name} (${b.quant})` : m.name,
      purpose: msg('Writes summaries and answers questions.'), file: join('llm', fileNameFor(b.url)), sha256: b.sha256,
    }))),
    { id: catalog.embedding.id, name: catalog.embedding.name, purpose: msg('Helps you search across meetings.'), file: join('embed', fileNameFor(catalog.embedding.url)), sha256: catalog.embedding.sha256 },
    // the voice model of Tell speakers apart (Settings → Beta): there only once that was switched on
    ...(catalog.voices ? [{ id: catalog.voices.id, name: catalog.voices.name, purpose: msg('Tells speakers apart after a meeting.'), file: join('voices', fileNameFor(catalog.voices.url)), sha256: catalog.voices.sha256 }] : []),
  ]
}

/** Selected models stay protected while idle too: a recording or queued job can load them at any time. */
export function modelsInUse(installed?: Installed, loadedNotes?: string): string[] {
  if (!installed) return loadedNotes ? [loadedNotes] : []
  return [installed.asr, installed.asrMulti, installed.parakeet, installed.lid, ...(installed.smallerAsr ?? []),
    installed.llm, installed.recommendedLlm, installed.embed, loadedNotes].filter((p): p is string => !!p)
}

type File = { path: string; bytes: number; regular: boolean }
function filesOnDisk(dir: string): File[] {
  try {
    return readdirSync(dir).flatMap(name => {
      const path = join(dir, name)
      try {
        const s = lstatSync(path)
        // Never follow a link, including a link to a folder outside the models directory.
        return s.isDirectory() ? filesOnDisk(path) : [{ path, bytes: s.size, regular: s.isFile() }]
      } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
    })
  } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error }
}

export function createModelStorage(o: { dir: string; catalog: Catalog; activity(): ModelActivity; sha256Override?: string }) {
  const definitions = modelFiles(o.catalog)
  const inspect = () => {
    const files = new Map(filesOnDisk(resolve(o.dir)).map(f => [f.path, f]))
    const activity = o.activity()
    const inUse = new Set(activity.inUse.map(p => resolve(p)))
    const downloads = new Map([...activity.downloads].map(([p, fraction]) => [resolve(p), fraction]))
    const entries: { row: LocalModel; files: File[] }[] = []
    const add = (model: Pick<LocalModel, 'id' | 'name' | 'purpose'>, owned: File[], using: boolean, fraction?: number) => {
      owned.forEach(f => files.delete(f.path))
      entries.push({ files: owned, row: { id: model.id, name: model.name, purpose: model.purpose, bytes: owned.reduce((n, f) => n + f.bytes, 0), inUse: using,
        ...(fraction !== undefined ? { fraction } : {}),
        ...(using ? { blocked: 'in-use' as const } : fraction !== undefined ? { blocked: 'downloading' as const } : activity.busy ? { blocked: 'busy' as const } : {}),
      } })
    }
    for (const model of modelFiles(o.catalog, activity.installed, activity.parakeetOff)) {
      const path = resolve(o.dir, model.file), marker = files.get(path + '.ok')
      const fraction = downloads.get(path)
      const verified = files.get(path)?.regular && marker?.regular && marker.bytes <= 128
        && readFileSync(marker.path, 'utf8') === (o.sha256Override ?? model.sha256)
      if (!verified && fraction === undefined && !inUse.has(path)) continue
      const owned = ['', '.ok', '.tested', ...(fraction !== undefined ? ['.part'] : [])]
        .map(suffix => files.get(path + suffix)).filter((f): f is File => !!f)
      if (!owned.length && fraction === undefined) continue
      add(model, owned, inUse.has(path), fraction)
    }
    if (files.size) {
      const leftovers = [...files.values()]
      const paths = leftovers.map(f => f.path.replace(/\.(part|ok|tested)$/, ''))
      add({ id: 'unfinished', name: '', purpose: msg('Files left by older or unfinished downloads.') }, leftovers, leftovers.some(f => inUse.has(f.path) || inUse.has(f.path.replace(/\.(ok|tested)$/, ''))),
        paths.some(p => downloads.has(p)) ? 0 : undefined)
    }
    return entries
  }
  return {
    list(): ModelInventory {
      const models = inspect().map(e => e.row)
      return { models, bytes: models.reduce((n, m) => n + m.bytes, 0) }
    },
    remove(id: unknown): RemoveModelResult {
      if (typeof id !== 'string' || (id !== 'unfinished' && !definitions.some(m => m.id === id))) return 'missing'
      try {
        // Recheck on main, with no await between the guard and unlinking: loads cannot start in between.
        const entry = inspect().find(e => e.row.id === id)
        if (!entry) return 'missing'
        if (entry.row.blocked) return entry.row.blocked
        // Invalidate verification first if removing a later file fails.
        for (const f of entry.files.sort((a, b) => Number(b.path.endsWith('.ok')) - Number(a.path.endsWith('.ok')))) rmSync(f.path, { force: true })
        return 'removed'
      } catch (error) { console.warn('could not remove model files', error); return 'failed' }
    },
  }
}
