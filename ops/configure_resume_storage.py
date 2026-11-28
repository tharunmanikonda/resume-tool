"""Install only the resume-storage settings supplied through deployment stdin."""
import json
import os
from pathlib import Path
import pwd
import sys
import tempfile

NAMES = ('R2_ACCOUNT_ID', 'R2_BUCKET_NAME', 'R2_ACCESS_KEY_ID',
         'R2_SECRET_ACCESS_KEY', 'SAVED_RESUME_TOKEN', 'SAVED_RESUME_READ_TOKEN')


def install(directory, service_user, values):
    if set(values) != set(NAMES) or any(not isinstance(values[n], str) or not values[n] for n in NAMES):
        raise ValueError('All six storage settings are required.')
    if any(any(c in values[n] for c in '\r\n\x00') for n in NAMES):
        raise ValueError('Storage settings must be single-line values.')
    if any(len(values[n]) < 32 for n in NAMES[-2:]):
        raise ValueError('Storage access keys must be at least 32 characters.')
    account = pwd.getpwnam(service_user)
    target = Path(directory) / '.env.resume-storage'
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', dir=directory, delete=False) as stream:
            temporary = Path(stream.name)
            for name in NAMES:
                # Double-quoted EnvironmentFile syntax; no shell evaluation.
                value = values[name].replace('\\', '\\\\').replace('"', '\\"')
                stream.write(f'{name}="{value}"\n')
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, 0o600)
        os.chown(temporary, account.pw_uid, account.pw_gid)
        os.replace(temporary, target)
    finally:
        if temporary:
            temporary.unlink(missing_ok=True)


if __name__ == '__main__':
    install(sys.argv[1], sys.argv[2], json.load(sys.stdin))
