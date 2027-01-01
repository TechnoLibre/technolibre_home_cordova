"""The media library's Odoo screens, as uiautomator sees them, and the album folders a run pushes and removes.

Four screens (``src/components/media/``): an album's page offers « Odoo »
(``#media-album-odoo``), which opens its Odoo page: the label
``#media-odoo-label``, « Envoyer dans Odoo » ``#media-odoo-send``, the
pairing message ``#media-odoo-pair``, and the sharing sheet
(``#media-share-scope-devices``, ``#media-share-confirm``). The albums
page offers « Albums sur Odoo » (``#media-albums-odoo``), one row per
remote album whose button reads « Télécharger « <name> » » and, once one
is opened, the targets (radio buttons « Un nouveau dossier « … » dans
<root> ») and ``#media-odoo-download-go``. « Transferts »
(``/media/transfers``) shows one ``#media-transfer-<batch>`` per batch.

A run's files are unique: unique_wav writes the run's stamp and the
file's index into the first samples, so Odoo never deduplicates them
(mobile_begin answering ``exists``) and every run sends real chunks. The
queue's progress is read from ``files/media_transfers.json`` through
``run-as`` (a debug build), where ``confirmed`` is exact.

The pure functions (album_name, odoo_dir, is_own_odoo_dir, unique_wav,
big_wav, jobs_of, confirmed_of, states_of) take data and return data; the
others drive the phone. Writes on the phone go only to odoo_dir folders;
remove_odoo_dir refuses any other path.
"""

from __future__ import annotations

import json
import re
import shlex
import struct
import tempfile
from pathlib import Path

from .device import PACKAGE, Device
from .errors import UiError
from .lang import tr
from .media_library import MUSIC_DIR

# ── Labels and ids (src/i18n/fr.ts, src/components/media/) ───────────────

ALBUM_ODOO_ID = "media-album-odoo"
SEND_ID = "media-odoo-send"
LABEL_ID = "media-odoo-label"
PAIR_ID = "media-odoo-pair"
SCOPE_DEVICES_ID = "media-share-scope-devices"
SHARE_CONFIRM_ID = "media-share-confirm"
ALBUMS_ODOO_ID = "media-albums-odoo"
DOWNLOAD_GO_ID = "media-odoo-download-go"
TRANSFERS_ID = "media-odoo-transfers"
TRANSFER_PREFIX = "media-transfer-"
UP_TO_DATE = "À jour"  # media.odoo.label.up_to_date
DONE = "Terminé"  # media.odoo.job.done
PAIR_TEXT = "Appairez cet appareil pour sauvegarder dans Odoo"  # media.odoo.pair_required
NO_MODULE_START = "Cet Odoo n'a pas le module"  # media.odoo.no_module
NEW_FOLDER_START = "Un nouveau dossier"  # media.odoo.download.new
OPEN_LABEL = "Télécharger « {name} »"  # media.odoo.albums.open_named

ALBUM_PREFIX = "UIA media odoo"
QUEUE_FILE = "files/media_transfers.json"
#: Bytes of one second of the WAV unique_wav writes: 44 100 Hz, 2 channels, 16 bits.
BYTES_PER_SECOND = 176_400
HEADER_BYTES = 44

_OWN_DIR = re.compile(re.escape(f"{MUSIC_DIR}/{ALBUM_PREFIX} ") + r"\d{8}-\d{6}(?:-r)?(?: \(\d\))?")


def album_name(stamp: str) -> str:
    """The album's name in the app and in Odoo: its folder's own name."""
    return f"{ALBUM_PREFIX} {stamp}"


def odoo_dir(stamp: str, suffix: str = "") -> str:
    """The folder of album_name(stamp) under MUSIC_DIR, with suffix (« (2) » for the downloaded copy)."""
    return f"{MUSIC_DIR}/{album_name(stamp)}{suffix}"


def is_own_odoo_dir(path: str) -> bool:
    """Whether path is exactly a folder odoo_dir gives (the « -r » album and a « (n) » copy included), no ``..``."""
    return _OWN_DIR.fullmatch(path) is not None


def _header(data_bytes: int) -> bytes:
    fmt = b"fmt " + struct.pack("<IHHIIHH", 16, 1, 2, 44_100, BYTES_PER_SECOND, 4, 16)
    return b"RIFF" + struct.pack("<I", 36 + data_bytes) + b"WAVE" + fmt + b"data" + struct.pack("<I", data_bytes)


def _mark(stamp: str, index: int) -> bytes:
    return f"uia {stamp} {index}".encode("ascii")


def unique_wav(stamp: str, index: int, seconds: int) -> bytes:
    """A valid RIFF/WAVE of seconds of near silence whose first samples hold stamp and index: unique per run and file."""
    size = seconds * BYTES_PER_SECOND
    mark = _mark(stamp, index)[:size]
    return _header(size) + mark + b"\x00" * (size - len(mark))


def big_wav(seconds: int) -> bytes:
    """unique_wav without a stamp: seconds × 176 400 bytes plus the 44-byte header."""
    return unique_wav("", 0, seconds)


def write_unique_wav(path: Path, stamp: str, index: int, seconds: int) -> None:
    """unique_wav written to path in 1 MiB pieces, so a large file is never held whole."""
    size = seconds * BYTES_PER_SECOND
    mark = _mark(stamp, index)[:size]
    with path.open("wb") as f:
        f.write(_header(size))
        f.write(mark)
        left = size - len(mark)
        zeros = b"\x00" * 1_048_576
        while left > 0:
            n = min(left, len(zeros))
            f.write(zeros[:n])
            left -= n


def jobs_of(queue_text: str) -> list[dict]:
    """The jobs of a media_transfers.json text; [] when it does not parse."""
    try:
        data = json.loads(queue_text)
    except ValueError:
        return []
    jobs = data.get("jobs") if isinstance(data, dict) else None
    return [j for j in jobs if isinstance(j, dict)] if isinstance(jobs, list) else []


def confirmed_of(jobs: list[dict], album: str) -> int:
    """The bytes confirmed by the server, summed over the jobs of album (by albumName)."""
    return sum(int(j.get("confirmed") or 0) for j in jobs if j.get("albumName") == album)


def states_of(jobs: list[dict], album: str) -> list[str]:
    """The states of the jobs of album, in queue order."""
    return [str(j.get("state")) for j in jobs if j.get("albumName") == album]


# ── Phone ────────────────────────────────────────────────────────────────


def push_tracks(d: Device, folder: str, stamp: str, seconds: int, count: int) -> list[str]:
    """Writes count unique WAV files of seconds each into folder; returns their names."""
    if not is_own_odoo_dir(folder):
        raise UiError(tr(f"refus d'écrire dans {folder!r}", f"refusing to write into {folder!r}"))
    d.shell("mkdir", "-p", shlex.quote(folder))
    names = []
    with tempfile.TemporaryDirectory() as tmp:
        for i in range(1, count + 1):
            name = f"{i:02d} Piste.wav"
            local = Path(tmp) / f"{i}.wav"
            write_unique_wav(local, stamp, i, seconds)
            d.adb("push", str(local), f"{folder}/{name}", timeout=max(60, seconds))
            names.append(name)
    return names


def remove_odoo_dir(d: Device, path: str) -> None:
    """Deletes path and what it holds; UiError, and nothing run, when path is not one odoo_dir gives."""
    if not is_own_odoo_dir(path):
        raise UiError(tr(f"refus de supprimer {path!r}", f"refusing to delete {path!r}"))
    d.shell("rm", "-rf", shlex.quote(path))


def queue(d: Device) -> list[dict]:
    """The transfer queue as the app persisted it (run-as: a debug build); [] when unreadable."""
    return jobs_of(d.shell("run-as", PACKAGE, "cat", QUEUE_FILE, check=False))
