"""Offline tests of the call parsers of dumpsys and logcat: no phone, no adb.

The fixtures dumpsys_telecom.txt, dumpsys_services.txt, dumpsys_audio.txt
and dumpsys_notification_call.txt are written by hand in the shape of
Android 15 (API 35); their ids, pids and times are invented.
"""

from __future__ import annotations

import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
# The messages these tests read are the French ones, whatever UIA_LANG the shell exports.
os.environ["UIA_LANG"] = "fr"

from uia import dumpsys_call  # noqa: E402
from uia.device import PACKAGE  # noqa: E402
from uia.notifications import parse_notifications  # noqa: E402

FIXTURES = Path(__file__).resolve().parent / "fixtures"


def fixture(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


class TelecomTest(unittest.TestCase):
    def test_calls_once_each_with_state_and_self_managed(self):
        calls = dumpsys_call.telecom_calls(fixture("dumpsys_telecom.txt"))
        self.assertEqual(
            calls,
            [
                {"id": "TC@7", "state": "ACTIVE", "self_managed": True, "package": PACKAGE},
                {"id": "TC@8", "state": "RINGING", "self_managed": False, "package": "com.android.phone"},
            ],
        )

    def test_app_calls(self):
        calls = dumpsys_call.telecom_calls(fixture("dumpsys_telecom.txt"))
        self.assertEqual([c["id"] for c in dumpsys_call.app_calls(calls)], ["TC@7"])

    def test_long_property_name_and_nothing(self):
        text = (
            "  [Call id=TC@2, state=ON_HOLD, tpac=ComponentInfo{ca.erplibre.home/x},"
            " prop=[Properties: PROPERTY_SELF_MANAGED]]"
        )
        self.assertEqual(
            dumpsys_call.telecom_calls(text),
            [{"id": "TC@2", "state": "ON_HOLD", "self_managed": True, "package": PACKAGE}],
        )
        self.assertEqual(dumpsys_call.telecom_calls("TelecomSystem\n  mCallsManager:\n    mCalls:\n"), [])


class ServicesTest(unittest.TestCase):
    def test_call_service_types(self):
        text = fixture("dumpsys_services.txt")
        self.assertEqual(dumpsys_call.fgs_types(text, PACKAGE, dumpsys_call.CALL_SERVICE), {"phoneCall", "microphone"})

    def test_package_union(self):
        self.assertEqual(
            dumpsys_call.fgs_types(fixture("dumpsys_services.txt"), PACKAGE),
            {"phoneCall", "microphone", "specialUse"},
        )
        self.assertEqual(dumpsys_call.fgs_types(fixture("dumpsys_services.txt"), "org.example.other"), set())

    def test_hex_without_prefix_and_unknown_bits(self):
        text = (
            "  * ServiceRecord{1 u0 ca.erplibre.home/.call.CallForegroundService c:ca.erplibre.home}\n"
            "    isForeground=true foregroundId=9301 types=00000004 foregroundNoti=Notification(channel=x)\n"
            "  * ServiceRecord{2 u0 ca.erplibre.home/.Other}\n"
            "    isForeground=true foregroundId=1 types=0x00100000 foregroundNoti=Notification(channel=y)\n"
            "  * ServiceRecord{3 u0 ca.erplibre.home/.Idle}\n"
            "    isForeground=false foregroundId=0 types=0x00000080 foregroundNoti=null\n"
        )
        self.assertEqual(dumpsys_call.fgs_types(text, PACKAGE, dumpsys_call.CALL_SERVICE), {"phoneCall"})
        self.assertEqual(dumpsys_call.fgs_types(text, PACKAGE), {"phoneCall", "0x100000"})


class AudioTest(unittest.TestCase):
    def test_mode(self):
        self.assertEqual(dumpsys_call.audio_mode(fixture("dumpsys_audio.txt")), "MODE_IN_COMMUNICATION")
        self.assertEqual(dumpsys_call.audio_mode("Audio mode:\n- Requested mode = MODE_NORMAL\n"), "MODE_NORMAL")
        self.assertEqual(dumpsys_call.audio_mode("  mMode=MODE_IN_CALL\n"), "MODE_IN_CALL")
        self.assertEqual(dumpsys_call.audio_mode("nothing here"), "")

    def test_communication_device(self):
        self.assertEqual(dumpsys_call.communication_device(fixture("dumpsys_audio.txt")), "speaker")
        self.assertIsNone(dumpsys_call.communication_device("Active communication device: None\n"))
        self.assertEqual(
            dumpsys_call.communication_device(
                "Applied Preferred communication device: AudioDeviceAttributes: role:output type:bt_sco addr:***\n"
            ),
            "bt_sco",
        )
        self.assertIsNone(dumpsys_call.communication_device("no broker"))

    def test_route_and_device(self):
        self.assertTrue(dumpsys_call.device_matches_route("speaker", "speaker"))
        self.assertTrue(dumpsys_call.device_matches_route("earpiece", "earpiece"))
        self.assertTrue(dumpsys_call.device_matches_route("bluetooth", "bt_sco"))
        self.assertTrue(dumpsys_call.device_matches_route("wired", "headset"))
        self.assertTrue(dumpsys_call.device_matches_route("wired", "headphone"))
        self.assertFalse(dumpsys_call.device_matches_route("wired", "wired_headset"))
        self.assertFalse(dumpsys_call.device_matches_route("earpiece", "speaker"))
        self.assertFalse(dumpsys_call.device_matches_route("speaker", None))
        self.assertFalse(dumpsys_call.device_matches_route("other", "speaker"))


class NotificationTest(unittest.TestCase):
    def setUp(self):
        self.records = parse_notifications(fixture("dumpsys_notification_call.txt"))

    def test_category_is_read(self):
        self.assertEqual([r.category for r in self.records], ["call", "call", "missed_call", "call"])

    def test_call_notifications_of_the_app(self):
        calls = dumpsys_call.call_notifications(self.records)
        self.assertEqual(
            [(r.id, r.channel) for r in calls], [(9302, "chat_call_incoming"), (9301, "chat_call_ongoing")]
        )
        self.assertEqual([r.id for r in dumpsys_call.call_notifications(self.records, "chat_call_incoming")], [9302])
        self.assertEqual(dumpsys_call.call_notifications(self.records, "chat_call_silent"), [])

    def test_missed(self):
        self.assertEqual([r.id for r in dumpsys_call.missed_notifications(self.records)], [9303])

    def test_incoming_has_answer_and_decline(self):
        (incoming,) = dumpsys_call.call_notifications(self.records, "chat_call_incoming")
        self.assertEqual(incoming.actions, ["Refuser", "Répondre"])


class LogTest(unittest.TestCase):
    LOG = (
        "--------- beginning of main\n"
        '12-27 10:00:00.100  4321  4321 I ErplibreCall: [call] {"kind":"speakerphone","guard":3,"on":false,'
        '"route":"earpiece","by":"telecom","t":1798300000100}\n'
        "12-27 10:00:00.200  4321  4400 I Capacitor/Console: File: https://localhost/assets/x.js - Line 1 - Msg: "
        '[call] {"kind":"joined","t":1798300000200,"channelId":42}\n'
        "12-27 10:00:00.300  4321  4321 I ErplibreCall: [call] {not json}\n"
        '12-27 10:00:01.000  4321  4321 I ErplibreCall: [call] {"kind":"speakerphone","guard":3,"on":true,'
        '"route":"speaker","by":"corrected","t":1798300001000}\n'
        "12-27 10:00:02.000  4321  4321 I ErplibreCall: [call] [1, 2]\n"
    )

    def test_call_lines(self):
        lines = dumpsys_call.call_lines(self.LOG)
        self.assertEqual([line["kind"] for line in lines], ["speakerphone", "joined", "speakerphone"])
        self.assertEqual(lines[1]["channelId"], 42)

    def test_speaker_lines_and_problems(self):
        speaker = dumpsys_call.speaker_lines(self.LOG)
        self.assertEqual([(s["route"], s["by"]) for s in speaker], [("earpiece", "telecom"), ("speaker", "corrected")])
        self.assertEqual(dumpsys_call.speaker_problems(speaker), [])
        bad = speaker + [{"kind": "speakerphone", "route": "earpiece", "by": "ineffective", "on": True}]
        self.assertEqual(len(dumpsys_call.speaker_problems(bad)), 1)
        limit = [{"kind": "speakerphone", "route": "speaker", "by": "limit", "on": False}]
        self.assertEqual(len(dumpsys_call.speaker_problems(limit)), 1)

    def test_notification_errors(self):
        log = (
            "12-27 10:00:00.000  4321  4321 E AndroidRuntime: java.lang.IllegalArgumentException: x\n"
            "12-27 10:00:00.000  4321  4321 W NotificationService: Not posting: java.lang.IllegalArgumentException: "
            "Invalid notification (ca.erplibre.home)\n"
            "12-27 10:00:00.000   999   999 W NotificationService: java.lang.IllegalArgumentException: "
            "org.example.other\n"
        )
        self.assertEqual(len(dumpsys_call.notification_errors(log, PACKAGE)), 1)
        self.assertEqual(dumpsys_call.notification_errors("all quiet", PACKAGE), [])

    def test_notification_errors_of_the_app_process(self):
        log = (
            "12-27 10:00:00.000  4321  4321 E AndroidRuntime: java.lang.IllegalArgumentException: bad style\n"
            "12-27 10:00:00.000  4321  4321 E AndroidRuntime: \tat android.app.NotificationManager.notifyAsUser(x)\n"
            "12-27 10:00:00.000   777   777 E AndroidRuntime: java.lang.IllegalArgumentException: y\n"
            "12-27 10:00:00.000   777   777 E AndroidRuntime: \tat android.app.NotificationManager.notifyAsUser(x)\n"
        )
        self.assertEqual(len(dumpsys_call.notification_errors(log, PACKAGE, pid=4321)), 1)
        self.assertEqual(dumpsys_call.notification_errors(log, PACKAGE), [])


if __name__ == "__main__":
    unittest.main()
