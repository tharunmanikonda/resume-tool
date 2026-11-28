import re
import subprocess
import os
import platform
import shutil
import signal
import tempfile
from pathlib import Path

from dotenv import load_dotenv
from docx import Document
from docx.shared import Inches, Pt
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn

# Load environment variables from .env file
load_dotenv()

def _app_base_dir() -> Path:
    return Path(__file__).resolve().parent


def get_soffice_path():
    """Get LibreOffice soffice command path for current OS."""
    system = platform.system()

    # Try common paths for each OS
    paths_to_try = []

    env_path = os.getenv("SOFFICE_PATH") or os.getenv("LIBREOFFICE_PATH")
    if env_path:
        paths_to_try.append(env_path)

    if system == "Darwin":  # macOS
        paths_to_try += [
            "/opt/homebrew/bin/soffice",
            "/usr/local/bin/soffice",
            "/Applications/LibreOffice.app/Contents/MacOS/soffice"
        ]
    elif system == "Linux":
        paths_to_try = [
            "/usr/bin/soffice",
            "/usr/local/bin/soffice",
        ]

    # Check if any path exists
    for path in paths_to_try:
        try:
            candidate = Path(path)
            if candidate.is_dir():
                executable = candidate / "soffice"
                if executable.exists():
                    return str(executable)
            elif candidate.exists():
                return str(candidate)
        except Exception:
            continue

    # Fall back to searching in PATH
    try:
        soffice = shutil.which("soffice")
        if soffice:
            return soffice
    except Exception:
        pass

    return None

# Configuration - use environment variables with fallback defaults
# Default to local resumes folder in project directory
DEFAULT_TEMPLATE = str(_app_base_dir() / 'resumes' / 'base_resume_template.docx')
TEMPLATE_PATH = os.getenv("RESUME_TEMPLATE_PATH", DEFAULT_TEMPLATE)
BULLET = "●"
TEXT_W = 7.884   # usable width (A4 8.278" − 2 × 0.197")

FORMAT_PROFILES = {
    "outlook": {
        "font_name": None,
        "margins": None,
        "title_size": 14,
        "contact_size": 10,
        "body_size": 10,
        "summary_spacing_before": 6,
        "section_spacing_before": 6,
        "experience_gap": 8.3,
        "project_gap": 13.6,
        "bullet_spacing": 2.25,
        "text_width": TEXT_W,
    },
    "gmail": {
        "font_name": None,
        "margins": {
            "top": 0.25,
            "bottom": 0.25,
            "left": 0.28,
            "right": 0.28,
        },
        "title_size": 13,
        "contact_size": 9.5,
        "body_size": 9.8,
        "summary_spacing_before": 4,
        "section_spacing_before": 4,
        "experience_gap": 6,
        "project_gap": 9,
        "bullet_spacing": 1.6,
        "text_width": 7.718,
    },
}

# ── Helpers ────────────────────────────────────────────────────────────────────

def _format_profile(name) -> dict:
    return FORMAT_PROFILES.get((name or "outlook").lower(), FORMAT_PROFILES["outlook"])


def _set_font_name(r_pr, font_name: str) -> None:
    r_fonts = r_pr.rFonts
    if r_fonts is None:
        r_fonts = OxmlElement("w:rFonts")
        r_pr.append(r_fonts)
    for key in ("w:ascii", "w:hAnsi", "w:eastAsia", "w:cs"):
        r_fonts.set(qn(key), font_name)


def _apply_document_profile(doc, profile: dict) -> None:
    font_name = profile.get("font_name")
    if font_name:
        for style_name in ("Normal", "Body Text", "List Paragraph", "Heading 1", "Heading 2", "Title", "p1"):
            try:
                style = doc.styles[style_name]
            except KeyError:
                continue
            style.font.name = font_name
            _set_font_name(style._element.get_or_add_rPr(), font_name)

    margins = profile.get("margins")
    if margins:
        for section in doc.sections:
            section.top_margin = Inches(margins["top"])
            section.bottom_margin = Inches(margins["bottom"])
            section.left_margin = Inches(margins["left"])
            section.right_margin = Inches(margins["right"])


def _format_run(run, size=None, font_name=None):
    if size is not None:
        run.font.size = Pt(size)
    if font_name:
        run.font.name = font_name
        _set_font_name(run._element.get_or_add_rPr(), font_name)
    return run

def _add_right_tab(para, pos_inches=TEXT_W):
    """Append a right-aligned tab stop to a paragraph."""
    pPr  = para._p.get_or_add_pPr()
    tabs = pPr.find(qn('w:tabs'))
    if tabs is None:
        tabs = OxmlElement('w:tabs')
        pPr.append(tabs)
    tab = OxmlElement('w:tab')
    tab.set(qn('w:val'), 'right')
    tab.set(qn('w:pos'), str(int(pos_inches * 1440)))
    tabs.append(tab)


def _runs(para, text, size=10, font_name=None):
    """
    Split text on **bold** markers and append correctly-formatted runs.
    Non-marked parts → normal weight; marked parts → bold.
    """
    for i, part in enumerate(re.split(r'\*\*(.*?)\*\*', text)):
        if part:
            r = para.add_run(part)
            _format_run(r, size=size, font_name=font_name)
            # Ensure bold is properly set for odd-numbered parts (marked text)
            if i % 2 == 1:  # Odd indices are **bold** text
                r.bold = True
                r.font.bold = True  # Double-ensure bold is applied
            else:
                r.bold = False
                r.font.bold = False


def _spacer(doc, after_pt=5, compact=False):
    """Insert a blank Body Text paragraph used as vertical spacer."""
    p = doc.add_paragraph(style='Body Text')
    p.paragraph_format.space_before = Pt(0)
    p.paragraph_format.space_after = Pt(0 if compact else after_pt)
    if compact:
        p.paragraph_format.line_spacing = Pt(3)
    return p


def _set_hanging_indent(para, left_twips=86, hanging_twips=187):
    """Set hanging indent via OxmlElement using twips (for bullet wrapping).
    Left: 0.06" = 86 twips, Hanging: 0.13" = 187 twips
    """
    pPr = para._p.get_or_add_pPr()
    ind = pPr.find(qn('w:ind'))
    if ind is not None:
        pPr.remove(ind)
    ind = OxmlElement('w:ind')
    ind.set(qn('w:left'),    str(left_twips))
    ind.set(qn('w:hanging'), str(hanging_twips))
    pPr.append(ind)


def _set_compact_spacing(para):
    """Set spacing to zero and enable contextualSpacing (don't add space between same style)."""
    pPr = para._p.get_or_add_pPr()
    sp = pPr.find(qn('w:spacing'))
    if sp is not None:
        pPr.remove(sp)
    sp = OxmlElement('w:spacing')
    sp.set(qn('w:before'), '0')
    sp.set(qn('w:after'),  '0')
    pPr.append(sp)

    # Enable "Don't add space between paragraphs of same style"
    contextual = pPr.find(qn('w:contextualSpacing'))
    if contextual is not None:
        pPr.remove(contextual)
    contextual = OxmlElement('w:contextualSpacing')
    contextual.set(qn('w:val'), '1')
    pPr.append(contextual)


def _add_section_borders(para):
    """Add bottom border only to a section header paragraph (Heading 1)."""
    para.paragraph_format.keep_with_next = True
    pPr  = para._p.get_or_add_pPr()
    pBdr = OxmlElement('w:pBdr')

    # Only bottom border
    el = OxmlElement('w:bottom')
    el.set(qn('w:val'),   'single')
    el.set(qn('w:sz'),    '6')         # 0.75 pt
    el.set(qn('w:space'), '1')
    el.set(qn('w:color'), '000000')
    pBdr.append(el)

    pPr.append(pBdr)


# ── Resume builder ─────────────────────────────────────────────────────────────

def build_resume_docx(resume_data: dict, output_docx: str, format_profile: str = "outlook") -> None:
    if resume_data.get('_writing_policy_version'):
        from jd_draft_experiment import bullet_writing_issues
        from resume_story_tailoring import export_subject
        issues = bullet_writing_issues(export_subject(resume_data, resume_data.get('_protected_story_bullets', {})))
        if issues:
            raise ValueError('Resume writing rules failed before export: ' + ' | '.join(issues[:4]))
    # Load reference template — inherits ALL styles, A4 page, 0.197" margins
    doc  = Document(TEMPLATE_PATH)
    d = resume_data if isinstance(resume_data, dict) else {}
    resume_mode = str(d.get('_resume_mode', 'professional')).strip().lower()
    student_layout = resume_mode in {'internship', 'coop', 'new_grad'}
    profile = dict(_format_profile(format_profile))
    if student_layout:
        profile.update(summary_spacing_before=3, section_spacing_before=4,
                       experience_gap=4, project_gap=3, bullet_spacing=1.2)
        for style_name in ('Normal', 'Body Text', 'List Paragraph', 'p1'):
            spacing = doc.styles[style_name].paragraph_format
            spacing.line_spacing = 1
            spacing.space_after = Pt(0)
        for style_name in ('Heading 1', 'Heading 2'):
            spacing = doc.styles[style_name].paragraph_format
            spacing.space_after = Pt(0)
    font_name = profile.get("font_name")
    body_size = profile["body_size"]
    _apply_document_profile(doc, profile)
    body = doc.element.body

    # Clear every paragraph/table/SDT in the body; keep sectPr (page layout)
    for child in list(body):
        if child.tag != qn('w:sectPr'):
            body.remove(child)

    def add_education_section() -> None:
        education = d.get('education') if isinstance(d.get('education'), list) else []
        education = [item for item in education if isinstance(item, dict)]
        if not education:
            return
        p_h = doc.add_paragraph('EDUCATION', style='Heading 1')
        _add_section_borders(p_h)
        for edu in education:
            degree = str(edu.get('degree', '')).strip()
            if degree:
                p = doc.add_paragraph(degree, style='Heading 2')
                p.paragraph_format.space_before = Pt(1.9)

            institution = str(edu.get('institution', '')).strip()
            education_dates = str(edu.get('dates', '')).strip()
            if institution or education_dates:
                p = doc.add_paragraph(style='Normal')
                p.paragraph_format.space_before = Pt(2.1)
                p.paragraph_format.space_after = Pt(0)
                p.paragraph_format.left_indent = Inches(0.053)
                _add_right_tab(p, profile["text_width"])
                if institution:
                    r1 = p.add_run(institution)
                    _format_run(r1, size=body_size, font_name=font_name)
                if education_dates:
                    p.add_run('\t')
                    r2 = p.add_run(education_dates)
                    _format_run(r2, size=body_size, font_name=font_name)
                    r2.italic = True
        _spacer(doc, after_pt=5, compact=student_layout)

    # ── NAME ──────────────────────────────────────────────────────────────
    name = str(d.get('name', '')).strip()
    if name:
        doc.add_paragraph(name, style='Title')

    # ── PROFESSIONAL TITLE ────────────────────────────────────────────────
    title = str(d.get('title', '')).strip()
    if title:
        p = doc.add_paragraph(style='Normal')
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(2.2)
        p.paragraph_format.space_after  = Pt(0)
        r = p.add_run(title)
        _format_run(r, size=profile["title_size"], font_name=font_name)
        r.bold = True

    # ── CONTACT LINE ──────────────────────────────────────────────────────
    contact = d.get('contact') if isinstance(d.get('contact'), dict) else {}
    contact_parts = [
        str(contact.get(field, '')).strip()
        for field in ('location', 'phone', 'email')
        if str(contact.get(field, '')).strip()
    ]
    if contact_parts:
        p = doc.add_paragraph(style='Normal')
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_before = Pt(2.2)
        p.paragraph_format.space_after = Pt(0)
        r = p.add_run(' | '.join(contact_parts))
        _format_run(r, size=profile["contact_size"], font_name=font_name)

    if name or title or contact_parts:
        _spacer(doc, after_pt=6, compact=student_layout)

    # ── SUMMARY ───────────────────────────────────────────────────────────
    summary = str(d.get('summary', '')).strip()
    if summary:
        p_h = doc.add_paragraph('SUMMARY', style='Heading 1')
        p_h.paragraph_format.space_before = Pt(profile["section_spacing_before"])
        _add_section_borders(p_h)
        p = doc.add_paragraph(style='Normal')
        p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
        p.paragraph_format.space_before = Pt(profile["summary_spacing_before"])
        p.paragraph_format.space_after = Pt(0)
        _runs(p, summary, size=body_size, font_name=font_name)

        _spacer(doc, after_pt=6, compact=student_layout)

    if student_layout:
        add_education_section()

    # ── TECHNICAL SKILLS ──────────────────────────────────────────────────
    technical_skills = d.get('technical_skills') if isinstance(d.get('technical_skills'), list) else []
    technical_skills = [item for item in technical_skills if isinstance(item, dict)]
    if technical_skills:
        p_h = doc.add_paragraph('TECHNICAL SKILLS', style='Heading 1')
        _add_section_borders(p_h)
        for sk in technical_skills:
            category = str(sk.get('category', '')).strip()
            raw_items = sk.get('items', [])
            items_text = (
                ', '.join(str(item).strip() for item in raw_items if str(item).strip())
                if isinstance(raw_items, (list, tuple, set))
                else str(raw_items).strip()
            )
            if not category and not items_text:
                continue
            p = doc.add_paragraph(style='p1')
            _set_compact_spacing(p)
            if category:
                r1 = p.add_run(category)
                _format_run(r1, size=body_size, font_name=font_name)
                r1.bold = True
            if items_text:
                prefix = ': ' if category else ''
                r2 = p.add_run(f"{prefix}{items_text}")
                _format_run(r2, size=body_size, font_name=font_name)

    # ── PROFESSIONAL EXPERIENCE ───────────────────────────────────────────
    experience = d.get('experience') if isinstance(d.get('experience'), list) else []
    experience = [item for item in experience if isinstance(item, dict)]
    if experience:
        p_h = doc.add_paragraph('PROFESSIONAL EXPERIENCE', style='Heading 1')
        _add_section_borders(p_h)
    for i, exp in enumerate(experience):
        # Company | Location
        company_line = ' | '.join(
            value for value in (
                str(exp.get('company', '')).strip(),
                str(exp.get('location', '')).strip(),
            ) if value
        )
        if company_line:
            p = doc.add_paragraph(company_line, style='Heading 2')
            p.paragraph_format.keep_with_next = True
            p.paragraph_format.space_before = Pt(profile["experience_gap"] if i > 0 else 1.9)

        # Title [TAB] Dates  — right-tab aligned, bold-italic
        experience_title = str(exp.get('title', '')).strip()
        dates = str(exp.get('dates', '')).strip()
        if experience_title or dates:
            p = doc.add_paragraph(style='Normal')
            p.paragraph_format.keep_with_next = True
            p.paragraph_format.space_before = Pt(1.9)
            p.paragraph_format.space_after = Pt(0)
            p.paragraph_format.left_indent = Inches(0.085)
            _add_right_tab(p, profile["text_width"])
            if experience_title:
                r1 = p.add_run(experience_title)
                _format_run(r1, size=body_size, font_name=font_name)
                r1.bold = True
                r1.italic = True
            if dates:
                if experience_title:
                    p.add_run('\t')
                else:
                    p.add_run('\t')
                r2 = p.add_run(dates)
                _format_run(r2, size=body_size, font_name=font_name)
                r2.bold = True
                r2.italic = True

        # Bullet points
        bullets = exp.get('bullets') if isinstance(exp.get('bullets'), list) else []
        for b in bullets:
            bullet_text = str(b).strip()
            if not bullet_text:
                continue
            p = doc.add_paragraph(style='List Paragraph')
            p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
            p.paragraph_format.space_before = Pt(profile["bullet_spacing"])
            # Set hanging indent for bullet text wrapping
            _set_hanging_indent(p)  # Uses default: left=86 twips (0.06"), hanging=187 twips (0.13")
            r = p.add_run(f"{BULLET} ")
            _format_run(r, size=body_size, font_name=font_name)
            _runs(p, bullet_text, size=body_size, font_name=font_name)

    if experience:
        _spacer(doc, after_pt=5, compact=student_layout)

    # ── PROJECTS ──────────────────────────────────────────────────────────
    projects = d.get('projects') if isinstance(d.get('projects'), list) else []
    projects = [item for item in projects if isinstance(item, dict)]
    if projects:
        p_h = doc.add_paragraph('PROJECTS', style='Heading 1')
        _add_section_borders(p_h)
    for proj in projects:
        project_name = str(proj.get('name', '')).strip()
        if project_name:
            p = doc.add_paragraph(project_name, style='Heading 2')
            p.paragraph_format.keep_with_next = True
            p.paragraph_format.space_before = Pt(profile["project_gap"])

        bullets = proj.get('bullets') if isinstance(proj.get('bullets'), list) else []
        for b in bullets:
            bullet_text = str(b).strip()
            if not bullet_text:
                continue
            p = doc.add_paragraph(style='Body Text')
            p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY
            p.paragraph_format.space_before = Pt(1.55)
            r = p.add_run(f"{BULLET} ")
            _format_run(r, size=body_size, font_name=font_name)
            _runs(p, bullet_text, size=body_size, font_name=font_name)

    if projects:
        _spacer(doc, after_pt=5, compact=student_layout)

    # Student resumes establish enrollment near the top; professional resumes
    # retain the existing education placement after projects.
    if not student_layout:
        add_education_section()

    # ── CERTIFICATIONS ────────────────────────────────────────────────────
    certifications = d.get('certifications') if isinstance(d.get('certifications'), list) else []
    certifications = [str(item).strip() for item in certifications if str(item).strip()]
    if certifications:
        p_h = doc.add_paragraph('CERTIFICATIONS', style='Heading 1')
        _add_section_borders(p_h)
    for cert in certifications:
        p = doc.add_paragraph(style='List Paragraph')
        p.paragraph_format.space_before = Pt(profile["bullet_spacing"] if student_layout else 2.25)
        _set_hanging_indent(p)  # Uses default: left=86 twips (0.06"), hanging=187 twips (0.13")
        r1 = p.add_run(f"{BULLET} ")
        _format_run(r1, size=body_size, font_name=font_name)
        r2 = p.add_run(cert)
        _format_run(r2, size=body_size, font_name=font_name)

    doc.save(output_docx)
    print(f'  DOCX saved → {output_docx}')


def is_pdf_conversion_ready() -> tuple[bool, str]:
    """Check if PDF conversion tools are available (LibreOffice)."""
    soffice_path = get_soffice_path()

    if not soffice_path:
        return False, "LibreOffice not installed"

    proc = None
    try:
        proc = subprocess.Popen(
            [soffice_path, "--version"],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            start_new_session=(os.name != "nt"),
        )
        stdout, stderr = proc.communicate(timeout=5)
        if proc.returncode == 0:
            return True, f"LibreOffice ready ({stdout.strip()})"
        return False, f"LibreOffice not responding: {stderr.strip()}"
    except subprocess.TimeoutExpired:
        if proc is not None:
            if os.name != "nt":
                os.killpg(proc.pid, signal.SIGKILL)
            else:
                proc.kill()
            proc.communicate()
        return False, "LibreOffice version check timed out"
    except Exception as e:
        return False, f"Error checking LibreOffice: {str(e)}"


def _move_converted_pdf_to_requested_path(expected_pdf: str, output_path: str) -> str:
    """Move LibreOffice's DOCX-stem PDF to the caller's exact requested name."""
    expected = Path(expected_pdf)
    requested = Path(output_path)
    if expected.resolve() == requested.resolve():
        return str(requested)
    requested.parent.mkdir(parents=True, exist_ok=True)
    expected.replace(requested)
    return str(requested)


def _convert_docx_to_pdf_via_libreoffice(docx_path: str, output_path: str, timeout_seconds: int = 120) -> None:
    """Convert DOCX to PDF using LibreOffice command-line."""
    try:
        print(f"  [PDF] Starting conversion: {docx_path}")

        # Get LibreOffice path for this OS
        soffice_path = get_soffice_path()
        print(f"  [PDF] Detected LibreOffice path: {soffice_path}")

        if not soffice_path:
            raise RuntimeError("LibreOffice not found")

        # Verify DOCX file exists
        if not os.path.exists(docx_path):
            raise RuntimeError(f"DOCX file not found: {docx_path}")
        print(f"  [PDF] DOCX file verified: {docx_path}")

        # Get output directory and filename
        output_dir = os.path.dirname(output_path)
        output_filename = os.path.basename(output_path)

        print(f"  [PDF] Output directory: {output_dir}")
        print(f"  [PDF] Output filename: {output_filename}")

        # Verify output directory exists
        if not os.path.exists(output_dir):
            raise RuntimeError(f"Output directory does not exist: {output_dir}")
        print(f"  [PDF] Output directory verified")

        # Use an isolated LibreOffice profile for each conversion. Shared
        # headless profiles can lock up under concurrent requests.
        user_installation_dir = Path(tempfile.mkdtemp(prefix="resume-tool-lo-"))
        cmd = [
            soffice_path,
            "--headless",
            "--nologo",
            "--nofirststartwizard",
            "--nolockcheck",
            f"-env:UserInstallation={user_installation_dir.as_uri()}",
            "--convert-to", "pdf",
            "--outdir", output_dir,
            docx_path
        ]

        print(f"  [PDF] Running command: {' '.join(cmd)}")
        proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=True,
            env=os.environ.copy(),
            start_new_session=(os.name != "nt"),
        )
        try:
            stdout, stderr = proc.communicate(timeout=timeout_seconds)
        except subprocess.TimeoutExpired as e:
            if os.name != "nt":
                os.killpg(proc.pid, signal.SIGKILL)
            else:
                proc.kill()
            stdout, stderr = proc.communicate()
            raise RuntimeError(
                f"LibreOffice conversion timed out after {timeout_seconds} seconds. "
                f"STDOUT: {stdout} STDERR: {stderr} Error: {str(e)}"
            )
        finally:
            shutil.rmtree(user_installation_dir, ignore_errors=True)

        print(f"  [PDF] Command return code: {proc.returncode}")
        if stdout:
            print(f"  [PDF] STDOUT: {stdout}")
        if stderr:
            print(f"  [PDF] STDERR: {stderr}")

        if proc.returncode != 0:
            raise RuntimeError(f"LibreOffice command failed with code {proc.returncode}. STDERR: {stderr}")

        # LibreOffice creates PDF with same name as DOCX but .pdf extension
        expected_pdf = os.path.join(output_dir, os.path.basename(docx_path).replace('.docx', '.pdf'))
        print(f"  [PDF] Checking for PDF at: {expected_pdf}")

        if not os.path.exists(expected_pdf):
            # List files in output directory for debugging
            files_in_dir = os.listdir(output_dir)
            raise RuntimeError(f"PDF not created at {expected_pdf}. Files in directory: {files_in_dir}")

        print(f"  [PDF] ✓ PDF created successfully: {expected_pdf}")
        final_pdf = _move_converted_pdf_to_requested_path(expected_pdf, output_path)
        if os.path.abspath(final_pdf) != os.path.abspath(expected_pdf):
            print(f"  [PDF] Renamed PDF to requested path: {final_pdf}")

    except subprocess.TimeoutExpired as e:
        raise RuntimeError(f"LibreOffice conversion timed out after {timeout_seconds} seconds. Error: {str(e)}")
    except Exception as e:
        raise RuntimeError(f"LibreOffice PDF conversion failed: {str(e)}")



def convert_docx_to_pdf_via_libreoffice(docx_path: str, output_path: str, timeout_seconds: int = 180) -> None:
    print("  Converting to PDF via LibreOffice...")

    try:
        _convert_docx_to_pdf_via_libreoffice(docx_path, output_path, timeout_seconds)
        print(f'  PDF saved -> {output_path}')
    except Exception as e:
        # If conversion fails, raise error
        raise RuntimeError(f"PDF conversion failed: {str(e)}")


def build_resume_pdf(resume_data: dict, output_path: str, timeout_seconds: int = 180, format_profile: str = "outlook") -> None:
    """Build .docx then convert to PDF via LibreOffice."""
    docx_path = output_path.replace('.pdf', '.docx')
    build_resume_docx(resume_data, docx_path, format_profile=format_profile)
    convert_docx_to_pdf_via_libreoffice(docx_path, output_path, timeout_seconds=timeout_seconds)
