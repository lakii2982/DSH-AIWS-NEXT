// @vitest-environment jsdom
import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { AgentInfo, CliRun, DoctorCheckResult, SessionSnapshot, WatchResult } from '../src/types.ts'
import { AgentsSettings } from '../src/client/agents-settings.tsx'
import { OrcaView } from '../src/client/orca-view.tsx'

function makeConnection(
  handler: (endpoint: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>,
): ConnectionHandle {
  return {
    isLoopback: true,
    state: {
      subscribe: () => () => {},
      getSnapshot: () => 'connected',
    },
    rpc: {
      call: async (_channel: string, endpoint: string, payload: unknown, signal?: AbortSignal) => {
        try {
          const args = ((payload as { args?: Record<string, unknown> })?.args ?? {}) as Record<string, unknown>
          const value = await handler(endpoint, args, signal)
          return { ok: true, value }
        } catch (err) {
          return {
            ok: false,
            error: { code: 'internal', message: err instanceof Error ? err.message : String(err), details: {} },
          }
        }
      },
    },
  } as unknown as ConnectionHandle
}

const sampleRun: CliRun = {
  id: 'run-1',
  sessionId: 'ses-1',
  stepId: 'step-1',
  agent: 'codex',
  protocol: 'stream-json',
  title: '实现核心引擎',
  prompt: 'build engine',
  cwd: '/tmp/proj',
  outputDir: '/tmp/out',
  status: 'running',
  summary: '正在运行测试',
  resultText: '',
  artifacts: [],
  startedAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
}

const sampleSnapshot: SessionSnapshot = {
  sessionId: 'ses-1',
  latestSeq: 1,
  plan: {
    sessionId: 'ses-1',
    goal: '构建 DSH Orca 引擎',
    version: 1,
    updatedAt: new Date().toISOString(),
    steps: [
      {
        id: 'step-1',
        title: '实现核心引擎',
        assignedAgent: 'codex',
        status: 'running',
        dependsOn: [],
        runId: 'run-1',
        updatedAt: new Date().toISOString(),
      },
    ],
  },
  runs: [sampleRun],
  events: [
    {
      seq: 1,
      runId: 'run-1',
      sessionId: 'ses-1',
      agent: 'codex',
      kind: 'command',
      title: 'Shell 命令',
      text: 'pnpm test [in_progress]',
      at: new Date().toISOString(),
    },
  ],
}

let cleanupRoot: (() => void) | null = null

afterEach(() => {
  cleanupRoot?.()
  cleanupRoot = null
  document.body.innerHTML = ''
})

function mount(element: ReactElement): HTMLElement {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  act(() => {
    root.render(element)
  })
  cleanupRoot = () => {
    act(() => {
      root.unmount()
    })
  }
  return container
}

describe('DSH Orca Client UI', () => {
  it('renders live plan, runs, streaming events, and triggers cancel action', async () => {
    const cancelSpy = vi.fn(async (_args: Record<string, unknown>) => ({ ...sampleRun, status: 'canceled' }))
    let watchCount = 0

    const conn = makeConnection(async (endpoint, args, signal) => {
      if (endpoint === 'orca/snapshot') return sampleSnapshot
      if (endpoint === 'orca/watch') {
        watchCount += 1
        if (watchCount === 1) {
          const update: WatchResult = {
            sessionId: 'ses-1',
            latestSeq: 2,
            changed: true,
            plan: sampleSnapshot.plan,
            runs: [sampleRun],
            events: [
              {
                seq: 2,
                runId: 'run-1',
                sessionId: 'ses-1',
                agent: 'codex',
                kind: 'file_change',
                title: '文件变更',
                text: 'update:src/engine/runner.ts',
                at: new Date().toISOString(),
              },
            ],
          }
          return update
        }
        return new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => reject(new Error('aborted')))
        })
      }
      if (endpoint === 'orca/cancelRun') return cancelSpy(args)
      throw new Error(`unexpected ${endpoint}`)
    })

    const container = mount(<OrcaView connection={conn} sessionId={'ses-1' as SessionId} />)

    await vi.waitFor(() => {
      expect(container.textContent).toContain('构建 DSH Orca 引擎')
      expect(container.textContent).toContain('pnpm test [in_progress]')
      expect(container.textContent).toContain('update:src/engine/runner.ts')
    })

    const cancelBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '取消')
    expect(cancelBtn).toBeTruthy()
    await act(async () => {
      cancelBtn!.click()
    })
    expect(cancelSpy).toHaveBeenCalledWith({ sessionId: 'ses-1', runId: 'run-1' })
  })

  it('renders Local AI Tools settings and runs doctor + toggle', async () => {
    const agents: AgentInfo[] = [
      {
        id: 'codex',
        label: 'OpenAI Codex',
        bin: 'codex',
        preferredProtocol: 'stream-json',
        strengths: '深度代码实现',
        capabilities: ['coding'],
        enabled: true,
        installed: true,
        binPath: '/usr/local/bin/codex',
        version: 'codex-cli 0.174.0',
        auth: { state: 'saved-login', detail: '~/.codex/auth.json' },
      },
      {
        id: 'claude',
        label: 'Claude Code',
        bin: 'claude',
        preferredProtocol: 'stream-json',
        strengths: '架构与审查',
        capabilities: ['review'],
        enabled: true,
        installed: true,
        binPath: '/usr/local/bin/claude',
        version: '2.1.337',
        auth: { state: 'unknown', detail: '需执行 /login' },
      },
    ]

    const doctorResult: DoctorCheckResult = {
      checkedAt: new Date().toISOString(),
      nodeVersion: 'v24.18.1',
      pathEntries: 12,
      proxy: {
        source: 'scutil',
        url: 'http://127.0.0.1:10900',
        socks: null,
        alive: true,
        detail: 'ok',
        env: {},
      },
      agents: agents.map((a) => ({ ...a, helpOk: true })),
    }

    const toggleSpy = vi.fn(async (args: Record<string, unknown>) =>
      agents.map((a) => (a.id === args.agent ? { ...a, enabled: Boolean(args.enabled) } : a)),
    )

    const conn = makeConnection(async (endpoint, args) => {
      if (endpoint === 'orca/listAgents') return agents
      if (endpoint === 'orca/doctor') return doctorResult
      if (endpoint === 'orca/setAgent') return toggleSpy(args)
      throw new Error(`unexpected ${endpoint}`)
    })

    const container = mount(<AgentsSettings connection={conn} />)

    await vi.waitFor(() => {
      expect(container.textContent).toContain('OpenAI Codex')
      expect(container.textContent).toContain('Claude Code')
    })

    const docBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('一键环境自检'),
    )
    await act(async () => {
      docBtn!.click()
    })

    await vi.waitFor(() => {
      expect(container.textContent).toContain('http://127.0.0.1:10900')
      expect(container.textContent).toContain('参数兼容')
    })

    const disableBtn = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === '停用')
    await act(async () => {
      disableBtn!.click()
    })
    expect(toggleSpy).toHaveBeenCalledWith({ agent: 'codex', enabled: false })
  })
})
