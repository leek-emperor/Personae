"""Harnesses get the public instruction, never the answer or the runner's score."""

import asyncio
import json
import os
import subprocess
import sys
from contextlib import asynccontextmanager
from pathlib import Path
from time import time
from typing import Literal

from browser_use import Agent, Browser, Tools
from browser_use.llm.messages import SystemMessage, UserMessage
from pydantic import BaseModel, Field, ValidationError

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "packages/personae-python"))
from personae import Client, PersonaeError

GOAL = "Perform the following task on the current page using only visible controls. Stay on this page. "
ACTIONS = 5


@asynccontextmanager
async def personae(home, url):
    electron = (
        await asyncio.to_thread(
            subprocess.check_output, ["node", "-p", "require('electron')"], cwd=ROOT, text=True
        )
    ).strip()
    profile = [{"id": "bench", "name": "Benchmark", "homeUrl": url, "createdAt": int(time() * 1000)}]
    (home / "identities.json").write_text(json.dumps(profile))
    bridge = home / "agent-bridge.json"
    flags = ["--no-sandbox", "--disable-gpu"] if os.getenv("BENCH_NO_SANDBOX") == "1" else []
    proc = await asyncio.create_subprocess_exec(
        electron,
        *flags,
        "--user-data-dir=" + str(home),
        ".",
        cwd=ROOT,
        env={**os.environ, "PERSONAE_BRIDGE_FILE": str(bridge), "NO_PROXY": "localhost,127.0.0.1"},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    try:
        for _ in range(200):
            if proc.returncode is not None:
                raise RuntimeError("Electron exited. Check the desktop display and build.")
            if bridge.exists():
                break
            await asyncio.sleep(0.1)
        client = Client(bridge_file=bridge)
        with client.session("bench", ttlMs=300000) as call:
            await asyncio.to_thread(call, "open_identity", timeout=20)
            tabs = await asyncio.to_thread(call, "list_tabs")
            target = next(tab["tabId"] for tab in tabs if tab["active"])

            async def run(episode, model):
                await run_personae(episode, model, call, target)

            yield run
    finally:
        if proc.returncode is None:
            proc.terminate()
            try:
                await asyncio.wait_for(proc.wait(), 5)
            except TimeoutError:
                proc.kill()
                await proc.wait()


class Action(BaseModel):
    name: Literal["click", "fill", "press", "wait", "done"]
    ref: str | None = None
    text: str | None = None


class Actions(BaseModel):
    actions: list[Action] = Field(min_length=1, max_length=ACTIONS)


async def run_personae(episode, model, call, target):
    system = SystemMessage(
        content=(
            "Choose up to five ordered actions using the latest observation. Use click(ref), "
            "fill(ref,text), press(text=key), wait or done. Use only listed refs. "
            'Reobserve after changes. Example: {"actions":[{"name":"click","ref":"@e1"}]}'
        )
    )
    history = []
    while model.calls < model.limit and not episode.done.is_set():
        view = await asyncio.to_thread(call, "observe", {"target": target}, timeout=10)
        state = {
            "task": GOAL + episode.query,
            "text": view["text"],
            "elements": view["elements"],
            "previous": history[-5:],
        }
        try:
            reply = await model.ainvoke([system, UserMessage(content=json.dumps(state))], Actions)
        except ValidationError:
            history.append("Invalid response. Check JSON schema.")
            continue
        commands = []
        for action in reply.completion.actions:
            if action.name in ("done", "wait"):
                if not commands and action.name == "done":
                    return
                if not commands:
                    await asyncio.sleep(0.3)
                break
            args = {}
            if action.name in ("click", "fill"):
                if action.ref not in {e["ref"] for e in view["elements"]}:
                    history.append("Unknown element ref")
                    break
                args.update(ref=action.ref, snapshotId=view["snapshotId"])
            if action.name == "fill":
                args["text"] = action.text or ""
            if action.name == "press":
                args["key"] = action.text or ""
            commands.append({"name": action.name, "args": args})
        if commands:
            history.append(reply.completion.model_dump(exclude_none=True))
            try:
                await asyncio.to_thread(
                    call, "act", {"target": target, "commands": commands}, timeout=10
                )
                # Let the page deliver the terminal beacon before billing another turn.
                if not episode.done.is_set():
                    await asyncio.sleep(0.03)
            except PersonaeError as error:
                if error.code.startswith(("BRIDGE", "SESSION")):
                    raise
                history.append(error.code)


@asynccontextmanager
async def browser_use(home, url):
    browser = Browser(
        headless=False,
        user_data_dir=str(home),
        keep_alive=True,
        enable_default_extensions=False,
        executable_path=os.getenv("BENCH_CHROME"),
        allowed_domains=["127.0.0.1"],
        chromium_sandbox=os.getenv("BENCH_NO_SANDBOX") != "1",
    )
    try:
        async with asyncio.timeout(40):
            await browser.start()
            await browser.navigate_to(url)

        async def run(episode, model):
            tools = Tools()
            allowed = {
                "done",
                "click",
                "input",
                "send_keys",
                "wait",
                "scroll",
                "find_text",
                "dropdown_options",
                "select_dropdown",
            }
            for name in set(tools.registry.registry.actions) - allowed:
                tools.registry.exclude_action(name)

            async def stop():
                return episode.done.is_set() or bool(model.failure)

            agent = Agent(
                task=GOAL + episode.query,
                browser=browser,
                llm=model,
                tools=tools,
                use_vision=False,
                use_judge=False,
                llm_timeout=model.timeout,
                step_timeout=model.timeout,
                directly_open_url=False,
                enable_signal_handler=False,
                max_actions_per_step=ACTIONS,
                register_should_stop_callback=stop,
                final_response_after_failure=False,
                generate_gif=False,
                enable_planning=False,
            )

            # In 0.13 the final step is reserved for "done". The model also enforces the hard limit.
            async def after_step(agent):
                if model.calls >= model.limit or await stop():
                    agent.stop()

            await agent.run(max_steps=model.limit + 1, on_step_end=after_step)

        yield run
    finally:
        await browser.kill()


HARNESSES = {"personae": personae, "browser-use": browser_use}
