"""Only pass the discovery file path to child processes, never its contents."""
import os
from pathlib import Path
from shutil import which

script = Path(__file__).resolve().parents[2] / "scripts" / "mcp-server.mjs"
server = {
    "command": which("node") or "node",
    "args": [str(script)],
    "env": {key: os.environ[key] for key in (
        "PERSONAE_BRIDGE_FILE", "PERSONAE_APP_NAME", "XDG_CONFIG_HOME", "APPDATA"
    ) if key in os.environ},
}
