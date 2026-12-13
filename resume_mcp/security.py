"""Authentication and short-lived download tokens for the MCP adapter."""

from __future__ import annotations

import hashlib
import hmac
import logging
import os
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import quote
from urllib.parse import urlparse

from itsdangerous import BadSignature, SignatureExpired, URLSafeTimedSerializer
from mcp.server.transport_security import TransportSecuritySettings


DOWNLOAD_MAX_AGE_SECONDS = 24 * 60 * 60
logger = logging.getLogger(__name__)
_rate_lock = threading.Lock()
_rate_buckets: dict[str, deque[float]] = defaultdict(deque)


class RateLimitError(PermissionError):
    pass


def check_rate_limit(user_id: str, limit_per_minute: int | None = None) -> None:
    """Simple per-user sliding-window rate limit for automated bot calls."""
    limit = limit_per_minute if limit_per_minute is not None else int(os.getenv("MCP_RATE_LIMIT_PER_MINUTE", "120"))
    if limit <= 0:
        return
    now = time.monotonic()
    cutoff = now - 60.0
    with _rate_lock:
        bucket = _rate_buckets[str(user_id)]
        while bucket and bucket[0] < cutoff:
            bucket.popleft()
        if len(bucket) >= limit:
            raise RateLimitError(f"Rate limit exceeded ({limit} requests/minute). Wait before retrying.")
        bucket.append(now)


class AuthenticationError(PermissionError):
    pass


def _required_env(name: str) -> str:
    value = os.getenv(name, "").strip()
    if not value:
        raise RuntimeError(f"{name} is required for the MCP server.")
    return value


def allowed_users() -> set[str]:
    users = {
        item.strip()
        for item in _required_env("MCP_ALLOWED_POKE_USER_IDS").split(",")
        if item.strip()
    }
    if not users:
        raise RuntimeError("MCP_ALLOWED_POKE_USER_IDS must contain at least one user ID.")
    return users


def validate_configuration() -> None:
    _required_env("MCP_API_KEY")
    allowed_users()
    _required_env("MCP_SIGNING_SECRET")
    public_url = _required_env("MCP_PUBLIC_BASE_URL").rstrip("/")
    parsed = urlparse(public_url)
    if parsed.scheme != "https" or not parsed.netloc:
        raise RuntimeError("MCP_PUBLIC_BASE_URL must be a public HTTPS origin.")


def transport_security_settings() -> TransportSecuritySettings:
    public_url = _required_env("MCP_PUBLIC_BASE_URL").rstrip("/")
    parsed = urlparse(public_url)
    if parsed.scheme != "https" or not parsed.netloc:
        raise RuntimeError("MCP_PUBLIC_BASE_URL must be a public HTTPS origin.")
    return TransportSecuritySettings(
        enable_dns_rebinding_protection=True,
        allowed_hosts=[
            "127.0.0.1:*",
            "localhost:*",
            "[::1]:*",
            parsed.netloc,
        ],
        allowed_origins=[
            "http://127.0.0.1:*",
            "http://localhost:*",
            "http://[::1]:*",
            public_url,
        ],
    )


def authenticate_api_key(headers) -> None:
    configured_key = _required_env("MCP_API_KEY")
    authorization = str(headers.get("authorization", "")).strip()
    supplied_key = authorization[7:].strip() if authorization.lower().startswith("bearer ") else ""
    if not supplied_key or not hmac.compare_digest(supplied_key, configured_key):
        raise AuthenticationError("A valid bearer API key is required.")


def authenticate_headers(headers) -> str:
    authenticate_api_key(headers)
    allowed = allowed_users()
    user_id = (
        str(headers.get("x-dot-user-id", "")).strip()
        or str(headers.get("x-user-id", "")).strip()
        or str(headers.get("x-poke-user-id", "")).strip()
    )
    if not user_id:
        default_user = os.getenv("MCP_DEFAULT_USER_ID", "").strip()
        if default_user and default_user in allowed:
            return default_user
        if len(allowed) == 1:
            return next(iter(allowed))
        raise AuthenticationError(
            "User ID header (X-Dot-User-Id, X-User-Id, or X-Poke-User-Id) is missing and no single default user is configured."
        )
    if user_id not in allowed:
        logger.warning(
            "Rejected Poke user ID %r. Add it to MCP_ALLOWED_POKE_USER_IDS and restart the MCP server.",
            user_id[:200],
        )
        raise AuthenticationError("User ID is not allowed.")
    return user_id


def serializer() -> URLSafeTimedSerializer:
    secret = os.getenv("MCP_SIGNING_SECRET", "").strip() or _required_env("MCP_API_KEY")
    return URLSafeTimedSerializer(secret, salt="resume-mcp-download-v1")


def create_download_token(
    *,
    workflow_id: str,
    resume_draft_id: str,
    poke_user_id: str,
    kind: str,
    revision: int,
) -> str:
    if not workflow_id or kind not in {"pdf", "docx"} or int(revision) < 1:
        raise ValueError("Unsupported download type.")
    # The signed workflow ID is enough to recover ownership and the linked
    # draft. Keeping the token compact reduces accidental mutation when an
    # agent carries the URL into a plain-text chat response.
    return serializer().dumps([
        workflow_id,
        "p" if kind == "pdf" else "d",
        int(revision),
    ])


def read_download_token(token: str) -> dict:
    try:
        payload = serializer().loads(token, max_age=DOWNLOAD_MAX_AGE_SECONDS)
    except SignatureExpired as exc:
        raise AuthenticationError("This download link has expired.") from exc
    except BadSignature as exc:
        raise AuthenticationError("This download link is invalid.") from exc
    if (
        not isinstance(payload, list)
        or len(payload) != 3
        or payload[1] not in {"p", "d"}
    ):
        raise AuthenticationError("This download link is invalid.")
    try:
        revision = int(payload[2])
    except (TypeError, ValueError) as exc:
        raise AuthenticationError("This download link is invalid.") from exc
    return {
        "workflow_id": str(payload[0]),
        "kind": "pdf" if payload[1] == "p" else "docx",
        "revision": revision,
    }


def public_base_url(request) -> str:
    configured = os.getenv("MCP_PUBLIC_BASE_URL", "").strip().rstrip("/")
    if configured:
        return configured
    return f"{request.url.scheme}://{request.url.netloc}".rstrip("/")


def signed_download_urls(
    *,
    workflow: dict,
    draft: dict,
    poke_user_id: str,
    base_url: str,
    include_docx: bool = False,
) -> dict:
    revision = int(draft.get("resume_revision") or 1)
    result = {}
    kinds = ("pdf", "docx") if include_docx else ("pdf",)
    for kind in kinds:
        path = str(draft.get(f"{kind}_path", "")).strip()
        if not path or not Path(path).is_file():
            continue
        token = create_download_token(
            workflow_id=workflow["id"],
            resume_draft_id=draft["id"],
            poke_user_id=poke_user_id,
            kind=kind,
            revision=revision,
        )
        result[kind] = f"{base_url}/downloads/{quote(token, safe='')}"
    return result


def file_metadata_for_draft(*, draft: dict, include_docx: bool = False) -> dict:
    """Return integrity metadata (filename, sha256, byte_size, content_type, expires_at) for bot uploads."""
    expires_at = (datetime.now(timezone.utc) + timedelta(seconds=DOWNLOAD_MAX_AGE_SECONDS)).isoformat()
    meta = {}
    kinds = ("pdf", "docx") if include_docx else ("pdf",)
    for kind in kinds:
        raw_path = str(draft.get(f"{kind}_path", "")).strip()
        if not raw_path:
            continue
        path = Path(raw_path)
        if not path.is_file():
            continue
        digest = hashlib.sha256()
        with path.open("rb") as fh:
            for chunk in iter(lambda: fh.read(65536), b""):
                digest.update(chunk)
        meta[kind] = {
            "filename": path.name,
            "byte_size": path.stat().st_size,
            "sha256": digest.hexdigest(),
            "content_type": (
                "application/pdf"
                if kind == "pdf"
                else "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            ),
            "expires_at": expires_at,
        }
    return meta
