# Personae 0.6 · One agent. Many roles.

Support approved a refund. Did the buyer get the money? Give Codex or Claude Code separate browser identities to verify both sides. Run locally, watch each handoff, pause or take over.

[Watch the 13-second demo](docs/scenarios.mp4) · [Scenario guide](docs/scenarios.md) · [MCP, CLI and SDK](packages/personae-mcp/README.md)

![A seller, buyer and support agent following one order](docs/scenarios.webp)

**This is the v0.6 development branch.** The downloads below track the stable release. Run this branch from source to preview browser tasks.

**[Download Latest](https://github.com/leek-emperor/Personae/releases/latest)** · [macOS Apple Silicon (.dmg)](https://github.com/leek-emperor/Personae/releases/latest/download/Personae-mac-arm64.dmg) · [Windows x64 (.exe)](https://github.com/leek-emperor/Personae/releases/latest/download/Personae-windows-x64-setup.exe)

macOS builds are ad-hoc signed and not notarized. Windows builds are unsigned.

[中文](README.zh-CN.md) · [Client guide](packages/personae-mcp/README.md) · [Agent Skill](packages/personae-mcp/skills/personae/SKILL.md) · [Private relay](scripts/remote/README.md) · [0.3 verification notes](docs/v0.3.md)

Identities open inside the workspace. Switch identities in the title bar, use Detach to move a live browser to its own window and Dock to bring it back. Tabs and form state stay intact. Record actions across tabs and return to Recorder to review them.

![Workspace and appearance](docs/workspace.webp)

## Quick start

Run this branch with Node 22+ and pnpm on a desktop.

```sh
git clone --branch v0.6 https://github.com/leek-emperor/Personae.git
cd Personae
pnpm install
pnpm dev
```

Select **Try the demo → Run demo**. Three temporary profiles run a local order with no model, account or payment. **Simulate a failure** shows what happens when support approves the refund but the buyer never receives it. Open **Scenarios → New scenario** to record your own workflow.

## Browser tasks

Choose an identity, a tab and a model in **Browser tasks**. Give a text or voice instruction, review the proposed actions and pause or revise the goal while it runs. Use GPT, DeepSeek or a compatible local endpoint. Existing MCP clients can keep driving the browser directly.

[Task setup and CLI](packages/personae-harness/README.md) · [Live voice](packages/personae-harness/LIVE.md) · [Reusable tasks](packages/personae-harness/SKILL.md) · [0.6 plan](docs/v0.6.md)

## Connect an agent

Open **Connections** and pick one of [13 clients](packages/personae-mcp/README.md#desktop-setup), including OpenClaw, Hermes Agent, Cursor and Kimi Code CLI. Configure the local server and optional Skill. Restart the client with Personae running and paste the verification prompt in a fresh session. **Other MCP client** provides a portable stdio configuration. Use this checkout's client until a matching npm version ships.

Building your own agent? Try the [JavaScript / TypeScript SDK](packages/personae-mcp/README.md#javascript-and-typescript-sdk), [Python SDK](packages/personae-python/README.md) or [framework examples](examples/harnesses/README.md) for OpenAI Agents SDK, Claude Agent SDK, LangChain/LangGraph, Mastra and Vercel AI SDK.

```sh
node packages/personae-mcp/cli.mjs --help
node packages/personae-mcp/cli.mjs identity list
node packages/personae-mcp/cli.mjs schema click
# MCP stdio
node scripts/mcp-server.mjs
```

## How it works

- Each identity owns a persistent partition, tabs and popups. Use target for background work. Use [`parallel`](packages/personae-mcp/README.md#run-one-plan-across-identities) to run one plan across open identities, inspect progress and cancel individual tasks. One client controls an identity until release or idle expiry (60 seconds by default). Pausing cannot undo dispatched actions.
- Choose Skills → Start recording. Demonstrate clicks and form entry across tabs, stop, name the parameters and save. Review each replay before confirming. Use Markdown export to share. Recordings track tabs and popups but exclude iframe content and drag gestures. Review selectors and URL paths before sharing.
- The remote controller needs a private WSS relay.
- Pair ref with snapshotId. Re-observe on stale references. Prefer structured steps for act. The desktop dispatches actions directly to an identity-owned WebContents.
- The local bridge checks a per-launch token. File and script permissions default off. Protect the discovery file. Processes running as your OS user are not isolated. PERSONAE_DEBUG_CDP=1 exposes all identities and should only be used on isolated test profiles.

## Browser benchmark

Compare Personae and browser-use on 12 seeded MiniWoB++ tasks. Follow the [setup guide](bench/README.md), run `npm run bench -- --smoke` without credentials, then use `npm run bench -- --models gpt deepseek` for completion rates, latency and paired timings.

## Build & smoke

```sh
pnpm build
pnpm lint
pnpm test
node scripts/smoke.mjs
```

## Proxy per identity

Each identity can route through its own proxy — useful when you want the same site's accounts to come from different regions, or to test geo-behaviour. **You bring your own proxy** (buy it from IPRoyal / Webshare / Bright Data / whoever); Personae only provides the setting and wires it up.

- **Where it applies.** A proxy is set on the identity's `persist:` partition via `session.setProxy`, so it's genuinely per-identity — identity A can exit via a US IP while identity B exits via Japan. No proxy set means direct connection.
- **Supported.** HTTP, HTTPS and SOCKS5. You can fill the fields separately, or paste a full string like `socks5://user:pass@host:port` into the host box.
- **Authentication.** Proxies with a username/password work. Credentials **never** go into the proxy rules string (Chromium rejects `user:pass@` there); auth is answered through Electron's `login` event instead.
- **Passwords are encrypted at rest.** The password is stored via `safeStorage` (Keychain on macOS, DPAPI on Windows) in `userData/proxy-secrets.json`, never in `identities.json` and never sent back to the renderer. Where `safeStorage` is unavailable it falls back to plaintext and the UI says so.
- **Test connection.** A button fetches an IP-echo service through that identity's session and shows the actual egress IP, so you can confirm the proxy is really in effect.
- **WebRTC leak guard.** For any identity with a proxy, `setWebRTCIPHandlingPolicy('disable_non_proxied_udp')` is applied so WebRTC can't bypass the proxy and leak your real IP.

**This is not an anti-detect browser.** It changes your network exit, nothing more. Beyond the WebRTC guard above, it does **not** do fingerprint spoofing (Canvas / WebGL / UA / timezone / fonts…), so several identities on the same machine still share the same browser fingerprint. If a platform correlates accounts by fingerprint, a proxy alone won't hide that.

The proxy parsing (`parseProxyInput` / `buildProxyRules`) is a pure function in `src/main/proxy.ts` and is unit-tested, including that credentials never leak into the rules string.

## Icon

The source is `design/logo/icon.svg` — three non-overlapping coloured cards for three isolated identities, with a pointer for agent control. After editing the SVG, regenerate every platform format:

```bash
pnpm icons
```

This produces `build/icon.png` (1024), `build/icon.icns`, `build/icon.ico` and `resources/icon.png` (512, the runtime window icon).

Rendering goes through **Electron's bundled Chromium**, so rsvg-convert / Inkscape / ImageMagick aren't needed — those are usually absent from a clean environment, whereas Electron is a dependency this project has anyway. `.icns` is assembled by the system `iconutil`; `.ico` is written byte by byte.

## Releasing

Run [Build & Release](https://github.com/leek-emperor/Personae/actions/workflows/release.yml) on the intended branch. By default, both installers must be ready before the stable release becomes Latest. Single-platform and build-only runs upload artifacts to Actions. Drafts and prereleases leave Latest unchanged. Use a new version for each release.

Alternatively, push a commit starting with `release: ` on a `release/vX.Y.Z` branch matching the package version. Other branches and tags do not trigger packaging.

Run [Check](https://github.com/leek-emperor/Personae/actions/workflows/check.yml) separately for lint, type checks and tests. To publish the MCP launcher and registry metadata with a stable release, select `publish_mcp` and configure `NPM_TOKEN`.

## License

MIT — see [LICENSE](./LICENSE).

The bundled [agent-browser](https://github.com/vercel-labs/agent-browser) is Apache-2.0; copyright belongs to its authors.
