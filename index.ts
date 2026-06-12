/**
 * Chat Group Extension - 多 AI 讨论组
 *
 * 创建一个由多个 AI 角色组成的讨论组，让它们针对一个问题进行多轮讨论，
 * 最后由评委角色打分并给出最佳答案。
 *
 * 每个子进程限制为只读工具（--tools read）。
 */

import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Container, Spacer, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";

// ===== 配置 =====

const DEFAULT_ROLES: Role[] = [
	{
		name: "技术专家",
		personality:
			"你是一位资深技术专家，擅长从工程实现、架构设计、性能优化和可维护性角度分析问题。你的回答应该具体、严谨，关注技术细节和可行性。",
	},
	{
		name: "业务专家",
		personality:
			"你是一位业务专家，擅长从用户需求、商业价值、市场适配和产品体验角度分析问题。你的回答应该关注实际应用场景和业务收益。",
	},
	{
		name: "批判者",
		personality:
			"你是一位严格的批判者，擅长发现方案中的漏洞、风险、偏见和盲点。你会挑战主流观点，提出边界情况和反面论证。你的目的是让讨论更加全面和健壮。",
	},
];

const DEFAULT_JUDGE_ROLE: Role = {
	name: "评委",
	personality:
		"你是一位公正的评委。你会综合所有专家的观点，从正确性、完整性、可行性和创新性等维度对每个角色的观点进行打分（1-10分），并给出详细理由。最后，你会选出一个最佳答案，或者综合各方优点给出一个最终结论。",
};

const MAX_CONCURRENT = 4;

// ===== 类型 =====

interface Role {
	name: string;
	personality: string;
}

interface RoundResult {
	round: number;
	role: string;
	content: string;
}

interface ChatGroupDetails {
	topic: string;
	rounds: RoundResult[];
	judgeResult?: string;
	totalRounds: number;
}

// ===== 辅助函数 =====

function getPiInvocation(args: string[]): { command: string; args: string[] } {
	const currentScript = process.argv[1];
	const isBunVirtualScript = currentScript?.startsWith("/$bunfs/root/");
	if (currentScript && !isBunVirtualScript && fs.existsSync(currentScript)) {
		return { command: process.execPath, args: [currentScript, ...args] };
	}

	const execName = path.basename(process.execPath).toLowerCase();
	const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
	if (!isGenericRuntime) {
		return { command: process.execPath, args };
	}

	return { command: "pi", args };
}

async function runAgent(
	cwd: string,
	roleName: string,
	systemPrompt: string,
	task: string,
	model: string | undefined,
	signal: AbortSignal | undefined,
): Promise<{ content: string; exitCode: number; stderr: string }> {
	const args = ["--mode", "json", "-p", "--no-session", "--tools", "read"];
	if (model) args.push("--model", model);

	let tmpDir: string | null = null;
	let tmpFile: string | null = null;

	try {
		if (systemPrompt.trim()) {
			tmpDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "pi-chat-group-"));
			tmpFile = path.join(tmpDir, `${roleName.replace(/[^\w.-]/g, "_")}.md`);
			await fs.promises.writeFile(tmpFile, systemPrompt, { encoding: "utf-8", mode: 0o600 });
			args.push("--append-system-prompt", tmpFile);
		}

		args.push(task);

		const invocation = getPiInvocation(args);

		return new Promise((resolve) => {
			const proc = spawn(invocation.command, invocation.args, {
				cwd,
				shell: false,
				stdio: ["ignore", "pipe", "pipe"],
			});

			let buffer = "";
			let stderr = "";
			let finalContent = "";

			const processLine = (line: string) => {
				if (!line.trim()) return;
				let event: any;
				try {
					event = JSON.parse(line);
				} catch {
					return;
				}

				if (event.type === "message_end" && event.message) {
					const msg = event.message as any;
					if (msg.role === "assistant") {
						for (const part of msg.content) {
							if (part.type === "text") finalContent = part.text;
						}
					}
				}
			};

			proc.stdout.on("data", (data) => {
				buffer += data.toString();
				const lines = buffer.split("\n");
				buffer = lines.pop() || "";
				for (const line of lines) processLine(line);
			});

			proc.stderr.on("data", (data) => {
				stderr += data.toString();
			});

			proc.on("close", (code) => {
				if (buffer.trim()) processLine(buffer);
				resolve({ content: finalContent, exitCode: code ?? 0, stderr });
			});

			proc.on("error", () => {
				resolve({ content: finalContent, exitCode: 1, stderr });
			});

			if (signal) {
				const killProc = () => {
					proc.kill("SIGTERM");
					setTimeout(() => {
						if (!proc.killed) proc.kill("SIGKILL");
					}, 5000);
				};
				if (signal.aborted) killProc();
				else signal.addEventListener("abort", killProc, { once: true });
			}
		});
	} finally {
		if (tmpFile)
			try {
				fs.unlinkSync(tmpFile);
			} catch {
				/* ignore */
			}
		if (tmpDir)
			try {
				fs.rmdirSync(tmpDir);
			} catch {
				/* ignore */
			}
	}
}

function formatHistory(results: RoundResult[]): string {
	if (results.length === 0) return "";
	const groups = new Map<number, RoundResult[]>();
	for (const r of results) {
		if (!groups.has(r.round)) groups.set(r.round, []);
		groups.get(r.round)!.push(r);
	}

	const lines: string[] = [];
	for (const [round, items] of groups) {
		lines.push(`--- 第 ${round} 轮 ---`);
		for (const item of items) {
			lines.push(`【${item.role}】`);
			lines.push(item.content);
			lines.push("");
		}
	}
	return lines.join("\n");
}

async function runWithConcurrencyLimit<TIn, TOut>(
	items: TIn[],
	concurrency: number,
	fn: (item: TIn, index: number) => Promise<TOut>,
): Promise<TOut[]> {
	if (items.length === 0) return [];
	const limit = Math.max(1, Math.min(concurrency, items.length));
	const results: TOut[] = new Array(items.length);
	let nextIndex = 0;

	const workers = new Array(limit).fill(null).map(async () => {
		while (true) {
			const current = nextIndex++;
			if (current >= items.length) return;
			results[current] = await fn(items[current], current);
		}
	});

	await Promise.all(workers);
	return results;
}

// ===== 主扩展 =====

const RoleSchema = Type.Object({
	name: Type.String({ description: "角色名称" }),
	personality: Type.String({ description: "角色性格和专长描述，将作为 system prompt 的一部分" }),
});

const ChatGroupParams = Type.Object({
	topic: Type.String({ description: "讨论的问题或主题" }),
	roles: Type.Optional(
		Type.Array(RoleSchema, {
			description:
				"参与讨论的角色列表。如果不提供，默认使用：技术专家、业务专家、批判者。评委会自动添加。",
		}),
	),
	rounds: Type.Optional(Type.Number({ description: "讨论轮数（不含最终评分轮）。默认 2 轮", default: 2 })),
	context_files: Type.Optional(
		Type.Array(Type.String({ description: "需要让 AI 先读取的上下文文件路径列表" })),
	),
	max_length: Type.Optional(
		Type.Number({ description: "每个角色每次发言的最大字符数。默认 2000", default: 2000 }),
	),
	model: Type.Optional(Type.String({ description: "指定模型（默认使用当前会话模型）" })),
});

export default function (pi: ExtensionAPI) {
	pi.registerTool({
		name: "chat_group",
		label: "Chat Group",
		description: [
			"创建一个多 AI 讨论组（chat-group），让多个具有不同角色的 AI 针对一个问题进行多轮讨论。",
			"每个 AI 运行在独立的 pi 子进程中，且只能使用 read 工具读取文件。",
			"讨论结束后，由评委角色对所有观点进行打分，并给出最佳答案或综合结论。",
			"使用方式：提供 topic（问题），可选自定义 roles、rounds（轮数）、context_files（背景文件）。",
		].join("\n"),
		parameters: ChatGroupParams,

		async execute(_toolCallId, params, signal, onUpdate, ctx) {
			const topic = params.topic;
			const rounds = Math.max(1, Math.min(params.rounds ?? 2, 5));
			const maxLength = Math.max(500, Math.min(params.max_length ?? 2000, 8000));
			// 优先使用用户指定的模型，否则使用当前会话选中的模型
			const currentModel = ctx.model;
			const model = params.model ?? (currentModel ? `${currentModel.provider}/${currentModel.id}` : undefined);
			const contextFiles = params.context_files ?? [];

			// 确定角色
			const userRoles = params.roles ?? DEFAULT_ROLES;
			const discussionRoles = userRoles.filter((r) => r.name !== "评委");
			const judgeRole = userRoles.find((r) => r.name === "评委") ?? DEFAULT_JUDGE_ROLE;

			if (discussionRoles.length === 0) {
				return {
					content: [{ type: "text", text: "错误：讨论组中至少需要一名非评委角色。" }],
					details: { topic, rounds: [], totalRounds: 0 } satisfies ChatGroupDetails,
				};
			}

			const results: RoundResult[] = [];
			const fileReadInstruction =
				contextFiles.length > 0
					? `\n\n在开始发表观点前，请先读取以下文件以获取背景信息：\n${contextFiles.map((f) => `- ${f}`).join("\n")}`
					: "";

			const emitUpdate = () => {
				onUpdate?.({
					content: [{ type: "text", text: `讨论进行中... 已完成 ${results.length} 条发言` }],
					details: { topic, rounds: results, totalRounds: rounds } satisfies ChatGroupDetails,
				});
			};

			// ===== 讨论轮次 =====
			for (let round = 1; round <= rounds; round++) {
				const history = formatHistory(results);
				const isFirstRound = round === 1;

				const tasks = discussionRoles.map((role) => {
					let task = `讨论主题：${topic}${fileReadInstruction}\n\n`;
					if (!isFirstRound && history) {
						task += `=== 之前的发言 ===\n${history}\n\n`;
					}
					task += `=== 你的任务 (${role.name}，第 ${round} 轮) ===\n`;
					if (isFirstRound) {
						task += `请针对讨论主题发表你的初步观点。请保持简洁，不超过 ${maxLength} 个字符。`;
					} else {
						task += `请基于之前的发言，进行补充、反驳或修正。你可以同意或反对其他观点，但必须给出理由。请保持简洁，不超过 ${maxLength} 个字符。`;
					}
					return { role, task };
				});

				const roundResults = await runWithConcurrencyLimit(tasks, MAX_CONCURRENT, async ({ role, task }) => {
					const res = await runAgent(ctx.cwd, role.name, role.personality, task, model, signal);
					return { round, role: role.name, content: res.content || "(无输出)" };
				});

				results.push(...roundResults);
				emitUpdate();
			}

			// ===== 评委轮 =====
			const allHistory = formatHistory(results);
			const judgeTask = `讨论主题：${topic}\n\n=== 完整讨论记录 ===\n${allHistory}\n\n=== 你的任务 (${judgeRole.name}) ===\n请对每个角色的每轮发言进行综合评价和打分（1-10分），并说明理由。最后，请给出一个综合了各方最佳观点的最终答案或结论。如果讨论的是代码/技术问题，最终答案应该是具体可执行的。`;

			const judgeRes = await runAgent(
				ctx.cwd,
				judgeRole.name,
				judgeRole.personality,
				judgeTask,
				model,
				signal,
			);

			const details: ChatGroupDetails = {
				topic,
				rounds: results,
				judgeResult: judgeRes.content || "(无输出)",
				totalRounds: rounds,
			};

			// 构建最终结果文本
			const lines: string[] = [];
			lines.push(`# 多 AI 讨论组结果`);
			lines.push(`\n**讨论主题**：${topic}`);
			lines.push(`\n**参与角色**：${discussionRoles.map((r) => r.name).join("、")}`);
			lines.push(`\n**讨论轮数**：${rounds}`);

			for (let r = 1; r <= rounds; r++) {
				lines.push(`\n--- 第 ${r} 轮 ---`);
				for (const item of results.filter((x) => x.round === r)) {
					lines.push(`\n### ${item.role}`);
					lines.push(item.content);
				}
			}

			lines.push(`\n--- 评委结论 ---`);
			lines.push(`\n${judgeRes.content || "(无输出)"}`);

			return {
				content: [{ type: "text", text: lines.join("\n") }],
				details,
			};
		},

		renderCall(args, theme, _context) {
			const topic = args.topic || "...";
			const roles = args.roles ?? DEFAULT_ROLES;
			const rounds = args.rounds ?? 2;
			const preview = topic.length > 50 ? `${topic.slice(0, 50)}...` : topic;
			let text =
				theme.fg("toolTitle", theme.bold("chat_group ")) +
				theme.fg("accent", `${roles.length} 角色`) +
				theme.fg("muted", ` · ${rounds} 轮`);
			text += `\n  ${theme.fg("dim", preview)}`;
			return new Text(text, 0, 0);
		},

		renderResult(result, { expanded }, theme, _context) {
			const details = result.details as ChatGroupDetails | undefined;
			if (!details || details.rounds.length === 0) {
				const text = result.content[0];
				return new Text(text?.type === "text" ? text.text : "(无输出)", 0, 0);
			}

			const container = new Container();
			let header = theme.fg("toolTitle", theme.bold("chat_group ")) + theme.fg("success", "✓ 讨论完成");
			container.addChild(new Text(header, 0, 0));

			if (expanded) {
				for (let r = 1; r <= details.totalRounds; r++) {
					container.addChild(new Spacer(1));
					container.addChild(new Text(theme.fg("muted", `─── 第 ${r} 轮 ───`), 0, 0));
					for (const item of details.rounds.filter((x) => x.round === r)) {
						container.addChild(new Text(theme.fg("accent", theme.bold(`【${item.role}】`)), 0, 0));
						container.addChild(new Text(theme.fg("dim", item.content), 0, 0));
					}
				}

				if (details.judgeResult) {
					container.addChild(new Spacer(1));
					container.addChild(new Text(theme.fg("warning", "─── 评委结论 ───"), 0, 0));
					container.addChild(new Text(theme.fg("toolOutput", details.judgeResult), 0, 0));
				}
			} else {
				// 折叠视图
				for (let r = 1; r <= details.totalRounds; r++) {
					const items = details.rounds.filter((x) => x.round === r);
					const names = items.map((i) => i.role).join("、");
					container.addChild(
						new Text(theme.fg("dim", `第 ${r} 轮: ${names} (${items.length} 人发言)`), 0, 0),
					);
				}
				if (details.judgeResult) {
					container.addChild(new Text(theme.fg("success", "评委已给出最终结论"), 0, 0));
				}
				container.addChild(new Text(theme.fg("muted", "(Ctrl+O 展开详情)"), 0, 0));
			}

			return container;
		},
	});

	// 注册快捷命令
	pi.registerCommand("chat-group", {
		description: "快速发起多 AI 讨论组。用法: /chat-group <问题>",
		handler: async (args, ctx) => {
			if (!args.trim()) {
				if (ctx.hasUI) {
					ctx.ui.notify("请提供讨论主题，例如：/chat-group 如何优化这个函数？", "warning");
				}
				return;
			}
			pi.sendUserMessage(`请使用 chat_group 工具发起一个多 AI 讨论，主题是：${args.trim()}`);
		},
	});
}
