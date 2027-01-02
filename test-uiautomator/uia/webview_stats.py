"""The call and bus state of the app's page, read through the WebView's DevTools (webview.page_value).

A development build of the app exposes, on its page:

- ``globalThis.__erplibreCallStats()``: a promise of the live call's
  audio counters, one entry per remote rtc session id (a string key, as
  Object.fromEntries gives it): ``{ice, inPackets, inEnergy, outPackets,
  lost}``; ``{}`` without a call (CallService, dev form only);
- ``globalThis.__erplibreBusDiagnostics()``: a promise of one row per
  account, ``{configId, label, kept, diag}``, diag being the bus's
  ``{state, url, openedAt, lastFrameAt, lastFrameId, frames, reconnects,
  lastClose, nextAttemptAt, stoppedReason, events: [{at, kind, detail?}]}``
  (ChatService.busDiagnostics; times in epoch ms);
- ``window.__erplibreTest``: the device tests' hook (chatSources, open,
  chatPushQuietHours, chatPushRow…), called by call_hook.

A release build has none of them, and its WebView is not debuggable:
every reader then answers None, and call_hook raises UiError.
call_build tells the cases apart before a run starts: no answer at all,
the page without __erplibreTest, or a page without
__erplibreCallStats (a build whose voice calls are off creates no
CallService). What a reader looks for reaches the page as a JSON
literal, never pasted into the code.
"""

from __future__ import annotations

import json
import re

from . import webview
from .errors import UiError
from .lang import tr

STATS_EXPRESSION = (
    "(async () => { const f = globalThis.__erplibreCallStats; return typeof f === 'function' ? await f() : null; })()"
)

BUS_EXPRESSION = (
    "(async () => {"
    " const f = globalThis.__erplibreBusDiagnostics;"
    " return typeof f === 'function' ? await f() : null;"
    " })()"
)

# One call of a method of window.__erplibreTest: {ok, value} once it
# resolved (value null for undefined), {missing: true} without the hook
# or the method; a rejection throws, which the reader reads as None.
HOOK_EXPRESSION = (
    "(async () => {"
    " const h = window.__erplibreTest;"
    " const name = __NAME_JSON__;"
    " if (!h || typeof h[name] !== 'function') return {missing: true};"
    " const value = await h[name](...__ARGS_JSON__);"
    " return {ok: true, value: value === undefined ? null : value};"
    " })()"
)

BUILD_EXPRESSION = (
    "(() => ({"
    " hook: typeof window.__erplibreTest === 'object' && window.__erplibreTest !== null,"
    " stats: typeof globalThis.__erplibreCallStats === 'function'"
    " }))()"
)

_METHOD = re.compile(r"[A-Za-z][A-Za-z0-9]*")
_STAT_NUMBERS = ("inPackets", "inEnergy", "outPackets", "lost")


class HookUnavailable(UiError):
    """The page answers but has no __erplibreTest hook or no such method."""


def _number(value, kind):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return kind(0)
    return kind(value)


def parse_stats(value) -> dict[int, dict] | None:
    """The counters of a __erplibreCallStats() value by session id; None when value is no object.

    A key that is no integer, or an entry that is no object, is left out;
    a missing counter reads as 0.
    """
    if not isinstance(value, dict):
        return None
    out: dict[int, dict] = {}
    for key, entry in value.items():
        if not isinstance(key, str) or not key.isdigit() or not isinstance(entry, dict):
            continue
        out[int(key)] = {
            "ice": entry.get("ice") if isinstance(entry.get("ice"), str) else "",
            "inPackets": _number(entry.get("inPackets"), int),
            "inEnergy": _number(entry.get("inEnergy"), float),
            "outPackets": _number(entry.get("outPackets"), int),
            "lost": _number(entry.get("lost"), int),
        }
    return out


def inbound_totals(stats: dict[int, dict]) -> tuple[int, float]:
    """The inbound packets and energy of parse_stats() summed over the sessions."""
    return sum(s["inPackets"] for s in stats.values()), sum(s["inEnergy"] for s in stats.values())


def inbound(d, timeout: float = 10.0) -> dict[int, dict] | None:
    """The live call's counters on the app's page (parse_stats); None without a dev build or DevTools."""
    return parse_stats(webview.page_value(d, STATS_EXPRESSION, timeout))


def parse_bus(value) -> list[dict] | None:
    """The rows of a __erplibreBusDiagnostics() value whose configId is a string and diag an object."""
    if not isinstance(value, list):
        return None
    return [
        row
        for row in value
        if isinstance(row, dict) and isinstance(row.get("configId"), str) and isinstance(row.get("diag"), dict)
    ]


def bus_row(rows: list[dict], config_id: str) -> dict | None:
    """The row of config_id, or None."""
    return next((row for row in rows if row["configId"] == config_id), None)


def events_since(diag: dict, at_ms: float) -> list[str]:
    """The kinds of the bus events recorded after at_ms (epoch ms), oldest first."""
    events = diag.get("events") if isinstance(diag.get("events"), list) else []
    return [
        e["kind"]
        for e in events
        if isinstance(e, dict) and isinstance(e.get("kind"), str) and _number(e.get("at"), float) > at_ms
    ]


def bus_diagnostics(d, timeout: float = 10.0) -> list[dict] | None:
    """Every account's bus diagnostics on the app's page (parse_bus); None without a dev build or DevTools."""
    return parse_bus(webview.page_value(d, BUS_EXPRESSION, timeout))


def call_build(d, timeout: float = 10.0) -> dict | None:
    """``{hook, stats}`` of the app's page: whether __erplibreTest and __erplibreCallStats exist.

    None when no debuggable WebView answers (a release build, the app not
    running, DevTools silent).
    """
    value = webview.page_value(d, BUILD_EXPRESSION, timeout)
    if not isinstance(value, dict):
        return None
    return {"hook": value.get("hook") is True, "stats": value.get("stats") is True}


def build_problem(build: dict | None) -> str | None:
    """Why a call_build() result cannot run the call scenarios; None when it can."""
    if build is None:
        return tr(
            "DevTools de l'app muet : il faut une version de développement de l'app, lancée",
            "the app's DevTools silent: a development build of the app, running, is needed",
        )
    if not build["hook"]:
        return tr(
            "window.__erplibreTest absent : il faut une version de développement de l'app",
            "window.__erplibreTest absent: a development build of the app is needed",
        )
    if not build["stats"]:
        return tr(
            "__erplibreCallStats absent : version sans appels vocaux (CALL_VOICE=1) ou app pas encore démarrée",
            "__erplibreCallStats absent: a build without voice calls (CALL_VOICE=1) or the app not started yet",
        )
    return None


def hook_expression(method: str, args: list) -> str:
    """The expression calling window.__erplibreTest[method](...args); ValueError for a method that is no name."""
    if not isinstance(method, str) or not _METHOD.fullmatch(method):
        raise ValueError(tr(f"méthode invalide : {method!r}", f"invalid method: {method!r}"))
    return HOOK_EXPRESSION.replace("__NAME_JSON__", json.dumps(method)).replace("__ARGS_JSON__", json.dumps(list(args)))


def call_hook(d, method: str, *args, timeout: float = 20.0) -> object:
    """What window.__erplibreTest[method](*args) resolves to on the app's page.

    Raises HookUnavailable when the page answers without such a hook or
    method, UiError when DevTools does not answer (a release build) or
    the call rejects.
    """
    reply = webview.page_value(d, hook_expression(method, list(args)), timeout)
    if isinstance(reply, dict) and reply.get("missing"):
        raise HookUnavailable(
            tr(
                f"window.__erplibreTest.{method} absent : il faut une version de développement de l'app",
                f"window.__erplibreTest.{method} absent: a development build of the app is needed",
            )
        )
    if not isinstance(reply, dict) or reply.get("ok") is not True:
        raise UiError(
            tr(
                f"__erplibreTest.{method} : aucune réponse (DevTools muet ou appel rejeté)",
                f"__erplibreTest.{method}: no answer (DevTools silent or the call rejected)",
            )
        )
    return reply.get("value")
