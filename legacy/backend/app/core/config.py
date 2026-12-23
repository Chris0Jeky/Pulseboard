"""
Core configuration module for Pulseboard.

Uses pydantic-settings to load configuration from environment variables.
"""

import json
import re
from ipaddress import ip_network

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Application settings loaded from environment variables."""

    model_config = SettingsConfigDict(
        env_file=".env",
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # API settings
    api_host: str = "0.0.0.0"
    api_port: int = 8000
    api_reload: bool = False

    # Database settings
    database_url: str = "sqlite:///./pulseboard.db"

    # CORS settings
    cors_origins: list[str] | str = [
        "http://localhost:5173",
        "http://localhost:5174",
        "http://localhost:5175",
        "http://localhost:5176",
        "http://localhost:3000",
    ]

    @field_validator("cors_origins", mode="before")
    @classmethod
    def parse_cors_origins(cls, value: object) -> list[str] | str:
        """Parse CORS origins from a JSON array, comma-separated string, or list."""
        if isinstance(value, str):
            if value.startswith("["):
                parsed: object = json.loads(value)
                if isinstance(parsed, list) and all(
                    isinstance(origin, str) for origin in parsed
                ):
                    return parsed
                raise ValueError("CORS origins JSON must be an array of strings")
            return [origin.strip() for origin in value.split(",")]
        if isinstance(value, list) and all(isinstance(origin, str) for origin in value):
            return value
        raise ValueError("CORS origins must be a string or list of strings")

    # Where http_json feeds may connect besides this computer: host names, addresses or networks.
    http_feed_allowed_hosts: list[str] | str = []

    @field_validator("http_feed_allowed_hosts", mode="before")
    @classmethod
    def parse_http_feed_allowed_hosts(cls, value: object) -> list[str]:
        """Parse a JSON array, comma-separated string, or list, and refuse entries that could never match."""
        if isinstance(value, str):
            value = json.loads(value) if value.startswith("[") else value.split(",")
        if not isinstance(value, list) or not all(isinstance(v, str) for v in value):
            raise ValueError("HTTP feed hosts must be a string or list of strings")
        hosts = [v.strip().lower().rstrip(".") for v in value if v.strip()]
        for host in hosts:
            try:
                ip_network(host, strict=False)
            except ValueError:
                if not re.fullmatch(r"[a-z0-9_]([a-z0-9_.-]*[a-z0-9_])?", host):
                    raise ValueError(
                        f"HTTP feed host {host!r} must be a host name, address or network, "
                        "without scheme, port or wildcard"
                    ) from None
        return hosts

    # Data Hub settings
    history_window_minutes: int = 10

    # Logging
    log_level: str = "INFO"

    # Application metadata
    app_name: str = "Pulseboard"
    app_version: str = "0.1.0"
    app_description: str = "Real-time, pluggable data dashboard"


# Global settings instance
settings = Settings()
