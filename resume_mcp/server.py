"""Hosted SSE MCP server for Poke resume generation."""

from __future__ import annotations

import os
from pathlib import Path

import uvicorn
from mcp.server.fastmcp import Context, FastMCP
from starlette.applications import Starlette
from starlette.datastructures import Headers
from starlette.requests import Request
from starlette.responses import FileResponse, JSONResponse
from starlette.routing import Mount, Route

from .contracts import ResumeChange
from .persistence import workflows
from .security import (
    AuthenticationError,
    RateLimitError,
    authenticate_api_key,
    authenticate_headers,
    check_rate_limit,
    public_base_url,
    read_download_token,
    transport_security_settings,
    validate_configuration,
)
from .service import (
    add_file_urls,
    apply_structured_changes,
    check_company_history as check_company_history_service,
    check_job_fit as check_job_fit_service,
    continue_resume_action as continue_action_service,
    finalize_resume as finalize_service,
    get_application_profile as get_application_profile_service,
    get_question_bank_answers as get_question_bank_answers_service,
    get_resume_status as status_service,
    list_identities as list_identities_service,
    mark_job_applied as mark_job_applied_service,
    render_resume_document as render_document_service,
    start_resume_generation as start_service,
)
from . import service as resume_service


mcp = FastMCP(
    "Resume Generator",
    instructions=(
        "Screen jobs, generate tailored resumes, retrieve application profiles and ATS question-bank answers, "
        "download finalized PDFs, and mark jobs applied through the local resume pipeline. "
        "Recommended bot flow: call check_job_fit and check_company_history first, then start_resume_generation, "
        "poll get_resume_status, resolve any action_required items via continue_resume_action, finalize_resume, "
        "download the PDF with sha256 verification, apply using get_application_profile and get_question_bank_answers, "
        "and finally call mark_job_applied. Never call finalize_resume without explicit confirmation."
    ),
    host=os.getenv("MCP_HOST", "127.0.0.1"),
    port=int(os.getenv("MCP_PORT", "8010")),
    transport_security=transport_security_settings(),
)


def _request(ctx: Context) -> Request:
    request = ctx.request_context.request
    if not isinstance(request, Request):
        raise RuntimeError("This tool requires the hosted HTTP/SSE transport.")
    return request


def _user(ctx: Context) -> str:
    user_id = authenticate_headers(_request(ctx).headers)
    check_rate_limit(user_id)
    return user_id


def _with_files(
    response: dict,
    ctx: Context,
    poke_user_id: str,
    *,
    include_docx: bool = False,
) -> dict:
    return add_file_urls(
        response,
        poke_user_id=poke_user_id,
        base_url=public_base_url(_request(ctx)),
        include_docx=include_docx,
    )


@mcp.tool()
def check_job_fit(
    job_description: str,
    ctx: Context,
    company_name: str = "",
    role_title: str = "",
    location: str = "",
    resume_mode: str = "professional",
    force_refresh: bool = False,
) -> dict:
    """Screen a JD before generation. Returns suitable, reasons, signals, and recommended_resume_mode."""
    _user(ctx)
    return check_job_fit_service(
        job_description=job_description,
        company_name=company_name,
        role_title=role_title,
        location=location,
        resume_mode=resume_mode,
        force_refresh=force_refresh,
    )


@mcp.tool()
def check_company_history(
    company_name: str,
    ctx: Context,
    role_title: str = "",
    source_url: str = "",
) -> dict:
    """Check prior applications for a company/role/URL to avoid duplicate applications."""
    _user(ctx)
    return check_company_history_service(
        company_name=company_name,
        role_title=role_title,
        source_url=source_url,
    )


@mcp.tool()
def list_identities(ctx: Context) -> dict:
    """List configured contact identities available for resume generation and ATS autofill."""
    _user(ctx)
    return list_identities_service()


@mcp.tool()
def get_application_profile(ctx: Context, identity_id: str = "") -> dict:
    """Return candidate contact info, links, work authorization, education, and experience JSON for applying."""
    _user(ctx)
    return get_application_profile_service(identity_id=identity_id)


@mcp.tool()
def get_question_bank_answers(ctx: Context, identity_id: str = "") -> dict:
    """Return canonical ATS screening question answers merged with the candidate's profile preferences."""
    _user(ctx)
    return get_question_bank_answers_service(identity_id=identity_id)


@mcp.tool()
def start_resume_generation(
    job_description: str,
    ctx: Context,
    identity_id: str = "",
    company_name: str = "",
    role_title: str = "",
    source_url: str = "",
    external_job_id: str = "",
    ats_platform: str = "",
    resume_mode: str = "professional",
    force_unsuitable: bool = False,
    confirm_profile_switch: bool = False,
) -> dict:
    """Start an idempotent, job-fit-gated resume generation from a raw JD using the canonical pipeline."""
    user_id = _user(ctx)
    if len(job_description.strip()) < 120:
        raise ValueError("The job description must contain at least 120 characters.")
    return start_service(
        poke_user_id=user_id,
        job_description=job_description,
        identity_id=identity_id,
        company_name=company_name,
        role_title=role_title,
        source_url=source_url,
        external_job_id=external_job_id,
        ats_platform=ats_platform,
        resume_mode=resume_mode,
        force_unsuitable=force_unsuitable,
        confirm_profile_switch=confirm_profile_switch,
    )


@mcp.tool()
def get_resume_status(
    draft_id: str,
    ctx: Context,
    include_review: bool = False,
    include_docx: bool = False,
    wait_seconds: int = 0,
) -> dict:
    """Check progress. Set include_docx only when the user explicitly asks for DOCX."""
    user_id = _user(ctx)
    if wait_seconds < 0 or wait_seconds > 60:
        raise ValueError("wait_seconds must be between 0 and 60.")
    response = status_service(
        poke_user_id=user_id,
        workflow_id=draft_id,
        include_review=include_review,
        wait_seconds=wait_seconds,
    )
    return _with_files(response, ctx, user_id, include_docx=include_docx)


@mcp.tool()
def mark_job_applied(
    draft_id: str,
    ctx: Context,
    source: str = "",
    application_url: str = "",
    notes: str = "",
    applied_date: str = "",
) -> dict:
    """Lock a finalized draft as Applied and record it in the tracker database."""
    user_id = _user(ctx)
    return mark_job_applied_service(
        poke_user_id=user_id,
        workflow_id=draft_id,
        source=source,
        application_url=application_url,
        notes=notes,
        applied_date=applied_date,
    )


@mcp.tool()
def continue_resume_action(
    draft_id: str,
    action_id: str,
    selection: str | dict,
    ctx: Context,
) -> dict:
    """Resolve the current identity, duplicate, retry, review, or confirmation action."""
    user_id = _user(ctx)
    response = continue_action_service(
        poke_user_id=user_id,
        workflow_id=draft_id,
        action_id=action_id,
        selection=selection,
    )
    return _with_files(response, ctx, user_id)


@mcp.tool()
def update_resume_draft(
    draft_id: str,
    base_revision: int,
    changes: list[ResumeChange],
    ctx: Context,
) -> dict:
    """Apply atomic, revision-protected edits without running Luna again."""
    user_id = _user(ctx)
    return apply_structured_changes(
        poke_user_id=user_id,
        workflow_id=draft_id,
        base_revision=base_revision,
        changes=changes,
    )


@mcp.tool()
def finalize_resume(
    draft_id: str,
    base_revision: int,
    confirmed: bool,
    ctx: Context,
    include_docx: bool = False,
) -> dict:
    """Finalize files after confirmation; return DOCX only when explicitly requested."""
    user_id = _user(ctx)
    response = finalize_service(
        poke_user_id=user_id,
        workflow_id=draft_id,
        base_revision=base_revision,
        confirmed=confirmed,
    )
    return _with_files(response, ctx, user_id, include_docx=include_docx)


@mcp.tool()
def render_resume_document(
    resume: dict,
    output: dict,
    ctx: Context,
) -> dict:
    """Create DOCX/PDF directly from authoritative JSON without AI or profile fallback."""
    _user(ctx)
    return render_document_service(resume=resume, output=output)


class McpAuthenticationMiddleware:
    """Authenticate MCP HTTP scopes without buffering the SSE response stream."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        path = str(scope.get("path", ""))
        if path == "/health" or path.startswith("/downloads/"):
            await self.app(scope, receive, send)
            return
        try:
            # Poke's integration test authenticates tool discovery with the API
            # key but does not attach a user ID until an actual tool invocation.
            authenticate_api_key(Headers(scope=scope))
        except (AuthenticationError, RuntimeError) as exc:
            response = JSONResponse({"error": str(exc)}, status_code=401)
            await response(scope, receive, send)
            return
        await self.app(scope, receive, send)


async def health(_request: Request):
    db_ok = True
    try:
        resume_service.resume_app.current_identity_profiles()
    except Exception:
        db_ok = False
    transports = ["sse"]
    if hasattr(mcp, "streamable_http_app"):
        transports.append("streamable-http")
    return JSONResponse({
        "status": "ok" if db_ok else "degraded",
        "db_ok": db_ok,
        "openai_configured": bool(os.getenv("OPENAI_API_KEY", "").strip()),
        "transports": transports,
    })


async def download(request: Request):
    try:
        payload = read_download_token(request.path_params["token"])
        workflow = workflows.get(payload["workflow_id"])
        if not workflow or not workflow.get("resume_draft_id"):
            raise AuthenticationError("This download does not belong to the workflow.")
        draft = resume_service.resume_app.extension_draft_payload(
            resume_service.resume_app.extension_drafts.get(workflow["resume_draft_id"])
        )
        if int(draft.get("resume_revision") or 1) != int(payload.get("revision") or 0):
            raise AuthenticationError("This download link is for an older resume revision.")
        if (
            draft.get("pdf_stale")
            or int(draft.get("pdf_revision") or 0) != int(draft.get("resume_revision") or 1)
        ):
            raise AuthenticationError("The generated files are stale.")
        kind = str(payload.get("kind", ""))
        if kind not in {"pdf", "docx"}:
            raise AuthenticationError("Unsupported download type.")
        path = resume_service.resume_app.require_within_output(
            str(draft.get(f"{kind}_path", ""))
        )
        media_type = (
            "application/pdf"
            if kind == "pdf"
            else "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        )
        return FileResponse(
            Path(path),
            media_type=media_type,
            filename=Path(path).name,
        )
    except AuthenticationError as exc:
        return JSONResponse({"error": str(exc)}, status_code=403)
    except (KeyError, FileNotFoundError, ValueError):
        return JSONResponse({"error": "The requested file is unavailable."}, status_code=404)


_routes = [
    Route("/health", health, methods=["GET"]),
    Route("/downloads/{token:str}", download, methods=["GET"]),
]
if hasattr(mcp, "streamable_http_app"):
    _routes.append(Mount("/stream", app=mcp.streamable_http_app()))
_routes.append(Mount("/", app=mcp.sse_app()))
application = Starlette(routes=_routes)
application = McpAuthenticationMiddleware(application)


def main() -> None:
    validate_configuration()
    uvicorn.run(
        application,
        host=os.getenv("MCP_HOST", "127.0.0.1"),
        port=int(os.getenv("MCP_PORT", "8010")),
        log_level=os.getenv("MCP_LOG_LEVEL", "info").lower(),
    )


if __name__ == "__main__":
    main()
