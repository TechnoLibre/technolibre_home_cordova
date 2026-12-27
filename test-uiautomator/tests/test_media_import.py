"""Offline tests of the media_import scenario and its helpers: no phone, no adb.

The screens are invented dumps of the drop screen; the adb outputs are
invented texts shaped like what the phone prints; the address is of the
documentation range (RFC 5737). The labels and ids are checked against
src/i18n/fr.ts and the components, so a renamed string fails here before
a run. open_pinned is checked against a TLS server of the test's own on
the loopback address, serving a certificate made for the test.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shlex
import shutil
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
# The messages these tests read are the French ones, whatever UIA_LANG the shell exports.
os.environ["UIA_LANG"] = "fr"

from test_bench_setup import dump, node  # noqa: E402
from test_media_library import STAMP, FakeContext, fr_value  # noqa: E402
from test_media_nfc import MARK, PhoneShell, crash  # noqa: E402

from scenarios import DEFAULT, SCENARIOS  # noqa: E402
from scenarios import media_import as scenario  # noqa: E402
from uia import app, media_import, media_library  # noqa: E402
from uia.errors import ScenarioSkipped, UiError  # noqa: E402
from uia.nodes import parse_dump  # noqa: E402

APP = ROOT.parent
URL = "https://192.0.2.10:8743/"
HOST = "192.0.2.10:8743"
FINGERPRINT = ":".join(f"{b:02X}" for b in range(0xA0, 0xC0))
#: The page's 4 lines of 8 groups (fingerprintLines).
FP_LINES = [":".join(FINGERPRINT.split(":")[i : i + 8]) for i in range(0, 32, 8)]


def source(*parts: str) -> str:
    return (APP.joinpath(*parts)).read_text(encoding="utf-8")


def drop_page(url: str | None = URL, code: str | None = "123 456", fp: str | None = "lines") -> str:
    """A dump of the open drop screen; a None part leaves its node out, fp "inline" puts the lines in one text."""
    parts = [node("Adresse")]
    if url is not None:
        parts.append(node(url, rid="media-drop-url"))
    if code is not None:
        parts.append(node(code, rid="media-drop-code"))
    if fp == "lines":
        children = "".join(node(line) for line in FP_LINES)
        parts.append(
            '<node text="" resource-id="media-drop-fingerprint" class="android.view.View" package="ca.erplibre.home" '
            f'content-desc="" bounds="[0,0][100,200]">{children}</node>'
        )
    elif fp == "inline":
        parts.append(node("".join(FP_LINES), rid="media-drop-fingerprint"))
    elif fp is not None:
        parts.append(node(fp, rid="media-drop-fingerprint"))
    parts.append(node("Arrêter", rid="media-drop-stop", cls="android.widget.Button"))
    return dump(*parts)


class LabelsTest(unittest.TestCase):
    def test_labels_are_the_app_strings(self):
        self.assertEqual(media_import.NEW_ALBUM, fr_value("media.target.new"))
        self.assertEqual(media_import.DROP_LABEL, fr_value("media.drop.title"))
        self.assertTrue(fr_value("media.drop.stopped.too_many_codes").startswith(media_import.TOO_MANY_CODES))

    def test_ids_are_the_components_ones(self):
        drop = source("src", "components", "media", "drop", "media_drop_component.ts")
        for rid in (
            media_import.DROP_SCREEN_ID,
            media_import.OPEN_ID,
            media_import.URL_ID,
            media_import.CODE_ID,
            media_import.FINGERPRINT_ID,
            media_import.STOP_ID,
            media_import.STOPPED_ID,
            media_import.REMOVED_ID,
            media_import.NO_TARGET_ID,
            media_import.NOT_WIFI_ID,
            media_import.ERROR_ID,
            media_import.VPN_ID,
        ):
            self.assertIn(f'id="{rid}"', drop, rid)
        target = source("src", "components", "media", "target", "media_target_component.ts")
        for rid in (media_import.TARGET_ID, media_import.ALBUM_SELECT_ID, media_import.NEW_NAME_ID):
            self.assertIn(f'id="{rid}"', target, rid)
        self.assertIn('id: "media-target-new"', target)
        albums = source("src", "components", "media", "albums", "media_albums_component.ts")
        self.assertIn(f'id="{media_import.DROP_ID}"', albums)
        imports = source("src", "components", "media", "import", "media_import_component.ts")
        self.assertIn(f'id="{media_import.IMPORT_SCREEN_ID}"', imports)


class ForgedShareTest(unittest.TestCase):
    def test_names_main_activity_and_the_action_and_carries_no_extra(self):
        cmd = media_import.forged_share_cmd("content://media/external/audio/media/1")
        self.assertEqual(
            cmd,
            [
                "am",
                "start",
                "-n",
                "ca.erplibre.home/.MainActivity",
                "-a",
                "ca.erplibre.home.action.MEDIA_SHARE",
                "-d",
                "content://media/external/audio/media/1",
                "--grant-read-uri-permission",
            ],
        )
        for flag in ("--es", "--ei", "--ez", "--esa", "--eu", "-e"):
            self.assertNotIn(flag, cmd)

    def test_without_the_grant(self):
        cmd = media_import.forged_share_cmd("content://media/external/audio/media/1", grant=False)
        self.assertNotIn("--grant-read-uri-permission", cmd)
        self.assertEqual(cmd[:8], media_import.forged_share_cmd("content://media/external/audio/media/1")[:8])

    def test_the_action_is_the_app_one(self):
        streams = source(
            "android", "app", "src", "main", "java", "ca", "erplibre", "home", "media", "ShareStreams.java"
        )
        self.assertIn(f'ACTION_MEDIA_SHARE = "{media_import.SHARE_ACTION}"', streams)


#: What ``am start`` prints on stdout for the forged share.
SHARE_STARTED = (
    "Starting: Intent { act=ca.erplibre.home.action.MEDIA_SHARE dat=content://media/... flg=0x1 "
    "cmp=ca.erplibre.home/.MainActivity }\n"
)
#: What it prints on stderr when the shell may not grant the URI: the handler's line, then the stack trace.
GRANT_REFUSED = (
    "\nException occurred while executing 'start':\n"
    "java.lang.SecurityException: UID 2000 does not have permission to "
    "content://media/external/audio/media/1 [user 0]\n"
    "\tat com.android.server.uri.UriGrantsManagerService.checkGrantUriPermissionUnlocked(Unknown Source:0)\n"
    "\tat com.android.server.am.ActivityManagerShellCommand.runStartActivity(Unknown Source:0)\n"
)


class StartRefusalTest(unittest.TestCase):
    def test_a_start_is_no_refusal(self):
        self.assertIsNone(media_import.start_refusal(SHARE_STARTED))
        warned = SHARE_STARTED + "Warning: Activity not started, its current task has been brought to the front\n"
        self.assertIsNone(media_import.start_refusal(warned))

    def test_the_exception_line_is_the_reason(self):
        reason = media_import.start_refusal(SHARE_STARTED + GRANT_REFUSED)
        self.assertTrue(reason.startswith("java.lang.SecurityException: UID 2000"), reason)

    def test_an_error_line_without_exception(self):
        out = SHARE_STARTED + "Error: Activity class {ca.erplibre.home/.MainActivity} does not exist.\n"
        self.assertTrue(media_import.start_refusal(out).startswith("Error: Activity class"))

    def test_no_start_line_is_a_refusal(self):
        self.assertEqual(media_import.start_refusal(""), "")
        self.assertEqual(media_import.start_refusal("\n  \n"), "")
        self.assertEqual(media_import.start_refusal("usage: am start\n"), "usage: am start")


class DropDetailsTest(unittest.TestCase):
    def test_reads_address_code_and_fingerprint(self):
        want = {"url": URL, "code": "123456", "fingerprint": FINGERPRINT}
        self.assertEqual(media_import.drop_details(parse_dump(drop_page())), want)
        self.assertEqual(media_import.drop_details(parse_dump(drop_page(fp="inline"))), want)
        self.assertEqual(media_import.drop_details(parse_dump(drop_page(fp=" ".join(FP_LINES)))), want)

    def test_none_when_a_node_is_missing(self):
        self.assertIsNone(media_import.drop_details(parse_dump(drop_page(url=None))))
        self.assertIsNone(media_import.drop_details(parse_dump(drop_page(code=None))))
        self.assertIsNone(media_import.drop_details(parse_dump(drop_page(fp=None))))

    def test_none_when_a_part_is_malformed(self):
        self.assertIsNone(media_import.drop_details(parse_dump(drop_page(fp=FINGERPRINT[3:]))))
        self.assertIsNone(media_import.drop_details(parse_dump(drop_page(code="123 45"))))
        self.assertIsNone(media_import.drop_details(parse_dump(drop_page(url="http://192.0.2.10:8743/"))))
        self.assertIsNone(media_import.drop_details(parse_dump(drop_page(url="https://192.0.2.10/"))))

    def test_host_of(self):
        self.assertEqual(media_import.host_of(URL), HOST)


class FingerprintTest(unittest.TestCase):
    def test_sha256_of_the_der_in_colon_hex(self):
        want = ":".join(f"{b:02X}" for b in hashlib.sha256(b"\x00").digest())
        self.assertEqual(media_import.fingerprint_of(b"\x00"), want)
        self.assertEqual(len(want), 95)


class WrongCodesTest(unittest.TestCase):
    def test_five_distinct_codes_never_the_shown_one(self):
        for shown in ("000000", "111111", "123456", "999999"):
            codes = media_import.wrong_codes(shown)
            self.assertEqual(len(codes), 5)
            self.assertEqual(len(set(codes)), 5)
            self.assertNotIn(shown, codes)
            for c in codes:
                self.assertRegex(c, r"^\d{6}$")


def make_certificate(tmp: Path) -> tuple[Path, Path | None] | None:
    """A certificate and key for a loopback test server: the stdlib's test one, else one openssl makes; None without.

    The stdlib's test package is left out of some Python builds, so
    openssl, when installed, makes an EC P-256 certificate in tmp instead.
    """
    stdlib = Path(ssl.__file__).parent / "test"
    for pem in (stdlib / "certdata" / "keycert.pem", stdlib / "keycert.pem"):
        if pem.is_file():
            return pem, None
    openssl = shutil.which("openssl")
    if openssl is None:
        return None
    cert, key = tmp / "cert.pem", tmp / "key.pem"
    done = subprocess.run(
        [
            openssl,
            "req",
            "-x509",
            "-newkey",
            "ec",
            "-pkeyopt",
            "ec_paramgen_curve:prime256v1",
            "-nodes",
            "-subj",
            "/CN=uia-test",
            "-days",
            "1",
            "-keyout",
            str(key),
            "-out",
            str(cert),
        ],
        capture_output=True,
        check=False,
    )
    return (cert, key) if done.returncode == 0 else None


class PinServer:
    """A loopback TLS server: completes each handshake, then records every byte a client sends until it closes."""

    def __init__(self, cert: Path, key: Path | None):
        self.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        self.context.load_cert_chain(str(cert), str(key) if key else None)
        pem = re.search(r"-----BEGIN CERTIFICATE-----.+?-----END CERTIFICATE-----", cert.read_text(), re.S)
        self.der = ssl.PEM_cert_to_DER_cert(pem.group(0))
        self.sock = socket.create_server(("127.0.0.1", 0))
        self.url = f"https://127.0.0.1:{self.sock.getsockname()[1]}/"
        self.received = bytearray()
        self.handshakes = 0
        self.thread = threading.Thread(target=self.serve, daemon=True)
        self.thread.start()

    def serve(self) -> None:
        while True:
            try:
                raw, _ = self.sock.accept()
            except OSError:
                return
            try:
                with self.context.wrap_socket(raw, server_side=True) as s:
                    self.handshakes += 1
                    s.settimeout(5)
                    while chunk := s.recv(4096):
                        self.received += chunk
            except (ssl.SSLError, OSError):
                pass

    def close(self) -> None:
        self.sock.close()
        self.thread.join(5)


class OpenPinnedTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        pair = make_certificate(Path(tmp.name))
        if pair is None:
            self.skipTest("no test certificate: neither the stdlib's test package nor openssl")
        self.server = PinServer(*pair)
        self.addCleanup(self.server.close)

    def test_a_wrong_fingerprint_raises_before_sending(self):
        wrong = media_import.fingerprint_of(b"another certificate")
        with self.assertRaises(ssl.SSLError) as caught:
            media_import.open_pinned(self.server.url, wrong)
        self.assertEqual(caught.exception.args, ("fingerprint",))
        self.server.close()
        self.assertEqual(self.server.handshakes, 1)
        self.assertEqual(bytes(self.server.received), b"")

    def test_the_shown_fingerprint_opens(self):
        conn = media_import.open_pinned(self.server.url, media_import.fingerprint_of(self.server.der))
        try:
            self.assertIsNotNone(conn.sock)
            self.assertEqual(
                media_import.fingerprint_of(conn.sock.getpeercert(binary_form=True)),
                media_import.fingerprint_of(self.server.der),
            )
        finally:
            conn.close()

    def test_page_closed(self):
        fp = media_import.fingerprint_of(self.server.der)
        self.assertFalse(media_import.page_closed(self.server.url, fp, within=0.4, every=0.1))
        self.server.close()
        self.assertTrue(media_import.page_closed(self.server.url, fp, within=2.0, every=0.1))


class FakeResponse:
    def __init__(self, status: int, body: bytes):
        self.status = status
        self.body = body

    def read(self) -> bytes:
        return self.body


class FakeConnection:
    """An HTTPSConnection stand-in: records the request, answers status and body, records its close."""

    def __init__(self, status: int, body: bytes):
        self.answer = FakeResponse(status, body)
        self.requests: list[tuple] = []
        self.closed = False

    def request(self, method, url, body=None, headers=None):
        self.requests.append((method, url, body, dict(headers or {})))

    def getresponse(self):
        return self.answer

    def close(self):
        self.closed = True


class RequestsTest(unittest.TestCase):
    def test_login_posts_json_with_the_host_and_no_origin(self):
        conn = FakeConnection(200, json.dumps({"token": "t" * 43}).encode())
        self.assertEqual(media_import.login(conn, HOST, "123456"), (200, {"token": "t" * 43}))
        method, url, body, headers = conn.requests[0]
        self.assertEqual((method, url), ("POST", "/api/login"))
        self.assertEqual(json.loads(body), {"code": "123456"})
        self.assertEqual(headers["Host"], HOST)
        self.assertEqual(headers["Content-Type"], "application/json")
        self.assertNotIn("Origin", headers)
        self.assertTrue(conn.closed)

    def test_put_sends_the_encoded_name_and_the_token(self):
        conn = FakeConnection(201, b'{"name":"01 Intro (2).wav","size":4}')
        self.assertEqual(
            media_import.put(conn, HOST, "t" * 43, "01 Intro.wav", b"RIFF"),
            (201, {"name": "01 Intro (2).wav", "size": 4}),
        )
        method, url, body, headers = conn.requests[0]
        self.assertEqual((method, url, body), ("PUT", "/api/files/01%20Intro.wav", b"RIFF"))
        self.assertEqual(headers["Authorization"], "Bearer " + "t" * 43)
        self.assertEqual(headers["Host"], HOST)
        self.assertNotIn("Origin", headers)

    def test_a_body_that_is_not_json_reads_empty(self):
        self.assertEqual(media_import.login(FakeConnection(400, b"<html>"), HOST, "1"), (400, {}))
        self.assertEqual(media_import.login(FakeConnection(400, b"[1]"), HOST, "1"), (400, {}))


HOME = dump(node(rid=app.HOME_ID))


class SharePhone(PhoneShell):
    """A PhoneShell whose screens are the given dumps in turn, the last one repeated."""

    def __init__(self, answers, screens):
        super().__init__(answers)
        self.screens = list(screens)

    def dump(self, retries=3):
        return parse_dump(self.screens.pop(0) if len(self.screens) > 1 else self.screens[0])


def share_phone(overrides=None, screens=(HOME, HOME)) -> SharePhone:
    answers = {"date": MARK + "\n", "am start": SHARE_STARTED, "logcat": "--------- beginning of main\n"}
    answers.update(overrides or {})
    return SharePhone(answers, screens)


class StreamsPhone(SharePhone):
    """A SharePhone whose ``am start`` has a stdout and a stderr: merged only when the line asks for it.

    stderr maps whether the line holds the grant to what am prints on
    stderr; stdout is always SHARE_STARTED, as adb's shell protocol keeps
    the two apart.
    """

    def __init__(self, stderr: dict[bool, str]):
        super().__init__({"date": MARK + "\n", "logcat": ""}, [HOME, HOME])
        self.stderr = stderr

    def shell(self, *args, timeout=30, check=True):
        if args[:2] != ("am", "start"):
            return super().shell(*args, timeout=timeout, check=check)
        self.calls.append(("shell", *args))
        err = self.stderr.get("--grant-read-uri-permission" in args, "")
        return SHARE_STARTED + err if args[-1] == media_import.MERGE_STDERR else SHARE_STARTED


class ForgedShareCheckTest(unittest.TestCase):
    """partage_forge: the forged intent opens no import screen and crashes nothing."""

    def run_check(self, d: SharePhone) -> FakeContext:
        ctx = FakeContext(d)
        with (
            mock.patch("time.sleep"),
            mock.patch.object(scenario.app, "reset_to_home", side_effect=lambda dev: dev.dump()),
        ):
            scenario.MediaImportRun(ctx).forged_share()
        return ctx

    def test_passes_and_sends_only_the_forged_intent(self):
        d = share_phone()
        ctx = self.run_check(d)
        starts = [c[1:] for c in d.calls if c[0] == "shell" and c[1:3] == ("am", "start")]
        self.assertEqual(starts, [(*media_import.forged_share_cmd(scenario.FORGED_URI), media_import.MERGE_STDERR)])
        self.assertTrue(ctx.lines[-1].startswith("✓"))

    def test_the_import_screen_opened_fails(self):
        opened = dump(node(rid=media_import.IMPORT_SCREEN_ID))
        with self.assertRaises(UiError):
            self.run_check(share_phone(screens=(HOME, opened)))

    def test_another_page_fails(self):
        with self.assertRaises(UiError):
            self.run_check(share_phone(screens=(HOME, dump(node("Médias", rid="media-albums")))))

    def test_a_crash_fails(self):
        with self.assertRaises(UiError):
            self.run_check(share_phone({"logcat": crash("ca.erplibre.home")}))

    def test_a_refused_grant_retries_without_it(self):
        d = StreamsPhone({True: GRANT_REFUSED})
        ctx = self.run_check(d)
        starts = [c[1:] for c in d.calls if c[0] == "shell" and c[1:3] == ("am", "start")]
        self.assertEqual(len(starts), 2)
        self.assertIn("--grant-read-uri-permission", starts[0])
        self.assertNotIn("--grant-read-uri-permission", starts[1])
        self.assertTrue(all(c[-1] == media_import.MERGE_STDERR for c in starts))
        self.assertTrue(ctx.lines[-1].startswith("✓"))

    def test_an_error_left_after_the_retry_fails(self):
        with self.assertRaises(UiError) as caught:
            self.run_check(StreamsPhone({True: GRANT_REFUSED, False: GRANT_REFUSED}))
        self.assertIn("SecurityException", str(caught.exception))

    def test_an_error_on_stderr_only_fails(self):
        error = "Error: Activity class {ca.erplibre.home/.MainActivity} does not exist.\n"
        with self.assertRaises(UiError):
            self.run_check(StreamsPhone({True: error}))

    def test_an_output_without_a_start_fails(self):
        with self.assertRaises(UiError):
            self.run_check(share_phone({"am start": ""}))


class DropGuardTest(unittest.TestCase):
    """The drop checks write nothing and type nothing when the albums page offers no writable root."""

    def test_no_drop_button_skips_with_a_manual_line(self):
        d = PhoneShell({})
        ctx = FakeContext(d)
        albums = parse_dump(dump(node(rid=media_library.OPEN_ROOTS_ID)))
        run = scenario.MediaImportRun(ctx)
        with mock.patch.object(media_library, "open_albums", return_value=albums), self.assertRaises(ScenarioSkipped):
            run.drop_https()
        self.assertEqual(d.calls, [])
        self.assertIn("/sdcard/Music", ctx.manual_items[0])
        self.assertIsNone(run.path)

    def test_put_back_without_a_page_touches_nothing(self):
        d = PhoneShell({})
        ctx = FakeContext(d)
        scenario.MediaImportRun(ctx).put_back()
        self.assertEqual(d.calls, [])
        self.assertEqual(ctx.manual_items, [])

    def test_the_folder_is_the_library_own(self):
        run = scenario.MediaImportRun(FakeContext(PhoneShell({})))
        self.assertTrue(media_library.is_own_album_dir(media_library.album_dir(run.stamp)))
        self.assertEqual(scenario.SAVED_FILES, ("01 Intro.wav", "01 Intro (2).wav"))
        self.assertEqual(scenario.TRACK_LABELS, ["01 Intro", "01 Intro (2)"])
        self.assertEqual(media_library.album_name(STAMP), "UIA media 20260101-120000")


DETAILS = {"url": URL, "code": "123456", "fingerprint": FINGERPRINT}


class DropPhone(PhoneShell):
    """The drop screen in its states: the chooser with a root « Music », then the open page.

    folder is what ``test -d`` finds for the album's folder. wait_any
    answers « choose » first, then « open »; the inputs and the waits on
    the form answer at once.
    """

    def __init__(self, folder: bool, listing: str = ""):
        super().__init__({"test -d": "dir\n" if folder else "", "ls": listing})
        self.waits: list[str] = []
        self.stopped = False

    def dump(self, retries=3):
        chooser = (
            '<node text="" resource-id="media-target" class="android.view.View" package="ca.erplibre.home" '
            f'content-desc="" bounds="[0,0][100,200]">{node("Music", cls="android.widget.RadioButton")}</node>'
        )
        stop = "" if self.stopped else node("Arrêter", rid=media_import.STOP_ID, cls="android.widget.Button")
        return parse_dump(dump(chooser, stop))

    def wait_any(self, choices, timeout=15):
        kind = "choose" if not self.waits else "open"
        self.waits.append(kind)
        return kind, parse_dump(dump(node(URL, rid=media_import.URL_ID)))[0]

    def wait_dump(self, timeout=15, **criteria):
        return parse_dump(dump(node(rid=media_import.NEW_NAME_ID), node(rid=media_import.OPEN_ID)))

    def wait_for(self, timeout=15, **criteria):
        return parse_dump(dump(node("Page fermée.", rid=media_import.STOPPED_ID)))[0]

    def type_checked(self, text, field, expected=None, secret=False, attempts=3):
        self.calls.append(("type", text))

    def hide_keyboard(self):
        pass


class DropRootTest(unittest.TestCase):
    """open_drop: the page must have made its folder under MUSIC_DIR before anything is sent."""

    def open(self, d: DropPhone, run: scenario.MediaImportRun | None = None):
        run = run or scenario.MediaImportRun(FakeContext(d))
        albums = parse_dump(dump(node(rid=media_import.DROP_ID)))

        def tapped(dev, **criteria):
            if criteria.get("resource_id") == media_import.STOP_ID:
                d.stopped = True

        with (
            mock.patch.object(media_library, "open_albums", return_value=albums),
            mock.patch.object(scenario.app, "tap_in_view", side_effect=tapped),
            mock.patch.object(scenario.MediaImportRun, "choose_new_album"),
            mock.patch.object(scenario.MediaImportRun, "wait_details", return_value=DETAILS),
        ):
            return run, run.open_drop()

    def test_a_music_root_elsewhere_stops_before_sending_and_skips(self):
        d = DropPhone(folder=False)
        ctx = FakeContext(d)
        run = scenario.MediaImportRun(ctx)
        with self.assertRaises(ScenarioSkipped):
            self.open(d, run)
        self.assertTrue(d.stopped)
        self.assertFalse(run.opened)
        self.assertIsNone(run.path)
        self.assertIn(media_library.MUSIC_DIR, ctx.manual_items[0])
        calls = len(d.calls)
        with self.assertRaises(ScenarioSkipped):
            self.open(d, run)
        self.assertEqual(len(d.calls), calls)
        run.put_back()
        self.assertFalse(any("rm" in c for c in d.calls))

    def test_the_folder_under_music_sets_the_path(self):
        d = DropPhone(folder=True)
        run, details = self.open(d)
        self.assertEqual(details, DETAILS)
        self.assertEqual(run.path, media_library.album_dir(run.stamp))
        self.assertTrue(run.opened)
        self.assertFalse(d.stopped)
        checked = [c for c in d.calls if c[1:3] == ("test", "-d")]
        self.assertEqual(checked[0][3], shlex.quote(run.path))


class DropListingTest(unittest.TestCase):
    """depot_https: the album's folder holds the two saved files and nothing else, dot-files included."""

    def run_check(self, d: DropPhone, run: scenario.MediaImportRun | None = None):
        run = run or scenario.MediaImportRun(FakeContext(d))
        run.path = media_library.album_dir(run.stamp)

        def answers(conn, host, token, name, data):
            return (415, {}) if name == scenario.NOT_MEDIA_NAME else (201, {"name": next(saved)})

        saved = iter(scenario.SAVED_FILES)
        with (
            mock.patch.object(scenario.MediaImportRun, "open_drop", return_value=DETAILS),
            mock.patch.object(scenario.MediaImportRun, "reach"),
            mock.patch.object(scenario.MediaImportRun, "stop_page"),
            mock.patch.object(media_import, "login", return_value=(200, {"token": "t" * 43})),
            mock.patch.object(media_import, "put", side_effect=answers),
            mock.patch.object(media_library, "open_albums", side_effect=UiError("stop here")),
        ):
            run.drop_https()

    def test_a_left_part_file_fails(self):
        with self.assertRaises(UiError) as caught:
            self.run_check(DropPhone(True, "01 Intro.wav\n01 Intro (2).wav\n.erplibre-part-0123456789abcdef\n"))
        self.assertIn(".erplibre-part-", str(caught.exception))

    def test_the_two_files_alone_pass_and_dot_files_are_listed(self):
        d = DropPhone(folder=True, listing="01 Intro.wav\n01 Intro (2).wav\n")
        run = scenario.MediaImportRun(FakeContext(d))
        with self.assertRaises(UiError) as caught:
            self.run_check(d, run)
        self.assertEqual(str(caught.exception), "stop here")
        self.assertIn(("shell", "ls", "-1A", shlex.quote(run.path)), d.calls)


class DropClosingTest(unittest.TestCase):
    def test_a_page_still_open_after_back_asks_to_close_the_app(self):
        d = PhoneShell({})
        ctx = FakeContext(d)
        with (
            mock.patch.object(scenario.MediaImportRun, "open_drop", return_value=DETAILS),
            mock.patch.object(scenario.MediaImportRun, "reach"),
            mock.patch.object(media_import, "page_closed", return_value=False),
            self.assertRaises(UiError),
        ):
            scenario.MediaImportRun(ctx).drop_closing()
        self.assertEqual(len(ctx.manual_items), 1)
        self.assertIn("fermer l'appli", ctx.manual_items[0])


class ChooseNewAlbumTest(unittest.TestCase):
    def test_a_list_gone_after_a_swipe_raises_ui_error_and_goes_back(self):
        rows = dump(
            node("Album A", rid=media_import.SELECT_ROW_ID, bounds="[0,100][100,150]"),
            node("Album B", rid=media_import.SELECT_ROW_ID, bounds="[0,150][100,200]"),
        )
        d = PhoneShell({})
        screens = [rows, dump(), dump()]
        d.dump = lambda retries=3: parse_dump(screens.pop(0))
        d.wait_dump = lambda timeout=15, **criteria: d.dump()
        with (
            mock.patch.object(scenario.app, "tap_in_view"),
            mock.patch("time.sleep"),
            self.assertRaises(UiError),
        ):
            scenario.MediaImportRun(FakeContext(d)).choose_new_album()
        self.assertIn(("shell", "input", "keyevent", "4"), d.calls)


class ScenarioTest(unittest.TestCase):
    def test_registered_after_media_nfc_and_default(self):
        self.assertIs(SCENARIOS["media_import"], scenario)
        self.assertIn("media_import", DEFAULT)
        names = list(SCENARIOS)
        self.assertEqual(names.index("media_import"), names.index("media_nfc") + 1)

    def test_interface(self):
        self.assertEqual(scenario.NAME, "media_import")
        self.assertEqual(
            scenario.TITLE,
            ("Import média : partage forgé, page de dépôt", "Media import: forged share, drop page"),
        )
        self.assertEqual(scenario.CHECKS, ("partage_forge", "depot_https", "depot_codes", "depot_fermeture"))


if __name__ == "__main__":
    unittest.main()
