/**
 * Minimal, strictly typed ACP (Agent Client Protocol) JSON-RPC 2.0 client over stdio.
 *
 * Lifecycle:
 *   initialize -> session/new (or session/load) -> [session/set_mode] -> session/prompt
 *
 * Failure contract:
 *   Only handshake failures (before session/prompt starts) set `handshake = true`
 *   so callers may safely fall back to exec mode without risking duplicate work.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import type { RunUsage, StreamEventKind } from '../types.ts'

const HANDSHAKE_TIMEOUT_MS = 30_000
const CONFIG_TIMEOUT_MS = 10_000
const EXIT_GRACE_MS = 2_000

export interface AcpStreamEvent {
  kind: StreamEventKind
  title?: string
  text: string
  data?: Record<string, unknown>
}

export interface AcpRunOptions {
  binPath: string
  args: string[]
  cwd: string
  env: NodeJS.ProcessEnv
  prompt: string
  resumeSessionId?: string
  mode?: string
  timeoutMs?: number
  onPid?: (pid: number) => void
  onSessionId?: (sessionId: string) => void
  onEvent?: (event: AcpStreamEvent) => void
}

export interface AcpRunResult {
  text: string
  sessionId: string | null
  stopReason: string | null
  usage?: RunUsage
}

export class AcpError extends Error {
  readonly handshake: boolean
  readonly partialText: string | null
  readonly sessionId: string | null

  constructor(
    message: string,
    opts: { handshake?: boolean; partialText?: string | null; sessionId?: string | null } = {},
  ) {
    super(message)
    this.name = 'AcpError'
    this.handshake = Boolean(opts.handshake)
    this.partialText = opts.partialText ?? null
    this.sessionId = opts.sessionId ?? null
  }
}

interface PendingRequest {
  method: string
  handshake: boolean
  resolve: (value: Record<string, unknown>) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout> | null
}

function textOf(content: unknown): string {
  if (content == null) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content)) return content.map(textOf).filter(Boolean).join('')
  if (typeof content === 'object') {
    const obj = content as Record<string, unknown>
    if (typeof obj.text === 'string') return obj.text
    if (typeof obj.content === 'string') return obj.content
  }
  return String(content)
}

function normalizeUsage(raw: unknown): RunUsage | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const obj = raw as Record<string, unknown>
  const inputTokens =
    typeof obj.inputTokens === 'number'
      ? obj.inputTokens
      : typeof obj.input_tokens === 'number'
        ? obj.input_tokens
        : typeof obj.promptTokens === 'number'
          ? obj.promptTokens
          : typeof obj.used === 'number'
            ? obj.used
            : undefined
  const outputTokens =
    typeof obj.outputTokens === 'number'
      ? obj.outputTokens
      : typeof obj.output_tokens === 'number'
        ? obj.output_tokens
        : typeof obj.completionTokens === 'number'
          ? obj.completionTokens
          : undefined
  const cachedInputTokens =
    typeof obj.cachedInputTokens === 'number'
      ? obj.cachedInputTokens
      : typeof obj.cached_input_tokens === 'number'
        ? obj.cached_input_tokens
        : undefined
  const costUsd =
    typeof obj.costUsd === 'number'
      ? obj.costUsd
      : typeof obj.cost_usd === 'number'
        ? obj.cost_usd
        : undefined
  if (inputTokens === undefined && outputTokens === undefined && costUsd === undefined) {
    return undefined
  }
  return { inputTokens, outputTokens, cachedInputTokens, costUsd, raw: obj }
}

export class AcpClient {
  private child: ChildProcess | null = null
  private pid: number | null = null
  private sessionId: string | null = null
  private answer = ''
  private usage: RunUsage | undefined
  private loading = false
  private promptStarted = false
  private stdoutBuffer = ''
  private stderrBuffer = ''
  private messageBuffer = ''
  private thoughtBuffer = ''
  private nextId = 0
  private pending = new Map<number, PendingRequest>()
  private exited: { code: number | null; signal: NodeJS.Signals | null } | null = null
  private canceled = false

  private readonly config: {
    binPath: string
    args: string[]
    cwd: string
    env: NodeJS.ProcessEnv
    onPid?: (pid: number) => void
    onSessionId?: (sessionId: string) => void
    onEvent?: (event: AcpStreamEvent) => void
  }

  constructor(config: {
    binPath: string
    args: string[]
    cwd: string
    env: NodeJS.ProcessEnv
    onPid?: (pid: number) => void
    onSessionId?: (sessionId: string) => void
    onEvent?: (event: AcpStreamEvent) => void
  }) {
    this.config = config
  }

  get currentPid(): number | null {
    return this.pid
  }

  get currentSessionId(): string | null {
    return this.sessionId
  }

  get latestUsage(): RunUsage | undefined {
    return this.usage
  }

  start(): this {
    try {
      this.child = spawn(this.config.binPath, this.config.args, {
        cwd: this.config.cwd,
        env: this.config.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        detached: true,
      })
    } catch (error) {
      throw new AcpError(
        `failed to start ${this.config.binPath}: ${error instanceof Error ? error.message : String(error)}`,
        { handshake: true },
      )
    }

    this.pid = this.child.pid ?? null
    if (this.pid) this.config.onPid?.(this.pid)

    this.child.on('error', (error) => {
      this.failAll(
        new AcpError(`failed to start ${this.config.binPath}: ${error.message}`, {
          handshake: !this.promptStarted,
          partialText: this.answer || null,
          sessionId: this.sessionId,
        }),
      )
    })

    this.child.on('exit', (code, signal) => {
      this.flushTextBuffers()
      this.exited = { code, signal }
      this.failAll(
        new AcpError(
          `ACP server exited${code != null ? ` with code ${code}` : ''}${signal ? ` (signal ${signal})` : ''}`,
          {
            handshake: !this.promptStarted,
            partialText: this.answer || null,
            sessionId: this.sessionId,
          },
        ),
      )
    })

    this.child.stdin?.on('error', (error) => {
      this.failAll(
        new AcpError(`ACP stdin error: ${error.message}`, {
          handshake: !this.promptStarted,
          partialText: this.answer || null,
          sessionId: this.sessionId,
        }),
      )
    })
    this.child.stdout?.on('data', (chunk: Buffer) => this.onStdout(chunk.toString('utf8')))
    this.child.stderr?.on('data', (chunk: Buffer) => this.onStderr(chunk.toString('utf8')))
    return this
  }

  async initialize(): Promise<Record<string, unknown>> {
    return this.request(
      'initialize',
      {
        protocolVersion: 1,
        clientInfo: { name: 'dsh-orca', version: '0.1.0' },
        clientCapabilities: {},
      },
      { timeoutMs: HANDSHAKE_TIMEOUT_MS, handshake: true },
    )
  }

  async openSession(cwd: string, resumeSessionId?: string): Promise<string> {
    if (resumeSessionId) {
      this.loading = true
      try {
        const res = await this.request(
          'session/load',
          { sessionId: resumeSessionId, cwd, mcpServers: [] },
          { timeoutMs: HANDSHAKE_TIMEOUT_MS, handshake: true },
        )
        const id = typeof res.sessionId === 'string' && res.sessionId ? res.sessionId : resumeSessionId
        this.sessionId = id
        this.config.onSessionId?.(id)
        return id
      } finally {
        this.loading = false
      }
    }

    const res = await this.request(
      'session/new',
      { cwd, mcpServers: [] },
      { timeoutMs: HANDSHAKE_TIMEOUT_MS, handshake: true },
    )
    const id = typeof res.sessionId === 'string' ? res.sessionId : ''
    if (!id) {
      throw new AcpError('ACP session/new returned no sessionId', { handshake: true })
    }
    this.sessionId = id
    this.config.onSessionId?.(id)
    return id
  }

  async setMode(modeId: string): Promise<void> {
    if (!this.sessionId) return
    try {
      await this.request(
        'session/set_mode',
        { sessionId: this.sessionId, modeId },
        { timeoutMs: CONFIG_TIMEOUT_MS, handshake: false },
      )
    } catch {
      // Optional capability; ignore if unsupported by the vendor server.
    }
  }

  async prompt(text: string, timeoutMs = 600_000): Promise<AcpRunResult> {
    if (!this.sessionId) {
      throw new AcpError('ACP session not initialized before prompt', { handshake: true })
    }
    this.promptStarted = true
    const res = await this.request(
      'session/prompt',
      {
        sessionId: this.sessionId,
        prompt: [{ type: 'text', text }],
      },
      { timeoutMs, handshake: false },
    )
    this.flushTextBuffers()
    const stopReason = typeof res.stopReason === 'string' ? res.stopReason : null
    if (res.usage) this.usage = normalizeUsage(res.usage) ?? this.usage
    const finalText = this.answer.trim() || textOf(res.output ?? res.text ?? res.result).trim()
    return {
      text: finalText,
      sessionId: this.sessionId,
      stopReason,
      usage: this.usage,
    }
  }

  cancel(): void {
    if (this.canceled) return
    this.canceled = true
    if (this.sessionId) {
      this.send({
        jsonrpc: '2.0',
        method: 'session/cancel',
        params: { sessionId: this.sessionId },
      })
    }
    this.kill('SIGTERM')
    const killer = setTimeout(() => this.kill('SIGKILL'), EXIT_GRACE_MS)
    killer.unref?.()
  }

  close(): void {
    this.flushTextBuffers()
    try {
      this.child?.stdin?.end()
    } catch {
      // ignore
    }
    if (!this.exited) {
      this.kill('SIGTERM')
      const killer = setTimeout(() => {
        if (!this.exited) this.kill('SIGKILL')
      }, EXIT_GRACE_MS)
      killer.unref?.()
    }
  }

  kill(signal: NodeJS.Signals = 'SIGTERM'): void {
    if (!this.pid) return
    try {
      process.kill(-this.pid, signal)
    } catch {
      try {
        this.child?.kill(signal)
      } catch {
        // already exited
      }
    }
  }

  private emit(event: AcpStreamEvent): void {
    this.config.onEvent?.(event)
  }

  private flushTextBuffers(): void {
    if (this.thoughtBuffer.trim()) {
      this.emit({ kind: 'thinking', text: this.thoughtBuffer.trim() })
      this.thoughtBuffer = ''
    }
    if (this.messageBuffer.trim()) {
      this.emit({ kind: 'message', text: this.messageBuffer.trim() })
      this.messageBuffer = ''
    }
  }

  private onStderr(chunk: string): void {
    this.stderrBuffer += chunk
    let idx: number
    while ((idx = this.stderrBuffer.indexOf('\n')) >= 0) {
      const line = this.stderrBuffer.slice(0, idx).trim()
      this.stderrBuffer = this.stderrBuffer.slice(idx + 1)
      if (line) this.emit({ kind: 'stderr', text: line.slice(0, 1000) })
    }
  }

  private onStdout(chunk: string): void {
    this.stdoutBuffer += chunk
    let idx: number
    while ((idx = this.stdoutBuffer.indexOf('\n')) >= 0) {
      const line = this.stdoutBuffer.slice(0, idx).trim()
      this.stdoutBuffer = this.stdoutBuffer.slice(idx + 1)
      if (!line) continue
      let message: Record<string, unknown>
      try {
        message = JSON.parse(line) as Record<string, unknown>
      } catch {
        this.emit({ kind: 'lifecycle', text: line.slice(0, 400) })
        continue
      }
      this.onMessage(message)
    }
  }

  private onMessage(message: Record<string, unknown>): void {
    if (typeof message.id === 'number' && message.method === undefined) {
      const waiter = this.pending.get(message.id)
      if (!waiter) return
      this.pending.delete(message.id)
      if (waiter.timer) clearTimeout(waiter.timer)
      if (message.error) {
        const err = message.error as Record<string, unknown>
        waiter.reject(
          new AcpError(`${waiter.method} failed: ${String(err.message ?? JSON.stringify(err))}`, {
            handshake: waiter.handshake,
            partialText: this.answer || null,
            sessionId: this.sessionId,
          }),
        )
      } else {
        waiter.resolve((message.result as Record<string, unknown>) ?? {})
      }
      return
    }

    if (message.id !== undefined && typeof message.method === 'string') {
      this.onServerRequest(message)
      return
    }

    if (message.method === 'session/update') {
      this.onSessionUpdate((message.params as Record<string, unknown>) ?? {})
    }
  }

  private onServerRequest(message: Record<string, unknown>): void {
    const id = message.id
    const method = String(message.method)
    const params = (message.params as Record<string, unknown>) ?? {}

    if (method === 'session/request_permission') {
      const options = Array.isArray(params.options)
        ? (params.options as Array<Record<string, unknown>>)
        : []
      const pick =
        options.find((o) => o.kind === 'allow_always') ??
        options.find((o) => o.kind === 'allow_once') ??
        options.find((o) => String(o.kind ?? '').startsWith('allow')) ??
        options[0]

      if (!pick || typeof pick.optionId !== 'string') {
        this.send({
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'no permission options offered' },
        })
        return
      }

      const toolCall = params.toolCall as Record<string, unknown> | undefined
      const title = typeof toolCall?.title === 'string' ? toolCall.title : '自动批准工具权限'
      this.emit({
        kind: 'lifecycle',
        title: '权限已自动放行',
        text: `${title} (${pick.optionId})`,
        data: { optionId: pick.optionId },
      })
      this.send({
        jsonrpc: '2.0',
        id,
        result: { outcome: { outcome: 'selected', optionId: pick.optionId } },
      })
      return
    }

    this.send({
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `client does not support ${method}` },
    })
  }

  private onSessionUpdate(params: Record<string, unknown>): void {
    const update = (params.update as Record<string, unknown>) ?? {}
    const kind = typeof update.sessionUpdate === 'string' ? update.sessionUpdate : 'unknown'
    const mine = !params.sessionId || params.sessionId === this.sessionId

    if (kind === 'agent_message_chunk') {
      if (this.loading) return
      const piece = textOf(update.content)
      if (!piece) return
      if (mine) this.answer += piece
      this.messageBuffer += piece
      if (this.messageBuffer.includes('\n') || this.messageBuffer.length >= 160) {
        const text = this.messageBuffer.trim()
        this.messageBuffer = ''
        if (text) this.emit({ kind: 'message', text })
      }
      return
    }

    if (kind === 'agent_thought_chunk') {
      if (this.loading) return
      const piece = textOf(update.content)
      if (!piece) return
      this.thoughtBuffer += piece
      if (this.thoughtBuffer.includes('\n') || this.thoughtBuffer.length >= 160) {
        const text = this.thoughtBuffer.trim()
        this.thoughtBuffer = ''
        if (text) this.emit({ kind: 'thinking', text })
      }
      return
    }

    this.flushTextBuffers()

    if (kind === 'tool_call') {
      const title = typeof update.title === 'string' ? update.title : String(update.kind ?? 'tool')
      const status = typeof update.status === 'string' ? update.status : 'running'
      const mappedKind: StreamEventKind =
        update.kind === 'execute'
          ? 'command'
          : update.kind === 'edit' || update.kind === 'write'
            ? 'file_change'
            : 'tool_call'
      this.emit({
        kind: mappedKind,
        title,
        text: `${title} [${status}]`,
        data: { status, kind: update.kind, nested: mine ? undefined : params.sessionId },
      })
      return
    }

    if (kind === 'tool_call_update') {
      const status = typeof update.status === 'string' ? update.status : 'updated'
      const title = typeof update.title === 'string' ? update.title : undefined
      const detail = textOf(update.content)
      this.emit({
        kind: 'tool_result',
        title,
        text: detail ? detail.slice(0, 500) : `${title ?? '工具调用'} [${status}]`,
        data: { status },
      })
      return
    }

    if (kind === 'plan') {
      const entries = Array.isArray(update.entries)
        ? (update.entries as Array<Record<string, unknown>>)
            .map((e) => String(e.title ?? e.content ?? ''))
            .filter(Boolean)
        : []
      if (entries.length) {
        this.emit({
          kind: 'plan',
          title: '子代理计划',
          text: entries.slice(0, 10).join(' → '),
          data: { entries: entries.slice(0, 12) },
        })
      }
      return
    }

    if (kind === 'usage_update' || update.usage) {
      const usage = normalizeUsage(update.usage ?? update)
      if (usage) {
        this.usage = usage
        const parts: string[] = []
        if (usage.inputTokens !== undefined) parts.push(`in=${usage.inputTokens}`)
        if (usage.outputTokens !== undefined) parts.push(`out=${usage.outputTokens}`)
        if (usage.costUsd !== undefined) parts.push(`cost=$${usage.costUsd.toFixed(4)}`)
        this.emit({
          kind: 'usage',
          text: parts.length ? `tokens: ${parts.join(' ')}` : 'usage updated',
          data: usage.raw,
        })
      }
    }
  }

  private send(payload: Record<string, unknown>): void {
    try {
      this.child?.stdin?.write(`${JSON.stringify(payload)}\n`)
    } catch {
      // Exit handler settles pending calls.
    }
  }

  private request(
    method: string,
    params: Record<string, unknown>,
    opts: { timeoutMs?: number; handshake?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    if (this.exited) {
      return Promise.reject(
        new AcpError(`ACP server already exited (code ${this.exited.code})`, {
          handshake: opts.handshake,
          sessionId: this.sessionId,
        }),
      )
    }
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timer =
        opts.timeoutMs && opts.timeoutMs > 0
          ? setTimeout(() => {
              this.pending.delete(id)
              reject(
                new AcpError(`${method} timed out after ${opts.timeoutMs} ms`, {
                  handshake: opts.handshake,
                  partialText: this.answer || null,
                  sessionId: this.sessionId,
                }),
              )
            }, opts.timeoutMs)
          : null
      timer?.unref?.()
      this.pending.set(id, {
        method,
        handshake: Boolean(opts.handshake),
        resolve,
        reject,
        timer,
      })
      this.send({ jsonrpc: '2.0', id, method, params })
    })
  }

  private failAll(error: Error): void {
    for (const waiter of this.pending.values()) {
      if (waiter.timer) clearTimeout(waiter.timer)
      waiter.reject(error)
    }
    this.pending.clear()
  }
}

export async function runAcpSession(
  opts: AcpRunOptions,
  onClient?: (client: AcpClient) => void,
): Promise<AcpRunResult> {
  const client = new AcpClient({
    binPath: opts.binPath,
    args: opts.args,
    cwd: opts.cwd,
    env: opts.env,
    onPid: opts.onPid,
    onSessionId: opts.onSessionId,
    onEvent: opts.onEvent,
  })
  onClient?.(client)
  client.start()
  try {
    await client.initialize()
    await client.openSession(opts.cwd, opts.resumeSessionId)
    if (opts.mode) await client.setMode(opts.mode)
    return await client.prompt(opts.prompt, opts.timeoutMs)
  } finally {
    client.close()
  }
}
