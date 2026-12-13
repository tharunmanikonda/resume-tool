from copy import deepcopy

import pytest

import app
import jd_draft_experiment as jd
import resume_story_tailoring as story


ROLE_COMPANIES = {
    "mckinsey": "McKinsey & Company", "uber": "Uber", "kpmg": "KPMG", "trigent": "Trigent Software",
}
BULLETS = {
    "mckinsey": "Investigated slow SQL queries in the messaging application and tuned indexes for reporting reads, keeping expensive analytics work outside the interactive request path used by customers.",
    "uber": "Validated trip and fare records before operational review, surfacing mismatches in audit views so investigators could trace affected rides and review adjustments from the available trip data.",
    "kpmg": "Developed Spring Boot REST interfaces between PostgreSQL and audit dashboards, validating financial records before display so reviewers could inspect consistent data across reporting views and review workflows.",
}


@pytest.fixture
def blueprints():
    return [{"key": key, "company": company, "location": "US", "dates": "2020–2023",
             "default_title": "Software Engineer", "bullet_min": 1, "bullet_max": 1,
             "source_bullets": [f"Saved {key} bullet with original punctuation and 20 instances."]}
            for key, company in ROLE_COMPANIES.items()]


def decision(family="general", quote="", stack=""):
    return {"family": family, "stack_quote": quote, "stack_name": stack,
            "story_ids": {"mckinsey": "mckinsey-messaging" if family == "general" else "",
                          "uber": "", "kpmg": ""}}


@pytest.mark.parametrize(("posting", "quote", "stack", "expected"), [
    ("4+ years of software engineering experience and familiarity with Java.",
     "4+ years of software engineering experience and familiarity with Java.", "Java", ""),
    ("4+ years of hands-on Java experience.", "4+ years of hands-on Java experience.", "Java",
     "4+ years of hands-on Java experience."),
    ("Preferred Qualifications\n4+ years of hands-on Java experience.",
     "4+ years of hands-on Java experience.", "Java", ""),
    ("Expertise in Java.", "4+ years of hands-on Java experience.", "Java", ""),
])
def test_stack_years_quote_must_be_explicit(posting, quote, stack, expected):
    index = story.story_index(story.load_catalog(), ROLE_COMPANIES)
    assert story.validated_decision(decision(quote=quote, stack=stack), posting, index)["stack_quote"] == expected


def test_cross_employer_story_is_rejected():
    index = story.story_index(story.load_catalog(), ROLE_COMPANIES)
    result = decision()
    result["story_ids"]["uber"] = "mckinsey-messaging"
    with pytest.raises(ValueError, match="invalid story for uber"):
        story.validated_decision(result, "Engineer", index)


def model_fixture(result, calls, monkeypatch):
    def select(jd_text, index):
        calls.append(("story_selection", {"job_description": jd_text, "story_index": index}))
        return {key: result["story_ids"][key] for key in index}

    def route(jd_text):
        calls.append(("story_routing", {"job_description": jd_text}))
        if result["family"] != "general":
            return result["family"]
        track = result.get("general_track", "software_engineering")
        return {"data_engineering": "pipeline_engineering", "analyst_data": "data_analysis"}.get(track, track)

    monkeypatch.setattr(app, "_call_job_family", route)
    monkeypatch.setattr(app, "_call_story_selection", select)

    def model(stage, schema, prompt, inputs):
        calls.append((stage, deepcopy(inputs)))
        sources = inputs.get("selected_story_sources", {})
        if stage == "story_requirements":
            assert "story_index" not in inputs
            assert set(schema["properties"]) == {"stack_quote", "stack_name"}
            return {key: result[key] for key in schema["properties"]}
        if stage == "plan":
            return {"role_positioning": "Application engineering", "engineering_focus": ["Data validation"],
                    "experience": {key: {"title": "Invented title", "system": "Role system",
                                         "workflow": "Process records", "scope": "Application development",
                                         "assumptions": ["Validate records"]} for key in sources}}
        if stage == "targeting":
            return {"decision": "aligned", "corrections": [], "assessment": {
                "level_scope": "Developer", "team_path": "Application engineering",
                "choice_basis": "explicit_jd_scope", "primary_focus": [{
                    "source_clause_id": next(iter(jd.jd_clause_map(inputs["job_description"]))),
                    "focus": "Validate application records"}],
                "secondary_focus": [], "excluded_paths": [], "rationale": "Workflows require validated records"}}
        if stage == "core":
            skills = ([{"category": "Power Platform", "items": ["Power Apps", "Power Automate", "Dataverse", "Power BI", "SharePoint"]}]
                      if result["family"] == "power_platform"
                      else [{"category": "Backend Engineering", "items": ["REST APIs", "Data validation"]}])
            return {"headline": "Software Engineer", "summary": "Software engineer experienced in application integration and workflow validation.",
                    "skills": skills}
        if stage == "experience":
            return {"experience": {key: {"bullets": [{
                "text": BULLETS[key], "contribution_number": 1,
                "measurement": {"kind": "qualitative", "status": "qualitative", "value": "", "unit": "", "context": ""},
            }]} for key in sources}}
        if stage == "review":
            return {"snapshot_id": inputs["snapshot_id"], "titles": [], "summaries": [],
                    "skills": [], "bullets": [], "notes": []}
        raise AssertionError(stage)
    return model


@pytest.mark.parametrize(("family", "quote", "stack", "expected_stories"), [
    ("general", "", "", {"mckinsey": "mckinsey-messaging", "uber": "uber-trip-audit"}),
    ("general", "4+ years of hands-on Java experience.", "Java",
     {"mckinsey": "mckinsey-messaging", "uber": "uber-trip-audit", "kpmg": "kpmg-audit"}),
    ("power_platform", "", "",
     {"mckinsey": "mckinsey-power-platform-workflow", "uber": "uber-power-platform-operations",
      "kpmg": "kpmg-power-platform-document-workflow"}),
    ("d365_customer_service", "", "",
     {"mckinsey": "mckinsey-request-automation", "uber": "uber-exception-resolution", "kpmg": "kpmg-audit"}),
    ("d365_finance_operations", "", "",
     {"mckinsey": "mckinsey-referral", "uber": "uber-trip-payment-integration", "kpmg": "kpmg-financial-audit-integration"}),
])
def test_scoped_generation_review_export_and_resume(monkeypatch, blueprints, family, quote, stack, expected_stories):
    monkeypatch.delenv("RESUME_STORY_TAILORING", raising=False)
    calls, state = [], {}
    prompts = {}
    response = model_fixture(decision(family, quote, stack), calls, monkeypatch)

    def model(stage, schema, prompt, inputs):
        prompts[stage] = prompt
        return response(stage, schema, prompt, inputs)

    monkeypatch.setattr(app, "_jd_experiment_call", model)
    posting = quote or "Build and maintain internal workflow applications."
    result = app.generate_jd_only_resume(posting, blueprints, "professional", checkpoint=lambda _, saved: state.update(saved))
    assert result["audit"]["decision"] == "approved"
    assert result["audit"]["assumptions_unverified"] is False
    context = result["plan"]["_story_tailoring"]
    assert {key: source["story_id"] for key, source in context["sources"].items()} == expected_stories
    expected_calls = ["story_routing", "story_selection"]
    if quote:
        expected_calls.append("story_requirements")
    assert [stage for stage, _ in calls] == [*expected_calls, "plan", "targeting", "core", "experience", "review"]
    for stage in ("plan", "targeting", "core", "experience", "review"):
        supplied = next(inputs["selected_story_sources"] for name, inputs in calls if name == stage)
        assert set(supplied) == set(expected_stories)
        if family == "power_platform":
            assert all(not source["saved_employer_evidence"] for source in supplied.values())
            assert all(source["technologies"] for source in supplied.values())
            assert "Power Apps" in supplied["mckinsey"]["project_story"]
            assert "Power Automate" in supplied["uber"]["project_story"]
            assert "SharePoint" in supplied["kpmg"]["project_story"]
            stage_inputs = next(inputs for name, inputs in calls if name == stage)
            assert stage_inputs["generation_route"] == "power_platform"
            assert "bullets" not in stage_inputs["protected_employer_evidence"]["trigent"]
            assert "80%" not in " ".join(stage_inputs["resume_mode_context"]["writing_rules"])
            assert story.POWER_PLATFORM_ROUTE_POLICY in prompts[stage]
        if family == "general":
            stage_inputs = next(inputs for name, inputs in calls if name == stage)
            assert stage_inputs["generation_route"] == "software_engineering"
            assert "80%" not in " ".join(stage_inputs["resume_mode_context"]["writing_rules"])
            assert story.prompt_families.stage_rules("software_engineering", stage) in prompts[stage]
            assert story.POWER_PLATFORM_ROUTE_POLICY not in prompts[stage]
        if family.startswith("d365_"):
            stage_inputs = next(inputs for name, inputs in calls if name == stage)
            assert stage_inputs["generation_route"] == family
            assert story.prompt_families.stage_rules(family, stage) in prompts[stage]
            assert story.POWER_PLATFORM_ROUTE_POLICY not in prompts[stage]
    for role in blueprints:
        key = role["key"]
        entry = result["resume"]["experience"][key]
        assert entry["title"] == role["default_title"]
        if key not in expected_stories:
            assert entry["bullets"] == role["source_bullets"] == result["original_resume"]["experience"][key]["bullets"]
    review = next(inputs for stage, inputs in calls if stage == "review")
    assert all(item.get("role_key") not in context["protected"]
               for group in review["review_items"].values() for item in group)
    export = story.export_subject(result["resume"], context["protected"])
    assert set(export["experience"]) == set(expected_stories)
    assert not jd.bullet_writing_issues(export)
    calls.clear()
    app.generate_jd_only_resume(posting, blueprints, "professional", saved_state=state)
    assert [stage for stage, _ in calls] == ["review"]
    calls.clear()
    app.review_jd_only_resume(posting, {"_jd_only_plan": result["plan"]}, result["resume"], blueprints, repair=True)
    assert [stage for stage, _ in calls] == ["review"]
    assert {role["key"] for role in calls[0][1]["employment_headings_only"]} == set(expected_stories)


def test_trigent_only_remains_saved(monkeypatch, blueprints):
    monkeypatch.setenv("RESUME_STORY_TAILORING", "1")
    calls = []
    monkeypatch.setattr(app, "_jd_experiment_call", model_fixture(decision(), calls, monkeypatch))
    result = app.generate_jd_only_resume("Maintain operational applications.", blueprints[-1:], "professional")
    assert "experience" not in [stage for stage, _ in calls]
    assert result["resume"]["experience"]["trigent"]["bullets"] == blueprints[-1]["source_bullets"]


def test_unsupported_microsoft_products_and_metrics_are_rejected(blueprints):
    catalog = story.load_catalog()
    context = story.resolve(decision("power_platform"), catalog, blueprints,
                            story.story_index(catalog, ROLE_COMPANIES))
    draft = {"headline": "Developer", "summary": "Four years of Dynamics 365 Finance & Operations.",
             "skills": [{"category": "ERP", "items": ["Dynamics 365 Business Central"]}], "experience": {"uber": {"bullets": [
                 {"text": "Customized Dynamics 365 Finance & Operations ledgers."}]}}}
    issues = story.claim_issues(draft, context, app._numeric_tokens)
    assert any("Dynamics 365" in issue for issue in issues)


def test_export_checks_an_edited_protected_bullet():
    baseline = {"trigent": {"bullets": ["Saved original."], "company": "Trigent", "dates": "2019–2020"}}
    unchanged = {"experience": [{"company": "Trigent", "dates": "2019–2020", "bullets": ["Saved original."]}]}
    edited = deepcopy(unchanged)
    edited["experience"][0]["bullets"] = ["New short text."]
    assert not jd.bullet_writing_issues(story.export_subject(unchanged, baseline))
    assert jd.bullet_writing_issues(story.export_subject(edited, baseline))


def test_repair_can_fix_editable_bullet_without_touching_saved_roles(monkeypatch, blueprints):
    monkeypatch.setenv("RESUME_STORY_TAILORING", "1")
    calls = []
    base_model = model_fixture(decision(), calls, monkeypatch)

    def model(stage, schema, prompt, inputs):
        if stage == "repair":
            assert "trigent" not in inputs["current_draft"]["experience"]
            assert "kpmg" not in inputs["current_draft"]["experience"]
            assert any("Dataverse" in issue for issue in inputs["repair_issues"])
            old = inputs["current_draft"]["experience"]["mckinsey"]["bullets"][0]
            return {"changes": [{"target": "bullet", "role_key": "mckinsey", "bullet_number": 1,
                                 "old_text": old["text"], "replacement": {**old, "text": BULLETS["mckinsey"]}}]}
        result = base_model(stage, schema, prompt, inputs)
        if stage == "experience":
            result["experience"]["mckinsey"]["bullets"][0]["text"] = BULLETS["mckinsey"].replace("SQL queries", "Dataverse queries")
        return result

    monkeypatch.setattr(app, "_jd_experiment_call", model)
    resume = app.generate_jd_only_resume("Build backend applications.", blueprints, "professional")["resume"]
    assert resume["experience"]["mckinsey"]["bullets"] == [BULLETS["mckinsey"]]
    assert resume["experience"]["kpmg"]["bullets"] == blueprints[2]["source_bullets"]
    assert resume["experience"]["trigent"]["bullets"] == blueprints[3]["source_bullets"]


def test_microsoft_finance_evidence_does_not_support_other_dynamics_modules():
    assert story.product_evidence("X++ in Dynamics 365 Finance & Operations") == {"x++", "d365", "d365fo"}
    assert story.product_key("Dynamics 365 Customer Service") not in story.product_evidence("D365 F&O")
    assert {"powerplatform", "modeldrivenapps"} <= story.product_evidence("Developed a model-driven Power Apps solution")


@pytest.mark.parametrize("old_text", ["Old\ntext.", 'Old "quoted" text.', "Old \\ text."])
def test_old_text_with_escapes_can_be_repaired_without_an_invalid_enum(old_text):
    roles = [{"key": "uber", "bullet_min": 1}]
    draft = {"headline": "Backend Developer", "experience": {"uber": {"bullets": [{"text": old_text}]}}}
    schema = jd.repair_schema(roles, current_draft=draft)
    variants = schema["properties"]["changes"]["items"]["anyOf"]
    original = next(item["properties"]["old_text"] for item in variants if "role_key" in item["properties"])
    assert original == {"type": "string"}


def test_saved_bullets_can_reach_docx_renderer(tmp_path):
    from docx import Document
    from pdf_builder import build_resume_docx

    original = "Saved original sentence with distinctive punctuation."
    role = {"company": "Example", "dates": "2020–2023", "title": "Software Engineer", "bullets": [original]}
    out = tmp_path / "protected.docx"
    build_resume_docx({
        "_writing_policy_version": jd.WRITING_POLICY_VERSION,
        "_protected_story_bullets": {"trigent": role},
        "title": "Software Engineer", "experience": [role],
    }, str(out))
    assert any(original in paragraph.text for paragraph in Document(out).paragraphs)


def test_story_targeting_updates_existing_field_without_echoing_long_assumptions():
    posting = "Integrate a CRM with external systems."
    roles = [{"key": "mckinsey", "bullet_min": 1}]
    plan = {"role_positioning": "Application integration", "experience": {
        "mckinsey": {"assumptions": ["An old direction", "A second item"]}}}
    result = {"decision": "corrected", "corrections": [
        {"target": "assumptions", "role_key": "mckinsey", "replacement": ["Emphasize supported API integration"]}],
        "assessment": {"primary_focus": [{"source_clause_id": next(iter(jd.jd_clause_map(posting)))}],
                       "secondary_focus": []}}
    schema = jd.targeting_schema(roles, posting, plan, bind_to_plan=True)
    variants = schema["properties"]["corrections"]["items"]["anyOf"]
    assert all("old_text" not in item["required"] and "old_assumptions" not in item["required"] for item in variants)
    corrected, _ = jd.apply_targeting_check(plan, result, posting, bind_to_plan=True)
    assert corrected["experience"]["mckinsey"]["assumptions"] == ["Emphasize supported API integration"]
    assert plan["experience"]["mckinsey"]["assumptions"] == ["An old direction", "A second item"]
    result["corrections"].append(result["corrections"][0])
    corrected_dedup, _ = jd.apply_targeting_check(plan, result, posting, bind_to_plan=True)
    assert corrected_dedup["experience"]["mckinsey"]["assumptions"] == ["Emphasize supported API integration"]
    result["corrections"][-1] = {**result["corrections"][0], "replacement": ["Updated replacement"]}
    corrected_latest, _ = jd.apply_targeting_check(plan, result, posting, bind_to_plan=True)
    assert corrected_latest["experience"]["mckinsey"]["assumptions"] == ["Updated replacement"]
    result["corrections"][-1] = {**result["corrections"][0], "replacement": []}
    with pytest.raises(ValueError, match="duplicated|empty"):
        jd.apply_targeting_check(plan, result, posting, bind_to_plan=True)


def test_power_platform_stack_label_matches_named_products_in_exact_years_quote():
    quote = "4+ years of experience with Power Apps, Power Automate, Dataverse, Power BI, and SharePoint."
    index = story.story_index(story.load_catalog(), ROLE_COMPANIES)
    result = decision("power_platform", quote, "Power Platform")
    assert story.validated_decision(result, quote, index)["stack_quote"] == quote
    assert story.validated_decision(result, "Preferred Qualifications\n" + quote, index)["stack_quote"] == ""
    unrelated = {**result, "stack_quote": "4+ years of experience with Java."}
    assert story.validated_decision(unrelated, unrelated["stack_quote"], index)["stack_quote"] == ""


def test_product_example_only_enters_generation_when_attached_to_the_candidate_profile(monkeypatch):
    monkeypatch.setenv("RESUME_STORY_TAILORING", "1")
    base = story.load_catalog()
    example = next(item for item in base["examples"] if item["id"] == "power-platform-intake-approvals")
    company = "Fictional Redwood Services"
    history = [{
        "key": "mckinsey", "company": company, "title": "Power Platform Developer", "dates": "2020–2023",
        "location": "US", "enabled": True, "source_bullets": ["Developed an unrelated Node.js service."],
    }]
    entry = {**example, "role_key": "mckinsey", "company": company}
    profile = app.normalize_profile({"name": "Fictional Candidate", "experience_history": history,
                                     "work_project_stories": [entry]})
    web = app.current_experience_blueprints(profile)[:1]
    ext = app.experience_blueprints_from_snapshot({"profile_snapshot": profile, "experience_history_snapshot": history})[:1]
    assert web[0]["work_project_stories"] == ext[0]["work_project_stories"]
    assert app.merge_profile_docs(profile, {"name": "Updated"})["work_project_stories"] == profile["work_project_stories"]

    without_stories = [{key: value for key, value in web[0].items() if key != "work_project_stories"}]
    assert not story.candidate_catalog(base, without_stories, {})["stories"]
    another_employer = [{**web[0], "company": "Fictional Unrelated Services"}]
    assert not story.candidate_catalog(base, another_employer, {})["stories"]
    chosen_entries = story.candidate_catalog(base, web, {"mckinsey", "uber"})["stories"]
    assert [entry["id"] for entry in chosen_entries] == ["profile:mckinsey:power-platform-intake-approvals"]

    blueprint = {**web[0], "bullet_min": 1, "bullet_max": 1}
    calls = []
    selection = {"family": "power_platform", "stack_quote": "", "stack_name": "",
                 "story_ids": {"mckinsey": "profile:mckinsey:power-platform-intake-approvals"}}
    fallback_model = model_fixture(selection, calls, monkeypatch)
    text = ("Designed a model-driven Power Apps workflow backed by Dataverse request and approval tables, "
            "preserving approval history when an operations reviewer reassigned a request to another team.")

    def model(stage, schema, prompt, inputs):
        if stage == "repair":
            pytest.fail(str(inputs["repair_issues"]))
        if stage == "core":
            return {"headline": "Power Platform Developer", "summary": "Builds workflow applications with Power Apps.",
                    "skills": [{"category": "Backend Engineering", "items": ["Workflow automation", "Input validation"]},
                               {"category": "Power Platform", "items": ["Power Apps", "Dataverse", "Power Automate", "SharePoint"]}]}
        result = fallback_model(stage, schema, prompt, inputs)
        if stage == "experience":
            result["experience"]["mckinsey"]["bullets"][0]["text"] = text
        return result

    monkeypatch.setattr(app, "_jd_experiment_call", model)
    result = app.generate_jd_only_resume("Build and maintain Power Apps and Dataverse workflows.", [blueprint], "professional")
    assert result["audit"]["decision"] == "approved"
    assert "Node.js" not in result["content"]
    chosen = result["plan"]["_story_tailoring"]["sources"]["mckinsey"]
    assert chosen["project_story"] == example["narrative"]
    assert chosen["saved_employer_evidence"] == []


def test_business_application_role_keeps_ai_secondary_but_ai_developer_can_lead_with_it(blueprints):
    index = story.story_index(story.load_catalog(), ROLE_COMPANIES)
    workflow = "Power Platform Developer. Build intake apps and document workflows. Copilot Studio experience is required."
    result = story.validated_decision(decision("power_platform"), workflow, index)
    assert result["ai_focus"] == "supporting"
    context = story.resolve(result, story.load_catalog(), blueprints, index)
    draft = {
        "headline": "LLM Engineer", "summary": "Builds workflow applications.", "skills": [],
        "experience": {
            "mckinsey": {"bullets": [{"text": "Built a LangChain classifier."}, {"text": "Benchmarked prompt templates."}]},
            "uber": {"bullets": [{"text": "Validated fare records and automated exception routing."}]},
        },
    }
    issues = story.claim_issues(draft, context, app._numeric_tokens)
    assert any(issue.startswith("headline:") for issue in issues)
    assert any(issue.startswith("mckinsey bullet 1:") for issue in issues)
    assert any("keep at most 1" in issue for issue in issues)

    draft["headline"] = "Workflow and Integration Engineer"
    draft["skills"] = [{"category": cat, "items": items[:5]}
                       for cat, items in story.direct_power_platform_skill_groups("power_platform", context["sources"]).items()]
    draft["experience"]["mckinsey"]["bullets"] = [
        {"text": "Developed request intake and approval workflows."}, {"text": "Built a LangChain classifier."}]
    assert not story.claim_issues(draft, context, app._numeric_tokens)

    principal = "Build and operate conversational AI assistants as the primary deliverable."
    direct = {**decision("power_platform"), "ai_primary_quote": principal}
    assert story.validated_decision(direct, principal, index)["ai_focus"] == "primary"
    assert story.validated_decision(direct, workflow, index)["ai_focus"] == "supporting"
    mistaken = {**direct, "ai_primary_quote": "Copilot Studio experience is required."}
    assert story.validated_decision(mistaken, workflow, index)["ai_focus"] == "supporting"
    assert story.validated_decision(decision("power_platform"), "Develop workflow applications.", index)["ai_focus"] == "absent"


def test_platform_core_schema_exposes_only_exact_candidate_tools_and_drops_meta():
    sources = {
        "first": {"technologies": ["Power Apps", "Dataverse", "Power Automate"]},
        "second": {"technologies": ["SharePoint", "Power BI", "Power Automate"]},
    }
    supported = story.direct_power_platform_skill_groups("power_platform", sources)
    assert supported == {"Power Platform": ["Power Apps", "Power Automate", "Dataverse", "SharePoint", "Power BI"]}
    schema = jd.core_schema([], ["Power Platform"], supported_platform_skill_groups=supported)
    skills = schema["properties"]["skills"]
    assert skills["maxItems"] == 1
    group = skills["items"]["properties"]
    assert group["category"]["enum"] == ["Power Platform"]
    assert "Power Fx" not in group["items"]["items"]["enum"]
    assert "items_removed_note" not in group["items"]["items"]["enum"]
    assert app.normalize_updated_skills([{"category": "AI & LLM Systems", "items": [
        "Not evidenced in supplied stories — excluded from supported skills list. Please see review notes.",
        "items_removed_note",
    ]}]) == []


def test_platform_review_rejects_a_new_skill_outside_selected_story_tools():
    context = {"decision": {"family": "power_platform"}, "protected": {}, "sources": {
        "first": {"technologies": ["Power Apps", "Dataverse"], "saved_employer_evidence": []}}}
    draft = {"headline": "Power Platform Developer", "summary": "Builds Power Apps.",
             "experience": {}, "skills": [{"category": "Power Platform", "items": ["Power Apps", "Dataverse"]}]}
    assert not story.claim_issues(draft, context, app._numeric_tokens)
    draft["skills"][0]["items"].append("Power Fx")
    assert any("Power Fx" in issue for issue in story.claim_issues(draft, context, app._numeric_tokens))


def test_platform_core_groups_documented_capabilities_without_adding_unlisted_tools():
    example = next(item for item in story.load_catalog()["examples"] if item["id"] == "power-platform-intake-approvals")
    sources = {"first": {"technologies": example["technologies"], "project_story": example["narrative"]}}
    groups = story.direct_power_platform_skill_groups("power_platform", sources)
    assert groups["Power Platform"] == ["Power Apps", "Power Automate", "Dataverse", "SharePoint", "Power BI"]
    assert groups["Deployment & ALM"] == ["Managed-solution deployment", "Environment configuration"]
    assert groups["Testing & Validation"] == ["Permission testing", "Approval recovery testing"]
    assert "Power Fx" not in groups["Power Platform"]
    assert "AI & LLM Systems" not in groups
    schema = jd.core_schema([], list(groups), supported_platform_skill_groups=groups)
    variants = schema["properties"]["skills"]["items"]["anyOf"]
    assert {variant["properties"]["category"]["enum"][0] for variant in variants} == set(groups)
    for variant in variants:
        fields = variant["properties"]
        assert fields["items"]["items"]["enum"] == groups[fields["category"]["enum"][0]]


def test_platform_skills_prioritize_supported_job_requirements_and_flag_the_rest():
    description = ("Required qualifications:\n"
                   "4+ years of experience with Power Apps, Dataverse, Power BI, and Azure Functions.\n"
                   "Preferred qualifications:\nPower Fx and GitHub.")
    sources = {"first": {"technologies": ["Dataverse", "Power Apps", "Azure Functions", "Power Automate"]}}
    profile = story.platform_skill_profile(description, "power_platform", sources)
    assert profile["required_tools"] == ["Power Apps", "Dataverse", "Azure Functions"]
    assert profile["missing_required_tools"] == ["Power BI"]
    assert profile["groups"]["Power Platform"] == ["Power Apps", "Dataverse", "Azure Functions", "Power Automate"]


@pytest.mark.parametrize(("family", "posting", "technologies", "required", "missing"), [
    ("d365_finance_operations", "X++ and OData are required for D365 F&O.",
     ["Dynamics 365 Finance & Operations", "X++"], ["Dynamics 365 Finance & Operations", "X++"], ["OData"]),
    ("d365_business_central", "Business Central and AL are required. Knowledge of OData or Azure DevOps is preferred.",
     ["Business Central", "AL"], ["Dynamics 365 Business Central", "AL"], []),
    ("d365_customer_service", "D365 Customer Service and Dataverse plugins are required.",
     ["Dynamics 365 Customer Service", "Dataverse plug-ins"], ["Dynamics 365 Customer Service", "Dataverse plug-ins"], []),
])
def test_d365_skill_profiles_respect_product_boundaries(family, posting, technologies, required, missing):
    profile = story.platform_skill_profile(posting, family, {"first": {"technologies": technologies}})
    assert profile["required_tools"] == required
    assert profile["missing_required_tools"] == missing
    assert profile["groups"]["Tools & Platforms"] == required


def test_review_cannot_drop_an_evidenced_required_platform_tool():
    sources = {"first": {"technologies": ["Power Apps", "Dataverse", "Power Automate"], "saved_employer_evidence": []}}
    profile = story.platform_skill_profile("Power Apps and Dataverse are required.", "power_platform", sources)
    context = {"decision": {"family": "power_platform"}, "protected": {}, "sources": sources,
               "platform_skill_profile": profile}
    draft = {"headline": "Power Platform Developer", "summary": "Builds Power Apps.",
             "experience": {}, "skills": [{"category": "Power Platform", "items": ["Power Apps", "Dataverse"]}]}
    assert not story.claim_issues(draft, context, app._numeric_tokens)
    draft["skills"][0]["items"] = ["Power Apps", "Power Automate"]
    assert any("evidenced job-required tools" in issue for issue in story.claim_issues(draft, context, app._numeric_tokens))


@pytest.mark.parametrize(("track", "headline", "skill_category"), [
    ("software_qa", "Software QA Engineer", "Testing & Quality"),
    ("application_support_integration", "Application Integration Engineer", "Observability & Reliability"),
    ("data_engineering", "Data Engineer", "Data Engineering"),
])
def test_selected_non_microsoft_prompt_family_reaches_every_stage(monkeypatch, blueprints, track, headline, skill_category):
    monkeypatch.setenv("RESUME_STORY_TAILORING", "1")
    calls = []
    prompts = {}
    selection = {**decision(), "general_track": track}
    base_model = model_fixture(selection, calls, monkeypatch)

    def model(stage, schema, prompt, inputs):
        prompts[stage] = prompt
        result = base_model(stage, schema, prompt, inputs)
        if stage == "core":
            assert skill_category in inputs["ordered_skill_categories"]
            result["headline"] = headline
            result["skills"] = [{"category": skill_category, "items": ["Supported skill A", "Supported skill B"]}]
        return result

    monkeypatch.setattr(app, "_jd_experiment_call", model)
    outcome = app.generate_jd_only_resume(headline + ". Work on software and operational workflows.", blueprints, "professional")
    assert outcome["audit"]["decision"] == "approved"
    for stage, inputs in calls:
        if stage in {"story_selection", "story_routing", "story_requirements"}:
            continue
        assert inputs["generation_route"] == track
        specialty = "pipeline_engineering" if track == "data_engineering" else ""
        assert inputs.get("data_specialty", "") == specialty
        assert story.prompt_families.stage_rules(track, stage, specialty) in prompts[stage]
        assert story.POWER_PLATFORM_ROUTE_POLICY not in prompts[stage]
        assert "80%" not in " ".join(inputs["resume_mode_context"]["writing_rules"])


def test_skill_years_label_does_not_attach_one_jd_requirement_to_an_unrelated_tool():
    quote = "7+ years of hands-on web test automation using Playwright and/or Selenium."
    index = story.story_index(story.load_catalog(), ROLE_COMPANIES)
    raw = {**decision(quote=quote, stack="Playwright, Selenium & Java"), "general_track": "software_qa"}
    check = story.validated_decision(raw, quote + " Java and Cucumber are required.", index)
    assert check["stack_quote"] == quote
    assert check["stack_name"] == "Playwright and/or Selenium"
    assert story.generation_route(check) == "software_qa"


def test_normal_story_generation_preserves_metrics_and_exposes_adjacent_skill_evidence(monkeypatch, blueprints):
    monkeypatch.setenv("RESUME_STORY_TAILORING", "1")
    calls = []
    base_model = model_fixture(decision(), calls, monkeypatch)
    phrase = "cut dashboard load time by 35%"
    blueprints[0]["metric_evidence"] = f"SQL reporting changes {phrase}."
    candidate_skills = [{"category": "Security & Auth", "items": ["OAuth", "OpenID Connect"]}]
    quantitative = {
        "text": f"Optimized SQL queries for customer activity reports and {phrase}, keeping expensive analytics work outside the interactive request path used by customers.",
        "contribution_number": 1,
        "measurement": {"kind": "improvement", "status": "source_supported", "value": "35",
                        "unit": "%", "context": phrase},
    }

    def model(stage, schema, prompt, inputs):
        result = base_model(stage, schema, prompt, inputs)
        if stage == "core":
            assert "Security & Auth" in inputs["ordered_skill_categories"]
            assert inputs["additional_skill_evidence"]["candidate_skills"] == candidate_skills
            assert "adjacent capabilities" in prompt
            result["skills"].extend(candidate_skills)
        elif stage == "experience":
            properties = schema["properties"]["experience"]["properties"]["mckinsey"]["properties"]
            statuses = properties["bullets"]["items"]["properties"]["measurement"]["properties"]["status"]["enum"]
            assert "source_supported" in statuses
            assert "additional_skill_evidence" not in inputs
            result["experience"]["mckinsey"]["bullets"] = [quantitative]
        elif stage == "review":
            assert inputs["additional_skill_evidence"]["candidate_skills"] == candidate_skills
            result["bullets"] = [{"bid": 1, "replacement": quantitative["text"].replace("Optimized", "Tuned"),
                                  "measurement": quantitative["measurement"], "reason": "Clarify the mechanism."}]
        return result

    monkeypatch.setattr(app, "_jd_experiment_call", model)
    result = app.generate_jd_only_resume("Full-stack software engineer building reporting and secure APIs.",
                                         blueprints, "professional", candidate_skills=candidate_skills)
    assert result["audit"]["decision"] == "approved"
    assert phrase in result["resume"]["experience"]["mckinsey"]["bullets"][0]
    assert result["resume"]["experience"]["mckinsey"]["bullets"][0].startswith("Tuned")
    assert candidate_skills[0] in result["resume"]["updated_skills"]


@pytest.mark.parametrize('specialty', story.prompt_families.DATA_SPECIALTIES)
def test_data_specialty_reaches_every_stage_with_supported_skill_categories(specialty):
    profile = story.prompt_families.DATA_SPECIALTIES[specialty]
    scope = profile.guidance.work.split('. ')[0]
    posting = f'Engineer\n\n{scope}'
    raw = {**decision(), 'story_ids': {}, 'data_specialty': specialty, 'data_scope_quote': scope}
    validated = story.validated_decision(raw, posting, {})
    assert validated['general_track'] == profile.route
    handoff = story.story_handoff({'decision': validated, 'protected': {}}, jd.mode_context('professional'))
    assert handoff['target_data_scope'] == scope
    assert story.route_skill_categories(profile.route, {}, [], specialty) == list(profile.categories)
    assert set(profile.categories) <= app.ALLOWED_SKILL_CATEGORIES
    for stage in ('plan', 'targeting', 'core', 'experience', 'repair', 'review'):
        prompt = story.family_prompt_suffix(stage, handoff)
        assert profile.guidance.work in prompt
        if stage in ('core', 'repair', 'review'):
            assert profile.guidance.skills in prompt
        if stage in ('plan', 'targeting', 'experience', 'repair', 'review'):
            assert profile.guidance.evidence in prompt


def test_invalid_data_scope_cannot_override_existing_family():
    raw = {**decision(), 'story_ids': {}, 'general_track': 'software_engineering',
           'data_specialty': 'pipeline_engineering', 'data_scope_quote': 'Own daily Airflow loads and backfills.'}
    validated = story.validated_decision(raw, 'Software Engineer\n\nBuild React screens and API features.', {})
    assert story.generation_route(validated) == 'software_engineering'
    assert not validated['data_specialty']


def test_data_specialty_cannot_override_dynamics_and_primary_agent_work():
    scope = 'The primary responsibility is building conversational AI assistants.'
    raw = {**decision(), 'story_ids': {}, 'general_track': 'data_science', 'data_specialty': 'data_science',
           'data_scope_quote': scope, 'ai_primary_quote': scope}
    posting = 'Data Scientist\n\n' + scope
    assert story.generation_route(story.validated_decision(raw, posting, {})) == 'agentic_ai_engineering'
    dynamics = story.validated_decision({**raw, 'family': 'd365_customer_service'},
                                        posting + ' Implement Dynamics 365 Customer Service workflows.', {})
    assert story.generation_route(dynamics) == 'd365_customer_service'
    assert not dynamics['data_specialty']


def test_data_decision_uses_jd_clause_ids_without_changing_qa_request():
    posting = 'Analytics Engineer\n\nBuild dbt models and semantic layers for analysts.'
    schema, prompt, inputs = story.decision_request(posting, {})
    assert prompt == story.DATA_DECISION_PROMPT
    assert schema['properties']['data_scope_clause_id']['enum'] == ['', *inputs['data_scope_clauses']]
    scope_id, = inputs['data_scope_clauses']
    raw = {**decision(), 'story_ids': {}, 'data_specialty': 'analytics_engineering', 'data_scope_clause_id': scope_id}
    result = story.validated_decision(raw, posting, {})
    assert result['data_scope_quote'] == inputs['data_scope_clauses'][scope_id]
    qa_posting = 'QA Automation Engineer\n\nBuild test frameworks with Playwright.'
    qa_schema, qa_prompt, qa_inputs = story.decision_request(qa_posting, {})
    assert qa_prompt == story.DECISION_PROMPT
    assert 'data_specialty' not in qa_schema['properties']
    assert qa_inputs == {'job_description': qa_posting, 'story_index': {}}


def test_power_bi_alone_does_not_validate_as_a_power_platform_data_role():
    posting = 'BI Developer\n\nBuild dashboards with Power BI and DAX.'
    scope_id, = story.data_scope_clauses(posting)
    raw = {**decision('power_platform'), 'story_ids': {}, 'data_specialty': 'business_intelligence',
           'data_scope_clause_id': scope_id}
    assert story.generation_route(story.validated_decision(raw, posting, {})) == 'analyst_data'


def test_preserves_explicit_power_platform_years_when_the_model_omits_stack_label():
    requirement = '4+ years of experience with Power Apps, Power Automate, Dataverse, and Power BI.'
    raw = {**decision('power_platform', quote=requirement), 'story_ids': {}}
    validated = story.validated_decision(raw, requirement, {})
    assert validated['stack_quote'] == requirement
    assert validated['stack_name'] == 'Power Platform'


@pytest.mark.parametrize(('route', 'specialty', 'selected_mckinsey', 'quote', 'expected'), [
    ('software_engineering', '', 'mckinsey-data-reporting', '',
     {'mckinsey': 'mckinsey-referral', 'uber': 'uber-trip-audit'}),
    ('data_engineering', 'analytics_engineering', 'mckinsey-data-reporting', '',
     {'mckinsey': 'mckinsey-data-reporting', 'uber': 'uber-fare-data-pipelines'}),
    ('data_science', 'machine_learning_engineering', 'mckinsey-model-evaluation', '',
     {'mckinsey': 'mckinsey-model-evaluation', 'uber': 'uber-trip-anomaly-modeling'}),
    ('platform_systems', 'mlops', '', '',
     {'mckinsey': 'mckinsey-referral', 'uber': 'uber-model-operations'}),
    ('platform_systems', 'database_reliability', '', '',
     {'mckinsey': 'mckinsey-referral', 'uber': 'uber-trip-audit'}),
    ('application_support_integration', '', 'mckinsey-referral-integrations', '',
     {'mckinsey': 'mckinsey-referral-integrations', 'uber': 'uber-trip-integration-support'}),
    ('application_support_integration', '', 'mckinsey-referral-integrations', '4 years of Spring Boot experience.',
     {'mckinsey': 'mckinsey-referral-integrations', 'uber': 'uber-trip-integration-support',
      'kpmg': 'kpmg-audit-interface-support'}),
])
def test_scoped_local_stories_preserve_employer_and_tenure_rules(
        blueprints, route, specialty, selected_mckinsey, quote, expected):
    catalog = story.load_catalog()
    index = story.story_index(catalog, ROLE_COMPANIES)
    route_decision = {**decision(quote=quote), 'general_track': route, 'data_specialty': specialty,
                      'story_ids': {'mckinsey': selected_mckinsey, 'uber': '', 'kpmg': ''}}
    context = story.resolve(route_decision, catalog, blueprints, index)
    assert {key: entry['story_id'] for key, entry in context['sources'].items()} == expected
    assert set(context['protected']) == set(ROLE_COMPANIES) - set(expected)
    assert all(entry['bullets'] == next(bp['source_bullets'] for bp in blueprints if bp['key'] == key)
               for key, entry in context['protected'].items())
    assert 'eligible_tracks' in next(entry for entry in index['mckinsey']
                                     if entry['id'] == 'mckinsey-data-reporting')


@pytest.mark.parametrize(('track', 'specialty', 'posting', 'selected'), [
    ('software_engineering', '', 'Backend Engineer\n\nTune PostgreSQL indexes and build workers for queues.',
     'mckinsey-messaging'),
    ('software_engineering', '', 'Backend Engineer\n\nBuild telemetry APIs in Go.',
     'mckinsey-referral'),
    ('data_engineering', 'analytics_engineering', 'Analytics Engineer\n\nBuild dbt transformations and dimensional models.',
     'mckinsey-data-reporting'),
    ('analyst_data', '', 'Senior Reimbursement Analyst\n\nAnalyze Medicare cost reports and model payer reimbursement.',
     'mckinsey-referral'),
])
def test_mckinsey_uses_adjacent_story_only_when_the_posting_supports_it(blueprints, track, specialty, posting, selected):
    catalog = story.load_catalog()
    index = story.story_index(catalog, ROLE_COMPANIES)
    raw = {**decision(), 'general_track': track, 'data_specialty': specialty,
           'story_ids': dict.fromkeys(index, '')}
    resolved = story.resolve(raw, catalog, blueprints, index, jd=posting)
    assert resolved['sources']['mckinsey']['story_id'] == selected
    assert set(resolved['protected']) == {'kpmg', 'trigent'}
    raw['story_ids']['mckinsey'] = 'mckinsey-referral'
    explicitly_selected = story.resolve(raw, catalog, blueprints, index, jd=posting)
    assert explicitly_selected['sources']['mckinsey']['story_id'] == 'mckinsey-referral'


def test_nav_support_with_preferred_business_central_does_not_use_business_central_route():
    requirements = 'Three to five years of ERP support, strong SQL Server and integration troubleshooting.'
    raw = {**decision('d365_business_central', quote=requirements, stack='SQL Server'), 'story_ids': {}}
    posting = ('Systems Analyst\n\nServe as the primary technical resource for Dynamics NAV 2009 R2. '
               'Troubleshoot NAV workflows. Microsoft Dynamics 365 Business Central experience is preferred.\n'
               'Requirements\n' + requirements)
    result = story.validated_decision(raw, posting, {})
    assert story.generation_route(result) == 'application_support_integration'
    assert not result['stack_quote']


def test_migration_from_nav_to_business_central_keeps_business_central_route():
    raw = {**decision('d365_business_central'), 'story_ids': {}}
    posting = ('ERP Developer\n\nMaintain Dynamics NAV during transition. '
               'Implement and migrate workflows to Dynamics 365 Business Central.')
    assert story.generation_route(story.validated_decision(raw, posting, {})) == 'd365_business_central'


def test_typed_story_selection_uses_decisions_api_and_returns_only_story_ids(monkeypatch):
    index = {
        'mckinsey': [
            {'id': 'mckinsey-referral', 'families': ['general'], 'summary': 'Referral intake', 'technologies': []},
            {'id': 'mckinsey-data-reporting', 'families': ['general'], 'summary': 'SQL reporting and aggregation',
             'technologies': ['SQL'], 'eligible_tracks': ['data_engineering']},
        ],
        'uber': [{'id': 'uber-trip-audit', 'families': ['general'], 'summary': 'Trip audit', 'technologies': []}],
    }
    description = 'Build managed database administration tooling.'
    monkeypatch.setenv('OPENAI_API_KEY', 'test-key')

    def request(**kwargs):
        assert kwargs['url'] == 'https://api.openai.com/v1/decisions'
        assert kwargs['method'] == 'POST'
        payload = kwargs['payload']
        assert set(payload) == {'model', 'input', 'questions'}
        assert payload['model'] == 'gpt-6-luna'
        assert payload['input'] == description
        first, second = payload['questions']
        assert first['type'] == second['type'] == 'choice'
        assert [option['value'] for option in first['choices']] == ['mckinsey-referral', 'mckinsey-data-reporting']
        assert 'choose mckinsey-referral' in first['instructions']
        assert 'no_match' in [option['value'] for option in second['choices']]
        return {'answers': [
            {'name': 'uber', 'type': 'choice', 'choice': 'no_match', 'confidence': 0.9},
            {'name': 'mckinsey', 'type': 'choice', 'choice': 'mckinsey-referral', 'confidence': 0.8},
        ]}

    monkeypatch.setattr(app, '_request_openai_json', request)
    assert app._call_story_selection(description, index) == {'mckinsey': 'mckinsey-referral', 'uber': ''}


@pytest.mark.parametrize('answers', [
    [],
    [{'name': 'mckinsey', 'type': 'choice', 'choice': 'uber-trip-audit'}],
    [{'name': 'mckinsey', 'type': 'refusal'}],
    [{'name': 'mckinsey', 'type': 'choice', 'choice': 'mckinsey-referral'}] * 2,
])
def test_invalid_typed_story_choices_are_never_used(answers):
    questions = [{'name': 'mckinsey', 'choices': [{'value': 'mckinsey-referral'}]}]
    with pytest.raises(ValueError, match='story selector'):
        story.story_choice_ids({'answers': answers}, questions)


def test_job_family_decision_uses_one_typed_question_and_only_posting(monkeypatch):
    monkeypatch.setenv('OPENAI_API_KEY', 'test-key')
    posting = 'Analytics Engineer\n\nBuild dbt models and governed semantic layers.'

    def request(**kwargs):
        assert kwargs['url'] == app.OPENAI_DECISIONS_API_URL
        payload = kwargs['payload']
        assert payload['model'] == 'gpt-6-luna'
        assert payload['input'] == posting
        question, = payload['questions']
        assert question['type'] == 'choice'
        assert question['name'] == 'job_family'
        choices = {option['value']: option['description'] for option in question['choices']}
        assert 'semantic layers' in choices['analytics_engineering']
        assert 'test strategy' in choices['software_qa']
        assert 'NAV' in choices['application_support_integration']
        return {'answers': [{'type': 'choice', 'name': 'job_family', 'choice': 'analytics_engineering'}]}

    monkeypatch.setattr(app, '_request_openai_json', request)
    assert app._call_job_family(posting) == 'analytics_engineering'


@pytest.mark.parametrize(('family_id', 'eligible_roles', 'required', 'excluded'), [
    ('software_engineering', {'mckinsey'}, {'mckinsey-messaging', 'mckinsey-referral'},
     {'mckinsey-referral-integrations', 'mckinsey-data-reporting'}),
    ('software_qa', {'mckinsey'}, {'mckinsey-ci-release-checks', 'mckinsey-model-evaluation', 'mckinsey-referral'},
     {'mckinsey-messaging', 'mckinsey-referral-integrations'}),
    ('analytics_engineering', {'mckinsey'}, {'mckinsey-data-reporting'},
     {'mckinsey-messaging', 'mckinsey-referral-integrations'}),
    ('application_support_integration', {'mckinsey'}, {'mckinsey-referral-integrations'},
     {'mckinsey-data-reporting'}),
    ('d365_business_central', {'uber', 'kpmg'}, {'uber-trip-payment-integration', 'kpmg-financial-audit-integration'},
     {'mckinsey-data-reporting', 'kpmg-audit-data-reporting'}),
    ('power_platform', {'mckinsey', 'uber', 'kpmg'}, {'mckinsey-power-platform-workflow'}, {'mckinsey-referral'}),
])
def test_story_choices_are_filtered_by_validated_family(family_id, eligible_roles, required, excluded):
    index = story.story_index(story.load_catalog(), ROLE_COMPANIES)
    decision = story.decision_for_selected_family(family_id, '', index, {})
    filtered = story.story_selection_index(decision, index)
    assert set(filtered) == eligible_roles
    ids = {entry['id'] for entries in filtered.values() for entry in entries}
    assert required <= ids
    assert not excluded & ids


def test_named_stack_requirement_does_not_change_typed_family_choice(blueprints):
    catalog = story.load_catalog()
    index = story.story_index(catalog, ROLE_COMPANIES)
    qualification = 'Minimum 4 years of hands-on dbt experience.'
    posting = 'Analytics Engineer\n\nOwn dimensional models and semantic layers. ' + qualification
    decision = story.decision_for_selected_family('analytics_engineering', posting, index,
        {'mckinsey': 'mckinsey-data-reporting'}, {'stack_quote': qualification, 'stack_name': 'dbt'})
    assert decision['data_specialty'] == 'analytics_engineering'
    assert story.generation_route(decision) == 'data_engineering'
    assert decision['stack_quote'] == qualification
    assert 'kpmg' in story.resolve(decision, catalog, blueprints, index, jd=posting)['sources']


@pytest.mark.parametrize('family_id', [
    'software_engineering', 'software_qa', 'application_support_integration',
    'pipeline_engineering', 'analytics_engineering', 'data_analysis', 'product_analytics',
    'data_science', 'platform_systems', 'business_process_analysis',
])
def test_core_families_offer_three_or_four_relevant_mckinsey_choices(family_id):
    index = story.story_index(story.load_catalog(), ROLE_COMPANIES)
    decision = story.decision_for_selected_family(family_id, '', index, {})
    entries = story.story_selection_index(decision, index)['mckinsey']
    assert 3 <= len(entries) <= 6
    assert len({entry['id'] for entry in entries}) == len(entries)
    assert any(entry['id'] == 'mckinsey-referral' for entry in entries)
    for entry in entries:
        assert entry['families'] == ['general']
        if entry.get('eligible_tracks') or entry.get('eligible_specialties'):
            assert (story.generation_route(decision) in entry.get('eligible_tracks', [])
                    or decision.get('data_specialty') in entry.get('eligible_specialties', []))


def test_qa_uses_saved_release_and_fare_quality_stories_without_unrelated_metrics(blueprints):
    catalog = story.load_catalog()
    index = story.story_index(catalog, ROLE_COMPANIES)
    blueprints[0]['metric_evidence'] = 'Unrelated project generated 2,000 requests.'
    blueprints[1]['metric_evidence'] = 'An unrelated model handled 1M monthly predictions.'
    selection = story.decision_for_selected_family('software_qa', 'Software Engineer in Test', index,
                                                   {'mckinsey': 'mckinsey-ci-release-checks'})
    context = story.resolve(selection, catalog, blueprints, index)
    assert context['sources']['mckinsey']['story_id'] == 'mckinsey-ci-release-checks'
    assert context['sources']['uber']['story_id'] == 'uber-fare-validation-quality'
    assert '15% more logical edge cases' in context['sources']['mckinsey']['project_story']
    assert '75,000+ daily bookings' in context['sources']['uber']['project_story']
    assert all(not source['employer_metric_evidence'] for source in context['sources'].values())
    assert all(not source['saved_employer_evidence'] for source in context['sources'].values())
    assert set(context['protected']) == {'kpmg', 'trigent'}
    fallback = story.resolve({**selection, 'story_ids': dict.fromkeys(index, '')}, catalog, blueprints, index)
    assert fallback['sources']['mckinsey']['story_id'] == 'mckinsey-referral'
    assert not fallback['sources']['mckinsey']['saved_employer_evidence']
    assert not fallback['sources']['mckinsey']['employer_metric_evidence']
    for stage in ('plan', 'targeting'):
        assert 'Separate the target QA responsibilities' in story.family_prompt_suffix(
            stage, {'generation_route': 'software_qa'})
    assert 'production data checks' in story.family_prompt_suffix('experience', {'generation_route': 'software_qa'})
    assert 'Separate the target QA responsibilities' not in story.family_prompt_suffix(
        'plan', {'generation_route': 'software_engineering'})


@pytest.mark.parametrize(('quote', 'expected'), [('', False), ('4+ years of Selenium experience.', True)])
def test_qa_plan_cannot_invent_a_stack_years_requirement(quote, expected):
    schema = story.qa_bound_plan_schema([], 'Software Engineer in Test.', {
        'generation_route': 'software_qa', 'stack_years_jd_quote': quote,
    })
    alignment = schema['properties']['career_alignment']['properties']
    assert alignment['requires_sustained_specialization']['enum'] == [expected]
    if not expected:
        assert alignment['support_status']['enum'] == ['not_required']


@pytest.mark.parametrize('track', ['software_qa', 'software_engineering'])
def test_relevant_protected_qa_bullet_guides_planning_without_moving_employers(monkeypatch, blueprints, track):
    monkeypatch.setenv('RESUME_STORY_TAILORING', '1')
    testing = 'Created Jest unit and integration test suites that identified and fixed UI regressions before release.'
    frontend = 'Built responsive layouts and integrated REST endpoints into React screens.'
    blueprints[3]['source_bullets'] = [testing, frontend]
    selection = {**decision(), 'general_track': track}
    calls = []
    model = model_fixture(selection, calls, monkeypatch)
    monkeypatch.setattr(app, '_jd_experiment_call', model)

    result = app.generate_jd_only_resume('Engineer creating software and validating releases.', blueprints, 'professional')
    assert result['resume']['experience']['trigent']['bullets'] == [testing, frontend]
    requests = dict(calls)
    for stage in ('plan', 'targeting'):
        assert set(requests[stage]['selected_story_sources']) == {'mckinsey', 'uber'}
        if track == 'software_qa':
            assert requests[stage]['protected_qa_evidence'] == {'trigent': [testing]}
        else:
            assert 'protected_qa_evidence' not in requests[stage]
    assert 'protected_qa_evidence' not in requests['experience']
    assert set(requests['experience']['checked_plan']['experience']) == {'mckinsey', 'uber'}
    assert requests['core']['additional_skill_evidence']['saved_experience']['trigent'] == [testing, frontend]


def test_all_twenty_role_families_have_dedicated_reviewer_rubrics():
    families = story.prompt_families.FAMILIES
    assert len(families) == 20
    for route, family in families.items():
        rubric = story.prompt_families.FAMILY_REVIEWER_RUBRICS.get(route)
        assert rubric, f"Missing reviewer rubric for family {route}"
        assert "REVIEWER ROLE:" in rubric
        assert "SUMMARY & TITLES:" in rubric
        assert "zero semicolons" in rubric
        assert "45-60 words" in rubric

        rules = story.prompt_families.stage_rules(route, "review")
        assert rubric in rules
        assert family.work in rules


def test_all_fourteen_data_specialties_have_dedicated_reviewer_rubrics():
    specialties = story.prompt_families.DATA_SPECIALTIES
    assert len(specialties) == 14
    for name in specialties:
        rubric = story.prompt_families.DATA_SPECIALTY_REVIEWER_RUBRICS.get(name)
        assert rubric, f"Missing specialty review rubric for {name}"
        assert "SPECIALTY REVIEW:" in rubric

        combined = story.prompt_families.get_family_reviewer_rubric("data_engineering", name)
        assert rubric in combined


def test_reviewer_prompt_contains_adaptive_policy_and_rubric():
    inputs = {"generation_route": "d365_customer_service"}
    suffix = story.family_prompt_suffix("review", inputs)
    assert "Dynamics 365 Customer Service Solution Lead" in suffix
    assert "NON-TECH NOISE & SCALE GUARD" in suffix
    assert "MICROSOFT GROUNDING RULES" in suffix


def test_software_specialties_route_frontend_lens_and_progression_titles():
    q = story.job_family_question()
    values = {c["value"] for c in q["choices"]}
    assert {"software_frontend", "software_backend", "software_fullstack", "software_mobile"} <= values

    index = story.story_index(story.load_catalog(), ROLE_COMPANIES)
    dec = story.decision_for_selected_family("software_frontend", "Build React and TypeScript dashboards.", index, {})
    assert story.generation_route(dec) == "software_engineering"
    assert dec["software_specialty"] == "software_frontend"

    plan_rules = story.prompt_families.stage_rules("software_engineering", "plan", "software_frontend")
    assert "React/TypeScript" in plan_rules

    ladder = app.resolve_career_progression_titles("software_engineering", "Front-End Engineer II - Reporting", specialty="software_frontend")
    assert ladder["mckinsey"] == "Senior Frontend Engineer"
    assert ladder["uber"] == "Frontend Developer"

    ai_dec = story.decision_for_selected_family("software_ai", "Software Engineer building FastAPI services and OpenAI API grounding.", index, {})
    assert story.generation_route(ai_dec) == "software_engineering"
    assert ai_dec["software_specialty"] == "software_ai"
    ai_choices = story.story_selection_index(ai_dec, index)["mckinsey"]
    assert any(opt["id"] == "mckinsey-agentic-rag-service" for opt in ai_choices)
    ai_ladder = app.resolve_career_progression_titles("software_engineering", "GenAI Specialist, Software Engineering", specialty="software_ai")
    assert ai_ladder["mckinsey"] == "Senior Software Engineer"
    assert ai_ladder["uber"] == "Backend Engineer"


def test_software_engineering_stage_prompts_isolate_lens_and_allow_jd_stack():
    inputs = {"generation_route": "software_engineering", "software_specialty": "software_fullstack"}
    for stage in ("plan", "targeting", "core", "experience", "review"):
        prompt = story.stage_prompt(stage, inputs)
        assert "do not supply facts about past work" not in prompt
        assert "Do NOT waste precious bullet words" not in prompt
        assert "NICHE SKILL MANDATORY ACTIVATION GATE" not in prompt
    plan_p = story.stage_prompt("plan", inputs)
    assert "ROLE LENS PERSPECTIVE:\nSoftware Engineering Lens:" in plan_p
    assert "Frontend Engineering Lens:" not in plan_p
    assert "DON'T: Treat standard JD" in plan_p
    assert "Never add standard JD languages" in story.stage_prompt("targeting", inputs)
    assert "FAMILY GROUNDING RULES:" in story.stage_prompt("experience", inputs)


def test_power_platform_stage_prompt_preserves_strict_story_grounding():
    inputs = {"generation_route": "power_platform"}
    plan_p = story.stage_prompt("plan", inputs)
    assert "do not supply facts about past work" in plan_p
    assert "name only Microsoft products substantiated by the selected stories" in plan_p


def test_stage_prompt_shared_prefix_for_cross_family_caching():
    import os
    swe = {"generation_route": "software_engineering"}
    qa = {"generation_route": "software_qa"}
    plat = {"generation_route": "platform_systems"}
    for stage in ("core", "experience", "repair", "review"):
        p1 = story.stage_prompt(stage, swe)
        p2 = story.stage_prompt(stage, qa)
        p3 = story.stage_prompt(stage, plat)
        prefix_len = len(os.path.commonprefix([p1, p2, p3]))
        assert prefix_len >= 4000, f"{stage} shared prefix too short: {prefix_len}"


def test_all_twenty_families_have_isolated_per_family_prompts():
    assert len(story.prompt_families.FAMILIES) == 20
    for route, spec in story.prompt_families.FAMILIES.items():
        assert spec.source_rules and spec.role_lens and spec.plan_guidance and spec.targeting_guidance and spec.grounding_rules, route
        inputs = {"generation_route": route}
        plan_p = story.stage_prompt("plan", inputs)
        targeting_p = story.stage_prompt("targeting", inputs)
        exp_p = story.stage_prompt("experience", inputs)
        assert spec.role_lens in plan_p
        assert len(exp_p) < 13000, f"{route} experience prompt too bloated: {len(exp_p)}"
        if route in story.prompt_families.GENERAL_TRACKS:
            for p in (plan_p, targeting_p, exp_p):
                assert "do not supply facts about past work" not in p
                assert "Do NOT waste precious bullet words" not in p
                assert "NICHE SKILL MANDATORY ACTIVATION GATE" not in p
            assert "jd_core_mandatory_niche_matches" not in exp_p
            assert "additional_skill_evidence" not in exp_p
            assert "DON'T: Treat standard JD" in plan_p
            assert "Never add standard JD languages" in targeting_p
        else:
            assert "do not supply facts about past work" in plan_p
            assert "name only Microsoft products substantiated by the selected stories" in plan_p
            assert "Add unsupported Microsoft products" in targeting_p
            assert "For general engineering" not in exp_p
            assert "For general engineering" not in story.stage_prompt("core", inputs)


def test_core_schema_caps_general_skills_to_six_categories():
    roles = [{"key": "mckinsey", "bullet_min": 5}, {"key": "uber", "bullet_min": 5}]
    schema = story.jd_draft.core_schema(roles, ["Frontend Engineering", "Backend Engineering"])
    assert schema["properties"]["skills"]["maxItems"] == 6
    assert "maximum 6 categories" in story.SKILL_ITEM_RULES




