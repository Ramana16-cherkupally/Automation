"""Stateful Bedrock Converse helper.

Wraps the Bedrock Converse API as an ongoing dialogue: each `send()` appends a
user message, calls the model, appends the assistant reply to the history, and
returns the assistant text. The same instance can be reused across turns to
extend context, or a fresh instance can be created per pipeline step.
"""
from __future__ import annotations

from typing import Any, Dict, List, Optional

from app.config import settings
from app.services.aws.bedrock_client import converse
from app.services.logging import TraceLogger


class Conversation:
    def __init__(
        self,
        *,
        name: str = "conversation",
        model_id: Optional[str] = None,
        system: Optional[str] = None,
        inference_config: Optional[Dict[str, Any]] = None,
        tl: Optional[TraceLogger] = None,
    ) -> None:
        self.name = name
        self.model_id = model_id or settings.bedrock_model_id
        self.system: List[Dict[str, str]] = [{"text": system}] if system else []
        self.inference_config: Dict[str, Any] = inference_config or {
            "maxTokens": settings.bedrock_max_tokens,
            "temperature": settings.bedrock_temperature,
            # "topP": settings.bedrock_top_p,
        }
        self.messages: List[Dict[str, Any]] = []
        self.usage_total: Dict[str, int] = {"inputTokens": 0, "outputTokens": 0, "totalTokens": 0}
        self._tl = tl
        self._turn = 0

    async def send(self, user_text: str) -> str:
        """Append a user turn, invoke Bedrock, append the assistant turn, return its text."""
        self._turn += 1
        self.messages.append({"role": "user", "content": [{"text": user_text}]})

        if self._tl:
            self._tl.info(
                step=self._step("REQUEST"),
                message=f"Calling Bedrock (turn {self._turn})",
                data={
                    "model_id": self.model_id,
                    "turn": self._turn,
                    "user_text_len": len(user_text),
                },
            )

        try:
            response = await converse(
                model_id=self.model_id,
                messages=self.messages,
                system=self.system or None,
                inference_config=self.inference_config,
            )
        except Exception as e:
            self.messages.pop()  # roll back the user turn so retries don't double-append
            if self._tl:
                self._tl.error(
                    step=self._step("ERROR"),
                    message="Bedrock Converse call failed",
                    data={"error": f"{type(e).__name__}: {e}", "turn": self._turn},
                )
            raise

        message = response.get("output", {}).get("message", {}) or {}
        content_blocks: List[Dict[str, Any]] = message.get("content", []) or []
        text = "".join(block.get("text", "") for block in content_blocks if "text" in block)

        self.messages.append({"role": "assistant", "content": content_blocks})

        usage = response.get("usage", {}) or {}
        for key in ("inputTokens", "outputTokens", "totalTokens"):
            self.usage_total[key] = self.usage_total.get(key, 0) + int(usage.get(key, 0) or 0)

        if self._tl:
            self._tl.info(
                step=self._step("RESPONSE"),
                message=f"Bedrock turn {self._turn} complete",
                data={
                    "stop_reason": response.get("stopReason"),
                    "usage": usage,
                    "assistant_text_len": len(text),
                    "response_text": text,
                },
            )
        return text

    def _step(self, suffix: str) -> str:
        return f"BEDROCK.{self.name.upper()}.{suffix}"
