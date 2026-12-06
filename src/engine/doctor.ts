/**
 * Environment, macOS proxy, and 4-CLI health checker (Doctor).
 * Runs quickly without spending any LLM tokens.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ALL_AGENT_IDS, type AgentId, type AgentInfo, type DoctorCheckResult } from '../types.ts'
import { ADAPTERS } from './adapters.ts'
import { buildChildEnv, resolveBinary, resolveLoginPath, resolveProxy } from './env.ts'

const execFileAsync = promisify(execFile)

async function runQuick(
  binPath: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs = 5_000,
): Promise<{ ok: boolean; output: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(binPath, args, {
      env,
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
    })
    return { ok: true, output: `${stdout}\n${stderr}`.trim() }
  } catch (error) {
    const err = error as { stdout?: string; stderr?: string; message?: string }
    const combined = [err.stdout, err.stderr, err.message].filter(Boolean).join('\n').trim()
    return { ok: false, output: combined }
  }
}

export async function inspectAgent(
  id: AgentId,
  enabled: boolean,
  childEnv: NodeJS.ProcessEnv,
  opts: { probeVersion?: boolean; probeHelp?: boolean } = {},
): Promise<AgentInfo & { helpOk: boolean; helpDetail?: string }> {
  const adapter = ADAPTERS[id]
  const binPath = resolveBinary(adapter.profile.bin, childEnv.PATH)
  const installed = Boolean(binPath)
  const auth = adapter.authHint(childEnv)

  let version: string | null = null
  let helpOk = false
  let helpDetail: string | undefined

  if (binPath && opts.probeVersion) {
    const ver = await runQuick(binPath, ['--version'], childEnv, 4_000)
    const firstLine = ver.output.split('\n').map((l) => l.trim()).find(Boolean)
    if (firstLine) version = firstLine.slice(0, 120)
  }

  if (binPath && opts.probeHelp) {
    const missing: string[] = []
    for (const probe of adapter.helpProbes) {
      const res = await runQuick(binPath, probe.args, childEnv, 5_000)
      for (const token of probe.expect) {
        if (!res.output.includes(token)) {
          missing.push(`${probe.args.join(' ')} missing ${token}`)
        }
      }
    }
    helpOk = missing.length === 0
    helpDetail = helpOk ? '全部关键参数已验证' : missing.join('; ')
  }

  return {
    ...adapter.profile,
    enabled,
    installed,
    binPath,
    version,
    auth,
    helpOk,
    helpDetail,
  }
}

export async function listAllAgents(
  prefs: Record<AgentId, boolean>,
  probeVersion = false,
): Promise<AgentInfo[]> {
  const proxy = await resolveProxy({ verify: false })
  const childEnv = buildChildEnv(process.env, proxy)
  const results = await Promise.all(
    ALL_AGENT_IDS.map((id) => inspectAgent(id, prefs[id] ?? true, childEnv, { probeVersion })),
  )
  return results.map(({ helpOk: _h, helpDetail: _d, ...info }) => info)
}

export async function runDoctor(
  prefs: Record<AgentId, boolean> = {
    codex: true,
    claude: true,
    antigravity: true,
    opencode: true,
  },
): Promise<DoctorCheckResult> {
  const loginPath = resolveLoginPath()
  const proxy = await resolveProxy({ verify: true })
  const childEnv = buildChildEnv(process.env, proxy)
  const agents = await Promise.all(
    ALL_AGENT_IDS.map((id) =>
      inspectAgent(id, prefs[id] ?? true, childEnv, { probeVersion: true, probeHelp: true }),
    ),
  )

  return {
    checkedAt: new Date().toISOString(),
    nodeVersion: process.version,
    pathEntries: loginPath.split(':').filter(Boolean).length,
    proxy,
    agents,
  }
}
