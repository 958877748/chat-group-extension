# Chat Group Extension - 多 AI 讨论组

让多个 AI 角色针对一个问题进行多轮讨论，最后由评委打分并给出最佳答案。

## 功能

- **多角色讨论**：默认包含技术专家、业务专家、批判者三个角色
- **多轮迭代**：支持多轮讨论，角色之间可以互相补充、反驳
- **只读安全**：每个子进程只能使用 `read` 工具，无法修改文件
- **自动评分**：最后由评委角色对所有观点打分并给出最终结论
- **自定义角色**：可以定义任意角色和性格
- **背景文件**：可以让 AI 先读取指定文件再开始讨论
- **失败重试**：子进程异常时自动重试 1 次
- **进度反馈**：实时显示每个角色的发言进度

## 安装

### 通过 pi install（推荐）

```bash
pi install https://github.com/958877748/chat-group-extension
```

安装后执行 `/reload` 或重启 pi 即可使用。

### 手动安装

```bash
# Windows (PowerShell)
$extDir = "$env:USERPROFILE\.pi\agent\extensions\chat-group"
New-Item -ItemType Directory -Force -Path $extDir
Copy-Item -Path "E:\pi-chat-group\chat-group-extension\index.ts" -Destination "$extDir\index.ts" -Force

# macOS / Linux
mkdir -p ~/.pi/agent/extensions/chat-group
cp /path/to/chat-group-extension/index.ts ~/.pi/agent/extensions/chat-group/index.ts
```

然后重启 pi 或使用 `/reload` 加载扩展。

## 使用方式

### 1. 命令行快捷触发

```
/chat-group 如何优化这个项目的性能？
```

### 2. 让 AI 调用工具（更灵活）

你可以直接对 pi 说：

```
请用 chat_group 工具讨论一下：如何设计这个 API 的认证机制？
```

### 3. 高级用法：自定义角色和参数

```
请用 chat_group 工具发起讨论：
- topic: 我们应该使用微服务还是单体架构？
- rounds: 3
- context_files: ["README.md", "docs/architecture.md"]
- roles:
  - name: 架构师
    personality: 你关注系统的可扩展性和长期维护成本...
  - name: 运维专家
    personality: 你关注部署复杂度、监控和故障恢复...
  - name: 成本分析师
    personality: 你关注开发和运维成本、团队效率...
```

## 参数说明

| 参数 | 类型 | 必填 | 说明 |
|------|------|------|------|
| `topic` | string | ✅ | 讨论的问题或主题 |
| `roles` | Role[] | ❌ | 自定义角色列表。不填则使用默认角色 |
| `rounds` | number | ❌ | 讨论轮数（不含评分轮）。默认 2，最大 5 |
| `context_files` | string[] | ❌ | 让 AI 先读取的背景文件路径 |
| `max_length` | number | ❌ | 每次发言最大字符数。默认 2000，范围 500-8000 |
| `model` | string | ❌ | 指定模型（格式：`provider/id`，默认用当前会话模型） |

## 默认角色

- **技术专家**：从工程实现、架构设计、性能优化角度分析
- **业务专家**：从用户需求、商业价值、产品体验角度分析
- **批判者**：发现漏洞、风险、偏见，提出反面论证
- **评委**（自动添加）：综合评价打分，给出最终结论

## 讨论流程

1. 每个角色在独立的 pi 子进程中运行（`--tools read`）
2. 第 1 轮：所有角色并行发表初步观点
3. 第 2~N 轮：所有角色基于之前的发言进行补充/反驳（并行）
4. 评委轮：评委看到完整记录后打分并给出最佳答案

## 注意事项

- 每个角色都是一个完整的 pi 子进程，会消耗独立的 API tokens
- 讨论轮数越多、角色越多，耗时和成本越高
- 子进程的 `cwd` 与当前会话一致，相对路径的文件读取正常生效
- 按 `Ctrl+C` 可以中断讨论（会终止所有子进程）

## 改进历史

### v1.0.0

- 初始版本：多角色讨论 + 评委评分
- 失败重试：子进程异常时自动重试 1 次
- 进度反馈：实时显示每个角色的发言进度和状态
- 模型格式：正确处理 provider/id 格式，避免重复斜杠
- Windows 兼容：加固子进程启动逻辑
- 资源清理：使用 `rmSync` 替代废弃的 `rmdirSync`
- 包声明：添加 `package.json` 声明依赖关系
