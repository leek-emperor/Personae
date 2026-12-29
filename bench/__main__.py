"""CLI for paired, seed-matched browser agent trials."""

import argparse
import asyncio
import json
import logging
import os
import platform
import subprocess
import sys
from datetime import UTC, datetime
from importlib.metadata import version
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter
from urllib.parse import urlsplit

from .report import report
from .suite import TASKS, serve

os.environ.update(
    ANONYMIZED_TELEMETRY="false",
    BROWSER_USE_VERSION_CHECK="false",
    BROWSER_USE_SETUP_LOGGING="false",
    BROWSER_USE_CLOUD_SYNC="false",
)
from .harnesses import HARNESSES, ROOT, WORKER
from .model import Model

HERE = Path(__file__).parent


def arguments():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=HERE / "models.json")
    parser.add_argument("--models", nargs="+", help="aliases from the JSON config (default: gpt)")
    parser.add_argument("--harnesses", nargs="+", choices=HARNESSES, default=list(HARNESSES))
    parser.add_argument("--tasks", nargs="+", choices=TASKS, help="default: all 12 DOM tasks")
    parser.add_argument("--seed", type=int, default=42, help="first task seed")
    parser.add_argument("--seeds", type=int, default=1, help="number of consecutive seeds")
    parser.add_argument("--steps", type=int, default=10, help="model requests per trial")
    parser.add_argument("--timeout", type=int, default=90, help="seconds per trial after page load")
    parser.add_argument("--out", type=Path, default=HERE / "results", help="parent directory")
    parser.add_argument(
        "--smoke", action="store_true", help="one scripted click, no API calls or model score"
    )
    opts = parser.parse_args()
    if min(opts.steps, opts.seeds, opts.timeout) < 1 or opts.timeout > 240:
        parser.error("Use positive budgets with --timeout at most 240 seconds")
    if not 0 <= opts.seed < 2**32 - opts.seeds:
        parser.error("Choose seeds within the uint32 range")
    if opts.smoke:
        if opts.models or opts.tasks or opts.seeds != 1:
            parser.error("Smoke is a single fixed task. Omit --models, --tasks and --seeds.")
        opts.tasks = ["click-test"]
        specs = {"smoke": {"model": "scripted-smoke"}}
    else:
        opts.tasks = opts.tasks or list(TASKS)
        opts.models = opts.models or ["gpt"]
        config = json.loads(opts.config.read_text(encoding="utf-8"))
        specs = {}
        for alias in opts.models:
            spec = config.get(alias, {})
            if not spec.get("model") or spec["model"] == "scripted-smoke":
                parser.error(f"Invalid model alias: {alias}")
            if set(spec) - {"model", "api_key_env", "base_url", "parameters"}:
                parser.error("Only model, api_key_env, base_url and parameters are supported")
            url = urlsplit(spec.get("base_url", ""))
            if not url.hostname or url.username or url.password or url.query or url.fragment:
                parser.error("Specify a base_url without credentials or query parameters")
            local = url.hostname in {"localhost", "127.0.0.1", "::1"}
            if url.scheme != "https" and not (local and url.scheme == "http"):
                parser.error("Use HTTPS except for local models")
            key = spec.get("api_key_env")
            if not local and not key:
                parser.error("Remote models require api_key_env")
            if key and not os.environ.get(key):
                parser.error(f"Set {key} for {alias} or run --smoke")
            parameters = spec.get("parameters", {})
            if not isinstance(parameters, dict) or set(parameters) - {
                "temperature",
                "top_p",
                "seed",
                "max_tokens",
                "max_completion_tokens",
                "reasoning_effort",
                "response_format",
                "extra_body",
            }:
                parser.error("Unsupported generation parameters; see bench/README.md")
            extra = parameters.get("extra_body", {})
            if not isinstance(extra, dict) or set(extra) - {"thinking", "reasoning"}:
                parser.error("Only thinking and reasoning are allowed in extra_body")
            specs[alias] = spec
    for values in (opts.harnesses, opts.tasks, opts.models or []):
        if len(set(values)) != len(values):
            parser.error("Duplicate harness, model or task")
    if "personae" in opts.harnesses and not (ROOT / "out/main/index.js").exists():
        parser.error("Run npm run build:app first")
    if "personae" in opts.harnesses and not WORKER.is_file():
        parser.error("Run npm run harness:build first")
    return opts, specs


async def trial(opts, spec, row, digests):
    model = Model(spec, opts.steps, opts.timeout)
    setup = perf_counter()
    row.update(status="setup_error", digest=None, ms=None)
    try:
        with TemporaryDirectory(prefix="personae-bench-") as tmp:
            async with (
                serve(row["task"], row["seed"], opts.timeout) as episode,
                HARNESSES[row["harness"]](Path(tmp), episode.url) as run,
            ):
                await asyncio.wait_for(episode.ready.wait(), 10)
                row["digest"] = episode.digest
                case = row["task"], row["seed"]
                if digests.setdefault(case, episode.digest) != episode.digest:
                    row["status"] = "mismatch_error"
                    return
                start = perf_counter()
                row["setup_ms"] = round((start - setup) * 1000, 2)
                row["status"] = "harness_error"
                try:
                    async with asyncio.timeout(opts.timeout):
                        await run(episode, model)
                        # Allow an already dispatched beacon to arrive after the final action.
                        if not episode.done.is_set():
                            await asyncio.sleep(0.1)
                except TimeoutError:
                    row["status"] = "timeout"
                end = episode.finished or perf_counter()
                row["ms"] = round((end - start) * 1000, 2)
                row["reward"] = episode.reward
                row["first_input_ms"] = (
                    round(max(0, row["ms"] - episode.elapsed_since_input), 2)
                    if episode.elapsed_since_input is not None
                    else None
                )
                if end - start >= opts.timeout:
                    row["status"] = "timeout"
                elif episode.done.is_set():
                    row["status"] = "success" if episode.reward == 1 else "wrong"
                elif model.failure:
                    row["status"] = "provider_error"
                elif row["status"] != "timeout":
                    row["status"] = "budget" if model.calls >= opts.steps else "unfinished"
    except Exception as exc:  # noqa: BLE001 - keep partial results and avoid logging provider payloads
        if "setup_ms" in row and row["ms"] is None:
            row["ms"] = round((perf_counter() - start) * 1000, 2)
        row["error"] = type(exc).__name__
        if row["status"] == "setup_error":
            hint = (
                "check the desktop display and rebuild with npm run build:app"
                if row["harness"] == "personae"
                else "check the desktop display and BENCH_CHROME executable"
            )
            print(f"Browser setup failed. Please {hint}.", file=sys.stderr)
        if not row["status"].endswith("error"):
            row["status"] = "cleanup_error"
    finally:
        row.update(calls=model.calls, tokens=model.tokens)
        if model.failure:
            row.update(status="provider_error", error=model.failure)
        await model.client.close()


async def main():
    opts, specs = arguments()
    logging.disable(logging.WARNING)
    folder = opts.out / datetime.now(UTC).strftime("%Y%m%dT%H%M%S.%fZ")
    folder.mkdir(parents=True)
    revision = await asyncio.to_thread(
        subprocess.run,
        ["git", "rev-parse", "HEAD"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=False,
    )
    meta = {
        "models": specs,
        "harnesses": opts.harnesses,
        "steps": opts.steps,
        "timeout": opts.timeout,
        "smoke": opts.smoke,
        "tasks": opts.tasks,
        "seed": opts.seed,
        "seeds": opts.seeds,
        "planned": len(opts.tasks) * opts.seeds * len(specs) * len(opts.harnesses),
        "revision": revision.stdout.strip(),
        "python": sys.version.split()[0],
        "platform": platform.platform(),
        "desktop": json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"],
        "packages": {p: version(p) for p in ("browser-use", "miniwob", "openai")},
    }
    print(f"{meta['planned']} trials · {folder}", flush=True)
    rows, digests = [], {}
    try:
        with (folder / "trials.jsonl").open("w", encoding="utf-8") as log:
            for n in range(opts.seeds):
                for i, task in enumerate(opts.tasks):
                    for alias, spec in specs.items():
                        order = opts.harnesses[::-1] if (i + n) % 2 else opts.harnesses
                        for harness in order:
                            row = {
                                "task": task,
                                "seed": opts.seed + n,
                                "model": alias,
                                "harness": harness,
                            }
                            await trial(opts, spec, row, digests)
                            rows.append(row)
                            print(json.dumps(row), file=log, flush=True)
                            duration = f"{row['ms']}ms" if row["ms"] is not None else "—"
                            print(
                                f"[{len(rows)}/{meta['planned']}] {task} #{row['seed']} {alias} {harness}"
                                f" {row['status']} {duration} {row.get('error', '')}",
                                flush=True,
                            )
                            if row["status"].endswith("error"):
                                print("Stopped on an infrastructure or harness error.", file=sys.stderr)
                                return 2
    finally:
        text, valid = report(folder, rows, meta)
        print(text)
    return int(not valid or (opts.smoke and any(r["status"] != "success" for r in rows)))


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
