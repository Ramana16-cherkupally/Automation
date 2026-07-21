"""Pytest gating for the live-cloud eval suites.

The unit tests are offline and always run. Two eval suites make real cloud calls
and are opt-in, each behind its own env flag, so a plain ``pytest`` stays fast,
free, and green:

  - ``llm`` (test_prompt_eval)   — live Bedrock; runs only when RUN_LLM_EVALS is set.
  - ``ocr`` (test_ocr_eval)      — live Textract; runs only when RUN_OCR_EVALS is set.

A marked test is skipped with a clear reason unless its flag is on.
"""
from __future__ import annotations

import os

import pytest
import pytest_asyncio

from app.services.aws import bedrock_client, textract_client


def _flag(name: str) -> bool:
    return os.getenv(name, "").strip().lower() in {"1", "true", "yes", "on"}


_RUN_LLM = _flag("RUN_LLM_EVALS")
_RUN_OCR = _flag("RUN_OCR_EVALS")


@pytest_asyncio.fixture(autouse=True)
async def _reset_aws_clients():
    """Close the cached Bedrock + Textract clients after each test.

    Each is a module-level singleton whose aiohttp connection pool is bound to
    the event loop active at creation time. pytest-asyncio gives each test its
    own (function-scoped) loop, so a client cached by one test would be reused on
    a later test's fresh loop and fail with "list index out of range". Resetting
    here forces each test to create clients bound to its own loop.
    """
    yield
    await bedrock_client.close_client()
    await textract_client.close_client()


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    skip_llm = pytest.mark.skip(
        reason="live Bedrock eval — set RUN_LLM_EVALS=1 to run (see tests/test_prompt_eval.py)"
    )
    skip_ocr = pytest.mark.skip(
        reason="live Textract OCR eval — set RUN_OCR_EVALS=1 to run (see tests/test_ocr_eval.py)"
    )
    for item in items:
        if "llm" in item.keywords and not _RUN_LLM:
            item.add_marker(skip_llm)
        if "ocr" in item.keywords and not _RUN_OCR:
            item.add_marker(skip_ocr)
