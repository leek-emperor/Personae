"""One Chat Completions transport and one request budget for both harnesses."""

import json
import os
import re

from browser_use import ChatOpenAI
from browser_use.llm.openai.serializer import OpenAIMessageSerializer
from browser_use.llm.views import ChatInvokeCompletion
from pydantic import ValidationError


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
        self.tokens = None

    async def ainvoke(self, messages, output_format=None, **kwargs):
        if self.calls >= self.limit or self.failure:
            raise RuntimeError("Model budget exhausted")
        self.calls += 1
        request = OpenAIMessageSerializer.serialize_messages(messages)
        if self.model == "scripted-smoke":
            # Exercise the real agent action parsers and browsers without a provider.
            view = json.dumps(request[-1])
            if output_format.__name__ == "Actions":
                ref = re.search(r"@e\d+", view)[0]
                reply = {"actions": [{"name": "click", "ref": ref}]}
            else:
                index = re.search(r"\[(\d+)\]\s*<button", view)[1]
                reply = {
                    "action": [{"click": {"index": int(index)}}],
                    "evaluation_previous_goal": "Start",
                    "memory": "",
                    "next_goal": "Click",
                }
            return ChatInvokeCompletion(completion=output_format.model_validate(reply), usage=None)

        params = dict(self.parameters)
        if output_format:
            schema = json.dumps(output_format.model_json_schema(), separators=(",", ":"))
            request.append(
                {"role": "user", "content": "Return only a JSON object matching this schema: " + schema}
            )
            params.setdefault("response_format", {"type": "json_object"})
        try:
            result = await self.client.chat.completions.create(
                model=self.model, messages=request, **params
            )
            if result.usage:
                self.tokens = (self.tokens or 0) + result.usage.total_tokens
            text = result.choices[0].message.content or ""
            parsed = output_format.model_validate_json(text) if output_format else text
            return ChatInvokeCompletion(completion=parsed, usage=self._get_usage(result))
        except ValidationError:
            # A malformed action costs a model call; both harnesses may recover.
            raise
        except Exception as exc:  # noqa: BLE001 - never persist a provider error body
            self.failure = f"{type(exc).__name__}/{getattr(exc, 'status_code', '-')}"
            raise RuntimeError(self.failure) from None
