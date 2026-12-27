"""The web peer calls the phone while the app is in the background: the invitation, Answer in the shade, audio.

Needs what every call scenario needs (call_common). The app is sent to
the background with HOME, never stopped: its process and, for an Odoo 18
account of a build with voice calls on, its bus keep running (D1 = keep).

Checks, in order; each runs only once every check before it passed:

- ``incoming_notification_posted``: exactly one notification of category
  ``call`` on chat_call_incoming, no IllegalArgumentException of
  NotificationManager for the app (call_common.check_incoming_posted);
- ``answer_from_notification``: « Répondre » on that notification in the
  shade; the app comes to the front, its session joins the peer's call
  and Telecom shows the app's call ACTIVE;
- ``audio_both_ways``: 20 s of audio both ways (call_common).

Writes on the server: the call; the peer hangs up at the end.
"""

from __future__ import annotations

import time

from scenarios import call_common
from scenarios.call_common import CallRun
from uia import chat
from uia.device import PACKAGE
from uia.errors import UiError
from uia.lang import tr

NAME = "call_in_voice_background"
TITLE = ("Appel entrant, app en arrière-plan", "Incoming call, app in the background")

CHECKS = ("incoming_notification_posted", "answer_from_notification", "audio_both_ways")


def run(ctx) -> None:
    run_ = CallRun(ctx)
    state = {"known": set(), "record": None}

    def posted() -> None:
        channel = run_.direct_chat_id()
        run_.peer.open(channel)
        state["known"] = set(call_common.other_sessions(run_.peer.state()))
        chat.home(run_.d)
        if run_.d.foreground_package() == PACKAGE:
            raise UiError(tr("l'app reste au premier plan après HOME", "the app stays in front after HOME"))
        mark = run_.mark()
        run_.peer.call(channel)
        state["record"] = call_common.check_incoming_posted(run_, mark)

    def answer() -> None:
        call_common.answer_from_shade(run_, state["record"])
        time.sleep(2.0)
        run_.wait_new_session(run_.peer, state["known"])
        run_.wait_telecom_state("ACTIVE")
        if run_.d.foreground_package() != PACKAGE:
            raise UiError(tr("« Répondre » n'a pas ouvert l'app", "« Répondre » did not open the app"))

    call_common.run_steps(
        ctx,
        run_,
        list(zip(CHECKS, (posted, answer, lambda: run_.assert_audio_both_ways(run_.peer, seconds=20)), strict=True)),
        gates=len(CHECKS),
    )
