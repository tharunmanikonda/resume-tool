import pytest
import resume_story_tailoring as rst
import app as resume_app


def test_capability_catalog_matching_netjets():
    jd = """
    Software Engineer (NJUS)
    Experience and knowledge of AWS Serverless (Lambda, API Gateway, DynamoDB, S3 Step functions, Eventbridge. GraphQL)
    Java, Spring Boot, JavaScript, TypeScript, Agile methodologies.
    """
    matches = rst.match_candidate_capabilities(jd, route="software_engineering")
    matched_tools = matches["matched_tools"]
    
    assert "AWS Lambda" in matched_tools
    assert "Amazon API Gateway" in matched_tools
    assert "DynamoDB" in matched_tools
    assert "GraphQL" in matched_tools
    assert "Java" in matched_tools
    assert "Spring Boot" in matched_tools

    mandatory_niche_names = [item["name"] for item in matches["core_mandatory_niche"]]
    assert "AWS Lambda" in mandatory_niche_names
    assert "Amazon API Gateway" in mandatory_niche_names
    assert "DynamoDB" in mandatory_niche_names
    assert "AWS Step Functions" in mandatory_niche_names
    assert "Amazon EventBridge" in mandatory_niche_names
    assert "GraphQL" in mandatory_niche_names


def test_out_of_bounds_tools_rejected():
    jd = """
    Senior Developer
    Must have 5 years of SAP ABAP and Mainframe COBOL programming.
    CPA license required. Series 7 is preferred.
    """
    matches = rst.match_candidate_capabilities(jd)
    matched_tools = matches["matched_tools"]
    for forbidden in ["SAP", "SAP ABAP", "COBOL", "CPA", "Series 7"]:
        assert forbidden not in matched_tools
    assert len(matches["core_mandatory_niche"]) == 0


def test_career_progression_ladders():
    backend = resume_app.resolve_career_progression_titles("software_engineering", "Backend Software Engineer")
    assert backend["mckinsey"] == "Senior Backend Engineer"
    assert backend["uber"] == "Backend Engineer"
    assert backend["kpmg"] == "Software Engineer"
    assert backend["trigent"] == "Associate Software Engineer"

    fullstack = resume_app.resolve_career_progression_titles("software_engineering", "Full Stack Developer")
    assert fullstack["mckinsey"] == "Senior Full Stack Engineer"
    assert fullstack["uber"] == "Full Stack Developer"
    assert fullstack["kpmg"] == "Java Full Stack Developer"
    assert fullstack["trigent"] == "Frontend Developer"

    data = resume_app.resolve_career_progression_titles("data_engineering", "Lead Data Engineer")
    assert data["mckinsey"] == "Senior Data Engineer"
    assert data["uber"] == "Data Engineer"
    assert data["kpmg"] == "Java Full Stack Developer"
    assert data["trigent"] == "Junior Developer"

    ai = resume_app.resolve_career_progression_titles("agentic_ai_engineering", "Applied AI Specialist")
    assert ai["mckinsey"] == "Applied AI Engineer"
    assert ai["uber"] == "Full Stack Developer"
    assert ai["kpmg"] == "Software Engineer"
    assert ai["trigent"] == "Software Developer"


def test_sqlite_semantic_cache_hit_and_consistency():
    import hashlib, re
    jd_snippet = "Unique Test Posting with AWS Lambda and Amazon API Gateway serverless requirements."
    norm = re.sub(r"\s+", " ", jd_snippet.strip())
    h = hashlib.sha256(norm.encode()).hexdigest()
    
    # First call computes and caches
    res1 = rst.match_candidate_capabilities(jd_snippet)
    cached = rst.get_cached_capability_mapping(h)
    assert cached is not None
    assert cached["matched_tools"] == res1["matched_tools"]
    
    # Second call returns from cache
    res2 = rst.match_candidate_capabilities(jd_snippet)
    assert res2 == res1


def test_additional_skill_evidence_preserves_structure_and_enriches():
    context = {
        "sources": {"mckinsey": {"technologies": ["Java", "Spring Boot"]}},
        "protected": {"trigent": {"bullets": ["Built responsive UI components."]}},
        "skill_evidence": ["Python", "SQL"],
    }
    jd = "Backend Engineer with Java, Spring Boot, and AWS Lambda serverless experience."
    res = rst.additional_skill_evidence(context, jd)
    
    assert res["candidate_skills"] == ["Python", "SQL"]
    assert res["saved_experience"]["trigent"] == ["Built responsive UI components."]
    assert "Java" in res["jd_matched_technologies"]
    assert "Spring Boot" in res["jd_matched_technologies"]
    assert "AWS Lambda" in res["jd_matched_technologies"]
