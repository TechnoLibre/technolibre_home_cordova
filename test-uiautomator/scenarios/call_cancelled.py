"""The web peer calls, then hangs up before the phone answers: the ring ends, no call is left.

Needs what every call scenario needs (call_common).

Checks, in order; each runs only once every check before it passed:

- ``ringing``: the server holds the phone's invitation and the app shows
  its ringing overlay;
- ``ring_stops``: the peer hangs up; within 15 s the overlay and the
  incoming notification are gone and Telecom holds no call of the app;
- ``invitation_withdrawn``: the server holds no invitation for the
  phone any more.

Writes on the server: the peer's short call.
"""

from __future__ import annotations

from scenarios import call_common
from scenarios.call_common import CallRun

NAME = "call_cancelled"
TITLE = ("Appel annulé par l'appelant", "Call cancelled by the caller")

CHECKS = ("ringing", "ring_stops", "invitation_withdrawn")


def run(ctx) -> None:
    run_ = CallRun(ctx)

    def ringing() -> None:
        run_.ring_from_peer(run_.peer, run_.direct_chat_id())

    def stops() -> None:
        run_.peer.hangup()
        run_.wait_ring_over()
        run_.wait_no_telecom_call()

    call_common.run_steps(
        ctx,
        run_,
        list(
            zip(
                CHECKS,
                (ringing, stops, lambda: run_.wait_invitation_withdrawn(run_.direct_chat_id())),
                strict=True,
            )
        ),
        gates=len(CHECKS),
    )
