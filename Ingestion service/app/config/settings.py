import os

from pydantic_settings import BaseSettings
from typing import Optional

def _resolve_env_file() -> list[str]:
    """
    Load the base .env first, then overlay with .env.{ENVIRONMENT}.
    ENVIRONMENT can be set as an OS env var or in the base .env file.
    """
    env = os.getenv("ENVIRONMENT", "dev")
    env_file = f".env.{env}"
    # Base .env is loaded first; the environment-specific file overrides it
    if os.path.isfile(env_file):
        return [".env", env_file]
    return [".env"]


class Settings(BaseSettings):
    """Application settings"""

    # App settings
    app_name: str = "Uniglobe Ingestion Service"
    app_version: str = "1.0.0"
    environment: str = "dev"

    # Zoho Desk settings
    zoho_desk_api_key: Optional[str] = None
    zoho_desk_org_id: Optional[str] = None

    # Webhook settings
    webhook_secret: Optional[str] = None
    webhook_timeout: int = 30  # seconds

    # Database settings (AWS Aurora PostgreSQL)
    database_url: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/uniglobe"
    db_pool_size: int = 5
    db_max_overflow: int = 10
    db_pool_recycle: int = 300

    # AWS S3 settings
    aws_access_key_id: Optional[str] = None
    aws_secret_access_key: Optional[str] = None
    aws_region: str = "ap-south-2"
    s3_bucket_name: str = ""
    s3_audit_bucket_name: str = "uniglobe-audit"
    s3_endpoint_url: Optional[str] = None  # For LocalStack or MinIO in development

    # AWS SQS settings
    sqs_ticket_event_queue_url: str = ""

    @property
    def resource_prefix(self) -> str:
        """Canonical prefix for all AWS resources: 'uniglobe-dev' or 'uniglobe-prod'."""
        return f"uniglobe-{self.environment}"

    class Config:
        env_file = _resolve_env_file()
        env_file_encoding = "utf-8"
        case_sensitive = False


# Create settings instance
settings = Settings()
