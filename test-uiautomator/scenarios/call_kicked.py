"""The same user joins the phone's call from another device: the phone ends with « continued on another device ».

Needs what every call scenario needs (call_common); a second web peer
``p`` logs in as the phone's own user (UIA_SELF_LOGIN), whose password
the bench's peer server holds.

Checks, in order; each runs only once every check before it passed:

- ``call_up``: the phone calls the peer ``a`` in their direct chat, the
  peer answers;
- ``second_device_joins``: ``p`` opens the direct chat and joins its
  call; its session shows in the peer's call;
- ``kicked_notice``: Odoo keeps one session per user in a call: the app
  shows « Poursuivi sur un autre appareil », Telecom holds no call of the
  app within 15 s, and the phone's session leaves the peer's call.

Writes on the server: the call; both peers hang up at the end.
"""

from __future__ import annotations

from scenarios import call_common
from scenarios.call_common import CallRun

NAME = "call_kicked"
TITLE = ("Appel repris sur un autre appareil", "Call continued on another device")

CHECKS = ("call_up", "second_device_joins", "kicked_notice")


def run(ctx) -> None:
    run_ = CallRun(ctx)
    state = {"session": 0}

    def call_up() -> None:
        state["session"] = run_.phone_in_call(run_.peer, run_.direct_chat_id())

    def second() -> None:
        channel = run_.direct_chat_id()
        other = run_.new_peer("p", run_.cfg.chat.self_login)
        other.open(channel)
        known = set(call_common.other_sessions(run_.peer.state()))
        other.call(channel)
        run_.wait_new_session(run_.peer, known)

    def kicked() -> None:
        run_.d.wait_for(contains=call_common.KICKED, timeout=20)
        run_.wait_no_telecom_call()
        run_.wait_session_gone(run_.peer, state["session"])

    call_common.run_steps(ctx, run_, list(zip(CHECKS, (call_up, second, kicked), strict=True)), gates=len(CHECKS))
