/**
 * Typert Remote RPC endpoints for DSH Orca (`orca/*`).
 * Provides instant snapshot, real-time long-poll `watch`, CLI doctor, toggle, cancel, and retry.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { Remote, RemoteError, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import {
  ALL_AGENT_IDS,
  type AgentId,
  type AgentInfo,
  type CliRun,
  type DoctorCheckResult,
  type SessionSnapshot,
  type WatchResult,
} from '../types.ts'
import type { RunnerEngine } from '../engine/runner.ts'

declare module '@deepseek-ai/dsh-typert-protocol' {
  interface RemoteErrorDetailsMap {
    'orca/owner-required': Record<string, never>
    'orca/not-found': { readonly runId?: string }
  }
  interface TypertRemoteMap {
    'orca/snapshot': (sessionId: SessionId) => Promise<SessionSnapshot>
    'orca/watch': (sessionId: SessionId, afterSeq: number, waitMs?: number) => Promise<WatchResult>
    'orca/listAgents': () => Promise<AgentInfo[]>
    'orca/doctor': () => Promise<DoctorCheckResult>
    'orca/setAgent': (agent: AgentId, enabled: boolean) => Promise<AgentInfo[]>
    'orca/cancelRun': (sessionId: SessionId, runId: string) => Promise<CliRun | null>
    'orca/retryRun': (sessionId: SessionId, runId: string, agent?: AgentId) => Promise<CliRun>
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    orca: OrcaRemote
  }
}

function sanitizeProxyUrl(raw: string | null): string | null {
  if (!raw) return null
  try {
    const parsed = new URL(raw)
    if (parsed.username || parsed.password) {
      parsed.username = ''
      parsed.password = ''
    }
    return parsed.toString().replace(/\/$/, '')
  } catch {
    return raw.replace(/\/\/[^/@]+@/, '//')
  }
}

function assertAgentId(value: unknown): AgentId {
  if (typeof value !== 'string' || !(ALL_AGENT_IDS as readonly string[]).includes(value)) {
    throw new RemoteError('gateway/bad-request', `不支持的本机代理标识：${String(value)}`, {})
  }
  return value as AgentId
}

export class OrcaRemote extends TypertRemoteService {
  static inject = ['typert', 'sessionController']

  private readonly engine: RunnerEngine

  constructor(ctx: Context, engine: RunnerEngine) {
    super(ctx, 'orca', { namespace: 'orca' })
    this.engine = engine
    for (const init of remoteInitializers) init.call(this)
  }

  async snapshot(sessionId: SessionId): Promise<SessionSnapshot> {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new RemoteError('gateway/bad-request', '缺少会话编号', {})
    }
    return this.engine.snapshot(sessionId, 200)
  }

  async watch(
    sessionId: SessionId,
    afterSeq: number,
    waitMs?: number,
    signal?: AbortSignal,
  ): Promise<WatchResult> {
    if (typeof sessionId !== 'string' || !sessionId.trim()) {
      throw new RemoteError('gateway/bad-request', '缺少会话编号', {})
    }
    const seq = typeof afterSeq === 'number' && Number.isFinite(afterSeq) && afterSeq >= 0 ? Math.floor(afterSeq) : 0
    const timeout =
      typeof waitMs === 'number' && Number.isFinite(waitMs) ? Math.min(Math.max(waitMs, 0), 30_000) : 25_000
    return this.engine.watch(sessionId, seq, timeout, signal)
  }

  async listAgents(): Promise<AgentInfo[]> {
    this.assertOwner()
    return this.engine.listAgents(true)
  }

  async doctor(): Promise<DoctorCheckResult> {
    this.assertOwner()
    const report = await this.engine.doctor()
    return {
      ...report,
      proxy: {
        ...report.proxy,
        url: sanitizeProxyUrl(report.proxy.url),
        socks: sanitizeProxyUrl(report.proxy.socks),
        env: {},
      },
    }
  }

  async setAgent(agent: AgentId, enabled: boolean): Promise<AgentInfo[]> {
    this.assertOwner()
    const id = assertAgentId(agent)
    if (typeof enabled !== 'boolean') {
      throw new RemoteError('gateway/bad-request', 'enabled 必须是布尔值', {})
    }
    return this.engine.setAgentEnabled(id, enabled)
  }

  async cancelRun(sessionId: SessionId, runId: string): Promise<CliRun | null> {
    this.assertOwner()
    if (typeof sessionId !== 'string' || typeof runId !== 'string' || !runId.trim()) {
      throw new RemoteError('gateway/bad-request', '缺少运行编号', {})
    }
    const existing = this.engine.getRun(runId)
    if (!existing || existing.sessionId !== sessionId) {
      throw new RemoteError('orca/not-found', '当前会话中找不到该运行', { runId })
    }
    return this.engine.cancelRun(runId)
  }

  async retryRun(sessionId: SessionId, runId: string, agent?: AgentId): Promise<CliRun> {
    this.assertOwner()
    if (typeof sessionId !== 'string' || typeof runId !== 'string' || !runId.trim()) {
      throw new RemoteError('gateway/bad-request', '缺少运行编号', {})
    }
    const existing = this.engine.getRun(runId)
    if (!existing || existing.sessionId !== sessionId) {
      throw new RemoteError('orca/not-found', '当前会话中找不到该运行', { runId })
    }
    const override = agent !== undefined ? assertAgentId(agent) : undefined
    return this.engine.retryRun(runId, override)
  }

  private assertOwner(): void {
    const kind = this.ctx.invocation?.peer.principal.kind
    if (kind && kind !== 'owner') {
      throw new RemoteError('orca/owner-required', '仅允许本机所有者操作本地 AI 工具', {})
    }
  }
}

type RemoteMethodName =
  | 'snapshot'
  | 'watch'
  | 'listAgents'
  | 'doctor'
  | 'setAgent'
  | 'cancelRun'
  | 'retryRun'

const remoteInitializers: Array<(this: OrcaRemote) => void> = []

function registerRemote<K extends RemoteMethodName>(
  name: K,
  decorate: (
    method: OrcaRemote[K],
    context: ClassMethodDecoratorContext<OrcaRemote, OrcaRemote[K]>,
  ) => void = Remote,
): void {
  decorate(OrcaRemote.prototype[name], {
    name,
    kind: 'method',
    static: false,
    private: false,
    metadata: undefined,
    access: { has: (value) => name in value, get: (value) => value[name] },
    addInitializer: (initialize) => {
      remoteInitializers.push(initialize)
    },
  })
}

registerRemote('snapshot', Remote({ resources: { session: (sessionId: SessionId) => sessionId } }))
registerRemote('watch', Remote({ resources: { session: (sessionId: SessionId) => sessionId } }))
registerRemote('listAgents')
registerRemote('doctor')
registerRemote('setAgent')
registerRemote('cancelRun', Remote({ resources: { session: (sessionId: SessionId) => sessionId } }))
registerRemote('retryRun', Remote({ resources: { session: (sessionId: SessionId) => sessionId } }))

export default OrcaRemote
