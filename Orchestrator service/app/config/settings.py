import os
from typing import Optional

from pydantic_settings import BaseSettings


def _resolve_env_file() -> list[str]:
    """
    Load the base .env first, then overlay with .env.{ENVIRONMENT}.
    ENVIRONMENT can be set as an OS env var or in the base .env file.
    """
    env = os.getenv("ENVIRONMENT", "dev")
    env_file = f".env.{env}"
    if os.path.isfile(env_file):
        return [".env", env_file]
    return [".env"]


class Settings(BaseSettings):
    """Application settings"""

    app_name: str = "Uniglobe Orchestrator Service"
    app_version: str = "1.0.0"
    environment: str = "dev"

    # Database settings (PostgreSQL)
    database_url: str = "postgresql+asyncpg://postgres:postgres@localhost:5432/uniglobe"
    db_pool_size: int = 5
    db_max_overflow: int = 10
    db_pool_recycle: int = 300

    # AWS credentials / region
    aws_access_key_id: Optional[str] = None
    aws_secret_access_key: Optional[str] = None
    aws_region: str = "ap-south-2"

    # AWS S3 settings (audit/log bucket shared across services)
    s3_audit_bucket_name: str = "uniglobe-audit"
    s3_endpoint_url: Optional[str] = None  # For LocalStack or MinIO in development

    # AWS SQS — inbox queue this service consumes from
    sqs_inbox_queue_url: str = ""
    sqs_endpoint_url: Optional[str] = None  # For LocalStack in development

    # SQS poller tuning (used by the local poller; Lambda event source ignores these)
    sqs_max_messages: int = 10          # 1..10
    sqs_wait_time_seconds: int = 20     # long-poll window, 0..20
    sqs_visibility_timeout: int = 60    # seconds

    # AWS SES — agent-facing alert emails on soft pipeline failures
    ses_region: str = "ap-south-2"
    ses_endpoint_url: Optional[str] = None  # For LocalStack in development
    ses_from_address: str = ""              # Must be a verified SES identity
    ses_triage_recipients: str = ""         # Comma-separated list of agent emails

    # AWS Bedrock — LLM inference for the orchestration pipeline
    bedrock_region: str = "ap-south-1"
    bedrock_model_id: str = "global.amazon.nova-2-lite-v1:0"
    bedrock_max_tokens: int = 1024
    bedrock_temperature: float = 0.0
    bedrock_top_p: float = 0.9

    # Zoho Desk OAuth client credentials (used to post replies back to Zoho)
    zoho_desk_client_id: Optional[str] = None
    zoho_desk_client_secret: Optional[str] = None
    zoho_desk_refresh_token: Optional[str] = None
    zoho_desk_org_id: Optional[str] = None
    zoho_accounts_base_url: str = "https://accounts.zoho.in"
    zoho_desk_base_url: str = "https://desk.zoho.in"
    zoho_ticket_url_template: str = (
        "https://desk.zoho.in/agent/zunatravel/zuna/tickets/details/{ticket_id}"
    )

    class Config:
        env_file = _resolve_env_file()
        env_file_encoding = "utf-8"
        case_sensitive = False


settings = Settings()
