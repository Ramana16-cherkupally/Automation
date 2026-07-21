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
        self.messages.append({"role": "user", "content": [{"text": user_text}]})
        try:
            return await self._invoke()
        except Exception:
            self.messages.pop()  # roll back the user turn so retries don't double-append
            raise

    async def send_with_history(self, messages: List[Dict[str, Any]]) -> str:
        """Replace the conversation history with `messages` and invoke Bedrock.

        `messages` must be a Bedrock Converse-shaped list (alternating
        ``user``/``assistant`` turns, each ``content`` a list of typed blocks)
        and must end with a ``user`` turn so the model can respond.

        No rollback on error: callers are expected to rebuild the history
        from the upstream source (Zoho threads) on the next retry, so this
        Conversation instance is discarded after a failure.
        """
        if not messages:
            raise ValueError("messages must be non-empty")
        if messages[-1].get("role") != "user":
            raise ValueError("messages must end with a user turn")
        self.messages = list(messages)
        return await self._invoke()

    async def _invoke(self) -> str:
        """Issue the Bedrock Converse call against the current `self.messages`,
        append the assistant reply, accumulate usage, and return its text."""
        self._turn += 1

        if self._tl:
            last = self.messages[-1] if self.messages else {}
            last_text = "".join(
                block.get("text", "")
                for block in (last.get("content") or [])
                if isinstance(block, dict) and "text" in block
            )
            total_text_len = sum(
                len(block.get("text", ""))
                for m in self.messages
                for block in (m.get("content") or [])
                if isinstance(block, dict) and "text" in block
            )
            request_data: Dict[str, Any] = {
                "model_id": self.model_id,
                "turn": self._turn,
                "message_count": len(self.messages),
                "total_text_len": total_text_len,
                "last_user_text_len": len(last_text),
                "last_user_text": last_text,
                "messages": self.messages,
            }
            if self._turn == 1 and self.system:
                request_data["system"] = "".join(
                    block.get("text", "") for block in self.system if "text" in block
                )
            self._tl.info(
                step=self._step("REQUEST"),
                message=f"Calling Bedrock (turn {self._turn})",
                data=request_data,
            )

        try:
            response = await converse(
                model_id=self.model_id,
                messages=self.messages,
                system=self.system or None,
                inference_config=self.inference_config,
            )
        except Exception as e:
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
