# Personae 浏览器自动化提速方案

设计提案 · 2026-12-19 · 基于 [v0.4 / e2e6b61](https://github.com/leek-emperor/Personae/commit/e2e6b6148d9a9bc0a683f47c7b024652f1efed0d)

**让 Agent 一次描述一段能确定的操作。Personae 在本地边执行边观察，只把需要判断的结果交回去。** 先改进现有 `act` 和 `wait_for`，保留外部 Agent 负责规划。复杂循环交给 SDK，视觉流留给 DOM 无法表达的任务。

例如查找一篇稿件，Agent 先看一次页面，接着一次下发「填标题 → 搜索 → 等本次结果 → 有匹配就读状态」。查到「待审核」直接返回。出现两个同名稿件，才请 Agent 选择。发布仍是单独的决策。

## 1. 慢在哪里

一次任务的耗时大致由模型决策、工具往返、网站响应和条件满足后的检测延迟组成。批处理主要减少前两项。当前 [wait_for](../src/main/page-actions.ts) 每次未命中会等待最多 100 ms 再查，网页只需 25 ms 更新也可能要等满一轮。

在独立 worktree 用现有 [smoke 脚本](../scripts/smoke.mjs) 改造了一张本地测试页。点击后用 `setTimeout(25)` 更新文字与 `data-rev`，等待指定版本并核对读数。以下为 Linux Electron / Xvfb 下 SDK 发起点击到收到正确读数的耗时，每组预热 5 次、计时 30 次。

| 前台执行方式 | 本地桥接请求 | P50 | P95 |
| --- | ---: | ---: | ---: |
| 分别调用 click、wait_for、get_text | 3 | 109.1 ms | 111.7 ms |
| 现有 act | 1 | 106.8 ms | 108.2 ms |
| act + DOM 变化通知原型 | 1 | 30.0 ms | 31.1 ms |

原型仅替换了选择器等待，先检查、订阅 `MutationObserver`、再检查，300 ms 兜底复查。每轮读数均正确。这里没有模型推理、外网和实际业务页面，不能据此推算 Agent 整体加速倍数。

**多身份还要单独测后台。** 打开身份 B 让 A 退到后台，在 A 上跑同一原型。各预热 2 次、计时 10 次，默认节流的 P50 为 999.9 ms，实验性调用 `setBackgroundThrottling(false)` 后为 29.7 ms。该页面依赖 JS 定时器，观察器无法让网页本身提前更新。[Electron 文档](https://www.electronjs.org/docs/latest/api/web-contents#contentssetbackgroundthrottlingallowed)说明此设置影响可见性 API 和同一宿主窗口的所有页面。默认保持节流。若提供后台加速，只在用户启用且确有任务时短时使用，按宿主窗口统计使用者，最后一个任务退出、超时或接管时恢复原值。嵌入模式无法隔离影响时保持默认。

## 2. 技术选择

| 路线 | 借鉴点 | Personae 的选择 |
| --- | --- | --- |
| [Anthropic PTC](https://platform.claude.com/cookbook/tool-use-programmatic-tool-calling-ptc) 与 [Cloudflare Code Mode](https://blog.cloudflare.com/code-mode-mcp/) | 程序处理依赖、循环和过滤，模型只接收必要结果 | 有代码执行环境的 Agent 直接写 SDK 脚本。纯 MCP 客户端用受限 JSON，避免在桌面端运行任意生成代码 |
| [agent-browser batch](https://agent-browser.dev/changelog) | JSON 数组一次提交，可遇错停止 | 沿用 Personae 的结构化命令。直接调用已绑定身份的 Electron 页面，省去另起 CLI、重新定位标签和同步引用 |
| [Playwright 自动等待](https://playwright.dev/docs/actionability)与[事件等待](https://playwright.dev/docs/network) | 操作前确认元素可交互，动作前布置监听 | 将「能点」和「点完已成功」分开。后者由站点业务条件确认 |
| [OpenAI Skydive](https://openai.com/index/meet-skydive/) 与 [Freefall](https://github.com/walidboulanouar/freefall) | 执行期间持续获取新状态，用户随时能打断 | 优先让本地执行器持续观察目标页，按需提供最新视觉信息 |

## 3. 一份契约，两种执行方式

**今天就能用。** 已打开身份后，把下面的 JSON 交给 MCP 的 `act`，或通过 `personae batch --stdin` 传入。示例假设当前在第一页，身份、标签 ID 和选择器按实际页面替换。已通过 CLI 的 `--dry-run` 参数校验。

```json
{
  "identity": "work",
  "target": "tab-12",
  "commands": [
    {"name":"click","args":{"text":"下一页"}},
    {"name":"wait_for","args":{"selector":"#results[data-page='2'][aria-busy='false']"}},
    {"name":"get_text","args":{"ref":"#results .total"}}
  ]
}
```

只等 `#results` 很容易读到第一页。这里把第二页和加载完成都写进条件。已有 `act` 支持单页最多 200 步，同一 frame 连续读取可合并，每组最多 32 条。

**需要循环时，直接用现有 SDK。** 下例让外部 Agent 写一次 Node.js 脚本，从第一页出发，汇总第 2 至 5 页的标题。假设页面结构已知，每行一个标题。每页仍有一次本地桥接请求，模型只需读取最终计数。在本地模拟页上已跑通，4 页共 8 行，去重后 5 条。

<details>
<summary>展开查看可运行的分页示例</summary>

使用 [SDK](../packages/personae-mcp/client.mjs) 时，先打开目标身份，从标签列表取得实际 ID，再在可访问本机桥接的环境执行。

```js
import { createClient } from '@leek-emperor/personae-mcp'

const client = createClient()
const identity = 'work'
const target = 'tab-12'
const summary = await client.withSession(identity, async ({ batch }) => {
  const titles = new Set()
  for (let page = 2; page <= 5; page++) {
    const { results, interrupted } = await batch([
      { name: 'click', args: { text: '下一页' } },
      { name: 'wait_for', args: { selector: `#results[data-page="${page}"][aria-busy="false"]` } },
      { name: 'get_text', args: { ref: '#results .titles' } }
    ], { target })
    if (interrupted || results?.length !== 3) throw Error('请核对页面后再继续')
    for (const title of results[2].split('\n')) if (title.trim()) titles.add(title.trim())
  }
  return { unique: titles.size }
})
console.log(summary)
```

</details>

**拟新增的计划模式。** 沿用 `act`，仅显式传入 `mode: "plan"` 时启用。下面的列表会标明已完成查询的稿件编号。假设初始页面尚未显示这次查询的结果。

```json
{
  "identity": "work",
  "target": "tab-12",
  "mode": "plan",
  "commands": [
    {"name":"fill","args":{"label":"稿件编号","text":"A17"}},
    {
      "name":"click","args":{"text":"搜索"},
      "expect":{
        "found":{"selector":"#results[data-query='A17'][data-state='ready'] [data-id='A17']"},
        "empty":{"selector":"#results[data-query='A17'][data-state='empty']"}
      }
    },
    {"when":"found","name":"get_text","args":{"ref":"#results [data-id='A17'] .status"},"as":"status"}
  ]
}
```

- `expect` 声明动作可能产生的互斥结果。只有一个新结果命中才继续。点击前条件已成立时，要求明确的新版本或先做只读检查，避免旧结果冒充成功。
- `when` 仅引用最近一次已确认的结果名。未命中就跳过。首版限定条件步骤为只读。多项命中或目标不唯一时停止。
- `as` 命名要返回的读数。成功只返回 `{"state":"done","outcome":"found","data":{"status":"待审核"}}`。查无结果返回 `outcome: "empty"` 和空数据。超时单独报告，不能算查无结果。

首版只加入上述三个字段和模式开关。无需通用表达式、嵌套循环、字符串插值或新的 MCP 工具。网页文本始终作为数据。旧请求保留原有返回格式。

## 4. 架构与执行过程

```mermaid
flowchart TD
  A[外部 Agent] --> B[MCP / CLI / SDK]
  B --> C[命令预检与身份租约]
  C --> D[主进程执行计划]
  D --> E[操作指定标签与 frame]
  E --> F[DOM 变化与导航事件]
  F -->|条件成立| D
  D -->|完成或需要决策| G[结果或局部页面状态]
  G --> A
  H[人工接管] -->|中止| D
```

1. **预检全计划。** 在 [catalog.mjs](../packages/personae-mcp/catalog.mjs) 定义扩展，统一生成客户端类型。校验所有分支、结果名、定位器及步数。计划只接受结构化白名单，拒绝脚本、文件操作、嵌套批次和步骤内改身份。同步更新 `load_skill`，引导 Agent 已知目标时优先批量执行。
2. **绑定执行范围。** [runtime.ts](../src/main/runtime.ts) 经 [sessions.ts](../src/main/sessions.ts) 只取一次租约。锁定实际 WebContents、frame 与文档代次。将 JSON 规范化为「操作、等待条件、读取投影」调用序列，复用 [page-actions.ts](../src/main/page-actions.ts) 的 `operate` 与合并读取逻辑。每步直接调用内部函数，避免重复进入调度器。
3. **按变化唤醒。** [page-world.ts](../src/main/page-world.ts) 在隔离环境中监听目标区域的[节点、文本及属性变化](https://developer.mozilla.org/en-US/docs/Web/API/MutationObserver)，合并同一轮通知，只复查相关条件。[page-context.ts](../src/main/page-context.ts) 处理导航、frame 销毁和对话框。纯样式变化等未触发 DOM 通知的情况保留低频复查。主进程控制总截止时间，避免后台计时器被冻结。
4. **只返回必要信息。** 成功按 `as` 投影。异常返回停止步骤、动作是否已发出、未满足的条件及少量候选。复用 `snapshot(since)` 获取可交互元素差量，另读目标区域的普通文本。旧快照失效则在当前授权范围内重新取局部状态。日志只留步骤、耗时和错误码，不写入表单值及页面正文。

核心执行伪代码如下。观察器在操作前就绪并记录基线，避免漏掉同步变化。命中后读取时再核对同一业务标识，避免列表重新渲染导致串读。独立的 `wait_for` 只要求当前状态满足，保留已有语义。

```ts
for (const step of plan.steps) {
  guard()
  if (step.when && step.when !== outcome) continue
  const watch = step.expect ? await arm(scope, step.expect, deadline) : null
  try {
    guard()
    const value = await operateOnce(scope, step, guard)
    if (watch) outcome = await watch.confirmNewResult(signal)
    guard()
    if (step.as) data[step.as] = bounded(value)
  } finally {
    await watch?.dispose()
  }
}
```

等待期间监听接管与取消信号。动作发出后若发生超时、弹框或断线，标记为「结果未确认」，保留已核验步骤，禁止自动重放点击。恢复时先核对当前页面。导航后销毁旧引用，只有声明了预期导航并匹配目标时才重新绑定。首版遇新标签先停，后续复用[录制回放](../src/main/recorder.ts)的来源标签和新页面匹配逻辑，绝不自动改用当前活动页。录制导出时可让用户为关键点击补上「看到什么算成功」，复用同一等待器。

## 5. 浏览器版 Skydive 的边界

可以先实现「浏览器一直在看，Agent 按需判断」。观察器仅在任务期间工作，普通网页依靠 DOM 事件。画布、图表等缺少语义时，先按需截取目标区域。确需连续画面时，考虑 [Electron 帧订阅](https://www.electronjs.org/docs/latest/api/web-contents#contentsbeginframesubscriptiononlydirty-callback)，只保留授权标签的最新变化帧，消费端慢就丢掉旧帧，接管时立即清空。视觉动作必须核对页面代次和画面版本。

真正让模型在动作期间持续理解画面，需要可接收连续视觉输入、支持中断的外部模型会话。单靠视频传输或现有 [MCP 工具调用](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)无法保证这一点。只有在真实任务表明大量时间耗在画布判断上时，再为支持该能力的外部客户端加专用通道。

## 6. 实施和验收

先把事件等待接入现有 `wait_for`，让旧客户端和录制链路能逐步受益。接着增加计划模式与精简返回，最后依据实际数据评估后台加速和视觉通道。

用相同 Agent、模型和站点对比逐步调用、现有批处理、计划模式。覆盖搜索命中与空结果、分页汇总、弹框与人工接管，分别记录前后台的端到端 P50/P95、模型往返数、返回字节和任务正确率。已知搜索流程应在首次观察后一次调用完成，出现歧义则停止。验收底线是无误读旧结果、无重复提交、接管后无新动作。真实客户端与网站跑完前，不给出整体提速承诺。
