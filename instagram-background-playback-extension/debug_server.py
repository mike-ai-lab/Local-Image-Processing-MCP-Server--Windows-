"""
Instagram Background Playback — Local Debug Log Server
=======================================================
Receives log lines POSTed by the extension's debug-relay content script
and writes them to logs/debug.log.

Usage:
    python debug_server.py

Then in Chrome DevTools console on Instagram:
    The extension automatically POSTs logs to http://localhost:9119/log

The server must be running before you open Instagram for full logging.
"""
import http.server, json, os, threading, datetime

LOG_PATH = os.path.join(os.path.dirname(__file__), 'logs', 'debug.log')
os.makedirs(os.path.dirname(LOG_PATH), exist_ok=True)
PORT = 9119
_lock = threading.Lock()


def write_log(line: str):
    with _lock:
        with open(LOG_PATH, 'a', encoding='utf-8') as f:
            f.write(line + '\n')


class Handler(http.server.BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass  # Silence the default HTTP server noise

    def do_OPTIONS(self):
        self._cors()
        self.send_response(204)
        self.end_headers()

    def do_POST(self):
        length = int(self.headers.get('Content-Length', 0))
        body = self.rfile.read(length)
        try:
            data = json.loads(body)
            line = data.get('line', body.decode('utf-8', errors='replace'))
        except Exception:
            line = body.decode('utf-8', errors='replace')

        write_log(line)
        self._cors()
        self.send_response(200)
        self.end_headers()
        self.wfile.write(b'ok')

    def _cors(self):
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')


def main():
    ts = datetime.datetime.now().isoformat()
    write_log(f'{ts} [INFO] Debug server started on port {PORT}')
    print(f'[IBP Debug Server] Listening on http://localhost:{PORT}/log')
    print(f'[IBP Debug Server] Writing logs to: {LOG_PATH}')
    print('[IBP Debug Server] Press Ctrl+C to stop.')
    server = http.server.HTTPServer(('127.0.0.1', PORT), Handler)
    server.serve_forever()


if __name__ == '__main__':
    main()
