"""Offline tests of the media_odoo scenario and its helpers: no phone, no adb.

The ids and labels are checked against src/i18n/fr.ts and the
components, so a renamed string fails here before a run. The queue texts
are invented, shaped like media_transfers.json.
"""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
os.environ["UIA_LANG"] = "fr"

from test_media_library import fr_value  # noqa: E402

from scenarios import DEFAULT, SCENARIOS  # noqa: E402
from scenarios import media_odoo as scenario  # noqa: E402
from uia import media_odoo  # noqa: E402

APP = ROOT.parent
STAMP = "20261226-101500"


def source(*parts: str) -> str:
    return APP.joinpath(*parts).read_text(encoding="utf-8")


class NamesTest(unittest.TestCase):
    def test_album_name_is_ascii_and_typable(self):
        name = media_odoo.album_name(STAMP)
        self.assertEqual(name, "UIA media odoo 20261226-101500")
        self.assertTrue(name.isascii())
        self.assertNotRegex(name, r"[\"'`$\\]")

    def test_own_folders_only(self):
        self.assertTrue(media_odoo.is_own_odoo_dir(media_odoo.odoo_dir(STAMP)))
        self.assertTrue(media_odoo.is_own_odoo_dir(media_odoo.odoo_dir(STAMP, " (2)")))
        self.assertTrue(media_odoo.is_own_odoo_dir(media_odoo.odoo_dir(STAMP + "-r")))
        for path in (
            "/sdcard/Music/x",
            "/sdcard/Music",
            media_odoo.odoo_dir(STAMP) + "/..",
            media_odoo.odoo_dir(STAMP) + "/a",
            "/sdcard/Music/UIA media 20261226-101500",
            media_odoo.odoo_dir("2026"),
            media_odoo.odoo_dir(STAMP, " (2)/x"),
        ):
            self.assertFalse(media_odoo.is_own_odoo_dir(path), path)


class WavTest(unittest.TestCase):
    def test_big_wav_size_and_head(self):
        data = media_odoo.big_wav(1)
        self.assertEqual(len(data), 176_444)
        self.assertEqual(data[:4], b"RIFF")
        self.assertEqual(data[8:12], b"WAVE")
        self.assertEqual(int.from_bytes(data[40:44], "little"), 176_400)

    def test_unique_wavs_differ_per_index_and_stay_wave(self):
        a = media_odoo.unique_wav(STAMP, 1, 1)
        b = media_odoo.unique_wav(STAMP, 2, 1)
        self.assertNotEqual(a, b)
        for data in (a, b):
            self.assertEqual(data[:4] + data[8:12], b"RIFFWAVE")
        self.assertNotEqual(a, media_odoo.unique_wav("20261226-101501", 1, 1))

    def test_the_file_written_equals_the_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "x.wav"
            media_odoo.write_unique_wav(path, STAMP, 3, 7)
            self.assertEqual(path.read_bytes(), media_odoo.unique_wav(STAMP, 3, 7))


class QueueTest(unittest.TestCase):
    def test_confirmed_and_states_of_an_album(self):
        text = json.dumps(
            {
                "version": 1,
                "jobs": [
                    {"albumName": "A", "confirmed": 5, "state": "running"},
                    {"albumName": "A", "confirmed": 7, "state": "queued"},
                    {"albumName": "B", "confirmed": 100, "state": "done"},
                ],
            }
        )
        jobs = media_odoo.jobs_of(text)
        self.assertEqual(media_odoo.confirmed_of(jobs, "A"), 12)
        self.assertEqual(media_odoo.states_of(jobs, "A"), ["running", "queued"])
        self.assertEqual(media_odoo.jobs_of("run-as: package not debuggable"), [])


class LabelsTest(unittest.TestCase):
    def test_labels_are_the_app_strings(self):
        self.assertEqual(media_odoo.UP_TO_DATE, fr_value("media.odoo.label.up_to_date"))
        self.assertEqual(media_odoo.DONE, fr_value("media.odoo.job.done"))
        self.assertEqual(media_odoo.PAIR_TEXT, fr_value("media.odoo.pair_required"))
        self.assertTrue(fr_value("media.odoo.no_module").startswith(media_odoo.NO_MODULE_START))
        self.assertTrue(fr_value("media.odoo.download.new").startswith(media_odoo.NEW_FOLDER_START))
        self.assertEqual(media_odoo.OPEN_LABEL, fr_value("media.odoo.albums.open_named"))

    def test_ids_exist_in_the_components(self):
        components = "".join(
            source("src", "components", "media", *p)
            for p in (
                ("album", "media_album_component.ts"),
                ("albums", "media_albums_component.ts"),
                ("odoo", "media_odoo_component.ts"),
                ("odoo", "media_share_sheet_component.ts"),
                ("odoo_albums", "media_odoo_albums_component.ts"),
                ("transfers", "media_transfers_component.ts"),
            )
        )
        for rid in (
            media_odoo.ALBUM_ODOO_ID,
            media_odoo.SEND_ID,
            media_odoo.LABEL_ID,
            media_odoo.PAIR_ID,
            media_odoo.ALBUMS_ODOO_ID,
            media_odoo.DOWNLOAD_GO_ID,
            media_odoo.TRANSFERS_ID,
        ):
            self.assertIn(f'id="{rid}"', components, rid)
        self.assertIn("'media-share-scope-' + s", components)
        self.assertIn('id="media-share-confirm"', components)
        self.assertIn("'media-transfer-' + b.batchId", components)

    def test_the_queue_file_is_the_native_one(self):
        java = source("android", "app", "src", "main", "java", "ca", "erplibre", "home", "media", "TransferQueue.java")
        self.assertIn('FILE = "media_transfers.json"', java)
        self.assertTrue(media_odoo.QUEUE_FILE.endswith("/media_transfers.json"))


class RegistryTest(unittest.TestCase):
    def test_registered_and_run_by_default(self):
        self.assertIs(SCENARIOS["media_odoo"], scenario)
        self.assertIn("media_odoo", DEFAULT)
        self.assertEqual(scenario.CHECKS, ("envoyer", "telecharger", "reprise"))
        self.assertEqual(scenario.TITLE[0], "Média et Odoo : envoi, téléchargement, reprise")
        names = list(SCENARIOS)
        self.assertEqual(names.index("media_odoo"), names.index("media_import") + 1)


if __name__ == "__main__":
    unittest.main()
