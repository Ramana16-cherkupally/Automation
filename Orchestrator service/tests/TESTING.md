# Running the tests

All commands run from the `Orchestrator service/` directory.

One-time setup: `pip install -r tests/requirements-test.txt`

## Command cheat-sheet

| Command | What it runs |
| --- | --- |
| `pytest` | All **offline** tests (renderer + triage units). Skips the live-Bedrock evals. Fast, free, no credentials. |
| `pytest -v` | Same, with each test id printed. |
| `pytest tests/test_arrival_day_offset.py` | Day-aware arrival-time filtering (10 cases). |
| `pytest tests/test_route_chain.py` | Multi-city route-chain header (5 cases). |
| `pytest tests/test_flight_options_triage.py` | Triage-on-failure in the FLIGHT_OPTIONS success path (5 cases). |
| `RUN_LLM_EVALS=1 pytest -m llm` | All **live-Bedrock** prompt-eval scenarios from `scenarios/flight_options_eval.yaml`. Slow, costs money, needs AWS creds. |
| `RUN_LLM_EVALS=1 pytest -m llm -v` | Same, one line per scenario (uses each record's `id` as the test id). |
| `RUN_LLM_EVALS=1 pytest -m llm -k <slug>` | A single eval scenario, e.g. `-k no-date-flightno`. |
| `RUN_LLM_EVALS=1 pytest` | Everything — offline tests **and** the live evals. |

PowerShell note: set the env var inline as `$env:RUN_LLM_EVALS=1; pytest -m llm`.

## Why `pytest` skips the evals

The prompt-eval suite (`test_prompt_eval.py`) is marked `@pytest.mark.llm` and makes
real Bedrock Converse calls. `conftest.py` skips every `llm`-marked test unless
`RUN_LLM_EVALS` is set to `1/true/yes/on`, so a plain `pytest` stays fast and green.
The offline renderer/triage tests carry no marker and always run.

## Adding an eval scenario

Append a record to `scenarios/flight_options_eval.yaml` — no code change needed.
The schema is documented in the header of that file.
