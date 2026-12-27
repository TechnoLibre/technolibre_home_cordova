"""A call goes on for two minutes with the screen off: the peer keeps receiving, the server keeps the session.

Needs what every call scenario needs (call_common).

Checks, in order; each runs only once every check before it passed:

- ``call_up``: the phone calls the peer in their direct chat, the peer
  answers;
- ``audio_with_screen_off``: the screen is turned off (KEYCODE_SLEEP);
  for two minutes, every 30 s, the peer's inbound audio packets grow as
  audio both ways asks (call_common.audio_verdict; energy too unless
  the app runs on an emulator). The screen is woken afterwards;
- ``session_kept``: the server still holds the app's rtc session. The
  peer's user pings the direct chat (``/discuss/channel/ping``) asking
  about that session, with no session of its own to refresh: the server
  first removes every session of the chat idle for 75 s, then lists the
  app's among the current ones, not among the removed. The app's ping
  every 30 s is what keeps it. The rtc sessions themselves are readable
  by administrators only; the ping reads them for a member.

Writes on the server: the call. A phone with a secure lock screen asks
the person to unlock it after the check.
"""

from __future__ import annotations

import time

from scenarios import call_common
from scenarios.call_common import CallRun
from uia.errors import UiError
from uia.lang import tr

NAME = "call_screen_off"
TITLE = ("Appel écran éteint", "Call with the screen off")

CHECKS = ("call_up", "audio_with_screen_off", "session_kept")

SCREEN_OFF = 120  # seconds the screen stays off
STEP = 30  # seconds between two reads of the peer's counters
PING_ROUTE = "/discuss/channel/ping"
KEYCODE_SLEEP = 223


def run(ctx) -> None:
    run_ = CallRun(ctx)
    state = {"session": 0}

    def call_up() -> None:
        state["session"] = run_.phone_in_call(run_.peer, run_.direct_chat_id())

    def screen_off() -> None:
        run_.d.keyevent(KEYCODE_SLEEP)
        try:
            previous = call_common.peer_totals(run_.peer.stats())
            for step in range(SCREEN_OFF // STEP):
                time.sleep(STEP)
                current = call_common.peer_totals(run_.peer.stats())
                problem = call_common.audio_verdict(
                    previous, current, STEP, need_energy=not call_common.is_emulator(run_.d.serial)
                )
                if problem:
                    raise UiError(
                        tr(f"après {(step + 1) * STEP} s : {problem}", f"after {(step + 1) * STEP} s: {problem}")
                    )
                previous = current
        finally:
            if not run_.d.wake_and_unlock():
                ctx.manual(tr("déverrouiller le téléphone", "unlock the phone"))

    def kept() -> None:
        session, channel = state["session"], run_.direct_chat_id()
        answer = run_.peer_client.route(PING_ROUTE, {"channel_id": channel, "check_rtc_session_ids": [session]})
        sessions = call_common.ping_sessions(answer, channel)
        if sessions is None:
            raise UiError(tr(f"{PING_ROUTE} : réponse illisible", f"{PING_ROUTE}: unreadable answer"))
        current, removed = sessions
        if session in removed or session not in current:
            raise UiError(tr(f"session {session} supprimée par le serveur", f"session {session} removed by the server"))
        ctx.log(
            tr(
                f"session {session} gardée parmi {sorted(current)}",
                f"session {session} kept among {sorted(current)}",
            )
        )

    call_common.run_steps(ctx, run_, list(zip(CHECKS, (call_up, screen_off, kept), strict=True)), gates=len(CHECKS))
