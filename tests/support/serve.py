#!/usr/bin/env python3
"""A tiny static server for the served-mode browser checks (SPEC F1-AC7). Python standard library only.

Usage: python3 tests/support/serve.py [dist/site] [--port 8790]

Serves the directory on 127.0.0.1:<port> the way a static host does (`/builder/` serves `builder/index.html`,
`/builder` redirects to `/builder/`), and sends the demo's E1 headers on every response, errors included.
The headers come from one source: `securityHeaders('demo')` in src/worker/headers.js, read through `node`.

As a module: `start(directory, port=0)` returns `(server, base_url)` with the server running in a daemon thread.
"""
import functools
import json
import mimetypes
import os
import subprocess
import sys
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DEFAULT_DIR = os.path.join(ROOT, 'dist', 'site')
DEFAULT_PORT = 8790


@functools.lru_cache(maxsize=None)
def demo_headers():
    """The E1 headers for the demo, from src/worker/headers.js (never copied by hand)."""
    js = ("import(process.argv[1]).then(m => process.stdout.write(JSON.stringify(m.securityHeaders('demo'))))"
          ".catch(e => { console.error(String(e)); process.exit(1); })")
    url = 'file://' + os.path.join(ROOT, 'src', 'worker', 'headers.js')
    out = subprocess.run(['node', '-e', js, url], capture_output=True, text=True, check=True, timeout=60).stdout
    h = json.loads(out)
    if not isinstance(h, dict) or not h:
        raise RuntimeError(f'securityHeaders("demo") gave {out[:200]!r}')
    return h


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.woff2': 'font/woff2', '.woff': 'font/woff',
                      '.css': 'text/css', '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
                      '.svg': 'image/svg+xml', '.txt': 'text/plain', '.json': 'application/json'}

    def end_headers(self):
        for k, v in demo_headers().items():
            self.send_header(k, v)
        super().end_headers()

    def list_directory(self, path):
        # a static host never lists a folder: a folder without index.html is 404 (with the E1 headers)
        self.send_error(404, 'Not found')
        return None

    def log_message(self, *a):
        pass


def start(directory=DEFAULT_DIR, port=0):
    mimetypes.add_type('font/woff2', '.woff2')
    demo_headers()  # fail early if the headers can't be read
    srv = ThreadingHTTPServer(('127.0.0.1', port), functools.partial(Handler, directory=os.path.abspath(directory)))
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f'http://127.0.0.1:{srv.server_port}'


def main(argv):
    port, rest, i = DEFAULT_PORT, [], 0
    while i < len(argv):
        a = argv[i]
        if a == '--port' and i + 1 < len(argv):
            port, i = int(argv[i + 1]), i + 2
            continue
        if a.startswith('--port='):
            port = int(a.split('=', 1)[1])
        elif a in ('-h', '--help'):
            print(__doc__)
            return 0
        else:
            rest.append(a)
        i += 1
    directory = os.path.abspath(rest[0]) if rest else DEFAULT_DIR
    if not os.path.isdir(directory):
        print(f'serve.py: not a directory: {directory}', file=sys.stderr)
        return 2
    srv, base = start(directory, port)
    print(f'serving {directory} at {base}/ with the demo E1 headers (Ctrl-C to stop)', flush=True)
    try:
        threading.Event().wait()
    except KeyboardInterrupt:
        pass
    finally:
        srv.shutdown()
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
