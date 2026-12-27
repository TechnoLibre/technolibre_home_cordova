"""Offline tests of the call scenarios' pure helpers: configuration, page values, audio rules.

No phone, no adb, no browser; servers are example.com, tokens and ids
are invented.
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
# The messages these tests read are the French ones, whatever UIA_LANG the shell exports.
os.environ["UIA_LANG"] = "fr"

sys.path.insert(0, str(Path(__file__).resolve().parent))  # test_bench_setup's fakes

from test_bench_setup import RecordingDevice  # noqa: E402
from test_callpeer import FakePeerServer  # noqa: E402
from test_webview import AdbFake, FakeDevTools  # noqa: E402

from scenarios import SCENARIOS, call_common  # noqa: E402
from uia import webview_stats  # noqa: E402
from uia.config import CALL_REQUIRED, KNOWN_KEYS, call_config, secret_values  # noqa: E402
from uia.errors import ScenarioSkipped, UiError  # noqa: E402
from uia.runner import FAIL, PASS, SKIP, Context  # noqa: E402

CALL_NAMES = [name for name in SCENARIOS if name.startswith("call_")]

FULL = {
    "UIA_CHAT_SERVER": "https://erp.example.com",
    "UIA_CHAT_DB": "bench",
    "UIA_SELF_LOGIN": "bench_phone",
    "UIA_SELF_PASSWORD": "pw-self",
    "UIA_PEER_LOGIN": "bench_peer",
    "UIA_PEER_PASSWORD": "pw-peer",
    "UIA_CALLPEER_URL": "http://127.0.0.1:41000",
    "UIA_CALLPEER_TOKEN": "tok-peer",
    "UIA_EMU_LOGIN": "bench_emu",
    "UIA_EMU_PASSWORD": "pw-emu",
}


class CallConfigTest(unittest.TestCase):
    def test_full(self):
        cfg = call_config(FULL)
        self.assertEqual(cfg.missing, ())
        self.assertEqual(cfg.chat.self_login, "bench_phone")
        self.assertEqual(cfg.peer_url, "http://127.0.0.1:41000")
        self.assertEqual(cfg.peer_token, "tok-peer")
        self.assertEqual((cfg.emu_login, cfg.emu_password), ("bench_emu", "pw-emu"))
        self.assertEqual(cfg.emu_serial, "")
        self.assertEqual(call_config({**FULL, "UIA_EMU_SERIAL": " emulator-5556 "}).emu_serial, "emulator-5556")
        for secret in ("tok-peer", "pw-emu", "pw-self", "pw-peer"):
            self.assertNotIn(secret, repr(cfg))

    def test_missing_in_order(self):
        cfg = call_config({k: v for k, v in FULL.items() if k not in ("UIA_CALLPEER_TOKEN", "UIA_CHAT_DB")})
        self.assertEqual(cfg.missing, ("UIA_CHAT_DB", "UIA_CALLPEER_TOKEN"))
        self.assertEqual(CALL_REQUIRED[-2:], ("UIA_CALLPEER_URL", "UIA_CALLPEER_TOKEN"))
        self.assertEqual(call_config({**FULL, "UIA_EMU_LOGIN": ""}).missing, ())

    def test_keys_are_known(self):
        for key in ("UIA_CALLPEER_URL", "UIA_CALLPEER_TOKEN", "UIA_EMU_LOGIN", "UIA_EMU_PASSWORD", "UIA_EMU_SERIAL"):
            self.assertIn(key, KNOWN_KEYS)

    def test_token_and_emulator_password_are_secrets(self):
        values = secret_values(FULL)
        self.assertIn("tok-peer", values)
        self.assertIn("pw-emu", values)


class StatsTest(unittest.TestCase):
    def test_parse_stats(self):
        value = {
            "12": {"ice": "connected", "inPackets": 1000, "inEnergy": 2.5, "outPackets": 990, "lost": 3},
            "x": {"inPackets": 5},
            "13": "nope",
        }
        self.assertEqual(
            webview_stats.parse_stats(value),
            {12: {"ice": "connected", "inPackets": 1000, "inEnergy": 2.5, "outPackets": 990, "lost": 3}},
        )
        self.assertEqual(webview_stats.parse_stats({}), {})
        self.assertIsNone(webview_stats.parse_stats(None))
        self.assertIsNone(webview_stats.parse_stats([1, 2]))

    def test_missing_numbers_read_as_zero(self):
        self.assertEqual(
            webview_stats.parse_stats({"4": {"ice": "new"}}),
            {4: {"ice": "new", "inPackets": 0, "inEnergy": 0.0, "outPackets": 0, "lost": 0}},
        )

    def test_inbound_totals(self):
        stats = {1: {"inPackets": 10, "inEnergy": 0.5}, 2: {"inPackets": 5, "inEnergy": 0.25}}
        self.assertEqual(webview_stats.inbound_totals(stats), (15, 0.75))
        self.assertEqual(webview_stats.inbound_totals({}), (0, 0.0))

    def test_parse_bus_and_row(self):
        rows = [
            {
                "configId": "c1",
                "label": "erp",
                "kept": "call",
                "diag": {"state": "open", "reconnects": 2, "events": []},
            },
            {"configId": 3, "diag": {}},
            "junk",
        ]
        parsed = webview_stats.parse_bus(rows)
        self.assertEqual([r["configId"] for r in parsed], ["c1"])
        self.assertEqual(webview_stats.bus_row(parsed, "c1")["diag"]["reconnects"], 2)
        self.assertIsNone(webview_stats.bus_row(parsed, "c2"))
        self.assertIsNone(webview_stats.parse_bus({"not": "a list"}))

    def test_bus_events_since(self):
        diag = {
            "events": [
                {"at": 100, "kind": "open"},
                {"at": 200, "kind": "close", "detail": "1006 "},
                {"at": 300, "kind": "connect"},
                {"at": 400, "kind": "open"},
            ]
        }
        self.assertEqual(webview_stats.events_since(diag, 150), ["close", "connect", "open"])
        self.assertEqual(webview_stats.events_since({}, 0), [])

    def test_hook_expression_keeps_arguments_as_json(self):
        expression = webview_stats.hook_expression("open", ["/chat/x');alert(1)//"])
        self.assertIn(json.dumps(["/chat/x');alert(1)//"]), expression)
        self.assertIn('"open"', expression)
        for bad in ("", "open()", "a.b", "1x", "__proto__ x"):
            with self.assertRaises(ValueError, msg=bad):
                webview_stats.hook_expression(bad, [])


class PageThroughDevToolsTest(unittest.TestCase):
    """webview_stats over the fake DevTools endpoint of test_webview."""

    def device(self, value):
        fake = FakeDevTools(value)
        self.addCleanup(fake.close)
        return AdbFake(fake.port), fake

    def test_inbound_awaits_the_stats_promise(self):
        d, fake = self.device(
            {"7": {"ice": "connected", "inPackets": 40, "inEnergy": 0.1, "outPackets": 41, "lost": 0}}
        )
        self.assertEqual(webview_stats.inbound(d)[7]["inPackets"], 40)
        params = fake.requests[0]["params"]
        self.assertEqual(params["expression"], webview_stats.STATS_EXPRESSION)
        self.assertTrue(params["awaitPromise"])

    def test_call_hook_value_missing_and_silent(self):
        d, fake = self.device({"ok": True, "value": [{"configId": "c1", "label": "erp"}]})
        self.assertEqual(webview_stats.call_hook(d, "chatSources"), [{"configId": "c1", "label": "erp"}])
        self.assertEqual(fake.requests[0]["params"]["expression"], webview_stats.hook_expression("chatSources", []))
        d, _ = self.device({"missing": True})
        with self.assertRaises(webview_stats.HookUnavailable):
            webview_stats.call_hook(d, "chatSources")
        d, _ = self.device(None)
        with self.assertRaises(UiError):
            webview_stats.call_hook(d, "open", "/chat")

    def test_bus_diagnostics(self):
        rows = [{"configId": "c1", "label": "erp", "kept": None, "diag": {"state": "open", "reconnects": 0}}]
        d, _ = self.device(rows)
        self.assertEqual(webview_stats.bus_diagnostics(d), rows)

    def test_call_build_tells_the_builds_apart(self):
        d, fake = self.device({"hook": True, "stats": True})
        self.assertEqual(webview_stats.call_build(d), {"hook": True, "stats": True})
        self.assertEqual(fake.requests[0]["params"]["expression"], webview_stats.BUILD_EXPRESSION)
        self.assertIsNone(webview_stats.build_problem({"hook": True, "stats": True}))
        d, _ = self.device({"hook": True, "stats": False})
        self.assertIn("CALL_VOICE", webview_stats.build_problem(webview_stats.call_build(d)))
        d, _ = self.device({"hook": False, "stats": False})
        self.assertIn("__erplibreTest", webview_stats.build_problem(webview_stats.call_build(d)))
        d, _ = self.device(None)
        self.assertIsNone(webview_stats.call_build(d))
        self.assertIn("DevTools", webview_stats.build_problem(None))


class CommonTest(unittest.TestCase):
    def test_config_id_of(self):
        sources = [
            {"configId": "https://other.example.com|bench_phone|bench", "label": "other"},
            {"configId": "https://ERP.example.com/|bench_phone|bench", "label": "erp"},
        ]
        self.assertEqual(
            call_common.config_id_of(sources, "https://erp.example.com", "bench_phone", "bench"),
            "https://ERP.example.com/|bench_phone|bench",
        )
        self.assertIsNone(call_common.config_id_of(sources, "https://erp.example.com", "bench_peer", "bench"))
        self.assertIsNone(call_common.config_id_of([], "https://erp.example.com", "bench_phone", "bench"))

    def test_config_id_of_refuses_two_matches(self):
        sources = [
            {"configId": "http://erp.example.com|bench_phone|bench"},
            {"configId": "https://erp.example.com|bench_phone|bench"},
        ]
        self.assertIsNone(call_common.config_id_of(sources, "https://erp.example.com", "bench_phone", "bench"))

    def test_thread_path_encodes_the_config_id(self):
        self.assertEqual(
            call_common.thread_path("https://erp.example.com|bench_phone|bench", 42),
            "/chat/https%3A%2F%2Ferp.example.com%7Cbench_phone%7Cbench/42",
        )

    def test_peer_totals(self):
        connections = [{"packetsReceived": 100, "totalAudioEnergy": 1.0}, {"packetsReceived": 50}]
        self.assertEqual(call_common.peer_totals(connections), (150, 1.0))

    def test_audio_verdict(self):
        # 20 s at 50 packets a second, 80 % of them: 800 packets.
        self.assertIsNone(call_common.audio_verdict((100, 1.0), (900, 1.5), 20))
        self.assertIn("799", call_common.audio_verdict((100, 1.0), (899, 1.5), 20))
        self.assertIn("énergie", call_common.audio_verdict((100, 1.0), (1000, 1.0), 20))
        self.assertIsNone(call_common.audio_verdict((100, 1.0), (1000, 1.0), 20, need_energy=False))

    def test_other_sessions(self):
        state = {"selfSessionId": 11, "sessionIds": [11, 12, 13]}
        self.assertEqual(call_common.other_sessions(state), [12, 13])
        self.assertEqual(call_common.other_sessions({"selfSessionId": None, "sessionIds": []}), [])
        self.assertEqual(call_common.other_sessions({}), [])

    def test_quiet_window_wraps_midnight(self):
        self.assertEqual(call_common.quiet_window(600), (540, 660))
        self.assertEqual(call_common.quiet_window(30), (1410, 90))
        self.assertEqual(call_common.quiet_window(1430), (1370, 50))

    def test_phone_minutes(self):
        self.assertEqual(call_common.phone_minutes("09:05\n"), 545)
        self.assertIsNone(call_common.phone_minutes("garbage"))
        self.assertIsNone(call_common.phone_minutes("25:00"))

    def test_emulator_serial(self):
        self.assertTrue(call_common.is_emulator("emulator-5554"))
        self.assertFalse(call_common.is_emulator("R5CX00000000"))
        self.assertFalse(call_common.is_emulator(None))
        devices = "List of devices attached\nR5CX00000000\tdevice\nemulator-5556\tdevice\nemulator-5558\toffline\n"
        self.assertEqual(call_common.emulator_serials(devices), ["emulator-5556"])


class FakeRun:
    """A CallRun stand-in: ready() does what the test set, cleanup() is counted."""

    def __init__(self, ready=None):
        self._ready = ready
        self.cleaned = 0

    def ready(self):
        if self._ready is not None:
            raise self._ready

    def cleanup(self):
        self.cleaned += 1


class RunStepsTest(unittest.TestCase):
    def setUp(self):
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)

    def ctx(self):
        return Context("call_x", RecordingDevice(), {"_path": ""})

    def statuses(self, ctx):
        return [(r.name, r.status) for r in ctx.results]

    def test_a_failed_gate_skips_the_rest_and_cleanup_runs(self):
        ctx, run = self.ctx(), FakeRun()

        def boom():
            raise UiError("no call")

        call_common.run_steps(ctx, run, [("a", boom), ("b", lambda: None), ("c", lambda: None)], gates=1)
        self.assertEqual(self.statuses(ctx), [("a", FAIL), ("b", SKIP), ("c", SKIP)])
        self.assertEqual(run.cleaned, 1)

    def test_a_failure_after_the_gates_skips_nothing(self):
        ctx, run = self.ctx(), FakeRun()

        def boom():
            raise UiError("x")

        call_common.run_steps(ctx, run, [("a", lambda: None), ("b", boom), ("c", lambda: None)], gates=1)
        self.assertEqual(self.statuses(ctx), [("a", PASS), ("b", FAIL), ("c", PASS)])

    def test_ready_skipping_skips_every_check_without_cleanup(self):
        ctx, run = self.ctx(), FakeRun(ScenarioSkipped("no peer"))
        call_common.run_steps(ctx, run, [("a", lambda: None), ("b", lambda: None)])
        self.assertEqual(self.statuses(ctx), [("a", SKIP), ("b", SKIP)])
        self.assertEqual(ctx.results[1].detail, "no peer")
        self.assertEqual(run.cleaned, 0)

    def test_ready_failing_fails_the_first_check(self):
        ctx, run = self.ctx(), FakeRun(RuntimeError("login refused"))
        call_common.run_steps(ctx, run, [("a", lambda: None), ("b", lambda: None)])
        self.assertEqual(self.statuses(ctx), [("a", FAIL), ("b", SKIP)])
        self.assertIn("login refused", ctx.results[0].detail)


class ScenariosSkipTest(unittest.TestCase):
    def run_scenario(self, name, config):
        device = RecordingDevice()
        ctx = Context(name, device, {"_path": "", **config})
        with contextlib.redirect_stdout(io.StringIO()):
            SCENARIOS[name].run(ctx)
        return ctx, device

    def test_without_the_call_keys_every_check_is_skipped_and_adb_untouched(self):
        self.assertTrue(CALL_NAMES)
        for name in CALL_NAMES:
            ctx, device = self.run_scenario(name, {})
            self.assertEqual([r.name for r in ctx.results], list(SCENARIOS[name].CHECKS), name)
            self.assertTrue(all(r.status == SKIP for r in ctx.results), name)
            self.assertIn("UIA_CALLPEER_URL", ctx.results[0].detail)
            self.assertEqual(device.calls, [], name)

    def test_without_a_running_peer_every_check_is_skipped(self):
        config = {**FULL, "UIA_CALLPEER_URL": "http://127.0.0.1:1"}
        for name in CALL_NAMES:
            ctx, device = self.run_scenario(name, config)
            self.assertTrue(all(r.status == SKIP for r in ctx.results), name)
            self.assertEqual(device.calls, [], name)

    def test_without_devtools_every_check_is_skipped_before_any_login(self):
        server = FakePeerServer()
        self.addCleanup(server.close)
        for name in CALL_NAMES:
            if name == "call_hold":  # skipped off the emulator before the peer is asked
                continue
            ctx, _ = self.run_scenario(name, {**FULL, "UIA_CALLPEER_URL": server.url})
            self.assertTrue(all(r.status == SKIP for r in ctx.results), name)
            self.assertIn("DevTools", ctx.results[0].detail, name)
        self.assertEqual({(r["method"], r["path"]) for r in server.requests}, {("GET", "/health")})


if __name__ == "__main__":
    unittest.main()
