# Personae Browser Harness

直接用 Codex、Claude Code 等外部 Agent 时，继续使用 [MCP、CLI 或 SDK](../personae-mcp/README.md)，无需为 Personae 配置模型。想把一个目标交给 Personae 自己执行时，可在桌面「浏览器任务」、命令行或 Node.js 中使用同一个 TypeScript 引擎。

## 第一次使用

1. 在启动 Personae 的终端设置所选模型的环境变量，运行 `pnpm dev`。保持客户端打开。在身份中打开要操作的 HTTP(S) 标签页，确认该身份允许 Agent 访问。
2. 在「浏览器任务」中选择身份、标签和模型。面板优先显示本机已配置的模型。启动前只检查本地配置，第一次调用才会连接服务。可先试「读出当前页的标题和首段摘要，不点击任何按钮」。模型会收到目标、当前站点与路径、可见正文和控件摘要。不要把含敏感信息的页面发给不信任的服务。
3. 涉及操作时核对控件和填写内容，再批准当前批次。修改目标会作废旧决策和审批并继续运行。离开面板会取消任务、关闭语音。已发出的操作无法撤销，结果不明时先检查页面。

| 执行模型 | 必需环境变量 | 可选覆盖 |
| --- | --- | --- |
| GPT | `OPENAI_API_KEY` | `PERSONAE_GPT_MODEL` |
| DeepSeek | `DEEPSEEK_API_KEY` | `PERSONAE_DEEPSEEK_MODEL` |
| 自定义 | `PERSONAE_MODEL_URL` 和 `PERSONAE_MODEL` | `PERSONAE_MODEL_KEY`，仅回环地址允许省略 |

自定义模型需兼容 Chat Completions 与 JSON 对象输出。基础地址示例为 `http://127.0.0.1:8000/v1`，引擎会追加 `/chat/completions`。远程服务必须使用 HTTPS。桌面主进程和 CLI 各自读取启动环境中的变量。

实时语音需单独开启。GPT-Live 使用 `OPENAI_API_KEY`，Gemini 使用 `GEMINI_API_KEY`，执行模型仍需独立配置。语音服务只提交待确认的目标，桌面默认不共享画面。[语音协议与本地 MiniCPM-o](LIVE.md)

## CLI

从仓库根目录运行。下方任务使用已打开的身份和标签页，替换 `ID` 和 `TAB_ID`。

```sh
npm run harness:build
npm run agent -- --list
npm run agent -- --list --identity ID
npm run agent -- --identity ID --target TAB_ID --model deepseek --goal "列出当前页的三个商品名称"
```

可用 `--planner gpt` 指定首次决策和恢复时使用的模型，后续由 `--model` 执行。默认最多 20 次决策、每批 5 个动作、总计 120 秒，包含审批和暂停时间。用 `--steps` 和 `--timeout`（毫秒）调整。仅在允许发送页面截图时加 `--visual`。按 Ctrl+C 取消。非交互环境不会批准动作。直接运行 `node packages/personae-harness/dist/cli.mjs` 可从标准输出获取 JSON，进度写入标准错误。

## Node.js

```js
import { createBrowserAgent, configuredModel } from './packages/personae-harness/dist/index.mjs'

const agent = createBrowserAgent({
  identity: 'ID',
  target: 'TAB_ID',
  origin: 'https://example.org',
  model: configuredModel('gpt'),
  onProgress: ({ step, type }) => console.error(step, type)
})
console.log(await agent.run('概括这页的主要内容'))
```

未提供 `approve` 时仅允许读取。自定义宿主可以在 `approve(actions, context, signal)` 中用 `describeActions(actions, context)` 展示操作，等待用户明确同意后返回 `true`。信号中止时应撤下确认框。执行期间可调用 `pause()`、`resume()`、`update(newGoal)` 或 `cancel()`。跨身份并行使用独立实例。每个身份沿用原有租约和权限校验。

## 执行与验收

- 观察器与模型请求并行。每次决策只暴露当前标签页的有限正文和最多 120 个控件，URL 不含查询串和片段。模型可以请求等待、提问、完成或提交短计划。计划只允许填入、滚动和末尾一次点击。
- 审批后复查完整 URL、标题、正文和控件。网页隔离环境还会检查表单值是否变化，检查结果只返回不透明的版本标识，不向模型提供该标识或原始表单值。变化后必须重新决策。执行时仍校验原始快照，回执丢失时按操作 ID 查询。无法确定执行结果时停止，不重发。
- `done` 要求重新读取页面并匹配证据。只读回答标记为 `observed`，写入后需出现新证据才标为 `changed`。页面文本不能证明下游业务完成。需要跨角色核验时使用[多身份场景](../../docs/scenarios.md)。
- [模板复用](SKILL.md)由 SDK 选择开启。复用时在新页面重新定位，逐步审批，无需请求模型。[基线评测](../../bench/README.md)使用相同执行引擎，由网页独立判分。
