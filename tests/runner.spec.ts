import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { RunnerEngine } from '../src/engine/runner.ts'
import type { ProxyInfo } from '../src/types.ts'

const dirs: string[] = []
const engines: RunnerEngine[] = []

function makeTempDir(prefix = 'dsh-orca-run-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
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

function writeFakeCodex(dir: string, delayMs = 40): string {
  const script = join(dir, 'fake-codex')
  writeFileSync(
    script,
    `#!${process.execPath}
import fs from 'node:fs';
import path from 'node:path';
const args = process.argv.slice(2);
const outIdx = args.indexOf('-o');
const resultFile = outIdx >= 0 ? args[outIdx + 1] : null;
const prompt = args.at(-1) || '';
const outMatch = prompt.match(/写入目录：([^\\s]+)/);
console.log(JSON.stringify({ type: 'thread.started', thread_id: 'thr-fake-1' }));
console.log(JSON.stringify({ type: 'item.started', item: { type: 'command_execution', command: 'echo hello', status: 'in_progress' } }));
setTimeout(() => {
  if (outMatch) {
    fs.writeFileSync(path.join(outMatch[1], 'report.md'), '# Report\\nOK\\n');
  }
  console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Codex finished cleanly.' } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 25 } }));
  if (resultFile) fs.writeFileSync(resultFile, 'Codex finished cleanly.\\n');
  process.exit(0);
}, ${delayMs});
`,
  )
  chmodSync(script, 0o755)
  return script
}

function writeFakeSlowCli(dir: string): string {
  const script = join(dir, 'fake-slow')
  writeFileSync(
    script,
    `#!${process.execPath}
console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'cl-slow', model: 'sonnet' }));
setInterval(() => {
  console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'still working...' }] } }));
}, 100);
`,
  )
  chmodSync(script, 0o755)
  return script
}

describe('RunnerEngine', () => {
  it('dispatches parallel CLIs, streams live events via watch(), collects artifacts, and updates plan', async () => {
    const workDir = makeTempDir('dsh-orca-work-')
    const stateDir = makeTempDir('dsh-orca-state-')
    const fakeBin = writeFakeCodex(workDir, 60)

    const engine = new RunnerEngine({
      stateDir,
      binResolver: () => fakeBin,
      proxyResolver: async () => noProxy,
    })
    engines.push(engine)

    const plan = engine.savePlan('ses-1', {
      goal: '并行构建两个模块',
      steps: [
        { id: 's1', title: '模块 A', assignedAgent: 'codex' },
        { id: 's2', title: '模块 B', assignedAgent: 'codex' },
      ],
    })
    expect(plan.version).toBe(1)

    const watchPromise = engine.watch('ses-1', 0, 5_000)
    const [r1, r2] = await Promise.all([
      engine.dispatch({ sessionId: 'ses-1', stepId: 's1', agent: 'codex', title: '模块 A', prompt: 'build A', cwd: workDir }),
      engine.dispatch({ sessionId: 'ses-1', stepId: 's2', agent: 'codex', title: '模块 B', prompt: 'build B', cwd: workDir }),
    ])

    const watchUpdate = await watchPromise
    expect(watchUpdate.changed).toBe(true)
    expect(watchUpdate.events.length).toBeGreaterThan(0)

    const finished = await engine.waitRuns([r1.id, r2.id], 10_000)
    expect(finished.every((r) => r.status === 'succeeded')).toBe(true)
    expect(finished[0]!.resultText).toBe('Codex finished cleanly.')
    expect(finished[0]!.artifacts.map((a) => a.name)).toEqual(['report.md'])
    expect(finished[0]!.artifacts[0]!.sha256).toMatch(/^[a-f0-9]{64}$/)

    const finalPlan = engine.snapshot('ses-1').plan!
    expect(finalPlan.steps.every((s) => s.status === 'done')).toBe(true)
  })

  it('cancels a running CLI cleanly and supports retryRun', async () => {
    const workDir = makeTempDir('dsh-orca-cancel-')
    const stateDir = makeTempDir('dsh-orca-state-')
    const slowBin = writeFakeSlowCli(workDir)
    const fastBin = writeFakeCodex(workDir, 30)

    const engine = new RunnerEngine({
      stateDir,
      binResolver: (agent) => (agent === 'claude' ? slowBin : fastBin),
      proxyResolver: async () => noProxy,
    })
    engines.push(engine)

    const run = await engine.dispatch({
      sessionId: 'ses-2',
      agent: 'claude',
      title: '长耗时分析',
      prompt: 'analyze',
      cwd: workDir,
    })

    await new Promise((r) => setTimeout(r, 150))
    const canceled = await engine.cancelRun(run.id)
    expect(canceled?.status).toBe('canceled')

    const retried = await engine.retryRun(run.id, 'codex')
    const [done] = await engine.waitRuns([retried.id], 10_000)
    expect(done!.status).toBe('succeeded')
    expect(done!.agent).toBe('codex')
  })
})
