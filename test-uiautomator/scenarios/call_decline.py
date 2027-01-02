"""The web peer calls, the phone declines: the ring ends, the invitation is withdrawn, the peer keeps its session.

Needs what every call scenario needs (call_common).

Checks, in order; each runs only once every check before it passed:

- ``ringing``: the server holds the phone's invitation (its member's
  rtc_inviting_session_id) and the app shows its ringing overlay;
- ``ring_ends``: « Refuser » in the overlay; the overlay and the
  incoming notification are gone within 15 s;
- ``invitation_withdrawn``: the server holds no invitation for the
  phone any more (cancel_call_invitation, never leave_call), the peer
  is still in its call and no session of the phone ever joined it.

Writes on the server: the peer's call; the peer hangs up at the end.
"""

from __future__ import annotations

from scenarios import call_common
from scenarios.call_common import CallRun

NAME = "call_decline"
TITLE = ("Appel refusé", "Call declined")

CHECKS = ("ringing", "ring_ends", "invitation_withdrawn")


def run(ctx) -> None:
    run_ = CallRun(ctx)
    state = {"known": set()}

    def ringing() -> None:
        state["known"] = run_.ring_from_peer(run_.peer, run_.direct_chat_id())

    def declined() -> None:
        run_.decline_in_app()
        run_.wait_ring_over()

    def withdrawn() -> None:
        channel = run_.direct_chat_id()
        run_.wait_invitation_withdrawn(channel)
        run_.assert_peer_alone(run_.peer, channel, state["known"])

    call_common.run_steps(ctx, run_, list(zip(CHECKS, (ringing, declined, withdrawn), strict=True)), gates=len(CHECKS))
