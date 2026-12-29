"""One isolated local MiniWoB++ page per trial. Only the first terminal event counts."""

import asyncio
import hashlib
import secrets
from contextlib import asynccontextmanager
from importlib.metadata import distribution
from time import perf_counter

from aiohttp import web

HTML = distribution("miniwob").locate_file("miniwob/html")
TASKS = (
    "click-button",
    "click-link",
    "click-button-sequence",
    "click-option",
    "click-checkboxes",
    "enter-text",
    "enter-text-2",
    "read-table",
    "read-table-2",
    "simple-algebra",
    "simple-arithmetic",
    "search-engine",
)

# Preserve the upstream generator, event handlers and raw reward. An independent
# monotonic deadline replaces the short human timer; no model grades responses.
HOOK = """
<style>#reward-display {display: none !important}</style>
<script>
window.addEventListener('load', () => {
  const publish = payload => navigator.sendBeacon('/event/TOKEN', JSON.stringify(payload))
  // Include the first interaction age in the same terminal beacon. A separate
  // request can overtake the score or perturb the first click.
  let first
  const mark = () => { first ??= performance.now() }
  const area = document.querySelector('#area')
  for (const name of ['input', 'click'])
    area.addEventListener(name, mark, {capture: true, once: true})
  const finish = core.endEpisode
  core.endEpisode = function(...args) {
    const previous = WOB_EPISODE_ID
    finish.apply(this, args)
    if (WOB_DONE_GLOBAL && WOB_EPISODE_ID !== previous)
      publish({reward: WOB_RAW_REWARD_GLOBAL,
               elapsedSinceInput: first == null ? null : performance.now() - first})
  }
  Math.seedrandom(SEED)
  core.setDataMode('test')
  core.EPISODE_MAX_TIME = LIMIT
  core.startEpisodeReal()
  function ready() {
    if (!WOB_TASK_READY) return setTimeout(ready, 20)
    publish({query: document.querySelector('#query').innerText,
             state: document.querySelector('#area').innerHTML})
  }
  ready()
})
</script>
"""


class Episode:
    def __init__(self):
        self.ready = asyncio.Event()
        self.done = asyncio.Event()
        self.reward = self.finished = self.digest = self.elapsed_since_input = None

    async def event(self, request):
        body = await request.json()
        if "query" in body and not self.ready.is_set():
            self.query = body["query"].strip()
            self.digest = hashlib.sha256((self.query + "\n" + body["state"]).encode()).hexdigest()
            self.ready.set()
        elif "reward" in body and self.ready.is_set() and not self.done.is_set():
            self.finished = perf_counter()
            self.reward = body["reward"]
            self.elapsed_since_input = body.get("elapsedSinceInput")
            self.done.set()
        return web.Response(status=204)


@asynccontextmanager
async def serve(task, seed, timeout):
    episode = Episode()
    token = secrets.token_hex(16)
    hook = (
        HOOK.replace("TOKEN", token)
        .replace("SEED", str(seed))
        .replace("LIMIT", str((timeout + 60) * 1000))
    )
    source = (HTML / "miniwob" / (task + ".html")).read_text(encoding="utf-8")

    async def page(request):
        return web.Response(text=source.replace("</body>", hook + "</body>"), content_type="text/html")

    app = web.Application()
    app.router.add_get("/miniwob/task.html", page)
    app.router.add_post("/event/" + token, episode.event)
    for directory in ("core", "common"):
        app.router.add_static("/" + directory, HTML / directory)
    runner = web.AppRunner(app, access_log=None)
    await runner.setup()
    try:
        await web.TCPSite(runner, "127.0.0.1", 0).start()
        episode.url = f"http://127.0.0.1:{runner.addresses[0][1]}/miniwob/task.html"
        yield episode
    finally:
        await runner.cleanup()
