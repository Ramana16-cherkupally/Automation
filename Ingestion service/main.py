from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
import logging

from app.routers import webhook_router
from app.config import settings

# Configure logging
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)s | %(name)s | %(message)s",
)

logger = logging.getLogger(__name__)

# Create FastAPI app
app = FastAPI(
    title=settings.app_name,
    version=settings.app_version,
    description="Ingestion service for Uniglobe"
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


# Legacy endpoints (kept for compatibility)
@app.get("/users")
def get_users():
    logger.info("Fetching users")
    return ["user1", "user2"]


@app.post("/users")
def create_user(name: str):
    logger.info(f"Creating user: {name}")
    return {"user_created": name}
