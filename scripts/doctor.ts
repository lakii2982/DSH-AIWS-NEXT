#!/usr/bin/env node
import { runDoctor } from '../src/engine/doctor.ts'

async function main() {
  const json = process.argv.includes('--json')
  const result = await runDoctor()
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`)
    return
  }

  console.log(`DSH-AIWS-NEXT (Orca) 环境自检 — ${result.checkedAt}`)
  console.log(`Node: ${result.nodeVersion} | PATH 条目: ${result.pathEntries}`)
  console.log(
    `代理: ${result.proxy.url ?? result.proxy.socks ?? '直连'} (${result.proxy.source}, ${result.proxy.alive ? '存活' : result.proxy.detail})`,
  )
  console.log('')
  for (const agent of result.agents) {
    const icon = agent.installed ? (agent.helpOk ? '✅' : '⚠️') : '❌'
    console.log(`${icon} ${agent.label} [${agent.id}]`)
    console.log(`   路径: ${agent.binPath ?? '未安装'} | 版本: ${agent.version ?? '-'}`)
    console.log(`   协议: ${agent.preferredProtocol} | 认证: ${agent.auth.state} (${agent.auth.detail})`)
    if (agent.installed) {
      console.log(`   参数检查: ${agent.helpOk ? '通过' : agent.helpDetail ?? '未通过'}`)
    }
  }
}

void main()
