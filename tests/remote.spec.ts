import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { remoteMethods } from '@deepseek-ai/dsh-typert-protocol'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { RunnerEngine } from '../src/engine/runner.ts'
import { OrcaRemote } from '../src/plugin/remote.ts'
import type { ProxyInfo } from '../src/types.ts'

const dirs: string[] = []
const engines: RunnerEngine[] = []

const noProxy: ProxyInfo = {
  source: 'disabled',
  url: null,
  socks: null,
  alive: false,
  detail: 'test',
  env: {},
}

afterEach(() => {
  while (engines.length) engines.pop()!.close()
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true })
})

describe('OrcaRemote Typert Service', () => {
  it('registers all expected Remote endpoints and enforces session scoping', async () => {
    const stateDir = mkdtempSync(join(tmpdir(), 'dsh-orca-remote-'))
    dirs.push(stateDir)
    const engine = new RunnerEngine({ stateDir, proxyResolver: async () => noProxy })
    engines.push(engine)

    const root = new Context()
    const service = new OrcaRemote(root, engine)

    const markers = remoteMethods(service)
    expect(markers.map((m) => m.method)).toEqual([
      'snapshot',
      'watch',
      'listAgents',
      'doctor',
      'setAgent',
      'cancelRun',
      'retryRun',
    ])

    const snap = await service.snapshot('ses-x' as SessionId)
    expect(snap.sessionId).toBe('ses-x')
    expect(snap.runs).toEqual([])

    const toggled = await service.setAgent('opencode', false)
    expect(toggled.find((a) => a.id === 'opencode')?.enabled).toBe(false)

    const doc = await service.doctor()
    expect(doc.proxy.env).toEqual({})

    await expect(service.cancelRun('ses-x' as SessionId, 'non-existent')).rejects.toThrow('找不到该运行')
  })
})
