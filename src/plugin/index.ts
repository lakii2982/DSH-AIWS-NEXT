/**
 * Main DSH Host plugin entry for DSH-AIWS-NEXT (DSH Orca).
 *
 * Mounts:
 *  - Persistent in-process RunnerEngine (single SQLite WAL store + live EventEmitter)
 *  - `orca/*` Typert Remote service for real-time UI streaming & direct controls
 *  - 6 orthogonal `orca_*` tools + Orca System Prompt on top-level `dsh-orca` sessions
 */
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import s from '@deepseek-ai/schemastery'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'agent-preset/selected'(id: SessionId, preset: string | null): void
  }
}
import { RunnerEngine } from '../engine/runner.ts'
import { ORCA_SYSTEM_PROMPT } from './prompt.ts'
import { OrcaRemote } from './remote.ts'
import { createOrcaTools, toDshToolDefinition } from './tools.ts'

export const name = 'dsh-aiws-next'
export const ORCA_PRESET = 'dsh-orca'
export const inject = ['agents', 'tools', 'systemPrompt', 'typert', 'sessionController']

export interface OrcaPluginConfig {
  stateDir?: string
  /** When true, also attach Orca tools to any top-level DSH session, not only the `dsh-orca` preset. */
  attachToAllSessions?: boolean
}

export const Config = s.object({
  stateDir: s.string().description('Orca 状态与运行产物存储目录（留空默认 ~/.dsh/state/dsh-orca）'),
  attachToAllSessions: s
    .boolean()
    .default(false)
    .description('是否向所有顶层主会话注入 Orca 工具（默认仅注入「Orca 本机总管」预设）'),
})

export function apply(ctx: Context, config: OrcaPluginConfig = {}): void {
  const profileDir = (ctx.get('profileContext') as { dir?: string } | undefined)?.dir
  const defaultStateDir = profileDir ? join(profileDir, 'state', 'dsh-orca') : undefined
  const engine = new RunnerEngine({ stateDir: config.stateDir || defaultStateDir })
  ctx.effect(() => () => engine.closeAsync())

  ctx.plugin(OrcaRemote, engine)

  const bindings = new Map<Agent, () => void>()

  function shouldAttach(agent: Agent, presetOverride?: string | null): boolean {
    if (agent.session.header.parentSession) return false
    if (config.attachToAllSessions) return true
    const presets = ctx.get('agentPresets') as
      | { presetForSession?(session: Agent['session']): string | null }
      | undefined
    const preset =
      presetOverride !== undefined
        ? presetOverride
        : (presets?.presetForSession?.(agent.session) ?? agent.session.header.agentPreset)
    return preset === ORCA_PRESET
  }

  function syncAgent(agent: Agent, presetOverride?: string | null): void {
    const attach = shouldAttach(agent, presetOverride)
    const existing = bindings.get(agent)
    if (!attach) {
      existing?.()
      bindings.delete(agent)
      return
    }
    if (existing) return

    const releases: Array<() => void> = []
    releases.push(
      agent.ctx.systemPrompt.section({
        name: 'dsh-orca',
        order: 900,
        interpolate: false,
        text: ORCA_SYSTEM_PROMPT,
      }),
    )

    const tools = createOrcaTools(engine, {
      sessionId: agent.id,
      getDefaultCwd: () => {
        const wd = ctx.get('workingDirectory') as { get?(session: Agent['session']): string | undefined } | undefined
        const dynamicCwd = wd?.get?.(agent.session)
        if (typeof dynamicCwd === 'string' && dynamicCwd) return dynamicCwd
        return typeof agent.session.header.cwd === 'string' && agent.session.header.cwd
          ? agent.session.header.cwd
          : process.cwd()
      },
    })

    for (const spec of tools) {
      releases.push(agent.ctx.tools.register(toDshToolDefinition(spec)))
    }

    bindings.set(agent, () => {
      for (const release of releases.reverse()) release()
      releases.length = 0
    })
  }

  ctx.on('agent/created', ({ agent }) => {
    syncAgent(agent)
  })
  ctx.on('agent/disposed', ({ agent }) => {
    bindings.get(agent)?.()
    bindings.delete(agent)
  })
  ctx.on('agent-preset/selected', (id: string, preset: string | null) => {
    const agent = ctx.agents.get(id as SessionId)
    if (agent) syncAgent(agent, preset)
  })

  for (const agent of ctx.agents.list()) {
    syncAgent(agent)
  }

  ctx.effect(() => () => {
    for (const release of bindings.values()) release()
    bindings.clear()
  })
}

export { RunnerEngine } from '../engine/runner.ts'
export { OrcaStore } from '../engine/store.ts'
export { runDoctor, listAllAgents } from '../engine/doctor.ts'
export * from '../types.ts'
