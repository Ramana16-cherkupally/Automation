from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
import logging

from app.routers import webhook_router
from app.config import settings
from app.db import init_db, close_db

# Configure logging
logging.basicConfig(
    level=logging.DEBUG,
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage startup and shutdown events."""
    logger.info("Starting up — initializing database")
    await init_db()
    yield
    logger.info("Shutting down — closing database connections")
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
    logger.info("Root endpoint called")
    return {
        "message": "Uniglobe Ingestion Service",
        "version": settings.app_version,
        "status": "running"
    }


@app.get("/health")
def health_check():
    logger.info("Health check called")
    return {
        "status": "healthy",
        "service": settings.app_name
    }