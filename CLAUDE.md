# Uniglobe — Claude Project Guide

## Project Overview

Uniglobe is a three-service backend system that ingests, orchestrates, and resolves support tickets from Zoho Desk.

| Service | Directory | Runtime | Deployment |
|---|---|---|---|
| Ingestion Service | `Ingestion service/` | FastAPI + Uvicorn | Docker (port 8000) |
| Orchestrator Service | `Orchestrator service/` | FastAPI + Uvicorn | Docker (port 8002) |
| Ticket Resolver Service | `Ticket resolver service/` | FastAPI + Mangum | AWS Lambda |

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

A FastAPI + Uvicorn app that runs in dual mode: it exposes HTTP APIs **and** consumes messages from an SQS inbox queue. Specific orchestration activities are TBD — they will be defined as the service grows.

### Running locally

```bash
cd "Orchestrator service"
pip install -r requirements.txt
uvicorn main:app --reload --port 8002
```

### Key files

| File | Purpose |
|---|---|
| `main.py` | FastAPI app entry point; also hosts the SQS consumer loop |
| `app/config/` | Pydantic settings |
| `app/services/sqs_consumer.py` | SQS inbox queue consumer / message handler |
| `app/db/` | SQLAlchemy session + models |
| `alembic/` | Migrations (see migration ownership note below) |

### API endpoints

TBD — endpoints will be added as orchestration activities are defined.

---

## Ticket Resolver Service

A FastAPI app deployed to AWS Lambda via Mangum. Currently scaffolded — no routes beyond health checks.

### Key files

| File | Purpose |
|---|---|
| `main.py` | FastAPI app + Mangum Lambda handler |
| `app/config/` | Pydantic settings |
| `app/deps.py` | FastAPI dependencies |
| `app/routers/` | Route handlers |
| `app/services/` | Business logic |
| `app/models/` | Pydantic models |

### Running locally

```bash
cd "Ticket resolver service"
pip install -r requirements.txt
uvicorn main:app --reload --port 8001
```

---

## Stack

- **Python** 3.x
- **FastAPI** 0.104.1 / **Pydantic** v2
- **PyJWT** 2.8.0 with `cryptography` for RS256
- **httpx** for async JWKS fetching
- **Mangum** 0.17.0 for Lambda adapter (Resolver service)
- **Docker** for local Ingestion service development

## Repository structure

```
Uniglobe/
├── Ingestion service/       # Webhook receiver (Docker)
├── Orchestrator service/    # SQS consumer + APIs (Docker)
├── Ticket resolver service/ # AI resolution worker (Lambda)
├── README.md
└── DOCKER.md
```
