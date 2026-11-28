"""Private, bounded archive of generated PDFs on the connected server."""
from contextlib import contextmanager
import hashlib
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile


def root():
    path = Path(os.environ.get('SAVED_RESUME_DIRECTORY', 'config/saved_resumes')).resolve()
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    return path


@contextmanager
def connect():
    db = sqlite3.connect(root() / 'index.sqlite3', timeout=15)
    db.row_factory = sqlite3.Row
    db.execute('CREATE TABLE IF NOT EXISTS resumes (id TEXT PRIMARY KEY, draft_id TEXT, revision INTEGER, company TEXT, role TEXT, size INTEGER, created_at TEXT DEFAULT CURRENT_TIMESTAMP, UNIQUE(draft_id, revision))')
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()


def save(draft, source):
    # Serialize quota checks and file publication across processes.
    with connect() as db:
        db.execute('BEGIN IMMEDIATE')
        existing = db.execute('SELECT * FROM resumes WHERE draft_id=? AND revision=?', (draft['id'], draft['resume_revision'])).fetchone()
        if existing:
            return dict(existing)
        with source.open('rb') as stream:
            content = stream.read(5 * 1024 * 1024 + 1)
        if not content.startswith(b'%PDF-') or len(content) > 5 * 1024 * 1024:
            raise ValueError('Only generated PDFs up to 5 MB can be saved.')
        quota = int(os.environ.get('SAVED_RESUME_QUOTA_MB', '1024')) * 1024 * 1024
        used = db.execute('SELECT COALESCE(SUM(size), 0) FROM resumes').fetchone()[0]
        if used + len(content) > quota or shutil.disk_usage(root()).free < len(content) + 100 * 1024 * 1024:
            raise ValueError('Resume storage is full. Free space before saving another resume.')
        key = hashlib.sha256((draft['id'] + ':' + str(draft['resume_revision'])).encode()).hexdigest()
        target = root() / (key + '.pdf')
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(dir=root(), delete=False) as stream:
                temporary = Path(stream.name)
                stream.write(content)
                stream.flush()
                os.fsync(stream.fileno())
            if os.environ.get("R2_BUCKET_NAME"):
                r2_client().put_object(Bucket=os.environ["R2_BUCKET_NAME"], Key=object_key(key), Body=content,
                                       ContentType="application/pdf", ContentDisposition='attachment; filename="resume.pdf"')
            else:
                os.replace(temporary, target)
            db.execute('INSERT INTO resumes (id,draft_id,revision,company,role,size) VALUES (?,?,?,?,?,?)', (key, draft['id'], draft['resume_revision'], draft.get('company_name', ''), draft.get('role_title', ''), len(content)))
            db.commit()
        except Exception:
            target.unlink(missing_ok=True)
            raise
        finally:
            if temporary:
                temporary.unlink(missing_ok=True)
        return dict(db.execute('SELECT * FROM resumes WHERE id=?', (key,)).fetchone())


def listing():
    with connect() as db:
        return [dict(row) for row in db.execute('SELECT * FROM resumes ORDER BY created_at DESC, revision DESC')]


def download(key):
    with connect() as db:
        row = db.execute('SELECT * FROM resumes WHERE id=?', (key,)).fetchone()
    if not row:
        raise FileNotFoundError('Saved resume not found.')
    return root() / (row['id'] + '.pdf')


def r2_client():
    import boto3
    account = os.environ["R2_ACCOUNT_ID"]
    return boto3.client("s3", endpoint_url=f"https://{account}.r2.cloudflarestorage.com",
                        aws_access_key_id=os.environ["R2_ACCESS_KEY_ID"],
                        aws_secret_access_key=os.environ["R2_SECRET_ACCESS_KEY"], region_name="auto")


def object_key(key):
    return "saved-resumes/" + key + ".pdf"


def download_url(key):
    with connect() as db:
        row = db.execute("SELECT * FROM resumes WHERE id=?", (key,)).fetchone()
    if not row:
        raise FileNotFoundError("Saved resume not found.")
    return r2_client().generate_presigned_url("get_object", Params={
        "Bucket": os.environ["R2_BUCKET_NAME"], "Key": object_key(row["id"]),
        "ResponseContentType": "application/pdf",
        "ResponseContentDisposition": 'attachment; filename="resume.pdf"',
    }, ExpiresIn=300)
