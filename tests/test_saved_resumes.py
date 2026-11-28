from pathlib import Path
import pytest
import saved_resumes


def test_archive_is_idempotent_and_survives_source_removal(tmp_path, monkeypatch):
    monkeypatch.setenv('SAVED_RESUME_DIRECTORY', str(tmp_path / 'archive'))
    source = tmp_path / 'source.pdf'
    source.write_bytes(b'%PDF-1.4\nexample')
    draft = {'id': 'draft', 'resume_revision': 1}
    first = saved_resumes.save(draft, source)
    assert saved_resumes.save(draft, source) == first
    source.unlink()
    assert saved_resumes.download(first['id']).read_bytes().startswith(b'%PDF-')
    assert len(saved_resumes.listing()) == 1
    with pytest.raises(FileNotFoundError):
        saved_resumes.download('../../etc/passwd')


def test_invalid_and_quota_rejected(tmp_path, monkeypatch):
    monkeypatch.setenv('SAVED_RESUME_DIRECTORY', str(tmp_path / 'archive'))
    source = tmp_path / 'source.pdf'
    source.write_bytes(b'not pdf')
    draft = {'id': 'draft', 'resume_revision': 1}
    with pytest.raises(ValueError):
        saved_resumes.save(draft, source)
    source.write_bytes(b'%PDF-1.4')
    monkeypatch.setenv('SAVED_RESUME_QUOTA_MB', '0')
    with pytest.raises(ValueError):
        saved_resumes.save(draft, source)
    assert saved_resumes.listing() == []


def test_r2_save_and_expiring_link(tmp_path, monkeypatch):
    monkeypatch.setenv('SAVED_RESUME_DIRECTORY', str(tmp_path / 'archive'))
    monkeypatch.setenv('R2_BUCKET_NAME', 'private-resumes')
    calls = []

    class FakeR2:
        def put_object(self, **kwargs):
            calls.append(kwargs)

        def generate_presigned_url(self, operation, **kwargs):
            assert operation == 'get_object'
            assert kwargs['ExpiresIn'] == 300
            assert kwargs['Params']['Bucket'] == 'private-resumes'
            return 'https://example.r2.cloudflarestorage.com/signed'

    monkeypatch.setattr(saved_resumes, 'r2_client', lambda: FakeR2())
    source = tmp_path / 'source.pdf'
    source.write_bytes(b'%PDF-1.4\nexample')
    draft = {'id': 'draft', 'resume_revision': 1}
    saved = saved_resumes.save(draft, source)
    saved_resumes.save(draft, source)
    assert len(calls) == 1
    assert calls[0]['Body'] == source.read_bytes()
    assert not list((tmp_path / 'archive').glob('*.pdf'))
    assert saved_resumes.download_url(saved['id']).startswith('https:')
    with pytest.raises(FileNotFoundError):
        saved_resumes.download_url('unknown')


def test_r2_failure_does_not_register_saved_resume(tmp_path, monkeypatch):
    monkeypatch.setenv('SAVED_RESUME_DIRECTORY', str(tmp_path / 'archive'))
    monkeypatch.setenv('R2_BUCKET_NAME', 'private-resumes')

    class BrokenR2:
        def put_object(self, **kwargs):
            raise RuntimeError('unavailable')

    monkeypatch.setattr(saved_resumes, 'r2_client', lambda: BrokenR2())
    source = tmp_path / 'source.pdf'
    source.write_bytes(b'%PDF-1.4')
    with pytest.raises(RuntimeError):
        saved_resumes.save({'id': 'draft', 'resume_revision': 1}, source)
    assert saved_resumes.listing() == []
    assert not list((tmp_path / 'archive').glob('tmp*'))
