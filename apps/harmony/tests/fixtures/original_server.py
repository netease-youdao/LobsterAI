"""Pad download fixture. Run locally, then hdc rport tcp:18741 tcp:18741.
Launch the mock-login build with aa start --pb originalDownloadSample true.
The second range fails once. Stop the server to check offline cache reuse.
"""
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from hashlib import sha256
import json
import io
import re
import time
import zipfile

data = io.BytesIO()
with zipfile.ZipFile(data, 'w') as archive:
    archive.writestr(zipfile.ZipInfo('sample.txt'), b'0123456789abcdef' * 589824)
payload = data.getvalue()
digest = sha256(payload).hexdigest()
path = '/api/remote/v1/sessions/sample-download/artifacts/sample-archive/versions/1/content'


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/api/remote/v1/sessions/sample-download/artifacts?limit=50':
            manifest = dict(sessionId='sample-download', artifactId='sample-archive', name='下载测试.zip',
                            latestVersion='1', availability='ready', latest=dict(artifactVersion='1',
                            fileName='下载测试.zip', mimeType='application/zip', sizeBytes=str(len(payload)), sha256=digest))
            body = json.dumps(dict(data=dict(items=[manifest], nextCursor=None, snapshotRevision='1'))).encode()
            self.send_response(200)
            self.send_header('Content-Type', 'application/json')
            self.send_header('Content-Length', str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if self.path != path:
            return self.send_error(404)
        match = re.fullmatch(r'bytes=(\d+)-(\d+)', self.headers.get('Range', ''))
        if not match:
            return self.send_error(416)
        first, last = map(int, match.groups())
        print(f'request {first}-{last}', flush=True)
        if not 0 <= first <= last < len(payload):
            return self.send_error(416)
        if first and not self.server.failed_once:
            self.server.failed_once = True
            return self.send_error(503)
        self.send_response(206)
        self.send_header('Content-Type', 'application/zip')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('Content-Length', str(last - first + 1))
        self.send_header('Content-Range', f'bytes {first}-{last}/{len(payload)}')
        self.send_header('ETag', '"' + digest + '"')
        self.end_headers()
        for offset in range(first, last + 1, 65536):
            self.wfile.write(payload[offset:min(offset + 65536, last + 1)])
            time.sleep(.055)


if __name__ == '__main__':
    server = ThreadingHTTPServer(('127.0.0.1', 18741), Handler)
    server.failed_once = False
    server.serve_forever()
