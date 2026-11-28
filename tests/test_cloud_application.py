from copy import deepcopy
import json

import pytest

import cloud_application as cloud


URL = "https://job-boards.greenhouse.io/example/jobs/123"


def raw_job():
    return {
        "id": 123, "title": "Backend Engineer", "company_name": "Example",
        "location": {"name": "Remote US"}, "content": "&lt;p&gt;Build Python services.&lt;/p&gt;",
        "updated_at": "2026-11-01", "questions": [
            {"label": "Resume", "required": True, "fields": [
                {"name": "resume", "type": "input_file", "values": []},
                {"name": "resume_text", "type": "textarea", "values": []}]},
            {"label": "Sponsorship?", "required": True, "fields": [
                {"name": "sponsorship", "type": "multi_value_single_select", "values": [
                    {"label": "Yes", "value": 1}, {"label": "No", "value": 0}]}]},
        ],
        "compliance": [{"description": "Voluntary", "questions": [
            {"label": "Gender", "required": False, "fields": [
                {"name": "gender", "type": "multi_value_single_select", "values": [{"label": "Decline", "value": "3"}]}]}]}],
    }


def prepare(tmp_path):
    profile = {"name": "Example Candidate", "contact": {"email": "example@example.invalid"},
               "experience_history": [{"company": "Example", "title": "Engineer", "dates": "2020-2024", "enabled": True,
                                       "source_bullets": ["Built Python services."]},
                                      {"company": "Disabled", "title": "Engineer", "dates": "2019", "enabled": False}]}
    cloud.prepare(URL, profile, {}, tmp_path, raw_job())
    package = cloud.load_package(tmp_path)
    proposal = {"package_hash": package["package_hash"], "fit": {"decision": "match", "reasons": ["Python services"]},
                "resume": {"name": profile["name"], "contact": profile["contact"], "experience": [
                    {"company": "Example", "title": "Engineer", "dates": "2020-2024", "bullets": ["Built Python services."]}]},
                "evidence": {"experience.0.bullets.0": ["experience_history.0.source_bullets.0"]}, "answers": {}}
    return package, proposal


@pytest.mark.parametrize("url", [
    "http://job-boards.greenhouse.io/example/jobs/123", "https://localhost/example/jobs/123",
    "https://job-boards.greenhouse.io.evil.test/example/jobs/123",
    "https://user:pass@job-boards.greenhouse.io/example/jobs/123",
    "https://job-boards.greenhouse.io:8443/example/jobs/123",
    "https://job-boards.greenhouse.io/example/jobs/not-an-id",
])
def test_capture_only_accepts_known_public_targets(url):
    with pytest.raises(cloud.PreparationError):
        cloud.greenhouse_target(url)


def test_capture_preserves_full_schema_and_date_semantics(tmp_path):
    package, _ = prepare(tmp_path)
    assert package["job"]["date_metadata"] == {"updated_at": "2026-11-01"}
    assert package["job"]["questions"][-1]["label"] == "Gender"
    assert package["job"]["questions"][-1]["fields"][0]["values"][0]["value"] == "3"
    assert len(package["candidate"]["experience_history"]) == 1
    raw = raw_job()
    raw["id"] = 124
    with pytest.raises(cloud.PreparationError, match="does not match"):
        cloud.normalize_job(URL, raw)


def test_snapshot_and_proposal_cannot_silently_switch_jobs_or_candidates(tmp_path):
    package, proposal = prepare(tmp_path)
    proposal["package_hash"] = "another job"
    with pytest.raises(cloud.PreparationError, match="another capture"):
        cloud.validate_proposal(package, proposal)
    package["candidate"]["name"] = "Changed"
    (tmp_path / "package.json").write_text(json.dumps(package))
    with pytest.raises(cloud.PreparationError, match="facts changed"):
        cloud.load_package(tmp_path)


def test_generated_content_requires_sources_and_original_employment_identity(tmp_path):
    package, proposal = prepare(tmp_path)
    invalid = deepcopy(proposal)
    invalid["resume"]["experience"][0]["company"] = "Invented"
    with pytest.raises(cloud.PreparationError, match="Employment identity"):
        cloud.validate_proposal(package, invalid)
    invalid = deepcopy(proposal)
    invalid["evidence"] = {}
    with pytest.raises(cloud.PreparationError, match="evidence references"):
        cloud.validate_proposal(package, invalid)
    assert cloud.validate_proposal(package, proposal) == proposal["resume"]


@pytest.mark.parametrize("value", ["No", "0", False, [0], 4])
def test_single_select_uses_exact_scalar_option_value(value):
    job = cloud.normalize_job(URL, raw_job())
    with pytest.raises(cloud.PreparationError):
        cloud.application_answers(job, {"questions:1": {"sponsorship": value}}, {"file": "resume.pdf", "sha256": "abc"})


def test_resume_alternatives_and_zero_option_value_are_not_missing():
    job = cloud.normalize_job(URL, raw_job())
    rows = cloud.application_answers(job, {"questions:1": {"sponsorship": 0}}, {"file": "resume.pdf", "sha256": "abc"})
    assert rows[0]["status"] == "proposed_for_review"
    assert rows[0]["proposed_answers"]["resume"]["status"] == "prepared_not_uploaded"
    assert rows[1]["proposed_answers"] == {"sponsorship": 0}
    assert rows[2]["status"] == "unanswered_optional"


def test_unknown_answers_fail_closed():
    job = cloud.normalize_job(URL, raw_job())
    with pytest.raises(cloud.PreparationError, match="absent"):
        cloud.application_answers(job, {"unknown": {}}, {})
    with pytest.raises(cloud.PreparationError, match="Unknown field"):
        cloud.application_answers(job, {"questions:1": {"guessed_field": 0}}, {})


def test_target_employer_project_cannot_replace_candidate_project_identity(tmp_path):
    package, proposal = prepare(tmp_path)
    proposal["resume"]["projects"] = [{"name": "Employer Internet Scanner", "bullets": ["Built Python services."]}]
    with pytest.raises(cloud.PreparationError, match="Project identity"):
        cloud.validate_proposal(package, proposal)


def test_preview_remains_unapproved_and_does_not_claim_missing_pdf_is_ready(tmp_path):
    _, proposal = prepare(tmp_path)
    result = cloud.preview(tmp_path, proposal, docx_only=True)
    manifest = json.loads((cloud.Path(result["directory"]) / "preview.json").read_text())
    assert manifest["submission_enabled"] is False
    assert manifest["approval_record"] is None
    assert manifest["status"] == "awaiting_review"
    assert set(manifest["missing_required"]) == {"questions:0", "questions:1"}
    assert manifest["questions"][0]["proposed_answers"] == {}


def test_preview_escapes_employer_html(tmp_path):
    package, proposal = prepare(tmp_path)
    result = cloud.preview(tmp_path, proposal, docx_only=True)
    manifest = json.loads((cloud.Path(result["directory"]) / "preview.json").read_text())
    manifest["job"]["title"] = '<script>alert("job")</script>'
    document = cloud.preview_html(manifest)
    assert '<script>' not in document
    assert '&lt;script&gt;' in document


def test_preview_displays_select_label_instead_of_internal_value(tmp_path):
    _, proposal = prepare(tmp_path)
    proposal["answers"] = {"questions:1": {"sponsorship": 0}}
    result = cloud.preview(tmp_path, proposal, docx_only=True)
    document = (cloud.Path(result["directory"]) / "preview.html").read_text()
    assert "Required · No" in document
    assert "Required · Needs review" in document
