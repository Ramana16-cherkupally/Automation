import os
from typing import Optional

from pydantic import model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


def _resolve_env_file() -> tuple[str, ...]:
    """
    Load the base .env first, then overlay with .env.{ENVIRONMENT}.
    If ENVIRONMENT=local, load .env, .env.dev, and then .env.local.
    ENVIRONMENT can be set as an OS env var or in the base .env file.

    Returns a tuple so it slots directly into SettingsConfigDict's env_file
    (DotenvType) — a list[str] is invariant-incompatible there.
    """
    env = os.getenv("ENVIRONMENT", "dev")
    if env == "local":
        files: list[str] = []
        if os.path.isfile(".env"):
            files.append(".env")
        if os.path.isfile(".env.dev"):
            files.append(".env.dev")
        if os.path.isfile(".env.local"):
            files.append(".env.local")
        return tuple(files)
    env_file = f".env.{env}"
    if os.path.isfile(env_file):
        return (".env", env_file)
    return (".env",)


class Settings(BaseSettings):
    """Application settings"""

    model_config = SettingsConfigDict(
        env_file=_resolve_env_file(),
        env_file_encoding="utf-8",
        case_sensitive=False,
    )

    app_name: str = "Uniglobe Orchestrator Service"
    app_version: str = "1.0.0"
    environment: str = "dev"

    # Database settings (PostgreSQL)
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

    # AWS credentials / region
    aws_access_key_id: Optional[str] = None
    aws_secret_access_key: Optional[str] = None
    aws_region: str = "ap-south-2"

    # AWS S3 settings (audit/log bucket shared across services)
    s3_audit_bucket_name: str = "uniglobe-audit"
    s3_endpoint_url: Optional[str] = None  # For LocalStack or MinIO in development

    # AWS DynamoDB — conversation-context cache for LLM messages
    dynamodb_endpoint_url: Optional[str] = None  # For LocalStack in development
    dynamodb_conversations_table: str = "uniglobe_conversations"
    # DynamoDB TTL attribute is honored within 48h of the timestamp; expired
    # items are filtered from reads regardless of actual deletion timing.
    dynamodb_conversation_ttl_days: int = 45

    # AWS SQS — inbox queue this service consumes from
    sqs_inbox_queue_url: str = ""
    # Outbound high-priority queue for boarding-pass re-automation. When empty,
    # the boarding-pass flow logs a QUEUE_SKIPPED warning instead of enqueuing.
    sqs_high_priority_queue_url: str = ""
    sqs_endpoint_url: Optional[str] = None  # For LocalStack in development

    # SQS poller tuning
    sqs_max_messages: int = 10          # 1..10
    sqs_wait_time_seconds: int = 20     # long-poll window, 0..20
    sqs_visibility_timeout: int = 60    # seconds

    # AWS SES — agent-facing alert emails on soft pipeline failures
    ses_region: str = "ap-south-2"
    ses_endpoint_url: Optional[str] = None  # For LocalStack in development
    ses_from_address: str = ""              # Must be a verified SES identity
    ses_triage_recipients: str = ""         # Comma-separated list of agent emails

    # Hard-failure (uncaught exception / malformed-envelope) alert recipients.
    # Distinct from `ses_triage_recipients` so dev gets paged on system breakage
    # without subscribing to per-ticket soft-failure noise.
    ses_system_alert_recipients: str = "support-dev.uniglobe@phoebusai.com"

    # AWS Bedrock — LLM inference for the orchestration pipeline
    bedrock_region: str = "ap-south-1"
    bedrock_model_id: str = "global.amazon.nova-2-lite-v1:0"
    bedrock_max_tokens: int = 1024
    bedrock_entity_max_tokens: int = 4096
    bedrock_temperature: float = 0.0
    bedrock_top_p: float = 0.9

    # Trexedia outbound API — Flight Search.
    # When trexedia_api_key is empty, search_flights raises — there is no
    # fixture fallback (the orchestrator must run against a real key in every
    # environment).
    trexedia_base_url: str = "https://uat.trexedia.com"
    trexedia_api_key: str = ""
    trexedia_request_timeout_seconds: float = 30.0
    # Cap flight rows rendered per time-zone bucket in the email.
    trexedia_max_options_per_zone: int = 10
    # Tier → fare-family mapping. Single family name per tier (case-insensitive),
    # matched against keys in the Trexedia `faredetails` map. Tiers whose family
    # is absent from a given option render as an em-dash in that column rather
    # than excluding the flight.
    trexedia_tier_saver_family: str = "RETAIL"
    trexedia_tier_sme_family: str = "SME Fare"
    trexedia_tier_corporate_family: str = "CORP"

    # Zoho Desk OAuth client credentials (used to post replies back to Zoho)
    zoho_desk_client_id: Optional[str] = None
    zoho_desk_client_secret: Optional[str] = None
    zoho_desk_refresh_token: Optional[str] = None
    zoho_desk_org_id: Optional[str] = None
    zoho_accounts_base_url: str = "https://accounts.zoho.in"
    zoho_desk_base_url: str = "https://desk.zoho.in"
    # "From" address for outgoing customer replies (must be a verified agent
    # email in Zoho Desk for the relevant department). When unset, the
    # orchestrator posts the internal comment but skips the customer reply.
    zoho_reply_from_email_address: Optional[str] = None
    # Fallback agent-URL template, used only when the ticket's authoritative
    # `webUrl` cannot be fetched from Zoho (see zoho.get_ticket_web_url). The
    # department slug here is a guess — tickets can belong to any department,
    # so the live `webUrl` is always preferred.
    zoho_ticket_url_template: str = (
        "https://desk.zoho.in/agent/zunatravel/zuna/tickets/details/{ticket_id}"
    )

    # Static guide attached to every successful FLIGHT_OPTIONS customer reply.
    # A bare filename is resolved against the bundled app/assets directory; an
    # absolute path is used as-is. Set empty to disable the attachment.
    flight_options_attachment_path: str = "Airline-Fare-Rules-Corporate-Travel-Guide.pdf"

    # Inbound-attachment OCR/extraction — turn images/PDFs/Office files attached
    # to a customer email into text that is appended to the message before
    # classification + entity extraction. Disabled by default for a gated
    # production rollout: enable only once the Zoho attachment endpoints are
    # confirmed against a live ticket. Textract reuses the Bedrock AWS creds and
    # region (see aws.bedrock_client.get_session).
    attachments_enabled: bool = True
    # Skip any single attachment larger than this (Textract sync limit is ~5 MB;
    # also guards memory and download cost).
    attachment_max_bytes: int = 5 * 1024 * 1024
    # Cap how many attachments we process per thread (bounds latency/cost).
    attachment_max_count: int = 5
    # Skip IMAGES smaller than this — inline signature logos, icons and tracking
    # pixels are tiny, while a real flight screenshot is much larger. Bounds wasted
    # Textract calls and OCR noise. Applies to images only (a small PDF/Office file
    # can be a genuine one-line request). Tunable: raise it if larger logos slip
    # through, lower it if a small screenshot is wrongly skipped. Size 0/unknown is
    # never skipped.
    attachment_min_image_bytes: int = 3072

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

            # DynamoDB Endpoint URL
            if self.dynamodb_endpoint_url and "localhost" in self.dynamodb_endpoint_url:
                self.dynamodb_endpoint_url = self.dynamodb_endpoint_url.replace("localhost", "ministack")
            elif self.dynamodb_endpoint_url and "127.0.0.1" in self.dynamodb_endpoint_url:
                self.dynamodb_endpoint_url = self.dynamodb_endpoint_url.replace("127.0.0.1", "ministack")

            # SQS Endpoint URL
            if self.sqs_endpoint_url and "localhost" in self.sqs_endpoint_url:
                self.sqs_endpoint_url = self.sqs_endpoint_url.replace("localhost", "ministack")
            elif self.sqs_endpoint_url and "127.0.0.1" in self.sqs_endpoint_url:
                self.sqs_endpoint_url = self.sqs_endpoint_url.replace("127.0.0.1", "ministack")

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


settings = Settings()
