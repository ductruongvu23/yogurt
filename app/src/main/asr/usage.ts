import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { cpus } from 'node:os'

/** what one process uses now: memory it owns, processor (share of the whole computer), graphics memory and load */
export type Usage = { ramMb: number; cpu: number | null; gpuMb: number | null; gpu: number | null }

/**
 * Windows: one PowerShell kept open while someone looks, read a line of process ids, answers a line of JSON. Its first
 * answer takes seconds (the counters load), the next ones about one (the graphics counters sample for a second).
 */
const SCRIPT = String.raw`$ErrorActionPreference = 'SilentlyContinue'
while ($true) {
  $line = [Console]::In.ReadLine(); if ($line -eq $null) { break }
  $ids = @($line -split ',' | Where-Object { $_ } | ForEach-Object { [int]$_ })
  $out = @{}
  foreach ($p in (Get-Process -Id $ids)) { $out["$($p.Id)"] = @{ cpu = $p.CPU; ram = $p.PrivateMemorySize64; gpuMem = 0; gpu = 0 } }
  $paths = $ids | ForEach-Object { "\GPU Process Memory(pid_$($_)_*)\Dedicated Usage"; "\GPU Engine(pid_$($_)_*)\Utilization Percentage" }
  foreach ($s in (Get-Counter -Counter $paths).CounterSamples) {
    if ($s.InstanceName -match '^pid_(\d+)_') { $o = $out[$matches[1]]; if ($o) { if ($s.Path -like '*dedicated usage') { $o.gpuMem += $s.CookedValue } else { $o.gpu += $s.CookedValue } } }
  }
  [Console]::Out.WriteLine(($out | ConvertTo-Json -Compress -Depth 3))
}`

/** the PowerShell goes when nobody has asked for this long */
const IDLE_MS = 20_000
const ANSWER_MS = 15_000

type Raw = Record<string, { cpu: number | null; ram: number; gpuMem: number; gpu: number }>

/** processor time over wall time, as a share of all the computer's cores (Task Manager's way) */
export function cpuShare(prev: { cpu: number; at: number } | undefined, cpu: number | null, at: number, cores: number): number | null {
  if (cpu == null || !prev || at <= prev.at) return null
  return Math.max(0, Math.min(100, ((cpu - prev.cpu) / ((at - prev.at) / 1000) / cores) * 100))
}

export function createUsage(o: { platform?: NodeJS.Platform; spawnFn?: typeof spawn; now?: () => number } = {}) {
  const platform = o.platform ?? process.platform, spawnFn = o.spawnFn ?? spawn, now = o.now ?? Date.now
  let ps: ChildProcessWithoutNullStreams | undefined, buffer = '', idle: ReturnType<typeof setTimeout> | undefined
  let wait: ((line: string | null) => void) | undefined
  let queue = Promise.resolve<unknown>(undefined)
  const last = new Map<number, { cpu: number; at: number }>()
  const stop = () => { ps?.kill(); ps = undefined; wait?.(null); wait = undefined; last.clear() }
  const start = () => {
    const p = spawnFn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64')], { windowsHide: true })
    p.stdout.setEncoding('utf8')
    p.stdout.on('data', (d: string) => {
      buffer += d
      let at
      while ((at = buffer.indexOf('\n')) >= 0) { const line = buffer.slice(0, at).trim(); buffer = buffer.slice(at + 1); if (line) { wait?.(line); wait = undefined } }
    })
    p.on('exit', () => { if (ps === p) { ps = undefined; wait?.(null); wait = undefined } })
    p.on('error', () => { if (ps === p) { ps = undefined; wait?.(null); wait = undefined } })
    ps = p; buffer = ''
  }
  const ask = (pids: number[]) => new Promise<Raw>((resolve) => {
    if (!ps) start()
    const timer = setTimeout(() => { wait = undefined; stop(); resolve({}) }, ANSWER_MS)
    wait = (line) => { clearTimeout(timer); try { resolve(line ? (JSON.parse(line) as Raw) : {}) } catch { resolve({}) } }
    ps!.stdin.write(pids.join(',') + '\n')
  })
  return {
    /** each live process's use, by id; nothing where it cannot be read (not Windows, or the process is gone) */
    read(pids: number[]): Promise<Record<number, Usage>> {
      if (platform !== 'win32' || !pids.length) return Promise.resolve({})
      const run = queue.then(async () => {
        clearTimeout(idle)
        const raw = await ask(pids)
        idle = setTimeout(stop, IDLE_MS)
        const at = now(), cores = cpus().length || 1, out: Record<number, Usage> = {}
        for (const [id, r] of Object.entries(raw)) {
          const pid = Number(id)
          out[pid] = { ramMb: Math.round(r.ram / 1048576), cpu: cpuShare(last.get(pid), r.cpu, at, cores), gpuMb: Math.round(r.gpuMem / 1048576), gpu: Math.min(100, Math.round(r.gpu)) }
          if (r.cpu != null) last.set(pid, { cpu: r.cpu, at })
        }
        return out
      })
      queue = run.catch(() => undefined)
      return run
    },
    stop,
  }
}
