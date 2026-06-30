# Uniglobe — Claude Project Guide

## Project Overview

Uniglobe is a three-service backend system that ingests, orchestrates, and resolves support tickets from Zoho Desk.

| Service | Directory | Runtime | Deployment |
|---|---|---|---|
| Ingestion Service | `Ingestion service/` | FastAPI + Uvicorn (HTTP, port 8000) | ECS Fargate |
| Orchestrator Service | `Orchestrator service/` | SQS worker (`python -m app.poller`) | ECS Fargate |
| Ticket Resolver Service | `Ticket resolver service/` | SQS worker (`python -m app.poller`) | ECS Fargate |

---

## Ingestion Service

Receives Zoho Desk webhook events, authenticates them via JWT, and routes them to handlers for downstream processing.

### Running locally

```bash
# Docker (recommended)
cd "Ingestion service"
docker-compose up --build

# Direct
pip install -r requirements.txt
uvicorn main:app --reload --port 8000
```

### Key files

| File | Purpose |
|---|---|
| `main.py` | FastAPI app entry point, CORS middleware, router registration |
| `app/config/settings.py` | Pydantic settings — reads from `.env` |
| `app/deps.py` | `require_zoho_jwt` FastAPI dependency — extracts and verifies `X-ZDesk-JWT` header |
| `app/services/jwt_verifier.py` | RS256 JWT verification against Zoho's JWKS; caches keys to `ZDeskKeys.json` |
| `app/services/webhook_handler.py` | Event routing (`Ticket_Add`, `Ticket_Thread_Add`) and field extraction |
| `app/routers/webhooks.py` | `POST /webhook/zoho-desk` endpoint |
| `ZDeskKeys.json` | Local JWKS cache (auto-created/updated at runtime) |

### API endpoints

- `GET /` — health/version info
- `GET /health` — health check
- `POST /webhook/zoho-desk` — authenticated Zoho Desk webhook receiver
- `GET /webhook/health` — webhook sub-health check

### Authentication flow

1. Zoho sends `X-ZDesk-JWT` header on every webhook POST.
2. `deps.py` calls `verify_zoho_jwt()` in `jwt_verifier.py`.
3. JWT header is decoded (unverified) to extract `kid`.
4. Matching public key is looked up in the local `ZDeskKeys.json` JWKS cache.
5. On cache miss, keys are re-fetched from `https://desk.zoho.in/.well-known/jwks.json`.
6. Token is verified with RS256; audience check is skipped (`verify_aud: False`).

### Supported Zoho Desk event types

- `Ticket_Add` — new ticket created; extracts ticket ID, subject, contact, first thread content
- `Ticket_Thread_Add` — customer reply on existing ticket; extracts thread, direction, author

### Environment variables (`.env`)

```
ENVIRONMENT=development
APP_NAME=Uniglobe Ingestion Service
APP_VERSION=1.0.0
ZOHO_DESK_API_KEY=
ZOHO_DESK_ORG_ID=
WEBHOOK_SECRET=
```

### Business logic TODOs

Both `handle_ticket_add()` and `handle_thread_add()` in `webhook_handler.py` have `# TODO` markers where downstream logic should be added (database writes, notifications, AI pipeline triggers).

---

## Orchestrator Service

A long-running ECS Fargate worker that long-polls an SQS inbox queue and runs the per-message orchestration pipeline (intent classification → entity extraction → flight search / replies). No HTTP endpoints.

### Running locally

```bash
# Docker (recommended — uses Dockerfile.local with watchfiles hot-reload)
cd "Orchestrator service"
docker-compose up --build

# Direct
pip install -r requirements.txt
python -m app.poller
```

### Key files

| File | Purpose |
|---|---|
| `app/poller.py` | Long-poll loop; main entry point (`python -m app.poller`) |
| `app/config/` | Pydantic settings (reads env vars; falls back to `.env` locally) |
| `app/services/sqs_consumer/` | Per-message pipeline (`process_message`, context, persistence, flight_options, triage) |
| `app/services/aws/dynamodb_client.py` | Lazy aioboto3 singleton for the conversation-cache table |
| `app/services/conversation_store/` | DynamoDB-backed per-ticket LLM conversation history (45-day TTL) |
| `app/db/` | SQLAlchemy session + models |
| `alembic/` | Migrations — `env.py` takes a Postgres advisory lock so concurrent `alembic upgrade head` runs are safe at any task count |
| `Dockerfile` | Multi-stage Fargate image; CMD = `alembic upgrade head && python -m app.poller` |
| `Dockerfile.local` | Hot-reload dev image used by `docker-compose.yml` |

### Conversation cache (DynamoDB)

LLM context for follow-up emails is built from a DynamoDB table (default `uniglobe_conversations`, PK `ticket_id`, SK `turn_ts`, TTL attribute `ttl`) instead of fetching Zoho threads on every call. User turns hold the customer email; agent turns hold the combined classifier + extractor JSON. Zoho `get_all_threads` is used only as a fallback when the cache is empty or unreachable. The Zoho `get_latest_incoming_thread` call still runs at reply time to resolve the outbound `to`/`cc` recipients.

Provision the table once per environment:

```bash
aws dynamodb create-table \
  --table-name uniglobe_conversations \
  --attribute-definitions AttributeName=ticket_id,AttributeType=S AttributeName=turn_ts,AttributeType=S \
  --key-schema AttributeName=ticket_id,KeyType=HASH AttributeName=turn_ts,KeyType=RANGE \
  --billing-mode PAY_PER_REQUEST \
  --region ap-south-2

aws dynamodb update-time-to-live \
  --table-name uniglobe_conversations \
  --time-to-live-specification "Enabled=true, AttributeName=ttl" \
  --region ap-south-2
```

---

## Ticket Resolver Service

A long-running ECS Fargate worker that long-polls an SQS queue and processes ticket-resolution events. No HTTP endpoints. Schema migrations are owned by the orchestrator (see migration ownership memory); this service uses read/write model copies only.

### Key files

| File | Purpose |
|---|---|
| `app/poller.py` | Long-poll loop; main entry point (`python -m app.poller`) |
| `app/config/` | Pydantic settings |
| `app/services/sqs_consumer.py` | Per-message processing |
| `app/services/` | Business logic |
| `Dockerfile` | Multi-stage Fargate image; CMD = `python -m app.poller` |
| `Dockerfile.local` | Local dev image used by `docker-compose.yml` |

### Running locally

```bash
# Docker (recommended)
cd "Ticket resolver service"
docker-compose up --build

# Direct
pip install -r requirements.txt
python -m app.poller
```

---

## Stack

- **Python** 3.11
- **FastAPI** 0.104.1 / **Pydantic** v2 (Ingestion service only — others are workers, no HTTP layer)
- **PyJWT** 2.8.0 with `cryptography` for RS256 (Ingestion)
- **SQLAlchemy 2.0** (async) + **asyncpg** + **alembic** (Orchestrator owns schema)
- **aioboto3** for AWS SDK access (SQS, S3, DynamoDB, Bedrock, SES)
- **httpx** for outbound HTTP (JWKS, Zoho, Trexedia)
- **Docker** + ECS Fargate for all three services; per-service `Dockerfile` (prod, multi-stage) and `Dockerfile.local` (dev, hot-reload via `docker-compose.yml`)

## Repository structure

```
Uniglobe/
├── Ingestion service/       # Zoho webhook receiver (HTTP, Fargate)
├── Orchestrator service/    # SQS worker — pipeline + replies (Fargate)
├── Ticket resolver service/ # SQS worker — ticket events (Fargate)
├── README.md
└── DOCKER.md
```
