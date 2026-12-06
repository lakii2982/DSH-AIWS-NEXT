import { describe, expect, it } from 'vitest'
import { ADAPTERS, parseStreamLine } from '../src/engine/adapters.ts'

describe('CLI Adapters', () => {
  it('builds codex run and resume commands with git-repo handling', () => {
    const run = ADAPTERS.codex.buildRun({
      prompt: 'fix bug',
      cwd: '/tmp/work',
      inGitRepo: false,
      resultFile: '/tmp/result.md',
      model: 'gpt-5',
    })
    expect(run.protocol).toBe('stream-json')
    expect(run.args).toContain('--skip-git-repo-check')
    expect(run.args).toContain('--json')
    expect(run.args).toContain('--sandbox')
    expect(run.args).toContain('danger-full-access')
    expect(run.args).toContain('approval_policy="never"')
    expect(run.args).toContain('--model')
    expect(run.args.at(-1)).toBe('fix bug')

    const resume = ADAPTERS.codex.buildResume({
      prompt: 'continue',
      cwd: '/tmp/work',
      inGitRepo: true,
      resultFile: '/tmp/result.md',
      sessionId: 'thr-123',
    })
    expect(resume.args.slice(0, 3)).toEqual(['exec', 'resume', 'thr-123'])
    expect(resume.args).not.toContain('--sandbox')
    expect(resume.args).not.toContain('--skip-git-repo-check')
  })

  it('parses codex JSONL events into normalized StreamEvents', () => {
    const lines = [
      JSON.stringify({ type: 'thread.started', thread_id: 'thr-9' }),
      JSON.stringify({ type: 'item.started', item: { type: 'command_execution', command: 'pnpm test', status: 'in_progress' } }),
      JSON.stringify({ type: 'item.completed', item: { type: 'file_change', changes: [{ kind: 'update', path: 'src/a.ts' }] } }),
      JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'All tests passed.' } }),
      JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 500, output_tokens: 80 } }),
    ]
    const allEvents = lines.flatMap((line) => parseStreamLine('codex', line).events)
    expect(allEvents.map((e) => e.kind)).toEqual(['lifecycle', 'command', 'file_change', 'message', 'usage'])

    const extracted = ADAPTERS.codex.extractFinal({ stdout: lines.join('\n') })
    expect(extracted.sessionId).toBe('thr-9')
    expect(extracted.text).toBe('All tests passed.')
    expect(extracted.usage?.inputTokens).toBe(500)
  })

  it('builds and parses Claude Code stream-json events', () => {
    const run = ADAPTERS.claude.buildRun({
      prompt: 'review code',
      cwd: '/tmp/work',
      inGitRepo: true,
      resultFile: '/tmp/result.md',
    })
    expect(run.args).toEqual([
      '-p',
      'review code',
      '--output-format',
      'stream-json',
      '--verbose',
      '--dangerously-skip-permissions',
    ])

    const lines = [
      JSON.stringify({ type: 'system', subtype: 'init', session_id: 'cl-1', model: 'claude-sonnet' }),
      JSON.stringify({
        type: 'assistant',
        session_id: 'cl-1',
        message: {
          content: [
            { type: 'thinking', thinking: 'Checking files...' },
            { type: 'tool_use', name: 'Bash', input: { command: 'ls -la' } },
            { type: 'tool_use', name: 'Edit', input: { file_path: 'src/app.ts' } },
          ],
        },
      }),
      JSON.stringify({
        type: 'user',
        message: { content: [{ type: 'tool_result', content: 'ok', is_error: false }] },
      }),
      JSON.stringify({
        type: 'result',
        session_id: 'cl-1',
        result: 'Review complete.',
        total_cost_usd: 0.0123,
        usage: { input_tokens: 900, output_tokens: 210 },
      }),
    ]
    const events = lines.flatMap((line) => parseStreamLine('claude', line).events)
    expect(events.map((e) => e.kind)).toEqual([
      'lifecycle',
      'thinking',
      'command',
      'file_change',
      'tool_result',
      'usage',
    ])

    const extracted = ADAPTERS.claude.extractFinal({ stdout: lines.join('\n') })
    expect(extracted.sessionId).toBe('cl-1')
    expect(extracted.text).toBe('Review complete.')
    expect(extracted.usage?.costUsd).toBeCloseTo(0.0123)
  })

  it('parses antigravity and opencode fallback JSON streams', () => {
    const agyOut = [
      JSON.stringify({ type: 'step_update', conversation_id: 'conv-7', text: 'Working...' }),
      JSON.stringify({ type: 'result', conversation_id: 'conv-7', response: 'Final AGY output', usage: { input_tokens: 10, output_tokens: 20 } }),
    ].join('\n')
    const agyRes = ADAPTERS.antigravity.extractFinal({ stdout: agyOut })
    expect(agyRes.sessionId).toBe('conv-7')
    expect(agyRes.text).toBe('Final AGY output')

    const ocOut = [
      JSON.stringify({ sessionID: 'ses_abc', part: { type: 'text', text: 'Hello ' } }),
      JSON.stringify({ sessionID: 'ses_abc', part: { type: 'text', text: 'OpenCode' } }),
    ].join('\n')
    const ocRes = ADAPTERS.opencode.extractFinal({ stdout: ocOut })
    expect(ocRes.sessionId).toBe('ses_abc')
    expect(ocRes.text).toBe('Hello OpenCode')
  })
})
