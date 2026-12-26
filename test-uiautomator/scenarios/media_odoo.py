"""Media and Odoo: an album sent to a paired Odoo, downloaded back, and a large upload resumed after a kill.

Needs the phone paired with UIA_SYNC_SERVER, a server that has
erplibre_mobile_media, and /sdcard/Music in the library with write
access; otherwise every check is skipped, saying so. Each check may fail
alone:

- ``envoyer``: two unique WAV files of two seconds pushed into
  ``Music/UIA media odoo <stamp>``, scanned; the album's « Odoo » page,
  « Envoyer dans Odoo », « Mes appareils seulement », confirmed; the
  label reads « À jour » within SEND_WAIT seconds;
- ``telecharger``: « Albums sur Odoo », that album, « Un nouveau dossier »
  under Music, « Télécharger »; « Transferts » shows the batch
  « Terminé »; after a rescan the album « … (2) » lists both tracks;
- ``reprise``: a unique WAV of RESUME_SECONDS (about 200 MiB, never
  deduplicated) pushed into a third album ``… -r`` and sent; once the
  queue (read through run-as) shows bytes confirmed, the app is killed
  and started again; the queue then never goes below the bytes read
  before the kill, and the file ends « done » within RESUME_WAIT seconds.

Writes: the three folders under /sdcard/Music named by the run's stamp,
removed at the end (the « (2) » copy included); on the server, the
albums named by the stamp are kept, as create_and_sync keeps its tasks:
the scenario never deletes anything in Odoo.
"""

from __future__ import annotations

import time

from scenarios.media_library import stamp
from uia import app, media_library, media_odoo, options
from uia.errors import ScenarioSkipped, UiError
from uia.lang import tr

NAME = "media_odoo"
TITLE = ("Média et Odoo : envoi, téléchargement, reprise", "Media and Odoo: send, download, resume")

CHECKS = ("envoyer", "telecharger", "reprise")

SEND_WAIT = 60.0
DOWNLOAD_WAIT = 120.0
RESUME_SECONDS = 1200
RESUME_WAIT = 900.0
TRACK_SECONDS = 2


class MediaOdooRun:
    """One run of the checks: the stamp names the albums; the folders pushed are removed in put_back."""

    def __init__(self, ctx):
        self.ctx = ctx
        self.stamp = stamp()
        self.folders: list[tuple[str, tuple[str, ...]]] = []
        self.sent = False

    def require_server(self) -> None:
        self.ctx.require_config(
            "UIA_SYNC_SERVER",
            tr(
                "appairer le téléphone avec un serveur qui a erplibre_mobile_media",
                "pair the phone with a server that has erplibre_mobile_media",
            ),
        )

    def push(self, suffix: str, seconds: int, count: int) -> str:
        d = self.ctx.device
        folder = media_odoo.odoo_dir(self.stamp + suffix)
        names = media_odoo.push_tracks(d, folder, self.stamp + suffix, seconds, count)
        self.folders.append((folder, tuple(names)))
        media_library.media_scan(d, folder, tuple(names))
        time.sleep(media_library.INDEX_SETTLE)
        return folder

    def open_odoo_page(self, name: str) -> None:
        """The album named name, found after a rescan, then its « Odoo » page, ready to send."""
        d = self.ctx.device
        media_library.open_albums(d)
        media_library.rescan(d)
        media_library.search_albums(d, name.lower())
        d.wait_for(timeout=media_library.SCAN_WAIT, contains=name)
        app.tap_in_view(d, contains=name)
        app.tap_in_view(
            d,
            nodes=d.wait_dump(timeout=options.SETTLE, resource_id=media_odoo.ALBUM_ODOO_ID),
            resource_id=media_odoo.ALBUM_ODOO_ID,
        )
        found = d.wait_any(
            {
                "send": {"resource_id": media_odoo.SEND_ID},
                "pair": {"resource_id": media_odoo.PAIR_ID},
                "module": {"contains": media_odoo.NO_MODULE_START},
            },
            timeout=SEND_WAIT,
        )[0]
        if found != "send":
            raise ScenarioSkipped(
                tr(
                    "serveur non prêt : appairer le téléphone avec un serveur qui a erplibre_mobile_media",
                    "server not ready: pair the phone with a server that has erplibre_mobile_media",
                )
            )

    def send_with_my_devices(self) -> None:
        d = self.ctx.device
        app.tap_in_view(d, resource_id=media_odoo.SEND_ID)
        app.tap_in_view(
            d,
            nodes=d.wait_dump(timeout=options.SETTLE, resource_id=media_odoo.SCOPE_DEVICES_ID),
            resource_id=media_odoo.SCOPE_DEVICES_ID,
        )
        app.tap_in_view(d, resource_id=media_odoo.SHARE_CONFIRM_ID)

    # ── envoyer ──────────────────────────────────────────────────────────

    def send(self) -> None:
        ctx, d = self.ctx, self.ctx.device
        self.require_server()
        self.push("", TRACK_SECONDS, 2)
        name = media_odoo.album_name(self.stamp)
        self.open_odoo_page(name)
        self.send_with_my_devices()
        label = d.wait_for(timeout=SEND_WAIT, resource_id=media_odoo.LABEL_ID, text=media_odoo.UP_TO_DATE)
        self.sent = True
        ctx.log(tr(f"✓ « {name} » envoyé : {label.text}", f"✓ « {name} » sent: {label.text}"))

    # ── telecharger ──────────────────────────────────────────────────────

    def download(self) -> None:
        ctx, d = self.ctx, self.ctx.device
        self.require_server()
        if not self.sent:
            raise ScenarioSkipped(tr("l'envoi n'a pas abouti", "the send did not end"))
        name = media_odoo.album_name(self.stamp)
        media_library.open_albums(d)
        app.tap_in_view(d, resource_id=media_odoo.ALBUMS_ODOO_ID)
        label = media_odoo.OPEN_LABEL.format(name=name)
        d.wait_for(timeout=SEND_WAIT, desc=label)
        app.tap_in_view(d, desc=label)
        d.wait_for(timeout=options.SETTLE, contains=media_odoo.NEW_FOLDER_START)
        app.tap_in_view(d, contains=media_odoo.NEW_FOLDER_START)
        app.tap_in_view(d, resource_id=media_odoo.DOWNLOAD_GO_ID)
        copy = media_odoo.odoo_dir(self.stamp, " (2)")
        self.folders.append((copy, ()))
        app.tap_in_view(
            d,
            nodes=d.wait_dump(timeout=options.SETTLE, resource_id=media_odoo.TRANSFERS_ID),
            resource_id=media_odoo.TRANSFERS_ID,
        )
        d.wait_for(timeout=DOWNLOAD_WAIT, contains=media_odoo.DONE)
        copy_name = name + " (2)"
        media_library.open_albums(d)
        media_library.rescan(d)
        media_library.search_albums(d, copy_name.lower())
        d.wait_for(timeout=media_library.SCAN_WAIT, contains=copy_name)
        app.tap_in_view(d, contains=copy_name)
        labels = media_library.track_labels(d.wait_dump(timeout=options.SETTLE, resource_id=media_library.PLAY_ID))
        if len(labels) != 2:
            raise UiError(tr(f"« {copy_name} » : pistes {labels}", f"« {copy_name} »: tracks {labels}"))
        ctx.log(tr(f"✓ téléchargé dans « {copy_name} » : {labels}", f"✓ downloaded into « {copy_name} »: {labels}"))

    # ── reprise ──────────────────────────────────────────────────────────

    def resume(self) -> None:
        ctx, d = self.ctx, self.ctx.device
        self.require_server()
        self.push("-r", RESUME_SECONDS, 1)
        name = media_odoo.album_name(self.stamp + "-r")
        self.open_odoo_page(name)
        self.send_with_my_devices()
        before = self.wait_confirmed(name)
        d.force_stop()
        d.launch()
        deadline = time.monotonic() + RESUME_WAIT
        lowest = None
        while True:
            jobs = media_odoo.queue(d)
            confirmed = media_odoo.confirmed_of(jobs, name)
            states = media_odoo.states_of(jobs, name)
            if states:
                lowest = confirmed if lowest is None else min(lowest, confirmed)
            if states and all(s == "done" for s in states):
                break
            if time.monotonic() > deadline:
                raise UiError(
                    tr(
                        f"pas fini après {RESUME_WAIT:.0f} s : {states}",
                        f"not done after {RESUME_WAIT:.0f} s: {states}",
                    )
                )
            time.sleep(2)
        if lowest is not None and lowest < before:
            raise UiError(
                tr(
                    f"reprise depuis {lowest} octets, {before} confirmés avant l'arrêt",
                    f"resumed from {lowest} bytes, {before} confirmed before the kill",
                )
            )
        ctx.log(
            tr(
                f"✓ reprise après l'arrêt : {before} octets gardés, fini",
                f"✓ resumed after the kill: {before} bytes kept, done",
            )
        )

    def wait_confirmed(self, name: str) -> int:
        d = self.ctx.device
        deadline = time.monotonic() + SEND_WAIT * 3
        while time.monotonic() < deadline:
            confirmed = media_odoo.confirmed_of(media_odoo.queue(d), name)
            if confirmed > 0:
                return confirmed
            time.sleep(1)
        raise UiError(
            tr(
                "aucun octet confirmé : file illisible (run-as) ou envoi arrêté",
                "no byte confirmed: queue unreadable (run-as) or send stopped",
            )
        )

    # ── finally ──────────────────────────────────────────────────────────

    def put_back(self) -> None:
        """Every folder of the run removed (each refused unless odoo_dir gives it), then a rescan."""
        ctx, d = self.ctx, self.ctx.device
        for folder, names in self.folders:
            try:
                media_odoo.remove_odoo_dir(d, folder)
                if names:
                    media_library.media_scan(d, folder, names)
            except Exception:  # noqa: BLE001 — whatever stops the removal, a person finishes it
                ctx.manual(tr(f"supprimer {folder} (adb shell rm -r)", f"delete {folder} (adb shell rm -r)"))
        if self.folders:
            try:
                time.sleep(media_library.INDEX_SETTLE)
                media_library.open_roots(d)
                media_library.rescan(d)
            except Exception:  # noqa: BLE001 — a person runs the rescan
                ctx.manual(
                    tr(
                        "« Rebalayer » dans Options › Bibliothèque média",
                        "« Rebalayer » in Options › Bibliothèque média",
                    )
                )


def run(ctx) -> None:
    r = MediaOdooRun(ctx)
    try:
        for name, step in zip(CHECKS, (r.send, r.download, r.resume), strict=True):
            ctx.check(name, step)
    finally:
        r.put_back()
