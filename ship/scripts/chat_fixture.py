"""Loopback-only, gated SSE response for inspecting a reply before completion."""

from http.server import BaseHTTPRequestHandler, HTTPServer
from threading import Thread, Event
import json

from pathlib import Path

POEM = Path(__file__).with_name("chat-reply.md").read_text()


class ChatServer(HTTPServer):
    def __init__(self, home):
        super().__init__(("127.0.0.1", 0), ChatHandler)
        self.home = home
        self.partial = Event()
        self.resume = Event()
        self.rendered = Event()
        self.finish = Event()
        self.complete = Event()
        self.thread = Thread(target=self.handle_request, daemon=True)
        self.thread.start()

    def close(self):
        self.resume.set()
        self.finish.set()
        self.server_close()


class ChatHandler(BaseHTTPRequestHandler):
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        home = self.server.home
        (home / "message.json").write_text(json.dumps(body))
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()

        def emit(kind, **fields):
            data = json.dumps({"type": kind, **fields}, ensure_ascii=False)
            self.wfile.write(f"event: {kind}\r\ndata: {data}\r\n\r\n".encode())
            self.wfile.flush()

        split = POEM.index("The sun")
        emit("text_delta", delta=POEM[: split - 5])
        emit("text_delta", delta=POEM[split - 5 : split])
        self.server.partial.set()
        if not self.server.resume.wait(15):
            return
        for i in range(split, len(POEM), 17):
            emit("text_delta", delta=POEM[i : i + 17])

        self.server.rendered.set()
        if not self.server.finish.wait(15):
            return
        history = json.loads(Path(__file__).with_name("organization.json").read_text())[
            "/chat/conversations/example"
        ]
        history["messages"].extend(
            [
                {
                    "id": "4",
                    "role": "user",
                    "content": [{"type": "text", "text": body["text"]}],
                },
                {
                    "id": "5",
                    "role": "assistant",
                    "content": [{"type": "text", "text": POEM}],
                },
            ]
        )
        (home / "chat-history.json").write_text(json.dumps(history, ensure_ascii=False))
        emit("turn_end", hasPending=False)
        self.server.complete.set()
