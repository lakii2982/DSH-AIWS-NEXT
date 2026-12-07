# DSH-AIWS-NEXT（DSH 版 Orca）

一个开源的 DeepSeek Harness (DSH) 插件：**只与 DSH 一个主会话交互，统一分析目标、拆解任务并调度本机 Codex、Claude Code、Antigravity (`agy`) 与 OpenCode 完成执行，全程实时透明展示每个 CLI 的进度，直接交付验证后的结果。**

- 架构与设计基线：[docs/DESIGN.md](docs/DESIGN.md)
- 开源协议：[MIT](LICENSE)

---

## 核心特性

- **单一入口，零审讯直跑**：只注册 1 个 DSH 预设「**Orca 本机总管**」（`dsh-orca`），保留主控直读文件与轻量脚本验货能力；简单任务直接完成，复杂任务自动拆解并并行派工。
- **原生流式接入 4 大本机 CLI**：
  - `codex`（OpenAI Codex CLI，`codex exec --json`）
  - `claude`（Claude Code，`claude -p --output-format stream-json --verbose`）
  - `antigravity`（Google Antigravity `agy acp`，握手失败自动降级流式 CLI）
  - `opencode`（OpenCode `opencode acp`，握手失败自动降级流式 CLI）
- **Orca 实时进度透视**：对话顶部「**Orca 进度**」页签通过长轮询实时推送任务拆解步骤、CLI 命令行/文件变更/思考/工具调用日志，支持直接点按取消与重试。
- **macOS 环境与代理自适应**：自动合并 login-shell `PATH`、5 层代理探活（`DSH_ORCA_PROXY` → `launchctl` → `env` → `scutil --proxy` → 常见端口嗅探），避免 GUI 桌面进程找不到 CLI 或继承失效代理。
- **单一 SQLite WAL 持久化**：基于 Node 24 内置 `node:sqlite`，重启后自动收敛孤儿任务，零外部数据库依赖。

---

## 从 GitHub 安装与一键更新

### 1. 安装到 DSH

```bash
# 安装到 DSH Desktop（或替换为你的自定义 profile 名）
dsh plugin --profile desktop add github:lakii2982/DSH-AIWS-NEXT
```

确保 `~/.dsh/profiles/desktop/package.json` 的 `dsh.profile.bundles` 包含 `"dsh-aiws-next"`：

```json
{
  "dsh": {
    "profile": {
      "bundles": [
        "@deepseek-ai/dsh-base",
        "@deepseek-ai/dsh-web-app",
        "dsh-aiws-next"
      ]
    }
  }
}
```

重启 DSH 后即可在新建会话时选择预设 **「Orca 本机总管」**，并在对话顶部打开 **「Orca 进度」**，在 **设置 → 「本机 AI 工具」** 管理 4 个 CLI 与运行一键自检。

### 2. 从 GitHub 更新到最新版

```bash
dsh plugin --profile desktop add github:lakii2982/DSH-AIWS-NEXT#main
```

（重启 DSH 即可加载新版本。）

也可以在 DSH 里图形化更新：**插件 → 发现** 添加索引源
`https://raw.githubusercontent.com/lakii2982/DSH-AIWS-NEXT/market/index.json`，
索引里登记了新版本后，插件卡片会出现 **更新**，一键从对应 Git 提交安装。

### 3. 发布新版本（维护者）

```bash
git tag v0.2.0 && git push origin v0.2.0
```

打 `v*` 标签后，`Market index` 工作流会把该版本写入 `market` 分支的索引，市场里的 **更新** 随之出现。
需要补跑时执行 `gh workflow run market-index.yml -f tag=v0.2.0`，或本地 `node --experimental-strip-types scripts/market-index.ts --tag v0.2.0`。

---

## 本地开发与校验

```bash
pnpm install
pnpm check        # TypeScript 类型检查 + Vitest 单元测试 + tsdown 构建
pnpm doctor       # 本机代理、PATH 与 4 个 CLI 零 Token 环境自检
pnpm smoke codex antigravity   # 真实本机 CLI 并行流式冒烟测试
```

> **提示**：由于本仓库直接包含构建产物 `lib/` 以保证 `dsh plugin add github:...` 零编译快速安装，修改源码提交前请执行 `pnpm check` 同步更新 `lib/`。
