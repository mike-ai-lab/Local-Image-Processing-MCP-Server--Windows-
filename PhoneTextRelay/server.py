import asyncio, json, mimetypes, urllib.parse, re, io
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from websockets.asyncio.server import serve

ROOT=Path(__file__).parent
UPLOADS=ROOT/'uploads'; UPLOADS.mkdir(exist_ok=True)
THUMBS=ROOT/'thumbs'; THUMBS.mkdir(exist_ok=True)
HTML=(ROOT/'index.html').read_text(encoding='utf-8')
clients=set(); text=''; LOOP=None

THUMB_SIZE=(120,120)

# SVG icons for non-image types
SVG_ICONS = {
    'pdf':   ('#e53e3e','#fff','PDF'),
    'audio': ('#805ad5','#fff','♪'),
    'video': ('#3182ce','#fff','▶'),
    'zip':   ('#dd6b20','#fff','ZIP'),
    'doc':   ('#2b6cb0','#fff','DOC'),
    'xls':   ('#276749','#fff','XLS'),
    'code':  ('#2d3748','#9ae6b4','</>'),
    'text':  ('#4a5568','#e2e8f0','TXT'),
    'file':  ('#4a5568','#cbd5e0','···'),
}

def file_category(name):
    ext = name.split('.')[-1].lower()
    if ext in ('jpg','jpeg','png','gif','webp','bmp','svg','ico'): return 'image'
    if ext == 'pdf': return 'pdf'
    if ext in ('mp3','wav','ogg','flac','aac','m4a'): return 'audio'
    if ext in ('mp4','mov','avi','mkv','webm'): return 'video'
    if ext in ('zip','rar','7z','tar','gz'): return 'zip'
    if ext in ('doc','docx','odt'): return 'doc'
    if ext in ('xls','xlsx','csv'): return 'xls'
    if ext in ('js','ts','py','rb','html','css','json','sh','c','cpp','java'): return 'code'
    if ext in ('txt','md','log'): return 'text'
    return 'file'

def make_svg_thumb(category):
    bg, fg, label = SVG_ICONS.get(category, SVG_ICONS['file'])
    font_size = 28 if len(label) <= 3 else 20
    return f'''<svg xmlns="http://www.w3.org/2000/svg" width="120" height="120" viewBox="0 0 120 120">
  <rect width="120" height="120" rx="8" fill="{bg}"/>
  <text x="60" y="68" text-anchor="middle" dominant-baseline="middle"
    font-family="ui-monospace,monospace" font-size="{font_size}" font-weight="700" fill="{fg}">{label}</text>
</svg>'''.encode()

def make_image_thumb(p):
    try:
        from PIL import Image
        img = Image.open(p)
        img.thumbnail(THUMB_SIZE, Image.LANCZOS)
        # convert palette/RGBA for JPEG
        if img.mode in ('P','RGBA','LA'):
            bg = Image.new('RGB', img.size, (18,18,18))
            if img.mode in ('RGBA','LA'):
                bg.paste(img, mask=img.split()[-1])
            else:
                bg.paste(img.convert('RGBA'), mask=img.convert('RGBA').split()[-1])
            img = bg
        elif img.mode != 'RGB':
            img = img.convert('RGB')
        buf = io.BytesIO()
        img.save(buf, 'JPEG', quality=75, optimize=True)
        return buf.getvalue(), 'image/jpeg'
    except Exception:
        return None, None

def get_or_create_thumb(p):
    """Returns (data, mime). Cached to thumbs/ folder."""
    cat = file_category(p.name)
    thumb_path = THUMBS / (p.name + '.thumb')

    if cat == 'image':
        thumb_path = THUMBS / (p.stem + '.jpg')
        if not thumb_path.exists():
            data, mime = make_image_thumb(p)
            if data:
                thumb_path.write_bytes(data)
            else:
                # fallback to svg
                return make_svg_thumb('image'), 'image/svg+xml'
        return thumb_path.read_bytes(), 'image/jpeg'
    else:
        svg_path = THUMBS / (p.name + '.svg')
        if not svg_path.exists():
            svg_path.write_bytes(make_svg_thumb(cat))
        return svg_path.read_bytes(), 'image/svg+xml'

def safe_name(name):
    name=Path(name).name
    return ''.join(ch for ch in name if ch.isalnum() or ch in ' ._-()[]') or 'file'

async def broadcast(obj):
    msg=json.dumps(obj,ensure_ascii=False)
    for c in list(clients):
        try: await c.send(msg)
        except: clients.discard(c)

def file_info(p):
    stat=p.stat()
    return {'name':p.name,'size':stat.st_size,'url':'/download/'+urllib.parse.quote(p.name),'thumb':'/thumb/'+urllib.parse.quote(p.name),'preview':'/preview/'+urllib.parse.quote(p.name),'mtime':stat.st_mtime}

class H(BaseHTTPRequestHandler):
    def do_GET(self):
        path=urllib.parse.urlparse(self.path).path

        if path=='/':
            b=HTML.encode('utf-8'); self.send_response(200); self.send_header('Content-Type','text/html; charset=utf-8'); self.send_header('Content-Length',str(len(b))); self.end_headers(); self.wfile.write(b); return

        if path.startswith('/thumb/'):
            name=safe_name(urllib.parse.unquote(path[7:])); p=UPLOADS/name
            if not p.exists(): self.send_error(404); return
            data, mime = get_or_create_thumb(p)
            self.send_response(200); self.send_header('Content-Type', mime); self.send_header('Content-Length', str(len(data))); self.send_header('Cache-Control','public, max-age=86400'); self.end_headers(); self.wfile.write(data); return

        if path.startswith('/preview/'):
            name=safe_name(urllib.parse.unquote(path[9:])); p=UPLOADS/name
            if not p.exists(): self.send_error(404); return
            mime=mimetypes.guess_type(p.name)[0] or 'application/octet-stream'
            # only serve previewable types inline
            previewable = mime.startswith('image/') or mime.startswith('video/') or mime.startswith('audio/') or mime=='application/pdf' or mime.startswith('text/')
            if not previewable: self.send_error(415); return
            self.send_response(200); self.send_header('Content-Type', mime); self.send_header('Content-Length',str(p.stat().st_size)); self.send_header('Content-Disposition',f'inline; filename="{p.name}"'); self.end_headers()
            with p.open('rb') as f:
                while chunk:=f.read(1024*1024): self.wfile.write(chunk)
            return

        if path.startswith('/download/'):
            name=safe_name(urllib.parse.unquote(path[10:])); p=UPLOADS/name
            if not p.exists(): self.send_error(404); return
            self.send_response(200); self.send_header('Content-Type',mimetypes.guess_type(p.name)[0] or 'application/octet-stream'); self.send_header('Content-Length',str(p.stat().st_size)); self.send_header('Content-Disposition',f'attachment; filename="{p.name}"'); self.end_headers()
            with p.open('rb') as f:
                while chunk:=f.read(1024*1024): self.wfile.write(chunk)
            return

        self.send_error(404)

    def do_POST(self):
        if self.path!='/upload': self.send_error(404); return
        length=int(self.headers.get('Content-Length','0'))
        if length<=0: self.send_error(400); return
        ctype=self.headers.get('Content-Type','')
        if 'multipart/form-data' not in ctype: self.send_error(400); return
        boundary=ctype.split('boundary=',1)[1].strip().strip('"').encode(); body=self.rfile.read(length)
        for section in body.split(b'--'+boundary):
            if b'Content-Disposition:' not in section: continue
            head,data=section.split(b'\r\n\r\n',1); data=data.rstrip(b'\r\n-'); m=re.search(rb'filename="([^"]*)"',head)
            if not m: continue
            name=safe_name(m.group(1).decode('utf-8','replace')); p=UPLOADS/name
            if p.exists():
                stem,suf=p.stem,p.suffix; i=2
                while (UPLOADS/f'{stem} ({i}){suf}').exists(): i+=1
                p=UPLOADS/f'{stem} ({i}){suf}'
            p.write_bytes(data)
            get_or_create_thumb(p)  # pre-generate thumb
            info=file_info(p)
            asyncio.run_coroutine_threadsafe(broadcast({'file':info}),LOOP)
            b=json.dumps({'ok':True,'name':p.name,'size':p.stat().st_size}).encode(); self.send_response(200); self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(b))); self.end_headers(); self.wfile.write(b); return
        self.send_error(400)

    def do_DELETE(self):
        path=urllib.parse.urlparse(self.path).path
        if not path.startswith('/delete/'): self.send_error(404); return
        name=safe_name(urllib.parse.unquote(path[8:])); p=UPLOADS/name
        if not p.exists(): self.send_error(404); return
        p.unlink()
        # clean up thumb cache
        for t in THUMBS.glob(name + '*'):
            try: t.unlink()
            except: pass
        asyncio.run_coroutine_threadsafe(broadcast({'deleted':name}),LOOP)
        b=json.dumps({'ok':True}).encode(); self.send_response(200); self.send_header('Content-Type','application/json'); self.send_header('Content-Length',str(len(b))); self.end_headers(); self.wfile.write(b)

    def log_message(self,*a): pass

async def w(ws):
    global text; clients.add(ws)
    try:
        await ws.send(json.dumps({'text':text,'files':[file_info(p) for p in UPLOADS.iterdir() if p.is_file()]}))
        async for raw in ws:
            o=json.loads(raw)
            if 'text' in o: text=o['text']; await broadcast({'text':text})
    except Exception: pass
    finally: clients.discard(ws)

async def main():
    global LOOP
    LOOP = asyncio.get_running_loop()

    http = ThreadingHTTPServer(('0.0.0.0', 8764), H)
    LOOP.run_in_executor(None, http.serve_forever)
    stop_event = asyncio.Event()

    def _sig(*_):
        http.shutdown()
        stop_event.set()

    import signal
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGBREAK):
        try: LOOP.add_signal_handler(sig, _sig)
        except (NotImplementedError, OSError, AttributeError): pass

    async with serve(w, '0.0.0.0', 8765):
        await stop_event.wait()

if __name__ == '__main__':
    try:
        asyncio.run(main())
    except (KeyboardInterrupt, SystemExit):
        pass
