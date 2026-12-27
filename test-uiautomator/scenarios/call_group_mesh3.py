"""A group call of three: the phone, the emulator and the web peer in « Bench chat », each receiving the two others.

Runs with the phone as the device of the run and the bench's emulator
(ERPLibre_API_35, ``emulator-<port>``) running beside it, its app logged
in as UIA_EMU_LOGIN: the one UIA_EMU_SERIAL names, which the bench
writes, else the only emulator ``adb devices`` lists ready
(call_common.choose_emulator). Without them every check after the setup
is skipped with the reason. Needs what every call scenario needs
(call_common), on the emulator too.

Checks, in order; each runs only once every check before it passed:

- ``three_joined``: the peer starts the call of « Bench chat »; the
  phone and the emulator each answer in their ringing overlay; two new
  sessions show in the peer's call within 30 s;
- ``each_receives_two``: over 15 s, each of the peer's two connections,
  and each of the two remote sessions of the phone and of the emulator,
  receives at least 80 % of 50 audio packets a second (packets, not
  energy: the emulator sends silence).

Writes on the server: the group call. Every device hangs up at the end.
"""

from __future__ import annotations

import time

from scenarios import call_common
from scenarios.call_common import GROUP_CHANNEL, CallRun
from uia import webview_stats
from uia.config import secret_values
from uia.device import Device
from uia.errors import ScenarioSkipped, UiError
from uia.lang import tr

NAME = "call_group_mesh3"
TITLE = ("Appel de groupe à trois", "Three-way group call")

CHECKS = ("three_joined", "each_receives_two")

SECONDS = 15


def run(ctx) -> None:
    run_ = CallRun(ctx)
    state: dict = {"emu": None}

    def emulator_run() -> CallRun:
        """The run of the emulator's app; ScenarioSkipped naming what is missing."""
        cfg = run_.cfg
        if call_common.is_emulator(run_.d.serial):
            raise ScenarioSkipped(
                tr(
                    "à lancer sur le téléphone : l'émulateur est le troisième membre",
                    "run it on the phone: the emulator is the third member",
                )
            )
        if not cfg.emu_login or cfg.emu_login == cfg.chat.self_login:
            raise ScenarioSkipped(tr("UIA_EMU_LOGIN non défini", "UIA_EMU_LOGIN not set"))
        serials = call_common.emulator_serials(run_.d.adb("devices").decode("utf-8", "replace"))
        serial = call_common.choose_emulator(cfg.emu_serial, serials)
        emu = Device(serial=serial)
        emu.redactor.add(*secret_values(ctx.config))
        problem = webview_stats.build_problem(webview_stats.call_build(emu))
        if problem:
            emu.close()
            raise ScenarioSkipped(tr(f"émulateur : {problem}", f"emulator: {problem}"))
        try:
            sources = webview_stats.call_hook(emu, "chatSources")
        except webview_stats.HookUnavailable as exc:
            emu.close()
            raise ScenarioSkipped(tr(f"émulateur : {exc}", f"emulator: {exc}")) from None
        config_id = call_common.config_id_of(sources, None, cfg.emu_login, cfg.chat.db)
        if config_id is None:
            emu.close()
            raise ScenarioSkipped(
                tr(f"l'émulateur n'a pas de compte {cfg.emu_login}", f"the emulator has no account {cfg.emu_login}")
            )
        other = run_.on_device(emu, config_id)

        def put_back() -> None:
            other.hangup_if_in_call()
            emu.close()

        run_.undo.append((tr("raccrocher l'émulateur", "hang up the emulator"), put_back))
        ctx.log(tr(f"émulateur {serial} : {cfg.emu_login}", f"emulator {serial}: {cfg.emu_login}"))
        return other

    def three() -> None:
        emu = emulator_run()
        state["emu"] = emu
        group = run_.channel_id(GROUP_CHANNEL)
        run_.peer.open(group)
        known = set(call_common.other_sessions(run_.peer.state()))
        run_.peer.call(group)
        run_.answer_in_app()
        emu.answer_in_app()
        call_common.wait_until(
            tr("deux nouvelles sessions dans l'appel du pair", "two new sessions in the peer's call"),
            lambda: len([s for s in call_common.other_sessions(run_.peer.state()) if s not in known]) >= 2,
            call_common.PEER_TIMEOUT,
        )

    def counts() -> dict[str, dict[int, int]]:
        return {
            tr("pair", "peer"): {int(c.get("id") or 0): int(c.get("packetsReceived") or 0) for c in run_.peer.stats()},
            tr("téléphone", "phone"): {k: v["inPackets"] for k, v in run_.app_stats().items()},
            tr("émulateur", "emulator"): {k: v["inPackets"] for k, v in state["emu"].app_stats().items()},
        }

    def each() -> None:
        before = counts()
        time.sleep(SECONDS)
        after = counts()
        problems = []
        for who, packets in after.items():
            for problem in call_common.per_connection_problems(before[who], packets, SECONDS, 2):
                problems.append(tr(f"{who} : {problem}", f"{who}: {problem}"))
        if problems:
            raise UiError(" ; ".join(problems))

    call_common.run_steps(ctx, run_, list(zip(CHECKS, (three, each), strict=True)), gates=len(CHECKS))
