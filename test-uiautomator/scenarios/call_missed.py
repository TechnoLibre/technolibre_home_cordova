"""The web peer calls and nobody answers: after 30 s the ring ends and a missed-call notification shows.

Needs what every call scenario needs (call_common).

Checks, in order; each runs only once every check before it passed:

- ``ringing``: the server holds the phone's invitation and the app shows
  its ringing overlay;
- ``ring_times_out``: nothing is touched; within the ring timeout (30 s)
  plus 15 s the overlay and the incoming notification are gone;
- ``missed_notification``: the app posts its missed-call notification
  (id 9303, category ``missed_call``), the server holds no invitation
  for the phone any more, and the peer is still in its call with no
  session of the phone in it.

Writes on the server: the peer's call; the peer hangs up at the end. The
missed-call notification is left in the shade.
"""

from __future__ import annotations

from scenarios import call_common
from scenarios.call_common import RING_TIMEOUT, CallRun, wait_until
from uia import dumpsys_call
from uia.lang import tr

NAME = "call_missed"
TITLE = ("Appel manqué", "Missed call")

CHECKS = ("ringing", "ring_times_out", "missed_notification")


def run(ctx) -> None:
    run_ = CallRun(ctx)
    state = {"known": set()}

    def ringing() -> None:
        state["known"] = run_.ring_from_peer(run_.peer, run_.direct_chat_id())

    def timed_out() -> None:
        run_.wait_ring_over(timeout=RING_TIMEOUT + 15)

    def missed() -> None:
        channel = run_.direct_chat_id()
        records = wait_until(
            tr("notification d'appel manqué", "missed-call notification"),
            lambda: dumpsys_call.missed_notifications(run_.records()),
            15,
            2.0,
        )
        ctx.log(tr(f"manqué : {records[0].short()}", f"missed: {records[0].short()}"))
        run_.wait_invitation_withdrawn(channel)
        run_.assert_peer_alone(run_.peer, channel, state["known"])

    call_common.run_steps(ctx, run_, list(zip(CHECKS, (ringing, timed_out, missed), strict=True)), gates=len(CHECKS))
