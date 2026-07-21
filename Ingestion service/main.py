from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
import logging

from app.routers import webhook_router
from app.config import settings
from app.db import close_db
from app.services.aws.s3_client import close_client as close_s3
from app.services.aws.sqs_client import close_client as close_sqs

# Configure logging — DEBUG for local, INFO for dev and prod
logging.basicConfig(
    level=logging.DEBUG if settings.environment == "local" else logging.INFO,
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)

# Outside local, silence uvicorn's per-request access log — ALB health checks
# alone generate a line every few seconds, all of it billed CloudWatch ingest.
# httpx similarly logs one INFO line per outbound request.
if settings.environment != "local":
    logging.getLogger("uvicorn.access").setLevel(logging.WARNING)
    logging.getLogger("httpx").setLevel(logging.WARNING)

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage startup and shutdown events.

    Schema migrations are owned by the orchestrator service — this service
    does not run DDL. Tables must exist (via the orchestrator's alembic run)
    before this service receives traffic.
    """
    logger.info("Starting up")
    yield
    logger.info("Shutting down — closing connections")
    await close_sqs()
    await close_s3()
    await close_db()


# Create FastAPI app
app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description="Ingestion service for Uniglobe",
    lifespan=lifespan,
)

# Add CORS middleware
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Include routers
app.include_router(webhook_router)


# Health check endpoints
@app.get("/")
def read_root():
    logger.debug("Root endpoint called")
    return {
        "message": "Uniglobe Ingestion Service",
        "version": settings.app_version,
        "status": "running"
    }


@app.get("/health")
def health_check():
    logger.debug("Health check called")
    return {
        "status": "healthy",
        "service": settings.app_name
    }