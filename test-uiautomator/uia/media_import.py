"""The media import as adb sees it: the forged share intent, and the drop page reached from the PC.

``MainActivity`` is exported (the launcher starts it), so ``am start``
reaches it with any action. The share entry forwards a share to it under
SHARE_ACTION with the process nonce of the app; an intent carrying that
action without the nonce is ignored by the import plugin, so the forged
intent of forged_share_cmd must open no import screen
(``#media-import-screen``; ``#media-import`` is the albums page's button)
and crash nothing. Whether ``am start`` delivered it is read from its
stdout and stderr merged (MERGE_STDERR, start_refusal).

The drop screen (``src/components/media/drop/``, Media › Par serveur web
interne, ``#media-drop`` on the albums page) holds the import
target chooser (``#media-target``: a radio per writable root named by
the root's folder, then the select ``#media-target-album`` whose last
option is « Nouvel album », which shows ``#media-target-new-name``), then
« Ouvrir la page de dépôt » (``#media-drop-open``). Once the page is
open it shows the address (``#media-drop-url``), the code in two groups
of three (``#media-drop-code``), the certificate fingerprint in 4 lines
of 8 groups (``#media-drop-fingerprint``, one child per line in a
uiautomator dump, one text in a DOM read) and « Arrêter »
(``#media-drop-stop``); once closed, ``#media-drop-stopped`` says why.

From the PC the page is reached by open_pinned: the certificate is
self-signed, so a CA check cannot pass; the pin on the SHA-256 of the
exact certificate the phone shows replaces it, checked before any byte
of a request leaves. The server answers one request per connection
(``Connection: close``): login and put each take a fresh connection.

The pure functions (forged_share_cmd, start_refusal, drop_details,
host_of, fingerprint_of, wrong_codes) take data or a dump and return data;
open_pinned, page_closed, login and put talk to the page over the
network; none of them drives the phone.
"""

from __future__ import annotations

import hashlib
import http.client
import json
import re
import ssl
import time
import urllib.parse

from .device import PACKAGE
from .nodes import Node, find_all
from .options import descendants

# ── Ids and labels (src/i18n/fr.ts, src/components/media/) ───────────────

SHARE_ACTION = "ca.erplibre.home.action.MEDIA_SHARE"  # ShareStreams.ACTION_MEDIA_SHARE
MAIN_ACTIVITY = f"{PACKAGE}/.MainActivity"
IMPORT_SCREEN_ID = "media-import-screen"  # the import screen's root, where a share lands

DROP_ID = "media-drop"  # « Par serveur web interne » on the albums page, shown with a writable root
DROP_LABEL = "Par serveur web interne"  # media.drop.title
DROP_SCREEN_ID = "media-drop-screen"
OPEN_ID = "media-drop-open"
URL_ID = "media-drop-url"
CODE_ID = "media-drop-code"
FINGERPRINT_ID = "media-drop-fingerprint"
STOP_ID = "media-drop-stop"
STOPPED_ID = "media-drop-stopped"
REMOVED_ID = "media-drop-removed"  # a -PnoMediaDrop build
NO_TARGET_ID = "media-drop-no-target"  # no writable root
NOT_WIFI_ID = "media-drop-not-wifi"
ERROR_ID = "media-drop-error"
VPN_ID = "media-drop-vpn"  # the warning a VPN brings; the page opens all the same
TOO_MANY_CODES = "Trop de codes erronés"  # media.drop.stopped.too_many_codes, its first words

TARGET_ID = "media-target"
ALBUM_SELECT_ID = "media-target-album"
NEW_NAME_ID = "media-target-new-name"
NEW_ALBUM = "Nouvel album"  # media.target.new, the select's last option
#: The rows of the native list a <select> opens.
SELECT_ROW_ID = "android:id/text1"

#: Appended to an ``adb shell`` command: adb's shell protocol returns stderr
#: apart and Device.shell keeps stdout only, while adb joins the arguments
#: into one command line, so the phone's shell reads this one as the
#: redirection of stderr into stdout.
MERGE_STDERR = "2>&1"

_URL = re.compile(r"https://(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})/")
_HEX = re.compile(r"[^0-9A-F]")
#: A line of ``am start`` that says the intent was not delivered.
_REFUSAL = re.compile(r"^(Error\b|Exception occurred\b|.*Exception\b|.*Permission Denial\b)")
#: The line naming the exception itself, such as ``java.lang.SecurityException: …``.
_EXCEPTION_LINE = re.compile(r"^(Caused by: )?[\w.$]*Exception:")


class FingerprintMismatch(ssl.SSLError):
    """The certificate served is not the one whose fingerprint the phone shows."""


# ── Pure helpers ─────────────────────────────────────────────────────────


def forged_share_cmd(uri: str, grant: bool = True) -> list[str]:
    """The ``am start`` of MainActivity with SHARE_ACTION and uri as data: no nonce, no extra.

    grant adds ``--grant-read-uri-permission``, so the forged intent
    carries a read grant on uri as a real share would; a shell that may not
    grant uri makes startActivity throw a SecurityException, printed on
    stderr, and the intent is then sent without it.
    """
    cmd = ["am", "start", "-n", MAIN_ACTIVITY, "-a", SHARE_ACTION, "-d", uri]
    return [*cmd, "--grant-read-uri-permission"] if grant else cmd


def start_refusal(output: str) -> str | None:
    """Why ``am start``, its stdout and stderr merged, did not deliver the intent; None when it did.

    A delivered intent prints ``Starting: Intent {…}`` on stdout. Without
    ``-W``, am prints its ``Error…`` lines on stderr, and an exception
    that startActivity throws reaches the shell command handler, which
    prints « Exception occurred while executing 'start': » and the stack
    trace on stderr, after the ``Starting:`` line. The reason is the
    exception's own line (``java.lang.SecurityException: …``) when one
    shows, else the first error line; an output with neither an error line
    nor ``Starting:`` gives its first line, "" when empty.
    """
    lines = [line.strip() for line in output.splitlines() if line.strip()]
    errors = [line for line in lines if _REFUSAL.match(line)]
    if errors:
        return next((line for line in errors if _EXCEPTION_LINE.match(line)), errors[0])
    if not any(line.startswith("Starting:") for line in lines):
        return lines[0] if lines else ""
    return None


def _text_under(nodes: list[Node], node: Node) -> str:
    """The node's own text, else the texts of the nodes under it joined, the label of its parts."""
    if node.text:
        return node.text
    return " ".join(n.text for n in descendants(nodes, node) if n.text)


def drop_details(nodes: list[Node]) -> dict | None:
    """The open page's ``url``, ``code`` (6 digits) and ``fingerprint`` (32 groups, colon-separated); None otherwise.

    The fingerprint is read as its 64 hex digits whatever separates the
    lines (a dump may join them with nothing): the groups are rebuilt from
    the digits. None when a node is missing or a part is not of its shape.
    """
    found = {}
    for key, rid in (("url", URL_ID), ("code", CODE_ID), ("fingerprint", FINGERPRINT_ID)):
        hits = find_all(nodes, resource_id=rid)
        if not hits:
            return None
        found[key] = _text_under(nodes, hits[0])
    if _URL.fullmatch(found["url"]) is None:
        return None
    code = "".join(ch for ch in found["code"] if ch.isdigit())
    digits = _HEX.sub("", found["fingerprint"])
    if len(code) != 6 or len(digits) != 64:
        return None
    fingerprint = ":".join(digits[i : i + 2] for i in range(0, 64, 2))
    return {"url": found["url"], "code": code, "fingerprint": fingerprint}


def host_of(url: str) -> str:
    """The ``<ip>:<port>`` of url, which the page requires as the Host header."""
    return urllib.parse.urlsplit(url).netloc


def fingerprint_of(der: bytes) -> str:
    """SHA-256 of der in upper-case hex, ``:`` between bytes: the form the phone and the browsers show."""
    return ":".join(f"{b:02X}" for b in hashlib.sha256(der).digest())


def wrong_codes(shown: str) -> list[str]:
    """Five codes of six repeated digits (``000000``, ``111111``…), never shown: what depot_codes tries."""
    return [str(n) * 6 for n in range(10) if str(n) * 6 != shown][:5]


# ── Network ──────────────────────────────────────────────────────────────


def open_pinned(url: str, fingerprint: str, timeout: float = 5.0) -> http.client.HTTPSConnection:
    """A TLS connection to url whose certificate's fingerprint_of is fingerprint; raises FingerprintMismatch otherwise.

    The handshake runs without a CA or host name check (a self-signed
    certificate passes neither); the pin replaces both and is checked
    right after the handshake, before any request: on a mismatch the
    socket is closed and ``ssl.SSLError("fingerprint")`` (FingerprintMismatch)
    raised. Used only by this check against the drop page. A connection
    that fails or times out raises its OSError.
    """
    parts = urllib.parse.urlsplit(url)
    if parts.scheme != "https" or parts.hostname is None or parts.port is None:
        raise ValueError(url)
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    conn = http.client.HTTPSConnection(parts.hostname, parts.port, timeout=timeout, context=context)
    conn.connect()
    der = conn.sock.getpeercert(binary_form=True) if conn.sock is not None else None
    if der is None or fingerprint_of(der) != fingerprint:
        conn.close()
        raise FingerprintMismatch("fingerprint")
    return conn


def page_closed(url: str, fingerprint: str, within: float, every: float = 0.5) -> bool:
    """Whether a connection to url fails within `within` seconds, tried every `every` seconds.

    Each try is open_pinned, closed at once when it succeeds; any OSError
    (refused, reset, timed out, a handshake cut) counts as the page closed.
    """
    deadline = time.monotonic() + within
    while True:
        left = deadline - time.monotonic()
        try:
            open_pinned(url, fingerprint, timeout=max(0.1, min(2.0, left))).close()
        except OSError:
            return True
        if time.monotonic() >= deadline:
            return False
        time.sleep(every)


def _answer(conn) -> tuple[int, dict]:
    """The response's status and its JSON object ({} for any other body); the connection closed."""
    try:
        response = conn.getresponse()
        body = response.read()
    finally:
        conn.close()
    try:
        data = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        data = None
    return response.status, data if isinstance(data, dict) else {}


def login(conn, host: str, code: str) -> tuple[int, dict]:
    """``POST /api/login`` of code as JSON, Host set to host, no Origin (as a same-site page); status and answer."""
    body = json.dumps({"code": code}).encode("utf-8")
    conn.request("POST", "/api/login", body=body, headers={"Host": host, "Content-Type": "application/json"})
    return _answer(conn)


def put(conn, host: str, token: str, name: str, data: bytes) -> tuple[int, dict]:
    """``PUT /api/files/<name percent-encoded>`` of data under the session token; status and answer."""
    path = "/api/files/" + urllib.parse.quote(name, safe="")
    headers = {"Host": host, "Authorization": f"Bearer {token}", "Content-Type": "application/octet-stream"}
    conn.request("PUT", path, body=data, headers=headers)
    return _answer(conn)
