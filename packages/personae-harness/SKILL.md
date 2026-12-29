# 复用已验证的任务

在仓库根目录执行 `npm run harness:build`。首次执行时传入 `recordSkill: true`。仅在任务完成、引擎核对页面结果且操作可唯一定位时才会返回 `result.skill`。由用户复核并选择是否保存这个对象。

模板保留来源（协议、域名、端口）、动作顺序、滚动距离和输入槽位。路径与控件的角色和名称分别使用 SHA-256 摘要。不会保存页面原文、旧元素引用、输入值、查询串或验证文本。短标签的摘要仍可能被猜出，请把模板当作私有数据。

```ts
import { createBrowserAgent } from './dist/index.mjs'
import { replaySkill } from './dist/skill.mjs'

// 用户选择固定的身份和标签页，approve 逐步展示本次匹配的控件并请求确认。
const agent = createBrowserAgent({
  identity, target, approve,
  origin: skill.origin,
  model: replaySkill(skill, ['新的收件地址'], '地址已更新')
})
const result = await agent.run('更新收件地址')
```

每次运行都创建新的回放实例。依 `fill` 的零基 `slot` 顺序提供全部参数，最后一个参数是此次操作后应新出现的文本。不要配置额外的 `planner`，这样回放不会请求模型。每个动作单独占用一次决策，另需一次决策验证结果。

回放逐步核对路径和执行历史，并在当前快照重新匹配唯一控件。路径不符、控件缺失或重名、元素列表截断、回执缺失和任务中断都需要人工检查。不要盲目重试已发出的操作。查询参数和片段不参与匹配，审批时需另行核实当前记录或账户。
