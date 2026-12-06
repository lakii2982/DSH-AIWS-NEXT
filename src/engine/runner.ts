/**
 * Orca RunnerEngine — persistent in-process local CLI/ACP orchestrator.
 *
 * - Zero cold-spawn MCP polling
 * - Real-time structured stdout/stderr event streaming into SQLite + PubSub
 * - Clean process-group cancellation + restart stale-run reconciliation
 * - Long-poll `watch()` wakes UI in <10ms on any plan/run/event update
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import {
  type AgentId,
  type AgentInfo,
  type CliRun,
  type DispatchRequest,
  type DoctorCheckResult,
  type PlanInput,
  type ProxyInfo,
  type RunArtifact,
  type RunProtocol,
  type RunStatus,
  type RunUsage,
  type SessionPlan,
  type SessionSnapshot,
  type StepStatus,
  type StreamEvent,
  type StreamEventKind,
  type WatchResult,
} from '../types.ts'
import { AcpClient, AcpError, runAcpSession } from './acp.ts'
import { ADAPTERS } from './adapters.ts'
import { listAllAgents, runDoctor } from './doctor.ts'
import { buildChildEnv, resolveBinary, resolveProxy } from './env.ts'
import { OrcaStore } from './store.ts'

const DEFAULT_TIMEOUT_MS = 10 * 60 * 1000
const MAX_ARTIFACT_BYTES = 64 * 1024 * 1024

interface ActiveExecution {
  runId: string
  sessionId: string
  promise: Promise<CliRun>
  cancel: () => void
}

export interface RunnerEngineOptions {
  stateDir?: string
  dbPath?: string
  /** Optional override for binary resolution in tests. */
  binResolver?: (agent: AgentId, bin: string, pathEnv?: string) => string | null
  /** Optional override for proxy resolution in tests. */
  proxyResolver?: () => Promise<ProxyInfo>
}

function isInsideGitRepo(dir: string): boolean {
  let current = resolve(dir)
  while (true) {
    if (existsSync(join(current, '.git'))) return true
    const parent = dirname(current)
    if (parent === current) return false
    current = parent
  }
}

function scanArtifacts(outputDir: string): RunArtifact[] {
  if (!existsSync(outputDir)) return []
  const found: RunArtifact[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith('.')) continue
      const full = join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!entry.isFile()) continue
      const info = statSync(full)
      if (info.size > MAX_ARTIFACT_BYTES) continue
      const sha256 = createHash('sha256').update(readFileSync(full)).digest('hex')
      found.push({
        name: entry.name,
        relativePath: relative(outputDir, full).split(sep).join('/'),
        absolutePath: full,
        sizeBytes: info.size,
        sha256,
      })
    }
  }
  walk(outputDir)
  return found.sort((a, b) => a.relativePath.localeCompare(b.relativePath))
}

function summarizeResult(text: string, artifacts: RunArtifact[], error?: string): string {
  if (error) return error.slice(0, 300)
  const firstLine = text
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean)
  const artNote = artifacts.length ? `（产出 ${artifacts.length} 个文件）` : ''
  if (firstLine) return `${firstLine.slice(0, 220)}${artNote}`
  return artifacts.length ? `已完成${artNote}` : '执行完成'
}

function isTerminal(status: RunStatus): boolean {
  return !['queued', 'starting', 'running'].includes(status)
}

export class RunnerEngine {
  readonly stateDir: string
  readonly store: OrcaStore
  private readonly bus = new EventEmitter()
  private readonly active = new Map<string, ActiveExecution>()
  private readonly sessionChangeVersion = new Map<string, number>()
  private readonly binResolver: (agent: AgentId, bin: string, pathEnv?: string) => string | null
  private readonly proxyResolver: () => Promise<ProxyInfo>
  private cachedProxy: { value: ProxyInfo; at: number } | null = null
  private closing = false
  private closed = false
  private closePromise: Promise<void> | null = null

  constructor(opts: RunnerEngineOptions = {}) {
    this.stateDir = opts.stateDir ?? join(homedir(), '.dsh', 'state', 'dsh-orca')
    mkdirSync(this.stateDir, { recursive: true })
    this.store = new OrcaStore(opts.dbPath ?? join(this.stateDir, 'orca.sqlite'))
    this.binResolver = opts.binResolver ?? ((_agent, bin, pathEnv) => resolveBinary(bin, pathEnv))
    this.proxyResolver = opts.proxyResolver ?? (() => this.getFreshProxy())
    this.bus.setMaxListeners(100)
    // Newly booted engine owns no prior child processes; mark all pre-restart active runs interrupted.
    this.store.reconcileStaleRuns(() => false)
  }

  close(): void {
    void this.closeAsync()
  }

  async closeAsync(): Promise<void> {
    if (this.closePromise) return this.closePromise
    this.closing = true
    this.bus.emit('engine:closing')
    const inflight = [...this.active.values()]
    for (const exec of inflight) exec.cancel()
    this.closePromise = (async () => {
      if (inflight.length) {
        let drainTimer: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            Promise.allSettled(inflight.map((e) => e.promise)),
            new Promise<void>((r) => {
              drainTimer = setTimeout(r, 3_500)
              drainTimer.unref?.()
            }),
          ])
        } finally {
          if (drainTimer) clearTimeout(drainTimer)
        }
      }
      this.active.clear()
      if (!this.closed) {
        this.closed = true
        this.store.close()
      }
    })()
    return this.closePromise
  }

  private async getFreshProxy(): Promise<ProxyInfo> {
    const now = Date.now()
    if (this.cachedProxy && now - this.cachedProxy.at < 60_000) {
      return this.cachedProxy.value
    }
    const value = await resolveProxy({ verify: true })
    this.cachedProxy = { value, at: now }
    return value
  }

  private notifySession(sessionId: string): void {
    const next = (this.sessionChangeVersion.get(sessionId) ?? 0) + 1
    this.sessionChangeVersion.set(sessionId, next)
    this.bus.emit(`session:${sessionId}`, next)
  }

  private emitEvent(
    run: Pick<CliRun, 'id' | 'sessionId' | 'agent'>,
    kind: StreamEventKind,
    text: string,
    title?: string,
    data?: Record<string, unknown>,
  ): StreamEvent | null {
    if (this.closed) return null
    const ev = this.store.appendEvent({
      runId: run.id,
      sessionId: run.sessionId,
      agent: run.agent,
      kind,
      title,
      text,
      data,
      at: new Date().toISOString(),
    })
    this.notifySession(run.sessionId)
    return ev
  }

  async listAgents(probeVersion = false): Promise<AgentInfo[]> {
    return listAllAgents(this.store.getAgentPrefs(), probeVersion)
  }

  async setAgentEnabled(agent: AgentId, enabled: boolean): Promise<AgentInfo[]> {
    this.store.setAgentEnabled(agent, enabled)
    return this.listAgents(false)
  }

  async doctor(): Promise<DoctorCheckResult> {
    this.cachedProxy = null
    return runDoctor(this.store.getAgentPrefs())
  }

  savePlan(sessionId: string, input: PlanInput): SessionPlan {
    const plan = this.store.savePlan(sessionId, input)
    this.notifySession(sessionId)
    return plan
  }

  updateStep(
    sessionId: string,
    stepId: string,
    patch: { status?: StepStatus; runId?: string; assignedAgent?: AgentId | 'self' },
  ): SessionPlan | null {
    const plan = this.store.updateStepStatus(sessionId, stepId, patch)
    if (plan) this.notifySession(sessionId)
    return plan
  }

  snapshot(sessionId: string, eventLimit = 200): SessionSnapshot {
    return this.store.snapshot(sessionId, eventLimit)
  }

  getRun(runId: string): CliRun | null {
    return this.store.getRun(runId)
  }

  listRuns(sessionId: string, limit?: number): CliRun[] {
    return this.store.listRuns(sessionId, limit)
  }

  listRunEvents(runId: string, afterSeq = 0, limit = 200): StreamEvent[] {
    return this.store.listRunEvents(runId, afterSeq, limit)
  }

  /**
   * Real-time long-poll watcher for UI and tools.
   * Returns immediately if new events exist after `afterSeq`; otherwise holds until the next event or `waitMs`.
   */
  async watch(
    sessionId: string,
    afterSeq: number,
    waitMs = 25_000,
    signal?: AbortSignal,
  ): Promise<WatchResult> {
    const build = (changed: boolean): WatchResult => {
      if (this.closed) {
        return { sessionId, latestSeq: afterSeq, changed: false, plan: null, runs: [], events: [] }
      }
      const events = this.store.listEvents(sessionId, afterSeq, 300)
      const deliveredSeq = events.length ? events[events.length - 1]!.seq : afterSeq
      return {
        sessionId,
        latestSeq: deliveredSeq,
        changed,
        plan: this.store.getPlan(sessionId),
        runs: this.store.listRuns(sessionId),
        events,
      }
    }

    if (this.closing || this.closed) return build(false)
    if (this.store.latestSeq(sessionId) > afterSeq) {
      return build(true)
    }
    if (signal?.aborted || waitMs <= 0) {
      return build(false)
    }

    const startVersion = this.sessionChangeVersion.get(sessionId) ?? 0
    const changed = await new Promise<boolean>((resolveWait) => {
      let settled = false
      const done = (flag: boolean) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.bus.off(`session:${sessionId}`, onChange)
        this.bus.off('engine:closing', onAbort)
        signal?.removeEventListener('abort', onAbort)
        resolveWait(flag)
      }
      const onChange = () => done(true)
      const onAbort = () => done(false)
      const timer = setTimeout(() => done(false), Math.min(waitMs, 60_000))
      timer.unref?.()
      this.bus.on(`session:${sessionId}`, onChange)
      this.bus.on('engine:closing', onAbort)
      signal?.addEventListener('abort', onAbort, { once: true })
      if ((this.sessionChangeVersion.get(sessionId) ?? 0) !== startVersion) {
        done(true)
      }
    })

    return build(changed || (!this.closed && this.store.latestSeq(sessionId) > afterSeq))
  }

  async dispatch(req: DispatchRequest): Promise<CliRun> {
    if (this.closing || this.closed) {
      throw new Error('Orca 引擎正在关闭，无法派发新任务')
    }
    if (!this.store.isAgentEnabled(req.agent)) {
      throw new Error(`本机 AI 工具 ${req.agent} 已在设置中停用`)
    }
    if (!req.cwd || !isAbsolute(req.cwd) || !existsSync(req.cwd)) {
      throw new Error(`工作目录不存在或不是绝对路径：${req.cwd}`)
    }

    const adapter = ADAPTERS[req.agent]
    const proxy = await this.proxyResolver()
    const childEnv = buildChildEnv(process.env, proxy)
    const binPath = this.binResolver(req.agent, adapter.profile.bin, childEnv.PATH)
    if (!binPath) {
      throw new Error(`未在本机 PATH 中找到 ${adapter.profile.label} (${adapter.profile.bin})`)
    }

    const runId = `run_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}`
    const runDir = join(this.stateDir, 'runs', runId)
    const outputDir = join(runDir, 'outputs')
    const resultFile = join(runDir, 'result.md')
    mkdirSync(outputDir, { recursive: true })

    const now = new Date().toISOString()
    const initialProtocol: RunProtocol = adapter.acp ? 'acp' : adapter.profile.preferredProtocol
    const created = this.store.createRun({
      id: runId,
      sessionId: req.sessionId,
      stepId: req.stepId,
      agent: req.agent,
      protocol: initialProtocol,
      title: req.title,
      prompt: req.prompt,
      cwd: req.cwd,
      outputDir,
      model: req.model,
      status: 'starting',
      summary: `正在启动 ${adapter.profile.label}…`,
      resultText: '',
      artifacts: [],
      startedAt: now,
      updatedAt: now,
    })

    if (req.stepId) {
      this.store.updateStepStatus(req.sessionId, req.stepId, {
        status: 'running',
        runId,
        assignedAgent: req.agent,
      })
    }

    this.emitEvent(created, 'lifecycle', `启动 ${adapter.profile.label} (${initialProtocol})`, req.title, {
      cwd: req.cwd,
      outputDir,
    })

    const enrichedPrompt = [
      req.prompt.trim(),
      '',
      `[Orca 运行上下文] 若本步骤需要产出独立交付文件，请写入目录：${outputDir} ；直接修改项目源码则按要求在当前工作目录操作。完成后请给出清晰的结果摘要。`,
    ].join('\n')

    const timeoutMs = req.timeoutMs ?? DEFAULT_TIMEOUT_MS
    let cancelFn: () => void = () => {}
    let canceled = false

    const executionPromise = (async (): Promise<CliRun> => {
      const startedMs = Date.now()
      const ref = { id: runId, sessionId: req.sessionId, agent: req.agent }
      let activeProtocol: RunProtocol = initialProtocol
      let finalText = ''
      let cliSessionId: string | undefined = req.resumeCliSessionId
      let usage: RunUsage | undefined
      let exitCode: number | null = null
      let signal: string | null = null
      let failureError: string | undefined
      let status: RunStatus = 'failed'

      try {
      const tryAcp = Boolean(adapter.acp)
      let ranAcp = false

      if (tryAcp && adapter.acp) {
        try {
          let currentClient: AcpClient | null = null
          cancelFn = () => {
            canceled = true
            currentClient?.cancel()
          }
          const res = await runAcpSession(
            {
              binPath,
              args: adapter.acp.args,
              cwd: req.cwd,
              env: childEnv,
              prompt: enrichedPrompt,
              resumeSessionId: req.resumeCliSessionId,
              mode: adapter.acp.mode,
              timeoutMs,
              onPid: (pid) => {
                if (!this.closed) {
                  this.store.updateRun(runId, { pid, status: 'running', summary: 'ACP 会话运行中…' })
                  this.notifySession(req.sessionId)
                }
              },
              onSessionId: (sid) => {
                cliSessionId = sid
                if (!this.closed) this.store.updateRun(runId, { cliSessionId: sid })
              },
              onEvent: (ev) => {
                this.emitEvent(ref, ev.kind, ev.text, ev.title, ev.data)
              },
            },
            (client) => {
              currentClient = client
            },
          )
          ranAcp = true
          finalText = res.text
          if (res.sessionId) cliSessionId = res.sessionId
          usage = res.usage
          if (canceled || res.stopReason === 'cancelled') {
            status = 'canceled'
            failureError = '用户取消执行'
          } else if (
            res.stopReason === 'refused' ||
            res.stopReason === 'max_tokens' ||
            res.stopReason === 'max_turn_requests'
          ) {
            status = 'failed'
            failureError = `ACP 代理提前中止 (${res.stopReason})`
          } else {
            status = 'succeeded'
          }
        } catch (err) {
          if (err instanceof AcpError && err.handshake && !canceled) {
            this.emitEvent(
              ref,
              'lifecycle',
              `ACP 握手失败（${err.message}），自动降级为 CLI 流式模式`,
              '协议降级',
            )
          } else {
            ranAcp = true
            failureError = err instanceof Error ? err.message : String(err)
            status = canceled ? 'canceled' : failureError.includes('timed out') ? 'timeout' : 'failed'
            if (err instanceof AcpError && err.partialText) finalText = err.partialText
            if (err instanceof AcpError && err.sessionId) cliSessionId = err.sessionId
          }
        }
      }

      if (!ranAcp && !canceled) {
        const inGitRepo = isInsideGitRepo(req.cwd)
        const built = req.resumeCliSessionId
          ? adapter.buildResume({
              prompt: enrichedPrompt,
              cwd: req.cwd,
              inGitRepo,
              resultFile,
              model: req.model,
              sessionId: req.resumeCliSessionId,
              extraArgs: req.extraArgs,
            })
          : adapter.buildRun({
              prompt: enrichedPrompt,
              cwd: req.cwd,
              inGitRepo,
              resultFile,
              model: req.model,
              extraArgs: req.extraArgs,
            })

        activeProtocol = built.protocol
        if (!this.closed) this.store.updateRun(runId, { protocol: activeProtocol })

        const execResult = await this.runExecProcess({
          ref,
          binPath,
          args: built.args,
          cwd: req.cwd,
          env: childEnv,
          timeoutMs,
          onCancelHook: (fn) => {
            cancelFn = () => {
              canceled = true
              fn()
            }
          },
          onPid: (pid) => {
            if (!this.closed) {
              this.store.updateRun(runId, { pid, status: 'running', summary: `${adapter.profile.label} 执行中…` })
              this.notifySession(req.sessionId)
            }
          },
          onSessionId: (sid) => {
            cliSessionId = sid
            if (!this.closed) this.store.updateRun(runId, { cliSessionId: sid })
          },
        })

        exitCode = execResult.exitCode
        signal = execResult.signal
        let resultFileText: string | undefined
        try {
          if (existsSync(resultFile)) resultFileText = readFileSync(resultFile, 'utf8')
        } catch {
          // Non-fatal: fall back to parsed stdout.
        }
        const extracted = adapter.extractFinal({ stdout: execResult.stdout, resultFileText })
        finalText = extracted.text || execResult.stdout.trim()
        if (extracted.sessionId) cliSessionId = extracted.sessionId
        if (extracted.usage) usage = extracted.usage

        if (canceled) {
          status = 'canceled'
          failureError = '用户取消执行'
        } else if (execResult.timedOut) {
          status = 'timeout'
          failureError = `执行超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`
        } else if (execResult.spawnError) {
          status = 'failed'
          failureError = execResult.spawnError
        } else if (exitCode === 0) {
          status = 'succeeded'
        } else {
          status = 'failed'
          const stderrSnippet = execResult.stderr.trim().split('\n').slice(-4).join(' | ')
          failureError = stderrSnippet || finalText.slice(0, 300) || `进程退出码 ${exitCode}`
        }
      }

      let artifacts: RunArtifact[] = []
      try {
        artifacts = scanArtifacts(outputDir)
      } catch (scanErr) {
        this.emitEvent(
          ref,
          'stderr',
          `扫描产物目录失败：${scanErr instanceof Error ? scanErr.message : String(scanErr)}`,
        )
      }
      const finishedAt = new Date().toISOString()
      const durationMs = Math.max(0, Date.now() - startedMs)
      const summary = summarizeResult(finalText, artifacts, failureError)

      if (this.closed) return created

      const updated =
        this.store.updateRun(runId, {
          protocol: activeProtocol,
          status,
          cliSessionId,
          exitCode,
          signal,
          summary,
          resultText: finalText,
          error: failureError,
          usage,
          artifacts,
          updatedAt: finishedAt,
          finishedAt,
          durationMs,
        }) ?? created

      if (req.stepId) {
        const stepStatus: StepStatus =
          status === 'succeeded' ? 'done' : status === 'canceled' ? 'canceled' : 'failed'
        this.store.updateStepStatus(req.sessionId, req.stepId, {
          status: stepStatus,
          expectedRunId: runId,
        })
      }

      this.emitEvent(
        ref,
        status === 'succeeded' ? 'lifecycle' : 'error',
        status === 'succeeded' ? `执行成功：${summary}` : `执行结束 (${status})：${failureError ?? summary}`,
        status === 'succeeded' ? '完成' : '异常结束',
        { status, durationMs, artifactsCount: artifacts.length },
      )

      return updated
      } catch (unexpected) {
        const msg = unexpected instanceof Error ? unexpected.message : String(unexpected)
        const finishedAt = new Date().toISOString()
        const durationMs = Math.max(0, Date.now() - startedMs)
        if (!this.closed) {
          const failed =
            this.store.updateRun(runId, {
              status: 'failed',
              summary: msg.slice(0, 300),
              error: msg,
              updatedAt: finishedAt,
              finishedAt,
              durationMs,
            }) ?? created
          if (req.stepId) {
            this.store.updateStepStatus(req.sessionId, req.stepId, {
              status: 'failed',
              expectedRunId: runId,
            })
          }
          this.emitEvent(ref, 'error', `运行收尾异常：${msg}`, '异常结束')
          return failed
        }
        return created
      } finally {
        this.active.delete(runId)
      }
    })()

    executionPromise.catch(() => {})

    this.active.set(runId, {
      runId,
      sessionId: req.sessionId,
      promise: executionPromise,
      cancel: () => cancelFn(),
    })

    // Return the live record immediately so callers can dispatch multiple CLIs in parallel!
    return this.store.getRun(runId) ?? created
  }

  private runExecProcess(opts: {
    ref: Pick<CliRun, 'id' | 'sessionId' | 'agent'>
    binPath: string
    args: string[]
    cwd: string
    env: NodeJS.ProcessEnv
    timeoutMs: number
    onCancelHook: (fn: () => void) => void
    onPid: (pid: number) => void
    onSessionId: (sid: string) => void
  }): Promise<{
    stdout: string
    stderr: string
    exitCode: number | null
    signal: string | null
    timedOut: boolean
    spawnError?: string
  }> {
    return new Promise((resolveRun) => {
      const adapter = ADAPTERS[opts.ref.agent]
      let child: ChildProcess
      try {
        child = spawn(opts.binPath, opts.args, {
          cwd: opts.cwd,
          env: opts.env,
          stdio: ['ignore', 'pipe', 'pipe'],
          detached: true,
        })
      } catch (err) {
        resolveRun({
          stdout: '',
          stderr: '',
          exitCode: null,
          signal: null,
          timedOut: false,
          spawnError: err instanceof Error ? err.message : String(err),
        })
        return
      }

      if (child.pid) opts.onPid(child.pid)

      const killTree = (sig: NodeJS.Signals) => {
        if (!child.pid) return
        try {
          process.kill(-child.pid, sig)
        } catch {
          try {
            child.kill(sig)
          } catch {
            // already exited
          }
        }
      }

      opts.onCancelHook(() => {
        killTree('SIGTERM')
        const hard = setTimeout(() => killTree('SIGKILL'), 2_000)
        hard.unref?.()
      })

      let timedOut = false
      const timer = setTimeout(() => {
        timedOut = true
        killTree('SIGTERM')
        const hard = setTimeout(() => killTree('SIGKILL'), 2_000)
        hard.unref?.()
      }, opts.timeoutMs)
      timer.unref?.()

      let stdout = ''
      let stderr = ''
      let outBuf = ''
      let errBuf = ''

      const flushStdoutLine = (line: string) => {
        const trimmed = line.trim()
        if (!trimmed) return
        const parsed = adapter.parseStreamLine(trimmed)
        if (parsed.sessionId) opts.onSessionId(parsed.sessionId)
        if (parsed.events.length) {
          for (const ev of parsed.events) {
            this.emitEvent(opts.ref, ev.kind, ev.text, ev.title, ev.data)
          }
        } else if (!trimmed.startsWith('{')) {
          this.emitEvent(opts.ref, 'message', trimmed.slice(0, 500))
        }
      }

      child.stdout?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8')
        stdout += text
        outBuf += text
        let idx: number
        while ((idx = outBuf.indexOf('\n')) >= 0) {
          flushStdoutLine(outBuf.slice(0, idx))
          outBuf = outBuf.slice(idx + 1)
        }
      })

      child.stderr?.on('data', (chunk: Buffer) => {
        const text = chunk.toString('utf8')
        stderr += text
        errBuf += text
        let idx: number
        while ((idx = errBuf.indexOf('\n')) >= 0) {
          const line = errBuf.slice(0, idx).trim()
          errBuf = errBuf.slice(idx + 1)
          if (line) this.emitEvent(opts.ref, 'stderr', line.slice(0, 800))
        }
      })

      child.on('error', (err) => {
        clearTimeout(timer)
        resolveRun({
          stdout,
          stderr,
          exitCode: null,
          signal: null,
          timedOut,
          spawnError: err.message,
        })
      })

      child.on('close', (code, sig) => {
        clearTimeout(timer)
        if (outBuf.trim()) flushStdoutLine(outBuf)
        if (errBuf.trim()) this.emitEvent(opts.ref, 'stderr', errBuf.trim().slice(0, 800))
        resolveRun({
          stdout,
          stderr,
          exitCode: code,
          signal: sig,
          timedOut,
        })
      })
    })
  }

  /** Event-driven wait for one or more parallel CLI runs (zero polling). */
  async waitRuns(runIds: string[], timeoutMs = DEFAULT_TIMEOUT_MS, signal?: AbortSignal): Promise<CliRun[]> {
    const waitOne = async (id: string): Promise<CliRun> => {
      const existing = this.store.getRun(id)
      if (!existing) throw new Error(`未找到运行记录：${id}`)
      if (isTerminal(existing.status)) return existing
      const inflight = this.active.get(id)
      if (!inflight) return existing

      return new Promise<CliRun>((resolveOne, rejectOne) => {
        const timer = setTimeout(() => {
          cleanup()
          resolveOne(this.store.getRun(id) ?? existing)
        }, timeoutMs)
        timer.unref?.()
        const onAbort = () => {
          cleanup()
          rejectOne(new Error('等待已中止'))
        }
        const cleanup = () => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', onAbort)
        }
        signal?.addEventListener('abort', onAbort, { once: true })
        inflight.promise.then(
          (finished) => {
            cleanup()
            resolveOne(finished)
          },
          (err) => {
            cleanup()
            rejectOne(err)
          },
        )
      })
    }

    return Promise.all(runIds.map(waitOne))
  }

  async cancelRun(runId: string): Promise<CliRun | null> {
    if (this.closed) return null
    const existing = this.store.getRun(runId)
    if (!existing) return null
    const inflight = this.active.get(runId)
    if (inflight) {
      inflight.cancel()
      let cancelTimer: ReturnType<typeof setTimeout> | undefined
      try {
        return await Promise.race([
          inflight.promise,
          new Promise<CliRun | null>((r) => {
            cancelTimer = setTimeout(() => r(this.closed ? null : this.store.getRun(runId)), 3_000)
            cancelTimer.unref?.()
          }),
        ])
      } catch {
        return this.closed ? null : this.store.getRun(runId)
      } finally {
        if (cancelTimer) clearTimeout(cancelTimer)
      }
    }
    if (!isTerminal(existing.status)) {
      // Never signal an unowned PID (it may have been reused after a restart); mark interrupted/canceled safely.
      const now = new Date().toISOString()
      const updated = this.store.updateRun(runId, {
        status: 'canceled',
        error: '已取消',
        finishedAt: now,
        updatedAt: now,
      })
      if (existing.stepId) {
        this.store.updateStepStatus(existing.sessionId, existing.stepId, {
          status: 'canceled',
          expectedRunId: runId,
        })
      }
      this.notifySession(existing.sessionId)
      return updated
    }
    return existing
  }

  async retryRun(runId: string, overrideAgent?: AgentId): Promise<CliRun> {
    const prev = this.store.getRun(runId)
    if (!prev) throw new Error(`未找到原运行记录：${runId}`)
    if (!isTerminal(prev.status) || this.active.has(runId)) {
      throw new Error('该运行仍在进行中，请先取消后再重试')
    }
    if (prev.stepId) {
      const plan = this.store.getPlan(prev.sessionId)
      const step = plan?.steps.find((s) => s.id === prev.stepId)
      if (step?.runId && this.active.has(step.runId)) {
        throw new Error('该步骤已有新的运行正在进行，请勿重复重试')
      }
    }
    return this.dispatch({
      sessionId: prev.sessionId,
      stepId: prev.stepId,
      agent: overrideAgent ?? prev.agent,
      title: prev.title,
      prompt: prev.prompt,
      cwd: prev.cwd,
      model: overrideAgent && overrideAgent !== prev.agent ? undefined : prev.model,
    })
  }
}
