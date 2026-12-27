"""Offline tests of the web call peer's client: no phone, no adb, no browser.

The peer's control server is a fake served on 127.0.0.1 by the test
itself; its token and answers are invented.
"""

from __future__ import annotations

import http.server
import json
import os
import sys
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
# The messages these tests read are the French ones, whatever UIA_LANG the shell exports.
os.environ["UIA_LANG"] = "fr"

from uia.callpeer import CallPeer, CallPeerError  # noqa: E402

TOKEN = "tok-0123456789abcdef"


class FakePeerServer:
    """A control server on 127.0.0.1:0 that records each request and answers what the test set."""

    def __init__(self):
        self.requests: list[dict] = []
        self.answer: tuple[int, object] = (200, {})
        self.location = ""  # sent as Location when set
        recorded = self.requests
        server = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, fmt, *args):
                pass

            def _reply(self):
                status, body = server.answer
                data = json.dumps(body).encode()
                self.send_response(status)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                if server.location:
                    self.send_header("Location", server.location)
                self.end_headers()
                self.wfile.write(data)

            def do_GET(self):
                recorded.append({"method": "GET", "path": self.path, "auth": self.headers.get("Authorization")})
                self._reply()

            def do_POST(self):
                length = int(self.headers.get("Content-Length") or 0)
                raw = self.rfile.read(length) if length else b""
                recorded.append(
                    {
                        "method": "POST",
                        "path": self.path,
                        "auth": self.headers.get("Authorization"),
                        "type": self.headers.get("Content-Type"),
                        "body": json.loads(raw) if raw else None,
                    }
                )
                self._reply()

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.httpd.server_address[1]}"
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class CallPeerTest(unittest.TestCase):
    def setUp(self):
        self.server = FakePeerServer()
        self.addCleanup(self.server.close)
        self.peer = CallPeer(self.server.url, TOKEN, "a", timeout=5)

    def test_bearer_sent_and_json_round_trip(self):
        self.server.answer = (200, {"channelId": 42, "selfSessionId": 7})
        self.assertEqual(self.peer.call(42), {"channelId": 42, "selfSessionId": 7})
        (req,) = self.server.requests
        self.assertEqual(req["method"], "POST")
        self.assertEqual(req["path"], "/peer/a/call")
        self.assertEqual(req["auth"], f"Bearer {TOKEN}")
        self.assertEqual(req["type"], "application/json")
        self.assertEqual(req["body"], {"channel_id": 42, "kind": "voice"})

    def test_each_command_posts_its_arguments(self):
        self.server.answer = (200, {"ok": True})
        self.peer.login("bench_peer")
        self.peer.open(5)
        self.peer.call(5, kind="video")
        self.peer.accept()
        self.peer.decline()
        self.peer.hangup()
        self.peer.mute()
        self.assertEqual(
            [(r["path"], r["body"]) for r in self.server.requests],
            [
                ("/peer/a/login", {"user": "bench_peer"}),
                ("/peer/a/open", {"channel_id": 5}),
                ("/peer/a/call", {"channel_id": 5, "kind": "video"}),
                ("/peer/a/accept", {}),
                ("/peer/a/decline", {}),
                ("/peer/a/hangup", {}),
                ("/peer/a/mute", {}),
            ],
        )

    def test_state_and_stats(self):
        state = {"channelId": 5, "selfSessionId": 11, "sessionIds": [11, 12], "ringing": []}
        self.server.answer = (200, state)
        self.assertEqual(self.peer.state(), state)
        connections = [{"id": 1, "iceConnectionState": "connected", "packetsReceived": 900, "totalAudioEnergy": 1.5}]
        self.server.answer = (200, {"connections": connections})
        self.assertEqual(self.peer.stats(), connections)
        self.server.answer = (200, {"connections": "nope"})
        with self.assertRaises(CallPeerError):
            self.peer.stats()

    def test_401_is_a_call_peer_error_without_the_token(self):
        self.server.answer = (401, {"error": "unauthorized"})
        with self.assertRaises(CallPeerError) as caught:
            self.peer.state()
        self.assertEqual(caught.exception.status, 401)
        self.assertNotIn(TOKEN, str(caught.exception))
        self.assertNotIn(TOKEN, repr(caught.exception))
        self.assertIn("401", str(caught.exception))

    def test_a_redirect_is_refused_and_the_token_stays(self):
        other = FakePeerServer()
        self.addCleanup(other.close)
        other.answer = (200, {"left": None})
        for code in (301, 302, 303, 307, 308):
            self.server.answer = (code, {})
            self.server.location = f"{other.url}/elsewhere"
            with self.assertRaises(CallPeerError, msg=code) as caught:
                self.peer.hangup()
            self.assertEqual(caught.exception.status, code)
        self.assertFalse(self.peer.health())
        self.assertEqual(other.requests, [])

    def test_502_carries_the_page_text(self):
        self.server.answer = (502, {"error": "no ringing call"})
        with self.assertRaises(CallPeerError) as caught:
            self.peer.accept()
        self.assertEqual(caught.exception.status, 502)
        self.assertIn("no ringing call", str(caught.exception))

    def test_non_json_answer(self):
        self.server.answer = (200, ["not", "an", "object"])
        with self.assertRaises(CallPeerError):
            self.peer.state()

    def test_health(self):
        self.server.answer = (200, {"ok": True})
        self.assertTrue(self.peer.health())
        self.assertEqual(self.server.requests[-1], {"method": "GET", "path": "/health", "auth": None})
        self.server.answer = (500, {"ok": False})
        self.assertFalse(self.peer.health())

    def test_unreachable_has_no_status(self):
        url = self.server.url
        self.server.close()
        self.addCleanup(lambda: None)
        peer = CallPeer(url, TOKEN, "a", timeout=2)
        with self.assertRaises(CallPeerError) as caught:
            peer.state()
        self.assertIsNone(caught.exception.status)
        self.assertFalse(peer.health())
        # The server is closed twice otherwise.
        self.server.close = lambda: None

    def test_repr_hides_the_token(self):
        self.assertNotIn(TOKEN, repr(self.peer))
        self.assertIn("a", repr(self.peer))


class CallPeerRefusesTest(unittest.TestCase):
    def test_only_loopback_http(self):
        for url in ("http://192.0.2.10:8080", "http://example.com:8080", "https://127.0.0.1:8080", "ftp://127.0.0.1"):
            with self.assertRaises(ValueError, msg=url):
                CallPeer(url, TOKEN, "a")
        for url in ("http://127.0.0.1:8080", "http://localhost:8080/", "http://[::1]:8080"):
            CallPeer(url, TOKEN, "a")

    def test_name_token_and_arguments(self):
        for name in ("", "A", "1a", "a/b", "a" * 17):
            with self.assertRaises(ValueError, msg=name):
                CallPeer("http://127.0.0.1:1", TOKEN, name)
        with self.assertRaises(ValueError):
            CallPeer("http://127.0.0.1:1", "", "a")
        peer = CallPeer("http://127.0.0.1:1", TOKEN, "a")
        for bad in (0, -3, "5", True, 2.0):
            with self.assertRaises(ValueError, msg=repr(bad)):
                peer.open(bad)
        with self.assertRaises(ValueError):
            peer.call(5, kind="screen")
        with self.assertRaises(ValueError):
            peer.login("")


if __name__ == "__main__":
    unittest.main()
