import type { ClientConnectionRpc } from '@deepseek-ai/dsh-client-connection/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {
  AgentId,
  AgentInfo,
  CliRun,
  DoctorCheckResult,
  SessionSnapshot,
  WatchResult,
} from '../types.ts'

export class OrcaRpcError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'OrcaRpcError'
  }
}

async function call<T>(
  rpc: ClientConnectionRpc,
  method: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<T> {
  const res = await rpc.call('/api', `orca/${method}`, { args }, signal)
  if (!res.ok) throw new OrcaRpcError(res.error.code, res.error.message)
  return res.value as T
}

export const orcaRpc = {
  snapshot: (rpc: ClientConnectionRpc, sessionId: SessionId, signal?: AbortSignal) =>
    call<SessionSnapshot>(rpc, 'snapshot', { sessionId }, signal),

  watch: (
    rpc: ClientConnectionRpc,
    sessionId: SessionId,
    afterSeq: number,
    waitMs = 25_000,
    signal?: AbortSignal,
  ) => call<WatchResult>(rpc, 'watch', { sessionId, afterSeq, waitMs }, signal),

  listAgents: (rpc: ClientConnectionRpc, signal?: AbortSignal) =>
    call<AgentInfo[]>(rpc, 'listAgents', {}, signal),

  doctor: (rpc: ClientConnectionRpc, signal?: AbortSignal) =>
    call<DoctorCheckResult>(rpc, 'doctor', {}, signal),

  setAgent: (rpc: ClientConnectionRpc, agent: AgentId, enabled: boolean, signal?: AbortSignal) =>
    call<AgentInfo[]>(rpc, 'setAgent', { agent, enabled }, signal),

  cancelRun: (rpc: ClientConnectionRpc, sessionId: SessionId, runId: string, signal?: AbortSignal) =>
    call<CliRun | null>(rpc, 'cancelRun', { sessionId, runId }, signal),

  retryRun: (
    rpc: ClientConnectionRpc,
    sessionId: SessionId,
    runId: string,
    overrideAgent?: AgentId,
    signal?: AbortSignal,
  ) =>
    call<CliRun>(
      rpc,
      'retryRun',
      { sessionId, runId, ...(overrideAgent ? { agent: overrideAgent } : {}) },
      signal,
    ),
}
