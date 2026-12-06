import { execFile, execFileSync } from 'node:child_process'
import { accessSync, constants, statSync } from 'node:fs'
import { createConnection, isIP } from 'node:net'
import { homedir, userInfo } from 'node:os'
import { delimiter, isAbsolute, join, resolve } from 'node:path'
import type { ProxyInfo } from '../types.ts'

const PROXY_KEYS = [
  'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy',
  'ALL_PROXY', 'all_proxy', 'SOCKS_PROXY', 'socks_proxy',
] as const
const BYPASS_HOSTS = 'localhost,127.0.0.1,::1,0.0.0.0,*.local,[::1]'
const LOCAL_PORTS = [1087, 7890, 7891, 1080, 10808, 10809, 6152, 8118, 8888]
const SOCKS_PORTS = new Set([7891, 1080, 10808])
const PROXY_COMMAND = /(?:^|[.\s/_-])(?:clashx?|mihomo|surge|shadowrocket|v2ray[a-z]*|xray|sing-box|privoxy|quickq|shadowsocks|ss-local|loon|stash|trojan|hysteria)(?=$|[.\s/_-])/i
const DEFAULT_PORTS: Readonly<Record<string, number>> = {
  'http:': 80,
  'https:': 443,
  'socks:': 1080,
  'socks4:': 1080,
  'socks4a:': 1080,
  'socks5:': 1080,
  'socks5h:': 1080,
}

interface ProxyEndpoint {
  address: string
  host: string
  port: number
  socks: boolean
}

interface ProxyRoutes {
  https?: ProxyEndpoint
  http?: ProxyEndpoint
  all?: ProxyEndpoint
  socks?: ProxyEndpoint
}

interface ScutilProxy {
  http: string | null
  https: string | null
  socks: string | null
  exceptions: string[]
}

interface ResolveProxyOptions {
  /** Use only supplied proxy settings, without probing the network or inspecting the host. */
  verify?: boolean
  scutilText?: string
}

type Probe = (endpoint: ProxyEndpoint) => Promise<boolean>

let loginPath: string | undefined

function mergePaths(...paths: Array<string | undefined>): string {
  return [...new Set(paths.flatMap(path => path?.split(delimiter) ?? []).filter(Boolean))].join(delimiter)
}

function readLoginPath(): string {
  if (process.platform !== 'darwin' && process.platform !== 'linux') return ''
  const fallback = process.platform === 'darwin' ? '/bin/zsh' : '/bin/sh'
  let shell = process.env.SHELL
  if (!shell) {
    try {
      shell = userInfo().shell ?? undefined
    } catch {
      // An unmapped user ID has no configured login shell.
    }
  }
  // Interactive profile files often provide the PATH entries for Node version managers.
  for (const candidate of new Set([shell || fallback, fallback])) {
    try {
      const output = execFileSync(candidate, ['-l', '-i', '-c', 'printf "\\n__DSH_ORCA_PATH__%s\\n" "$PATH"'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        timeout: 1500,
      })
      const path = output.match(/^__DSH_ORCA_PATH__(.*)$/m)?.[1]
      if (path) return path
    } catch {
      // Login profiles can fail in a GUI session. The other PATH entries still apply.
    }
  }
  return ''
}

export function resolveLoginPath(): string {
  loginPath ??= readLoginPath()
  const home = homedir()
  return mergePaths(
    process.env.PATH,
    loginPath,
    [join(home, '.local', 'bin'), join(home, '.opencode', 'bin')].join(delimiter),
    ['/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(delimiter),
  )
}

export function resolveBinary(bin: string, extraPath?: string | readonly string[]): string | null {
  if (!bin) return null
  const candidates = isAbsolute(bin) || bin.includes('/')
    ? [resolve(bin)]
    : mergePaths(typeof extraPath === 'string' ? extraPath : extraPath?.join(delimiter), resolveLoginPath())
      .split(delimiter)
      .map(dir => resolve(dir, bin))

  for (const candidate of candidates) {
    try {
      accessSync(candidate, constants.X_OK)
      if (statSync(candidate).isFile()) return candidate
    } catch {
      // Continue through PATH when the current entry is missing or inaccessible.
    }
  }
  return null
}

function hostPort(host: string, port: string | number): string {
  return `${isIP(host) === 6 ? `[${host}]` : host}:${port}`
}

function parseEndpoint(value: string | null | undefined, scheme = 'http'): ProxyEndpoint | undefined {
  if (!value?.trim()) return undefined
  const input = value.trim()
  const address = /^[a-z][a-z\d+.-]*:\/\//i.test(input)
    ? input.replace(/^[^:]+/, protocol => protocol.toLowerCase())
    : `${scheme}://${input}`
  try {
    const url = new URL(address)
    const defaultPort = DEFAULT_PORTS[url.protocol]
    if (!defaultPort || !url.hostname) return undefined
    const port = url.port ? Number(url.port) : defaultPort
    if (port < 1) return undefined
    return { address, host: url.hostname.replace(/^\[|\]$/g, ''), port, socks: url.protocol.startsWith('socks') }
  } catch {
    return undefined
  }
}

export function parseScutilProxy(text: string): ScutilProxy {
  const fields = new Map<string, string>()
  const exceptions: string[] = []
  let depth = 0
  let inExceptions = false

  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (line === '}') {
      depth = Math.max(0, depth - 1)
      if (depth === 0) inExceptions = false
      continue
    }
    const separator = line.indexOf(':')
    if (separator === -1) continue

    const key = line.slice(0, separator).trim()
    const value = line.slice(separator + 1).trim()
    if (depth === 0) fields.set(key, value)
    if (inExceptions && depth === 1 && /^\d+$/.test(key) && value) exceptions.push(value)
    if (value.endsWith('{')) {
      if (depth === 0 && key === 'ExceptionsList') inExceptions = true
      depth++
    }
  }

  function proxyFor(prefix: 'HTTP' | 'HTTPS' | 'SOCKS', scheme: string): string | null {
    const host = fields.get(`${prefix}Proxy`)
    const port = fields.get(`${prefix}Port`)
    if (fields.get(`${prefix}Enable`) !== '1' || !host || !port || !/^\d+$/.test(port)) return null
    return parseEndpoint(hostPort(host, port), scheme)?.address ?? null
  }

  return {
    http: proxyFor('HTTP', 'http'),
    // The macOS HTTPS setting describes request URLs. The proxy itself speaks HTTP.
    https: proxyFor('HTTPS', 'http'),
    socks: proxyFor('SOCKS', 'socks5'),
    exceptions,
  }
}

function portIsOpen(host: string, port: number, timeoutMs = 350): Promise<boolean> {
  return new Promise(resolveProbe => {
    const socket = createConnection({ host, port })
    const timer = setTimeout(() => finish(false), timeoutMs)

    function finish(alive: boolean) {
      clearTimeout(timer)
      socket.destroy()
      resolveProbe(alive)
    }

    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

function acceptsSocks5(endpoint: ProxyEndpoint): Promise<boolean> {
  return new Promise(resolveProbe => {
    const socket = createConnection({ host: endpoint.host, port: endpoint.port })
    const timer = setTimeout(() => finish(false), 350)

    function finish(socks: boolean) {
      clearTimeout(timer)
      socket.destroy()
      resolveProbe(socks)
    }

    // The greeting requests no authentication and never opens a connection through the proxy.
    socket.once('connect', () => socket.write(Buffer.from([5, 1, 0])))
    socket.once('data', (reply: Buffer) => finish(reply[0] === 5))
    socket.once('end', () => finish(false))
    socket.once('error', () => finish(false))
  })
}

function runCommand(file: string, args: string[]): Promise<string> {
  return new Promise(resolveCommand => {
    execFile(file, args, { encoding: 'utf8', timeout: 1000 }, (error, stdout) => {
      resolveCommand(error ? '' : stdout.trim())
    })
  })
}

async function firstReachable(
  values: ReadonlyArray<string | null | undefined>,
  probe: Probe,
  scheme = 'http',
): Promise<ProxyEndpoint | undefined> {
  for (const value of values) {
    const endpoint = parseEndpoint(value, scheme)
    if (endpoint && await probe(endpoint)) return endpoint
  }
  return undefined
}

async function environmentRoutes(env: NodeJS.ProcessEnv, probe: Probe): Promise<ProxyRoutes> {
  const [https, http, all, socks] = await Promise.all([
    firstReachable([env.HTTPS_PROXY, env.https_proxy], probe),
    firstReachable([env.HTTP_PROXY, env.http_proxy], probe),
    firstReachable([env.ALL_PROXY, env.all_proxy], probe),
    firstReachable([env.SOCKS_PROXY, env.socks_proxy], probe, 'socks5'),
  ])
  return { https, http, all, socks }
}

function listeningProxyPorts(text: string): number[] {
  const ports = new Set<number>()
  let proxyProcess = false
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) proxyProcess = false
    if (line.startsWith('c')) proxyProcess = PROXY_COMMAND.test(line.slice(1))
    if (proxyProcess && line.startsWith('n')) {
      const port = Number(line.match(/:(\d+)$/)?.[1])
      if (port > 0 && port <= 65535) ports.add(port)
    }
  }
  return [...ports]
}

async function sniffPorts(ports: readonly number[], probe: Probe): Promise<ProxyEndpoint | undefined> {
  const candidates = ports.flatMap(port => ['127.0.0.1', '::1'].map(host => {
    const scheme = SOCKS_PORTS.has(port) ? 'socks5' : 'http'
    return `${scheme}://${hostPort(host, port)}`
  }))
  const reachable = await Promise.all(candidates.map(value => firstReachable([value], probe)))
  return reachable.find(endpoint => endpoint !== undefined)
}

function bypassList(...values: Array<string | undefined>): string {
  const hosts = [BYPASS_HOSTS, ...values].flatMap(value => value?.split(',') ?? [])
  return [...new Set(hosts.map(host => host.trim()).filter(Boolean))].join(',')
}

function proxyEnv(http: string, https: string, all: string, noProxy: string): Record<string, string> {
  return {
    HTTP_PROXY: http,
    http_proxy: http,
    HTTPS_PROXY: https,
    https_proxy: https,
    ALL_PROXY: all,
    all_proxy: all,
    NO_PROXY: noProxy,
    no_proxy: noProxy,
    ...(all ? { NODE_USE_ENV_PROXY: '1' } : {}),
  }
}

function proxyInfo(source: string, routes: ProxyRoutes, noProxy: string, detail: string): ProxyInfo {
  const ordered = [routes.https, routes.http, routes.all, routes.socks]
  const url = ordered.find(endpoint => endpoint && !endpoint.socks)?.address ?? null
  const socks = [routes.socks, routes.all, ...ordered].find(endpoint => endpoint?.socks)?.address ?? null
  const http = routes.http?.address ?? url ?? socks ?? ''
  const https = routes.https?.address ?? url ?? socks ?? ''
  const all = routes.all?.address ?? socks ?? url ?? ''
  return { source, url, socks, alive: Boolean(all), detail, env: proxyEnv(http, https, all, noProxy) }
}

export async function resolveProxy(options: ResolveProxyOptions = {}): Promise<ProxyInfo> {
  const { verify = true, scutilText } = options
  const env = process.env
  let noProxy = bypassList(env.NO_PROXY, env.no_proxy)
  const override = env.DSH_ORCA_PROXY?.trim()

  if (override && /^(none|off|false|0)$/i.test(override)) {
    return proxyInfo('disabled', {}, noProxy, 'Proxy disabled by DSH_ORCA_PROXY')
  }

  const probes = new Map<string, Promise<boolean>>()
  function probe(endpoint: ProxyEndpoint): Promise<boolean> {
    if (!verify) return Promise.resolve(true)
    const key = hostPort(endpoint.host, endpoint.port)
    const pending = probes.get(key) ?? portIsOpen(endpoint.host, endpoint.port)
    probes.set(key, pending)
    return pending
  }

  const explicit = await firstReachable([override], probe)
  if (explicit) return proxyInfo('override', { all: explicit }, noProxy, 'Proxy from DSH_ORCA_PROXY')

  if (verify && process.platform === 'darwin') {
    const keys = [...PROXY_KEYS, 'NO_PROXY', 'no_proxy']
    const entries = await Promise.all(keys.map(async key => [key, await runCommand('/bin/launchctl', ['getenv', key])] as const))
    const launchEnv = Object.fromEntries(entries)
    noProxy = bypassList(noProxy, launchEnv.NO_PROXY, launchEnv.no_proxy)
    const result = proxyInfo('launchctl', await environmentRoutes(launchEnv, probe), noProxy, 'Proxy from launchctl')
    if (result.alive) return result
  }

  const envProxy = proxyInfo('env', await environmentRoutes(env, probe), noProxy, 'Proxy from process environment')
  if (envProxy.alive) return envProxy

  if (scutilText !== undefined || (verify && process.platform === 'darwin')) {
    const system = parseScutilProxy(scutilText ?? await runCommand('/usr/sbin/scutil', ['--proxy']))
    noProxy = bypassList(noProxy, ...system.exceptions)
    const [https, http, socks] = await Promise.all([
      firstReachable([system.https], probe),
      firstReachable([system.http], probe),
      firstReachable([system.socks], probe),
    ])
    const result = proxyInfo('scutil', { https, http, socks }, noProxy, 'Proxy from macOS network settings')
    if (result.alive) return result
  }

  if (verify) {
    const local = await sniffPorts(LOCAL_PORTS, probe)
    if (local) return proxyInfo('sniff', { all: local }, noProxy, 'Proxy from a common local port')

    const lsof = process.platform === 'darwin' ? '/usr/sbin/lsof' : resolveBinary('lsof')
    if (lsof) {
      const listeners = await runCommand(lsof, ['-nP', '-iTCP', '-sTCP:LISTEN', '-Fpcn', '+c', '0'])
      const discovered = await sniffPorts(listeningProxyPorts(listeners), probe)
      if (discovered) {
        const socks = discovered.socks || await acceptsSocks5(discovered)
        const address = socks ? `socks5://${hostPort(discovered.host, discovered.port)}` : discovered.address
        return proxyInfo('sniff', { all: { ...discovered, socks, address } }, noProxy, 'Proxy from a local proxy application')
      }
    }
  }

  return proxyInfo('none', {}, noProxy, verify ? 'No reachable proxy found' : 'No proxy configured')
}

export function buildChildEnv(
  baseEnv: NodeJS.ProcessEnv,
  proxy: ProxyInfo,
  extraEnv?: NodeJS.ProcessEnv,
): NodeJS.ProcessEnv {
  const env = { ...baseEnv, ...extraEnv }
  env.PATH = mergePaths(env.PATH, resolveLoginPath())
  const noProxy = bypassList(baseEnv.NO_PROXY, baseEnv.no_proxy, extraEnv?.NO_PROXY, extraEnv?.no_proxy,
    proxy.env.NO_PROXY, proxy.env.no_proxy)
  const http = proxy.alive ? proxy.env.HTTP_PROXY ?? proxy.url ?? proxy.socks ?? '' : ''
  const https = proxy.alive ? proxy.env.HTTPS_PROXY ?? proxy.url ?? proxy.socks ?? '' : ''
  const all = proxy.alive ? proxy.env.ALL_PROXY ?? proxy.socks ?? proxy.url ?? '' : ''
  delete env.NODE_USE_ENV_PROXY
  delete env.SOCKS_PROXY
  delete env.socks_proxy
  return { ...env, ...proxyEnv(http, https, all, noProxy) }
}
