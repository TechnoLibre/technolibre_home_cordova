"""The media import: a share forged towards the main screen, and the drop page reached from the PC.

Each check may fail alone:

- ``partage_forge``: from the home screen, MainActivity started by
  ``am start`` with the app's share action, a MediaStore audio URI and a
  read grant, but no nonce: after WAIT seconds no import screen shows,
  the home screen is still the page shown, and ``logcat`` shows no fatal
  exception of the app since the intent. ``am start`` is read with its
  stderr, where it prints its errors: a shell that may not grant that URI
  gets a SecurityException there, and the intent is then sent without the
  grant, which tests the same guard; any other error, or an output
  without ``Starting:``, fails the check;
- ``depot_https``: only when the albums page offers « Depuis
  l'ordinateur » and its chooser lists a writable root named ROOT_NAME
  (else skipped, with a ``À LA MAIN :`` line asking to add
  ``/sdcard/Music`` to the library): « Nouvel album » named after the
  run, under that root, « Ouvrir la page de dépôt »; from the PC, the
  certificate served must be the one whose fingerprint the phone shows
  (open_pinned) before anything is sent (a connection that times out or
  finds no route skips: the PC is not on the phone's Wi-Fi); the code
  shown logs in (200); a silent WAV sent twice as ``01 Intro.wav`` is
  saved (201), the second time as ``01 Intro (2).wav``; an SVG sent as
  ``x.wav`` is refused (415); « Arrêter »; the album's folder on the
  phone holds both files and nothing else, no hidden part file either,
  and the album, found by its name after a rescan, lists both tracks. A
  root named ROOT_NAME that is not ``/sdcard/Music`` is told by the
  folder the page made being absent there: the page is stopped before
  anything is sent (it drops the empty folder it made) and every drop
  check skips with a ``À LA MAIN :`` line;
- ``depot_codes``: the page opened the same way; five wrong codes, never
  the one shown, answer 401 four times then 429, and the phone says
  « Trop de codes erronés »;
- ``depot_fermeture``: the page opened and reached from the PC, then
  Back: a connection to its address fails within CLOSE_WITHIN seconds;
  a page that still answers gets a ``À LA MAIN :`` line to close the app.

Writes: a folder ``Music/UIA media <stamp>/`` made by the drop page
itself, holding two silent WAV files of one second (16 KB each), removed
at the end as media_library removes its own; nothing else. The page of
a check is closed by « Arrêter » at its end when still open. Plays
nothing, never guesses the real code (the wrong codes are chosen apart
from it), sends no file outside that album, grants no permission, picks
no folder.
"""

from __future__ import annotations

import errno
import shlex
import ssl
import time

from scenarios.media_library import MediaLibraryRun, stamp
from uia import app, media_import, media_library, media_nfc, options
from uia.errors import ScenarioSkipped, UiError
from uia.lang import tr
from uia.nodes import Node, find_all

NAME = "media_import"
TITLE = ("Import média : partage forgé, page de dépôt", "Media import: forged share, drop page")

CHECKS = ("partage_forge", "depot_https", "depot_codes", "depot_fermeture")

#: A MediaStore audio URI: the forged share names it, nothing reads it.
FORGED_URI = "content://media/external/audio/media/1"
#: Seconds after the forged share during which no import screen may show.
WAIT = 3.0
#: The writable root the drop page writes under: /sdcard/Music added to the library.
ROOT_NAME = "Music"
DROP_FILE = "01 Intro.wav"
#: What the drop page saves for DROP_FILE sent twice, and the album's labels for them (no tag: the name).
SAVED_FILES = ("01 Intro.wav", "01 Intro (2).wav")
TRACK_LABELS = ["01 Intro", "01 Intro (2)"]
NOT_MEDIA_NAME = "x.wav"
NOT_MEDIA_BODY = b"<svg/>"
#: Seconds the page is given to open (Wi-Fi read, certificate made, socket bound).
OPEN_WAIT = 20.0
#: Seconds after Back within which the page's address must refuse a connection.
CLOSE_WITHIN = 3.0
#: Swipes through the native list of the album select, looking for « Nouvel album ».
LIST_SWIPES = 8
#: The errors that say the PC has no route to the phone's address: another network.
UNREACHABLE = {errno.EHOSTUNREACH, errno.ENETUNREACH}


class MediaImportRun:
    """One run of the checks: the stamp names the album; path is set once a page opened on its folder.

    elsewhere is set once the root named ROOT_NAME proved not to be
    MUSIC_DIR: the later drop checks then skip without opening a page.
    """

    def __init__(self, ctx):
        self.ctx = ctx
        self.stamp = stamp()
        self.path: str | None = None
        self.opened = False
        self.elsewhere = False

    # ── partage_forge ────────────────────────────────────────────────────

    def forged_share(self) -> None:
        """MainActivity started with the share action and no nonce: no import screen, same page, no crash."""
        ctx, d = self.ctx, self.ctx.device
        before = app.reset_to_home(d)
        mark = media_nfc.phone_time(d)
        out = d.shell(*media_import.forged_share_cmd(FORGED_URI), media_import.MERGE_STDERR, check=False)
        # A refused grant shows as a SecurityException anywhere in the output, not on its first error line.
        if "SecurityException" in out:
            ctx.log(
                tr(
                    "lecture du flux non accordable par le shell : sans l'accord",
                    "shell may not grant the read: sent without it",
                )
            )
            out = d.shell(
                *media_import.forged_share_cmd(FORGED_URI, grant=False), media_import.MERGE_STDERR, check=False
            )
        error = media_import.start_refusal(out)
        if error is not None:
            raise UiError(tr(f"am start a refusé l'intention : {error!r}", f"am start refused the intent: {error!r}"))
        time.sleep(WAIT)
        after = d.dump()
        if find_all(after, resource_id=media_import.IMPORT_SCREEN_ID):
            raise UiError(tr("le partage forgé a ouvert l'écran d'import", "the forged share opened the import screen"))
        if app.at_home(before) and not app.at_home(after):
            raise UiError(tr("le partage forgé a changé de page", "the forged share changed the page"))
        if media_nfc.crashed_since(d, mark):
            raise UiError(
                tr(
                    "plantage de l'appli après le partage forgé (logcat -s AndroidRuntime)",
                    "the app crashed after the forged share (logcat -s AndroidRuntime)",
                )
            )
        ctx.log(
            tr(
                f"✓ partage sans jeton : aucun écran d'import en {WAIT:.0f} s, aucun plantage",
                f"✓ share without the nonce: no import screen in {WAIT:.0f} s, no crash",
            )
        )

    # ── The drop page ────────────────────────────────────────────────────

    def skip_without_root(self, why: tuple[str, str]) -> None:
        self.ctx.manual(
            tr(
                "ajouter /sdcard/Music comme dossier de la bibliothèque (Options › Bibliothèque média), "
                "autorisé en écriture",
                "add /sdcard/Music as a library folder (Options › Bibliothèque média), with write access",
            )
        )
        raise ScenarioSkipped(tr(*why))

    def open_drop(self) -> dict:
        """From anywhere: the drop page opened for « Nouvel album » album_name(stamp) under ROOT_NAME; its details.

        Skips without a writable root named ROOT_NAME, when that root is
        not MUSIC_DIR (the page stopped before anything is sent), on a
        -PnoMediaDrop build and off Wi-Fi; UiError when the page refuses
        to open.
        """
        ctx, d = self.ctx, self.ctx.device
        if self.elsewhere:
            raise ScenarioSkipped(tr(*self.ELSEWHERE))
        nodes = media_library.open_albums(d)
        if not find_all(nodes, resource_id=media_import.DROP_ID):
            self.skip_without_root(
                (
                    f"« {media_import.DROP_LABEL} » absent : aucun dossier modifiable",
                    f"« {media_import.DROP_LABEL} » missing: no writable folder",
                )
            )
        app.tap_in_view(d, nodes=nodes, resource_id=media_import.DROP_ID)
        kind, _ = d.wait_any(
            {
                "choose": {"resource_id": media_import.OPEN_ID},
                "removed": {"resource_id": media_import.REMOVED_ID},
                "no_target": {"resource_id": media_import.NO_TARGET_ID},
            },
            timeout=options.SETTLE,
        )
        if kind == "removed":
            raise ScenarioSkipped(tr("APK construit avec -PnoMediaDrop", "APK built with -PnoMediaDrop"))
        if kind == "no_target":
            self.skip_without_root(("aucun dossier modifiable", "no writable folder"))
        root = self.root_label(d.dump())
        if root is None:
            self.skip_without_root(
                (f"aucun dossier modifiable nommé « {ROOT_NAME} »", f"no writable folder named « {ROOT_NAME} »")
            )
        app.tap_in_view(d, text=ROOT_NAME, class_name=root.class_name)
        self.choose_new_album()
        name = media_library.album_name(self.stamp)
        app.tap_in_view(
            d,
            nodes=d.wait_dump(timeout=options.SETTLE, resource_id=media_import.NEW_NAME_ID),
            resource_id=media_import.NEW_NAME_ID,
        )
        d.type_checked(name, {"resource_id": media_import.NEW_NAME_ID})
        d.hide_keyboard()
        nodes = d.wait_dump(timeout=options.SETTLE, resource_id=media_import.OPEN_ID, enabled=True)
        app.tap_in_view(d, nodes=nodes, resource_id=media_import.OPEN_ID, enabled=True)
        kind, found = d.wait_any(
            {
                "open": {"resource_id": media_import.URL_ID},
                "not_wifi": {"resource_id": media_import.NOT_WIFI_ID},
                "error": {"resource_id": media_import.ERROR_ID},
            },
            timeout=OPEN_WAIT,
        )
        if kind == "not_wifi":
            ctx.manual(
                tr("connecter le téléphone au même Wi-Fi que le PC", "connect the phone to the same Wi-Fi as the PC")
            )
            raise ScenarioSkipped(tr("téléphone hors Wi-Fi", "phone not on Wi-Fi"))
        if kind == "error":
            raise UiError(tr(f"la page ne s'ouvre pas : {found.text!r}", f"the page does not open: {found.text!r}"))
        self.opened = True
        path = media_library.album_dir(self.stamp)
        if not self.folder_on_phone(path):
            self.close_quietly()
            self.elsewhere = True
            ctx.manual(
                tr(
                    f"le dossier « {ROOT_NAME} » de la bibliothèque n'est pas {media_library.MUSIC_DIR} : "
                    f"ajouter {media_library.MUSIC_DIR} comme dossier de la bibliothèque, autorisé en écriture",
                    f"the library folder « {ROOT_NAME} » is not {media_library.MUSIC_DIR}: "
                    f"add {media_library.MUSIC_DIR} as a library folder, with write access",
                )
            )
            raise ScenarioSkipped(tr(*self.ELSEWHERE))
        self.path = path
        details = self.wait_details()
        if d.find(resource_id=media_import.VPN_ID) is not None:
            ctx.log(tr("VPN actif : le PC pourrait ne pas joindre la page", "VPN on: the PC may not reach the page"))
        return details

    #: Why the drop checks skip once the root named ROOT_NAME proved to lie elsewhere.
    ELSEWHERE = (
        f"le dossier « {ROOT_NAME} » n'est pas {media_library.MUSIC_DIR}",
        f"the folder « {ROOT_NAME} » is not {media_library.MUSIC_DIR}",
    )

    def folder_on_phone(self, path: str) -> bool:
        """Whether path is a folder on the phone: the page made its album's folder when it opened."""
        out = self.ctx.device.shell("test", "-d", shlex.quote(path), "&&", "echo", "dir", check=False)
        return out.strip() == "dir"

    @staticmethod
    def root_label(nodes: list[Node]) -> Node | None:
        """The node naming ROOT_NAME among the target chooser's roots; None without one."""
        chooser = find_all(nodes, resource_id=media_import.TARGET_ID)
        if not chooser:
            return None
        under = options.descendants(nodes, chooser[0])
        return next((n for n in under if n.text == ROOT_NAME), None)

    def choose_new_album(self) -> None:
        """Opens the album select and touches « Nouvel album », its last row, swiping the list down to it."""
        d = self.ctx.device
        app.tap_in_view(d, resource_id=media_import.ALBUM_SELECT_ID)
        rows = d.wait_dump(timeout=options.SETTLE, resource_id=media_import.SELECT_ROW_ID)
        for _ in range(LIST_SWIPES):
            shown = find_all(rows, resource_id=media_import.SELECT_ROW_ID)
            if not shown:
                # A dump taken while the list still moves may hold none of its rows: one more read.
                time.sleep(0.5)
                rows = d.dump()
                shown = find_all(rows, resource_id=media_import.SELECT_ROW_ID)
                if not shown:
                    break
            row = next((n for n in shown if n.text == media_import.NEW_ALBUM), None)
            if row is not None:
                d.tap(row)
                d.wait_gone(timeout=options.SETTLE, resource_id=media_import.SELECT_ROW_ID)
                return
            x = (shown[0].bounds[0] + shown[0].bounds[2]) // 2
            d.shell("input", "swipe", str(x), str(shown[-1].center[1]), str(x), str(shown[0].center[1]), "400")
            rows = d.dump()
        d.back()
        raise UiError(
            tr(f"« {media_import.NEW_ALBUM} » absent de la liste", f"« {media_import.NEW_ALBUM} » not in the list")
        )

    def wait_details(self) -> dict:
        """The open page's details, read once the address, the code and the fingerprint all show."""
        d = self.ctx.device
        deadline = time.monotonic() + options.SETTLE
        while True:
            details = media_import.drop_details(d.dump())
            if details is not None:
                return details
            if time.monotonic() > deadline:
                raise UiError(tr("adresse, code ou empreinte illisible", "address, code or fingerprint unreadable"))
            time.sleep(0.5)

    def reach(self, details: dict):
        """A pinned connection to the page (open_pinned); skips when the PC cannot reach the phone's address."""
        try:
            return media_import.open_pinned(details["url"], details["fingerprint"])
        except media_import.FingerprintMismatch as exc:
            raise UiError(
                tr(
                    "le certificat servi n'est pas celui dont le téléphone montre l'empreinte",
                    "the certificate served is not the one whose fingerprint the phone shows",
                )
            ) from exc
        except ssl.SSLError as exc:
            raise UiError(tr(f"TLS refusé : {exc}", f"TLS refused: {exc}")) from exc
        except OSError as exc:
            if isinstance(exc, TimeoutError) or exc.errno in UNREACHABLE:
                self.ctx.manual(
                    tr(
                        "relancer avec le PC et le téléphone sur le même Wi-Fi",
                        "run again with the PC and the phone on the same Wi-Fi",
                    )
                )
                raise ScenarioSkipped(
                    tr(
                        "le PC et le téléphone doivent être sur le même Wi-Fi",
                        "the PC and the phone must be on the same Wi-Fi",
                    )
                ) from exc
            raise UiError(
                tr(f"la page refuse la connexion : {exc}", f"the page refuses the connection: {exc}")
            ) from exc

    def stop_page(self) -> Node:
        """« Arrêter » touched; returns the line that says the page closed."""
        d = self.ctx.device
        app.tap_in_view(d, resource_id=media_import.STOP_ID)
        self.opened = False
        return d.wait_for(timeout=options.SETTLE, resource_id=media_import.STOPPED_ID)

    def close_quietly(self) -> None:
        """« Arrêter » when a page of this run is still open; a person finishes it when that fails."""
        if not self.opened:
            return
        try:
            if self.ctx.device.find(resource_id=media_import.STOP_ID) is not None:
                self.stop_page()
            self.opened = False
        except Exception:  # noqa: BLE001 — whatever stops the tap, a person closes the page
            self.opened = False
            self.ctx.manual(tr("toucher « Arrêter » sur la page de dépôt", "touch « Arrêter » on the drop page"))

    def drop_https(self) -> None:
        """The certificate served is the one shown; a same name keeps both files, an SVG is refused."""
        ctx, d = self.ctx, self.ctx.device
        try:
            details = self.open_drop()
            host = media_import.host_of(details["url"])
            status, answer = media_import.login(self.reach(details), host, details["code"])
            token = answer.get("token")
            if status != 200 or not isinstance(token, str):
                raise UiError(tr(f"connexion : {status} {answer}", f"login: {status} {answer}"))
            wav = media_library.wav_silence()
            for wanted in SAVED_FILES:
                status, answer = media_import.put(self.reach(details), host, token, DROP_FILE, wav)
                if status != 201 or answer.get("name") != wanted:
                    raise UiError(
                        tr(
                            f"envoi de {DROP_FILE} : 201 « {wanted} » attendu, lu {status} {answer}",
                            f"upload of {DROP_FILE}: 201 « {wanted} » expected, read {status} {answer}",
                        )
                    )
            status, answer = media_import.put(self.reach(details), host, token, NOT_MEDIA_NAME, NOT_MEDIA_BODY)
            if status != 415:
                raise UiError(
                    tr(
                        f"SVG envoyé en {NOT_MEDIA_NAME} : 415 attendu, lu {status} {answer}",
                        f"SVG sent as {NOT_MEDIA_NAME}: 415 expected, read {status} {answer}",
                    )
                )
            self.stop_page()
        finally:
            self.close_quietly()
        # -A lists dot-files too: a part file left by an upload fails the check.
        listing = d.shell("ls", "-1A", shlex.quote(self.path), check=False).splitlines()
        if sorted(listing) != sorted(SAVED_FILES):
            raise UiError(
                tr(
                    f"{self.path} contient {listing} au lieu de {list(SAVED_FILES)}",
                    f"{self.path} holds {listing} instead of {list(SAVED_FILES)}",
                )
            )
        name = media_library.album_name(self.stamp)
        media_library.open_albums(d)
        media_library.rescan(d)
        media_library.search_albums(d, name.lower())
        d.wait_for(timeout=media_library.SCAN_WAIT, contains=name)
        app.tap_in_view(d, contains=name)
        labels = media_library.track_labels(d.wait_dump(timeout=options.SETTLE, resource_id=media_library.PLAY_ID))
        if labels != TRACK_LABELS:
            raise UiError(
                tr(f"pistes {labels} au lieu de {TRACK_LABELS}", f"tracks {labels} instead of {TRACK_LABELS}")
            )
        ctx.log(
            tr(
                f"✓ certificat épinglé, {len(SAVED_FILES)} fichiers reçus, homonyme gardé, SVG refusé : {labels}",
                f"✓ certificate pinned, {len(SAVED_FILES)} files received, same name kept, SVG refused: {labels}",
            )
        )

    def drop_codes(self) -> None:
        """Five wrong codes: 401 four times, then 429, and the phone says the page closed on them."""
        ctx, d = self.ctx, self.ctx.device
        try:
            details = self.open_drop()
            host = media_import.host_of(details["url"])
            statuses = [
                media_import.login(self.reach(details), host, code)[0]
                for code in media_import.wrong_codes(details["code"])
            ]
            if statuses != [401, 401, 401, 401, 429]:
                raise UiError(
                    tr(
                        f"cinq codes erronés : [401×4, 429] attendu, lu {statuses}",
                        f"five wrong codes: [401×4, 429] expected, read {statuses}",
                    )
                )
            stopped = d.wait_for(timeout=options.SETTLE, resource_id=media_import.STOPPED_ID)
            self.opened = False
            if not stopped.text.startswith(media_import.TOO_MANY_CODES):
                raise UiError(
                    tr(
                        f"« {media_import.TOO_MANY_CODES}… » attendu, lu {stopped.text!r}",
                        f"« {media_import.TOO_MANY_CODES}… » expected, read {stopped.text!r}",
                    )
                )
        finally:
            self.close_quietly()
        ctx.log(tr(f"✓ codes erronés : {statuses}, page fermée", f"✓ wrong codes: {statuses}, page closed"))

    def drop_closing(self) -> None:
        """The page reached from the PC, then Back: its address refuses a connection within CLOSE_WITHIN seconds."""
        ctx, d = self.ctx, self.ctx.device
        try:
            details = self.open_drop()
            self.reach(details).close()
            d.back()
            self.opened = False
            if not media_import.page_closed(details["url"], details["fingerprint"], CLOSE_WITHIN):
                ctx.manual(
                    tr(
                        "fermer l'appli (applis récentes) : la page de dépôt écoute encore sur le Wi-Fi",
                        "close the app (recent apps): the drop page still listens on the Wi-Fi",
                    )
                )
                raise UiError(
                    tr(
                        f"la page répond encore {CLOSE_WITHIN:.0f} s après la sortie de son écran",
                        f"the page still answers {CLOSE_WITHIN:.0f} s after its screen was left",
                    )
                )
        finally:
            self.close_quietly()
        ctx.log(
            tr(
                f"✓ écran quitté : page fermée en moins de {CLOSE_WITHIN:.0f} s",
                f"✓ screen left: page closed within {CLOSE_WITHIN:.0f} s",
            )
        )

    def put_back(self) -> None:
        """The album's folder removed, as media_library removes its own; nothing when no page was opened."""
        if self.path is None:
            return
        MediaLibraryRun(self.ctx).take_back(self.path, SAVED_FILES)


def run(ctx) -> None:
    r = MediaImportRun(ctx)
    try:
        steps = (r.forged_share, r.drop_https, r.drop_codes, r.drop_closing)
        for name, step in zip(CHECKS, steps, strict=True):
            ctx.check(name, step)
    finally:
        r.put_back()
