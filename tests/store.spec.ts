import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaStore } from '../src/engine/store.ts'
import type { CliRun, StreamEvent } from '../src/types.ts'

const startedAt = '2026-12-06T10:00:00.000Z'

function makeRun(id: string, fields: Partial<CliRun> = {}): CliRun {
  return {
    id,
    sessionId: 'session',
    agent: 'codex',
    protocol: 'stream-json',
    title: `Run ${id}`,
    prompt: 'Read the workspace.',
    cwd: '/workspace',
    outputDir: '/workspace/output',
    status: 'queued',
    summary: '',
    resultText: '',
    artifacts: [],
    startedAt,
    updatedAt: startedAt,
    ...fields,
  }
}

function append(store: OrcaStore, fields: Partial<Omit<StreamEvent, 'seq'>> = {}): StreamEvent {
  return store.appendEvent({
    runId: 'run',
    sessionId: 'session',
    agent: 'codex',
    kind: 'message',
    text: 'Hello',
    at: startedAt,
    ...fields,
  })
}

describe('OrcaStore', () => {
  let store: OrcaStore
  let tempDir: string | undefined

  beforeEach(() => {
    store = new OrcaStore(':memory:')
  })

  afterEach(() => {
    store.close()
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true })
      tempDir = undefined
    }
  })

  function useFileStore(): string {
    store.close()
    tempDir = mkdtempSync(join(tmpdir(), 'dsh-orca-store-'))
    const path = join(tempDir, 'nested', 'orca.sqlite')
    store = new OrcaStore(path)
    return path
  }

  it('defaults all agents to enabled and persists preference changes across connections', () => {
    const path = useFileStore()
    const defaults = { codex: true, claude: true, antigravity: true, opencode: true }
    expect(store.getAgentPrefs()).toEqual(defaults)
    expect(store.isAgentEnabled('codex')).toBe(true)
    store.setAgentEnabled('codex', false)
    store.setAgentEnabled('claude', false)
    store.setAgentEnabled('claude', true)

    const second = new OrcaStore(path)
    try {
      expect(second.getAgentPrefs()).toEqual({ ...defaults, codex: false })
      expect(second.isAgentEnabled('codex')).toBe(false)
      second.setAgentEnabled('opencode', false)
      expect(store.isAgentEnabled('opencode')).toBe(false)
    } finally {
      second.close()
    }
  })

  it('stores ordered plan steps, tracks revisions, and resets links only for reset steps', () => {
    expect(store.getPlan('session')).toBeNull()
    const first = store.savePlan('session', {
      goal: 'Review the workspace',
      steps: [
        { id: 'review', title: 'Review', description: 'Inspect source', assignedAgent: 'self' },
        { id: 'test', title: 'Test', dependsOn: ['review'] },
      ],
    })
    expect(first).toMatchObject({
      sessionId: 'session',
      version: 1,
      steps: [
        { id: 'review', description: 'Inspect source', assignedAgent: 'self', status: 'pending', dependsOn: [] },
        { id: 'test', status: 'pending', dependsOn: ['review'] },
      ],
    })
    const second = store.updateStepStatus('session', 'review', {
      status: 'running',
      runId: 'review-run',
      assignedAgent: 'claude',
    })
    expect(second?.version).toBe(2)
    expect(second?.steps[0]).toMatchObject({
      status: 'running',
      runId: 'review-run',
      assignedAgent: 'claude',
      updatedAt: second?.updatedAt,
    })
    expect(store.updateStepStatus('session', 'missing', { status: 'done' })).toBeNull()
    expect(store.updateStepStatus('missing', 'review', { status: 'done' })).toBeNull()
    expect(store.getPlan('session')).toEqual(second)

    const third = store.savePlan('session', {
      goal: 'Review and verify',
      steps: [
        { id: 'review', title: 'Review source' },
        { id: 'publish', title: 'Publish', dependsOn: ['review'] },
      ],
    })
    expect(third.version).toBe(3)
    expect(third.steps.map(step => step.id)).toEqual(['review', 'publish'])
    expect(third.steps[0]).toMatchObject({ status: 'running', runId: 'review-run', assignedAgent: 'claude' })
    expect(third.steps[0]?.description).toBeUndefined()
    const fourth = store.savePlan('session', {
      goal: third.goal,
      steps: [{ id: 'review', title: 'Review source', status: 'done' }],
    })
    expect(fourth.steps[0]).toMatchObject({ status: 'done', runId: 'review-run' })
    const fifth = store.savePlan('session', {
      goal: fourth.goal,
      steps: [{ id: 'review', title: 'Review source', status: 'pending' }],
    })
    expect(fifth.steps[0]?.runId).toBeUndefined()

    store.updateStepStatus('session', 'review', { status: 'running', runId: 'retry' })
    const reset = store.updateStepStatus('session', 'review', { status: 'pending' })
    expect(reset?.version).toBe(7)
    expect(reset?.steps[0]?.runId).toBeUndefined()
    expect(store.getPlan('session')).toEqual(reset)
  })

  it('round-trips all run fields, applies partial updates, and filters active runs', () => {
    const run = makeRun('primary', {
      stepId: 'review',
      protocol: 'acp',
      model: 'model',
      status: 'running',
      pid: 321,
      cliSessionId: 'cli-session',
      exitCode: null,
      signal: null,
      summary: 'Working',
      resultText: 'Partial output',
      usage: { inputTokens: 10, raw: { context: ['one', 'two'] } },
      artifacts: [{
        name: 'report.txt',
        relativePath: 'report.txt',
        absolutePath: '/workspace/output/report.txt',
        sizeBytes: 100,
        sha256: 'hash',
      }],
    })
    expect(store.createRun(run)).toEqual(run)
    expect(store.getRun(run.id)).toEqual(run)
    expect(() => store.createRun(run)).toThrow()
    expect(store.getRun('missing')).toBeNull()
    expect(store.updateRun('missing', { status: 'canceled' })).toBeNull()

    const finishedAt = '2026-12-06T10:00:01.500Z'
    const patch = {
      status: 'succeeded',
      exitCode: 0,
      resultText: 'Full output',
      updatedAt: finishedAt,
      finishedAt,
      durationMs: 1500,
    } as const
    expect(store.updateRun(run.id, patch)).toEqual({ ...run, ...patch })
    expect(store.updateRun(run.id, { pid: undefined, signal: null })?.pid).toBeUndefined()
    expect(store.updateRun(run.id, { status: undefined, artifacts: undefined })).toMatchObject({
      status: patch.status, artifacts: run.artifacts,
    })
    expect(store.getRun(run.id)?.model).toBe('model')

    store.createRun(makeRun('next', { status: 'starting', startedAt: finishedAt }))
    store.createRun(makeRun('last', { status: 'queued', startedAt: finishedAt }))
    store.createRun(makeRun('other', { sessionId: 'other', status: 'running' }))
    store.createRun(makeRun('inactive', { status: 'canceled' }))
    expect(store.listRuns('session', 3).map(value => value.id)).toEqual(['last', 'next', 'inactive'])
    expect(store.listActiveRuns().map(value => value.id)).toEqual(['other', 'next', 'last'])
  })

  it('uses stable event cursors and returns the latest session tail in a snapshot', () => {
    const plan = store.savePlan('session', { goal: 'Track output', steps: [] })
    const run = store.createRun(makeRun('run'))
    const first = append(store, { title: 'First message', data: { text: 'World' } })
    const other = append(store, { runId: 'other-run', sessionId: 'other' })
    const second = append(store, { text: 'Second message' })
    const third = append(store, { runId: 'related-run' })
    expect(first.seq).toBeLessThan(other.seq)
    expect(other.seq).toBeLessThan(second.seq)
    expect(second.seq).toBeLessThan(third.seq)
    expect(store.listEvents('session')).toEqual([first, second, third])
    expect(store.listEvents('session', first.seq, 1)).toEqual([second])
    expect(store.listRunEvents('run')).toEqual([first, second])
    expect(store.listRunEvents('run', first.seq, 1)).toEqual([second])
    expect(store.listRunEvents('run', second.seq)).toEqual([])
    expect(store.latestSeq('session')).toBe(third.seq)
    expect(store.latestSeq('other')).toBe(other.seq)
    expect(store.snapshot('session', 2)).toEqual({
      sessionId: 'session',
      latestSeq: third.seq,
      plan,
      runs: [run],
      events: [second, third],
    })
    expect(store.snapshot('session', 0)).toMatchObject({ latestSeq: third.seq, events: [] })
    expect(store.snapshot('missing')).toEqual({
      sessionId: 'missing',
      latestSeq: 0,
      plan: null,
      runs: [],
      events: [],
    })
  })

  it('preserves runs and event cursors when a WAL database is closed and reopened', () => {
    const path = useFileStore()
    const run = store.createRun(makeRun('run'))
    const plan = store.savePlan('session', { goal: 'Resume later', steps: [] })
    const event = append(store)
    store.close()
    store = new OrcaStore(path)
    expect(store.snapshot('session')).toEqual({
      sessionId: 'session',
      latestSeq: event.seq,
      plan,
      runs: [run],
      events: [event],
    })
    expect(append(store).seq).toBeGreaterThan(event.seq)

    const database = new DatabaseSync(path, { readOnly: true })
    try {
      expect(database.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('wal')
      const indexes = database.prepare(`
        SELECT name FROM sqlite_schema WHERE type = 'index' AND name NOT LIKE 'sqlite_%'
      `).all().map(row => row.name)
      expect(indexes).toEqual(expect.arrayContaining([
        'cli_runs_session_started',
        'stream_events_session_seq',
        'stream_events_run_seq',
      ]))
    } finally {
      database.close()
    }
  })

  it('includes older active runs in the initial snapshot', () => {
    store.createRun(makeRun('oldest', { status: 'running' }))
    for (let index = 0; index < 100; index++) {
      store.createRun(makeRun(`completed-${index}`, { status: 'succeeded' }))
    }

    expect(store.listRuns('session', 1).map(run => run.id)).toEqual(['completed-99'])
    const { runs } = store.snapshot('session', 0)
    expect(runs).toHaveLength(101)
    expect(runs.at(-1)).toMatchObject({ id: 'oldest', status: 'running' })
  })

  it('reconciles missing and dead processes while keeping live, terminal, and historic records intact', () => {
    store.createRun(makeRun('dead', { status: 'running', pid: 123 }))
    store.createRun(makeRun('queued'))
    store.createRun(makeRun('starting', { status: 'starting' }))
    store.createRun(makeRun('alive', { status: 'running', pid: 456 }))
    store.createRun(makeRun('finished', { status: 'failed', pid: 987 }))
    const earlier = append(store, { runId: 'dead', text: 'Previous output' })
    const isPidAlive = vi.fn((pid: number) => pid === 456)

    const interrupted = store.reconcileStaleRuns(isPidAlive)
    expect(interrupted.map(run => run.id)).toEqual(['dead', 'queued', 'starting'])
    expect(interrupted[0]?.error).toContain('123')
    expect(interrupted[1]?.error).toContain('No process ID')
    for (const run of interrupted) {
      expect(run.status).toBe('interrupted')
      expect(run.finishedAt).toBe(run.updatedAt)
      expect(run.durationMs).toBeGreaterThanOrEqual(0)
      expect(store.getRun(run.id)).toEqual(run)
      expect(store.listRunEvents(run.id).at(-1)).toMatchObject({
        kind: 'error',
        text: run.error,
        at: run.finishedAt,
        data: { status: 'interrupted' },
      })
    }
    expect(isPidAlive.mock.calls).toEqual([[123], [456]])
    expect(store.listRunEvents('dead')[0]).toEqual(earlier)
    expect(store.getRun('alive')?.status).toBe('running')
    expect(store.getRun('finished')?.status).toBe('failed')
    expect(store.reconcileStaleRuns(isPidAlive)).toEqual([])
    expect(store.listEvents('session')).toHaveLength(4)
  })

  it('rolls back run and event reconciliation together when the PID probe fails', () => {
    store.createRun(makeRun('queued'))
    store.createRun(makeRun('running', { status: 'running', pid: 123 }))
    expect(() => store.reconcileStaleRuns(() => {
      throw new Error('PID probe failed')
    })).toThrow('PID probe failed')
    expect(store.getRun('queued')?.status).toBe('queued')
    expect(store.listEvents('session')).toEqual([])
    expect(store.reconcileStaleRuns(() => false)).toHaveLength(2)
  })

  it('keeps plan revisions and event sequences consistent under concurrent writes', async () => {
    const path = useFileStore()
    const gate = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT)
    const storeModule = fileURLToPath(new URL('../src/engine/store.ts', import.meta.url))
    const script = `
      const { workerData } = require('node:worker_threads')
      const { OrcaStore } = require(workerData.storeModule)
      const store = new OrcaStore(workerData.path)
      const ready = new Int32Array(workerData.gate)
      if (Atomics.add(ready, 0, 1) === 0) {
        if (Atomics.wait(ready, 0, 1, 5000) === 'timed-out') throw new Error('Second worker did not start')
      } else {
        Atomics.notify(ready, 0)
      }
      for (let index = 0; index < 20; index++) {
        store.savePlan('session', { goal: 'Write concurrently', steps: [] })
        store.appendEvent({
          runId: workerData.runId,
          sessionId: 'session',
          agent: 'codex',
          kind: 'message',
          text: String(index),
          at: new Date().toISOString(),
        })
      }
      store.close()
    `
    const workers = ['first', 'second'].map(runId => new Worker(script, {
      eval: true,
      workerData: { path, storeModule, gate, runId },
    }))
    try {
      await Promise.all(workers.map(worker => new Promise<void>((resolve, reject) => {
        worker.once('error', reject)
        worker.once('exit', code => {
          if (code === 0) resolve()
          else reject(new Error(`SQLite worker exited with code ${code}`))
        })
      })))
    } finally {
      await Promise.all(workers.map(worker => worker.terminate()))
    }
    expect(store.getPlan('session')?.version).toBe(40)
    expect(store.listEvents('session').map(event => event.seq)).toEqual(
      Array.from({ length: 40 }, (_, index) => index + 1),
    )
    for (const runId of ['first', 'second']) {
      expect(store.listRunEvents(runId).map(event => Number(event.text))).toEqual(
        Array.from({ length: 20 }, (_, index) => index),
      )
    }
  })
})
