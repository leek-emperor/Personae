# Personae 0.4

[English](README.md) · [接入手册](packages/personae-mcp/README.md) · [Agent Skill](packages/personae-mcp/skills/personae/SKILL.md) · [自动化提速方案](docs/browser-plan.md) · [录制指南](docs/recording.md) · [自托管中继](scripts/remote/README.md) · [0.3 验收记录](docs/v0.3.md)

身份默认在主窗口内打开。通过顶栏切换身份，选择「独立窗口」拆出，再用「移回主窗口」恢复内嵌。页面和表单会保留。录制过程中可跨标签页操作，点击「返回录制」检查步骤。

![工作台和外观设置](docs/workspace.webp)

## 从源码开始

使用 Node 22+、pnpm 和图形桌面。执行 pnpm install、pnpm dev。添加身份并登录网站。在「连接与配置」选择 Codex、Claude Code、Dsh、pi 或 OpenCode，点击一键配置。保持 Personae 运行，重启所选客户端，复制验证提示词到新会话。配置完成后无需在 Personae 中填写模型密钥。分支开发期间优先用仓库内的客户端，已发布的旧版 npm 包不兼容新版桥接。


```sh
node packages/personae-mcp/cli.mjs --help
node packages/personae-mcp/cli.mjs identity list
node packages/personae-mcp/cli.mjs schema click
# MCP stdio
node scripts/mcp-server.mjs
```

## 工作方式

- 每个身份独立存储登录状态。标签页和弹窗归属同一身份。通过 target 指定后台页面。
- 用 [`parallel`](docs/browser-plan.md#多身份并行) 一次对多个已打开身份执行同一计划。默认并发 4，可按身份查看进度、取消任务和核对结果。
- 同一身份单客户端独占，默认空闲 60 秒后释放。控制台可暂停、接管和恢复。已送达页面的动作无法撤回。
- 在技能面板录制点击和表单，编辑参数、保存、回放或导出 Markdown。
- 使用 snapshotId 和 ref 一起定位。页面变化后重新观察。act 只支持受限操作，优先使用结构化步骤。
- 主进程通过本机令牌验证调用。脚本和文件授权默认关闭。发现文件只应由可信客户端读取。同一系统用户下的进程不构成安全隔离。调试用 PERSONAE_DEBUG_CDP=1 会暴露所有身份，仅限隔离测试环境。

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

两个工作流都**只能手动触发**（`workflow_dispatch`），不会因为 push 或打 tag 自动跑。

到 GitHub 的 **Actions** 页面选择工作流 → **Run workflow**：

| 工作流              | 用途                        | 参数                                                                                |
| ------------------- | --------------------------- | ----------------------------------------------------------------------------------- |
| **Build & Release** | macOS + Windows 打包并创建 Release | 版本号（可留空）、平台（all / macos / windows）、是否建 Release、是否预发布 |
| **Check**           | lint + typecheck + 打包冒烟 | 是否跑打包                                                                          |

Release 以**草稿**形式创建，确认产物无误后再手动点 Publish。若 tag 已存在，会往已有 Release 追加文件（`--clobber` 覆盖同名），重跑不会直接失败。

发布不走 electron-builder 自带的 publish（`electron-builder.yml` 里 `publish: null`），而是由一个汇总 job 用 `gh release upload` 统一上传。原因是三个平台并发时各自去创建同一个 Release 会互相覆盖。

CI 上 macOS 产物同样是 adhoc 签名。要正式签名，在仓库 Secrets 里配 `CSC_LINK` / `CSC_KEY_PASSWORD`，并把 `electron-builder.yml` 的 `notarize` 改为 `true`。

## License

MIT，见 [LICENSE](./LICENSE)。

捆绑的 [agent-browser](https://github.com/vercel-labs/agent-browser) 采用 Apache-2.0，版权归其作者所有。
