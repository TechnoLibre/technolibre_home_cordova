"""Client of the bench's web call peer: the real Odoo 18 web client in a headless Chromium.

The ERPLibre mobile test bench runs the peer and writes its loopback URL
and control token into uiautomator.env (UIA_CALLPEER_URL,
UIA_CALLPEER_TOKEN). One peer server holds several named peers (``a``,
``b``…), each its own Chromium and cookies, so two peers log in as two
users. No code of the bench is imported: the two repositories speak
over HTTP only.

The protocol:

- ``GET /health`` answers 200 without the token;
- ``POST /peer/<name>/<command>`` with ``Authorization: Bearer <token>``
  and the command's arguments as a JSON object answers a JSON object:
  200 the command's result, 400 arguments the peer refuses, 401 a wrong
  token, 404 an unknown command, 502 the page or the browser failed
  (the answer's ``error`` holds its text).

Commands and their results, as the peer's page computes them:
``login {user}`` (the peer knows the bench users' passwords) →
``{user, uid}``; ``open {channel_id}`` → ``{channelId}``; ``call
{channel_id, kind}`` (starts or joins the channel's call) → ``{channelId,
selfSessionId}``; ``accept`` / ``decline`` (the first ringing call) →
``{channelId}``; ``hangup`` → ``{left}``; ``mute`` → ``{isMute}``;
``state`` → ``{channelId, selfSessionId, sessionIds, ringing}``;
``stats`` → ``{connections: [{id, iceConnectionState, connectionState,
packetsReceived, totalAudioEnergy, audioLevel, packetsLost,
packetsSent}]}``.

CallPeerError carries the HTTP status (None when the peer cannot be
reached) and the peer's error text, never the token. The URL must be
plain http on a loopback address: the token never leaves the PC, no
proxy is consulted, and no redirect is followed (urllib would resend
the Authorization header to the Location): a 3xx is a CallPeerError.
"""

from __future__ import annotations

import ipaddress
import json
import re
import urllib.error
import urllib.request
from urllib.parse import urlsplit

from .lang import tr

KINDS = ("voice", "video")
_NAME = re.compile(r"[a-z][a-z0-9_]{0,15}")
_LOOPBACK_NAMES = ("localhost",)
MAX_ANSWER = 4 * 1024 * 1024  # an answer larger than this is refused, not buffered


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Follows no redirect: urllib then raises the 3xx as an HTTPError."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class CallPeerError(RuntimeError):
    """A command the peer did not carry out. status is the HTTP status, None when the peer was not reached."""

    def __init__(self, message: str, status: int | None = None):
        super().__init__(message)
        self.status = status


def _loopback(host: str) -> bool:
    if host in _LOOPBACK_NAMES:
        return True
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def _channel_id(value) -> int:
    if type(value) is not int or value <= 0:
        raise ValueError(
            tr(
                f"channel_id doit être un entier positif : {value!r}",
                f"channel_id must be a positive integer: {value!r}",
            )
        )
    return value


class CallPeer:
    """One named peer of the bench's peer server at url (``http://127.0.0.1:<port>``).

    timeout is per command, in seconds: a call waits for the microphone,
    the RPC and the negotiation in the peer's page. opener exists for the
    tests (any object with ``open(request, timeout=…)``).
    """

    def __init__(self, url: str, token: str, name: str, *, timeout: float = 90.0, opener=None):
        parts = urlsplit(url.strip())
        if parts.scheme != "http" or not parts.hostname or not _loopback(parts.hostname):
            raise ValueError(
                tr(
                    f"le pair web doit être en http sur la boucle locale : {url!r}",
                    f"the web peer must be plain http on loopback: {url!r}",
                )
            )
        if not _NAME.fullmatch(name or ""):
            raise ValueError(tr(f"nom de pair invalide : {name!r}", f"invalid peer name: {name!r}"))
        if not token:
            raise ValueError(tr("jeton du pair web vide", "empty web peer token"))
        self.url = f"http://{parts.netloc}"
        self.name = name
        self._token = token
        self.timeout = timeout
        self._opener = opener or urllib.request.build_opener(urllib.request.ProxyHandler({}), _NoRedirect())

    def __repr__(self) -> str:
        return f"CallPeer({self.url!r}, name={self.name!r})"

    # ── transport ─────────────────────────────────────────────────────────

    def _read(self, request: urllib.request.Request, what: str) -> object:
        try:
            with self._opener.open(request, timeout=self.timeout) as response:
                raw = response.read(MAX_ANSWER + 1)
        except urllib.error.HTTPError as exc:
            detail = ""
            try:
                body = json.loads(exc.read(MAX_ANSWER).decode("utf-8"))
                if isinstance(body, dict) and isinstance(body.get("error"), str):
                    detail = f" : {body['error']}"
            except (OSError, ValueError, UnicodeDecodeError):
                pass
            raise CallPeerError(f"{what} HTTP {exc.code}{detail}", exc.code) from None
        except (urllib.error.URLError, OSError) as exc:
            reason = getattr(exc, "reason", exc)
            raise CallPeerError(
                tr(
                    f"{what} : pair web injoignable ({reason.__class__.__name__})",
                    f"{what}: web peer unreachable ({reason.__class__.__name__})",
                )
            ) from None
        if len(raw) > MAX_ANSWER:
            raise CallPeerError(tr(f"{what} : réponse trop longue", f"{what}: answer too long"), 200)
        try:
            return json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            raise CallPeerError(tr(f"{what} : réponse non JSON", f"{what}: not JSON"), 200) from None

    def command(self, command: str, args: dict | None = None) -> dict:
        """POSTs command with args to this peer; its JSON object, else CallPeerError."""
        what = f"{self.name}/{command}"
        body = json.dumps(args or {}).encode("utf-8")
        request = urllib.request.Request(
            f"{self.url}/peer/{self.name}/{command}",
            data=body,
            headers={"Content-Type": "application/json", "Authorization": f"Bearer {self._token}"},
            method="POST",
        )
        answer = self._read(request, what)
        if not isinstance(answer, dict):
            raise CallPeerError(tr(f"{what} : réponse inattendue", f"{what}: unexpected answer"), 200)
        return answer

    def health(self) -> bool:
        """Whether the peer server answers 200 on /health (no token sent)."""
        try:
            self._read(urllib.request.Request(f"{self.url}/health", method="GET"), "health")
        except CallPeerError:
            return False
        return True

    # ── commands ──────────────────────────────────────────────────────────

    def login(self, user: str) -> dict:
        """Logs the peer in as the bench user user (its password is the peer's), then opens Discuss."""
        if not isinstance(user, str) or not user:
            raise ValueError(tr("utilisateur vide", "empty user"))
        return self.command("login", {"user": user})

    def open(self, channel_id: int) -> dict:
        """Opens the discuss.channel channel_id in the peer's Discuss."""
        return self.command("open", {"channel_id": _channel_id(channel_id)})

    def call(self, channel_id: int, kind: str = "voice") -> dict:
        """Starts the call of channel_id, or joins the one running there."""
        if kind not in KINDS:
            raise ValueError(tr(f"kind doit être voice ou video : {kind!r}", f"kind must be voice or video: {kind!r}"))
        return self.command("call", {"channel_id": _channel_id(channel_id), "kind": kind})

    def accept(self) -> dict:
        """Answers the first ringing call; 502 when none rings."""
        return self.command("accept")

    def decline(self) -> dict:
        """Declines the first ringing call; 502 when none rings."""
        return self.command("decline")

    def hangup(self) -> dict:
        """Leaves the call the peer is in; ``{left: null}`` when it is in none."""
        return self.command("hangup")

    def mute(self) -> dict:
        """Toggles the peer's microphone; 502 outside a call."""
        return self.command("mute")

    def state(self) -> dict:
        """The peer's call: ``{channelId, selfSessionId, sessionIds, ringing}``."""
        return self.command("state")

    def stats(self) -> list[dict]:
        """One row per open RTCPeerConnection of the peer's page (see the module comment)."""
        answer = self.command("stats")
        connections = answer.get("connections")
        if not isinstance(connections, list) or not all(isinstance(c, dict) for c in connections):
            raise CallPeerError(
                tr(f"{self.name}/stats : réponse inattendue", f"{self.name}/stats: unexpected answer"), 200
            )
        return connections
