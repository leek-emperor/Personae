import type { IdentityState } from '../../preload/types'
import type { Lang } from './i18n'

/** Let the local MCP server provide live names and schemas after setup. */
export function buildAgentPrompt(
  identities: IdentityState[],
  lang: Lang,
  title: string,
  path: string,
  snippet: string
): string {
  const config = `${title} · ${path}\n\n${snippet}`
  if (lang === 'zh') {
    return `请连接本机运行的 Personae 多身份浏览器。使用下方配置，保留其他配置项。使用应用自带的运行时。

${config}

重新加载 MCP 后，先用 doctor 诊断连接，再用 list_identities 查看可用身份。${identities.length ? '向我确认可用的身份。' : '目前还没有身份，请提醒我在应用中添加。'}连接验证期间无需打开网页。

执行任务时
- 用身份 ID 指定账号。通过 open_identity 打开窗口，必要时用 list_tabs 确认 target。不要根据页面标题推测身份。
- 先用 snapshot 观察，点击或填写时将 ref 与同一份快照的 snapshotId 一起传入。页面变化后重新检查，避免重复提交。
- 多角色任务先加载 load_skill({section:'scenario'})，用 get_scenario 检查角色与步骤，再用 run_scenario 执行。
- 通过 list_skills 和 get_skill 查找已录制的流程。用 load_skill({section:'act'}) 查看批量操作说明。
- 登录或授权需要我处理时调用 request_takeover，等待我交还控制权。任务结束后调用 release_session。`
  }
  return `Connect to the local Personae browser using the setup below. Preserve unrelated settings and use the bundled runtime.

${config}

Reload MCP and run doctor, then list_identities. ${identities.length ? 'Confirm the available identities.' : 'Remind me to create an identity in Personae.'} Keep setup read-only after configuration.

When running a task
- Use identity IDs. Call open_identity, then list_tabs for a target when needed. Never infer identity from a page title.
- Observe with snapshot. Pair every ref with its original snapshotId. If stale, check the new state before retrying.
- For multiple roles, load_skill({section:'scenario'}), inspect with get_scenario and execute with run_scenario.
- Discover recordings with list_skills and get_skill. Use load_skill({section:'act'}) for batch syntax.
- Use request_takeover for sign-in or approval and wait for me to return control. Call release_session when finished.`
}
