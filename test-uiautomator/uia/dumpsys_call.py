"""What Android says of the app's call: Telecom, the foreground service, the audio mode and route, the logs.

Pure parsers of command outputs, each fed what the scenario read:

- telecom_calls: ``dumpsys telecom``, each ``[Call id=…, state=…, …]``
  line once (the dump repeats a call in several sections), with its
  state, whether its properties hold ``self_mng`` (PROPERTY_SELF_MANAGED)
  and the package of its ConnectionService;
- fgs_types: ``dumpsys activity services <package>``, the types of the
  foreground services (``types=`` is the hex of
  ServiceInfo.FOREGROUND_SERVICE_TYPE_* bits);
- audio_mode, communication_device: ``dumpsys audio``, the mode
  AudioService applies (``- Actual mode = …``) and the device of
  AudioDeviceBroker's communication route (``Active communication
  device: AudioDeviceAttributes: … type:<name> …``), which Telecom and
  the WebView select from Android 12 on;
- call_notifications, missed_notifications: the records of
  notifications.parse_notifications that the app posts for a call;
- call_lines, speaker_lines: the ``[call] {json}`` lines of logcat,
  written by CallSpeakerGuard (tag ErplibreCall) and by the page's dev
  call service (through Capacitor/Console);
- notification_errors: an IllegalArgumentException NotificationManager
  threw for the app.
"""

from __future__ import annotations

import json
import re

from .device import PACKAGE
from .notifications import NotificationRecord

#: The app's call service (AndroidManifest.xml, foregroundServiceType="phoneCall|microphone").
CALL_SERVICE = f"{PACKAGE}/{PACKAGE}.call.CallForegroundService"

#: CallNotifier's channels and notification ids.
CHANNEL_INCOMING = "chat_call_incoming"
CHANNEL_SILENT = "chat_call_silent"
CHANNEL_ONGOING = "chat_call_ongoing"
ID_ONGOING, ID_INCOMING, ID_MISSED = 9301, 9302, 9303

#: ServiceInfo.FOREGROUND_SERVICE_TYPE_* bits, by the names the manifest uses.
FGS_TYPE_NAMES = {
    0x1: "dataSync",
    0x2: "mediaPlayback",
    0x4: "phoneCall",
    0x8: "location",
    0x10: "connectedDevice",
    0x20: "mediaProjection",
    0x40: "camera",
    0x80: "microphone",
    0x100: "health",
    0x200: "remoteMessaging",
    0x400: "systemExempted",
    0x800: "shortService",
    0x1000: "fileManagement",
    0x2000: "mediaProcessing",
    0x40000000: "specialUse",
}

#: The device types of each route name of CallSpeakerGuard's lines, as AudioDeviceAttributes prints
#: them (AudioSystem.getOutputDeviceName): a wired headset is ``headset``, wired headphones ``headphone``.
ROUTE_DEVICES = {
    "earpiece": ("earpiece",),
    "speaker": ("speaker", "speaker_safe"),
    "wired": ("headset", "headphone", "usb_headset", "usb_device", "line"),
    "bluetooth": ("bt_sco", "bt_sco_hs", "bt_sco_carkit", "ble_headset", "bt_a2dp"),
}

#: CallSpeakerGuard's verdicts that say the flag stayed wrong.
SPEAKER_BAD = ("ineffective", "limit")

LINE_PREFIX = "[call] "

_CALL_ID = re.compile(r"\[Call id=([^,\s\]]+)")
_CALL_STATE = re.compile(r"\bstate=([A-Z_]+)")
_CALL_TPAC = re.compile(r"\btpac=ComponentInfo\{([^/}\s]+)/")
_SERVICE_RE = re.compile(r"^\s*\* ServiceRecord\{\S+ u\d+ (\S+?)(?:\s|\})")
_FG_TYPES = re.compile(r"\bisForeground=true\b.*?\b(?:types|foregroundServiceType)=(?:0x)?([0-9A-Fa-f]+)")
_ACTUAL_MODE = re.compile(r"^\s*-\s*Actual mode\s*=\s*(MODE_\w+)", re.M)
_REQUESTED_MODE = re.compile(r"^\s*-\s*Requested mode\s*=\s*(MODE_\w+)", re.M)
_M_MODE = re.compile(r"\bmMode=(MODE_\w+)")
_LOG_PID = re.compile(r"^\S+\s+\S+\s+(\d+)\s+\d+\s")


def telecom_calls(text: str) -> list[dict]:
    """The calls of a ``dumpsys telecom`` output, each once in the order first printed.

    Each is ``{id, state, self_managed, package}``; package is the one of
    the target phone account's ConnectionService, "" when not printed.
    """
    calls: list[dict] = []
    seen: set[str] = set()
    for line in text.splitlines():
        m = _CALL_ID.search(line)
        if not m or m.group(1) in seen:
            continue
        rest = line[m.end() :]
        state = _CALL_STATE.search(rest)
        if not state:
            continue
        seen.add(m.group(1))
        tpac = _CALL_TPAC.search(rest)
        calls.append(
            {
                "id": m.group(1),
                "state": state.group(1),
                "self_managed": "self_mng" in rest or "PROPERTY_SELF_MANAGED" in rest,
                "package": tpac.group(1) if tpac else "",
            }
        )
    return calls


def app_calls(calls: list[dict], package: str = PACKAGE) -> list[dict]:
    """The calls of telecom_calls whose ConnectionService is package's."""
    return [c for c in calls if c["package"] == package]


def _full_component(component: str) -> str:
    if "/" in component:
        pkg, cls = component.split("/", 1)
        if cls.startswith("."):
            return f"{pkg}/{pkg}{cls}"
    return component


def _type_names(bits: int) -> set[str]:
    names = set()
    for bit in range(32):
        value = 1 << bit
        if bits & value:
            names.add(FGS_TYPE_NAMES.get(value, hex(value)))
    return names


def fgs_types(text: str, package: str, component: str | None = None) -> set[str]:
    """The foreground service types of package's services in foreground, by name; only component's when given.

    component is full (``pkg/pkg.Class``); an unknown bit is named by its
    hex value. A service not in the foreground counts for nothing.
    """
    names: set[str] = set()
    current = ""
    for line in text.splitlines():
        m = _SERVICE_RE.match(line)
        if m:
            current = _full_component(m.group(1))
            continue
        if not current.startswith(f"{package}/") or (component and current != component):
            continue
        fg = _FG_TYPES.search(line)
        if fg:
            names |= _type_names(int(fg.group(1), 16))
    return names


def audio_mode(text: str) -> str:
    """The audio mode of a ``dumpsys audio`` output (``MODE_IN_COMMUNICATION``…), "" when not printed.

    The mode AudioService applies (``Actual mode``) wins over the one
    requested; an older dump's ``mMode=`` serves when neither is printed.
    """
    for pattern in (_ACTUAL_MODE, _REQUESTED_MODE, _M_MODE):
        m = pattern.search(text)
        if m:
            return m.group(1)
    return ""


def communication_device(text: str) -> str | None:
    """The type of the communication device of a ``dumpsys audio`` output (``speaker``…), None when none.

    The active device wins over the applied preferred one; ``None`` or
    ``null`` after the label reads as no device.
    """
    for label in ("Active communication device:", "Applied Preferred communication device:"):
        for line in text.splitlines():
            if label not in line:
                continue
            value = line.split(label, 1)[1].strip()
            if not value or value in ("None", "null"):
                return None
            m = re.search(r"\btype:\s*(\S+)", value)
            return m.group(1) if m else None
    return None


def device_matches_route(route: str, device: str | None) -> bool:
    """Whether the communication device is one of the route's (ROUTE_DEVICES)."""
    return device is not None and device in ROUTE_DEVICES.get(route, ())


def call_notifications(records: list[NotificationRecord], channel: str | None = None) -> list[NotificationRecord]:
    """The app's records of category ``call``, on channel when given."""
    return [
        r
        for r in records
        if r.package == PACKAGE and r.category == "call" and (channel is None or r.channel == channel)
    ]


def missed_notifications(records: list[NotificationRecord]) -> list[NotificationRecord]:
    """The app's missed-call records (category ``missed_call``, id ID_MISSED)."""
    return [r for r in records if r.package == PACKAGE and r.category == "missed_call" and r.id == ID_MISSED]


def call_lines(logcat: str) -> list[dict]:
    """The JSON objects of the ``[call] {…}`` lines of logcat, in order; a line that is no object is skipped."""
    lines: list[dict] = []
    for line in logcat.splitlines():
        at = line.find(LINE_PREFIX)
        if at < 0:
            continue
        try:
            value = json.loads(line[at + len(LINE_PREFIX) :].strip())
        except ValueError:
            continue
        if isinstance(value, dict):
            lines.append(value)
    return lines


def speaker_lines(logcat: str) -> list[dict]:
    """The ``speakerphone`` lines of CallSpeakerGuard (``{guard, on, route, by, t}``), in order."""
    return [line for line in call_lines(logcat) if line.get("kind") == "speakerphone"]


def speaker_problems(lines: list[dict]) -> list[dict]:
    """The speaker lines whose verdict says the flag stayed wrong (SPEAKER_BAD)."""
    return [line for line in lines if line.get("by") in SPEAKER_BAD]


def notification_errors(logcat: str, package: str = PACKAGE, pid: int | None = None) -> list[str]:
    """The logcat lines of an IllegalArgumentException NotificationManager threw for package.

    A line counts when it names the exception, a Notification class and
    package; or, with pid, when the process pid logged the exception and
    one of its next eight lines is a NotificationManager frame.
    """
    rows = logcat.splitlines()
    found: list[str] = []
    for index, line in enumerate(rows):
        if "IllegalArgumentException" not in line:
            continue
        if package in line and "Notification" in line:
            found.append(line)
            continue
        if pid is None:
            continue
        m = _LOG_PID.match(line)
        if not m or int(m.group(1)) != pid:
            continue
        for following in rows[index + 1 : index + 9]:
            fm = _LOG_PID.match(following)
            if fm and int(fm.group(1)) == pid and "NotificationManager" in following:
                found.append(line)
                break
    return found
