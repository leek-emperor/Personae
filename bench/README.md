# Personae × browser-use 基线

用同一模型、同一组网页、同一份任务指令比较两套执行方式。首版选取 MiniWoB++ 的 12 个文本交互任务。只测本地合成数据，结果不能直接当作完整 MiniWoB++ 榜单成绩或真实网站成功率。

## 运行

需要图形桌面、Node.js 22+、pnpm、Python 3.12 和 Chrome 或 Chromium。在仓库根目录运行。无需启动日常使用的 Personae，也无需配置 MCP。

```sh
pnpm install
npm run build:app
npm run harness:build
python3.12 -m venv bench/.venv
source bench/.venv/bin/activate
python -m pip install -r bench/requirements.txt
npm run bench -- --smoke
```

Windows PowerShell 用 `py -3.12 -m venv bench/.venv` 和 `.\bench\.venv\Scripts\Activate.ps1`。Linux 无桌面时可以用 `xvfb-run -a npm run bench -- --smoke`。如果 browser-use 找不到 Chrome，可设置环境变量 `BENCH_CHROME` 为浏览器可执行文件的绝对路径。

`--smoke` 用脚本代替模型，分别在真实浏览器中点击一次，验证两条执行链和网页判分。不会发起模型请求或计算模型成绩。修改桌面或 Harness 代码后，请分别重新执行对应的构建命令。

把密钥放在环境变量 `OPENAI_API_KEY` 和 `DEEPSEEK_API_KEY` 中。只运行一个模型时只需设置对应的密钥。以下命令会产生 API 费用。

```sh
# 先用两道题验证模型接入，共 4 次任务
npm run bench -- --models gpt --tasks click-button enter-text

# 2 个模型 × 2 个 harness × 12 个任务 × 3 个种子，共 144 次任务
npm run bench -- --models gpt deepseek --seed 42 --seeds 3 --steps 10 --timeout 90

# 只测一组，或查看可选任务
python -m bench --models deepseek --harnesses browser-use --tasks read-table-2
python -m bench --help
```

默认使用 gpt、两套 harness、所有 12 题和一个种子。每题最多 10 次模型请求，每次最多 5 个动作，任务限时 90 秒。为减少机器负载的影响，试次串行执行，按题目和种子轮换先后顺序。相同的网页种子不保证模型输出相同。准备对外引用时建议扩大种子数，并记录机器、浏览器版本、模型快照和测试日期。

## 本地打断延迟

从仓库根目录运行，不需要桌面、Python 或 API 密钥。

```sh
npm run harness:build
npm run bench:interrupt -- 100
```

数字表示每组采样次数。脚本运行实际的任务控制器与决策循环，使用内存中的模拟页面、租约和延迟回复。在推理、审批和等待页面变化三个阶段分别修改目标或取消任务，输出各组 P50/P95 毫秒数。修改从调用 `update` 计到新目标首次请求决策，取消从调用 `cancel` 计到任务结束。旧回复随后返回时仍不得发出操作，否则脚本失败。这些数字不含桌面交互、真实浏览器、网络或模型推理延迟，不能用作用户感知响应时间。

## 模型配置

[models.json](models.json) 提供 GPT 和 DeepSeek 示例。可另建 JSON 文件并传入 `--config /path/to/models.json --models my-model`。模型接口需兼容 OpenAI Chat Completions 和 JSON 对象输出。只允许本机模型省略 `api_key_env`。

```json
{
  "my-model": {
    "model": "your-model-id",
    "base_url": "https://gateway.example.com/v1",
    "api_key_env": "GATEWAY_API_KEY",
    "parameters": { "temperature": 0 }
  }
}
```

同一别名在两边复用完全相同的请求参数。按供应商支持情况可设置 `temperature`、`top_p`、`seed`、`max_tokens`、`max_completion_tokens`、`reasoning_effort`、`response_format`，或在 `extra_body` 配置 `thinking` 和 `reasoning`。配置会写进报告，勿在文件或 URL 填入密钥。任务说明与网页观察会发给所选模型。

## 如何读结果

每次在 `bench/results/<UTC 时间>/` 生成独立目录，可用 `--out` 修改父目录。

- `report.md` 按模型和 harness 展示通过率、10 秒和 30 秒内的成功率、首次交互 P50、成功耗时 P50/P95、超时数、双方共同成功的速度、请求数、Token 中位数和分题成绩。Token 对比只包含双方所有请求均有用量的配对，表中单列有效配对数。
- `summary.json` 保存汇总指标、初始种子、参数、代码版本与依赖版本。只比较 `complete: true` 的非 smoke 运行。
- `trials.jsonl` 每完成一次任务就写一行，含任务、种子、初始状态摘要、原始奖励、模型调用次数、供应商返回的总 token 数、准备时间和耗时。缺失的用量为 null。

准确率以全部任务为分母，只有页面首次终止时的原始奖励等于 1 才通过。部分正确、错误提交、主动结束但未完成、用尽调用次数和超时都算失败。模型自称完成不会得分。鉴权、限流、环境启动、页面不匹配等错误会停止运行，保留已写结果并以非零状态退出。

计时从页面、浏览器和执行进程就绪开始，到本地服务收到第一次终止事件为止，包括观察、模型推理、网络和动作执行。另记准备时间，排除关闭浏览器的耗时。`first_input_ms` 是任务区域第一次点击或输入的估计耗时。用总耗时减去页面从首次交互到终止的时间，含本地事件传输延迟，只汇总成功且捕获到交互的样本。P50 为中位数，P95 使用最近秩。比较速度时，先看准确率和限时成功率，再看同模型、同题、同种子、同页面且双方都成功的样本。逐对计算 browser-use 耗时除以 Personae 耗时，取中位数。大于 1 表示 Personae 更快。没有共同成功样本时不报倍数。

## 测量范围和选型

- [MiniWoB++](https://miniwob.farama.org/content/reward/) 1.1.0 提供任务 HTML、题目生成器和判分逻辑。本地服务设为 test 模式，按种子启动任务，对两边隐藏会不断变化的计时面板，延长网页自带的人类倒计时，改用统一的外部时限。两边核对题干和任务区 HTML 的摘要。覆盖按钮、链接、复选框、单选、输入、表格、算术和站内搜索。0.6 两组同步用双字段填表题 `read-table-2` 替换 `login-user`，保持密码字段必须人工接管的规则。和旧版本对比时只选共同题目。
- [WebArena-Verified](https://github.com/ServiceNow/webarena-verified) 可用业务状态和请求记录评估复杂任务，需要另行部署与复位站点。[WebVoyager](https://arxiv.org/abs/2401.13919) 覆盖真实网站，页面变化和开放式判分会影响复现。这两套未接入本次基线。
- Personae 组运行[正式 TypeScript 引擎](../packages/personae-harness/src/engine.mts)，通过 SDK 在单个会话内观察、规划并执行。仅本地合成题自动批准操作。Python 通过标准输入输出传递模型消息和原始回复，负责统一调用预算和外部判分。browser-use 组使用 [0.13.14](https://pypi.org/project/browser-use/0.13.14/) 的 Agent 和 Chrome，限定为页面交互工具。[1.x 的 Python 执行模式](https://docs.browser-use.com/open-source/agent) 可直接运行代码，本次固定在能限制工具集的 0.13.14。
- 双方均使用独立临时资料目录、纯文本观察、同一模型适配器，无网页脚本执行工具、外部裁判或备用模型。两边的提示词、观察格式、动作封装与浏览器内核存在差异，成绩反映整套接入方式。单独测浏览器指令开销请使用原有的 `PERSONAE_BENCH=1 node scripts/smoke.mjs`。
