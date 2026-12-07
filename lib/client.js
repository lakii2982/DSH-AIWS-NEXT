window.__ModuleLoader__.load({
	id: "dsh-aiws-next",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let react_jsx_runtime = require("react/jsx-runtime");
		// src/client/rpc.ts
		var OrcaRpcError = class extends Error {
			code;
			constructor(code, message) {
				super(message);
				this.code = code;
				this.name = "OrcaRpcError";
			}
		};
		async function call(rpc, method, args, signal) {
			const res = await rpc.call("/api", `orca/${method}`, { args }, signal);
			if (!res.ok) throw new OrcaRpcError(res.error.code, res.error.message);
			return res.value;
		}
		const orcaRpc = {
			snapshot: (rpc, sessionId, signal) => call(rpc, "snapshot", { sessionId }, signal),
			watch: (rpc, sessionId, afterSeq, waitMs = 25e3, signal) => call(rpc, "watch", {
				sessionId,
				afterSeq,
				waitMs
			}, signal),
			listAgents: (rpc, signal) => call(rpc, "listAgents", {}, signal),
			doctor: (rpc, signal) => call(rpc, "doctor", {}, signal),
			setAgent: (rpc, agent, enabled, signal) => call(rpc, "setAgent", {
				agent,
				enabled
			}, signal),
			cancelRun: (rpc, sessionId, runId, signal) => call(rpc, "cancelRun", {
				sessionId,
				runId
			}, signal),
			retryRun: (rpc, sessionId, runId, overrideAgent, signal) => call(rpc, "retryRun", {
				sessionId,
				runId,
				...overrideAgent ? { agent: overrideAgent } : {}
			}, signal)
		};
		// src/client/styles.css?raw
		var styles_default = ".orca {\n  --orca-bg: var(--bg-primary, transparent);\n  --orca-surface: var(--bg-secondary, rgba(128, 128, 128, 0.08));\n  --orca-surface-2: var(--bg-tertiary, rgba(128, 128, 128, 0.14));\n  --orca-border: var(--border-color, rgba(128, 128, 128, 0.24));\n  --orca-text: var(--text-primary, inherit);\n  --orca-muted: var(--text-secondary, rgba(128, 128, 128, 0.85));\n  --orca-accent: #3b82f6;\n  --orca-ok: #10b981;\n  --orca-warn: #f59e0b;\n  --orca-err: #ef4444;\n  font-family: -apple-system, BlinkMacSystemFont, \"SF Pro Text\", \"Segoe UI\", sans-serif;\n  color: var(--orca-text);\n  padding: 14px 16px;\n  display: flex;\n  flex-direction: column;\n  gap: 14px;\n  font-size: 13px;\n  line-height: 1.5;\n  box-sizing: border-box;\n  height: 100%;\n  overflow-y: auto;\n}\n\n.orca * {\n  box-sizing: border-box;\n}\n\n.orca-header {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 12px;\n  border-bottom: 1px solid var(--orca-border);\n  padding-bottom: 10px;\n}\n\n.orca-header h2 {\n  margin: 0;\n  font-size: 15px;\n  font-weight: 600;\n}\n\n.orca-subtitle {\n  margin: 3px 0 0;\n  color: var(--orca-muted);\n  font-size: 12px;\n}\n\n.orca-badges {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  flex-wrap: wrap;\n}\n\n.orca-pill {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  padding: 2px 8px;\n  border-radius: 999px;\n  font-size: 11px;\n  font-weight: 500;\n  border: 1px solid var(--orca-border);\n  background: var(--orca-surface);\n  white-space: nowrap;\n}\n\n.orca-pill[data-tone=\"running\"] {\n  border-color: rgba(59, 130, 246, 0.5);\n  background: rgba(59, 130, 246, 0.14);\n  color: #60a5fa;\n}\n\n.orca-pill[data-tone=\"ok\"] {\n  border-color: rgba(16, 185, 129, 0.5);\n  background: rgba(16, 185, 129, 0.14);\n  color: #34d399;\n}\n\n.orca-pill[data-tone=\"warn\"] {\n  border-color: rgba(245, 158, 11, 0.5);\n  background: rgba(245, 158, 11, 0.14);\n  color: #fbbf24;\n}\n\n.orca-pill[data-tone=\"err\"] {\n  border-color: rgba(239, 68, 68, 0.5);\n  background: rgba(239, 68, 68, 0.14);\n  color: #f87171;\n}\n\n.orca-dot {\n  width: 7px;\n  height: 7px;\n  border-radius: 50%;\n  background: currentColor;\n}\n\n.orca-dot-pulse {\n  animation: orca-pulse 1.4s ease-in-out infinite;\n}\n\n@keyframes orca-pulse {\n  0%, 100% { opacity: 1; transform: scale(1); }\n  50% { opacity: 0.4; transform: scale(0.8); }\n}\n\n.orca-btn {\n  appearance: none;\n  border: 1px solid var(--orca-border);\n  background: var(--orca-surface);\n  color: var(--orca-text);\n  border-radius: 6px;\n  padding: 4px 10px;\n  font-size: 12px;\n  cursor: pointer;\n  transition: background 0.12s ease, border-color 0.12s ease;\n}\n\n.orca-btn:hover:not(:disabled) {\n  background: var(--orca-surface-2);\n  border-color: var(--orca-accent);\n}\n\n.orca-btn:disabled {\n  opacity: 0.5;\n  cursor: not-allowed;\n}\n\n.orca-btn-danger {\n  border-color: rgba(239, 68, 68, 0.45);\n  color: #f87171;\n}\n\n.orca-btn-primary {\n  border-color: rgba(59, 130, 246, 0.6);\n  background: rgba(59, 130, 246, 0.16);\n}\n\n.orca-section {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.orca-section-title {\n  margin: 0;\n  font-size: 12px;\n  font-weight: 600;\n  color: var(--orca-muted);\n  text-transform: uppercase;\n  letter-spacing: 0.04em;\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n}\n\n.orca-steps {\n  display: grid;\n  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));\n  gap: 8px;\n}\n\n.orca-step {\n  border: 1px solid var(--orca-border);\n  border-radius: 8px;\n  padding: 9px 11px;\n  background: var(--orca-surface);\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  text-align: left;\n  cursor: pointer;\n  color: inherit;\n}\n\n.orca-step[aria-pressed=\"true\"] {\n  border-color: var(--orca-accent);\n  background: rgba(59, 130, 246, 0.1);\n}\n\n.orca-step-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px;\n}\n\n.orca-step-title {\n  font-weight: 600;\n  font-size: 12.5px;\n}\n\n.orca-step-meta {\n  font-size: 11px;\n  color: var(--orca-muted);\n}\n\n.orca-runs {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n}\n\n.orca-run-card {\n  border: 1px solid var(--orca-border);\n  border-radius: 8px;\n  padding: 10px 12px;\n  background: var(--orca-surface);\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.orca-run-card[data-selected=\"true\"] {\n  border-color: var(--orca-accent);\n}\n\n.orca-run-top {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  flex-wrap: wrap;\n}\n\n.orca-run-title {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  font-weight: 600;\n  cursor: pointer;\n}\n\n.orca-run-actions {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n}\n\n.orca-run-summary {\n  margin: 0;\n  color: var(--orca-muted);\n  font-size: 12px;\n}\n\n.orca-terminal {\n  border: 1px solid var(--orca-border);\n  border-radius: 8px;\n  background: rgba(15, 23, 42, 0.72);\n  color: #e2e8f0;\n  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;\n  font-size: 11.5px;\n  line-height: 1.5;\n  max-height: 360px;\n  overflow-y: auto;\n  padding: 10px 12px;\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n}\n\n.orca-ev {\n  display: grid;\n  grid-template-columns: 62px 58px 1fr;\n  gap: 8px;\n  align-items: start;\n  word-break: break-word;\n}\n\n.orca-ev-time {\n  color: #94a3b8;\n  font-size: 10.5px;\n}\n\n.orca-ev-tag {\n  display: inline-block;\n  padding: 0 5px;\n  border-radius: 4px;\n  font-size: 10px;\n  text-align: center;\n  background: rgba(148, 163, 184, 0.2);\n  color: #cbd5e1;\n}\n\n.orca-ev-tag[data-kind=\"command\"] { background: rgba(59, 130, 246, 0.25); color: #93c5fd; }\n.orca-ev-tag[data-kind=\"file_change\"] { background: rgba(16, 185, 129, 0.25); color: #6ee7b7; }\n.orca-ev-tag[data-kind=\"tool_call\"] { background: rgba(168, 85, 247, 0.25); color: #d8b4fe; }\n.orca-ev-tag[data-kind=\"thinking\"] { background: rgba(245, 158, 11, 0.2); color: #fcd34d; }\n.orca-ev-tag[data-kind=\"error\"],\n.orca-ev-tag[data-kind=\"stderr\"] { background: rgba(239, 68, 68, 0.25); color: #fca5a5; }\n.orca-ev-tag[data-kind=\"message\"] { background: rgba(14, 165, 233, 0.22); color: #7dd3fc; }\n\n.orca-ev-body {\n  white-space: pre-wrap;\n}\n\n.orca-artifacts {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n  margin: 0;\n  padding: 0;\n  list-style: none;\n}\n\n.orca-artifacts li {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  padding: 5px 8px;\n  border-radius: 6px;\n  background: var(--orca-surface);\n  border: 1px solid var(--orca-border);\n  font-size: 12px;\n}\n\n.orca-notice {\n  padding: 8px 10px;\n  border-radius: 8px;\n  border: 1px solid var(--orca-border);\n  background: var(--orca-surface);\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n}\n\n.orca-empty {\n  color: var(--orca-muted);\n  padding: 18px 12px;\n  border: 1px dashed var(--orca-border);\n  border-radius: 8px;\n  text-align: center;\n}\n\n.orca-agent-grid {\n  display: flex;\n  flex-direction: column;\n  gap: 10px;\n  padding: 0;\n  margin: 0;\n  list-style: none;\n}\n\n.orca-agent-row {\n  border: 1px solid var(--orca-border);\n  border-radius: 10px;\n  padding: 12px 14px;\n  background: var(--orca-surface);\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 12px;\n}\n\n.orca-agent-info {\n  display: flex;\n  flex-direction: column;\n  gap: 4px;\n}\n\n.orca-agent-name {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  font-weight: 600;\n  font-size: 14px;\n}\n\n.orca-code {\n  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;\n  font-size: 11px;\n  color: var(--orca-muted);\n}\n";
		// src/client/agents-settings.tsx
		const AUTH_LABELS = {
			"env-key": {
				label: "环境变量凭据",
				tone: "ok"
			},
			"saved-login": {
				label: "已登录",
				tone: "ok"
			},
			likely: {
				label: "已配置",
				tone: "ok"
			},
			unknown: {
				label: "待登录/未确认",
				tone: "warn"
			}
		};
		function AgentsSettings({ connection }) {
			const [agents, setAgents] = (0, react.useState)([]);
			const [doctor, setDoctor] = (0, react.useState)(null);
			const [busy, setBusy] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)(null);
			const refresh = (0, react.useCallback)(async () => {
				setBusy(true);
				setError(null);
				try {
					const list = await orcaRpc.listAgents(connection.rpc);
					setAgents(list);
				} catch (err) {
					setError(err instanceof Error ? err.message : "读取本机 AI 工具列表失败");
				} finally {
					setBusy(false);
				}
			}, [connection]);
			(0, react.useEffect)(() => {
				refresh();
			}, [refresh]);
			const runDoctor = async () => {
				setBusy(true);
				setError(null);
				try {
					const result = await orcaRpc.doctor(connection.rpc);
					setDoctor(result);
					setAgents(result.agents);
				} catch (err) {
					setError(err instanceof Error ? err.message : "环境自检失败");
				} finally {
					setBusy(false);
				}
			};
			const toggleAgent = async (agent, enabled) => {
				setBusy(true);
				setError(null);
				try {
					const updated = await orcaRpc.setAgent(connection.rpc, agent, enabled);
					setAgents(updated);
				} catch (err) {
					setError(err instanceof Error ? err.message : "更新开关失败");
				} finally {
					setBusy(false);
				}
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "orca",
				"aria-label": "本机 AI 工具",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: styles_default }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
						className: "orca-header",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: "本机 AI 工具（Orca 统一调度）" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "orca-subtitle",
							children: "由 DSH 主控按专长自动调度以下本机 CLI。关闭某工具后将不再对其派工，历史记录保留。"
						})] }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "orca-badges",
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "orca-btn orca-btn-primary",
								disabled: busy,
								onClick: () => void runDoctor(),
								children: busy ? "检测中…" : "一键环境自检"
							})
						})]
					}),
					error && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "orca-notice",
						role: "alert",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: error }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "orca-btn",
							onClick: () => void refresh(),
							children: "重试"
						})]
					}),
					doctor && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "orca-notice",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: "环境与代理检测" }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "orca-code",
							children: [
								"Node ",
								doctor.nodeVersion,
								" · PATH ",
								doctor.pathEntries,
								" 项 · 代理：",
								doctor.proxy.url || doctor.proxy.socks ? `${doctor.proxy.url ?? doctor.proxy.socks} (${doctor.proxy.source}, ${doctor.proxy.alive ? "存活" : "不可达"})` : doctor.proxy.detail
							]
						})] }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "orca-pill",
							"data-tone": doctor.proxy.alive || !doctor.proxy.url ? "ok" : "warn",
							children: doctor.proxy.alive ? "代理正常" : "直连"
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
						className: "orca-agent-grid",
						children: agents.map((agent) => {
							const auth = AUTH_LABELS[agent.auth.state];
							const docAgent = doctor?.agents.find((a) => a.id === agent.id);
							return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", {
								className: "orca-agent-row",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "orca-agent-info",
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "orca-agent-name",
											children: [
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: agent.label }),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "orca-pill",
													"data-tone": agent.installed ? "ok" : "err",
													children: agent.installed ? "已安装" : "未安装"
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "orca-pill",
													children: agent.preferredProtocol
												}),
												/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "orca-pill",
													"data-tone": auth.tone,
													children: auth.label
												}),
												docAgent && agent.installed && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
													className: "orca-pill",
													"data-tone": docAgent.helpOk ? "ok" : "warn",
													children: docAgent.helpOk ? "参数兼容" : "参数待确认"
												})
											]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
											className: "orca-run-summary",
											children: agent.strengths
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "orca-code",
											children: [
												agent.installed ? `${agent.version ?? agent.bin} · ${agent.binPath}` : `未在 PATH 中发现 \`${agent.bin}\``,
												" · ",
												agent.auth.detail
											]
										})
									]
								}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: `orca-btn ${agent.enabled ? "" : "orca-btn-primary"}`,
									disabled: busy || !agent.enabled && !agent.installed,
									onClick: () => void toggleAgent(agent.id, !agent.enabled),
									children: agent.enabled ? "停用" : "启用"
								})]
							}, agent.id);
						})
					})
				]
			});
		}
		// src/client/orca-view.tsx
		const AGENT_LABELS = {
			codex: "Codex",
			claude: "Claude Code",
			antigravity: "Antigravity",
			opencode: "OpenCode",
			self: "DSH 主控"
		};
		const RUN_STATUS_META = {
			queued: {
				label: "排队中",
				tone: "warn"
			},
			starting: {
				label: "启动中",
				tone: "running"
			},
			running: {
				label: "运行中",
				tone: "running"
			},
			succeeded: {
				label: "已完成",
				tone: "ok"
			},
			failed: {
				label: "失败",
				tone: "err"
			},
			canceled: {
				label: "已取消",
				tone: "warn"
			},
			timeout: {
				label: "超时",
				tone: "err"
			},
			interrupted: {
				label: "已中断",
				tone: "warn"
			}
		};
		const STEP_STATUS_META = {
			pending: {
				label: "待执行",
				tone: "warn"
			},
			running: {
				label: "执行中",
				tone: "running"
			},
			done: {
				label: "已完成",
				tone: "ok"
			},
			failed: {
				label: "失败",
				tone: "err"
			},
			canceled: {
				label: "已取消",
				tone: "warn"
			},
			skipped: {
				label: "已跳过",
				tone: "warn"
			}
		};
		const EVENT_KIND_LABEL = {
			lifecycle: "状态",
			thinking: "思考",
			message: "输出",
			tool_call: "工具",
			tool_result: "结果",
			command: "命令",
			file_change: "文件",
			plan: "计划",
			usage: "用量",
			stderr: "stderr",
			error: "错误"
		};
		function formatTime(iso) {
			const date = new Date(iso);
			if (Number.isNaN(date.getTime())) return "";
			return date.toTimeString().slice(0, 8);
		}
		function formatDuration(run) {
			const ms = run.durationMs ?? Math.max(0, Date.now() - new Date(run.startedAt).getTime());
			if (ms < 1e3) return `${ms}ms`;
			const sec = Math.floor(ms / 1e3);
			if (sec < 60) return `${sec}s`;
			return `${Math.floor(sec / 60)}m ${sec % 60}s`;
		}
		function isRunActive(status) {
			return status === "queued" || status === "starting" || status === "running";
		}
		function OrcaView({ connection, sessionId }) {
			const [snapshot, setSnapshot] = (0, react.useState)(null);
			const [error, setError] = (0, react.useState)(null);
			const [selectedRunId, setSelectedRunId] = (0, react.useState)("all");
			const [actionBusy, setActionBusy] = (0, react.useState)(null);
			const [reloadTick, setReloadTick] = (0, react.useState)(0);
			const terminalRef = (0, react.useRef)(null);
			const connectionState = (0, react.useSyncExternalStore)(connection.state.subscribe, connection.state.getSnapshot);
			(0, react.useEffect)(() => {
				if (connectionState === "disconnected" || connectionState === "connecting") return;
				const controller = new AbortController();
				let active = true;
				const loop = async () => {
					let latestSeq = 0;
					try {
						const initial = await orcaRpc.snapshot(connection.rpc, sessionId, controller.signal);
						if (!active || controller.signal.aborted) return;
						setSnapshot(initial);
						setError(null);
						latestSeq = initial.latestSeq;
					} catch (err) {
						if (!active || controller.signal.aborted) return;
						setError(err instanceof Error ? err.message : "无法读取 Orca 执行状态");
						setTimeout(() => {
							if (active && !controller.signal.aborted) setReloadTick((n) => n + 1);
						}, 3e3);
						return;
					}
					while (active && !controller.signal.aborted) try {
						const update = await orcaRpc.watch(connection.rpc, sessionId, latestSeq, 25e3, controller.signal);
						if (!active || controller.signal.aborted) return;
						setError(null);
						latestSeq = Math.max(latestSeq, update.latestSeq);
						setSnapshot((prev) => {
							const seen = new Set((prev?.events ?? []).map((e) => e.seq));
							const merged = update.events.length ? [...prev?.events ?? [], ...update.events.filter((e) => !seen.has(e.seq))].slice(-400) : prev?.events ?? [];
							return {
								sessionId: update.sessionId,
								latestSeq,
								plan: update.plan,
								runs: update.runs,
								events: merged
							};
						});
					} catch (err) {
						if (!active || controller.signal.aborted) return;
						const msg = err instanceof OrcaRpcError ? err.message : err instanceof Error ? err.message : "实时流已断开";
						setError(msg);
						await new Promise((r) => setTimeout(r, 2500));
					}
				};
				loop();
				return () => {
					active = false;
					controller.abort();
				};
			}, [
				connection,
				connectionState,
				sessionId,
				reloadTick
			]);
			const runs = snapshot?.runs ?? [];
			const plan = snapshot?.plan ?? null;
			const visibleEvents = (0, react.useMemo)(() => {
				const all = snapshot?.events ?? [];
				if (selectedRunId === "all") return all;
				return all.filter((ev) => ev.runId === selectedRunId);
			}, [snapshot?.events, selectedRunId]);
			(0, react.useEffect)(() => {
				const el = terminalRef.current;
				if (el) el.scrollTop = el.scrollHeight;
			}, [visibleEvents.length]);
			const activeCount = runs.filter((r) => isRunActive(r.status)).length;
			const selectedRun = selectedRunId === "all" ? null : runs.find((r) => r.id === selectedRunId) ?? null;
			const handleCancel = async (runId) => {
				setActionBusy(runId);
				try {
					await orcaRpc.cancelRun(connection.rpc, sessionId, runId);
				} catch (err) {
					setError(err instanceof Error ? err.message : "取消失败");
				} finally {
					setActionBusy(null);
				}
			};
			const handleRetry = async (runId, overrideAgent) => {
				setActionBusy(runId);
				try {
					const next = await orcaRpc.retryRun(connection.rpc, sessionId, runId, overrideAgent);
					setSelectedRunId(next.id);
				} catch (err) {
					setError(err instanceof Error ? err.message : "重试失败");
				} finally {
					setActionBusy(null);
				}
			};
			const offline = connectionState === "disconnected" || connectionState === "connecting";
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "orca",
				"aria-label": "Orca 进度",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("style", { children: styles_default }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
						className: "orca-header",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", { children: plan?.goal || "Orca 实时调度进度" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
							className: "orca-subtitle",
							children: runs.length ? `共 ${runs.length} 次本地 CLI 执行 · ${activeCount} 个运行中` : "向 DSH 发送任务后，这里实时展示任务拆解与本地 CLI 的执行进度"
						})] }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "orca-badges",
							children: offline ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "orca-pill",
								"data-tone": "warn",
								children: "连接重连中"
							}) : activeCount > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								className: "orca-pill",
								"data-tone": "running",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: "orca-dot orca-dot-pulse" }), "实时流同步中"]
							}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "orca-pill",
								"data-tone": "ok",
								children: "就绪"
							})
						})]
					}),
					error && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "orca-notice",
						role: "status",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: error }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							className: "orca-btn",
							onClick: () => setReloadTick((n) => n + 1),
							children: "重连"
						})]
					}),
					plan && plan.steps.length > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "orca-section",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", {
							className: "orca-section-title",
							children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [
								"任务拆解（v",
								plan.version,
								" · ",
								plan.steps.length,
								" 步）"
							] })
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "orca-steps",
							children: plan.steps.map((step) => {
								const meta = STEP_STATUS_META[step.status];
								const isSelected = Boolean(step.runId && selectedRunId === step.runId);
								return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
									type: "button",
									className: "orca-step",
									"aria-pressed": isSelected,
									onClick: () => setSelectedRunId(step.runId ?? "all"),
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "orca-step-head",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "orca-step-title",
												children: step.title
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
												className: "orca-pill",
												"data-tone": meta.tone,
												children: [step.status === "running" && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: "orca-dot orca-dot-pulse" }), meta.label]
											})]
										}),
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: "orca-step-meta",
											children: [step.assignedAgent ? AGENT_LABELS[step.assignedAgent] : "待分配", step.dependsOn.length ? ` · 依赖 ${step.dependsOn.join(", ")}` : ""]
										}),
										step.description && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "orca-step-meta",
											children: step.description
										})
									]
								}, step.id);
							})
						})]
					}),
					runs.length > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "orca-section",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("h3", {
							className: "orca-section-title",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: "本地 CLI 执行实例" }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
								type: "button",
								className: `orca-btn ${selectedRunId === "all" ? "orca-btn-primary" : ""}`,
								onClick: () => setSelectedRunId("all"),
								children: [
									"查看全部流 (",
									snapshot?.events.length ?? 0,
									")"
								]
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "orca-runs",
							children: runs.map((run) => {
								const meta = RUN_STATUS_META[run.status];
								const running = isRunActive(run.status);
								return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("article", {
									className: "orca-run-card",
									"data-selected": selectedRunId === run.id,
									children: [
										/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
											className: "orca-run-top",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "orca-run-title",
												onClick: () => setSelectedRunId(run.id),
												children: [
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
														className: "orca-pill",
														"data-tone": meta.tone,
														children: [running && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { className: "orca-dot orca-dot-pulse" }), meta.label]
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: run.title }),
													/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
														className: "orca-pill",
														children: AGENT_LABELS[run.agent]
													}),
													/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
														className: "orca-code",
														children: [
															run.protocol,
															" · ",
															formatDuration(run)
														]
													})
												]
											}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
												className: "orca-run-actions",
												children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "orca-btn",
													onClick: () => setSelectedRunId(run.id),
													children: "看日志"
												}), running ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "orca-btn orca-btn-danger",
													disabled: actionBusy === run.id,
													onClick: () => void handleCancel(run.id),
													children: "取消"
												}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
													type: "button",
													className: "orca-btn",
													disabled: actionBusy === run.id,
													onClick: () => void handleRetry(run.id),
													children: "重试"
												})]
											})]
										}),
										(run.summary || run.error) && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
											className: "orca-run-summary",
											children: run.error || run.summary
										}),
										run.artifacts.length > 0 && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("ul", {
											className: "orca-artifacts",
											children: run.artifacts.map((art) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("li", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: art.name }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "orca-code",
												children: art.absolutePath
											})] }, art.absolutePath))
										})
									]
								}, run.id);
							})
						})]
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "orca-section",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("h3", {
							className: "orca-section-title",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: ["实时进度流 · ", selectedRun ? `${AGENT_LABELS[selectedRun.agent]} · ${selectedRun.title}` : "全部 CLI"] }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								className: "orca-code",
								children: [visibleEvents.length, " 条事件"]
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							ref: terminalRef,
							className: "orca-terminal",
							role: "log",
							"aria-live": "polite",
							children: visibleEvents.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "orca-code",
								children: "等待 CLI 输出事件…"
							}) : visibleEvents.map((ev) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "orca-ev",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: "orca-ev-time",
										children: formatTime(ev.at)
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
										className: "orca-ev-tag",
										"data-kind": ev.kind,
										children: EVENT_KIND_LABEL[ev.kind] ?? ev.kind
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
										className: "orca-ev-body",
										children: [
											selectedRunId === "all" ? `[${AGENT_LABELS[ev.agent]}] ` : "",
											ev.title ? `${ev.title}: ` : "",
											ev.text
										]
									})
								]
							}, ev.seq))
						})]
					})] }) : !plan && /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "orca-empty",
						children: "当前会话尚未触发本地 CLI 调度。切换到「Orca 本机总管」预设直接交代任务即可开始。"
					})
				]
			});
		}
		// src/client/index.tsx
		const inject = ["slots", "connection"];
		function apply(ctx) {
			ctx.slots.inject("conversation.view", () => ctx.slots.register({
				name: "conversation.view",
				id: "dsh-orca-progress",
				order: 40,
				label: "Orca 进度",
				inject: (sessionId) => ({ orcaSessionId: sessionId })
			}, ({ orcaSessionId }) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(OrcaView, {
				connection: ctx.connection,
				sessionId: orcaSessionId
			}, orcaSessionId)));
			ctx.slots.inject("settings.section", () => ctx.slots.register({
				name: "settings.section",
				id: "dsh-orca-agents",
				order: 85,
				label: "本机 AI 工具"
			}, () => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AgentsSettings, { connection: ctx.connection })));
		}
		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	}
});
