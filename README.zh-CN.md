# Personae 0.6 · 一个 Agent，多个角色

客服批准了退款，买家真的收到钱了吗？让 Codex 或 Claude Code 在不同浏览器身份间传递订单号，分别验证每一端的结果。Personae 在本机执行，支持查看现场、暂停和接管。

[观看 13 秒实录](docs/scenarios.mp4) · [场景指南](docs/scenarios.md) · [MCP、CLI 与 SDK](packages/personae-mcp/README.md)

![商家、买家与客服协作完成一笔退款](docs/scenarios.webp)

**这是 v0.6 开发分支。** 下方下载指向最新正式版。体验新功能请运行本分支源码。

**[下载最新版](https://github.com/leek-emperor/Personae/releases/latest)** · [macOS Apple Silicon (.dmg)](https://github.com/leek-emperor/Personae/releases/latest/download/Personae-mac-arm64.dmg) · [Windows x64 (.exe)](https://github.com/leek-emperor/Personae/releases/latest/download/Personae-windows-x64-setup.exe)

macOS 安装包采用临时签名，未经 Apple 公证。Windows 安装包未签名。

[English](README.md) · [接入手册](packages/personae-mcp/README.md) · [Agent Skill](packages/personae-mcp/skills/personae/SKILL.md) · [自动化提速方案](docs/browser-plan.md) · [录制指南](docs/recording.md) · [自托管中继](scripts/remote/README.md) · [0.3 验收记录](docs/v0.3.md)

身份默认在主窗口内打开。通过顶栏切换身份，选择「独立窗口」拆出，再用「移回主窗口」恢复内嵌。页面和表单会保留。录制过程中可跨标签页操作，点击「返回录制」检查步骤。

![工作台和外观设置](docs/workspace.webp)

## 从源码开始

运行后选择「体验多角色演示」→「运行演示」。商家、买家、客服使用临时身份操作本地虚拟订单，无需注册、模型或 API Key。「模拟故障」会在买家验收时发现退款未到账。试用后，可在「多角色场景」中新建场景并录制自己的流程。

使用 Node 22+、pnpm 和图形桌面。执行 `pnpm install` 和 `pnpm dev`。添加身份后在浏览器里登录网站。

## 浏览器任务

在「浏览器任务」里选择身份、标签页和模型，用文字或语音提出目标。执行中可以暂停、修改目标，逐批确认操作。支持 GPT、DeepSeek 和本机兼容服务。外部 Agent 原有的直连方式保持不变。

[配置与 CLI](packages/personae-harness/README.md) · [实时语音](packages/personae-harness/LIVE.md) · [复用任务模板](packages/personae-harness/SKILL.md) · [0.6 计划](docs/v0.6.md)

## 连接外部 Agent

在「连接与配置」里选择[支持的 13 个客户端](packages/personae-mcp/README.md#desktop-setup)之一，点击一键配置，可同时安装 Skill。保持 Personae 运行，重启客户端，在新会话中粘贴验证提示词，确认它能返回可用身份数量。模型密钥由外部客户端管理。

- **本机接入**支持 Codex、Claude Code、OpenClaw、Hermes Agent、Cursor、Kimi Code CLI、Google Antigravity、GitHub Copilot CLI、VS Code Copilot、Qwen Code、Dsh、pi 和 OpenCode。其他 stdio 客户端可复制通用 JSON。
- **OpenClaw 远程网关**需要先配对本机节点。选择「远程网关 · 只读」，在本机执行 `openclaw node restart`。该入口仅提供连接检查和身份列表，返回 ID、名称与打开状态。
- **自行开发**可以使用 [JavaScript / TypeScript SDK](packages/personae-mcp/README.md#javascript-and-typescript-sdk)、[Python SDK](packages/personae-python/README.md) 或 [5 组框架示例](examples/harnesses/README.md)。开发分支请使用仓库内配套的 MCP 和 CLI。

```sh
node packages/personae-mcp/cli.mjs --help
node packages/personae-mcp/cli.mjs identity list
node packages/personae-mcp/cli.mjs schema click
# MCP stdio
node scripts/mcp-server.mjs
```

## JavaScript / TypeScript SDK

在仓库根目录执行 `npm run sdk:pack`，把生成的安装包放到自己的 Node.js 项目中，运行 `npm install ./leek-emperor-personae-mcp-0.6.0.tgz`。建议使用 Node.js 22.13+。类型声明随包提供，无需单独启动 MCP 服务。

```js
import { createClient } from '@leek-emperor/personae-mcp'

const client = createClient()
console.table(await client.listIdentities())

// 换成已授权的身份 ID。通过 session.listTabs() 查看实际标签页 ID。
await client.withSession('work', async (session) => {
  const page = session.tab('tab-12')
  const result = await page.plan({
    commands: [
      { name: 'get_text', args: { ref: 'h1' }, as: 'title' },
      { name: 'get_url', as: 'url' }
    ]
  })
  if (result.state === 'done') console.log(result.data.title)
})
```

`withSession` 结束时会释放身份。多个身份执行相同流程用 `client.parallel()`，不同角色接力用 `client.runScenario()`。原来的 `client.call()` 仍然可用。

## 工作方式

- 每个身份独立存储登录状态。标签页和弹窗归属同一身份。通过 target 指定后台页面。
- 用 [`parallel`](docs/browser-plan.md#多身份并行) 一次对多个已打开身份执行同一计划。默认并发 4，可按身份查看进度、取消任务和核对结果。
- 同一身份单客户端独占，默认空闲 60 秒后释放。控制台可暂停、接管和恢复。已送达页面的动作无法撤回。
- 在技能面板录制点击和表单，编辑参数、保存、回放或导出 Markdown。
- 使用 snapshotId 和 ref 一起定位。页面变化后重新观察。act 只支持受限操作，优先使用结构化步骤。
- 主进程通过本机令牌验证调用。脚本和文件授权默认关闭。发现文件只应由可信客户端读取。同一系统用户下的进程不构成安全隔离。调试用 PERSONAE_DEBUG_CDP=1 会暴露所有身份，仅限隔离测试环境。

## 浏览器基线测试

用同一套 MiniWoB++ 任务对比 Personae 和 browser-use。按[运行指南](bench/README.md)安装独立依赖后，执行 `npm run bench -- --smoke` 验证环境，再用 `npm run bench -- --models gpt deepseek` 比较准确率和任务耗时。

## Build & smoke

```sh
pnpm build
pnpm lint
pnpm test
node scripts/smoke.mjs
```

## 每身份代理

每个身份都能走各自的代理 —— 适合让同一站点的账号来自不同地区，或测试地域行为。**代理由你自备**（去 IPRoyal / Webshare / Bright Data 等买），Personae 只提供设置入口并把它接上。

- **作用范围。** 代理通过 `session.setProxy` 设在该身份的 `persist:` partition 上，是真正的每身份粒度 —— 身份 A 可从美国 IP 出口，身份 B 从日本。不配则直连。
- **支持。** HTTP / HTTPS / SOCKS5。可分字段填，也可把整串 `socks5://user:pass@host:port` 粘进「主机」框。
- **认证。** 支持带账密的代理。凭据**绝不进** proxyRules 字符串（Chromium 不认 `user:pass@`），认证走 Electron 的 `login` 事件回填。
- **密码加密存储。** 密码经 `safeStorage`（macOS 走 Keychain、Windows 走 DPAPI）存到 `userData/proxy-secrets.json`，绝不进 `identities.json`、也绝不回传渲染层。`safeStorage` 不可用时降级明文并在界面提示。
- **测试连接。** 一个按钮用该身份的 session 请求 IP 回显服务，显示实际出口 IP，确认代理是否生效。
- **WebRTC 防泄漏。** 配了代理的身份会应用 `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')`，防止 WebRTC 绕过代理泄漏真实 IP。

**这不是反检测浏览器。** 它只改变网络出口。除上面的 WebRTC 防护外，**不做**任何指纹伪造（Canvas / WebGL / UA / 时区 / 字体…），所以同一台机器上的多个身份仍共享同一套浏览器指纹。若平台靠指纹关联账号，仅靠代理是藏不住的。

代理解析（`parseProxyInput` / `buildProxyRules`）是 `src/main/proxy.ts` 里的纯函数，有单测覆盖，包括「凭据绝不泄漏进 rules 字符串」。

## 图标

图标源文件是 `design/logo/icon.svg`（三张互不相交的彩色卡片代表三个隔离身份，指针代表 agent 操控）。改完 SVG 后重新生成各平台格式：

```bash
pnpm icons
```

会产出 `build/icon.png`（1024）、`build/icon.icns`、`build/icon.ico` 和 `resources/icon.png`（512，运行时窗口图标）。

生成走的是 **Electron 内置 Chromium**，不需要 rsvg-convert / Inkscape / ImageMagick —— 这些工具在干净环境里通常都没有，而 Electron 是本项目必然存在的依赖。`.icns` 用系统 `iconutil` 打包，`.ico` 直接按格式拼字节。

## 发布

在 [Build & Release](https://github.com/leek-emperor/Personae/actions/workflows/release.yml) 选择分支并运行。默认同时打包 macOS Apple Silicon 和 Windows x64，两个安装包齐全后发布为 Latest。单平台或关闭发布时，只在 Actions 中保留安装包。草稿和预发布不会替换 Latest。已经发布的版本不会被覆盖。

也可以从 `release/vX.Y.Z` 分支推送以 `release: ` 开头的提交触发发布，版本必须与 `package.json` 一致。普通分支和标签推送不会触发打包。

[Check](https://github.com/leek-emperor/Personae/actions/workflows/check.yml) 独立执行代码检查和测试。需要发布 MCP 包时再手动勾选 `publish_mcp`，并配置 `NPM_TOKEN`。

## License

MIT，见 [LICENSE](./LICENSE)。

捆绑的 [agent-browser](https://github.com/vercel-labs/agent-browser) 采用 Apache-2.0，版权归其作者所有。
