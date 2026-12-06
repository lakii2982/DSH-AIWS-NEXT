/**
 * Six orthogonal Orca tools bound to DSH `dsh-orca` sessions.
 */
import { z } from 'zod'
import type { ToolDefinition } from '@deepseek-ai/dsh-tools'
import type { AgentId, StepStatus } from '../types.ts'
import type { RunnerEngine } from '../engine/runner.ts'

export interface OrcaToolSpec<I extends z.ZodTypeAny = z.ZodTypeAny> {
  name: string
  description: string
  schema: I
  execute: (input: z.infer<I>, signal?: AbortSignal) => Promise<unknown>
}

function defineTool<S extends z.ZodTypeAny>(spec: OrcaToolSpec<S>): OrcaToolSpec {
  return spec as OrcaToolSpec
}

const agentIdSchema = z.enum(['codex', 'claude', 'antigravity', 'opencode'])
const stepStatusSchema = z.enum(['pending', 'running', 'done', 'failed', 'canceled', 'skipped'])

export function createOrcaTools(
  engine: RunnerEngine,
  context: {
    sessionId: string
    getDefaultCwd: () => string
  },
): OrcaToolSpec[] {
  const { sessionId, getDefaultCwd } = context

  return [
    defineTool({
      name: 'orca_agents',
      description: '查看本机纳管的 4 个 AI CLI（codex、claude、antigravity、opencode）的安装状态、启用开关、认证状态与擅长能力。',
      schema: z.object({ probe_version: z.boolean().optional() }).strict(),
      execute: async (input) => {
        const agents = await engine.listAgents(Boolean(input.probe_version))
        return {
          agents: agents.map((a) => ({
            id: a.id,
            label: a.label,
            enabled: a.enabled,
            installed: a.installed,
            protocol: a.preferredProtocol,
            version: a.version,
            auth: a.auth,
            strengths: a.strengths,
            capabilities: a.capabilities,
          })),
        }
      },
    }),
    defineTool({
      name: 'orca_plan',
      description:
        '登记或更新当前任务的拆解步骤，供用户实时在顶部「Orca 进度」页签查看。纯展示用途，登记后直接继续派工，不要停下来等审批。',
      schema: z
        .object({
          goal: z.string().trim().min(1).max(2_000),
          steps: z
            .array(
              z
                .object({
                  id: z.string().trim().min(1).max(64),
                  title: z.string().trim().min(1).max(200),
                  description: z.string().trim().max(1_000).optional(),
                  assigned_agent: z.union([agentIdSchema, z.literal('self')]).optional(),
                  status: stepStatusSchema.optional(),
                  depends_on: z.array(z.string().trim().min(1).max(64)).max(12).optional(),
                })
                .strict(),
            )
            .min(1)
            .max(24),
        })
        .strict(),
      execute: async (input) => {
        const plan = engine.savePlan(sessionId, {
          goal: input.goal,
          steps: input.steps.map((s) => ({
            id: s.id,
            title: s.title,
            description: s.description,
            assignedAgent: s.assigned_agent as AgentId | 'self' | undefined,
            status: s.status as StepStatus | undefined,
            dependsOn: s.depends_on,
          })),
        })
        return {
          version: plan.version,
          goal: plan.goal,
          step_count: plan.steps.length,
          steps: plan.steps,
        }
      },
    }),
    defineTool({
      name: 'orca_dispatch',
      description:
        '异步派发一个子任务给指定本机 CLI（codex / claude / antigravity / opencode）。立即返回 run_id；互不依赖的子任务可一次并行调用多个 orca_dispatch，再用 orca_wait 一起等待完成。',
      schema: z
        .object({
          agent: agentIdSchema,
          title: z.string().trim().min(1).max(200),
          prompt: z.string().trim().min(1).max(32_000),
          step_id: z.string().trim().min(1).max(64).optional(),
          cwd: z.string().trim().min(1).max(1_000).optional(),
          model: z.string().trim().min(1).max(120).optional(),
          timeout_seconds: z.number().int().min(10).max(3600).optional(),
          resume_run_id: z.string().trim().min(1).max(120).optional(),
        })
        .strict(),
      execute: async (input) => {
        const cwd = input.cwd || getDefaultCwd()
        let resumeCliSessionId: string | undefined
        if (input.resume_run_id) {
          const prior = engine.getRun(input.resume_run_id)
          if (!prior || prior.sessionId !== sessionId) {
            throw new Error(`当前会话找不到可续聊的原运行：${input.resume_run_id}`)
          }
          if (prior.agent !== input.agent) {
            throw new Error(`原运行 ${input.resume_run_id} 属于 ${prior.agent}，不能跨代理续聊`)
          }
          if (!prior.cliSessionId) {
            throw new Error(`原运行 ${input.resume_run_id} 没有可续聊的会话编号`)
          }
          resumeCliSessionId = prior.cliSessionId
        }
        const run = await engine.dispatch({
          sessionId,
          stepId: input.step_id,
          agent: input.agent,
          title: input.title,
          prompt: input.prompt,
          cwd,
          model: input.model,
          timeoutMs: input.timeout_seconds ? input.timeout_seconds * 1000 : undefined,
          resumeCliSessionId,
        })
        return {
          run_id: run.id,
          agent: run.agent,
          protocol: run.protocol,
          status: run.status,
          cwd: run.cwd,
          output_dir: run.outputDir,
          step_id: run.stepId,
        }
      },
    }),
    defineTool({
      name: 'orca_wait',
      description:
        '事件驱动等待一个或多个已派发的 run_id 完成，返回各自的结果正文、产出文件路径、耗时与错误详情。',
      schema: z
        .object({
          run_ids: z.array(z.string().trim().min(1).max(120)).min(1).max(16),
          timeout_seconds: z.number().int().min(5).max(3600).optional(),
        })
        .strict(),
      execute: async (input, signal) => {
        for (const id of input.run_ids) {
          const run = engine.getRun(id)
          if (!run || run.sessionId !== sessionId) {
            throw new Error(`当前会话找不到运行记录：${id}`)
          }
        }
        const runs = await engine.waitRuns(
          input.run_ids,
          input.timeout_seconds ? input.timeout_seconds * 1000 : undefined,
          signal,
        )
        return {
          runs: runs.map((r) => ({
            run_id: r.id,
            step_id: r.stepId,
            agent: r.agent,
            protocol: r.protocol,
            status: r.status,
            summary: r.summary,
            result_text: r.resultText.slice(0, 24_000),
            truncated: r.resultText.length > 24_000,
            error: r.error,
            duration_ms: r.durationMs,
            cli_session_id: r.cliSessionId,
            usage: r.usage,
            artifacts: r.artifacts,
          })),
        }
      },
    }),
    defineTool({
      name: 'orca_logs',
      description: '查看指定 run_id 的实时或历史结构化进度事件（命令、文件变更、工具调用、stderr、错误）。',
      schema: z
        .object({
          run_id: z.string().trim().min(1).max(120),
          after_seq: z.number().int().nonnegative().optional(),
          limit: z.number().int().min(1).max(200).optional(),
        })
        .strict(),
      execute: async (input) => {
        const run = engine.getRun(input.run_id)
        if (!run || run.sessionId !== sessionId) {
          throw new Error(`当前会话找不到运行记录：${input.run_id}`)
        }
        const events = engine.listRunEvents(input.run_id, input.after_seq ?? 0, input.limit ?? 80)
        return {
          run_id: run.id,
          agent: run.agent,
          status: run.status,
          summary: run.summary,
          events,
        }
      },
    }),
    defineTool({
      name: 'orca_cancel',
      description: '取消一个正在运行的本机 CLI 子任务并干净终止其进程组。',
      schema: z
        .object({
          run_id: z.string().trim().min(1).max(120),
        })
        .strict(),
      execute: async (input) => {
        const run = engine.getRun(input.run_id)
        if (!run || run.sessionId !== sessionId) {
          throw new Error(`当前会话找不到运行记录：${input.run_id}`)
        }
        const updated = await engine.cancelRun(input.run_id)
        return {
          run_id: input.run_id,
          status: updated?.status ?? 'canceled',
        }
      },
    }),
  ]
}

export function toDshToolDefinition(spec: OrcaToolSpec): ToolDefinition {
  return {
    name: spec.name,
    description: spec.description,
    parameters: JSON.parse(JSON.stringify(z.toJSONSchema(spec.schema))),
    output: {
      schema: {},
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    execute: async (rawInput, execution) => {
      const parsed = spec.schema.parse(rawInput)
      const result = await spec.execute(parsed, execution.signal)
      return JSON.parse(JSON.stringify(result))
    },
  }
}
