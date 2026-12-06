import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RunnerEngine } from '../src/engine/runner.ts'
import { createOrcaTools } from '../src/plugin/tools.ts'
import type { ProxyInfo } from '../src/types.ts'

const dirs: string[] = []
const engines: RunnerEngine[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-orca-tools-'))
  dirs.push(dir)
  return dir
}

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

describe('Orca DSH Tools', () => {
  it('supports full plan -> parallel dispatch -> wait -> logs flow with session isolation', async () => {
    const workDir = makeTempDir()
    const stateDir = makeTempDir()
    const fakeCli = join(workDir, 'fake-codex')
    writeFileSync(
      fakeCli,
      `#!${process.execPath}
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thr-t1' }));
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Tool result OK' } }));
`,
    )
    chmodSync(fakeCli, 0o755)

    const engine = new RunnerEngine({
      stateDir,
      binResolver: () => fakeCli,
      proxyResolver: async () => noProxy,
    })
    engines.push(engine)

    const toolsA = Object.fromEntries(
      createOrcaTools(engine, { sessionId: 'ses-A', getDefaultCwd: () => workDir }).map((t) => [t.name, t]),
    )
    const toolsB = Object.fromEntries(
      createOrcaTools(engine, { sessionId: 'ses-B', getDefaultCwd: () => workDir }).map((t) => [t.name, t]),
    )

    const agentsRes = (await toolsA.orca_agents!.execute({})) as { agents: Array<{ id: string }> }
    expect(agentsRes.agents.map((a) => a.id)).toEqual(['codex', 'claude', 'antigravity', 'opencode'])

    const planRes = (await toolsA.orca_plan!.execute({
      goal: '端到端验证',
      steps: [{ id: 's1', title: '子任务 1', assigned_agent: 'codex' }],
    })) as { version: number }
    expect(planRes.version).toBe(1)

    const disp = (await toolsA.orca_dispatch!.execute({
      agent: 'codex',
      title: '子任务 1',
      prompt: 'do work',
      step_id: 's1',
    })) as { run_id: string }

    const waited = (await toolsA.orca_wait!.execute({ run_ids: [disp.run_id] })) as {
      runs: Array<{ status: string; result_text: string }>
    }
    expect(waited.runs[0]!.status).toBe('succeeded')
    expect(waited.runs[0]!.result_text).toBe('Tool result OK')

    const logs = (await toolsA.orca_logs!.execute({ run_id: disp.run_id })) as { events: unknown[] }
    expect(logs.events.length).toBeGreaterThan(0)

    // Session B must NOT access Session A's run!
    await expect(toolsB.orca_logs!.execute({ run_id: disp.run_id })).rejects.toThrow('找不到运行记录')
    await expect(toolsB.orca_cancel!.execute({ run_id: disp.run_id })).rejects.toThrow('找不到运行记录')
  })
})
