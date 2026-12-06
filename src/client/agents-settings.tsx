import { useCallback, useEffect, useState } from 'react'
import type { ConnectionHandle } from '@deepseek-ai/dsh-client-connection/client'
import type { AgentId, AgentInfo, DoctorCheckResult } from '../types.ts'
import { orcaRpc } from './rpc.ts'
import styles from './styles.css?raw'

const AUTH_LABELS: Record<AgentInfo['auth']['state'], { label: string; tone: 'ok' | 'warn' | 'err' }> = {
  'env-key': { label: '环境变量凭据', tone: 'ok' },
  'saved-login': { label: '已登录', tone: 'ok' },
  likely: { label: '已配置', tone: 'ok' },
  unknown: { label: '待登录/未确认', tone: 'warn' },
}

export function AgentsSettings({ connection }: { connection: ConnectionHandle }) {
  const [agents, setAgents] = useState<AgentInfo[]>([])
  const [doctor, setDoctor] = useState<DoctorCheckResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    setBusy(true)
    setError(null)
    try {
      const list = await orcaRpc.listAgents(connection.rpc)
      setAgents(list)
    } catch (err) {
      setError(err instanceof Error ? err.message : '读取本机 AI 工具列表失败')
    } finally {
      setBusy(false)
    }
  }, [connection])

  useEffect(() => {
    void refresh()
  }, [refresh])

  const runDoctor = async () => {
    setBusy(true)
    setError(null)
    try {
      const result = await orcaRpc.doctor(connection.rpc)
      setDoctor(result)
      setAgents(result.agents)
    } catch (err) {
      setError(err instanceof Error ? err.message : '环境自检失败')
    } finally {
      setBusy(false)
    }
  }

  const toggleAgent = async (agent: AgentId, enabled: boolean) => {
    setBusy(true)
    setError(null)
    try {
      const updated = await orcaRpc.setAgent(connection.rpc, agent, enabled)
      setAgents(updated)
    } catch (err) {
      setError(err instanceof Error ? err.message : '更新开关失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="orca" aria-label="本机 AI 工具">
      <style>{styles}</style>

      <header className="orca-header">
        <div>
          <h2>本机 AI 工具（Orca 统一调度）</h2>
          <p className="orca-subtitle">
            由 DSH 主控按专长自动调度以下本机 CLI。关闭某工具后将不再对其派工，历史记录保留。
          </p>
        </div>
        <div className="orca-badges">
          <button
            type="button"
            className="orca-btn orca-btn-primary"
            disabled={busy}
            onClick={() => void runDoctor()}
          >
            {busy ? '检测中…' : '一键环境自检'}
          </button>
        </div>
      </header>

      {error && (
        <div className="orca-notice" role="alert">
          <span>{error}</span>
          <button type="button" className="orca-btn" onClick={() => void refresh()}>
            重试
          </button>
        </div>
      )}

      {doctor && (
        <div className="orca-notice">
          <div>
            <strong>环境与代理检测</strong>
            <div className="orca-code">
              Node {doctor.nodeVersion} · PATH {doctor.pathEntries} 项 · 代理：
              {doctor.proxy.url || doctor.proxy.socks
                ? `${doctor.proxy.url ?? doctor.proxy.socks} (${doctor.proxy.source}, ${doctor.proxy.alive ? '存活' : '不可达'})`
                : doctor.proxy.detail}
            </div>
          </div>
          <span className="orca-pill" data-tone={doctor.proxy.alive || !doctor.proxy.url ? 'ok' : 'warn'}>
            {doctor.proxy.alive ? '代理正常' : '直连'}
          </span>
        </div>
      )}

      <ul className="orca-agent-grid">
        {agents.map((agent) => {
          const auth = AUTH_LABELS[agent.auth.state]
          const docAgent = doctor?.agents.find((a) => a.id === agent.id)
          return (
            <li key={agent.id} className="orca-agent-row">
              <div className="orca-agent-info">
                <div className="orca-agent-name">
                  <span>{agent.label}</span>
                  <span className="orca-pill" data-tone={agent.installed ? 'ok' : 'err'}>
                    {agent.installed ? '已安装' : '未安装'}
                  </span>
                  <span className="orca-pill">{agent.preferredProtocol}</span>
                  <span className="orca-pill" data-tone={auth.tone}>
                    {auth.label}
                  </span>
                  {docAgent && agent.installed && (
                    <span className="orca-pill" data-tone={docAgent.helpOk ? 'ok' : 'warn'}>
                      {docAgent.helpOk ? '参数兼容' : '参数待确认'}
                    </span>
                  )}
                </div>
                <p className="orca-run-summary">{agent.strengths}</p>
                <div className="orca-code">
                  {agent.installed
                    ? `${agent.version ?? agent.bin} · ${agent.binPath}`
                    : `未在 PATH 中发现 \`${agent.bin}\``}
                  {' · '}
                  {agent.auth.detail}
                </div>
              </div>
              <button
                type="button"
                className={`orca-btn ${agent.enabled ? '' : 'orca-btn-primary'}`}
                disabled={busy || (!agent.enabled && !agent.installed)}
                onClick={() => void toggleAgent(agent.id, !agent.enabled)}
              >
                {agent.enabled ? '停用' : '启用'}
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
