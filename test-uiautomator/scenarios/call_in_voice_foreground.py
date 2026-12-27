"""The web peer calls while the app is in the foreground: the invitation, the overlay, Answer, audio, remote hang-up.

Needs what every call scenario needs (call_common).

Checks, in order; each runs only once every check before it passed:

- ``incoming_notification_posted``: while the peer's call rings, the app
  posts exactly one notification of category ``call`` on
  chat_call_incoming, and logcat holds no IllegalArgumentException that
  NotificationManager threw for the app;
- ``ringing_overlay``: the app shows its ringing overlay with
  « Répondre » and « Refuser »;
- ``answer``: « Répondre » in the overlay; the app's session joins the
  peer's call and Telecom shows the app's call ACTIVE;
- ``audio_both_ways``: 20 s of audio both ways (call_common);
- ``ended_remote``: the peer hangs up; Telecom holds no call of the app
  within 15 s (ended(remote)).

The app is on its home screen when the peer calls (run.py starts there).
Writes on the server: the call.
"""

from __future__ import annotations

from scenarios import call_common
from scenarios.call_common import CallRun

NAME = "call_in_voice_foreground"
TITLE = ("Appel entrant, app au premier plan", "Incoming call, app in the foreground")

CHECKS = ("incoming_notification_posted", "ringing_overlay", "answer", "audio_both_ways", "ended_remote")


def run(ctx) -> None:
    run_ = CallRun(ctx)
    state = {"known": set()}

    def posted() -> None:
        channel = run_.direct_chat_id()
        run_.peer.open(channel)
        state["known"] = set(call_common.other_sessions(run_.peer.state()))
        mark = run_.mark()
        run_.peer.call(channel)
        call_common.check_incoming_posted(run_, mark)

    def overlay() -> None:
        nodes = run_.ringing_overlay()
        run_.d.require(nodes, text=call_common.DECLINE, class_name="Button")

    def answer() -> None:
        run_.answer_in_app()
        run_.wait_new_session(run_.peer, state["known"])
        run_.wait_telecom_state("ACTIVE")

    def ended() -> None:
        run_.peer.hangup()
        run_.wait_no_telecom_call()

    call_common.run_steps(
        ctx,
        run_,
        list(
            zip(
                CHECKS,
                (posted, overlay, answer, lambda: run_.assert_audio_both_ways(run_.peer, seconds=20), ended),
                strict=True,
            )
        ),
        gates=len(CHECKS),
    )
