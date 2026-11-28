import pytest
import app as resume_app
import saved_resumes


@pytest.fixture
def client(monkeypatch, tmp_path):
    monkeypatch.setenv('SAVED_RESUME_TOKEN', 'w' * 40)
    monkeypatch.setenv('SAVED_RESUME_READ_TOKEN', 'r' * 40)
    monkeypatch.setenv('SAVED_RESUME_DIRECTORY', str(tmp_path / 'archive'))
    return resume_app.app.test_client()


def test_access_keys_are_separated_and_missing_keys_fail_closed(client, monkeypatch):
    assert client.get('/api/saved-resumes').status_code == 401
    assert client.get('/api/saved-resumes', headers={'Authorization': 'Bearer ' + 'w' * 40}).status_code == 401
    assert client.post('/api/extension/drafts/example/save-resume', json={}, headers={'Authorization': 'Bearer ' + 'r' * 40}).status_code == 401
    monkeypatch.delenv('SAVED_RESUME_READ_TOKEN')
    assert client.get('/api/saved-resumes').status_code == 401


def test_save_rejects_old_revision_and_non_object_body(client, monkeypatch):
    monkeypatch.setattr(resume_app.extension_drafts, 'get', lambda _: {'pdf_stale': False, 'pdf_path': '/tmp/resume.pdf', 'pdf_revision': 2, 'resume_revision': 2})
    headers = {'Authorization': 'Bearer ' + 'w' * 40}
    assert client.post('/api/extension/drafts/example/save-resume', json={'revision': 1}, headers=headers).status_code == 409
    assert client.post('/api/extension/drafts/example/save-resume', json=['bad'], headers=headers).status_code == 400


def test_search_and_link_require_read_key(client, monkeypatch):
    monkeypatch.setattr(saved_resumes, 'listing', lambda: [{'id': 'one', 'company': 'Example', 'role': 'Engineer'}])
    headers = {'Authorization': 'Bearer ' + 'r' * 40}
    response = client.get('/api/saved-resumes?query=engineer', headers=headers)
    assert response.json['resumes'][0]['id'] == 'one'
    assert response.headers['Cache-Control'] == 'no-store'
    assert client.get('/api/saved-resumes?query=missing', headers=headers).json['resumes'] == []
    monkeypatch.setattr(saved_resumes, 'download_url', lambda _: 'https://example.r2.cloudflarestorage.com/private')
    response = client.get('/api/saved-resumes/one/download-link', headers=headers)
    assert response.json['expires_in_seconds'] == 300
    assert response.headers['Cache-Control'] == 'no-store'
