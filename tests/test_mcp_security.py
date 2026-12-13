import pytest

import resume_mcp.security as security
from resume_mcp.security import (
    AuthenticationError,
    authenticate_api_key,
    authenticate_headers,
    create_download_token,
    read_download_token,
    signed_download_urls,
    transport_security_settings,
)


def test_bearer_and_poke_user_are_both_required(monkeypatch, caplog):
    monkeypatch.setenv("MCP_API_KEY", "secret")
    monkeypatch.setenv("MCP_ALLOWED_POKE_USER_IDS", "poke-a,poke-b")

    assert authenticate_headers({
        "authorization": "Bearer secret",
        "x-poke-user-id": "poke-a",
    }) == "poke-a"
    with pytest.raises(AuthenticationError):
        authenticate_headers({
            "authorization": "Bearer wrong",
            "x-poke-user-id": "poke-a",
        })
    with pytest.raises(AuthenticationError):
        authenticate_headers({
            "authorization": "Bearer secret",
            "x-poke-user-id": "unknown",
        })
    assert "Rejected Poke user ID 'unknown'" in caplog.text


def test_transport_auth_allows_poke_discovery_without_user_id(monkeypatch):
    monkeypatch.setenv("MCP_API_KEY", "secret")

    assert authenticate_api_key({"authorization": "Bearer secret"}) is None
    with pytest.raises(AuthenticationError):
        authenticate_api_key({"authorization": "Bearer wrong"})


def test_download_token_preserves_owner_file_type_and_revision(monkeypatch):
    monkeypatch.setenv("MCP_API_KEY", "secret")
    monkeypatch.setenv("MCP_SIGNING_SECRET", "signing-secret")
    token = create_download_token(
        workflow_id="mcp-1",
        resume_draft_id="draft-1",
        poke_user_id="poke-a",
        kind="pdf",
        revision=4,
    )

    payload = read_download_token(token)

    assert payload == {"workflow_id": "mcp-1", "kind": "pdf", "revision": 4}
    assert len(token) < 120


def test_download_urls_default_to_pdf_and_add_docx_only_when_requested(
    tmp_path, monkeypatch
):
    monkeypatch.setenv("MCP_API_KEY", "secret")
    monkeypatch.setenv("MCP_SIGNING_SECRET", "signing-secret")
    pdf_path = tmp_path / "resume.pdf"
    docx_path = tmp_path / "resume.docx"
    pdf_path.write_bytes(b"pdf")
    docx_path.write_bytes(b"docx")
    workflow = {"id": "mcp-1"}
    draft = {
        "id": "draft-1",
        "resume_revision": 4,
        "pdf_path": str(pdf_path),
        "docx_path": str(docx_path),
    }

    default_files = signed_download_urls(
        workflow=workflow,
        draft=draft,
        poke_user_id="poke-a",
        base_url="https://resume.example.com",
    )
    requested_files = signed_download_urls(
        workflow=workflow,
        draft=draft,
        poke_user_id="poke-a",
        base_url="https://resume.example.com",
        include_docx=True,
    )

    assert set(default_files) == {"pdf"}
    assert set(requested_files) == {"pdf", "docx"}


def test_download_token_expiration_is_reported(monkeypatch):
    monkeypatch.setenv("MCP_API_KEY", "secret")
    monkeypatch.setenv("MCP_SIGNING_SECRET", "signing-secret")
    token = create_download_token(
        workflow_id="mcp-1",
        resume_draft_id="draft-1",
        poke_user_id="poke-a",
        kind="docx",
        revision=2,
    )
    monkeypatch.setattr(security, "DOWNLOAD_MAX_AGE_SECONDS", -1)

    with pytest.raises(AuthenticationError, match="expired"):
        read_download_token(token)


def test_server_configuration_requires_public_https_url(monkeypatch):
    monkeypatch.setenv("MCP_API_KEY", "secret")
    monkeypatch.setenv("MCP_ALLOWED_POKE_USER_IDS", "poke-a")
    monkeypatch.setenv("MCP_SIGNING_SECRET", "signing-secret")
    monkeypatch.setenv("MCP_PUBLIC_BASE_URL", "http://127.0.0.1:8010")

    with pytest.raises(RuntimeError, match="public HTTPS"):
        security.validate_configuration()


def test_transport_security_allows_configured_tunnel_and_localhost(monkeypatch):
    monkeypatch.setenv("MCP_PUBLIC_BASE_URL", "https://resume-example.ngrok-free.dev")

    settings = transport_security_settings()

    assert settings.enable_dns_rebinding_protection is True
    assert "resume-example.ngrok-free.dev" in settings.allowed_hosts
    assert "127.0.0.1:*" in settings.allowed_hosts
    assert "https://resume-example.ngrok-free.dev" in settings.allowed_origins


def test_rate_limit_blocks_after_threshold():
    security._rate_buckets.clear()
    security.check_rate_limit("bot-user", limit_per_minute=2)
    security.check_rate_limit("bot-user", limit_per_minute=2)
    with pytest.raises(security.RateLimitError):
        security.check_rate_limit("bot-user", limit_per_minute=2)
    security._rate_buckets.clear()


def test_file_metadata_returns_sha256_and_size(tmp_path):
    pdf = tmp_path / "resume.pdf"
    pdf.write_bytes(b"%PDF-1.4 test resume bytes")
    meta = security.file_metadata_for_draft(draft={"pdf_path": str(pdf)})
    assert "pdf" in meta
    assert meta["pdf"]["filename"] == "resume.pdf"
    assert meta["pdf"]["byte_size"] == len(b"%PDF-1.4 test resume bytes")
    assert len(meta["pdf"]["sha256"]) == 64
    assert meta["pdf"]["content_type"] == "application/pdf"
    assert meta["pdf"]["expires_at"]


def test_bearer_only_auth_maps_to_sole_allowed_user(monkeypatch):
    monkeypatch.setenv("MCP_API_KEY", "secret")
    monkeypatch.setenv("MCP_ALLOWED_POKE_USER_IDS", "owner-1")
    monkeypatch.delenv("MCP_DEFAULT_USER_ID", raising=False)
    assert security.authenticate_headers({"authorization": "Bearer secret"}) == "owner-1"
    assert security.authenticate_headers({"authorization": "Bearer secret", "x-dot-user-id": "owner-1"}) == "owner-1"
