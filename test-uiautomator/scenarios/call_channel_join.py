"""A call in the public « Bench channel » never rings the phone: the conversation shows « Rejoindre », which joins it.

Needs what every call scenario needs (call_common), the phone's user a
member of « Bench channel » (the bench's template).

Checks, in order; each runs only once every check before it passed:

- ``no_ring``: the peer starts the channel's call; for 15 s the app
  posts no call notification (incoming nor silent), shows no ringing
  overlay, and the server holds no invitation for the phone;
- ``join_pill``: the channel's conversation shows the « Rejoindre » pill
  in place of the call buttons;
- ``joined``: the pill tapped, the app's session shows in the peer's call
  within 30 s and audio flows both ways for 10 s.

Writes on the server: the channel's call.
"""

from __future__ import annotations

import time

from scenarios import call_common
from scenarios.call_common import PUBLIC_CHANNEL, CallRun
from uia import dumpsys_call
from uia.errors import UiError
from uia.lang import tr

NAME = "call_channel_join"
TITLE = ("Appel d'un canal : rejoindre sans sonnerie", "Channel call: join without a ring")

CHECKS = ("no_ring", "join_pill", "joined")

QUIET_WINDOW = 15  # seconds the phone must stay silent


def run(ctx) -> None:
    run_ = CallRun(ctx)
    state = {"channel": 0, "known": set()}

    def no_ring() -> None:
        channel = state["channel"] = run_.channel_id(PUBLIC_CHANNEL)
        run_.peer.open(channel)
        run_.peer.call(channel)
        state["known"] = set(call_common.other_sessions(run_.peer.state()))
        deadline = time.monotonic() + QUIET_WINDOW
        while time.monotonic() < deadline:
            if run_.d.find(text=call_common.ANSWER, class_name="Button") is not None:
                raise UiError(tr("l'app sonne pour un appel de canal", "the app rings for a channel call"))
            records = dumpsys_call.call_notifications(run_.records())
            if records:
                raise UiError(
                    tr(f"notification d'appel : {records[0].short()}", f"call notification: {records[0].short()}")
                )
            time.sleep(3.0)
        if run_.inviting_session(channel):
            raise UiError(tr("le serveur invite le téléphone", "the server invites the phone"))

    def pill() -> None:
        run_.open_thread(state["channel"])
        run_.join_pill()

    def joined() -> None:
        run_.d.tap(run_.join_pill(timeout=5))
        run_.wait_new_session(run_.peer, state["known"])
        run_.assert_audio_both_ways(run_.peer, seconds=10)

    call_common.run_steps(ctx, run_, list(zip(CHECKS, (no_ring, pill, joined), strict=True)), gates=len(CHECKS))
