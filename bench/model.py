"""One Chat Completions transport and one request budget for both harnesses."""

import json
import os
import re

from browser_use import ChatOpenAI
from browser_use.llm.openai.serializer import OpenAIMessageSerializer
from browser_use.llm.views import ChatInvokeCompletion


class Model(ChatOpenAI):
    def __init__(self, spec, steps, timeout):
        super().__init__(
            model=spec["model"],
            base_url=spec.get("base_url"),
            api_key=os.environ[spec["api_key_env"]] if spec.get("api_key_env") else "local",
            max_retries=0,
            timeout=timeout,
        )
        self.parameters = spec.get("parameters", {})
        self.client = self.get_client()
        self.limit = steps
        self.calls = 0
        self.failure = None
        self._usage = []

    @property
    def tokens(self):
        return sum(self._usage) if self.calls and len(self._usage) == self.calls else None

    def _reserve(self):
        if self.calls >= self.limit or self.failure:
            raise RuntimeError("Model budget exhausted")
        self.calls += 1

    async def _complete(self, request, *, structured):
        params = dict(self.parameters)
        if structured:
            params.setdefault("response_format", {"type": "json_object"})
        try:
            result = await self.client.chat.completions.create(
                model=self.model, messages=request, **params
            )
            if result.usage and result.usage.total_tokens is not None:
                self._usage.append(result.usage.total_tokens)
            return result.choices[0].message.content or "", self._get_usage(result)
        except Exception as exc:  # noqa: BLE001 - never persist a provider error body
            self.failure = f"{type(exc).__name__}/{getattr(exc, 'status_code', '-')}"
            raise RuntimeError(self.failure) from None

    async def decide(self, messages):
        """Personae owns the prompt and parses the unmodified model output in TypeScript."""
        self._reserve()
        if self.model == "scripted-smoke":
            ref = re.search(r"@e\d+", messages[-1]["content"])[0]
            return json.dumps({"type": "plan", "actions": [{"name": "click", "ref": ref}]})
        text, _ = await self._complete(messages, structured=True)
        return text

    async def ainvoke(self, messages, output_format=None, **kwargs):
        self._reserve()
        request = OpenAIMessageSerializer.serialize_messages(messages)
        if self.model == "scripted-smoke":
            index = re.search(r"\[(\d+)\]\s*<button", json.dumps(request[-1]))[1]
            reply = {
                "action": [{"click": {"index": int(index)}}],
                "evaluation_previous_goal": "Start",
                "memory": "",
                "next_goal": "Click",
            }
            return ChatInvokeCompletion(completion=output_format.model_validate(reply), usage=None)

        if output_format:
            schema = json.dumps(output_format.model_json_schema(), separators=(",", ":"))
            request.append(
                {"role": "user", "content": "Return only a JSON object matching this schema: " + schema}
            )
        text, usage = await self._complete(request, structured=output_format is not None)
        parsed = output_format.model_validate_json(text) if output_format else text
        return ChatInvokeCompletion(completion=parsed, usage=usage)
