# Personae · MCP, CLI and SDK

All three clients use one command catalog and one local desktop connection. Install and start [Personae](https://github.com/leek-emperor/Personae) v0.3 or newer, then create a browser identity. The npm client needs Node 20+. The app also bundles its own MCP runtime.

## MCP

Select a [supported client](#desktop-setup) in Connections and click Configure, or configure a stdio client with command `npx` and arguments `["-y", "@leek-emperor/personae-mcp"]`. Each process gets its own session. Run `doctor` once, then `list_identities`. The desktop mediates agent actions and human approvals.

## Portable Agent Skill

Use `load_skill` section `browser` for account selection, tab reuse, safe handoff and recovery. Section `agents` exposes delegated work in compact mode. Use the same client and lease for the whole task. The desktop requests confirmation before sending page data to a configured provider.

```js
await client.withSession('work', async (session) => {
  const { id } = await session.spawnAgent({ target: 'tab-12', model: 'custom', goal: 'Read the visible delivery date' })
  let worker
  do {
    worker = await session.waitAgent({ id })
  } while (worker.state === 'running')
  console.log(worker.state, worker.message)
})
```

Copy the [personae skill directory](skills/personae/SKILL.md) into your agent's skill search path. The desktop also ships it under `Resources/skills/personae/`. A host without skill discovery can call `load_skill` with `{"section":"personae"}` over MCP to read the same Markdown. The CLI returns the Markdown as a JSON string via `personae load_skill --section personae`. Use `list_skills` for recorded browser workflows.

The agent needs local tool access under the same OS account. With a matching package installed, launch `personae-mcp` as a stdio subprocess or use the CLI below. Neither path requires editing client configuration. Keep the same MCP process or CLI session for the whole task.

## CLI

Install with `npm install -g @leek-emperor/personae-mcp`. For a local checkout, substitute `node packages/personae-mcp/cli.mjs` for `personae` from the repository root.

```sh
personae --help
personae schema click
personae identity list
# Replace "work" with the ID you chose. Give each parallel task a unique session.
export PERSONAE_SESSION=report-1
personae open --identity work
personae tab list --identity work
personae snapshot --identity work --json
personae get_text --identity work --ref main
personae session release --identity work
```

Every MCP name is a CLI command. `personae <tool> --help` prints its flags. Hyphenated flags such as `--snapshot-id` correspond to JSON keys like `snapshotId`. Use `--args` for JSON or `--stdin` to keep text out of shell history. Success prints JSON to stdout. Errors print JSON to stderr and exit nonzero. The CLI defaults to its parent process for session continuity. Pass `--session ID` across shells or use the environment variable above.

```sh
personae act --identity work --stdin <<'JSON'
{"commands":[{"name":"wait_for","args":{"selector":"main"}},{"name":"get_text","args":{"ref":"main"}}]}
JSON
personae skill list --identity work
personae session release --identity work
```

## JavaScript and TypeScript SDK

The SDK runs in Node.js under the same OS account as the desktop. It connects directly to the local bridge. No model, running MCP process or runtime dependency is required. Use Node 22.13+ for both ESM and CommonJS.

For the 0.6 development branch, run `npm run sdk:pack` in a checkout with dependencies installed. In your own project, install the resulting archive with `npm install ./leek-emperor-personae-mcp-0.6.0.tgz`. The package ships its TypeScript declarations. No separate types package is needed.

Save this example as `read.mjs` and run `node read.mjs` to see available identities. Open the intended identity in Personae, then run `node read.mjs <identity-id>` to see its tabs. Add the tab ID to read its heading.

```js
import { createClient } from '@leek-emperor/personae-mcp'

const client = createClient({ clientName: 'Report reader' })
const [identity, target] = process.argv.slice(2)

if (!identity) {
  console.table((await client.listIdentities()).map(({ id, name, isOpen }) => ({ id, name, isOpen })))
} else {
  await client.withSession(identity, async (session) => {
    if (!target) {
      console.table((await session.listTabs()).map(({ tabId, title }) => ({ tabId, title })))
      return
    }
    const page = session.tab(target)
    const heading = await page.getText({ ref: 'h1' })
    console.log(heading)
  })
}
```

The same example works in a TypeScript `.mts` file. For CommonJS, use `const { createClient } = require('@leek-emperor/personae-mcp')` and wrap asynchronous work in an async function.

| Scope | Example | Lifetime |
| --- | --- | --- |
| Client | `client.doctor()`, `client.parallel(input)`, `client.runScenario(input)` | Keep one client per task, including status and cancellation calls. |
| Session | `session.openIdentity()`, `session.listTabs()`, `session.runSkill({ skillId })` | `withSession` acquires one identity and releases it when the callback settles. |
| Tab | `page.snapshot()`, `page.batch(commands)`, `page.plan({ commands })`, `page.watch({ limit: 3 })` | Bound to a specific target inside the session. Closing that tab invalidates the handle. |

Every catalog command has a camelCase method. For example, `client.listIdentities()` and `client.call('list_identities')` are equivalent. Arguments use the same keys as MCP. Pass `{ signal }` after the arguments to cancel. For a custom local profile, pass `bridgeFile` to `createClient` instead of changing the process environment.

```ts
import { createClient, PersonaeError, type BrowserTab } from '@leek-emperor/personae-mcp'

async function readReport(page: BrowserTab) {
  const result = await page.plan({
    commands: [
      { name: 'get_text', args: { ref: 'h1' }, as: 'title' },
      { name: 'get_url', as: 'url' }
    ]
  })
  if (result.state !== 'done') throw Error(result.reason ?? result.state)
  return result.data
}

const client = createClient()
try {
  const report = await client.withSession('work', (session) => readReport(session.tab('tab-12')))
  console.log(report.title)
} catch (error) {
  if (error instanceof PersonaeError) console.error(error.code, error.hint)
  throw error
}
```

Replace both example IDs. Use `withSession` for single-identity work. A direct client call such as `client.openIdentity({ identity })` can acquire its own lease. Release that lease with `client.releaseSession({ identity })` before starting a scoped session. Never retry an interrupted write without checking its receipt and page state.

## Workflow guide

| Goal | Commands |
| --- | --- |
| Pick an account | `list_identities` → `open_identity` → `check_account` |
| Read another tab | `list_tabs` → `snapshot` with `target` |
| Coordinate different roles | `run_scenario` → `get_scenario` / `control_scenario`, then `save_scenario` |
| Run one plan across identities | `parallel` → `parallel_status` or `parallel_cancel` |
| Avoid stale actions | Supply `snapshotId` with an `@eN` ref. Request a diff with `since`. |
| Hand off sign-in | `request_takeover` → wait for the person → `get_session_status` |
| Replay a recording | `list_skills` → `get_skill` → `run_skill` with local confirmation |
| Finish | `release_session` |

A discovery file provides the local loopback URL and authorization token. Keep that file private. Set `PERSONAE_BRIDGE_FILE` only for a custom local profile. If the desktop restarts, refresh your list of identities and tabs before continuing.

## Diagnose and plan

Run `personae doctor` to check the desktop connection. Validate the shape of a batch before running it with the following command.

```sh
personae batch --identity work --dry-run --args '{"commands":[{"name":"get_text","args":{"ref":"main"}}]}'
```

Dry runs do not inspect the page or guarantee that a target exists. In the SDK, use the client above to scope a lease to one task. Replace `work` with the identity ID.

```js
const result = await client.withSession('work', async ({ call, batch }) => {
  await call('open_identity')
  return batch([
    { name: 'wait_for', args: { selector: 'main' } },
    { name: 'get_text', args: { ref: 'main' } }
  ])
})
```

Await all calls inside the callback. Pass `{ waitMs: 5000, signal: controller.signal }` as the third argument to `withSession` to cancel queuing and in-flight requests. Cancellation cannot undo actions already sent to the page. The client attempts release even on failure. A failed batch can leave earlier page changes in place. Inspect the page before retrying.

Each `withSession` uses its own owner. Save the callback's `receipt` function before sending a plan. After cancellation or release, `await receipt(runId)` can still check its status without opening a new session. Other scoped calls end with the callback.

## Run one plan across identities

Check `doctor.capabilities.parallel === 1`. Choose 1–50 distinct, authorized, open identity IDs. Replace the example IDs with values from `list_identities` and `list_tabs`. Pass the same JSON to MCP `parallel`, SDK `client.call('parallel', input)`, or the CLI.

```sh
personae parallel --session report --stdin <<'JSON'
{
  "runId": "daily-1",
  "identities": ["work", "team"],
  "targets": {"work": "tab-12", "team": "tab-24"},
  "concurrency": 2,
  "commands": [{"name": "get_text", "args": {"ref": "h1"}, "as": "title"}]
}
JSON
```

- **Scope.** Use plan steps with CSS selectors. Snapshot refs belong to one page. Only omit a target for a read on an identity with a single ordinary tab. Interactions (including hover and scroll) and pagination require explicit targets for every identity and a fresh `runId`. To reuse a saved query, replace `commands` with `templateId` and optional `params`. The first identity supplies the definition. Each target must match its saved origin.
- **Scheduling.** Concurrency defaults to 4 and accepts 1–8. `timeoutMs` applies per identity. Failures are isolated by default. With `onError: "stop"`, active tasks finish and queued work is skipped after a failure. The desktop releases temporary leases. Release any leases you already held separately.
- **Progress.** Supply a fresh `runId` up front. From another shell run `personae parallel status --session report --run-id daily-1` or `personae parallel cancel --session report --run-id daily-1`. In MCP or SDK call `parallel_status` or `parallel_cancel` with `{"runId":"daily-1"}` on the same client. To stop specific identities, add `--identities '["team"]'` or include `"identities":["team"]` in the cancellation request. In-flight actions can take time to settle. Poll until the run leaves `running`. The desktop keeps metadata for explicit run IDs for 15 minutes after completion, or until it exits. These calls and duplicate submissions return metadata only. Keep the original response and check each entry in `results` for `state`, `data` and `unverified`. Verify interrupted writes on the page before retrying.

## Coordinate different roles

Requires Personae 0.5 and `doctor.capabilities.scenario === 1`. In compact mode call `load_skill` with `{"section":"scenario"}` to reveal all four tools. Bind roles to distinct open identities and stable tab IDs from `list_tabs`. In this example the seller reads the order number and the buyer waits until that text appears. Replace the IDs and selectors with your approved test environment.

```json
{
  "runId": "orders-1",
  "scenario": {
    "name": "Order visible to buyer",
    "roles": {
      "seller": {"identity": "shop", "target": "tab-12"},
      "buyer": {"identity": "customer", "target": "tab-15"}
    },
    "steps": [
      {"id": "read", "role": "seller", "commands": [
        {"name": "get_text", "args": {"ref": "#order-number"}, "as": "number"}
      ]},
      {"id": "verify", "role": "buyer", "dependsOn": ["read"], "commands": [
        {"name": "wait_for", "args": {"text": "${read.number}", "timeoutMs": 10000}}
      ]}
    ]
  }
}
```

Submit the same JSON using MCP `run_scenario`, SDK `client.call('run_scenario', input)` or the CLI.

```sh
personae scenario run --session orders --stdin --dry-run < run.json
personae scenario run --session orders --stdin < run.json
# From another shell using the original session
personae scenario get --session orders --run-id orders-1
personae scenario control --session orders --run-id orders-1 --action pause --role buyer
personae scenario control --session orders --run-id orders-1 --action resume --role buyer
```

- Up to 16 roles and 100 steps. Each step uses plan `commands` with literal CSS, or a recorded `skillId` with `params` and optional one-based `from` / `to`. Each skill replay requires local confirmation. Inspect the target site, expected transfers and actions before approving. Independent steps run concurrently across up to four roles. Explicitly declare all dependencies. Failed steps skip descendants.
- Put a full `${stepId.output}` from a direct dependency's named `get_text`, or `${input.key}` from `scenario.inputs`, in `fill.text`, `select.value`, `wait_for.text` or a skill parameter. Values never become commands or selectors. Keep sensitive data out of titles, selectors, saved fields and exports.
- `save_scenario` takes `{"scenario": ...}` without inputs. Parameterize all form values first. `get_scenario` without arguments lists saved scenarios. Use `{"name":"Order visible to buyer"}` to inspect one, then run with `{"runId":"orders-2","name":"Order visible to buyer"}` and optional top-level `roles` (complete replacement) or `inputs`. Use fresh bindings after tabs change. Offline validation cannot resolve saved names.
- A run waits for completion and cancels on client disconnect or after 15 minutes. Use the same client and `runId` for progress or control. Pause takes effect between steps. Cancel interrupts work and cannot undo dispatched actions. Check each step's `reason` and `outcome`. A completed action without a business condition is not proof of success. Use `expect` markers or explicit verification steps. Receipts contain metadata only and expire 15 minutes after completion or at app exit. Check interrupted actions on the page before retrying.

## Browser plans

Check `doctor.capabilities` once per connection. Use `act` with `mode: "plan"` when `plan` is 1. Pin an identity **ID** and a tab **ID** from `list_tabs`. On older desktops, keep using structured batches. Never silently replay writes on a different client or tab.

```sh
personae batch --session report-1 --stdin <<'JSON'
{
  "identity": "work", "target": "tab-12", "mode": "plan",
  "commands": [{
    "name": "collect", "as": "review",
    "args": {
      "rows": "#report tr[data-id]", "key": "data-id",
      "where": {"field": "data-state", "equals": "review"},
      "reduce": "countDistinct"
    }
  }]
}
JSON
personae release_session --identity work --session report-1
```

- **Results.** Check `state`, then `data.review.complete` and `scope`. A DOM count covers only visible matching rows in the rendered document. For a full report provide a `total` selector with the unfiltered unique count. Empty results require a visible zero. Pagination requires both `version` (stable dataset marker) and `total` alongside `pages: {next, cursor, end, max}`. Start numeric cursors at 1, render each cursor and its rows together and hide or disable Next on the last page. A partial result cannot establish a count.
- **Branches.** Attach `expect: {found: {selector: "#loaded"}}` to a click, fill, select or press. Follow immediately with `{"name":"get_text","args":{"ref":"#status"},"when":"found","as":"status"}`. Use new, unique conditions tied to the operation. The page must stay in the same document. Read `outcome` and `data.status`. Use `load_skill` sections `plan` and `collect` for details.
- **Receipts.** Choose a fresh `runId` before a write. On interruption request `plan_receipt` with identity and run ID through the same client. For 15 minutes while the desktop stays running, repeating the identical request with that ID returns metadata only. Different inputs conflict. `unverified` lists dispatched steps without a confirmed outcome. Inspect the page after unknown results, expired receipts, restarts or any interruption. A completed plan alone does not establish a successful submission.
- **Reusable queries.** Call `save_query` with identity, target and named read commands. Only `get_url`, CSS `get_text` and single-page `collect` are supported. Use `"equals":"{{status}}"` for a parameter. Supply `templateId` and `params: {"status":"review"}` in place of commands for later plans on the same identity and origin. Definitions are stored locally. Keep secrets out of them. Manage them with `list_queries` and `delete_query`.
- **Live observations.** Call `watch_page` with identity and target. Pass the returned cursor as `since` for the next change. Set `visual: true` only for authorized screen content. This sends a JPEG of the tab to the caller. A single observer can overlap the same owner's actions. Stop or abort it when done.

```js
await client.withSession('work', async ({ watch }) => {
  for await (const update of watch({ target: 'tab-12', limit: 10, timeoutMs: 2000 })) {
    console.log(update.fields)
  }
})
```

For MCP hosts that refresh their tool list after notifications, set `PERSONAE_MCP_PROFILE=compact` on the stdio process. It starts with nine tools. Use `load_skill` with a tool's name as the section to reveal it. Section `parallel` reveals execution, progress and cancellation together. Successful single-page counts without an explicit run ID return only state and named data. Other hosts can keep the default full catalog.

### Desktop setup

The app registers a user-scoped stdio server named `personae`. It uses the bundled runtime and backs up existing files before updating them. Check the paths shown before installing. **Restore or remove** manages the server and Skill separately. Restore is available for the last backed-up change while the file still matches. Backups in Personae’s `mcp-backups` directory can contain other credentials. Keep them private. Reconfigure after moving the app.

Restart the client. To verify the live connection, ask the client to run `doctor` and `list_identities`. An empty list is valid. Model credentials stay with the external client.

| Client | Default configuration | Check |
| --- | --- | --- |
| Codex | `~/.codex/config.toml` | `codex mcp get personae` |
| Claude Code | `~/.claude.json` | `claude mcp list` from a trusted project |
| OpenClaw | `~/.openclaw/openclaw.json` | Settings → MCP |
| Hermes Agent | `~/.hermes/config.yaml` | `hermes mcp test personae` |
| Cursor | `~/.cursor/mcp.json` | Settings → Tools & MCP |
| Kimi Code CLI | `~/.kimi-code/mcp.json` or the existing legacy `~/.kimi/mcp.json` | `/mcp` |
| Google Antigravity | `~/.gemini/config/mcp_config.json` | `agy mcp list` |
| GitHub Copilot CLI | `~/.copilot/mcp-config.json` | `copilot mcp list` |
| VS Code Copilot | Shared Copilot configuration, or `Code/User/mcp.json` under the system application settings folder for legacy Local sessions | MCP: List Servers |
| Qwen Code | `~/.qwen/settings.json` | `/mcp` |
| DeepSeek Harness (Dsh web) | `~/.dsh/profiles/web/cordis.patch.yml` | Run `dsh web --dump-config` locally and check the `mcp-manager` entry, then restart `dsh web`. |
| pi with built-in MCP | `~/.pi/agent/mcp.json` | Run `pi mcp list` and use `/reload` in existing sessions. |
| OpenCode | `~/.config/opencode/opencode.json` or existing `opencode.jsonc` | Run `opencode mcp list`. |

Close Dsh before setup. When editing manually, merge the Personae entry into the existing manager's servers to preserve other services. Keep configuration dumps private. Paths follow environment settings available to the desktop process, including `CODEX_HOME`, `CLAUDE_CONFIG_DIR`, `DSH_HOME`, `PI_CODING_AGENT_DIR`, `OPENCODE_CONFIG`, `XDG_CONFIG_HOME`, `OPENCLAW_CONFIG_PATH`, `OPENCLAW_STATE_DIR`, `HERMES_HOME`, `KIMI_CODE_HOME` and `COPILOT_HOME`.

For another local client, choose **Other MCP client** and copy the JSON. You can also copy the setup prompt or the bundled `SKILL.md`. Keep the command, arguments and environment together. In a remote editor, the stdio process needs to run on the computer hosting Personae. Never copy the bridge token or forward debugging ports.

#### OpenClaw node

For a trusted, already paired [node host](https://docs.openclaw.ai/nodes/mcp-and-skills), select **Remote gateway · Read-only** on the Personae computer. Restart the node with `openclaw node restart`. This creates a separate `nodeHost.mcp.servers.personae` entry. The launcher passes `--discovery-only`, so only `doctor` and `list_identities` are callable through that entry. The latter returns ID, name and open status. The setting does not restrict other entries or permissions you already granted to OpenClaw. Choose **Local** when the agent runs on this machine and needs browser actions.
