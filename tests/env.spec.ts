import { EventEmitter, once } from 'node:events'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { runCommand, runLoginShell, connect } = vi.hoisted(() => ({
  runCommand: vi.fn<(file: string, args: string[], options: unknown, callback: (error: Error | null, stdout: string) => void) => void>(),
  runLoginShell: vi.fn(),
  connect: vi.fn<(options: { host: string; port: number }) => EventEmitter>(),
}))

vi.mock('node:child_process', () => ({ execFile: runCommand, execFileSync: runLoginShell }))
vi.mock('node:net', async importOriginal => ({
  ...await importOriginal<typeof import('node:net')>(),
  createConnection: connect,
}))

const platform = process.platform
const proxyKeys = [
  'DSH_ORCA_PROXY', 'HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy',
  'ALL_PROXY', 'all_proxy', 'SOCKS_PROXY', 'socks_proxy', 'NO_PROXY', 'no_proxy',
]
const bypassHosts = ['localhost', '127.0.0.1', '::1', '0.0.0.0', '*.local', '[::1]']
const commands = new Map<string, string>()
const liveEndpoints = new Set<string>()
const socksEndpoints = new Set<string>()
let env: typeof import('../src/engine/env.ts')

function usePlatform(value: NodeJS.Platform) {
  Object.defineProperty(process, 'platform', { value })
}

function mockSocket(result?: 'connect' | 'error', socks = false) {
  const socket = Object.assign(new EventEmitter(), {
    destroy: vi.fn(),
    write: vi.fn(() => queueMicrotask(() => socket.emit('data', socks ? Buffer.from([5, 0]) : Buffer.from('HTTP/1.1 400')))),
  })
  if (result) queueMicrotask(() => socket.emit(result, new Error('Connection refused')))
  return socket
}

beforeEach(async () => {
  vi.resetModules()
  usePlatform('darwin')
  for (const key of proxyKeys) vi.stubEnv(key, undefined)
  commands.clear()
  liveEndpoints.clear()
  socksEndpoints.clear()
  runCommand.mockReset().mockImplementation((file, args, _options, callback) => {
    callback(null, commands.get([file, ...args].join(' ')) ?? '')
  })
  runLoginShell.mockReset().mockReturnValue('')
  connect.mockReset().mockImplementation(({ host, port }) => {
    const endpoint = `${host}:${port}`
    return mockSocket(liveEndpoints.has(endpoint) ? 'connect' : 'error', socksEndpoints.has(endpoint))
  })
  env = await import('../src/engine/env.ts')
})

afterEach(() => {
  usePlatform(platform)
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('login PATH and executable lookup', () => {
  it.each(['darwin', 'linux'] as const)('reads and caches the %s login PATH and merges current entries each time', system => {
    usePlatform(system)
    vi.stubEnv('SHELL', '/path/to/shell')
    vi.stubEnv('HOME', '/orca-test-home')
    vi.stubEnv('PATH', '/process/bin:/shared/bin')
    runLoginShell.mockReturnValue('shell startup output\n__DSH_ORCA_PATH__/login/bin:/shared/bin\nmore startup output\n')

    const entries = env.resolveLoginPath().split(delimiter)
    expect(entries.slice(0, 3)).toEqual(['/process/bin', '/shared/bin', '/login/bin'])
    expect(entries).toEqual(expect.arrayContaining([
      '/orca-test-home/.local/bin', '/orca-test-home/.opencode/bin', '/opt/homebrew/bin', '/usr/local/bin',
    ]))
    expect(new Set(entries).size).toBe(entries.length)

    vi.stubEnv('PATH', '/changed/bin')
    expect(env.resolveLoginPath().split(delimiter).slice(0, 3)).toEqual(['/changed/bin', '/login/bin', '/shared/bin'])
    expect(runLoginShell).toHaveBeenCalledTimes(1)
    expect(runLoginShell).toHaveBeenCalledWith('/path/to/shell', ['-l', '-i', '-c', expect.any(String)], expect.objectContaining({
      timeout: expect.any(Number),
    }))
  })

  it('retains process and common paths after a login shell failure', () => {
    vi.stubEnv('SHELL', '/missing/shell')
    vi.stubEnv('PATH', '/desktop/bin')
    runLoginShell.mockImplementation(() => { throw new Error('Shell unavailable') })
    expect(env.resolveLoginPath().split(delimiter)).toEqual(expect.arrayContaining(['/desktop/bin', '/usr/local/bin']))
    expect(runLoginShell.mock.calls.map(([file]) => file)).toEqual(['/missing/shell', '/bin/zsh'])
    env.resolveLoginPath()
    expect(runLoginShell).toHaveBeenCalledTimes(2)
  })

  it('finds an executable with spaces in its directory and skips directories and non-executable files', () => {
    const root = mkdtempSync(join(tmpdir(), 'orca lookup-'))
    try {
      const bin = 'orca-test-cli'
      const directory = join(root, 'directory')
      const nonExecutable = join(root, 'non-executable')
      const executable = join(root, 'executable')
      mkdirSync(join(directory, bin), { recursive: true })
      mkdirSync(nonExecutable)
      mkdirSync(executable)
      writeFileSync(join(nonExecutable, bin), '')
      chmodSync(join(nonExecutable, bin), 0o644)
      const executablePath = join(executable, bin)
      writeFileSync(executablePath, '#!/bin/sh\n')
      chmodSync(executablePath, 0o755)

      expect(env.resolveBinary(bin, [directory, nonExecutable, executable])).toBe(executablePath)
      expect(env.resolveBinary(executablePath)).toBe(executablePath)
      expect(env.resolveBinary(join(nonExecutable, bin))).toBeNull()
      expect(env.resolveBinary(join(directory, bin))).toBeNull()
      expect(env.resolveBinary(join(root, 'missing'))).toBeNull()
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('macOS proxy settings', () => {
  it('parses enabled top-level proxies and exceptions, including an IPv6 address', () => {
    expect(env.parseScutilProxy(`
      <dictionary> {
        ExceptionsList : <array> {
          0 : *.internal
          1 : 192.168.0.0/16
        }
        HTTPEnable : 1
        HTTPProxy : gateway.local
        HTTPPort : 8080
        HTTPSEnable : 1
        HTTPSPort : 8181
        HTTPSProxy : ::1
        SOCKSEnable : 1
        SOCKSPort : 1080
        SOCKSProxy : 127.0.0.1
        __SCOPED__ : <dictionary> {
          en0 : <dictionary> {
            HTTPEnable : 0
            HTTPProxy : scoped.local
          }
        }
      }
    `)).toEqual({
      http: 'http://gateway.local:8080',
      https: 'http://[::1]:8181',
      socks: 'socks5://127.0.0.1:1080',
      exceptions: ['*.internal', '192.168.0.0/16'],
    })
  })

  it('ignores disabled, incomplete, and invalid proxy entries', () => {
    expect(env.parseScutilProxy(`
      HTTPEnable : 0
      HTTPProxy : 127.0.0.1
      HTTPPort : 8080
      HTTPSEnable : 1
      HTTPSProxy : 127.0.0.1
      SOCKSEnable : 1
      SOCKSProxy : 127.0.0.1
      SOCKSPort : 65536
    `)).toEqual({ http: null, https: null, socks: null, exceptions: [] })
  })
})

describe('proxy resolution', () => {
  it.each(['none', ' OFF ', 'false', '0'])('disables discovery with an explicit %s override', async override => {
    vi.stubEnv('DSH_ORCA_PROXY', override)
    vi.stubEnv('HTTPS_PROXY', 'http://proxy.invalid:8080')
    vi.stubEnv('NO_PROXY', 'my.internal')

    const proxy = await env.resolveProxy()
    expect(proxy).toMatchObject({ source: 'disabled', url: null, socks: null, alive: false })
    expect(proxy.env.NO_PROXY?.split(',')).toEqual([...bypassHosts, 'my.internal'])
    expect(runCommand).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
  })

  it('uses a reachable explicit override before launchctl or environment proxies', async () => {
    vi.stubEnv('DSH_ORCA_PROXY', 'primary.internal:8443')
    vi.stubEnv('HTTPS_PROXY', 'http://secondary.internal:8080')
    liveEndpoints.add('primary.internal:8443')
    const proxy = await env.resolveProxy()

    expect(proxy).toMatchObject({ source: 'override', url: 'http://primary.internal:8443', alive: true })
    expect(connect).toHaveBeenCalledExactlyOnceWith({ host: 'primary.internal', port: 8443 })
    expect(runCommand).not.toHaveBeenCalled()
  })

  it('normalizes the URL scheme without changing case-sensitive authentication', async () => {
    vi.stubEnv('DSH_ORCA_PROXY', 'HTTP://User:Secret@proxy.internal:8080')
    const proxy = await env.resolveProxy({ verify: false })
    expect(proxy.env.HTTP_PROXY).toBe('http://User:Secret@proxy.internal:8080')
  })

  it('times out an unresponsive override after 350 ms and destroys the socket', async () => {
    vi.useFakeTimers()
    const hanging = mockSocket()
    connect.mockImplementationOnce(() => hanging)
    vi.stubEnv('DSH_ORCA_PROXY', 'http://waiting.internal:8080')
    vi.stubEnv('HTTPS_PROXY', 'http://ready.internal:8080')
    liveEndpoints.add('ready.internal:8080')

    const pending = env.resolveProxy()
    await vi.advanceTimersByTimeAsync(349)
    expect(hanging.destroy).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(await pending).toMatchObject({ source: 'env', url: 'http://ready.internal:8080' })
    expect(hanging.destroy).toHaveBeenCalledTimes(1)
  })

  it('prefers a live launchctl proxy and merges the launch environment bypass lists', async () => {
    commands.set('/bin/launchctl getenv https_proxy', 'http://desktop.internal:1234')
    commands.set('/bin/launchctl getenv NO_PROXY', 'desktop.local')
    liveEndpoints.add('desktop.internal:1234')
    vi.stubEnv('HTTPS_PROXY', 'http://process.internal:1234')
    vi.stubEnv('no_proxy', 'process.local')

    const proxy = await env.resolveProxy()
    expect(proxy).toMatchObject({ source: 'launchctl', url: 'http://desktop.internal:1234', alive: true })
    expect(proxy.env.NO_PROXY?.split(',')).toEqual([...bypassHosts, 'process.local', 'desktop.local'])
    expect(connect).toHaveBeenCalledExactlyOnceWith({ host: 'desktop.internal', port: 1234 })
  })

  it('rejects dead launchctl and uppercase environment entries and probes a real loopback listener', async () => {
    const net = await vi.importActual<typeof import('node:net')>('node:net')
    const server = createServer(socket => socket.end())
    const closedServer = createServer()
    try {
      server.listen(0, '127.0.0.1')
      closedServer.listen(0, '127.0.0.1')
      await Promise.all([once(server, 'listening'), once(closedServer, 'listening')])
      const liveAddress = server.address()
      const deadAddress = closedServer.address()
      if (!liveAddress || typeof liveAddress === 'string' || !deadAddress || typeof deadAddress === 'string') {
        throw new Error('Expected TCP addresses in loopback test')
      }
      closedServer.close()
      await once(closedServer, 'close')

      connect.mockImplementation(options => net.createConnection(options))
      const deadProxy = `http://127.0.0.1:${deadAddress.port}`
      const liveProxy = `http://127.0.0.1:${liveAddress.port}`
      commands.set('/bin/launchctl getenv HTTPS_PROXY', deadProxy)
      vi.stubEnv('HTTPS_PROXY', deadProxy)
      vi.stubEnv('https_proxy', liveProxy)
      const proxy = await env.resolveProxy()

      expect(proxy).toMatchObject({ source: 'env', url: liveProxy, alive: true })
      expect(proxy.env).toMatchObject({ HTTPS_PROXY: liveProxy, https_proxy: liveProxy })
      expect(connect.mock.calls).toEqual([
        [{ host: '127.0.0.1', port: deadAddress.port }],
        [{ host: '127.0.0.1', port: liveAddress.port }],
      ])
    } finally {
      if (closedServer.listening) closedServer.close()
      if (server.listening) {
        server.close()
        await once(server, 'close')
      }
    }
  })

  it('uses only reachable scutil routes and keeps its exceptions for SOCKS-aware children', async () => {
    commands.set('/usr/sbin/scutil --proxy', `
      <dictionary> {
        HTTPSEnable : 1
        HTTPSProxy : 127.0.0.1
        HTTPSPort : 1234
        SOCKSEnable : 1
        SOCKSProxy : ::1
        SOCKSPort : 5678
        ExceptionsList : <array> {
          0 : *.internal
        }
      }
    `)
    vi.stubEnv('ALL_PROXY', 'http://dead.internal:8080')
    liveEndpoints.add('::1:5678')

    const proxy = await env.resolveProxy()
    expect(proxy).toMatchObject({
      source: 'scutil',
      url: null,
      socks: 'socks5://[::1]:5678',
      alive: true,
      env: {
        HTTP_PROXY: 'socks5://[::1]:5678', HTTPS_PROXY: 'socks5://[::1]:5678', ALL_PROXY: 'socks5://[::1]:5678',
        NODE_USE_ENV_PROXY: '1',
      },
    })
    expect(proxy.env.NO_PROXY?.split(',')).toEqual([...bypassHosts, '*.internal'])
    expect(connect).toHaveBeenCalledWith({ host: '127.0.0.1', port: 1234 })
    expect(connect).toHaveBeenCalledWith({ host: '::1', port: 5678 })
  })

  it('supports deterministic environment and scutil fixtures with verification disabled', async () => {
    const scutilText = 'HTTPEnable : 1\nHTTPProxy : system.internal\nHTTPPort : 1234'
    vi.stubEnv('http_proxy', 'http://env.internal:8080')
    vi.stubEnv('HTTPS_PROXY', 'http://user:secret@secure.internal:8443')
    const fromEnv = await env.resolveProxy({ verify: false, scutilText })
    expect(fromEnv).toMatchObject({
      source: 'env',
      env: { HTTP_PROXY: 'http://env.internal:8080', HTTPS_PROXY: 'http://user:secret@secure.internal:8443' },
    })
    expect(fromEnv.detail).not.toContain('secret')
    vi.stubEnv('http_proxy', undefined)
    vi.stubEnv('HTTPS_PROXY', undefined)
    expect(await env.resolveProxy({ verify: false, scutilText })).toMatchObject({
      source: 'scutil', url: 'http://system.internal:1234',
    })
    expect(runCommand).not.toHaveBeenCalled()
    expect(connect).not.toHaveBeenCalled()
  })

  it('sniffs known local proxy ports in order when configured addresses fail', async () => {
    usePlatform('linux')
    vi.stubEnv('HTTP_PROXY', 'http://dead.internal:8080')
    liveEndpoints.add('127.0.0.1:7890')
    liveEndpoints.add('127.0.0.1:8888')

    expect(await env.resolveProxy()).toMatchObject({ source: 'sniff', url: 'http://127.0.0.1:7890' })
    expect(runCommand).not.toHaveBeenCalled()
  })

  it('finds dynamic ports from local proxy processes and skips unrelated listeners', async () => {
    commands.set('/usr/sbin/lsof -nP -iTCP -sTCP:LISTEN -Fpcn +c 0', [
      'p110', 'cSomeServer', 'n127.0.0.1:1234',
      'p111', 'cQuickQ', 'n127.0.0.1:3456', 'n[::1]:4567',
    ].join('\n'))
    liveEndpoints.add('127.0.0.1:1234')
    liveEndpoints.add('::1:4567')
    socksEndpoints.add('::1:4567')

    expect(await env.resolveProxy()).toMatchObject({ source: 'sniff', socks: 'socks5://[::1]:4567' })
    expect(connect).not.toHaveBeenCalledWith({ host: '127.0.0.1', port: 1234 })
  })

  it('reports no active proxy when all tiers fail', async () => {
    vi.stubEnv('ALL_PROXY', 'http://dead.internal:8080')
    expect(await env.resolveProxy()).toMatchObject({
      source: 'none', url: null, socks: null, alive: false, env: { ALL_PROXY: '', all_proxy: '' },
    })
  })
})

describe('child environment', () => {
  it('merges PATH and bypass entries and exports all proxy variable pairs', async () => {
    vi.stubEnv('DSH_ORCA_PROXY', 'http://selected.internal:8080')
    vi.stubEnv('PATH', '/host/bin:/shared/bin')
    runLoginShell.mockReturnValue('__DSH_ORCA_PATH__/login/bin\n')
    const proxy = await env.resolveProxy({ verify: false })
    const base = { HTTP_PROXY: 'http://stale.internal:8080', PATH: '/base/bin', NO_PROXY: 'base.local', OTHER: 'base' }
    const extra = { https_proxy: 'http://other.internal:8080', PATH: '/extra/bin:/shared/bin', no_proxy: 'extra.local', OTHER: 'extra' }
    const child = env.buildChildEnv(base, proxy, extra)

    for (const key of ['HTTPS_PROXY', 'https_proxy', 'HTTP_PROXY', 'http_proxy', 'ALL_PROXY', 'all_proxy']) {
      expect(child[key]).toBe('http://selected.internal:8080')
    }
    expect(child).toMatchObject({ NODE_USE_ENV_PROXY: '1', OTHER: 'extra' })
    expect(child.PATH?.split(delimiter).slice(0, 4)).toEqual(['/extra/bin', '/shared/bin', '/host/bin', '/login/bin'])
    expect(child.NO_PROXY?.split(',')).toEqual([...bypassHosts, 'base.local', 'extra.local'])
    expect(child.no_proxy).toBe(child.NO_PROXY)
    expect(base.HTTP_PROXY).toBe('http://stale.internal:8080')
    expect(extra.https_proxy).toBe('http://other.internal:8080')
  })

  it('clears inherited proxies and the Node proxy flag when disabled', async () => {
    vi.stubEnv('DSH_ORCA_PROXY', 'off')
    const proxy = await env.resolveProxy()
    const child = env.buildChildEnv({ HTTP_PROXY: 'stale', NODE_USE_ENV_PROXY: '1', SOCKS_PROXY: 'stale' }, proxy,
      { all_proxy: 'stale', NODE_USE_ENV_PROXY: '1' })

    expect(child).toMatchObject({
      HTTP_PROXY: '', http_proxy: '', HTTPS_PROXY: '', https_proxy: '', ALL_PROXY: '', all_proxy: '',
    })
    expect(child.NO_PROXY).toBe(bypassHosts.join(','))
    expect(child.no_proxy).toBe(child.NO_PROXY)
    expect(child).not.toHaveProperty('NODE_USE_ENV_PROXY')
    expect(child).not.toHaveProperty('SOCKS_PROXY')
  })
})
