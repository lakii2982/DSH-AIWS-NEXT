import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AcpError, runAcpSession, type AcpStreamEvent } from '../src/engine/acp.ts'

const dirs: string[] = []

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-orca-acp-'))
  dirs.push(dir)
  return dir
}

afterEach(() => {
  while (dirs.length) {
    rmSync(dirs.pop()!, { recursive: true, force: true })
  }
})

describe('AcpClient / runAcpSession', () => {
  it('completes initialize -> session/new -> auto-permission -> session/update -> prompt result', async () => {
    const dir = makeTempDir()
    const serverScript = join(dir, 'fake-acp.mjs')
    writeFileSync(
      serverScript,
      `
import readline from 'node:readline';
const rl = readline.createInterface({ input: process.stdin });
let permApproved = false;
function send(msg) { process.stdout.write(JSON.stringify(msg) + '\\n'); }
rl.on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'acp-ses-42' } });
  } else if (msg.method === 'session/prompt') {
    process.stderr.write('server boot ok\\n');
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-ses-42', update: { sessionUpdate: 'plan', entries: [{ title: 'Step A' }, { title: 'Step B' }] } } });
    send({ jsonrpc: '2.0', id: 99, method: 'session/request_permission', params: { toolCall: { title: 'Run tests' }, options: [{ kind: 'allow_once', optionId: 'yes-1' }] } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-ses-42', update: { sessionUpdate: 'tool_call', title: 'Run tests', kind: 'execute', status: 'running' } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-ses-42', update: { sessionUpdate: 'agent_message_chunk', content: { text: 'Done: ' } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-ses-42', update: { sessionUpdate: 'agent_message_chunk', content: { text: 'all green\\n' } } } });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'acp-ses-42', update: { sessionUpdate: 'usage_update', usage: { input_tokens: 120, output_tokens: 45 } } } });
    setTimeout(() => {
      send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: permApproved ? 'end_turn' : 'refused' } });
    }, 30);
  } else if (msg.id === 99 && msg.result?.outcome?.optionId === 'yes-1') {
    permApproved = true;
  }
});
`,
    )

    const events: AcpStreamEvent[] = []
    let seenSessionId = ''
    const result = await runAcpSession({
      binPath: process.execPath,
      args: [serverScript],
      cwd: dir,
      env: process.env,
      prompt: 'say hello',
      onSessionId: (id) => {
        seenSessionId = id
      },
      onEvent: (ev) => events.push(ev),
    })

    expect(seenSessionId).toBe('acp-ses-42')
    expect(result.sessionId).toBe('acp-ses-42')
    expect(result.stopReason).toBe('end_turn')
    expect(result.text).toBe('Done: all green')
    expect(result.usage?.inputTokens).toBe(120)
    expect(result.usage?.outputTokens).toBe(45)
    expect(events.some((e) => e.kind === 'plan' && e.text.includes('Step A'))).toBe(true)
    expect(events.some((e) => e.kind === 'command' && e.title === 'Run tests')).toBe(true)
    expect(events.some((e) => e.kind === 'lifecycle' && e.title === '权限已自动放行')).toBe(true)
    expect(events.some((e) => e.kind === 'stderr' && e.text.includes('server boot ok'))).toBe(true)
  })

  it('marks handshake failure as eligible for fallback', async () => {
    const dir = makeTempDir()
    const badServer = join(dir, 'bad-acp.mjs')
    writeFileSync(badServer, `process.stderr.write('unsupported acp\\n'); process.exit(2);`)

    await expect(
      runAcpSession({
        binPath: process.execPath,
        args: [badServer],
        cwd: dir,
        env: process.env,
        prompt: 'hi',
      }),
    ).rejects.toSatisfy((error: unknown) => error instanceof AcpError && error.handshake === true)
  })
})
