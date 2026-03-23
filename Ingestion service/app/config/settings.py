from pydantic_settings import BaseSettings
from typing import Optional


class Settings(BaseSettings):
    """Application settings"""
    
    # App settings
    app_name: str = "Uniglobe Ingestion Service"
    app_version: str = "1.0.0"
    environment: str = "development"
    
    # Zoho Desk settings
    zoho_desk_api_key: Optional[str] = None
    zoho_desk_org_id: Optional[str] = None
    
    # Webhook settings
    webhook_secret: Optional[str] = None
    webhook_timeout: int = 30  # seconds
    
    class Config:
        env_file = ".env"
        env_file_encoding = "utf-8"
        case_sensitive = False


# Create settings instance
settings = Settings()
