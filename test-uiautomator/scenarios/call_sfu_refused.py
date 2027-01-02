"""A call Odoo routes through an SFU is refused by the app with its message, which leaves the call.

The bench enables its SFU stub around this scenario (``mail.sfu_server_url``
and ``mail.sfu_server_key`` on the bench's database); with Odoo left in
P2P the app joins normally and ``sfu_notice`` fails, saying so. Needs
what every call scenario needs (call_common), UIA_EMU_LOGIN for the
second web peer ``b``, and the phone as the device of the run (on the
emulator, its own account would be the second peer's).

Checks, in order; each runs only once every check before it passed:

- ``ring_with_two_peers``: ``a`` starts the call of « Bench chat », ``b``
  logged in as UIA_EMU_LOGIN answers it; the phone answers in its
  ringing overlay: three sessions;
- ``sfu_notice``: the app shows « Ce serveur fait passer cet appel par
  un SFU… » within 30 s;
- ``left_the_call``: Telecom holds no call of the app within 15 s and no
  session of the phone is in ``a``'s call.

Writes on the server: the group call. Both peers hang up at the end.
"""

from __future__ import annotations

from scenarios import call_common
from scenarios.call_common import GROUP_CHANNEL, CallRun
from uia.errors import ScenarioSkipped, UiError
from uia.lang import tr

NAME = "call_sfu_refused"
TITLE = ("Appel par SFU refusé", "SFU call refused")

CHECKS = ("ring_with_two_peers", "sfu_notice", "left_the_call")

NOTICE_TIMEOUT = 30


def run(ctx) -> None:
    run_ = CallRun(ctx)
    state = {"known": set(), "b": None}

    def ring() -> None:
        cfg = run_.cfg
        if call_common.is_emulator(run_.d.serial):
            raise ScenarioSkipped(tr("à lancer sur le téléphone", "run it on the phone"))
        if not cfg.emu_login or cfg.emu_login in (cfg.chat.self_login, cfg.chat.peer_login):
            raise ScenarioSkipped(tr("UIA_EMU_LOGIN non défini", "UIA_EMU_LOGIN not set"))
        group = run_.channel_id(GROUP_CHANNEL)
        b = state["b"] = run_.new_peer("b", cfg.emu_login)
        b.open(group)
        run_.peer.open(group)
        state["known"] = set(call_common.other_sessions(run_.peer.state()))
        run_.peer.call(group)
        run_.wait_peer_ringing(b, group)
        b.accept()
        run_.answer_in_app()

    def notice() -> None:
        try:
            run_.d.wait_for(contains=call_common.SFU_REFUSED, timeout=NOTICE_TIMEOUT)
        except UiError:
            raise UiError(
                tr(
                    "aucun message SFU : le banc a-t-il activé son SFU factice (mail.sfu_server_url) ?",
                    "no SFU message: did the bench enable its SFU stub (mail.sfu_server_url)?",
                )
            ) from None

    def left() -> None:
        run_.wait_no_telecom_call()
        joined = [s for s in call_common.other_sessions(run_.peer.state()) if s not in state["known"]]
        b_state = state["b"].state()
        phone = [s for s in joined if s != b_state.get("selfSessionId")]
        if phone:
            raise UiError(tr(f"session(s) du téléphone encore là : {phone}", f"phone session(s) still there: {phone}"))

    call_common.run_steps(ctx, run_, list(zip(CHECKS, (ring, notice, left), strict=True)), gates=len(CHECKS))
