import os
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
def setup(ctx):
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
