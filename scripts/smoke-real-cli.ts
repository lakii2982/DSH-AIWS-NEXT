#!/usr/bin/env node
/**
 * Real-CLI end-to-end smoke test for DSH-AIWS-NEXT (Orca).
 * Launches real local CLIs through RunnerEngine, streams live events, and verifies artifacts.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { RunnerEngine } from '../src/engine/runner.ts'
import type { AgentId } from '../src/types.ts'

async function main() {
  const args = process.argv.slice(2)
  const requested = (args.length ? args : ['codex', 'antigravity']) as AgentId[]
  const workDir = mkdtempSync(join(tmpdir(), 'dsh-orca-smoke-work-'))
  const stateDir = mkdtempSync(join(tmpdir(), 'dsh-orca-smoke-state-'))
  const engine = new RunnerEngine({ stateDir })

  console.log(`=== DSH-AIWS-NEXT Real CLI Smoke ===`)
  console.log(`Targets: ${requested.join(', ')}`)
  console.log(`WorkDir: ${workDir}`)

  const doc = await engine.doctor()
  console.log(`Proxy: ${doc.proxy.url ?? doc.proxy.socks ?? 'none'} (${doc.proxy.source}, alive=${doc.proxy.alive})`)

  const sessionId = 'smoke-session-1'
  engine.savePlan(sessionId, {
    goal: 'Real CLI parallel smoke verification',
    steps: requested.map((agent, i) => ({
      id: `step-${i + 1}`,
      title: `Smoke ${agent}`,
      assignedAgent: agent,
    })),
  })

  // Background live event printer via watch()
  const ac = new AbortController()
  const watcher = (async () => {
    let seq = 0
    while (!ac.signal.aborted) {
      const update = await engine.watch(sessionId, seq, 5_000, ac.signal)
      seq = update.latestSeq
      for (const ev of update.events) {
        console.log(`  [LIVE #${ev.seq}][${ev.agent}][${ev.kind}] ${ev.title ? `${ev.title}: ` : ''}${ev.text.slice(0, 160)}`)
      }
    }
  })()

  try {
    const dispatched = await Promise.all(
      requested.map((agent, i) =>
        engine.dispatch({
          sessionId,
          stepId: `step-${i + 1}`,
          agent,
          title: `Smoke ${agent}`,
          prompt: `Reply with a single short line: "ORCA_SMOKE_OK_${agent.toUpperCase()}". Do not ask questions.`,
          cwd: workDir,
          timeoutMs: 90_000,
        }),
      ),
    )

    const results = await engine.waitRuns(
      dispatched.map((r) => r.id),
      95_000,
    )

    ac.abort()
    await watcher.catch(() => {})

    console.log('\n=== Smoke Summary ===')
    let allOk = true
    for (const run of results) {
      const ok = run.status === 'succeeded'
      if (!ok) allOk = false
      console.log(
        `${ok ? '✅' : '❌'} ${run.agent} (${run.protocol}) | status=${run.status} | duration=${run.durationMs ?? 0}ms | session=${run.cliSessionId ?? '-'}`,
      )
      console.log(`   summary: ${run.summary}`)
      if (run.error) console.log(`   error: ${run.error}`)
    }

    if (!allOk) process.exitCode = 1
  } finally {
    ac.abort()
    engine.close()
    rmSync(workDir, { recursive: true, force: true })
    rmSync(stateDir, { recursive: true, force: true })
  }
}

void main()
