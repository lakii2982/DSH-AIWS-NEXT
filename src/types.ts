export type AgentId = 'codex' | 'claude' | 'antigravity' | 'opencode'

export const ALL_AGENT_IDS: readonly AgentId[] = ['codex', 'claude', 'antigravity', 'opencode'] as const

export type RunProtocol = 'acp' | 'stream-json' | 'exec'

export type RunStatus =
  | 'queued'
  | 'starting'
  | 'running'
  | 'succeeded'
  | 'failed'
  | 'canceled'
  | 'timeout'
  | 'interrupted'

export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'canceled' | 'skipped'

export type StreamEventKind =
  | 'lifecycle'
  | 'thinking'
  | 'message'
  | 'tool_call'
  | 'tool_result'
  | 'command'
  | 'file_change'
  | 'plan'
  | 'usage'
  | 'stderr'
  | 'error'

export interface AgentProfile {
  id: AgentId
  label: string
  bin: string
  preferredProtocol: RunProtocol
  strengths: string
  capabilities: string[]
}

export interface AgentAuthStatus {
  state: 'env-key' | 'saved-login' | 'likely' | 'unknown'
  detail: string
}

export interface AgentInfo extends AgentProfile {
  enabled: boolean
  installed: boolean
  binPath: string | null
  version: string | null
  auth: AgentAuthStatus
}

export interface ProxyInfo {
  source: string
  url: string | null
  socks: string | null
  alive: boolean
  detail: string
  env: Record<string, string>
}

export interface DoctorCheckResult {
  checkedAt: string
  nodeVersion: string
  pathEntries: number
  proxy: ProxyInfo
  agents: Array<
    AgentInfo & {
      helpOk: boolean
      helpDetail?: string
    }
  >
}

export interface PlanStep {
  id: string
  title: string
  description?: string
  assignedAgent?: AgentId | 'self'
  status: StepStatus
  dependsOn: string[]
  runId?: string
  updatedAt: string
}

export interface SessionPlan {
  sessionId: string
  goal: string
  version: number
  steps: PlanStep[]
  updatedAt: string
}

export interface RunArtifact {
  name: string
  relativePath: string
  absolutePath: string
  sizeBytes: number
  sha256: string
}

export interface RunUsage {
  inputTokens?: number
  outputTokens?: number
  cachedInputTokens?: number
  costUsd?: number
  raw?: Record<string, unknown>
}

export interface CliRun {
  id: string
  sessionId: string
  stepId?: string
  agent: AgentId
  protocol: RunProtocol
  title: string
  prompt: string
  cwd: string
  outputDir: string
  model?: string
  status: RunStatus
  pid?: number
  cliSessionId?: string
  exitCode?: number | null
  signal?: string | null
  summary: string
  resultText: string
  error?: string
  usage?: RunUsage
  artifacts: RunArtifact[]
  startedAt: string
  updatedAt: string
  finishedAt?: string
  durationMs?: number
}

export interface StreamEvent {
  seq: number
  runId: string
  sessionId: string
  agent: AgentId
  kind: StreamEventKind
  title?: string
  text: string
  data?: Record<string, unknown>
  at: string
}

export interface SessionSnapshot {
  sessionId: string
  latestSeq: number
  plan: SessionPlan | null
  runs: CliRun[]
  events: StreamEvent[]
}

export interface WatchResult {
  sessionId: string
  latestSeq: number
  changed: boolean
  plan: SessionPlan | null
  runs: CliRun[]
  events: StreamEvent[]
}

export interface DispatchRequest {
  sessionId: string
  stepId?: string
  agent: AgentId
  title: string
  prompt: string
  cwd: string
  model?: string
  timeoutMs?: number
  extraArgs?: string[]
  resumeCliSessionId?: string
}

export interface PlanInput {
  goal: string
  steps: Array<{
    id: string
    title: string
    description?: string
    assignedAgent?: AgentId | 'self'
    status?: StepStatus
    dependsOn?: string[]
  }>
}
