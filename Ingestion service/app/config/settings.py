import os

from pydantic import model_validator
from pydantic_settings import BaseSettings
from typing import Optional

def _resolve_env_file() -> list[str]:
    """
    Load the base .env first, then overlay with .env.{ENVIRONMENT}.
    If ENVIRONMENT=local, load .env, .env.dev, and then .env.local.
    ENVIRONMENT can be set as an OS env var or in the base .env file.
    """
    env = os.getenv("ENVIRONMENT", "dev")
    if env == "local":
        files = []
        if os.path.isfile(".env"):
            files.append(".env")
        if os.path.isfile(".env.dev"):
            files.append(".env.dev")
        if os.path.isfile(".env.local"):
            files.append(".env.local")
        return files
    env_file = f".env.{env}"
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

    # --- Temporary: RDS IAM auth feature flag ---
    # The current AWS plan only allows Aurora "express" with IAM database auth
    # (15-min token TTL), so DATABASE_URL cannot hold a static password. When
    # DB_IAM_AUTH=true, app/db/iam_auth.py builds the engine URL from the
    # DB_IAM_* fields below and refreshes the token on every new connection.
    # Remove this block (and app/db/iam_auth.py) once standard RDS is back.
    db_iam_auth: bool = False
    db_iam_host: Optional[str] = None
    db_iam_port: int = 5432
    db_iam_user: Optional[str] = None
    db_iam_dbname: Optional[str] = None
    db_iam_ssl_mode: str = "require"
    # --------------------------------------------

    # AWS S3 settings
    aws_access_key_id: Optional[str] = None
    aws_secret_access_key: Optional[str] = None
    aws_region: str = "ap-south-2"
    s3_audit_bucket_name: str = "uniglobe-audit"
    s3_endpoint_url: Optional[str] = None  # For LocalStack or MinIO in development

    # AWS SQS settings
    sqs_ticket_event_queue_url: str = ""
    sqs_endpoint_url: Optional[str] = None  # For LocalStack in development

    # AWS SES — hard-failure alert emails (PROCESSING_FAILURE / PARSE_FAILURE)
    ses_region: str = "ap-south-2"
    ses_endpoint_url: Optional[str] = None  # For LocalStack in development
    ses_from_address: str = ""              # Must be a verified SES identity
    ses_system_alert_recipients: str = "support-dev.uniglobe@phoebusai.com"

    @property
    def resource_prefix(self) -> str:
        """Canonical prefix for all AWS resources: 'uniglobe-dev' or 'uniglobe-prod'."""
        return f"uniglobe-{self.environment}"

    @model_validator(mode="after")
    def _validate_iam_fields(self):
        if self.db_iam_auth and not all(
            [self.db_iam_host, self.db_iam_user, self.db_iam_dbname]
        ):
            raise ValueError(
                "DB_IAM_AUTH=true requires DB_IAM_HOST, DB_IAM_USER, and DB_IAM_DBNAME"
            )
        return self

    @model_validator(mode="after")
    def _adjust_for_docker(self):
        # If running inside a Docker container, map localhost to the Docker service name
        if self.environment == "local" and (os.path.exists("/.dockerenv") or os.environ.get("AM_I_IN_A_DOCKER_CONTAINER")):
            # Database URL
            if "localhost" in self.database_url:
                self.database_url = self.database_url.replace("localhost", "postgres")
            elif "127.0.0.1" in self.database_url:
                self.database_url = self.database_url.replace("127.0.0.1", "postgres")
            
            # S3 Endpoint URL
            if self.s3_endpoint_url and "localhost" in self.s3_endpoint_url:
                self.s3_endpoint_url = self.s3_endpoint_url.replace("localhost", "ministack")
            elif self.s3_endpoint_url and "127.0.0.1" in self.s3_endpoint_url:
                self.s3_endpoint_url = self.s3_endpoint_url.replace("127.0.0.1", "ministack")

            # SQS Endpoint URL
            if hasattr(self, "sqs_endpoint_url") and self.sqs_endpoint_url:
                if "localhost" in self.sqs_endpoint_url:
                    self.sqs_endpoint_url = self.sqs_endpoint_url.replace("localhost", "ministack")
                elif "127.0.0.1" in self.sqs_endpoint_url:
                    self.sqs_endpoint_url = self.sqs_endpoint_url.replace("127.0.0.1", "ministack")

            # SQS Ticket Event Queue URL
            if hasattr(self, "sqs_ticket_event_queue_url") and self.sqs_ticket_event_queue_url:
                if "localhost" in self.sqs_ticket_event_queue_url:
                    self.sqs_ticket_event_queue_url = self.sqs_ticket_event_queue_url.replace("localhost", "ministack")
                elif "127.0.0.1" in self.sqs_ticket_event_queue_url:
                    self.sqs_ticket_event_queue_url = self.sqs_ticket_event_queue_url.replace("127.0.0.1", "ministack")

            # SES Endpoint URL
            if self.ses_endpoint_url and "localhost" in self.ses_endpoint_url:
                self.ses_endpoint_url = self.ses_endpoint_url.replace("localhost", "ministack")
            elif self.ses_endpoint_url and "127.0.0.1" in self.ses_endpoint_url:
                self.ses_endpoint_url = self.ses_endpoint_url.replace("127.0.0.1", "ministack")
        return self

    class Config:
        env_file = _resolve_env_file()
        env_file_encoding = "utf-8"
        case_sensitive = False


# Create settings instance
settings = Settings()
