import os
import sys
import base64
from urllib.parse import urlsplit
import v8cov  # noqa: E402  page-script coverage in served mode (review-F4 decision 7)
# repository root from this file's own location (tests/support/common.py), so any checkout path works
ROOT=os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
V=os.path.join(ROOT,'vendor','node_modules')
FONTS={'bungee-400':f'{V}/@fontsource/bungee/files/bungee-latin-400-normal.woff2',
 'barlow-400':f'{V}/@fontsource/barlow/files/barlow-latin-400-normal.woff2',
 'barlow-600':f'{V}/@fontsource/barlow/files/barlow-latin-600-normal.woff2',
 'barlow-700':f'{V}/@fontsource/barlow/files/barlow-latin-700-normal.woff2',
 'barlowc-600':f'{V}/@fontsource/barlow-condensed/files/barlow-condensed-latin-600-normal.woff2',
 'barlowc-700':f'{V}/@fontsource/barlow-condensed/files/barlow-condensed-latin-700-normal.woff2'}
FAM={'bungee':'Bungee','barlow':'Barlow','barlowc':'Barlow Condensed'}
CSS=''.join(f"@font-face{{font-family:'{FAM[k.split('-')[0]]}';font-weight:{k.split('-')[1]};src:url(https://fonts.gstatic.com/l/{k}.woff2) format('woff2')}}" for k in FONTS)
STUB="""window.__saved=[];window.claude={use:async n=>n==='downloads'?{save:async({filename,data})=>{const u=new Uint8Array(data);let s='';for(let i=0;i<u.length;i+=8192)s+=String.fromCharCode.apply(null,u.subarray(i,i+8192));window.__saved.push({filename,b64:btoa(s)})}}:null};"""


# ------------------------------------------------------------------ mode (SPEC F1-AC7)
# File mode (default): the single-file page from dist/, with the window.claude downloads stub and the fonts and CDN
# libraries routed offline, exactly as in stage 1.
# Served mode (--base-url URL, e.g. http://127.0.0.1:8790/builder/ from tests/support/serve.py): the page as the demo
# serves it, under the E1 headers. No window.claude stub, no font or CDN routes, downloads caught from Playwright's
# download event, and every securitypolicyviolation event or request to another origin is recorded for served_checks().
def _base_url(argv):
    for i, a in enumerate(argv):
        if a.startswith('--base-url='):
            return a.split('=', 1)[1]
        if a == '--base-url' and i + 1 < len(argv):
            return argv[i + 1]
    return None


BASE_URL = _base_url(sys.argv[1:])
SERVED = BASE_URL is not None
ORIGIN = '{0.scheme}://{0.netloc}'.format(urlsplit(BASE_URL)) if SERVED else None
CSP_VIOLATIONS, OUTSIDE = [], []
DOWNLOADS = {}  # page -> [{'filename', 'b64'}] caught from Playwright's download event


def positional():
    """Command-line arguments that are not options (the value after a bare --base-url is skipped)."""
    out, skip = [], False
    for a in sys.argv[1:]:
        if skip:
            skip = False
        elif a == '--base-url':
            skip = True
        elif not a.startswith('--'):
            out.append(a)
    return out


def mode_args():
    """The options a suite passes on to its own child processes, so they run in the same mode."""
    return [f'--base-url={BASE_URL}'] if SERVED else []


def mode_label():
    return f'served {BASE_URL}' if SERVED else 'file'


def is_local(url):
    """True for a request the page may make: the served origin (served mode) or a local file (file mode)."""
    if url.startswith(('data:', 'blob:', 'about:')):
        return True
    if SERVED:
        return url == ORIGIN or url.startswith(ORIGIN + '/')
    return url.startswith('file:')


CSP_INIT = """document.addEventListener('securitypolicyviolation', (e) => {
  try { window.__dccCspViolation([location.pathname, e.violatedDirective, e.blockedURI, e.sample || ''].join(' | ')); } catch (x) {}
});"""


def _catch_downloads(ctx):
    def on_page(p):
        def on_download(d):
            try:
                data = open(d.path(), 'rb').read()
            except Exception as e:  # noqa: BLE001
                data = f'download failed: {e}'.encode()
            DOWNLOADS.setdefault(p, []).append({'filename': d.suggested_filename, 'b64': base64.b64encode(data).decode()})
        p.on('download', on_download)
    ctx.on('page', on_page)


def setup(ctx, stub=True):
    """Prepare a browser context for the page. stub=False leaves window.claude out (file mode); served mode never adds it."""
    _catch_downloads(ctx)
    if SERVED:
        ctx.expose_binding('__dccCspViolation', lambda source, v: CSP_VIOLATIONS.append(v))
        ctx.add_init_script(CSP_INIT)

        def guard(r):
            if is_local(r.request.url):
                r.continue_()
            else:
                OUTSIDE.append(r.request.url)
                r.abort()
        ctx.route('**/*', guard)
        v8cov.track(ctx)  # Chromium V8 coverage of the page scripts (tests/support/v8cov.py)
        return
    if stub:
        ctx.add_init_script(STUB)
    def css(r): r.fulfill(status=200,content_type='text/css',body=CSS,headers={'access-control-allow-origin':'*'})
    def font(r):
        k=r.request.url.rsplit('/',1)[1].replace('.woff2','')
        r.fulfill(status=200,content_type='font/woff2',body=open(FONTS[k],'rb').read(),headers={'access-control-allow-origin':'*'})
    def lib(r):
        u=r.request.url
        f=f'{V}/html2canvas/dist/html2canvas.min.js' if 'html2canvas' in u else f'{V}/jspdf/dist/jspdf.umd.min.js'
        r.fulfill(status=200,content_type='application/javascript',body=open(f,'rb').read())
    ctx.route('**/fonts.googleapis.com/**',css);ctx.route('**/fonts.gstatic.com/**',font);ctx.route('**/cdnjs.cloudflare.com/**',lib)


# ------------------------------------------------------------------ saved files (window.claude stub or real downloads)
def saved_count(p):
    """Files saved so far by this page: through the window.claude stub (file mode) plus real downloads (F1-AC6)."""
    return p.evaluate('(window.__saved || []).length') + len(DOWNLOADS.get(p, []))


def wait_saved(p, n_before, timeout=120000):
    """Wait until the page has saved more than n_before files; return the newest {'filename', 'b64'}. Raises on timeout."""
    waited = 0
    while saved_count(p) <= n_before:
        if waited >= timeout:
            raise TimeoutError(f'no file saved within {timeout} ms')
        p.wait_for_timeout(200)
        waited += 200
    dl = DOWNLOADS.get(p, [])
    return dl[-1] if dl else p.evaluate('window.__saved')[-1]


def inject_axe(p, path):
    """Load axe-core into the page. Served mode evaluates it (an inline <script> would break the CSP being tested)."""
    if SERVED:
        p.evaluate(open(path, encoding='utf-8').read())
    else:
        p.add_script_tag(path=path)


def served_checks(check, label):
    """F1-AC7 and F1-AC4, served mode only: no securitypolicyviolation event, no request to another origin."""
    if not SERVED:
        return
    check(f'F1-AC7 {label}: zero securitypolicyviolation events (served under the demo E1 headers)', not CSP_VIOLATIONS,
          CSP_VIOLATIONS[:10])
    check(f'F1-AC4 {label}: no request to another origin', not OUTSIDE, sorted(set(OUTSIDE))[:10])
