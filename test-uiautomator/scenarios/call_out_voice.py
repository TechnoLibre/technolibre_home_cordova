"""The phone calls the web peer in their direct chat: audio both ways, Telecom, service, audio mode, route, hang-up.

Needs what every call scenario needs (call_common): the bench's web call
peer, a development build with voice calls on, the app logged in.

Checks, in order; each after the first runs only once the first passed:

- ``audio_both_ways``: the conversation's 📞 « Démarrer un appel », the
  peer answers; 20 s of audio both ways (call_common);
- ``telecom_self_managed``: ``dumpsys telecom`` shows one call of the
  app, self-managed and ACTIVE;
- ``fgs_phone_call_microphone``: CallForegroundService runs in the
  foreground with the types phoneCall and microphone;
- ``audio_mode_in_communication``: ``dumpsys audio`` reads
  MODE_IN_COMMUNICATION;
- ``route_matches_speaker_flag``: the call settings choose Haut-parleur
  then Écouteur; on API 26–30 CallSpeakerGuard's speakerphone lines hold
  no ``ineffective`` nor ``limit``, from API 31 the communication device
  is the route chosen last (call_common.check_route_matches_speaker);
- ``hangup_seen_by_peer``: « Raccrocher » on the call screen; the app's
  session leaves the peer's call within 10 s;
- ``task_removed``: a second call, then the app's card swiped away in
  Recents: the native leave_call makes the session leave the peer's
  call within 10 s, and Telecom holds no call of the app.

Writes on the server: the two calls (rtc sessions, call messages of the
direct chat). The app is launched again at the end.
"""

from __future__ import annotations

from scenarios import call_common
from scenarios.call_common import CallRun

NAME = "call_out_voice"
TITLE = ("Appel sortant vocal", "Outgoing voice call")

CHECKS = (
    "audio_both_ways",
    "telecom_self_managed",
    "fgs_phone_call_microphone",
    "audio_mode_in_communication",
    "route_matches_speaker_flag",
    "hangup_seen_by_peer",
    "task_removed",
)


def run(ctx) -> None:
    run_ = CallRun(ctx)
    state = {"session": 0}

    def audio() -> None:
        state["session"] = run_.phone_in_call(run_.peer, run_.direct_chat_id())
        run_.assert_audio_both_ways(run_.peer, seconds=20)

    def hangup() -> None:
        run_.hangup_in_app()
        run_.wait_session_gone(run_.peer, state["session"])
        run_.wait_no_telecom_call()

    def task_removed() -> None:
        run_.peer.hangup()
        session = run_.phone_in_call(run_.peer, run_.direct_chat_id())
        try:
            run_.remove_task()
            run_.wait_session_gone(run_.peer, session)
            run_.wait_no_telecom_call()
        finally:
            run_.d.launch()

    call_common.run_steps(
        ctx,
        run_,
        list(
            zip(
                CHECKS,
                (
                    audio,
                    lambda: call_common.check_telecom_self_managed(run_),
                    lambda: call_common.check_fgs(run_),
                    lambda: call_common.check_audio_mode(run_),
                    lambda: call_common.check_route_matches_speaker(run_),
                    hangup,
                    task_removed,
                ),
                strict=True,
            )
        ),
    )
