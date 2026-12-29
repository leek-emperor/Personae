"""Report accuracy on the scheduled denominator and elapsed time on matched wins."""

import json
from collections import Counter
from math import ceil
from statistics import median


def paired(a, b, shared, field):
    keys = [
        k for k in shared if a[k].get(field) is not None and b[k].get(field) is not None
    ]
    return {
        "n": len(keys),
        "personae": median(a[k][field] for k in keys) if keys else None,
        "browser_use": median(b[k][field] for k in keys) if keys else None,
    }


def summarize(rows, meta):
    groups, pairs = [], []
    for model in meta["models"]:
        wins = {}
        for harness in meta["harnesses"]:
            trials = [
                r for r in rows if r["model"] == model and r["harness"] == harness
            ]
            scores = {
                (r["task"], r["seed"], r["digest"]): r
                for r in trials
                if r["status"] == "success"
            }
            wins[harness] = scores
            times = sorted(r["ms"] for r in scores.values())
            inputs = [
                r["first_input_ms"]
                for r in trials
                if r["status"] == "success" and r.get("first_input_ms") is not None
            ]
            groups.append(
                {
                    "model": model,
                    "harness": harness,
                    "n": len(trials),
                    "passed": len(times),
                    "accuracy": len(times) / len(trials) if trials else None,
                    "within_10s": sum(t <= 10000 for t in times) / len(trials)
                    if trials
                    else None,
                    "within_30s": sum(t <= 30000 for t in times) / len(trials)
                    if trials
                    else None,
                    "first_input_p50_ms": median(inputs) if inputs else None,
                    "p50_ms": median(times) if times else None,
                    "p95_ms": times[ceil(0.95 * len(times)) - 1] if times else None,
                    "outcomes": dict(Counter(r["status"] for r in trials)),
                }
            )
        if len(wins) == 2:
            a, b = wins["personae"], wins["browser-use"]
            shared = a.keys() & b.keys()
            pairs.append(
                {
                    "model": model,
                    "n": len(shared),
                    "personae_ms": median(a[k]["ms"] for k in shared)
                    if shared
                    else None,
                    "browser_use_ms": median(b[k]["ms"] for k in shared)
                    if shared
                    else None,
                    "calls": paired(a, b, shared, "calls"),
                    "tokens": paired(a, b, shared, "tokens"),
                    "ratio": median(b[k]["ms"] / a[k]["ms"] for k in shared)
                    if shared
                    else None,
                }
            )
    return groups, pairs


def report(folder, rows, meta):
    groups, pairs = ([], []) if meta["smoke"] else summarize(rows, meta)
    valid = len(rows) == meta["planned"] and not any(
        r["status"].endswith("error") for r in rows
    )
    result = {"meta": meta, "complete": valid, "groups": groups, "paired": pairs}
    (folder / "summary.json").write_text(json.dumps(result, indent=2), encoding="utf-8")

    def ms(t):
        return "—" if t is None else f"{t:.0f}"

    if meta["smoke"]:
        text = "# Smoke only · scripted replies, no model score\n\n" + "\n".join(
            f"- {r['harness']} · {r['status']}" for r in rows
        )
        (folder / "report.md").write_text(text, encoding="utf-8")
        return text, valid
    title = "MiniWoB++ · DOM subset"
    lines = [
        f"# {title}",
        "",
        f"{len(rows)}/{meta['planned']} trials · {meta['steps']} calls · {meta['timeout']}s per task",
    ]
    if not valid:
        lines += ["", "**Incomplete or invalid run. Do not compare these numbers.**"]
    lines += [
        "",
        "| Model | Harness | Solved | Accuracy | ≤10s | ≤30s | First input P50 ms | Success P50 ms | P95 ms | Timeouts | Errors |",
        "|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
    ]
    for g in groups:
        rates = " | ".join(
            f"{g[k]:.1%}" if g["n"] else "—"
            for k in ("accuracy", "within_10s", "within_30s")
        )
        errors = sum(v for k, v in g["outcomes"].items() if k.endswith("error"))
        lines.append(
            f"| {g['model']} | {g['harness']} | {g['passed']}/{g['n']} | {rates} | "
            f"{ms(g['first_input_p50_ms'])} | {ms(g['p50_ms'])} | {ms(g['p95_ms'])} | {g['outcomes'].get('timeout', 0)} | {errors} |"
        )
    if pairs:
        lines += [
            "",
            "### Identical tasks solved by both",
            "",
            "| Model | Pairs | Personae P50 ms | browser-use P50 ms | Median browser-use / Personae | Calls P50 (P / BU) | Tokens P50 (P / BU) | Token pairs |",
            "|---|---:|---:|---:|---:|---:|---:|---:|",
        ]
        for p in pairs:
            ratio = f"{p['ratio']:.2f}×" if p["n"] else "—"
            calls, tokens = p["calls"], p["tokens"]
            lines.append(
                f"| {p['model']} | {p['n']} | {ms(p['personae_ms'])} | {ms(p['browser_use_ms'])} | {ratio} | "
                f"{calls['personae'] or '—'} / {calls['browser_use'] or '—'} | "
                f"{ms(tokens['personae'])} / {ms(tokens['browser_use'])} | {tokens['n']} |"
            )
    if valid:
        lines += ["", "### Solved / attempts per task", ""]
        lines += [
            "| Task | "
            + " | ".join(f"{g['model']} · {g['harness']}" for g in groups)
            + " |",
            "|---|" + "---:|" * len(groups),
        ]
        passed = Counter(
            (r["task"], r["model"], r["harness"])
            for r in rows
            if r["status"] == "success"
        )
        for task in meta["tasks"]:
            cells = [
                f"{passed[task, g['model'], g['harness']]}/{meta['seeds']}"
                for g in groups
            ]
            lines.append(f"| {task} | " + " | ".join(cells) + " |")
    text = "\n".join(lines) + "\n"
    (folder / "report.md").write_text(text, encoding="utf-8")
    return text, valid
