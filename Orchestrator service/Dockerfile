# ---- Builder stage ----
# Has gcc + pip; produces a self-contained venv at /opt/venv.
FROM python:3.11-slim AS builder

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1

RUN apt-get update && apt-get install -y --no-install-recommends gcc \
    && rm -rf /var/lib/apt/lists/*

RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

WORKDIR /app
COPY requirements.txt .
RUN pip install --upgrade pip && pip install -r requirements.txt


# ---- Runtime stage ----
# Copies only the venv from the builder — no gcc, no pip cache, no apt lists.
FROM python:3.11-slim AS runtime

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PATH="/opt/venv/bin:$PATH"

COPY --from=builder /opt/venv /opt/venv

WORKDIR /app
COPY . .

# Migrations are safe to run on every task start: alembic/env.py takes a
# Postgres advisory lock so concurrent runs across tasks are serialized.
CMD ["bash", "-c", "alembic upgrade head && python -m app.poller"]
