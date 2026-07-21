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

    app_name: str = "Uniglobe Ticket Resolver Service"
    app_version: str = "1.0.0"
    environment: str = "dev"

    # Database settings (PostgreSQL)
    database_url: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/uniglobe"
    db_pool_size: int = 5
    db_max_overflow: int = 10
    db_pool_recycle: int = 300

    # --- Temporary: RDS IAM auth feature flag ---
    # When DB_IAM_AUTH=true, app/db/iam_auth.py builds the engine URL from
    # the DB_IAM_* fields below and refreshes the 15-min token on every new
    # connection. Remove this block (and app/db/iam_auth.py) once standard
    # RDS password auth is back.
    db_iam_auth: bool = False
    db_iam_host: Optional[str] = None
    db_iam_port: int = 5432
    db_iam_user: Optional[str] = None
    db_iam_dbname: Optional[str] = None
    db_iam_ssl_mode: str = "require"
    # --------------------------------------------

    # AWS credentials / region
    aws_access_key_id: Optional[str] = None
    aws_secret_access_key: Optional[str] = None
    aws_region: str = "ap-south-2"

    # AWS S3 settings (audit/log bucket shared with ingestion service)
    s3_audit_bucket_name: str = "uniglobe-audit"
    s3_endpoint_url: Optional[str] = None  # For LocalStack or MinIO in development

    # AWS SQS — same queue the ingestion service writes to
    sqs_ticket_event_queue_url: str = ""
    sqs_endpoint_url: Optional[str] = None  # For LocalStack in development

    # AWS SQS — downstream inbox queue for validated, employee-authored messages
    sqs_inbox_queue_url: str = ""

    # SQS poller tuning
    sqs_max_messages: int = 10          # 1..10
    sqs_wait_time_seconds: int = 20     # long-poll window, 0..20
    sqs_visibility_timeout: int = 60    # seconds

    # AWS SES — hard-failure alert emails (PROCESSING_FAILURE / PARSE_FAILURE)
    ses_region: str = "ap-south-2"
    ses_endpoint_url: Optional[str] = None  # For LocalStack in development
    ses_from_address: str = ""              # Must be a verified SES identity
    ses_system_alert_recipients: str = "support-dev.uniglobe@phoebusai.com"

    # Zoho Desk OAuth client credentials (used to post replies back to Zoho)
    zoho_desk_client_id: Optional[str] = None
    zoho_desk_client_secret: Optional[str] = None
    zoho_desk_refresh_token: Optional[str] = None
    zoho_desk_org_id: Optional[str] = None
    zoho_accounts_base_url: str = "https://accounts.zoho.in"
    zoho_desk_base_url: str = "https://desk.zoho.in"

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
            if self.sqs_endpoint_url and "localhost" in self.sqs_endpoint_url:
                self.sqs_endpoint_url = self.sqs_endpoint_url.replace("localhost", "ministack")
            elif self.sqs_endpoint_url and "127.0.0.1" in self.sqs_endpoint_url:
                self.sqs_endpoint_url = self.sqs_endpoint_url.replace("127.0.0.1", "ministack")

            # SQS Ticket Event Queue URL
            if self.sqs_ticket_event_queue_url and "localhost" in self.sqs_ticket_event_queue_url:
                self.sqs_ticket_event_queue_url = self.sqs_ticket_event_queue_url.replace("localhost", "ministack")
            elif self.sqs_ticket_event_queue_url and "127.0.0.1" in self.sqs_ticket_event_queue_url:
                self.sqs_ticket_event_queue_url = self.sqs_ticket_event_queue_url.replace("127.0.0.1", "ministack")

            # SQS Inbox Queue URL
            if self.sqs_inbox_queue_url and "localhost" in self.sqs_inbox_queue_url:
                self.sqs_inbox_queue_url = self.sqs_inbox_queue_url.replace("localhost", "ministack")
            elif self.sqs_inbox_queue_url and "127.0.0.1" in self.sqs_inbox_queue_url:
                self.sqs_inbox_queue_url = self.sqs_inbox_queue_url.replace("127.0.0.1", "ministack")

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
