"""Send GitHub secrets over pinned SSH without including them in command arguments."""
import json
import os
from pathlib import Path
import shlex
import subprocess
from configure_resume_storage import NAMES


def main():
    values = {name: os.environ.get(name, '') for name in NAMES}
    if not any(values.values()):
        print('No R2 settings supplied; preserving server configuration.')
        return
    if not all(values.values()):
        raise SystemExit('Configure all six resume storage secrets before deployment.')
    path = os.environ.get('DEPLOY_PATH') or '/home/resume-tool'
    user = os.environ['DEPLOY_USER']
    service_user = os.environ.get('DEPLOY_SERVICE_USER') or user
    script = Path('ops/configure_resume_storage.py').read_text()
    remote = shlex.join(['sudo', '-n', 'python3', '-c', script, path, service_user])
    subprocess.run(['ssh', '-p', os.environ.get('DEPLOY_PORT') or '22',
                    '-o', 'BatchMode=yes', '-o', 'StrictHostKeyChecking=yes',
                    user + '@' + os.environ['DEPLOY_HOST'], remote],
                   input=json.dumps(values), text=True, check=True)
    print('Private resume storage settings installed.')


if __name__ == '__main__':
    main()
