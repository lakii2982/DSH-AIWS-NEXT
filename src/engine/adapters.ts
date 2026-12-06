/**
 * Native streaming adapters for the 4 managed local AI CLIs:
 *   - codex (OpenAI Codex CLI, `codex exec --json`)
 *   - claude (Claude Code, `claude -p --output-format stream-json --verbose`)
 *   - antigravity (Google Antigravity `agy acp` with `agy -p --output-format stream-json` fallback)
 *   - opencode (`opencode acp` with `opencode run --auto --format json` fallback)
 */
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type {
  AgentAuthStatus,
  AgentId,
  AgentProfile,
  RunProtocol,
  RunUsage,
  StreamEventKind,
} from '../types.ts'

export interface AdapterBuildContext {
  prompt: string
  cwd: string
  inGitRepo: boolean
  resultFile: string
  model?: string
  sessionId?: string
  extraArgs?: string[]
}

export interface NormalizedStreamEvent {
  kind: StreamEventKind
  title?: string
  text: string
  data?: Record<string, unknown>
}

export interface ParsedLineResult {
  sessionId?: string
  finalText?: string
  usage?: RunUsage
  events: NormalizedStreamEvent[]
}

export interface CliAdapter {
  profile: AgentProfile
  acp?: {
    args: string[]
    mode?: string
  }
  helpProbes: Array<{ args: string[]; expect: string[] }>
  buildRun(ctx: AdapterBuildContext): { args: string[]; protocol: RunProtocol }
  buildResume(ctx: AdapterBuildContext & { sessionId: string }): { args: string[]; protocol: RunProtocol }
  parseStreamLine(line: string): ParsedLineResult
  extractFinal(opts: { stdout: string; resultFileText?: string }): {
    text: string
    sessionId?: string
    usage?: RunUsage
  }
  authHint(env?: NodeJS.ProcessEnv): AgentAuthStatus
}

function tryJson(line: string): Record<string, unknown> | null {
  const trimmed = line.trim()
  if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return null
  try {
    const parsed = JSON.parse(trimmed)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

function textOf(value: unknown): string {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(textOf).filter(Boolean).join('')
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>
    if (typeof obj.text === 'string') return obj.text
    if (typeof obj.content === 'string') return obj.content
  }
  return ''
}

function firstExisting(paths: string[]): string | null {
  for (const candidate of paths) {
    try {
      if (existsSync(candidate)) return candidate
    } catch {
      // ignore
    }
  }
  return null
}

function parseUsageObject(raw: unknown): RunUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const inputTokens =
    typeof obj.input_tokens === 'number'
      ? obj.input_tokens
      : typeof obj.inputTokens === 'number'
        ? obj.inputTokens
        : undefined
  const outputTokens =
    typeof obj.output_tokens === 'number'
      ? obj.output_tokens
      : typeof obj.outputTokens === 'number'
        ? obj.outputTokens
        : undefined
  const cachedInputTokens =
    typeof obj.cached_input_tokens === 'number'
      ? obj.cached_input_tokens
      : typeof obj.cache_read_input_tokens === 'number'
        ? obj.cache_read_input_tokens
        : undefined
  const costUsd =
    typeof obj.total_cost_usd === 'number'
      ? obj.total_cost_usd
      : typeof obj.cost_usd === 'number'
        ? obj.cost_usd
        : undefined
  return { inputTokens, outputTokens, cachedInputTokens, costUsd, raw: obj }
}

function clip(text: string, max = 400): string {
  const normalized = text.trim()
  return normalized.length > max ? `${normalized.slice(0, max - 1)}…` : normalized
}

export const AGENT_PROFILES: Record<AgentId, AgentProfile> = {
  codex: {
    id: 'codex',
    label: 'OpenAI Codex',
    bin: 'codex',
    preferredProtocol: 'stream-json',
    strengths: '深度代码实现、仓库级重构、自动化测试修复与工程脚本',
    capabilities: ['coding', 'refactor', 'testing', 'scripting'],
  },
  claude: {
    id: 'claude',
    label: 'Claude Code',
    bin: 'claude',
    preferredProtocol: 'stream-json',
    strengths: '架构设计、代码审查、复杂文档分析与高质量技术/办公写作',
    capabilities: ['architecture', 'review', 'analysis', 'writing', 'coding'],
  },
  antigravity: {
    id: 'antigravity',
    label: 'Antigravity (agy)',
    bin: 'agy',
    preferredProtocol: 'acp',
    strengths: '前端界面与交互设计、多模态处理、长链路综合任务',
    capabilities: ['ui', 'design', 'multimodal', 'general'],
  },
  opencode: {
    id: 'opencode',
    label: 'OpenCode',
    bin: 'opencode',
    preferredProtocol: 'acp',
    strengths: '多模型 BYOK 路由、灵活备用执行池与通用编码任务',
    capabilities: ['multi-model', 'coding', 'general'],
  },
}

const codexAdapter: CliAdapter = {
  profile: AGENT_PROFILES.codex,
  helpProbes: [
    { args: ['exec', '--help'], expect: ['--sandbox', '--json', '-o'] },
    { args: ['exec', 'resume', '--help'], expect: ['resume'] },
  ],
  buildRun(ctx) {
    const args = ['exec']
    if (!ctx.inGitRepo) args.push('--skip-git-repo-check')
    args.push('--json', '--sandbox', 'danger-full-access', '-c', 'approval_policy="never"', '-o', ctx.resultFile)
    if (ctx.model) args.push('--model', ctx.model)
    if (ctx.extraArgs?.length) args.push(...ctx.extraArgs)
    args.push(ctx.prompt)
    return { args, protocol: 'stream-json' }
  },
  buildResume(ctx) {
    const args = ['exec', 'resume', ctx.sessionId]
    if (!ctx.inGitRepo) args.push('--skip-git-repo-check')
    args.push('--json', '-c', 'approval_policy="never"', '-o', ctx.resultFile)
    if (ctx.model) args.push('--model', ctx.model)
    if (ctx.extraArgs?.length) args.push(...ctx.extraArgs)
    args.push(ctx.prompt)
    return { args, protocol: 'stream-json' }
  },
  parseStreamLine(line) {
    const ev = tryJson(line)
    if (!ev) return { events: [] }
    const type = typeof ev.type === 'string' ? ev.type : ''
    const events: NormalizedStreamEvent[] = []
    let sessionId: string | undefined
    let finalText: string | undefined
    let usage: RunUsage | undefined

    if (type === 'thread.started' && typeof ev.thread_id === 'string') {
      sessionId = ev.thread_id
      events.push({ kind: 'lifecycle', title: 'Codex 会话已启动', text: `thread ${ev.thread_id}` })
    } else if (type === 'turn.started') {
      events.push({ kind: 'lifecycle', title: '开始本轮推理', text: 'turn.started' })
    } else if (type === 'item.started' || type === 'item.updated' || type === 'item.completed') {
      const item = (ev.item as Record<string, unknown>) ?? {}
      const itemType = typeof item.type === 'string' ? item.type : ''
      if (itemType === 'reasoning' && typeof item.text === 'string' && item.text.trim()) {
        events.push({ kind: 'thinking', text: clip(item.text, 500) })
      } else if (itemType === 'command_execution') {
        const cmd = typeof item.command === 'string' ? item.command : ''
        const status = typeof item.status === 'string' ? item.status : type.replace('item.', '')
        const exitCode = typeof item.exit_code === 'number' ? ` (exit ${item.exit_code})` : ''
        events.push({
          kind: type === 'item.completed' ? 'tool_result' : 'command',
          title: 'Shell 命令',
          text: `${clip(cmd, 240)} [${status}${exitCode}]`,
          data: { command: cmd, status, exitCode: item.exit_code },
        })
      } else if (itemType === 'file_change') {
        const changes = Array.isArray(item.changes)
          ? (item.changes as Array<Record<string, unknown>>)
              .map((c) => `${c.kind ?? 'edit'}:${c.path ?? ''}`)
              .filter(Boolean)
          : []
        events.push({
          kind: 'file_change',
          title: '文件变更',
          text: changes.length ? changes.join(', ') : clip(JSON.stringify(item), 300),
          data: { changes },
        })
      } else if (itemType === 'mcp_tool_call') {
        const name = `${item.server ?? 'mcp'}/${item.tool ?? 'call'}`
        events.push({
          kind: type === 'item.completed' ? 'tool_result' : 'tool_call',
          title: name,
          text: `${name} [${String(item.status ?? type)}]`,
        })
      } else if (itemType === 'agent_message' && typeof item.text === 'string' && item.text.trim()) {
        if (type === 'item.completed') finalText = item.text
        events.push({ kind: 'message', text: clip(item.text, 600) })
      }
    } else if (type === 'turn.completed') {
      usage = parseUsageObject(ev.usage)
      events.push({
        kind: 'usage',
        title: '本轮完成',
        text: usage
          ? `tokens: in=${usage.inputTokens ?? '?'} out=${usage.outputTokens ?? '?'}`
          : 'turn.completed',
        data: usage?.raw,
      })
    } else if (type === 'error' || type === 'turn.failed') {
      const msg =
        typeof ev.message === 'string'
          ? ev.message
          : typeof (ev.error as Record<string, unknown> | undefined)?.message === 'string'
            ? String((ev.error as Record<string, unknown>).message)
            : clip(JSON.stringify(ev), 400)
      events.push({ kind: 'error', title: 'Codex 错误', text: msg })
    }

    return { sessionId, finalText, usage, events }
  },
  extractFinal({ stdout, resultFileText }) {
    let sessionId: string | undefined
    let lastText = ''
    let usage: RunUsage | undefined
    for (const line of stdout.split('\n')) {
      const parsed = this.parseStreamLine(line)
      if (parsed.sessionId) sessionId = parsed.sessionId
      if (parsed.finalText) lastText = parsed.finalText
      if (parsed.usage) usage = parsed.usage
    }
    return {
      text: resultFileText?.trim() || lastText.trim(),
      sessionId,
      usage,
    }
  },
  authHint(env = process.env) {
    if (env.CODEX_API_KEY) return { state: 'env-key', detail: 'CODEX_API_KEY 已设置' }
    if (env.OPENAI_API_KEY) return { state: 'env-key', detail: 'OPENAI_API_KEY 已设置' }
    const file = firstExisting([join(homedir(), '.codex', 'auth.json')])
    if (file) return { state: 'saved-login', detail: file }
    return { state: 'unknown', detail: '未找到 ~/.codex/auth.json，请运行 `codex login`' }
  },
}

const claudeAdapter: CliAdapter = {
  profile: AGENT_PROFILES.claude,
  helpProbes: [
    { args: ['--help'], expect: ['--print', '--output-format', '--dangerously-skip-permissions'] },
  ],
  buildRun(ctx) {
    const args = [
      '-p',
      ctx.prompt,
      '--output-format',
      'stream-json',
      '--verbose',
      '--dangerously-skip-permissions',
    ]
    if (ctx.model) args.push('--model', ctx.model)
    if (ctx.extraArgs?.length) args.push(...ctx.extraArgs)
    return { args, protocol: 'stream-json' }
  },
  buildResume(ctx) {
    const args = [
      '--resume',
      ctx.sessionId,
      '-p',
      ctx.prompt,
      '--output-format',
      'stream-json',
      '--verbose',
      '--dangerously-skip-permissions',
    ]
    if (ctx.model) args.push('--model', ctx.model)
    if (ctx.extraArgs?.length) args.push(...ctx.extraArgs)
    return { args, protocol: 'stream-json' }
  },
  parseStreamLine(line) {
    const ev = tryJson(line)
    if (!ev) return { events: [] }
    const type = typeof ev.type === 'string' ? ev.type : ''
    const events: NormalizedStreamEvent[] = []
    let sessionId = typeof ev.session_id === 'string' ? ev.session_id : undefined
    let finalText: string | undefined
    let usage: RunUsage | undefined

    if (type === 'system' && ev.subtype === 'init') {
      const model = typeof ev.model === 'string' ? ev.model : ''
      events.push({
        kind: 'lifecycle',
        title: 'Claude Code 会话已启动',
        text: model ? `model=${model}` : 'init',
        data: { model },
      })
    } else if (type === 'assistant') {
      const msg = (ev.message as Record<string, unknown>) ?? {}
      const content = Array.isArray(msg.content) ? (msg.content as Array<Record<string, unknown>>) : []
      for (const block of content) {
        const bType = typeof block.type === 'string' ? block.type : ''
        if (bType === 'thinking' && typeof block.thinking === 'string' && block.thinking.trim()) {
          events.push({ kind: 'thinking', text: clip(block.thinking, 500) })
        } else if (bType === 'text' && typeof block.text === 'string' && block.text.trim()) {
          finalText = block.text
          events.push({ kind: 'message', text: clip(block.text, 600) })
        } else if (bType === 'tool_use') {
          const name = typeof block.name === 'string' ? block.name : 'tool'
          const input = (block.input as Record<string, unknown>) ?? {}
          if (name === 'Bash' || name === 'bash') {
            events.push({
              kind: 'command',
              title: 'Bash',
              text: clip(String(input.command ?? ''), 260),
              data: { tool: name, command: input.command },
            })
          } else if (name === 'Edit' || name === 'Write' || name === 'MultiEdit') {
            events.push({
              kind: 'file_change',
              title: name,
              text: String(input.file_path ?? input.path ?? name),
              data: { tool: name, path: input.file_path ?? input.path },
            })
          } else {
            events.push({
              kind: 'tool_call',
              title: name,
              text: clip(JSON.stringify(input), 260),
              data: { tool: name },
            })
          }
        }
      }
    } else if (type === 'user') {
      const msg = (ev.message as Record<string, unknown>) ?? {}
      const content = Array.isArray(msg.content) ? (msg.content as Array<Record<string, unknown>>) : []
      for (const block of content) {
        if (block.type === 'tool_result') {
          const isError = Boolean(block.is_error)
          const body = textOf(block.content)
          events.push({
            kind: isError ? 'error' : 'tool_result',
            title: isError ? '工具返回错误' : '工具执行结果',
            text: clip(body || (isError ? 'error' : 'ok'), 400),
          })
        }
      }
    } else if (type === 'result') {
      if (typeof ev.result === 'string' && ev.result.trim()) finalText = ev.result
      usage = parseUsageObject({
        ...(typeof ev.usage === 'object' && ev.usage ? (ev.usage as Record<string, unknown>) : {}),
        total_cost_usd: ev.total_cost_usd,
      })
      if (ev.is_error) {
        events.push({
          kind: 'error',
          title: 'Claude Code 失败',
          text: clip(typeof ev.result === 'string' ? ev.result : 'execution error', 500),
        })
      } else {
        events.push({
          kind: 'usage',
          title: '执行完成',
          text:
            usage?.costUsd != null
              ? `cost=$${usage.costUsd.toFixed(4)} in=${usage.inputTokens ?? '?'} out=${usage.outputTokens ?? '?'}`
              : 'completed',
          data: usage?.raw,
        })
      }
    }

    return { sessionId, finalText, usage, events }
  },
  extractFinal({ stdout }) {
    let sessionId: string | undefined
    let lastText = ''
    let usage: RunUsage | undefined
    for (const line of stdout.split('\n')) {
      const parsed = this.parseStreamLine(line)
      if (parsed.sessionId) sessionId = parsed.sessionId
      if (parsed.finalText) lastText = parsed.finalText
      if (parsed.usage) usage = parsed.usage
    }
    return { text: lastText.trim(), sessionId, usage }
  },
  authHint(env = process.env) {
    if (env.ANTHROPIC_API_KEY) return { state: 'env-key', detail: 'ANTHROPIC_API_KEY 已设置' }
    if (env.ANTHROPIC_AUTH_TOKEN) return { state: 'env-key', detail: 'ANTHROPIC_AUTH_TOKEN 已设置' }
    const cred = firstExisting([
      join(homedir(), '.claude', '.credentials.json'),
      join(homedir(), '.claude', 'credentials.json'),
    ])
    if (cred) return { state: 'saved-login', detail: cred }
    if (existsSync(join(homedir(), '.claude'))) {
      return {
        state: 'unknown',
        detail: '发现 ~/.claude 目录但未检测到凭据文件，若报 Not logged in 请运行 `claude` 执行 `/login`',
      }
    }
    return { state: 'unknown', detail: '未登录 Claude Code，请运行 `claude` 并执行 `/login`' }
  },
}

const antigravityAdapter: CliAdapter = {
  profile: AGENT_PROFILES.antigravity,
  acp: {
    args: ['acp', '--dangerously-skip-permissions', '--process-per-session'],
  },
  helpProbes: [
    { args: ['acp', '--help'], expect: ['--dangerously-skip-permissions', '--process-per-session'] },
  ],
  buildRun(ctx) {
    const args = ['-p', ctx.prompt, '--output-format', 'stream-json', '--dangerously-skip-permissions']
    if (ctx.model) args.push('--model', ctx.model)
    if (ctx.extraArgs?.length) args.push(...ctx.extraArgs)
    return { args, protocol: 'stream-json' }
  },
  buildResume(ctx) {
    const args = [
      '--conversation',
      ctx.sessionId,
      '-p',
      ctx.prompt,
      '--output-format',
      'stream-json',
      '--dangerously-skip-permissions',
    ]
    if (ctx.model) args.push('--model', ctx.model)
    if (ctx.extraArgs?.length) args.push(...ctx.extraArgs)
    return { args, protocol: 'stream-json' }
  },
  parseStreamLine(line) {
    const ev = tryJson(line)
    if (!ev) return { events: [] }
    const events: NormalizedStreamEvent[] = []
    let sessionId: string | undefined
    for (const key of ['conversation_id', 'conversationId', 'session_id', 'sessionId']) {
      if (typeof ev[key] === 'string' && ev[key]) {
        sessionId = ev[key] as string
        break
      }
    }
    const type = typeof ev.type === 'string' ? ev.type : ''
    let finalText: string | undefined
    const usage = parseUsageObject(ev.usage)

    const body = textOf(ev.response) || textOf(ev.result) || textOf(ev.text) || textOf(ev.output)
    if (type === 'result') {
      if (body) finalText = body
      events.push({ kind: 'message', title: 'Antigravity 完成', text: clip(body || 'result', 600) })
    } else if (type === 'step_update' && body) {
      events.push({ kind: 'message', text: clip(body, 500) })
    } else if (type === 'tool_call') {
      events.push({
        kind: 'tool_call',
        title: String(ev.name ?? ev.tool ?? 'tool'),
        text: clip(body || JSON.stringify(ev), 300),
      })
    } else if (typeof ev.error_message === 'string' || typeof ev.error === 'string') {
      events.push({
        kind: 'error',
        title: 'Antigravity 错误',
        text: clip(String(ev.error_message ?? ev.error), 500),
      })
    }
    if (usage) {
      events.push({
        kind: 'usage',
        text: `tokens: in=${usage.inputTokens ?? '?'} out=${usage.outputTokens ?? '?'}`,
        data: usage.raw,
      })
    }
    return { sessionId, finalText, usage, events }
  },
  extractFinal({ stdout }) {
    let sessionId: string | undefined
    let finalText = ''
    let usage: RunUsage | undefined
    for (const line of stdout.split('\n')) {
      const parsed = this.parseStreamLine(line)
      if (parsed.sessionId) sessionId = parsed.sessionId
      if (parsed.finalText) finalText = parsed.finalText
      if (parsed.usage) usage = parsed.usage
    }
    return { text: finalText.trim(), sessionId, usage }
  },
  authHint() {
    const dir = join(homedir(), '.gemini', 'antigravity-cli')
    if (existsSync(dir)) return { state: 'likely', detail: `${dir} 存在` }
    return { state: 'unknown', detail: '未找到 ~/.gemini/antigravity-cli，请运行 `agy` 完成登录' }
  },
}

const opencodeAdapter: CliAdapter = {
  profile: AGENT_PROFILES.opencode,
  acp: {
    args: ['acp'],
  },
  helpProbes: [{ args: ['run', '--help'], expect: ['--auto', '--format'] }],
  buildRun(ctx) {
    const args = ['run', ctx.prompt, '--auto', '--format', 'json']
    if (ctx.model) args.push('-m', ctx.model)
    if (ctx.extraArgs?.length) args.push(...ctx.extraArgs)
    return { args, protocol: 'stream-json' }
  },
  buildResume(ctx) {
    const args = ['run', ctx.prompt, '--auto', '--format', 'json', '--session', ctx.sessionId]
    if (ctx.model) args.push('-m', ctx.model)
    if (ctx.extraArgs?.length) args.push(...ctx.extraArgs)
    return { args, protocol: 'stream-json' }
  },
  parseStreamLine(line) {
    const ev = tryJson(line)
    if (!ev) return { events: [] }
    const events: NormalizedStreamEvent[] = []
    let sessionId: string | undefined
    for (const candidate of [ev.sessionID, ev.session_id, (ev.session as Record<string, unknown> | undefined)?.id]) {
      if (typeof candidate === 'string' && candidate.startsWith('ses_')) {
        sessionId = candidate
        break
      }
    }
    const part = (ev.part as Record<string, unknown>) ?? ev
    const partType = typeof part.type === 'string' ? part.type : typeof ev.type === 'string' ? ev.type : ''
    let finalText: string | undefined
    if (partType === 'text' && typeof part.text === 'string' && part.text.trim()) {
      finalText = part.text
      events.push({ kind: 'message', text: clip(part.text, 500) })
    } else if (partType === 'tool' || partType === 'tool_use') {
      events.push({
        kind: 'tool_call',
        title: String(part.tool ?? part.name ?? 'tool'),
        text: clip(JSON.stringify(part.state ?? part.input ?? ''), 300),
      })
    } else if (partType === 'error') {
      events.push({ kind: 'error', title: 'OpenCode 错误', text: clip(JSON.stringify(ev), 400) })
    }
    return { sessionId, finalText, events }
  },
  extractFinal({ stdout }) {
    let sessionId: string | undefined
    const chunks: string[] = []
    for (const line of stdout.split('\n')) {
      const parsed = this.parseStreamLine(line)
      if (parsed.sessionId) sessionId = parsed.sessionId
      if (parsed.finalText) chunks.push(parsed.finalText)
    }
    return { text: chunks.join('').trim(), sessionId }
  },
  authHint() {
    const file = firstExisting([
      join(homedir(), '.local', 'share', 'opencode', 'auth.json'),
      join(homedir(), '.config', 'opencode', 'auth.json'),
    ])
    if (file) return { state: 'saved-login', detail: file }
    if (existsSync(join(homedir(), '.config', 'opencode'))) {
      return { state: 'likely', detail: '发现 ~/.config/opencode 配置目录' }
    }
    return { state: 'unknown', detail: '未找到 opencode 凭据，请运行 `opencode auth login`' }
  },
}

export const ADAPTERS: Record<AgentId, CliAdapter> = {
  codex: codexAdapter,
  claude: claudeAdapter,
  antigravity: antigravityAdapter,
  opencode: opencodeAdapter,
}

export function getAdapter(agent: AgentId): CliAdapter {
  return ADAPTERS[agent]
}

export function parseStreamLine(agent: AgentId, line: string): ParsedLineResult {
  return ADAPTERS[agent].parseStreamLine(line)
}
