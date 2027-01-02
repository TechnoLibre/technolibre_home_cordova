"""Wi-Fi off for 5 s in a call: the call recovers within 60 s without leaving, the bus closes and opens again.

Needs what every call scenario needs (call_common), adb over USB (a
serial ``host:port`` would lose adb with the Wi-Fi: every check is then
skipped) and no other network that keeps the phone online (mobile data,
the emulator's own network) or the bus never closes.

Checks, in order; each runs only once every check before it passed:

- ``call_up``: the phone calls the peer in their direct chat, the peer
  answers; the call screen is opened and the account's bus
  diagnostics read (__erplibreBusDiagnostics);
- ``recovered``: ``svc wifi disable``, 5 s, ``svc wifi enable``; within
  60 s the call screen no longer reads « Reconnexion… », Telecom shows
  the app's call ACTIVE and the app's session is still in the peer's
  call (the app never left);
- ``audio_after_recovery``: 10 s of audio both ways (call_common);
- ``bus_closed_and_reopened``: the account's bus recorded, after the
  first reading, a ``close`` and then an ``open`` event, and its
  reconnect count grew by one at least.

Wi-Fi is turned back on at the end whatever happened. Writes on the
server: the call.
"""

from __future__ import annotations

import time

from scenarios import call_common
from scenarios.call_common import CallRun
from uia import webview_stats
from uia.errors import ScenarioSkipped, UiError
from uia.lang import tr

NAME = "call_reconnect"
TITLE = ("Appel qui se reconnecte après une coupure Wi-Fi", "Call reconnecting after a Wi-Fi cut")

CHECKS = ("call_up", "recovered", "audio_after_recovery", "bus_closed_and_reopened")

WIFI_OFF = 5  # seconds without Wi-Fi
RECOVERY = 60  # seconds the app keeps a reconnecting call (callProtocol)


def bus_of(run_: CallRun) -> dict | None:
    """The account's bus diagnostics on the app's page, None without a development build."""
    rows = webview_stats.bus_diagnostics(run_.d)
    row = webview_stats.bus_row(rows, run_.config_id) if rows is not None else None
    return row["diag"] if row else None


def last_event_at(diag: dict) -> float:
    events = diag.get("events") if isinstance(diag.get("events"), list) else []
    return max((float(e.get("at") or 0) for e in events if isinstance(e, dict)), default=0.0)


def run(ctx) -> None:
    if ctx.device.is_tcp:
        reason = tr("adb par le réseau : couper le Wi-Fi couperait adb", "adb over the network: cutting Wi-Fi cuts adb")
        for name in CHECKS:
            ctx.check(name, call_common.skipper(reason))
        return
    run_ = CallRun(ctx)
    state = {"session": 0, "diag": None}

    def call_up() -> None:
        state["session"] = run_.phone_in_call(run_.peer, run_.direct_chat_id())
        run_.open_call_screen()
        state["diag"] = bus_of(run_)

    def wifi(on: bool) -> None:
        run_.d.shell("svc", "wifi", "enable" if on else "disable")

    def recovered() -> None:
        run_.undo.append((tr("rallumer le Wi-Fi", "turn Wi-Fi back on"), lambda: wifi(True)))
        wifi(False)
        time.sleep(WIFI_OFF)
        wifi(True)

        def back() -> bool:
            if run_.d.find(text=call_common.RECONNECTING) is not None:
                return False
            calls = run_.telecom_app_calls()
            if len(calls) != 1 or calls[0]["state"] != "ACTIVE":
                return False
            return state["session"] in call_common.other_sessions(run_.peer.state())

        call_common.wait_until(tr("appel rétabli", "call recovered"), back, RECOVERY, 2.0)

    def bus() -> None:
        before = state["diag"]
        after = bus_of(run_)
        if before is None or after is None:
            raise ScenarioSkipped(
                tr(
                    "__erplibreBusDiagnostics illisible : version de développement seulement",
                    "__erplibreBusDiagnostics unreadable: development builds only",
                )
            )
        kinds = webview_stats.events_since(after, last_event_at(before))
        if "close" not in kinds or "open" not in kinds[kinds.index("close") :]:
            raise UiError(
                tr(
                    f"évènements du bus depuis la coupure : {kinds} (un autre réseau est-il resté ouvert ?)",
                    f"bus events since the cut: {kinds} (did another network stay up?)",
                )
            )
        grown = int(after.get("reconnects") or 0) - int(before.get("reconnects") or 0)
        if grown < 1:
            raise UiError(tr(f"reconnexions : +{grown}", f"reconnects: +{grown}"))
        ctx.log(tr(f"bus : {kinds}, reconnexions +{grown}", f"bus: {kinds}, reconnects +{grown}"))

    call_common.run_steps(
        ctx,
        run_,
        list(
            zip(
                CHECKS,
                (call_up, recovered, lambda: run_.assert_audio_both_ways(run_.peer, seconds=10), bus),
                strict=True,
            )
        ),
        gates=len(CHECKS),
    )
