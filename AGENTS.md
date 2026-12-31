# Personae 开发约定

Personae 为外部 Agent 提供可接管的浏览器。外部客户端可以直接驱动浏览器。可选的任务规划与模型接入放在 `packages/personae-harness`，共用 SDK 和身份租约。桌面端负责身份隔离、授权、执行和录制。

## 修改入口

- **公共 Skill**：身份选择、多站点标签页、审批、恢复和子任务协作规则统一维护在 `packages/personae-mcp/skills/personae/SKILL.md`。行为变化时同步更新操作示例。内置 Agent 读取 shared 段生成的规则，外部客户端可用 `load_skill` 获取。运行 `npm run mcp:sync` 和 `npm run mcp:check`，不要手改命令索引或 `browser-rules.mts`。
- **外部命令**：在 `packages/personae-mcp/catalog.mjs` 定义参数，MCP、CLI、SDK 和本地桥接共用这份契约。桌面执行从 `src/main/runtime.ts` 的 `dispatch` 进入。修改契约后运行 `npm run mcp:sync` 和 `npm run mcp:check`，检查生成差异。SDK 实现见 `packages/personae-mcp/sdk.mts`。修改后运行 `npm run sdk:build`，不要手改生成的 `client.mjs`、`client.d.mts` 和 `commands.d.mts`。
- **桌面控制**：权限、人工接管、录制管理等本地操作留在主进程。新增 IPC 时同步 `src/preload/index.ts` 和 `src/preload/types.ts`，不要把本地控制加入外部命令目录。
- **客户端接入**：配置格式和路径见 `src/main/mcp-clients.ts`，文件写入集中在 `src/main/mcp-setup.ts`。保留其他配置，变更前备份，重复配置应无变化。验证时隔离用户目录和各客户端的配置路径。

## 执行边界

- 网页操作复用 `src/main/sessions.ts` 的会话检查。按身份和目标标签页执行，目标失效时不要回退到当前活动页。人工接管后停止自动操作。
- 元素引用与原始 `snapshotId` 配对。页面变化后重新观察。点击、提交或回放中断时先核对已完成的步骤，避免重复执行。
- 修改录制或导出时，用虚构数据检查草稿、导出文件和日志，确保没有密码、令牌或 Cookie。保留已有录制的可读性。

## 按改动验证

- 代码改动运行 `npm run typecheck` 和 `npm run lint`。优先复用现有检查，只为容易复发的边界问题补回归用例。
- 涉及桥接、会话或页面执行时，在图形桌面运行 `npm run build` 后执行 `node scripts/smoke.mjs`。该脚本使用临时身份和本地网页。
- 界面改动用 `pnpm dev` 走通受影响的操作，检查中英文、深浅色和最小窗口宽度。区分配置已写入、MCP 已连接和真实任务已完成。

## 桌面界面

- 基础控件复用 `src/renderer/src/components/ui` 中的 shadcn/ui 组件。主题映射集中在 `src/renderer/src/assets/theme.css`，用已有的 `radix-ui` 聚合依赖。原生 dialog 内的下拉菜单要挂载到当前 dialog。
- 窗口切换应移动现有 IdentityHost，保留标签页和表单状态。涉及窗口或录制时，验证录制中拆出和移回，再回到起始标签页执行回放。
