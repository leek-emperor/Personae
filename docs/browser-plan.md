# Personae 浏览器自动化提速方案

实现与验收 · 2026-12-20 · 评审时的基线 [v0.4 / e2e6b61](https://github.com/leek-emperor/Personae/commit/e2e6b6148d9a9bc0a683f47c7b024652f1efed0d)

**先减少操作次数，再减少每一步的等待。** 对列表统计，优先让本地程序一次读取目标区域、按业务 ID 汇总，只向模型返回答案。对需要改变页面的任务，一次下发有边界的计划，让浏览器在动作期间观察结果。模型负责决策，Personae 负责执行和校验。

**100 倍速度和 99% Token 降幅是同一任务的联合目标。** 目前只在特定样例的执行耗时和结果文本上观察到这个量级。尚未验证真实模型的全程耗时和总用量。

| 使用场景 | 本地 v0.4 已实现 | 使用边界 |
| --- | --- | --- |
| 外部 Agent 接入 | [通用 SKILL.md](../packages/personae-mcp/skills/personae/SKILL.md)、能力协商、精简 MCP 目录 | 需要能访问本机客户端 |
| 大列表、重复报表 | 原生聚合、分页去重、参数化只读查询 | 数据集版本或终点无法核验时停下 |
| 搜索、录制回放 | 单页计划、事件等待、条件分支、回执、跨标签录制回放 | 回放保留人工确认，单页计划不会跟随新标签 |
| 页面变化、图表 | DOM 变化通知、JPEG 变化帧、SDK 异步迭代 | 客户端决定是否发送给模型 |

## 1. 执行和回传实测

本地静态报表 300 行，含 250 个不同稿件 ID、同名稿件和重复行。四种读法都返回 125 个待审核 ID。每组预热 3 次、交替计时 20 次。表中时间为本地 SDK 从发起读取到统计完成的耗时，Token 单独计算响应正文。

| 读取方式 | 桥接请求 | P50 | P95 | 工具原始结果 Token |
| --- | ---: | ---: | ---: | ---: |
| 逐行 get_text | 300 | 238.98 ms | 257.21 ms | 3,900 |
| act 分两批 | 2 | 13.97 ms | 17.44 ms | 4,208 |
| SDK 整体读取并汇总 | 1 | 2.01 ms | 2.78 ms | 4,199 |
| 原生 collect | 1 | 1.80 ms | 2.19 ms | 57，含随机 ID，长度会变化 |

**速度。** 本轮原生聚合比逐行读取的 P50 快约 133 倍、P95 快约 118 倍。相对已有批处理，P50 快约 7.8 倍。与 SDK 整体读取相比，P50 仅快约 0.22 ms。耗时会随负载变化，集成前另一轮实测逐行读取和原生聚合的 P95 分别为 663.26 ms 和 6.95 ms，差距约 95 倍。

**回传。** 同一报表通过精简 MCP 模式实际返回 `{"state":"done","data":{"review":{"complete":true,"scope":"dom","pages":1,"count":125}}}`。按 `o200k_base` 编码为 26 Token，较逐行原文少 99.33%。SDK 仅打印计数与完整性时可降至 9 Token。模型生成、工具定义、请求、会话历史和视觉输入均未计入。这里没有测量真实模型的总账单。

<details>
<summary>复现实验及计量边界</summary>

在有图形桌面的仓库根目录执行以下命令。使用临时身份和回环页面，不需要模型密钥。`js-tiktoken` 只用于离线计数。

```sh
npm run build
deps=$(mktemp -d)
npm install --prefix "$deps" --ignore-scripts js-tiktoken@1.0.21
NODE_PATH="$deps/node_modules" PERSONAE_BENCH=1 PERSONAE_COUNT_TOKENS=1 node scripts/smoke.mjs
```

[基准脚本](../scripts/bench-browser.mjs) 从页面就绪后的首次 SDK 调用开始，计至本地汇总完成。计时不含启动、导航、模型和 Token 编码。SDK 释放身份后，脚本用精简模式启动独立 MCP 进程，校验同一页面的统计结果并计算返回文本的 Token 数。固定页面有明确的 300 行真值，不能直接把这一假设套在虚拟滚动或持续变化的列表上。测试环境为 Linux Electron / Xvfb。

</details>

<details>
<summary>点击和异步更新实验，包含后台身份的影响</summary>

一次任务的耗时大致由模型决策、工具往返、网站响应和条件满足后的检测延迟组成。批处理主要减少前两项。改造前 [wait_for](../src/main/page-actions.ts) 每次未命中会等待最多 100 ms 再查，网页只需 25 ms 更新也可能要等满一轮。

在独立 worktree 用现有 [smoke 脚本](../scripts/smoke.mjs) 改造了一张本地测试页。点击后用 `setTimeout(25)` 更新文字与 `data-rev`，等待指定版本并核对读数。以下为 Linux Electron / Xvfb 下 SDK 发起点击到收到正确读数的耗时，每组预热 5 次、计时 30 次。

| 前台执行方式 | 本地桥接请求 | P50 | P95 |
| --- | ---: | ---: | ---: |
| 分别调用 click、wait_for、get_text | 3 | 109.1 ms | 111.7 ms |
| 现有 act | 1 | 106.8 ms | 108.2 ms |
| act + DOM 变化通知原型 | 1 | 30.0 ms | 31.1 ms |

原型仅替换了选择器等待，先检查、订阅 `MutationObserver`、再检查，300 ms 兜底复查。每轮读数均正确。这里没有模型推理、外网和实际业务页面，不能据此推算 Agent 整体加速倍数。

**多身份还要单独测后台。** 打开身份 B 让 A 退到后台，在 A 上跑同一原型。各预热 2 次、计时 10 次，默认节流的 P50 为 999.9 ms，实验性调用 `setBackgroundThrottling(false)` 后为 29.7 ms。该页面依赖 JS 定时器，观察器无法让网页本身提前更新。[Electron 文档](https://www.electronjs.org/docs/latest/api/web-contents#contentssetbackgroundthrottlingallowed)说明此设置影响可见性 API 和同一宿主窗口的所有页面。默认保持节流。身份设置中可选后台加速，仅独立身份窗口在任务期间启用，最后一个任务退出、超时、移回主窗口或接管时恢复。嵌入模式保持默认。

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

**按需加载。** 默认 46 个工具的压缩 JSON 定义为 4,391 Token。对支持工具列表变化通知的宿主，启动 stdio 时设置 `PERSONAE_MCP_PROFILE=compact`，首次只展示 9 个工具，共 848 Token。用 `load_skill` 按工具名展开。`section: "parallel"` 会一起加载执行、进度和取消三个工具。完整 Skill 为 726 Token。是否全部计入模型上下文取决于宿主实现。旧端没有 `doctor.capabilities.plan` 时不要提交计划。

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

### 多身份并行

`doctor.capabilities.parallel === 1` 时，向 MCP 的 `parallel` 或 SDK 的 `client.call('parallel', input)` 传入相同的 JSON。下面的 CLI 示例只读取两个已打开身份的标题。请替换身份 ID、标签 ID 和任务 ID。

```sh
personae parallel --session report --stdin <<'JSON'
{
  "runId": "report-1",
  "identities": ["work", "team"],
  "targets": {"work": "tab-12", "team": "tab-24"},
  "concurrency": 2,
  "commands": [{"name": "get_text", "args": {"ref": "h1"}, "as": "title"}]
}
JSON
```

- 每批 1–50 个不同身份，并发数 1–8，默认 4。结果按输入顺序返回。每个身份单独计时，复用已有会话，执行结束只释放本批临时取得的会话。
- 纯读取且身份只有一个普通标签页时可省略目标。点击、填表、按键、悬停、滚动及翻页必须为所有身份指定标签和本次唯一的 `runId`。排队期间页面重载也会停止该身份的执行。不要跨身份使用快照引用。
- 复用查询时用 `templateId` 和可选 `params` 替换 `commands`。从首个身份加载只读定义，每个目标页必须与保存时同源。模板 ID 取自 `save_query`，不能用录制名称代替。
- 默认逐个报告失败。`onError: "stop"` 在发现失败后停止派发，已开始的任务继续。查看各项 `state`、`reason` 和 `unverified`，不能仅凭整批完成判断提交成功。
- 用相同客户端和显式 `runId` 调用 `parallel_status` 或 `parallel_cancel`。取消时附带 `identities` 可只停止指定身份。已发出的操作不可撤销。原始请求断开时停止后续步骤。任务结束后回执保留 15 分钟，桌面重启即失效。状态查询与重复请求只返回元数据，请保留首次响应中的 `data`。

在另一个终端使用相同的 `--session` 查看进度或取消指定身份。

```sh
personae parallel status --session report --run-id report-1
personae parallel cancel --session report --run-id report-1 --identities '["team"]'
```

### 本地循环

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

### 计划模式

沿用 `act`，仅显式传入 `mode: "plan"` 时启用。每次新任务替换示例中的 runId。下面的列表会标明已完成查询的稿件编号。假设初始页面尚未显示这次查询的结果。

```json
{
  "identity": "work",
  "target": "tab-12",
  "mode": "plan",
  "runId": "search-A17-001",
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
- `when` 仅引用最近一次已确认的结果名。未命中就跳过。条件步骤只能读取文字。多项命中或目标不唯一时停止。
- `as` 命名要返回的读数。第一步填入文字会列入 `unverified`。搜索结果命中后，响应的核心字段为 `{"state":"done","outcome":"found","data":{"status":"待审核"}}`。查无结果返回 `outcome: "empty"` 和空数据。超时单独报告，不能算查无结果。

### 原生聚合

单靠分支无法省掉逐页模型调用。计划支持受限的 `collect` 步骤，SDK 和 MCP 共用。只支持字段投影、精确匹配、按主键去重和聚合，翻页必须显式声明且设上限。示意步骤如下。

```json
{
  "name":"collect",
  "args":{
    "rows":"#report tr[data-id]",
    "key":"data-id",
    "where":{"field":"data-state","equals":"review"},
    "reduce":"countDistinct",
    "version":"#dataset-version",
    "total":"#unique-total",
    "pages":{"next":"#next","cursor":"#page-number","end":"#last-page","max":10}
  },
  "as":"review"
}
```

在每页的同一次隔离环境调用中核验数据版本、行键与字段。所有分页请求必须提供 `version`（稳定的数据集版本）和 `total`（未筛选的去重总数）选择器。数字页码从 1 连续前进。翻页后若仍显示旧行或末页缺行，在单页 4 秒期限内只重读，不重复点击。末页需有唯一结束标志，且下一页不可用。页数超限、版本漂移、键冲突或数量不符会返回 `partial`，不提供猜测的总数。未声明分页时只计当前可见 DOM，可能不覆盖虚拟列表。空列表需要明确的零总量。

用 `save_query` 保存当前身份和站点的单页只读定义，之后在计划中传 `templateId` 和 `params` 代替命令。只有 `where.equals` 可引用完整的 `{{status}}` 参数。用 `list_queries` 和 `delete_query` 管理。模板保存定义，不缓存答案。不要将秘密写进选择器或常量。录制回放仍需人工确认，详见[录制指南](recording.md)。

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

**核心执行逻辑。** 编译时把同一结果分支上的连续只读投影合并。在一次页面调用中验证条件、业务主键和版本并读取结果，避免校验后列表又切换。动作前先安装监听并记录基线。DOM 动作在派发时复查条件，保存首次匹配时的结果与读取值，直到主进程取回。原生按键和鼠标派发与页面检查之间仍有短暂间隔。独立 `wait_for` 保持当前状态满足即可的语义。

```ts
for (const op of compile(plan)) {
  guard()
  const watch = op.expect ? await arm(scope, op.expect, deadline) : null
  try {
    guard()
    const capture = watch && { id: watch.id, reads: op.branches }
    const value = await executeOnce(scope, op, guard, signal, capture)
    const result = watch ? await watch.confirm() : value
    guard()
    recordVerified(op, result)
  } finally {
    await watch?.dispose()
  }
}
```

**执行边界**

- 写入前指定唯一 `runId`。在同一客户端通过 `plan_receipt` 查看进度。SDK 的 `withSession` 使用独立身份租约，提交前保存回调中的 `receipt` 函数，取消或释放后仍可调用 `receipt(runId)`。回执在当前桌面进程保留 15 分钟。同一请求重复提交只返回回执，不重复执行。相同 ID 配不同内容会被拒绝。没有指定 ID 的纯读取不保留回执。
- 接管、断开连接、取消和超时会阻止后续动作。已发出的动作无法撤销。`unknown` 和 `unverified` 都需要核对页面。重启后或回执不可用时禁止自动重试。
- 旧引用额外校验常见的行键。计划锁定原文档、标签和 frame，跨文档操作需重新观察。录制回放按来源标签与页面关系匹配，无法唯一确认时中止。
- `snapshot(since)` 仍会扫描页面。已知目标时优先局部读取。隔离环境按文档复用函数，录制回放根据可交互条件和可选结果标记继续。

## 5. 持续观察

`watch_page` 返回当前摘要和 `cursor`。将其作为 `since` 再次调用，等待变化或超时。摘要只报告变化字段、数量和截断情况。画布任务可显式设置 `visual:true`，通过 [Electron 帧订阅](https://www.electronjs.org/docs/latest/api/web-contents#contentsbeginframesubscriptiononlydirty-callback) 返回授权标签的变化 JPEG，按比例缩放，最长边 1280 像素。光标只存摘要，不保存图片。导航后旧光标失效。

同一会话可以同时执行一个操作和一个观察。SDK 的 `watch` 异步迭代器按消费速度请求变化，支持设置次数上限与中止信号。详情见[客户端示例](../packages/personae-mcp/README.md)。视觉理解、语音对话和推理由外部客户端负责。Personae 不向模型自动上传画面。

## 6. 验收边界

Linux Electron 实测覆盖条件分支、重复执行拦截、跨页主键去重、版本漂移、查询模板、回执、断线、并行观察、视觉帧和跨标签回放。录制确认使用模拟选择。macOS、Windows 和五个外部客户端的真实模型任务仍需单独验证。

联合目标按同一任务、模型和交付要求评估，分别报告冷启动、模板复用和多次摊销。端到端 P50、P95 均降到基线的 1% 以内，总 Token 也降到 1% 以内，且正确率不下降才算达标。包含失败、重试和必要确认，缓存及推理明细避免重复计量。无模型用量数据时保持未知。
