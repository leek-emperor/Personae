# Personae 0.4

[中文](README.zh-CN.md) · [Client guide](packages/personae-mcp/README.md) · [Agent Skill](packages/personae-mcp/skills/personae/SKILL.md) · [Private relay](scripts/remote/README.md) · [0.3 verification notes](docs/v0.3.md)

Identities open inside the workspace. Switch identities in the title bar, use Detach to move a live browser to its own window and Dock to bring it back. Tabs and form state stay intact. Record actions across tabs and return to Recorder to review them.

![Workspace and appearance](docs/workspace.webp)

## From source

Use Node 22+, pnpm and a graphical desktop. Run pnpm install and pnpm dev. Add an identity, sign in and choose Codex, Claude Code, Dsh, pi or OpenCode in Connections. Click Configure, leave Personae running, restart the selected client and paste the verification prompt in a new session. Use this checkout's client until a matching npm version ships.


```sh
node packages/personae-mcp/cli.mjs --help
node packages/personae-mcp/cli.mjs identity list
node packages/personae-mcp/cli.mjs schema click
# MCP stdio
node scripts/mcp-server.mjs
```

## How it works

- Each identity owns a persistent partition, tabs and popups. Use target for background work. Use [`parallel`](packages/personae-mcp/README.md#run-one-plan-across-identities) to run one plan across open identities, inspect progress and cancel individual tasks. One client controls an identity until release or idle expiry (60 seconds by default). Pausing cannot undo dispatched actions.
- Choose Skills → Start recording. Demonstrate clicks and form entry in one tab, stop, name the parameters and save. Review each replay before confirming. Use Markdown export to share. Recordings exclude popups, iframe content and drag gestures. Review selectors and URL paths before sharing.
- The remote controller needs a private WSS relay.
- Pair ref with snapshotId. Re-observe on stale references. Prefer structured steps for act. The desktop dispatches actions directly to an identity-owned WebContents.
- The local bridge checks a per-launch token. File and script permissions default off. Protect the discovery file. Processes running as your OS user are not isolated. PERSONAE_DEBUG_CDP=1 exposes all identities and should only be used on isolated test profiles.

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

Both workflows are **manual only** (`workflow_dispatch`) and never run on push or tag.

Go to **Actions** on GitHub, pick a workflow, then **Run workflow**:

| Workflow            | Purpose                                 | Inputs                                                                                   |
| ------------------- | --------------------------------------- | ---------------------------------------------------------------------------------------- |
| **Build & Release** | Build macOS + Windows, create a Release | version (optional), platform (all / macos / windows), create release, prerelease |
| **Check**           | lint + typecheck + packaging smoke test | whether to run packaging                                                                 |

The Release is created as a **draft**; review the assets, then hit Publish yourself. If the tag already exists, assets are appended to it (`--clobber` overwrites same-named files), so re-runs don't just fail.

Publishing does not use electron-builder's own publish step (`publish: null` in `electron-builder.yml`); a single aggregation job uploads everything with `gh release upload` instead, because three platforms running in parallel would otherwise each try to create the same Release and clobber one another.

When the **Build & Release** workflow creates a release, it also publishes the
version-matched `@leek-emperor/personae-mcp` stdio launcher to npm and then
publishes `server.json` with the official `mcp-publisher` CLI. Set the
repository `NPM_TOKEN` secret (an npm automation token with permission to
publish that public package) before the first release; MCP Registry
authentication uses GitHub OIDC and needs no separate secret.

macOS artifacts from CI are adhoc-signed too. For real signing, add `CSC_LINK` / `CSC_KEY_PASSWORD` to the repository secrets and set `notarize` to `true` in `electron-builder.yml`.

## License

MIT — see [LICENSE](./LICENSE).

The bundled [agent-browser](https://github.com/vercel-labs/agent-browser) is Apache-2.0; copyright belongs to its authors.
