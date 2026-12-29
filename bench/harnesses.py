"""Harnesses get the public instruction, never the answer or the runner's score."""

import asyncio
import json
import os
import subprocess
from contextlib import asynccontextmanager
from pathlib import Path
from time import time

from browser_use import Agent, Browser, Tools

ROOT = Path(__file__).resolve().parents[1]
WORKER = ROOT / "packages/personae-harness/dist/bench.mjs"

GOAL = "Perform the following task on the current page using only visible controls. Stay on this page. "
ACTIONS = 5


@asynccontextmanager
async def child(*args, **options):
    proc = await asyncio.create_subprocess_exec(*args, cwd=ROOT, **options)
    try:
        yield proc
    finally:
        if proc.returncode is None:
            if proc.stdin:
                proc.stdin.close()  # Node aborts its owner and releases the lease on EOF.
            else:
                proc.terminate()
            try:
                await asyncio.wait_for(proc.communicate(), 5)
            except TimeoutError:
                proc.kill()
                await proc.wait()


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
    async with child(
        electron,
        *flags,
        "--user-data-dir=" + str(home),
        ".",
        env={**os.environ, "PERSONAE_BRIDGE_FILE": str(bridge), "NO_PROXY": "localhost,127.0.0.1"},
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    ) as proc:
        for _ in range(200):
            if proc.returncode is not None:
                raise RuntimeError("Electron exited. Check the desktop display and build.")
            if bridge.exists():
                break
            await asyncio.sleep(0.1)
        # One SDK session, owned entirely by the TypeScript harness. The timer
        # starts only after both Node and the new browser tab are ready.
        async with child(
            "node",
            WORKER,
            str(bridge),
            url,
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            limit=1024 * 1024,
        ) as worker:
            ready = await asyncio.wait_for(worker.stdout.readline(), 30)
            if not ready or json.loads(ready).get("type") != "ready":
                raise RuntimeError("Personae harness failed to start")

            async def drive(episode, model):
                async def send(value):
                    worker.stdin.write((json.dumps(value) + "\n").encode())
                    await worker.stdin.drain()

                await send({"goal": GOAL + episode.query, "steps": model.limit, "actions": ACTIONS})
                while not episode.done.is_set():
                    line = await worker.stdout.readline()
                    if not line:
                        raise RuntimeError("Personae harness exited unexpectedly")
                    request = json.loads(line)
                    if request["type"] == "finished":
                        return
                    if request["type"] != "decide":
                        raise RuntimeError("Unexpected Personae harness event")
                    if model.calls >= model.limit or episode.done.is_set():
                        return
                    reply = await model.decide(request["messages"])
                    await send({"reply": reply})

            async def run(episode, model):
                # Stop waiting for the next model call as soon as the page has scored.
                async with asyncio.TaskGroup() as group:
                    loop = group.create_task(drive(episode, model))
                    done = group.create_task(episode.done.wait())
                    _, pending = await asyncio.wait({loop, done}, return_when=asyncio.FIRST_COMPLETED)
                    for task in pending:
                        task.cancel()

            yield run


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
