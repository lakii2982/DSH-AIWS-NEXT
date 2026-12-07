#!/usr/bin/env node
/**
 * Update the plugin market index (the `market` branch `index.json`) after a release tag.
 *
 * Usage:
 *   node --experimental-strip-types scripts/market-index.ts --tag v0.2.0 [--commit <sha>]
 *     [--published-at <ISO-8601>] [--repository owner/repo] [--dry-run]
 *
 * The script writes nothing when the index already records that version from the same
 * commit, so it is safe to run again after a retry.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const BRANCH = 'market'
const REMOTE = 'origin'

export interface MarketVersionEntry {
  version: string
  publishTimestamp: number
  source: { type: 'git'; url: string; commit: string }
  engines: { dsh?: string }
}

export interface MarketPluginEntry {
  name: string
  title?: string
  description?: string
  author?: string
  homepage?: string
  repository?: { url: string }
  metadata: Record<string, unknown>
  versions: MarketVersionEntry[]
}

export interface MarketIndexDocument {
  format: 1
  title: string
  description?: string
  metadata: Record<string, unknown>
  plugins: MarketPluginEntry[]
}

export interface PackageManifest {
  name: string
  version: string
  description?: string
  author?: string
  engines?: Record<string, string>
}

export interface ReleaseMetadata {
  package: PackageManifest
  version: string
  commit: string
  publishedAt: string
  repository: string
}

interface ParsedVersion {
  major: number
  minor: number
  patch: number
  prerelease?: string
}

interface Options {
  tag?: string
  commit?: string
  publishedAt?: string
  repository?: string
  dryRun: boolean
}

const VERSION_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u
const COMMIT_PATTERN = /^[0-9a-f]{40}$/u

export const DEFAULT_INDEX: MarketIndexDocument = {
  format: 1,
  title: 'DSH Orca Plugin Market',
  description: 'Published DSH-AIWS-NEXT (DSH Orca) plugin releases.',
  metadata: {},
  plugins: [],
}

const PLUGIN_TITLE = 'DSH Orca 本机总管'
const PLUGIN_DESCRIPTION = '统一的 DSH 主会话编排插件：调度 Codex、Claude Code、Antigravity 与 OpenCode，实时展示进度。'
const PLUGIN_KEYWORDS = ['dsh', 'orca', 'orchestrator', 'codex', 'claude-code', 'opencode', 'antigravity']

export function parseVersion(value: string): ParsedVersion {
  const match = VERSION_PATTERN.exec(value)
  if (!match) throw new Error(`invalid release version: ${value}`)
  const [, major = '', minor = '', patch = '', prerelease] = match
  return {
    major: Number(major),
    minor: Number(minor),
    patch: Number(patch),
    ...(prerelease === undefined ? {} : { prerelease }),
  }
}

export function compareVersions(left: string | ParsedVersion, right: string | ParsedVersion): number {
  const a = typeof left === 'string' ? parseVersion(left) : left
  const b = typeof right === 'string' ? parseVersion(right) : right
  for (const key of ['major', 'minor', 'patch'] as const) {
    if (a[key] !== b[key]) return a[key] > b[key] ? 1 : -1
  }
  if (!a.prerelease || !b.prerelease) return a.prerelease ? -1 : b.prerelease ? 1 : 0
  const pieces = (value: string): (number | string)[] =>
    value.split('.').map(item => (/^\d+$/u.test(item) ? Number(item) : item))
  const leftPieces = pieces(a.prerelease)
  const rightPieces = pieces(b.prerelease)
  for (let index = 0; index < Math.max(leftPieces.length, rightPieces.length); index += 1) {
    const x = leftPieces[index]
    const y = rightPieces[index]
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    if (typeof x === 'number' && typeof y === 'number') return x > y ? 1 : -1
    if (typeof x === 'number') return -1
    if (typeof y === 'number') return 1
    return x > y ? 1 : -1
  }
  return 0
}

export function updateMarketIndex(
  existing: MarketIndexDocument,
  metadata: ReleaseMetadata,
): { changed: boolean; index: MarketIndexDocument } {
  if (existing.format !== 1 || !Array.isArray(existing.plugins)) {
    throw new Error('market/index.json must be a format:1 plugin index')
  }
  const url = `https://github.com/${metadata.repository}`
  const publishTimestamp = Math.floor(Date.parse(metadata.publishedAt) / 1000)
  if (!Number.isInteger(publishTimestamp) || publishTimestamp < 0) {
    throw new Error('published-at must produce Unix seconds')
  }
  const index: MarketIndexDocument = {
    ...existing,
    plugins: existing.plugins.map(plugin => ({ ...plugin, versions: [...plugin.versions] })),
  }
  const name = metadata.package.name
  let plugin = index.plugins.find(item => item.name === name)
  if (!plugin) {
    plugin = {
      name,
      title: PLUGIN_TITLE,
      description: PLUGIN_DESCRIPTION,
      author: metadata.package.author ?? metadata.repository.split('/')[0] ?? name,
      homepage: url,
      repository: { url },
      metadata: { keywords: PLUGIN_KEYWORDS },
      versions: [],
    }
    index.plugins.push(plugin)
  }
  const prior = plugin.versions.find(item => item.version === metadata.version)
  if (prior) {
    if (prior.source.url !== url || prior.source.commit !== metadata.commit) {
      throw new Error(`market already records ${name}@${metadata.version} from a different commit`)
    }
    return { changed: false, index: existing }
  }
  const dsh = metadata.package.engines?.dsh
  plugin.versions.push({
    version: metadata.version,
    publishTimestamp,
    source: { type: 'git', url, commit: metadata.commit },
    engines: dsh === undefined ? {} : { dsh },
  })
  plugin.versions.sort((left, right) => compareVersions(right.version, left.version))
  index.plugins.sort((left, right) => left.name.localeCompare(right.name))
  return { changed: true, index }
}

function git(cwd: string, args: string[]): string {
  return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
}

function readOptions(argv: string[]): Options {
  const options: Options = { dryRun: false }
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index]
    if (key === '--dry-run') {
      options.dryRun = true
      continue
    }
    if (key === undefined || !key.startsWith('--')) throw new Error(`unexpected argument: ${key ?? ''}`)
    const value = argv[index + 1]
    if (value === undefined) throw new Error(`missing value for ${key}`)
    switch (key) {
      case '--tag': options.tag = value; break
      case '--commit': options.commit = value; break
      case '--published-at': options.publishedAt = value; break
      case '--repository': options.repository = value; break
      default: throw new Error(`unknown option: ${key}`)
    }
    index += 1
  }
  return options
}

function branchExists(root: string): boolean {
  try {
    git(root, ['ls-remote', '--exit-code', '--heads', REMOTE, BRANCH])
    return true
  } catch (error) {
    if ((error as { status?: number }).status === 2) return false
    throw error
  }
}

function fetchMarket(root: string): boolean {
  const exists = branchExists(root)
  if (exists) git(root, ['fetch', '--no-tags', REMOTE, `${BRANCH}:refs/remotes/${REMOTE}/${BRANCH}`])
  return exists
}

function defaultRepository(root: string): string {
  const fromEnvironment = process.env.GITHUB_REPOSITORY
  if (fromEnvironment) return fromEnvironment
  const remote = git(root, ['remote', 'get-url', REMOTE])
  const match = /github\.com[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?$/u.exec(remote)
  const repository = match?.[1]
  if (repository === undefined) throw new Error('cannot derive the repository; pass --repository owner/repo')
  return repository
}

function readIndex(root: string): MarketIndexDocument {
  return JSON.parse(git(root, ['show', `${REMOTE}/${BRANCH}:index.json`])) as MarketIndexDocument
}

function publish(root: string, metadata: ReleaseMetadata): void {
  const exists = fetchMarket(root)
  const temporary = mkdtempSync(join(tmpdir(), 'dsh-market-'))
  const worktree = join(temporary, 'market')
  try {
    if (exists) {
      git(root, ['worktree', 'add', '--detach', worktree, `${REMOTE}/${BRANCH}`])
    } else {
      git(root, ['worktree', 'add', '--detach', worktree, 'HEAD'])
      git(worktree, ['checkout', '--orphan', BRANCH])
      git(worktree, ['rm', '-rf', '.'])
    }
    const path = join(worktree, 'index.json')
    let existing: MarketIndexDocument = DEFAULT_INDEX
    try {
      existing = JSON.parse(readFileSync(path, 'utf8')) as MarketIndexDocument
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const result = updateMarketIndex(existing, metadata)
    console.log(result.changed
      ? `market: add ${metadata.package.name}@${metadata.version} (${metadata.commit.slice(0, 7)})`
      : `market: ${metadata.package.name}@${metadata.version} already recorded`)
    if (!result.changed) return
    writeFileSync(path, `${JSON.stringify(result.index, null, 2)}\n`)
    git(worktree, ['add', 'index.json'])
    git(worktree, [
      '-c', 'user.name=github-actions[bot]',
      '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
      'commit', '-m', `market: add ${metadata.package.name}@${metadata.version}`,
    ])
    git(worktree, ['push', REMOTE, `HEAD:refs/heads/${BRANCH}`])
  } finally {
    try {
      git(root, ['worktree', 'remove', '--force', worktree])
    } catch {
      // The worktree is already gone or was never created.
    }
    rmSync(temporary, { recursive: true, force: true })
  }
}

function main(): void {
  const options = readOptions(process.argv.slice(2))
  const root = resolve(process.cwd())
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as PackageManifest
  if (options.tag === undefined) throw new Error('--tag is required, for example --tag v0.1.0')
  if (options.tag !== `v${manifest.version}`) {
    throw new Error(`tag ${options.tag} must equal v${manifest.version}`)
  }
  const commit = options.commit ?? git(root, ['rev-parse', `${options.tag}^{commit}`])
  if (!COMMIT_PATTERN.test(commit)) throw new Error('commit must be a full Git SHA')
  const publishedAt = options.publishedAt ?? git(root, ['log', '-1', '--format=%cI', commit])
  const metadata: ReleaseMetadata = {
    package: manifest,
    version: manifest.version,
    commit,
    publishedAt,
    repository: options.repository ?? defaultRepository(root),
  }
  if (!options.dryRun) {
    publish(root, metadata)
    return
  }
  const exists = fetchMarket(root)
  const existing = exists ? readIndex(root) : DEFAULT_INDEX
  const result = updateMarketIndex(existing, metadata)
  console.log(result.changed
    ? `market: would add ${manifest.name}@${manifest.version}`
    : `market: ${manifest.name}@${manifest.version} already recorded`)
  process.stdout.write(`${JSON.stringify(result.index, null, 2)}\n`)
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
