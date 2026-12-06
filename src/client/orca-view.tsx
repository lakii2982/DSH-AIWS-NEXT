import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  AgentId,
  CliRun,
  RunStatus,
  SessionSnapshot,
  StepStatus,
  StreamEvent,
  StreamEventKind,
} from '../types.ts'
import { orcaRpc, OrcaRpcError } from './rpc.ts'
import styles from './styles.css?raw'

const AGENT_LABELS: Record<AgentId | 'self', string> = {
  codex: 'Codex',
  claude: 'Claude Code',
  antigravity: 'Antigravity',
  opencode: 'OpenCode',
  self: 'DSH 主控',
}

const RUN_STATUS_META: Record<RunStatus, { label: string; tone: 'running' | 'ok' | 'warn' | 'err' }> = {
  queued: { label: '排队中', tone: 'warn' },
  starting: { label: '启动中', tone: 'running' },
  running: { label: '运行中', tone: 'running' },
  succeeded: { label: '已完成', tone: 'ok' },
  failed: { label: '失败', tone: 'err' },
  canceled: { label: '已取消', tone: 'warn' },
  timeout: { label: '超时', tone: 'err' },
  interrupted: { label: '已中断', tone: 'warn' },
}

const STEP_STATUS_META: Record<StepStatus, { label: string; tone: 'running' | 'ok' | 'warn' | 'err' }> = {
  pending: { label: '待执行', tone: 'warn' },
  running: { label: '执行中', tone: 'running' },
  done: { label: '已完成', tone: 'ok' },
  failed: { label: '失败', tone: 'err' },
  canceled: { label: '已取消', tone: 'warn' },
  skipped: { label: '已跳过', tone: 'warn' },
}

const EVENT_KIND_LABEL: Record<StreamEventKind, string> = {
  lifecycle: '状态',
  thinking: '思考',
  message: '输出',
  tool_call: '工具',
  tool_result: '结果',
  command: '命令',
  file_change: '文件',
  plan: '计划',
  usage: '用量',
  stderr: 'stderr',
  error: '错误',
}

function formatTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toTimeString().slice(0, 8)
}

function formatDuration(run: CliRun): string {
  const ms =
    run.durationMs ??
    Math.max(0, Date.now() - new Date(run.startedAt).getTime())
  if (ms < 1000) return `${ms}ms`
  const sec = Math.floor(ms / 1000)
  if (sec < 60) return `${sec}s`
  return `${Math.floor(sec / 60)}m ${sec % 60}s`
}

function isRunActive(status: RunStatus): boolean {
  return status === 'queued' || status === 'starting' || status === 'running'
}

export function OrcaView({
  connection,
  sessionId,
}: {
  connection: ConnectionHandle
  sessionId: SessionId
}) {
  const [snapshot, setSnapshot] = useState<SessionSnapshot | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selectedRunId, setSelectedRunId] = useState<string | 'all'>('all')
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const terminalRef = useRef<HTMLDivElement | null>(null)
  const connectionState = useSyncExternalStore(
    connection.state.subscribe,
    connection.state.getSnapshot,
  )

  useEffect(() => {
    if (connectionState === 'disconnected' || connectionState === 'connecting') return
    const controller = new AbortController()
    let active = true

    const loop = async () => {
      let latestSeq = 0
      try {
        const initial = await orcaRpc.snapshot(connection.rpc, sessionId, controller.signal)
        if (!active || controller.signal.aborted) return
        setSnapshot(initial)
        setError(null)
        latestSeq = initial.latestSeq
      } catch (err) {
        if (!active || controller.signal.aborted) return
        setError(err instanceof Error ? err.message : '无法读取 Orca 执行状态')
        setTimeout(() => {
          if (active && !controller.signal.aborted) setReloadTick((n) => n + 1)
        }, 3000)
        return
      }

      while (active && !controller.signal.aborted) {
        try {
          const update = await orcaRpc.watch(
            connection.rpc,
            sessionId,
            latestSeq,
            25_000,
            controller.signal,
          )
          if (!active || controller.signal.aborted) return
          setError(null)
          latestSeq = update.latestSeq
          if (update.changed) {
            setSnapshot((prev) => {
              const seen = new Set((prev?.events ?? []).map((e) => e.seq))
              const merged = [
                ...(prev?.events ?? []),
                ...update.events.filter((e) => !seen.has(e.seq)),
              ].slice(-400)
              return {
                sessionId: update.sessionId,
                latestSeq: update.latestSeq,
                plan: update.plan,
                runs: update.runs,
                events: merged,
              }
            })
          }
        } catch (err) {
          if (!active || controller.signal.aborted) return
          const msg =
            err instanceof OrcaRpcError ? err.message : err instanceof Error ? err.message : '实时流已断开'
          setError(msg)
          await new Promise((r) => setTimeout(r, 2500))
        }
      }
    }

    void loop()
    return () => {
      active = false
      controller.abort()
    }
  }, [connection, connectionState, sessionId, reloadTick])

  const runs = snapshot?.runs ?? []
  const plan = snapshot?.plan ?? null

  const visibleEvents: StreamEvent[] = useMemo(() => {
    const all = snapshot?.events ?? []
    if (selectedRunId === 'all') return all
    return all.filter((ev) => ev.runId === selectedRunId)
  }, [snapshot?.events, selectedRunId])

  useEffect(() => {
    const el = terminalRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [visibleEvents.length])

  const activeCount = runs.filter((r) => isRunActive(r.status)).length
  const selectedRun = selectedRunId === 'all' ? null : runs.find((r) => r.id === selectedRunId) ?? null

  const handleCancel = async (runId: string) => {
    setActionBusy(runId)
    try {
      await orcaRpc.cancelRun(connection.rpc, sessionId, runId)
    } catch (err) {
      setError(err instanceof Error ? err.message : '取消失败')
    } finally {
      setActionBusy(null)
    }
  }

  const handleRetry = async (runId: string, overrideAgent?: AgentId) => {
    setActionBusy(runId)
    try {
      const next = await orcaRpc.retryRun(connection.rpc, sessionId, runId, overrideAgent)
      setSelectedRunId(next.id)
    } catch (err) {
      setError(err instanceof Error ? err.message : '重试失败')
    } finally {
      setActionBusy(null)
    }
  }

  const offline = connectionState === 'disconnected' || connectionState === 'connecting'

  return (
    <section className="orca" aria-label="Orca 进度">
      <style>{styles}</style>

      <header className="orca-header">
        <div>
          <h2>{plan?.goal || 'Orca 实时调度进度'}</h2>
          <p className="orca-subtitle">
            {runs.length
              ? `共 ${runs.length} 次本地 CLI 执行 · ${activeCount} 个运行中`
              : '向 DSH 发送任务后，这里实时展示任务拆解与本地 CLI 的执行进度'}
          </p>
        </div>
        <div className="orca-badges">
          {offline ? (
            <span className="orca-pill" data-tone="warn">
              连接重连中
            </span>
          ) : activeCount > 0 ? (
            <span className="orca-pill" data-tone="running">
              <span className="orca-dot orca-dot-pulse" />
              实时流同步中
            </span>
          ) : (
            <span className="orca-pill" data-tone="ok">
              就绪
            </span>
          )}
        </div>
      </header>

      {error && (
        <div className="orca-notice" role="status">
          <span>{error}</span>
          <button
            type="button"
            className="orca-btn"
            onClick={() => setReloadTick((n) => n + 1)}
          >
            重连
          </button>
        </div>
      )}

      {plan && plan.steps.length > 0 && (
        <div className="orca-section">
          <h3 className="orca-section-title">
            <span>任务拆解（v{plan.version} · {plan.steps.length} 步）</span>
          </h3>
          <div className="orca-steps">
            {plan.steps.map((step) => {
              const meta = STEP_STATUS_META[step.status]
              const isSelected = Boolean(step.runId && selectedRunId === step.runId)
              return (
                <button
                  key={step.id}
                  type="button"
                  className="orca-step"
                  aria-pressed={isSelected}
                  onClick={() => setSelectedRunId(step.runId ?? 'all')}
                >
                  <div className="orca-step-head">
                    <span className="orca-step-title">{step.title}</span>
                    <span className="orca-pill" data-tone={meta.tone}>
                      {step.status === 'running' && <span className="orca-dot orca-dot-pulse" />}
                      {meta.label}
                    </span>
                  </div>
                  <span className="orca-step-meta">
                    {step.assignedAgent ? AGENT_LABELS[step.assignedAgent] : '待分配'}
                    {step.dependsOn.length ? ` · 依赖 ${step.dependsOn.join(', ')}` : ''}
                  </span>
                  {step.description && <span className="orca-step-meta">{step.description}</span>}
                </button>
              )
            })}
          </div>
        </div>
      )}

      {runs.length > 0 ? (
        <>
          <div className="orca-section">
            <h3 className="orca-section-title">
              <span>本地 CLI 执行实例</span>
              <button
                type="button"
                className={`orca-btn ${selectedRunId === 'all' ? 'orca-btn-primary' : ''}`}
                onClick={() => setSelectedRunId('all')}
              >
                查看全部流 ({snapshot?.events.length ?? 0})
              </button>
            </h3>
            <div className="orca-runs">
              {runs.map((run) => {
                const meta = RUN_STATUS_META[run.status]
                const running = isRunActive(run.status)
                return (
                  <article
                    key={run.id}
                    className="orca-run-card"
                    data-selected={selectedRunId === run.id}
                  >
                    <div className="orca-run-top">
                      <div
                        className="orca-run-title"
                        onClick={() => setSelectedRunId(run.id)}
                      >
                        <span className="orca-pill" data-tone={meta.tone}>
                          {running && <span className="orca-dot orca-dot-pulse" />}
                          {meta.label}
                        </span>
                        <span>{run.title}</span>
                        <span className="orca-pill">{AGENT_LABELS[run.agent]}</span>
                        <span className="orca-code">
                          {run.protocol} · {formatDuration(run)}
                        </span>
                      </div>
                      <div className="orca-run-actions">
                        <button
                          type="button"
                          className="orca-btn"
                          onClick={() => setSelectedRunId(run.id)}
                        >
                          看日志
                        </button>
                        {running ? (
                          <button
                            type="button"
                            className="orca-btn orca-btn-danger"
                            disabled={actionBusy === run.id}
                            onClick={() => void handleCancel(run.id)}
                          >
                            取消
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="orca-btn"
                            disabled={actionBusy === run.id}
                            onClick={() => void handleRetry(run.id)}
                          >
                            重试
                          </button>
                        )}
                      </div>
                    </div>
                    {(run.summary || run.error) && (
                      <p className="orca-run-summary">{run.error || run.summary}</p>
                    )}
                    {run.artifacts.length > 0 && (
                      <ul className="orca-artifacts">
                        {run.artifacts.map((art) => (
                          <li key={art.absolutePath}>
                            <span>{art.name}</span>
                            <span className="orca-code">{art.absolutePath}</span>
                          </li>
                        ))}
                      </ul>
                    )}
                  </article>
                )
              })}
            </div>
          </div>

          <div className="orca-section">
            <h3 className="orca-section-title">
              <span>
                实时进度流 · {selectedRun ? `${AGENT_LABELS[selectedRun.agent]} · ${selectedRun.title}` : '全部 CLI'}
              </span>
              <span className="orca-code">{visibleEvents.length} 条事件</span>
            </h3>
            <div ref={terminalRef} className="orca-terminal" role="log" aria-live="polite">
              {visibleEvents.length === 0 ? (
                <div className="orca-code">等待 CLI 输出事件…</div>
              ) : (
                visibleEvents.map((ev) => (
                  <div key={ev.seq} className="orca-ev">
                    <span className="orca-ev-time">{formatTime(ev.at)}</span>
                    <span className="orca-ev-tag" data-kind={ev.kind}>
                      {EVENT_KIND_LABEL[ev.kind] ?? ev.kind}
                    </span>
                    <span className="orca-ev-body">
                      {selectedRunId === 'all' ? `[${AGENT_LABELS[ev.agent]}] ` : ''}
                      {ev.title ? `${ev.title}: ` : ''}
                      {ev.text}
                    </span>
                  </div>
                ))
              )}
            </div>
          </div>
        </>
      ) : (
        !plan && (
          <div className="orca-empty">
            当前会话尚未触发本地 CLI 调度。切换到「Orca 本机总管」预设直接交代任务即可开始。
          </div>
        )
      )}
    </section>
  )
}
