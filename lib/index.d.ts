import s from "@deepseek-ai/schemastery";
import { Context } from "@deepseek-ai/cordis";
import { SessionId } from "@deepseek-ai/dsh-session";
type AgentId = 'codex' | 'claude' | 'antigravity' | 'opencode';
declare const ALL_AGENT_IDS: readonly AgentId[];
type RunProtocol = 'acp' | 'stream-json' | 'exec';
type RunStatus = 'queued' | 'starting' | 'running' | 'succeeded' | 'failed' | 'canceled' | 'timeout' | 'interrupted';
type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'canceled' | 'skipped';
type StreamEventKind = 'lifecycle' | 'thinking' | 'message' | 'tool_call' | 'tool_result' | 'command' | 'file_change' | 'plan' | 'usage' | 'stderr' | 'error';
interface AgentProfile {
  id: AgentId;
  label: string;
  bin: string;
  preferredProtocol: RunProtocol;
  strengths: string;
  capabilities: string[];
}
interface AgentAuthStatus {
  state: 'env-key' | 'saved-login' | 'likely' | 'unknown';
  detail: string;
}
interface AgentInfo extends AgentProfile {
  enabled: boolean;
  installed: boolean;
  binPath: string | null;
  version: string | null;
  auth: AgentAuthStatus;
}
interface ProxyInfo {
  source: string;
  url: string | null;
  socks: string | null;
  alive: boolean;
  detail: string;
  env: Record<string, string>;
}
interface DoctorCheckResult {
  checkedAt: string;
  nodeVersion: string;
  pathEntries: number;
  proxy: ProxyInfo;
  agents: Array<AgentInfo & {
    helpOk: boolean;
    helpDetail?: string;
  }>;
}
interface PlanStep {
  id: string;
  title: string;
  description?: string;
  assignedAgent?: AgentId | 'self';
  status: StepStatus;
  dependsOn: string[];
  runId?: string;
  updatedAt: string;
}
interface SessionPlan {
  sessionId: string;
  goal: string;
  version: number;
  steps: PlanStep[];
  updatedAt: string;
}
interface RunArtifact {
  name: string;
  relativePath: string;
  absolutePath: string;
  sizeBytes: number;
  sha256: string;
}
interface RunUsage {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  costUsd?: number;
  raw?: Record<string, unknown>;
}
interface CliRun {
  id: string;
  sessionId: string;
  stepId?: string;
  agent: AgentId;
  protocol: RunProtocol;
  title: string;
  prompt: string;
  cwd: string;
  outputDir: string;
  model?: string;
  status: RunStatus;
  pid?: number;
  cliSessionId?: string;
  exitCode?: number | null;
  signal?: string | null;
  summary: string;
  resultText: string;
  error?: string;
  usage?: RunUsage;
  artifacts: RunArtifact[];
  startedAt: string;
  updatedAt: string;
  finishedAt?: string;
  durationMs?: number;
}
interface StreamEvent {
  seq: number;
  runId: string;
  sessionId: string;
  agent: AgentId;
  kind: StreamEventKind;
  title?: string;
  text: string;
  data?: Record<string, unknown>;
  at: string;
}
interface SessionSnapshot {
  sessionId: string;
  latestSeq: number;
  plan: SessionPlan | null;
  runs: CliRun[];
  events: StreamEvent[];
}
interface WatchResult {
  sessionId: string;
  latestSeq: number;
  changed: boolean;
  plan: SessionPlan | null;
  runs: CliRun[];
  events: StreamEvent[];
}
interface DispatchRequest {
  sessionId: string;
  stepId?: string;
  agent: AgentId;
  title: string;
  prompt: string;
  cwd: string;
  model?: string;
  timeoutMs?: number;
  extraArgs?: string[];
  resumeCliSessionId?: string;
}
interface PlanInput {
  goal: string;
  steps: Array<{
    id: string;
    title: string;
    description?: string;
    assignedAgent?: AgentId | 'self';
    status?: StepStatus;
    dependsOn?: string[];
  }>;
}
type RunPatch = Partial<Omit<CliRun, 'id' | 'sessionId' | 'agent' | 'startedAt'>>;
type StepPatch = {
  status?: StepStatus;
  runId?: string;
  assignedAgent?: AgentId | 'self';
  /** Only apply the update if the step currently points to this runId. */
  expectedRunId?: string;
};
declare class OrcaStore {
  #private;
  constructor(dbPath?: string);
  close(): void;
  isAgentEnabled(agent: AgentId): boolean;
  setAgentEnabled(agent: AgentId, enabled: boolean): void;
  getAgentPrefs(): Record<AgentId, boolean>;
  savePlan(sessionId: string, input: PlanInput): SessionPlan;
  updateStepStatus(sessionId: string, stepId: string, patch: StepPatch): SessionPlan | null;
  getPlan(sessionId: string): SessionPlan | null;
  createRun(run: CliRun): CliRun;
  updateRun(id: string, patch: RunPatch): CliRun | null;
  getRun(id: string): CliRun | null;
  listRuns(sessionId: string, limit?: number): CliRun[];
  listActiveRuns(): CliRun[];
  appendEvent(event: Omit<StreamEvent, 'seq'>): StreamEvent;
  listEvents(sessionId: string, afterSeq?: number, limit?: number): StreamEvent[];
  listRunEvents(runId: string, afterSeq?: number, limit?: number): StreamEvent[];
  latestSeq(sessionId: string): number;
  snapshot(sessionId: string, eventLimit?: number): SessionSnapshot;
  reconcileStaleRuns(isPidAlive: (pid: number) => boolean): CliRun[];
}
interface RunnerEngineOptions {
  stateDir?: string;
  dbPath?: string;
  /** Optional override for binary resolution in tests. */
  binResolver?: (agent: AgentId, bin: string, pathEnv?: string) => string | null;
  /** Optional override for proxy resolution in tests. */
  proxyResolver?: () => Promise<ProxyInfo>;
}
declare class RunnerEngine {
  readonly stateDir: string;
  readonly store: OrcaStore;
  private readonly bus;
  private readonly active;
  private readonly sessionChangeVersion;
  private readonly binResolver;
  private readonly proxyResolver;
  private cachedProxy;
  private closing;
  private closed;
  private closePromise;
  constructor(opts?: RunnerEngineOptions);
  close(): void;
  closeAsync(): Promise<void>;
  private getFreshProxy;
  private notifySession;
  private emitEvent;
  listAgents(probeVersion?: boolean): Promise<AgentInfo[]>;
  setAgentEnabled(agent: AgentId, enabled: boolean): Promise<AgentInfo[]>;
  doctor(): Promise<DoctorCheckResult>;
  savePlan(sessionId: string, input: PlanInput): SessionPlan;
  updateStep(sessionId: string, stepId: string, patch: {
    status?: StepStatus;
    runId?: string;
    assignedAgent?: AgentId | 'self';
  }): SessionPlan | null;
  snapshot(sessionId: string, eventLimit?: number): SessionSnapshot;
  getRun(runId: string): CliRun | null;
  listRuns(sessionId: string, limit?: number): CliRun[];
  listRunEvents(runId: string, afterSeq?: number, limit?: number): StreamEvent[];
  /**
   * Real-time long-poll watcher for UI and tools.
   * Returns immediately if new events exist after `afterSeq`; otherwise holds until the next event or `waitMs`.
   */
  watch(sessionId: string, afterSeq: number, waitMs?: number, signal?: AbortSignal): Promise<WatchResult>;
  dispatch(req: DispatchRequest): Promise<CliRun>;
  private runExecProcess;
  /** Event-driven wait for one or more parallel CLI runs (zero polling). */
  waitRuns(runIds: string[], timeoutMs?: number, signal?: AbortSignal): Promise<CliRun[]>;
  cancelRun(runId: string): Promise<CliRun | null>;
  retryRun(runId: string, overrideAgent?: AgentId): Promise<CliRun>;
}
declare function listAllAgents(prefs: Record<AgentId, boolean>, probeVersion?: boolean): Promise<AgentInfo[]>;
declare function runDoctor(prefs?: Record<AgentId, boolean>): Promise<DoctorCheckResult>;
declare module '@deepseek-ai/cordis' {
  interface Events {
    'agent-preset/selected'(id: SessionId, preset: string | null): void;
  }
}
declare const name = "dsh-aiws-next";
declare const ORCA_PRESET = "dsh-orca";
declare const inject: string[];
interface OrcaPluginConfig {
  stateDir?: string;
  /** When true, also attach Orca tools to any top-level DSH session, not only the `dsh-orca` preset. */
  attachToAllSessions?: boolean;
}
declare const Config: s<Schemastery.ObjectS<NoInfer<{
  stateDir: s<string, string, "plain">;
  attachToAllSessions: s<boolean, boolean, "defined">;
}>>, Schemastery.ObjectT<NoInfer<{
  stateDir: s<string, string, "plain">;
  attachToAllSessions: s<boolean, boolean, "defined">;
}>>, "plain">;
declare function apply(ctx: Context, config?: OrcaPluginConfig): void;
export { ALL_AGENT_IDS, AgentAuthStatus, AgentId, AgentInfo, AgentProfile, CliRun, Config, DispatchRequest, DoctorCheckResult, ORCA_PRESET, OrcaPluginConfig, OrcaStore, PlanInput, PlanStep, ProxyInfo, RunArtifact, RunProtocol, RunStatus, RunUsage, RunnerEngine, SessionPlan, SessionSnapshot, StepStatus, StreamEvent, StreamEventKind, WatchResult, apply, inject, listAllAgents, name, runDoctor };