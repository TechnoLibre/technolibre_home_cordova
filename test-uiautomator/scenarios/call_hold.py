"""A SIM call answered on the emulator puts the app's call on hold; its end gives the call back.

Runs on an emulator (``emulator-<port>``, the bench's ERPLibre_API_35):
the emulator console's ``gsm call`` makes a SIM call ring, which a phone
cannot do. On an emulator as the device of the run, its app is the one
called. From a phone, the scenario drives the emulator UIA_EMU_SERIAL
names, which the bench writes, its app logged in as UIA_EMU_LOGIN
(CallRun's emulator_account); the phone itself is left alone. Without
an emulator either way every check is skipped with that reason. Needs
what every call scenario needs (call_common), on the emulator.

Checks, in order; each runs only once every check before it passed:

- ``call_up``: the app calls the peer in their direct chat, the peer
  answers;
- ``held_by_gsm``: ``adb emu gsm call 5550100`` then ``gsm accept``:
  Telecom puts the app's self-managed call ON_HOLD within 15 s, and the
  call screen reads « En attente »;
- ``resumed``: ``gsm cancel 5550100``: the app's call is ACTIVE again
  within 15 s and audio flows both ways for 10 s (packets only from the
  emulator's side, which sends silence).

The SIM call is cancelled at the end whatever happened. Writes on the
server: the call, in the direct chat of the peer and the emulator's
account when the scenario runs from a phone.
"""

from __future__ import annotations

from scenarios import call_common
from scenarios.call_common import CallRun
from uia import dumpsys_call
from uia.config import call_config, secret_values
from uia.device import PACKAGE, Device
from uia.errors import AdbError
from uia.lang import tr

NAME = "call_hold"
TITLE = ("Appel mis en attente par un appel SIM", "Call held by a SIM call")

CHECKS = ("call_up", "held_by_gsm", "resumed")

NUMBER = "5550100"  # an invented number of the emulator's console


def gsm(run_: CallRun, action: str) -> None:
    """``adb emu gsm <action> NUMBER`` on the emulator."""
    run_.d.adb("emu", "gsm", action, NUMBER)


def emulator_serial(config: dict) -> str:
    """UIA_EMU_SERIAL when it is an emulator's serial, else ""."""
    try:
        serial = call_config(config).emu_serial
    except ValueError:
        return ""
    return serial if call_common.is_emulator(serial) else ""


def run(ctx) -> None:
    emulator = None
    if call_common.is_emulator(ctx.device.serial):
        run_ = CallRun(ctx)
    else:
        serial = emulator_serial(ctx.config)
        if not serial:
            reason = tr(
                "émulateur requis (ERPLibre_API_35) : gsm call ; UIA_EMU_SERIAL ne nomme aucun émulateur",
                "emulator needed (ERPLibre_API_35): gsm call; UIA_EMU_SERIAL names no emulator",
            )
            for name in CHECKS:
                ctx.check(name, call_common.skipper(reason))
            return
        emulator = Device(serial=serial)
        emulator.redactor.add(*secret_values(ctx.config))
        run_ = CallRun(ctx, emulator, emulator_account=True)

    def sim_calls() -> list[dict]:
        return dumpsys_call.telecom_calls(run_.d.shell("dumpsys", "telecom", timeout=60))

    def call_up() -> None:
        run_.phone_in_call(run_.peer, run_.direct_chat_id())
        run_.open_call_screen()

    def held() -> None:
        run_.undo.append((tr(f"raccrocher l'appel SIM {NUMBER}", f"hang up the SIM call {NUMBER}"), cancel))
        gsm(run_, "call")
        call_common.wait_until(
            tr("appel SIM qui sonne", "SIM call ringing"),
            lambda: any(c["state"] == "RINGING" and c["package"] != PACKAGE for c in sim_calls()),
            15,
            2.0,
        )
        gsm(run_, "accept")
        run_.wait_telecom_state("ON_HOLD")
        run_.open_call_screen()
        run_.d.wait_for(text=call_common.HELD, timeout=15)

    def cancel() -> None:
        try:
            gsm(run_, "cancel")
        except AdbError:
            pass

    def resumed() -> None:
        cancel()
        run_.wait_telecom_state("ACTIVE")
        run_.assert_audio_both_ways(run_.peer, seconds=10)

    try:
        call_common.run_steps(ctx, run_, list(zip(CHECKS, (call_up, held, resumed), strict=True)), gates=len(CHECKS))
    finally:
        if emulator is not None:
            emulator.close()
