"""Loopback transport for WebGlow. The connected browser owns the simulation."""
from collections import deque, OrderedDict
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
import json
from pathlib import Path
import secrets
from threading import Condition
from time import monotonic
from urllib.parse import parse_qs, urlsplit


def encode(value):
    return json.dumps(value, allow_nan=False, separators=(',', ':')).encode()


class CommandQueue:
    """One viewer per port. Never replay a dispatched command on reconnect."""

    def __init__(self):
        self.changed = Condition()
        self.viewer = None
        self.beamline = self.results = None
        self.pending = deque()
        self.running = None
        self.history = OrderedDict()
        self.serial = 0

    def notify(self):
        self.serial += 1
        self.changed.notify_all()

    def disconnect(self, viewer):
        with self.changed:
            if self.viewer != viewer:
                return
            self.viewer = self.beamline = self.results = None
            for entry in self.history.values():
                if entry['status'] in ('queued', 'running'):
                    entry.update(status='error', error='Viewer disconnected')
            self.pending.clear()
            self.running = None
            self.notify()

    def submit(self, command):
        with self.changed:
            if self.beamline is None:
                return 503, {'error': 'Open WebGlow in a WebGPU browser first'}
            if len(self.pending) >= 32:
                return 429, {'error': 'Command queue full'}
            key = secrets.token_hex(8)
            entry = dict(id=key, status='queued')
            self.history[key] = entry
            while len(self.history) > 64:
                self.history.popitem(last=False)
            self.pending.append(dict(id=key, message=command,
                                     scene=self.beamline['scene']))
            self.notify()
            return 202, entry.copy()

    def update(self, data):
        with self.changed:
            if not self.viewer or data.get('viewer') != self.viewer:
                return 409, {'error': 'Viewer disconnected'}
            if data.get('disconnect'):
                self.disconnect(self.viewer)
                return 200, {'ok': True}
            state = data.get('beamline')
            if not isinstance(state, dict) or not isinstance(state.get('scene'), str):
                return 400, {'error': 'Invalid viewer state'}
            reply = data.get('reply')
            if reply is not None:
                if (not self.running or not isinstance(reply, dict) or
                        reply.get('id') != self.running):
                    return 409, {'error': 'Unexpected command ID'}
                entry = self.history[self.running]
                if 'error' in reply:
                    entry.update(status='error', error=reply['error'])
                else:
                    entry.update(status='complete', result=reply.get('result'))
                self.running = None
            self.beamline = state
            self.results = data.get('results')
            self.notify()
            return 200, {'ok': True}

    def result(self, key, wait):
        with self.changed:
            entry = self.history.get(key)
            if entry is None:
                return 404, {'error': 'Unknown or expired command ID'}
            done = self.changed.wait_for(
                lambda: entry['status'] in ('complete', 'error'), timeout=wait)
            return (200 if done else 202), entry.copy()


class GlowServer(ThreadingHTTPServer):
    def __init__(self, directory, port=8767, *, api=True):
        self.directory = Path(directory)
        self.bridge = CommandQueue() if api else None
        super().__init__(('127.0.0.1', port), Handler)


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map,
                      '.js': 'text/javascript', '.wgsl': 'text/plain'}

    def __init__(self, request, address, server):
        super().__init__(request, address, server, directory=str(server.directory))

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def log_request(self, code='-', size='-'):
        if not self.path.startswith('/api/'):
            super().log_request(code, size)

    def send_head(self):
        # A static export (Pages, Read the Docs) never probes a local server.
        if self.server.bridge and urlsplit(self.path).path in ('/', '/index.html'):
            html = (self.server.directory / 'index.html').read_bytes()
            html = html.replace(b'<head>', b'<head><meta name="webglow-api" content="/api/">', 1)
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Length', str(len(html)))
            self.end_headers()
            return BytesIO(html)
        return super().send_head()

    def respond(self, status, data):
        body = encode(data)
        self.send_response(status)
        self.send_header('Content-Type', 'application/json')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def allowed(self):
        if self.server.bridge is None:
            self.respond(404, {'error': 'API disabled'})
            return False
        port = self.server.server_port
        host = self.headers.get('Host')
        origin = self.headers.get('Origin')
        if (host not in (f'localhost:{port}', f'127.0.0.1:{port}') or
                origin not in (None, 'http://' + host) or
                self.headers.get('Sec-Fetch-Site') not in (None, 'same-origin', 'none')):
            self.respond(403, {'error': 'Only same-origin loopback clients are accepted'})
            return False
        return True

    def do_POST(self):
        if not self.allowed():
            return
        path = urlsplit(self.path).path
        if path not in ('/api/commands', '/api/viewer'):
            return self.respond(404, {'error': 'Unknown endpoint'})
        if self.headers.get_content_type() != 'application/json':
            return self.respond(415, {'error': 'Expected application/json'})
        try:
            length = int(self.headers.get('Content-Length', 0))
            if not 0 < length <= (65536 if path == '/api/commands' else 4*1024**2):
                return self.respond(413, {'error': 'Invalid message length'})
            data = json.loads(self.rfile.read(length))
            if not isinstance(data, dict):
                raise ValueError
            encode(data)  # reject non-finite numbers, including overflowing exponents
        except (ValueError, RecursionError):
            return self.respond(400, {'error': 'Expected a JSON object with finite values'})
        bridge = self.server.bridge
        if path == '/api/viewer':
            return self.respond(*bridge.update(data))
        if not isinstance(data.get('command'), str) or not isinstance(data.get('kwargs', {}), dict):
            return self.respond(400, {'error': 'Expected command and optional kwargs object'})
        self.respond(*bridge.submit(data))

    def do_GET(self):
        url = urlsplit(self.path)
        if not url.path.startswith('/api/'):
            return super().do_GET()
        if not self.allowed():
            return
        bridge = self.server.bridge
        if url.path in ('/api/events', '/api/stream'):
            return self.stream(bridge, url.path == '/api/stream')
        if url.path == '/api/beamline':
            data = bridge.beamline
        elif url.path == '/api/results':
            query = parse_qs(url.query, keep_blank_values=True)
            if 'id' in query:
                try:
                    wait = float(query.get('wait', [0])[0])
                    if not 0 <= wait <= 30:
                        raise ValueError
                except ValueError:
                    return self.respond(400, {'error': 'wait must be 0 to 30 seconds'})
                return self.respond(*bridge.result(query['id'][0], wait))
            data = bridge.results
        else:
            return self.respond(404, {'error': 'Unknown endpoint'})
        if data is None:
            return self.respond(503, {'error': 'No current browser data'})
        self.respond(200, data)

    def stream(self, bridge, controller):
        # Separate the private delivery stream from public progress subscribers.
        self.send_response(200)
        self.send_header('Content-Type', 'text/event-stream')
        self.end_headers()

        def send(event, data):
            self.wfile.write(b'event: ' + event + b'\ndata: ' + encode(data) + b'\n\n')

        viewer = None
        try:
            if controller:
                with bridge.changed:
                    if bridge.viewer:
                        send(b'occupied', {})
                        return
                    bridge.viewer = viewer = secrets.token_hex(16)
                send(b'connected', {'viewer': viewer})
            serial = -1
            while True:
                with bridge.changed:
                    changed = bridge.changed.wait_for(lambda: serial != bridge.serial, timeout=2)
                    serial = bridge.serial
                    event = None
                    if controller:
                        if viewer != bridge.viewer:
                            return
                        if bridge.pending and not bridge.running:
                            payload = bridge.pending.popleft()
                            bridge.running = payload['id']
                            bridge.history[bridge.running]['status'] = 'running'
                            event = b'command'
                    elif changed:
                        latest = next(reversed(bridge.history.values()), {})
                        payload = dict(beamline=bridge.beamline, results=bridge.results,
                                       last={k: latest.get(k) for k in ('id', 'status')})
                        event = b'update'
                if event:
                    send(event, payload)
                elif not changed:
                    self.wfile.write(b': heartbeat\n\n')
        except OSError:
            pass
        finally:
            if viewer:
                bridge.disconnect(viewer)
