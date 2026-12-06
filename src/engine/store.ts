import { mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync, type SQLOutputValue, type StatementSync } from 'node:sqlite'
import {
  ALL_AGENT_IDS,
  type AgentId,
  type CliRun,
  type PlanInput,
  type PlanStep,
  type SessionPlan,
  type SessionSnapshot,
  type StepStatus,
  type StreamEvent,
} from '../types.ts'

type Row = Record<string, SQLOutputValue>
type RunPatch = Partial<Omit<CliRun, 'id' | 'sessionId' | 'agent' | 'startedAt'>>
type StepPatch = {
  status?: StepStatus
  runId?: string
  assignedAgent?: AgentId | 'self'
  /** Only apply the update if the step currently points to this runId. */
  expectedRunId?: string
}

function readPlan(row: Row): SessionPlan {
  return {
    sessionId: row.session_id as string,
    goal: row.goal as string,
    version: row.version as number,
    steps: JSON.parse(row.steps_json as string) as PlanStep[],
    updatedAt: row.updated_at as string,
  }
}

function runValues(run: CliRun) {
  return {
    id: run.id,
    session_id: run.sessionId,
    step_id: run.stepId ?? null,
    agent: run.agent,
    protocol: run.protocol,
    title: run.title,
    prompt: run.prompt,
    cwd: run.cwd,
    output_dir: run.outputDir,
    model: run.model ?? null,
    status: run.status,
    pid: run.pid ?? null,
    cli_session_id: run.cliSessionId ?? null,
    exit_code: run.exitCode ?? null,
    signal: run.signal ?? null,
    summary: run.summary,
    result_text: run.resultText,
    error: run.error ?? null,
    usage_json: run.usage === undefined ? null : JSON.stringify(run.usage),
    artifacts_json: JSON.stringify(run.artifacts),
    started_at: run.startedAt,
    updated_at: run.updatedAt,
    finished_at: run.finishedAt ?? null,
    duration_ms: run.durationMs ?? null,
  }
}

function readRun(row: Row): CliRun {
  return {
    id: row.id as string,
    sessionId: row.session_id as string,
    stepId: (row.step_id ?? undefined) as CliRun['stepId'],
    agent: row.agent as CliRun['agent'],
    protocol: row.protocol as CliRun['protocol'],
    title: row.title as string,
    prompt: row.prompt as string,
    cwd: row.cwd as string,
    outputDir: row.output_dir as string,
    model: (row.model ?? undefined) as CliRun['model'],
    status: row.status as CliRun['status'],
    pid: (row.pid ?? undefined) as CliRun['pid'],
    cliSessionId: (row.cli_session_id ?? undefined) as CliRun['cliSessionId'],
    exitCode: row.exit_code as CliRun['exitCode'],
    signal: row.signal as CliRun['signal'],
    summary: row.summary as string,
    resultText: row.result_text as string,
    error: (row.error ?? undefined) as CliRun['error'],
    usage: row.usage_json === null ? undefined : JSON.parse(row.usage_json as string) as CliRun['usage'],
    artifacts: JSON.parse(row.artifacts_json as string) as CliRun['artifacts'],
    startedAt: row.started_at as string,
    updatedAt: row.updated_at as string,
    finishedAt: (row.finished_at ?? undefined) as CliRun['finishedAt'],
    durationMs: (row.duration_ms ?? undefined) as CliRun['durationMs'],
  }
}

function readEvent(row: Row): StreamEvent {
  return {
    seq: row.seq as number,
    runId: row.run_id as string,
    sessionId: row.session_id as string,
    agent: row.agent as AgentId,
    kind: row.kind as StreamEvent['kind'],
    title: (row.title ?? undefined) as StreamEvent['title'],
    text: row.text as string,
    data: row.data_json === null ? undefined : JSON.parse(row.data_json as string) as StreamEvent['data'],
    at: row.at as string,
  }
}

export class OrcaStore {
  readonly #database: DatabaseSync
  readonly #insertEvent: StatementSync

  constructor(dbPath = join(homedir(), '.dsh', 'state', 'dsh-orca', 'orca.sqlite')) {
    if (dbPath !== ':memory:') mkdirSync(dirname(dbPath), { recursive: true })
    this.#database = new DatabaseSync(dbPath)
    try {
      this.#database.exec(`
        PRAGMA busy_timeout = 5000;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;
        PRAGMA foreign_keys = ON;

        CREATE TABLE IF NOT EXISTS agent_prefs (
          agent_id TEXT PRIMARY KEY,
          enabled INTEGER NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS session_plans (
          session_id TEXT PRIMARY KEY,
          goal TEXT NOT NULL,
          version INTEGER NOT NULL,
          steps_json TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS cli_runs (
          id TEXT PRIMARY KEY,
          session_id TEXT NOT NULL,
          step_id TEXT,
          agent TEXT NOT NULL,
          protocol TEXT NOT NULL,
          title TEXT NOT NULL,
          prompt TEXT NOT NULL,
          cwd TEXT NOT NULL,
          output_dir TEXT NOT NULL,
          model TEXT,
          status TEXT NOT NULL,
          pid INTEGER,
          cli_session_id TEXT,
          exit_code INTEGER,
          signal TEXT,
          summary TEXT NOT NULL,
          result_text TEXT NOT NULL,
          error TEXT,
          usage_json TEXT,
          artifacts_json TEXT NOT NULL,
          started_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          finished_at TEXT,
          duration_ms INTEGER
        );
        CREATE INDEX IF NOT EXISTS cli_runs_session_started
          ON cli_runs (session_id, started_at);

        CREATE TABLE IF NOT EXISTS stream_events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          run_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          agent TEXT NOT NULL,
          kind TEXT NOT NULL,
          title TEXT,
          text TEXT NOT NULL,
          data_json TEXT,
          at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS stream_events_session_seq
          ON stream_events (session_id, seq);
        CREATE INDEX IF NOT EXISTS stream_events_run_seq
          ON stream_events (run_id, seq);
      `)
      this.#insertEvent = this.#database.prepare(`
        INSERT INTO stream_events (run_id, session_id, agent, kind, title, text, data_json, at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `)
    } catch (error) {
      this.#database.close()
      throw error
    }
  }

  close(): void {
    if (this.#database.isOpen) this.#database.close()
  }

  isAgentEnabled(agent: AgentId): boolean {
    const row = this.#database.prepare('SELECT enabled FROM agent_prefs WHERE agent_id = ?').get(agent)
    return row === undefined || row.enabled === 1
  }

  setAgentEnabled(agent: AgentId, enabled: boolean): void {
    this.#database.prepare(`
      INSERT INTO agent_prefs (agent_id, enabled, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (agent_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at
    `).run(agent, Number(enabled), new Date().toISOString())
  }

  getAgentPrefs(): Record<AgentId, boolean> {
    const rows = this.#database.prepare('SELECT agent_id, enabled FROM agent_prefs').all()
    const stored = new Map(rows.map(row => [row.agent_id, row.enabled === 1]))
    return Object.fromEntries(
      ALL_AGENT_IDS.map(agent => [agent, stored.get(agent) ?? true]),
    ) as Record<AgentId, boolean>
  }

  savePlan(sessionId: string, input: PlanInput): SessionPlan {
    return this.#transaction('write', () => {
      const previous = this.getPlan(sessionId)
      const previousSteps = new Map(previous?.steps.map(step => [step.id, step]))
      const updatedAt = new Date().toISOString()
      const steps: PlanStep[] = input.steps.map(step => {
        const prior = previousSteps.get(step.id)
        return {
          ...step,
          status: step.status ?? prior?.status ?? 'pending',
          assignedAgent: step.assignedAgent ?? prior?.assignedAgent,
          dependsOn: step.dependsOn ?? [],
          runId: step.status === 'pending' ? undefined : prior?.runId,
          updatedAt,
        }
      })
      const plan = {
        sessionId,
        goal: input.goal,
        version: (previous?.version ?? 0) + 1,
        steps,
        updatedAt,
      }
      this.#writePlan(plan)
      return plan
    })
  }

  updateStepStatus(sessionId: string, stepId: string, patch: StepPatch): SessionPlan | null {
    return this.#transaction('write', () => {
      const plan = this.getPlan(sessionId)
      const step = plan?.steps.find(candidate => candidate.id === stepId)
      if (!plan || !step) return null
      if (patch.expectedRunId !== undefined && step.runId !== patch.expectedRunId) return plan
      const updatedAt = new Date().toISOString()
      step.status = patch.status ?? step.status
      step.runId = patch.runId ?? (patch.status === 'pending' ? undefined : step.runId)
      step.assignedAgent = patch.assignedAgent ?? step.assignedAgent
      step.updatedAt = updatedAt
      plan.updatedAt = updatedAt
      plan.version += 1
      this.#writePlan(plan)
      return plan
    })
  }

  getPlan(sessionId: string): SessionPlan | null {
    const row = this.#database.prepare('SELECT * FROM session_plans WHERE session_id = ?').get(sessionId)
    return row ? readPlan(row) : null
  }

  #writePlan(plan: SessionPlan): void {
    this.#database.prepare(`
      INSERT INTO session_plans (session_id, goal, version, steps_json, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (session_id) DO UPDATE SET
        goal = excluded.goal,
        version = excluded.version,
        steps_json = excluded.steps_json,
        updated_at = excluded.updated_at
    `).run(plan.sessionId, plan.goal, plan.version, JSON.stringify(plan.steps), plan.updatedAt)
  }

  createRun(run: CliRun): CliRun {
    const values = runValues(run)
    const columns = Object.keys(values)
    const parameters = columns.map(column => `:${column}`)
    const row = this.#database.prepare(`
      INSERT INTO cli_runs (${columns.join(', ')})
      VALUES (${parameters.join(', ')})
      RETURNING *
    `).get(values)
    return readRun(row!)
  }

  updateRun(id: string, patch: RunPatch): CliRun | null {
    return this.#transaction('write', () => {
      const run = this.getRun(id)
      return run ? this.#writeRun(run, patch) : null
    })
  }

  #writeRun(run: CliRun, patch: RunPatch): CliRun {
    const { id, session_id, agent, started_at, ...values } = runValues({
      ...run,
      ...patch,
      updatedAt: patch.updatedAt ?? new Date().toISOString(),
    })
    const params = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined))
    const assignments = Object.keys(params).map(column => `${column} = :${column}`)
    const row = this.#database.prepare(`
      UPDATE cli_runs SET ${assignments.join(', ')} WHERE id = :id RETURNING *
    `).get({ id: run.id, ...params })
    return readRun(row!)
  }

  getRun(id: string): CliRun | null {
    const row = this.#database.prepare('SELECT * FROM cli_runs WHERE id = ?').get(id)
    return row ? readRun(row) : null
  }

  listRuns(sessionId: string, limit = -1): CliRun[] {
    return this.#database.prepare(`
      SELECT * FROM cli_runs WHERE session_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?
    `).all(sessionId, limit).map(readRun)
  }

  listActiveRuns(): CliRun[] {
    return this.#database.prepare(`
      SELECT * FROM cli_runs WHERE status IN ('queued', 'starting', 'running') ORDER BY started_at, rowid
    `).all().map(readRun)
  }

  appendEvent(event: Omit<StreamEvent, 'seq'>): StreamEvent {
    const result = this.#insertEvent.run(
      event.runId,
      event.sessionId,
      event.agent,
      event.kind,
      event.title ?? null,
      event.text,
      event.data === undefined ? null : JSON.stringify(event.data),
      event.at,
    )
    return { ...event, seq: Number(result.lastInsertRowid) }
  }

  listEvents(sessionId: string, afterSeq = 0, limit = 200): StreamEvent[] {
    return this.#database.prepare(`
      SELECT * FROM stream_events WHERE session_id = ? AND seq > ? ORDER BY seq LIMIT ?
    `).all(sessionId, afterSeq, limit).map(readEvent)
  }

  listRunEvents(runId: string, afterSeq = 0, limit = 200): StreamEvent[] {
    return this.#database.prepare(`
      SELECT * FROM stream_events WHERE run_id = ? AND seq > ? ORDER BY seq LIMIT ?
    `).all(runId, afterSeq, limit).map(readEvent)
  }

  latestSeq(sessionId: string): number {
    const row = this.#database.prepare(`
      SELECT COALESCE(MAX(seq), 0) AS seq FROM stream_events WHERE session_id = ?
    `).get(sessionId)
    return row!.seq as number
  }

  snapshot(sessionId: string, eventLimit = 100): SessionSnapshot {
    return this.#transaction('read', () => {
      const events = this.#database.prepare(`
        SELECT * FROM stream_events WHERE session_id = ? ORDER BY seq DESC LIMIT ?
      `).all(sessionId, eventLimit).reverse().map(readEvent)
      return {
        sessionId,
        latestSeq: this.latestSeq(sessionId),
        plan: this.getPlan(sessionId),
        runs: this.listRuns(sessionId),
        events,
      }
    })
  }

  reconcileStaleRuns(isPidAlive: (pid: number) => boolean): CliRun[] {
    return this.#transaction('write', () => {
      const interrupted: CliRun[] = []
      for (const run of this.listActiveRuns()) {
        const pid = run.pid !== undefined && run.pid > 0 ? run.pid : undefined
        if (pid !== undefined && isPidAlive(pid)) continue
        const at = new Date().toISOString()
        const elapsed = Date.parse(at) - Date.parse(run.startedAt)
        const error = pid === undefined
          ? 'CLI run interrupted after host restart. No process ID was recorded.'
          : `CLI run interrupted after host restart. Process ${pid} is no longer running.`
        interrupted.push(this.#writeRun(run, {
          status: 'interrupted',
          error,
          updatedAt: at,
          finishedAt: at,
          durationMs: Number.isFinite(elapsed) ? Math.max(0, elapsed) : undefined,
        }))
        if (run.stepId) {
          const plan = this.getPlan(run.sessionId)
          const step = plan?.steps.find(candidate => candidate.id === run.stepId)
          if (plan && step && step.runId === run.id && step.status === 'running') {
            step.status = 'failed'
            step.updatedAt = at
            plan.updatedAt = at
            plan.version += 1
            this.#writePlan(plan)
          }
        }
        this.appendEvent({
          runId: run.id,
          sessionId: run.sessionId,
          agent: run.agent,
          kind: 'error',
          title: 'Run interrupted',
          text: error,
          data: { status: 'interrupted' },
          at,
        })
      }
      return interrupted
    })
  }

  #transaction<T>(mode: 'read' | 'write', operation: () => T): T {
    this.#database.exec(mode === 'write' ? 'BEGIN IMMEDIATE' : 'BEGIN')
    try {
      const result = operation()
      this.#database.exec('COMMIT')
      return result
    } catch (error) {
      if (this.#database.isTransaction) this.#database.exec('ROLLBACK')
      throw error
    }
  }
}
