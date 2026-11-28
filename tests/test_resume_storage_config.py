import importlib.util
from pathlib import Path
import pwd
import os
import pytest

spec = importlib.util.spec_from_file_location('storage_config', Path(__file__).parents[1] / 'ops/configure_resume_storage.py')
config = importlib.util.module_from_spec(spec)
spec.loader.exec_module(config)


def test_private_atomic_configuration_preserves_existing_env(tmp_path):
    original = tmp_path / '.env'
    original.write_text('EXISTING=value\n')
    values = {name: 'x' * 40 for name in config.NAMES}
    config.install(str(tmp_path), pwd.getpwuid(os.getuid()).pw_name, values)
    target = tmp_path / '.env.resume-storage'
    assert target.stat().st_mode & 0o777 == 0o600
    assert original.read_text() == 'EXISTING=value\n'
    previous = target.read_text()
    values['R2_SECRET_ACCESS_KEY'] = 'bad\nINJECTED=value'
    with pytest.raises(ValueError):
        config.install(str(tmp_path), pwd.getpwuid(os.getuid()).pw_name, values)
    assert target.read_text() == previous
