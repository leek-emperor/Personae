# Personae for Python

Use Python 3.10+ on the same desktop account as Personae. Run these commands from the repository root. No API key or Node runtime is needed for this client.

```sh
python -m pip install ./packages/personae-python
python -m personae
```

```python
from personae import Client

browser = Client()
print(browser.doctor()["desktopVersion"])
print(len(browser.call("list_identities")))
```

Use the identity and tab IDs you authorized. A session creates a separate owner, binds the identity and releases it on exit.

```python
with browser.session(identity_id, waitMs=1000) as call:
    title = call("get_text", {"target": tab_id, "ref": "h1"})
```

## Multi-role tasks

Use the same client for execution, status and cancellation. Release any separate sessions first. For an authorized [scenario](../../docs/scenarios.md) containing roles and steps, pass the parsed graph as `scenario`.

```python
from uuid import uuid4

run_id = str(uuid4())
run = browser.call("run_scenario", {"runId": run_id, "scenario": scenario})
print(run["state"])
receipt = browser.call("get_scenario", {"runId": run_id})
```

Each call opens a direct loopback connection. Another thread can use the same client to call `control_scenario` with `{"runId": run_id, "action": "cancel"}` during execution. The socket timeout is in seconds and can be overridden with `timeout=`. Failures raise `PersonaeError` with a `.code`. Calls never retry. After a disconnect check the receipt and page state before attempting a write again.

Use [catalog](../personae-mcp/catalog.mjs) command names and JSON keys. The desktop validates inputs. The SDK implements `doctor` via the local info endpoint. Use `client.call("load_skill", {"section": "browser"})` for identity and tab guidance or section `agents` for delegation. For a custom desktop profile set `PERSONAE_BRIDGE_FILE` to its trusted local discovery file path. Keep the file contents private.
