import { app, BrowserWindow, clipboard, ClipboardItem, dialog, ipcMain, ShareMenu } from 'electron'
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { fileNameFor, toClipboard, toMarkdownFile, transcriptClipboard } from '../shared/exportNotes'
import { reportFooter, reportHtml } from '../shared/pdfReport'
import type { Meeting } from '../shared/types'
import type { Store } from './store'
import { isFake } from './paths'
import { t } from '../shared/i18n'
import { projectWebsite } from '../shared/project'

/** the notes on the side shown, falling back to the person's own when the enhanced ones are not there */
function notesOf(store: Pick<Store, 'notes'>, id: string, side: unknown) {
  const { mine, enhanced } = store.notes(id)
  return side === 'enhanced' && enhanced != null ? { md: enhanced, summary: true } : { md: mine, summary: false }
}

/** how long one PDF may take to print before the export gives up */
export const PRINT_TIMEOUT_MS = 30_000

/** The page printed to PDF in a hidden window with no script, given up on after PRINT_TIMEOUT_MS; the window never outlives it */
async function printPdf(htmlFile: string, title: string): Promise<Buffer> {
  const win = new BrowserWindow({ show: false, webPreferences: { javascript: false, sandbox: true, contextIsolation: true } })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const print = (async () => {
      // pathToFileURL, not loadFile: loadFile leaves % in a folder name unescaped, so "50%25" would point elsewhere
      await win.loadURL(pathToFileURL(htmlFile).href)
      return win.webContents.printToPDF({ pageSize: 'A4', printBackground: true, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: reportFooter(title) })
    })()
    print.catch(() => {}) // after a timeout the window is gone and this rejects; the race has already answered
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('PDF print timed out')), PRINT_TIMEOUT_MS) })
    return await Promise.race([print, late])
  } finally {
    clearTimeout(timer)
    if (!win.isDestroyed()) win.destroy()
  }
}

/**
 * Copy and export. The window only says which meeting and which side; the text is built here from what is saved,
 * and the file goes where the save dialog says, never to a path the window made up.
 */
export function hookShare(d: { store: Pick<Store, 'meeting' | 'notes' | 'segments'>; window: () => BrowserWindow | undefined; includeRecordingCredit: () => boolean }) {
  ipcMain.handle('share:app-link', (event, x: unknown, y: unknown) => {
    const win = d.window()
    if (process.platform !== 'darwin' || !win || win.isDestroyed() || win.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) return false
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return false
    const zoom = event.sender.getZoomFactor()
    const [width, height] = win.getContentSize()
    new ShareMenu({ urls: [projectWebsite] }).popup({
      window: win,
      x: Math.max(0, Math.min(width - 1, Math.round(x * zoom))),
      y: Math.max(0, Math.min(height - 1, Math.round(y * zoom))),
    })
    return true
  })
  ipcMain.handle('share:copy', async (_e, id: unknown, what: unknown, side: unknown): Promise<'copied' | 'nothing' | 'failed'> => {
    if (typeof id !== 'string' || (what !== 'notes' && what !== 'transcript')) return 'nothing'
    const notes = what === 'notes' ? notesOf(d.store, id, side) : null
    const data = notes
      ? toClipboard(notes.md, notes.summary && d.includeRecordingCredit())
      : transcriptClipboard(d.store.segments(id))
    if (!data.text.trim()) return 'nothing'
    try {
      await clipboard.write([new ClipboardItem({ 'text/plain': data.text, 'text/html': data.html })])
      return 'copied'
    } catch (err) {
      console.error('copy failed', err)
      return 'failed'
    }
  })
  const kinds = {
    md: { title: () => t('Export Markdown'), filter: { name: 'Markdown', extensions: ['md'] } },
    pdf: { title: () => t('Export PDF report'), filter: { name: 'PDF', extensions: ['pdf'] } },
  }
  /** Where the dialog says (tests name the file themselves), staged on the destination's filesystem so a failed write never truncates an earlier export */
  async function saveTo(kind: 'md' | 'pdf', m: Meeting, write: (staging: string) => Promise<string>): Promise<'saved' | 'cancelled' | 'failed'> {
    let path: string | undefined = isFake() ? process.env.YOGURT_EXPORT_PATH : undefined
    if (!path) {
      const opts = { title: kinds[kind].title(), defaultPath: join(app.getPath('documents'), fileNameFor(m.title, m.startedAt, kind)), filters: [kinds[kind].filter] }
      const win = d.window()
      const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
      if (r.canceled || !r.filePath) return 'cancelled'
      path = r.filePath
    }
    let staging: string | undefined
    try {
      staging = await mkdtemp(join(dirname(path), '.yogurt-export-'))
      await rename(await write(staging), path)
      return 'saved'
    } catch (err) {
      console.error('export failed', err)
      return 'failed'
    } finally {
      if (staging) await rm(staging, { recursive: true, force: true }).catch((err) => console.warn('export cleanup failed', err))
    }
  }
  ipcMain.handle('share:save', async (_e, id: unknown, side: unknown): Promise<'saved' | 'cancelled' | 'failed'> => {
    const m = typeof id === 'string' ? d.store.meeting(id) : undefined
    if (!m) return 'failed'
    return saveTo('md', m, async (staging) => {
      const file = join(staging, 'notes.md')
      await writeFile(file, toMarkdownFile(m, notesOf(d.store, m.id, side).md, d.store.segments(m.id), d.includeRecordingCredit()), 'utf8')
      return file
    })
  })
  ipcMain.handle('share:save-pdf', async (_e, id: unknown, side: unknown): Promise<'saved' | 'cancelled' | 'failed'> => {
    const m = typeof id === 'string' ? d.store.meeting(id) : undefined
    if (!m) return 'failed'
    return saveTo('pdf', m, async (staging) => {
      // a file, not a data: URL, which Chromium caps at 2 MB: long transcripts pass that
      const page = join(staging, 'report.html'), file = join(staging, 'report.pdf')
      await writeFile(page, reportHtml(m, notesOf(d.store, m.id, side).md, d.store.segments(m.id), d.includeRecordingCredit()), 'utf8')
      await writeFile(file, await printPdf(page, m.title))
      return file
    })
  })
}
