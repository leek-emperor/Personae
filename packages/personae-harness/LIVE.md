# 实时语音与浏览器任务

在仓库根目录执行 `npm run harness:build`。以下路径相对于 `packages/personae-harness`。实时模型负责对话，网页任务由绑定身份和标签页的 BrowserAgent 执行。两者可以使用不同的模型。

## 云端对话

1. 用户先选身份、标签页和服务商，再明确开启麦克风。告知用户媒体会发往该服务商，连接可能产生费用。只有另行同意共享画面时才传入视频轨。桌面端只请求音频。
2. 可信主进程或服务端从本地读取对应密钥，调用 `dist/live/server.mjs` 的 `exchangeOffer(provider, offer, apiKey, signal)`。校验调用方和服务商，只返回 SDP answer。不要记录密钥、SDP、转写或原始响应。
3. 渲染端从 `dist/live/index.mjs` 导入 `connectLive`，传入专用媒体轨、音频元素和受限的宿主回调。以下示例假设 `task` 是已绑定目标的 IPC 接口，`confirm` 是支持 AbortSignal 的本地确认框。

```ts
const session = connectLive({
  provider,
  microphone,
  speaker: new Audio(),
  exchange: (offer, signal) => task.exchange(provider, offer, signal),
  host: {
    confirm,
    start: async goal => (await task.run(goal)).state,
    update: goal => task.control('update', goal),
    pause: () => task.control('pause'),
    cancel: () => task.control('cancel')
  }
})
await session.ready
```

启动或修改任务都要显示完整目标并确认。修改前先暂停，拒绝或超时后保持暂停。新的请求会撤销旧确认；关闭确认框时应拒绝请求。目标确认不替代网页操作审批。`start` 要等任务结束再返回可朗读的状态，禁止转发网页内容和异常详情。

- [GPT-Live 1.2](https://developers.openai.com/api/docs/guides/live-delegation?delegation-mode=client) 用客户端委托。委托事件没有任务文本，适配器只消费最近 5 秒内仍有更新的用户转写，转写缺失时请用户重述。回复通过 `session.commentary.append` 返回。
- [Gemini Live Duplex 1](https://aistudio.google.com/docs/live-api/live-interactions) 只暴露 `browser_task`，接受 `task`、`pause` 和 `cancel`。用 `call_id` 匹配结果。长任务期间模型可能提前口播结论，以客户端最终回执为准。

本地按钮可直接调用 `await session.pause()` 或 `await session.cancel()`，无需等待语音识别。这两个操作仍保留对话。退出、切换目标或停止共享时调用 `session.close()`，立即停止媒体并请求取消任务。断线不会重连或重放。`await session.closed` 仅表示是否收到服务商结束确认，已发出的网页操作仍需核对。

## 本机 MiniCPM-o

单独启动 [MiniCPM-o Demo](https://github.com/OpenBMB/MiniCPM-o-Demo/blob/main/docs/en/api/duplex.md)，从 `dist/live/minicpm.mjs` 导入 `connectMiniCPM({ origin, onResult })`。`origin` 仅允许回环 WebSocket，例如 `ws://127.0.0.1:8080`。确认本机服务可信后再授权采集。

等待 `ready`，每秒调用 `send(samples)` 传入 16 kHz 单声道的 16000 个 Float32 样本。显式配置 `video: true` 后可附加一帧 Base64 JPEG。`onResult` 收到助手文本、24 kHz 音频的 Base64 和结束标记。由宿主负责采集和播放，退出时停止采集、调用 `close()` 并等待 `closed`。该协议没有结构化工具委托，助手回复不会触发网页操作。
