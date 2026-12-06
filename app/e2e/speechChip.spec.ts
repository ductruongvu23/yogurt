import { _electron as electron, expect, test, type ElectronApplication } from '@playwright/test'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const fake = <T>(app: ElectronApplication, fn: string, arg?: unknown): Promise<T> =>
  app.evaluate((_e, [fn, arg]) => (globalThis as unknown as Record<string, Record<string, (a?: unknown) => unknown>>).__fake__[fn as string](arg), [fn, arg] as const) as Promise<T>

test("a meeting's speech chip picks the whisper model, keeps it, and lists the processes at work", async () => {
  const userData = mkdtempSync(join(tmpdir(), 'yogurt-speech-'))
  // two whisper models on disk, checked
  mkdirSync(join(userData, 'models', 'asr'), { recursive: true })
  for (const f of ['ggml-large-v3-q5_0.bin', 'ggml-large-v3-turbo-q5_0.bin']) for (const x of ['', '.ok']) writeFileSync(join(userData, 'models', 'asr', f + x), 'x')
  const app = await electron.launch({ args: [join(import.meta.dirname, '../out/main/index.js')], env: { ...process.env, YOGURT_FAKE: '1', YOGURT_USER_DATA: userData } })
  try {
    const page = await app.firstWindow()
    await expect(page.getByTestId('home')).toBeVisible()
    const id = await fake<string>(app, 'bigMeeting', 4)
    await fake(app, 'go', `/note/${id}`)
    await page.getByTestId('note-speech').click()
    await expect(page.getByTestId('speech-menu')).toBeVisible()
    await expect(page.getByTestId('speech-choice-auto')).toHaveAttribute('aria-checked', 'true')
    await page.getByTestId('speech-choice-ggml-large-v3-turbo-q5_0.bin').click()
    await expect(page.getByTestId('speech-choice-ggml-large-v3-turbo-q5_0.bin')).toHaveAttribute('aria-checked', 'true')
    expect(JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).asrModel).toBe('ggml-large-v3-turbo-q5_0.bin')
    // the app itself is always at work, with what it uses where that can be read
    await expect(page.getByTestId('speech-process-app')).toContainText('PID')
    if (process.platform === 'win32') await expect(page.getByTestId('speech-process-app')).toContainText('RAM', { timeout: 20_000 })
    await page.getByTestId('speech-choice-auto').click()
    await expect(page.getByTestId('speech-choice-auto')).toHaveAttribute('aria-checked', 'true')
    expect(JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')).asrModel).toBeUndefined()
    await page.keyboard.press('Escape')
    await expect(page.getByTestId('speech-menu')).toBeHidden()
  } finally { await app.close() }
})
