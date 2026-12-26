# Multi-role scenarios · 多角色场景

[13-second recording](scenarios.mp4) · [MCP, CLI, SDK and JSON examples](../packages/personae-mcp/README.md) · [录制说明](recording.md)

## Try it locally

1. Start Personae 0.5 and choose **Scenarios → Library → Run demo**. Three temporary identities share a simulated store. The buyer’s order ID passes to support. The final assertion runs in the buyer’s account.
2. Select **Simulate a failure** to withhold the refund. Inspect the last step, enlarge the buyer’s page and replay the run. The local demo uses a fixed plan and artificial shop response delays. It measures neither a model nor a live merchant.
3. For a real workflow, open the starting tabs in separate authorized test identities. Choose **New scenario**, assign each role a different identity and record the task. Switch between roles in the window strip. Review parameters, domains, handoffs and success conditions before saving.
4. Select a saved scenario, review each target and enter runtime inputs. Pause takes effect between steps. Takeover interrupts the selected role. It cannot undo a dispatched click. Inspect the page before resubmitting.
5. In **Connections**, choose your agent. Configure its MCP server and optional Skill, then run the local check. Restart the agent and ask it to call `doctor` and `get_scenario`. The local check alone cannot establish whether your agent loaded the configuration.

## 从录制到复用

1. 在工作台打开测试身份和入口网页。进入「多角色场景」新建场景，为每个角色绑定不同身份，再开始录制。演示身份是临时的，重新启动演示会替换它们。
2. 在不同身份间切换并完成任务，每次切换都会产生新的流程段。停止后检查步骤、选择器、入口和参数，确认再保存。单身份技能可在编辑器里查看历史版本，或复制提示词给外部 Agent 修复定位，把返回的 JSON 粘贴回来比对后再采用。
3. 同一角色按顺序执行。不同角色之间用 `dependsOn` 表达先后，无依赖的角色最多四个同时执行。每次任务最多 16 个角色、100 步、15 分钟。
4. 运行时参数使用 `${input.keyword}`。跨角色传值时，先用 `get_text` 把结果命名为 `order`，下游直接依赖该步骤，再将 `${buy.order}` 作为完整参数值。只传递业务所需的数据。步骤中的变量不能用作选择器。
5. 请求外部 Agent 执行时，先让它列出场景、确认身份与标签，执行后检查每一步。可以使用下面的提示词。

> 先用 Personae 的 doctor 和 get_scenario 检查本机已有场景，告诉我角色、目标页面、参数和可能产生的外部影响。等我确认后再用新的 runId 执行。遇到失败或未验证的步骤，停下来报告角色、步骤和原因，不要重复提交。

## Evidence and privacy · 证据与隐私

- Execution and verification are separate. A completed action marked `unverified` still needs an independent business check. If a required step fails, dependent steps are skipped. Independent branches may finish.
- Capture is optional for your own runs. The built-in demo enables it for its synthetic pages. An external plan with writes can request execution, but only the person at the desktop can opt into recording. Read-only agent runs return step status without screenshots.
- Recordings are sampled browser frames, not a full desktop video. Up to four runs are retained in memory, each limited to 400 frames or 24 MiB. Older frames may roll off. Receipts expire after 15 minutes. Export before quitting.
- HTML includes available screenshots. WebM replays sampled frames with compressed idle gaps. Markdown and JSON include step metadata only. Review all exports for sensitive information. Never enter real passwords or payment details in a demo.
- 浏览器截图可能包含页面隐私，开启前请检查目标。导出场景会将身份替换为占位绑定，导入后需要重新绑定。共享前仍要检查路径、选择器、步骤名称和描述。导入文件不会自动运行。

## Release configuration · 签名打包

The manual **Build & Release** workflow includes an opt-in **Sign installers and notarize the Mac app** switch. Use a trusted release commit. Set repository or organization secrets for the platforms you select. No signing material belongs in Git, exported scenarios, or logs.

| Platform | Signing credentials |
| --- | --- |
| macOS | `MAC_CSC_LINK` (base64 Developer ID Application P12), `MAC_CSC_KEY_PASSWORD`, `APPLE_ID`, `APPLE_TEAM_ID`, `APPLE_APP_SPECIFIC_PASSWORD` |
| Windows | `WIN_CSC_LINK` (base64 Authenticode PFX), `WIN_CSC_KEY_PASSWORD` |

Enable signing and disable release publication to validate packaging first. Missing credentials, invalid signatures or a missing macOS notarization ticket fail the signed job. Ordinary development builds and automatic release branch pushes retain the previous ad-hoc macOS and unsigned Windows behavior.
