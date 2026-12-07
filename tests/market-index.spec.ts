import { describe, expect, it } from 'vitest'
import {
  compareVersions,
  DEFAULT_INDEX,
  parseVersion,
  updateMarketIndex,
  type MarketIndexDocument,
  type PackageManifest,
  type ReleaseMetadata,
} from '../scripts/market-index.ts'

const manifest: PackageManifest = {
  name: 'dsh-aiws-next',
  version: '0.2.0',
  description: 'DSH Orca',
  author: 'lakii2982',
  engines: { node: '>=22.19.0', dsh: '^0.2.3-alpha.2' },
}

const commit = 'a'.repeat(40)

function release(overrides: Partial<ReleaseMetadata> = {}): ReleaseMetadata {
  return {
    package: manifest,
    version: '0.2.0',
    commit,
    publishedAt: '2026-12-07T01:19:39Z',
    repository: 'lakii2982/DSH-AIWS-NEXT',
    ...overrides,
  }
}

describe('parseVersion', () => {
  it('parses release and prerelease versions', () => {
    expect(parseVersion('v1.2.3')).toEqual({ major: 1, minor: 2, patch: 3 })
    expect(parseVersion('0.2.0-rc.2')).toEqual({ major: 0, minor: 2, patch: 0, prerelease: 'rc.2' })
  })

  it('rejects a malformed version', () => {
    expect(() => parseVersion('1.2')).toThrow(/invalid release version/u)
  })
})

describe('compareVersions', () => {
  it('orders by SemVer precedence', () => {
    expect(compareVersions('0.2.0', '0.1.9')).toBe(1)
    expect(compareVersions('0.2.0-rc.1', '0.2.0')).toBe(-1)
    expect(compareVersions('0.2.0-rc.2', '0.2.0-rc.1')).toBe(1)
    expect(compareVersions('0.2.0', '0.2.0')).toBe(0)
  })
})

describe('updateMarketIndex', () => {
  it('adds the first plugin and version', () => {
    const result = updateMarketIndex(DEFAULT_INDEX, release())
    expect(result.changed).toBe(true)
    const plugin = result.index.plugins[0]
    expect(plugin?.name).toBe('dsh-aiws-next')
    expect(plugin?.versions[0]).toEqual({
      version: '0.2.0',
      publishTimestamp: Math.floor(Date.parse('2026-12-07T01:19:39Z') / 1000),
      source: { type: 'git', url: 'https://github.com/lakii2982/DSH-AIWS-NEXT', commit },
      engines: { dsh: '^0.2.3-alpha.2' },
    })
  })

  it('does not write again for the same version and commit', () => {
    const first = updateMarketIndex(DEFAULT_INDEX, release())
    const second = updateMarketIndex(first.index, release())
    expect(second.changed).toBe(false)
    expect(second.index).toBe(first.index)
  })

  it('rejects the same version from a different commit', () => {
    const first = updateMarketIndex(DEFAULT_INDEX, release())
    expect(() => updateMarketIndex(first.index, release({ commit: 'b'.repeat(40) })))
      .toThrow(/different commit/u)
  })

  it('keeps versions sorted newest first without mutating the input', () => {
    const first = updateMarketIndex(DEFAULT_INDEX, release({ version: '0.1.0' }))
    const before = JSON.stringify(first.index)
    const second = updateMarketIndex(first.index, release({ version: '0.2.0' }))
    expect(second.index.plugins[0]?.versions.map(version => version.version)).toEqual(['0.2.0', '0.1.0'])
    expect(JSON.stringify(first.index)).toBe(before)
  })

  it('keeps the display metadata of an existing plugin', () => {
    const existing: MarketIndexDocument = {
      ...DEFAULT_INDEX,
      plugins: [{
        name: 'dsh-aiws-next',
        title: 'DSH Orca 本机总管',
        description: '统一的 DSH 主会话编排插件：调度 Codex、Claude Code、Antigravity 与 OpenCode，实时展示进度。',
        metadata: { keywords: ['dsh', 'orca'] },
        versions: [],
      }],
    }
    const result = updateMarketIndex(existing, release())
    expect(result.changed).toBe(true)
    expect(result.index.plugins[0]?.title).toBe('DSH Orca 本机总管')
    expect(result.index.plugins[0]?.description).toContain('统一的 DSH 主会话编排插件')
    expect(result.index.plugins[0]?.metadata).toEqual({ keywords: ['dsh', 'orca'] })
  })
})
