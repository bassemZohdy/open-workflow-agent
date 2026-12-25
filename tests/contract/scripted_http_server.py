"""A local HTTP server that gives scripted answers and records what it was asked."""

import base64
import json
import os
import re
import shutil
import ssl
import subprocess
import threading
import time
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from open_workflow_agent.protocols import HttpClient, ProtocolServices

RECORDED_HEADERS = (
    *("accept", "authorization", "content-type", "cookie", "x-one", "x-sent"),
    *("mcp-protocol-version", "mcp-method", "mcp-name", "a2a-version"),
)


# The ``messageId`` that an A2A call makes from the key of the operation.
MADE_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")


def shown(request):
    return {key: request[key] for key in ("method", "target", "headers", "body")}


def with_port(value, port):
    return re.sub(r"(127\.0\.0\.1|localhost):0\b", rf"\g<1>:{port}", json.dumps(value))


@contextmanager
def scripted_http_server(answers, certificate=None):
    """Yields the port and the recorded requests. The last answer is used again.

    An answer with ``echo`` returns the request that it answers, and one with ``json`` that value.
    Port 0 in ``json`` stands for the port of the server. In ``json`` and ``body``, "@id" stands for
    the ``id`` of the request and "@request" for the request as recorded. The record has "@id" where
    the ``id`` is the key of the operation, and "@messageId" where a call has made one from it.
    """
    requests = []
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def handle_any(self):
            size = int(self.headers.get("content-length", 0))
            body = self.rfile.read(size).decode("utf-8")
            with lock:
                answer = answers[min(len(requests), len(answers) - 1)]
                request = {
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
                identity = None
                if isinstance(request["body"], dict) and "id" in request["body"]:
                    identity = request["body"]["id"]
                    if identity == request["operation"]:
                        request["body"]["id"] = "@id"
                    message = (request["body"].get("params") or {}).get("message") or {}
                    if MADE_ID.fullmatch(str(message.get("messageId"))):
                        message["messageId"] = "@messageId"
                requests.append(request)

            def filled(text):
                text = text.replace('"@id"', json.dumps(identity))
                return text.replace('"@request"', json.dumps(shown(request))).encode("utf-8")

            time.sleep(answer.get("delayMs", 0) / 1000)
            content = (
                base64.b64decode(answer["base64"])
                if "base64" in answer
                else json.dumps(shown(request)).encode("utf-8")
                if answer.get("echo")
                else filled(with_port(answer["json"], self.server.server_address[1]))
                if "json" in answer
                else filled(answer["body"])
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
    if certificate is not None:
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(*certificate)
        server.socket = context.wrap_socket(server.socket, server_side=True)
    thread = threading.Thread(target=server.serve_forever, args=(0.01,), daemon=True)
    thread.start()
    try:
        yield server.server_address[1], requests
    finally:
        server.shutdown()
        server.server_close()
        thread.join()


def self_signed(directory):
    """The files of a new certificate for ``localhost`` and of its key."""
    openssl = shutil.which("openssl")
    if openssl is None:
        openssl = (
            Path(os.environ.get("ProgramFiles", "C:/Program Files")) / "Git/usr/bin/openssl.exe"
        )
    certificate, key = Path(directory) / "localhost.pem", Path(directory) / "localhost.key"
    subprocess.run(
        [
            *(str(openssl), "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1"),
            *("-keyout", str(key), "-out", str(certificate), "-subj", "/CN=localhost"),
            *("-addext", "subjectAltName=DNS:localhost"),
        ],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=30,
        check=True,
    )
    return str(certificate), str(key)


@contextmanager
def http_case(case, services, directory):
    """Runs the ``server`` of a case, if it has one, and yields the case and the recorded requests.

    Port 0 in the case stands for the port of the server. ``http`` holds the limits of the client,
    and with ``trusted`` the server uses TLS and the client trusts its certificate or not.
    """
    if "server" not in case:
        yield case, []
        return
    limits = case.get("http", {})
    certificate = self_signed(directory) if "trusted" in limits else None
    services.protocols = ProtocolServices(
        HttpClient(
            allowed_hosts={"127.0.0.1", "localhost"},
            timeout=limits.get("timeoutMs", 30_000) / 1000,
            max_response_bytes=limits.get("maxResponseBytes", 1_048_576),
            ca_bundle=certificate[0] if limits.get("trusted") else None,
        )
    )
    with scripted_http_server(case["server"], certificate) as (port, requests):
        yield json.loads(with_port(case, port)), requests
