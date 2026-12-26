"""Local Personae client. The desktop validates commands against its own catalog."""

import json
import os
import re
import sys
from contextlib import contextmanager
from http.client import HTTPConnection, HTTPException
from pathlib import Path
from typing import Any, Callable, Iterator
from uuid import uuid4


class PersonaeError(RuntimeError):
    def __init__(self, message: str):
        super().__init__(message)
        self.code = message.partition(":")[0]


def _discovery_file() -> Path:
    explicit = os.getenv("PERSONAE_BRIDGE_FILE")
    if explicit:
        return Path(explicit).expanduser().absolute()
    home = Path.home()
    if sys.platform == "darwin":
        base = home / "Library" / "Application Support"
    elif sys.platform == "win32":
        base = Path(os.getenv("APPDATA") or home / "AppData" / "Roaming")
    else:
        base = Path(os.getenv("XDG_CONFIG_HOME") or home / ".config")
    return base / (os.getenv("PERSONAE_APP_NAME") or "Personae") / "agent-bridge.json"


def _endpoint(path: Path) -> tuple[int, str]:
    try:
        info = json.loads(path.read_text(encoding="utf-8"))
    except OSError:
        raise PersonaeError("NO_BRIDGE: Start Personae or check PERSONAE_BRIDGE_FILE.") from None
    except ValueError:
        raise PersonaeError("INVALID_BRIDGE") from None
    if not isinstance(info, dict):
        raise PersonaeError("INVALID_BRIDGE")
    match = re.fullmatch(r"http://127\.0\.0\.1:([1-9][0-9]{0,4})", str(info.get("bridgeUrl")))
    token = info.get("token")
    if not match or int(match[1]) > 65535 or not isinstance(token, str) or not re.fullmatch(
        r"[0-9a-f]{64}", token
    ):
        raise PersonaeError("INVALID_BRIDGE")
    return int(match[1]), token


class Client:
    """One owner per task. Concurrent calls may share this object to control a running scenario."""

    def __init__(self, *, bridge_file: str | Path | None = None, client_id: str | None = None):
        self.bridge_file = Path(bridge_file).absolute() if bridge_file else _discovery_file()
        self.client_id = str(uuid4()) if client_id is None else client_id
        if (not isinstance(self.client_id, str) or not self.client_id.strip()
                or len(self.client_id) > 160):
            raise ValueError("client_id must contain 1–160 characters")

    def _request(self, body: bytes | None, timeout: float) -> dict:
        # Re-read on restart. No proxy, redirects, shared socket or automatic retries.
        port, token = _endpoint(self.bridge_file)
        connection = HTTPConnection("127.0.0.1", port, timeout=timeout)
        try:
            method, path = ("GET", "/info") if body is None else ("POST", "/command")
            headers = {"Authorization": f"Bearer {token}", "Content-Type": "application/json"}
            connection.request(method, path, body, headers)
            response = connection.getresponse()
            if 300 <= response.status < 400:
                raise PersonaeError("INVALID_BRIDGE: Redirect refused.")
            data = json.loads(response.read())
            if not isinstance(data, dict):
                raise PersonaeError("INVALID_BRIDGE")
            if response.status != 200 or data.get("error"):
                message = str(data.get("error") or f"BRIDGE_HTTP_{response.status}")
                raise PersonaeError(message.replace(token, "[redacted]"))
            return data
        except (OSError, HTTPException, ValueError):
            raise PersonaeError("BRIDGE_UNAVAILABLE: Check task state before retrying.") from None
        finally:
            connection.close()

    def doctor(self, *, timeout: float = 4) -> dict:
        info = self._request(None, timeout)
        if not isinstance(info.get("version"), str):
            raise PersonaeError("INVALID_BRIDGE")
        return {
            "connected": True,
            "desktopVersion": info["version"],
            "capabilities": info.get("capabilities", {}),
        }

    def call(self, name: str, args: dict | None = None, *, timeout: float | None = None) -> Any:
        """Use catalog names and JSON keys. timeout is in seconds."""
        if args is not None and not isinstance(args, dict):
            raise TypeError("args must be a dict")
        if name == "doctor":
            if args:
                raise PersonaeError("INVALID_ARGUMENT: doctor has no arguments.")
            return self.doctor(timeout=4 if timeout is None else timeout)
        if name == "load_skill":
            raise PersonaeError("MCP_ONLY: Use the stdio server for load_skill.")
        if timeout is None:
            timeout = 960 if name in ("run_scenario", "parallel") else 120
        request = {
            "name": name,
            "args": args or {},
            "clientId": self.client_id,
            "clientName": "Personae Python",
        }
        body = json.dumps(request, allow_nan=False).encode()
        data = self._request(body, timeout)
        if "result" not in data:
            raise PersonaeError("INVALID_BRIDGE")
        return data["result"]

    @contextmanager
    def session(self, identity: str, **options: int) -> Iterator[Callable]:
        """Acquire a separate lease, bind its identity, then release it even on exceptions."""
        owner = Client(bridge_file=self.bridge_file)
        lease = owner.call("acquire_session", {"identity": identity, **options})
        bound = {"identity": lease["identity"]}
        active = True

        def call(name: str, args: dict | None = None, **kwargs: float) -> Any:
            if not active:
                raise PersonaeError("SESSION_ENDED")
            controls = ("acquire_session", "release_session", "request_takeover")
            if "identity" in (args or {}) or name in controls:
                raise PersonaeError("INVALID_ARGUMENT: Session controls and identity are bound.")
            return owner.call(name, {**(args or {}), **bound}, **kwargs)

        completed = False
        try:
            yield call
            completed = True
        finally:
            active = False
            try:
                owner.call("release_session", bound)
            except PersonaeError as error:
                if completed:
                    raise PersonaeError("SESSION_CLEANUP_FAILED: Verify task state.") from error


if __name__ == "__main__":
    try:
        print(json.dumps(Client().doctor(), indent=2))
    except PersonaeError as error:
        sys.exit(str(error))
