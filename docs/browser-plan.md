# Personae 浏览器自动化提速方案

多 Agent 评审稿 · 2026-12-19 · 执行器基线 [v0.4 / e2e6b61](https://github.com/leek-emperor/Personae/commit/e2e6b6148d9a9bc0a683f47c7b024652f1efed0d)

**先减少操作次数，再减少每一步的等待。** 对列表统计，优先让本地程序一次读取目标区域、按业务 ID 汇总，只向模型返回答案。对需要改变页面的任务，一次下发有边界的计划，让浏览器在动作期间观察结果。模型负责决策，Personae 负责执行和校验。

**100 倍速度和 99% Token 降幅是同一任务的联合目标。** 目前只在特定样例的执行耗时和结果文本上观察到这个量级。尚未验证真实模型的全程耗时和总用量。

| 使用场景 | 本地 v0.4 已可用 | 拟增加 |
| --- | --- | --- |
| 外部 Agent 接入 | [通用 SKILL.md](../packages/personae-mcp/skills/personae/SKILL.md)、MCP、CLI、SDK | 桌面能力协商、按需暴露命令 |
| 大列表、重复报表 | SDK 区域读取、本地汇总 | MCP 原生聚合、复用已校验的参数化查询 |
| 搜索、录制回放 | 单页 act、人工确认后回放 | 事件等待、结果分支、断线回执 |
| 画布与图表 | 按需截图 | 针对特定客户端的增量视觉通道 |

## 1. 评审发现和实测

**300 行报表。** 本地静态页包含 250 个不同稿件 ID，有重名和重复行。目标是统计待审核的唯一稿件数。三种实现都在本地做相同的完整性检查和去重，每次均得到 125。每组预热 3 次，交替计时 20 次。

| 读取方式 | 请求数 | P50 | P95 | 若把工具原文交给模型 |
| --- | ---: | ---: | ---: | ---: |
| 逐行 get_text | 300 | 452.54 ms | 606.58 ms | 3,900 Token |
| 现有 act，分两批 | 2 | 19.83 ms | 27.15 ms | 4,208 Token |
| 现有 SDK 读取整个目标区域 | 1 | 2.63 ms | 3.76 ms | 4,199 Token |

**速度。** 区域读取加本地统计比逐行快约 172 倍，比现有批处理快约 7.6 倍。这条路径今天就能用。若原来已经在用 SDK 做同样的事，此次没有新增速度收益。

**Token。** 三种路径都可只打印 `{"review":125,"complete":true}`，共 9 Token。相对逐行原文少 99.77%。批处理本身还会增加 JSON 包装。这里用 `o200k_base` 分别编码各条响应正文，没有计入工具定义、模型输入输出、代码生成和会话历史。若任务要求所有明细，返回一个数字不算完成。即使只回 9 Token，如果每次还要重新加载 466 Token 的 Skill，单是这两项就超过了逐行原文的 1% 预算。

<details>
<summary>复现实验及计量边界</summary>

在有图形桌面的仓库根目录执行以下命令。使用临时身份和回环页面，不需要模型密钥。`js-tiktoken` 只用于离线计数。

```sh
npm run build
deps=$(mktemp -d)
npm install --prefix "$deps" --ignore-scripts js-tiktoken@1.0.21
NODE_PATH="$deps/node_modules" PERSONAE_BENCH=1 PERSONAE_COUNT_TOKENS=1 node scripts/smoke.mjs
```

[基准脚本](../scripts/bench-browser.mjs) 从页面就绪后的首次 SDK 调用开始，计至本地汇总完成。计时不含启动、导航、模型和 Token 编码。固定页面有明确的 300 行真值，不能直接把这一假设套在虚拟滚动或持续变化的列表上。测试环境为 Linux Electron / Xvfb。

</details>

<details>
<summary>点击和异步更新实验，包含后台身份的影响</summary>

一次任务的耗时大致由模型决策、工具往返、网站响应和条件满足后的检测延迟组成。批处理主要减少前两项。当前 [wait_for](../src/main/page-actions.ts) 每次未命中会等待最多 100 ms 再查，网页只需 25 ms 更新也可能要等满一轮。

在独立 worktree 用现有 [smoke 脚本](../scripts/smoke.mjs) 改造了一张本地测试页。点击后用 `setTimeout(25)` 更新文字与 `data-rev`，等待指定版本并核对读数。以下为 Linux Electron / Xvfb 下 SDK 发起点击到收到正确读数的耗时，每组预热 5 次、计时 30 次。

| 前台执行方式 | 本地桥接请求 | P50 | P95 |
| --- | ---: | ---: | ---: |
| 分别调用 click、wait_for、get_text | 3 | 109.1 ms | 111.7 ms |
| 现有 act | 1 | 106.8 ms | 108.2 ms |
| act + DOM 变化通知原型 | 1 | 30.0 ms | 31.1 ms |

原型仅替换了选择器等待，先检查、订阅 `MutationObserver`、再检查，300 ms 兜底复查。每轮读数均正确。这里没有模型推理、外网和实际业务页面，不能据此推算 Agent 整体加速倍数。

**多身份还要单独测后台。** 打开身份 B 让 A 退到后台，在 A 上跑同一原型。各预热 2 次、计时 10 次，默认节流的 P50 为 999.9 ms，实验性调用 `setBackgroundThrottling(false)` 后为 29.7 ms。该页面依赖 JS 定时器，观察器无法让网页本身提前更新。[Electron 文档](https://www.electronjs.org/docs/latest/api/web-contents#contentssetbackgroundthrottlingallowed)说明此设置影响可见性 API 和同一宿主窗口的所有页面。默认保持节流。若提供后台加速，只在用户启用且确有任务时短时使用，按宿主窗口统计使用者，最后一个任务退出、超时或接管时恢复原值。嵌入模式无法隔离影响时保持默认。

该前台样例存在至少 25 ms 的网站等待，单靠执行器理论上最多约 4.36 倍。前后台的提速比不能相乘。

</details>

## 2. 技术选择

| 路线 | 借鉴点 | Personae 的选择 |
| --- | --- | --- |
| [Anthropic PTC](https://platform.claude.com/cookbook/tool-use-programmatic-tool-calling-ptc) 与 [Cloudflare Code Mode](https://blog.cloudflare.com/code-mode-mcp/) | 程序处理依赖、循环和过滤，模型只接收必要结果 | 有代码执行环境的 Agent 直接写 SDK 脚本。纯 MCP 客户端用受限 JSON，避免在桌面端运行任意生成代码 |
| [agent-browser batch](https://agent-browser.dev/changelog) | JSON 数组一次提交，可遇错停止 | 沿用 Personae 的结构化命令。直接调用已绑定身份的 Electron 页面，省去另起 CLI、重新定位标签和同步引用 |
| [Playwright 自动等待](https://playwright.dev/docs/actionability)与[事件等待](https://playwright.dev/docs/network) | 操作前确认元素可交互，动作前布置监听 | 将「能点」和「点完已成功」分开。后者由站点业务条件确认 |
| [OpenAI Skydive](https://openai.com/index/meet-skydive/) 与 [Freefall](https://github.com/walidboulanouar/freefall) | 执行期间持续获取新状态，用户随时能打断 | 优先让本地执行器持续观察目标页，按需提供最新视觉信息 |

## 3. 外部 Agent 如何接入

按 [Agent Skills 规范](https://agentskills.io/specification) 分发一个 `personae/SKILL.md`。能发现 Skill 的宿主可以直接加载该目录。已有 MCP 的宿主用 `load_skill({"section":"personae"})` 读取同一文件。只有本机 Shell 的宿主可用 `node packages/personae-mcp/cli.mjs load_skill --section personae`。三条路径共用[接入手册](../packages/personae-mcp/README.md)。远程纯对话客户端仍需可访问 Personae 的受信执行环境。

首次连通时执行 `doctor`，选择已授权的身份，必要时打开，调用 `list_tabs` 固定 `tabId`。用只读 `act` 取得预期页面 URL 并释放租约。相同任务复用 MCP 进程或 CLI 会话。已用本地 Electron 和模拟外部宿主走通 MCP、CLI 两条路径。Codex、Claude Code、Dsh、pi 和 OpenCode 尚未分别完成实机验证。

**按需加载。** 以同一编码器计算，当前 38 个工具的紧凑定义约 3,083 Token，完整 Skill 约 466 Token，宿主可能只注入其中一部分。热路径应复用已协商的能力。拟在桌面 `/info` 返回支持的命令、计划版本及限制，客户端只凭本地目录或版本号无法确定能力。旧端缺字段就用现有命令，涉及写操作的执行路径变化应先停止。保留完整目录，支持延迟发现的客户端只取所需定义。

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

### 拟新增的计划模式

沿用 `act`，仅显式传入 `mode: "plan"` 时启用。下面的列表会标明已完成查询的稿件编号。假设初始页面尚未显示这次查询的结果。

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

### 拟新增的原生聚合

单靠分支无法省掉逐页模型调用。建议增加一个受限的 `collect` 步骤，SDK 和 MCP 共用。只支持字段投影、精确匹配、按主键去重和聚合，翻页必须显式声明且设上限。示意步骤如下。

```json
{
  "name":"collect",
  "args":{
    "rows":"#report tr[data-id]",
    "key":"data-id",
    "where":{"field":"data-state","equals":"review"},
    "reduce":"countDistinct",
    "pages":{"next":"#next","cursor":"#page-number","end":"#last-page","max":10}
  },
  "as":"review"
}
```

每页在同一次隔离环境调用中核验查询键、数据版本并读取行。页码必须前进，计数前按业务键消重。遇重复游标、键冲突、截断、版本漂移或超过预算时停止，返回 `complete:false` 与原因。只有可安全恢复时才给游标。无法证明终点就不能报精确总量。显式翻页同样经过动作校验，绝不自动重复点击。

高频任务可把验证过的只读查询保存为版本化模板。下次只传模板 ID、版本、参数和身份范围。每次重验授权、站点、页面结构和查询键，复用查询定义，不复用旧答案或元素引用。模板参数只接受数据。模板与 Agent 接入说明、需要人工确认的录制回放分开管理。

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

**核心执行逻辑。** 编译时把同一结果分支上的连续只读投影合并。在一次页面调用中验证条件、业务主键和版本并读取结果，避免校验后列表又切换。动作前先安装监听并记录基线。独立 `wait_for` 保持当前状态满足即可的语义。

```ts
for (const op of compile(plan)) {
  guard()
  const watch = op.expect ? await arm(scope, op.expect, deadline) : null
  try {
    guard()
    const value = await executeOnce(scope, op, guard, signal)
    const result = watch ? await watch.confirmAndProject(op.branches, signal) : value
    guard()
    recordVerified(op, result)
  } finally {
    await watch?.dispose()
  }
}
```

**执行边界**

- 目前 SDK 断开只停止等待响应。计划模式需把服务端截止时间、断线和接管信号从 [bridge](../src/main/agent-bridge.ts) 传至每个动作。按调用方、身份和 `runId` 保存短期回执，记录已发出、已核验或结果未知。同一请求重连只读回执，状态不明先查页面，禁止重放写入。
- 虚拟列表可能复用同一个按钮。执行前重验目标业务 ID，不能仅看按钮文案。导航后旧引用失效。新增标签复用[录制器](../src/main/recorder.ts)的来源关系和唯一匹配，无法确认时停下。
- `snapshot(since)` 仍会全页扫描。优先观察指定区域，按文档代次复用隔离环境函数。录制回放的多处固定 180 ms 等待改为结果核验和下一步可操作检查，保留人工确认。

## 5. 浏览器版 Skydive 的边界

可以先实现「浏览器一直在看，Agent 按需判断」。观察器仅在任务期间工作，普通网页依靠 DOM 事件。画布、图表等缺少语义时，先按需截取目标区域。确需连续画面时，考虑 [Electron 帧订阅](https://www.electronjs.org/docs/latest/api/web-contents#contentsbeginframesubscriptiononlydirty-callback)，只保留授权标签的最新变化帧，消费端慢就丢掉旧帧，接管时立即清空。视觉动作必须核对页面代次和画面版本。

真正让模型在动作期间持续理解画面，需要可接收连续视觉输入、支持中断的外部模型会话。单靠视频传输或现有 [MCP 工具调用](https://modelcontextprotocol.io/specification/2025-11-25/server/tools)无法保证这一点。只有在真实任务表明大量时间耗在画布判断上时，再为支持该能力的外部客户端加专用通道。

## 6. 实施和验收

1. **先验证只读任务。** 使用现有 SDK 做本地汇总，随后让纯 MCP 也可调用 `collect`。反例为第一页 r1、r2 同名，下一页重复 r2，r3 位于 50,000 字符后。按稿件计数应为 3，缺页必须说明不完整。
2. **再接入有副作用的计划。** 先完成取消传递、回执和事件等待，再开放分支和录制复用。错误身份、误读旧结果、重复提交或接管后新动作均判失败。
3. **最后用真实客户端验收。** 同一模型、页面、数据和交付要求下，分别测逐步 Agent、现有最佳 SDK 或批处理、首次生成计划和模板复用。冷启动、热运行及多次摊销分别报告。计入失败、重试和必要确认，另报纯执行耗时。覆盖短查询、长列表、跨页任务与人工接管。每种客户端先独立验证首次连通与身份释放。

对同一组任务，端到端 P50、P95 均降到基线的 1% 以内，总 Token 也降到 1% 以内，且正确率不下降，才宣称联合达标。总 Token 按各轮模型实际输入与输出累计，缓存和推理明细不重复计数。取不到用量时标记未知。若网站等待、必要推理或必需输出已超过预算，直接报告该任务的下限。
