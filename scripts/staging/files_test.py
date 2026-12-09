"""Uji penyimpanan file di staging (salinan data produksi).

  python scripts/staging/files_test.py snapshot <berkas.json>   # unduh semua dokumen lamaran, simpan SHA-256
  python scripts/staging/files_test.py compare  <berkas.json>   # unduh lagi, bandingkan dengan snapshot
  python scripts/staging/files_test.py lifecycle                # foto profil, unggah, hapus akun: tidak ada file yatim

Urutan uji penuh: snapshot -> files-migrate -> files-verify -> compare -> files-clear-db -> compare -> lifecycle.
Hanya untuk STAGING. `lifecycle` membuat akun uji sendiri (NIP 95001) dan menghapusnya lagi.
"""
import hashlib
import http.cookiejar
import json
import os
import pathlib
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[2]
WSL_DISTRO = os.environ.get('STAGING_WSL_DISTRO', 'Ubuntu-24.04')
WSL_ROOT = os.environ.get('STAGING_WSL_ROOT', '/mnt/d/talentMobility/Talent-Mobility')
DOCKER = ['wsl.exe', '-d', WSL_DISTRO, '--cd', WSL_ROOT, '-e', 'docker']
COMPOSE = DOCKER + ['compose', '-f', 'compose.staging.yaml', '-f', 'compose.staging.tunnel.yaml', '--env-file', '.env.staging']


def read_env():
    values = {}
    for line in (ROOT / '.env.staging').read_text(encoding='utf-8').splitlines():
        line = line.strip()
        if line and not line.startswith('#') and '=' in line:
            key, value = line.split('=', 1)
            values[key.strip()] = value.strip()
    return values


ENV = read_env()
BASE = f"http://127.0.0.1:{ENV.get('STAGING_PORT', '8010')}"
ADMIN = (ENV['ADMIN_EMAIL'], ENV['ADMIN_PASSWORD'])
failures = 0


def check(name, ok, detail=''):
    global failures
    if not ok:
        failures += 1
    print(('PASS' if ok else 'FAIL'), '-', name, ('| ' + str(detail)) if detail and not ok else '')


def sql(query):
    out = subprocess.run(COMPOSE + ['exec', '-T', 'db', 'psql', '-U', 'staging', '-d', 'staging', '-t', '-A', '-c', query],
                         capture_output=True, text=True)
    if out.returncode != 0:
        raise RuntimeError(out.stderr)
    text = out.stdout.strip()
    return text.splitlines()[0] if text else ''


def storage_files():
    out = subprocess.run(COMPOSE + ['exec', '-T', 'app', 'find', '/app/storage', '-type', 'f'], capture_output=True, text=True)
    return sorted(line.strip() for line in out.stdout.splitlines() if line.strip())


class Client:
    def __init__(self):
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

    def call(self, method, path, body=None, raw=None, headers=None, binary=False):
        data, hdrs = None, {'Origin': BASE, 'Accept': '*/*'}
        if body is not None:
            data = json.dumps(body).encode()
            hdrs['Content-Type'] = 'application/json'
        if raw is not None:
            data, content_type = raw
            hdrs['Content-Type'] = content_type
        hdrs.update(headers or {})
        request = urllib.request.Request(BASE + path, data=data, method=method, headers=hdrs)
        try:
            with self.opener.open(request, timeout=60) as response:
                content = response.read()
                return response.status, (content if binary else (json.loads(content) if content else {}))
        except urllib.error.HTTPError as error:
            content = error.read()
            try:
                return error.code, json.loads(content)
            except ValueError:
                return error.code, {'raw': content[:200]}

    def login(self, identifier, password):
        return self.call('POST', '/api/login', {'identifier': identifier, 'password': password,
                                                'turnstile_token': 'XXXX.DUMMY.TOKEN.XXXX'})


def admin_client():
    client = Client()
    status, body = client.login(*ADMIN)
    if status != 200:
        sys.exit(f'login admin gagal: {status} {body}')
    return client


def multipart(fields, files):
    boundary = '----files' + uuid.uuid4().hex
    parts = [f'--{boundary}\r\nContent-Disposition: form-data; name="{n}"\r\n\r\n{v}\r\n'.encode() for n, v in fields.items()]
    for name, (filename, content_type, content) in files.items():
        parts.append((f'--{boundary}\r\nContent-Disposition: form-data; name="{name}"; filename="{filename}"\r\n'
                      f'Content-Type: {content_type}\r\n\r\n').encode() + content + b'\r\n')
    parts.append(f'--{boundary}--\r\n'.encode())
    return b''.join(parts), f'multipart/form-data; boundary={boundary}'


def all_documents(admin):
    """{ 'applicationId/documentId': sha256 } for every document of every application."""
    status, body = admin.call('GET', '/api/admin/applications')
    assert status == 200, (status, body)
    found = {}
    for application in body['data']:
        if not application.get('documents_count'):
            continue
        status, detail = admin.call('GET', f"/api/admin/applications/{application['id']}")
        assert status == 200, (status, detail)
        for document in detail['documents']:
            status, content = admin.call('GET', f"/api/admin/applications/{application['id']}/documents/{document['id']}", binary=True)
            assert status == 200 and content.startswith(b'%PDF-'), (status, content[:40])
            found[f"{application['id']}/{document['id']}"] = hashlib.sha256(content).hexdigest()
        status, archive = admin.call('GET', f"/api/admin/applications/{application['id']}/documents-archive", binary=True)
        if status != 200 or not archive.startswith(b'PK'):
            found[f"{application['id']}/zip"] = f'ZIP-ERROR-{status}'
    return found


def snapshot(path):
    found = all_documents(admin_client())
    pathlib.Path(path).write_text(json.dumps(found, indent=1))
    check(f'snapshot {len(found)} dokumen/arsip disimpan', len(found) > 0)


def compare(path):
    before = json.loads(pathlib.Path(path).read_text())
    after = all_documents(admin_client())
    check(f'jumlah dokumen sama ({len(before)})', set(before) == set(after), f'{set(before) ^ set(after)}')
    check('isi setiap dokumen identik byte demi byte (SHA-256)',
          all(before[key] == after.get(key) for key in before if not key.endswith('/zip')),
          [key for key in before if before[key] != after.get(key) and not key.endswith('/zip')])
    check('semua arsip ZIP bisa diunduh', all(not str(value).startswith('ZIP-ERROR') for value in after.values()))


PNG = b'\x89PNG\r\n\x1a\n' + b'photo-one' * 20
JPEG = b'\xff\xd8\xff\xe0' + b'photo-two' * 20


def wait_until(predicate, seconds=90):
    for _ in range(seconds):
        if predicate():
            return True
        time.sleep(1)
    return False


def lifecycle():
    admin = admin_client()
    nip = '95001'
    sql(f"DELETE FROM applicants WHERE employee_number = '{nip}'")
    emp_div = int(sql("INSERT INTO employee_divisions (name) VALUES ('Divisi Uji File') ON CONFLICT (lower(name)) DO UPDATE SET name = EXCLUDED.name RETURNING id"))
    status, body = admin.call('POST', '/api/admin/accounts', {'name': 'Pelamar Uji File', 'employee_number': nip, 'division_id': emp_div})
    assert status in (200, 201), (status, body)
    sql(f"UPDATE applicants SET must_change_password = FALSE WHERE employee_number = '{nip}'")
    applicant_id = int(sql(f"SELECT id FROM applicants WHERE employee_number = '{nip}'"))
    user = Client()
    status, _ = user.login(nip, ENV['DEFAULT_APPLICANT_PASSWORD'])
    check('login pelamar uji', status == 200, status)
    before = set(storage_files())

    # --- foto profil: unggah, ganti, hapus ---
    status, _ = user.call('POST', '/api/account/avatar', raw=multipart({}, {'photo': ('a.png', 'image/png', PNG)}))
    check('unggah foto PNG', status == 200, status)
    first_path = sql(f'SELECT profile_photo_path FROM applicants WHERE id = {applicant_id}')
    check('foto tersimpan sebagai file (ada path)', first_path.startswith('avatars/'), first_path)
    status, content = user.call('GET', '/api/account/avatar', binary=True)
    check('foto bisa diunduh dan identik', status == 200 and content == PNG, status)
    status, _ = user.call('POST', '/api/account/avatar', raw=multipart({}, {'photo': ('b.jpg', 'image/jpeg', JPEG)}))
    check('ganti foto', status == 200, status)
    status, content = user.call('GET', '/api/account/avatar', binary=True)
    check('foto baru yang diunduh', status == 200 and content == JPEG, status)
    check('file foto lama masuk antrean hapus', sql(f"SELECT count(*) FROM stored_file_deletions WHERE storage_path = '{first_path}'") == '1')
    gone = wait_until(lambda: ('/app/storage/' + first_path) not in storage_files())
    check('pekerja menghapus file foto lama (<= 90 dtk)', gone)
    check('antrean kosong lagi', wait_until(lambda: sql('SELECT count(*) FROM stored_file_deletions') == '0', 30))

    # --- lamaran dengan CV (bila ada batch yang sedang buka pendaftaran) ---
    phase = Client().call('GET', '/api/batches/current')[1]
    department = sql('SELECT id FROM departments ORDER BY id LIMIT 1')
    fields = {'target_department_id': department, 'employee_number': nip, 'applicant_full_name': 'Pelamar Uji File',
              'origin_division': 'Divisi', 'origin_unit': 'Unit', 'education_level': 'D4/S1', 'study_field': 'Teknik',
              'motivation': 'Uji penyimpanan file.'}
    cv = b'%PDF-1.4\nuji cv\n%%EOF\n'
    status, body = user.call('POST', '/api/applications', headers={'Idempotency-Key': uuid.uuid4().hex},
                             raw=multipart(fields, {'cv': ('cv.pdf', 'application/pdf', cv)}))
    if status == 200:
        public_id = body['application_id']
        check('lamaran + CV terkirim', True)
        row = sql("SELECT storage_path || '|' || (content IS NOT NULL) FROM application_documents ORDER BY id DESC LIMIT 1")
        check('CV tersimpan sebagai file (+ salinan DB karena KEEP_DB_COPY)', row.startswith('documents/') and row.endswith('|true'), row)
        status, content = admin.call('GET', f"/api/admin/applications/{public_id}", binary=False)
        doc_id = content['documents'][0]['id']
        status, content = admin.call('GET', f'/api/admin/applications/{public_id}/documents/{doc_id}', binary=True)
        check('admin mengunduh CV baru, identik', status == 200 and content == cv, status)
    else:
        print(f'SKIP - lamaran tidak bisa dikirim di staging saat ini ({status}: {body}); fase batch: {phase.get("phase")}')

    # --- hapus akun: semua file ikut hilang tanpa yatim ---
    status, body = admin.call('DELETE', f'/api/admin/accounts/{applicant_id}/permanent',
                              body={'confirmation': f'hapus akun {nip}'})
    check('akun uji dihapus', status == 200, f'{status} {body}')
    cleaned = wait_until(lambda: set(storage_files()) <= before and sql('SELECT count(*) FROM stored_file_deletions') == '0')
    check('semua file akun itu terhapus otomatis, tidak ada file yatim', cleaned, sorted(set(storage_files()) - before))


if __name__ == '__main__':
    command = sys.argv[1] if len(sys.argv) > 1 else ''
    if command == 'snapshot':
        snapshot(sys.argv[2])
    elif command == 'compare':
        compare(sys.argv[2])
    elif command == 'lifecycle':
        lifecycle()
    else:
        sys.exit(__doc__)
    print('SELESAI' if not failures else f'{failures} KEGAGALAN')
    sys.exit(1 if failures else 0)
