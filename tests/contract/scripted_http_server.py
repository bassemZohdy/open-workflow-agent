"""A local HTTP server that gives scripted answers and records what it was asked."""

import base64
import json
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

RECORDED_HEADERS = ("accept", "authorization", "content-type", "x-one", "x-sent")


@contextmanager
def scripted_http_server(answers):
    """Yields the port and the recorded requests. The last answer is used again."""
    requests = []
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def handle_any(self):
            size = int(self.headers.get("content-length", 0))
            body = self.rfile.read(size).decode("utf-8")
            with lock:
                answer = answers[min(len(requests), len(answers) - 1)]
                requests.append(
                    {
                        "method": self.command,
                        "target": self.path,
                        "headers": {
                            name: self.headers[name]
                            for name in RECORDED_HEADERS
                            if name in self.headers
                        },
                        "operation": self.headers.get("idempotency-key"),
                        "sameOperation": self.headers.get("x-owa-operation-id")
                        == self.headers.get("idempotency-key"),
                        "body": json.loads(body) if body else None,
                    }
                )
            time.sleep(answer.get("delayMs", 0) / 1000)
            content = (
                base64.b64decode(answer["base64"])
                if "base64" in answer
                else answer["body"].encode("utf-8")
            )
            status = answer.get("status", 200)
            self.send_response(status)
            for name, value in answer.get("headers", {}).items():
                self.send_header(name, value)
            if status != 204:
                self.send_header("content-length", str(len(content)))
            self.end_headers()
            self.wfile.write(content)

        def __getattr__(self, name):
            if name.startswith("do_"):
                return self.handle_any
            raise AttributeError(name)

        def log_message(self, *_):
            pass

    class Server(ThreadingHTTPServer):
        def handle_error(self, request, client_address):
            """A client may stop waiting for its answer."""

    server = Server(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True)
    thread.start()
    try:
        yield server.server_address[1], requests
    finally:
        server.shutdown()
        server.server_close()
        thread.join()
