"""Shared by the call scenarios: the run's setup, the web peer, the app's call screens, Android's view and audio.

Not a scenario: scenarios/__init__.py does not list it.

What every call scenario needs, else each of its checks is skipped:

- the call keys (config.call_config): the chat_push keys, which name the
  phone's account (UIA_SELF_LOGIN) and the peer's (UIA_PEER_LOGIN) on the
  bench's Odoo 18, and the web call peer (UIA_CALLPEER_URL,
  UIA_CALLPEER_TOKEN), which the bench starts and writes;
- the web call peer answering /health;
- a development build of the app with voice calls on: the scenarios
  open screens through window.__erplibreTest, read the call's audio
  counters through __erplibreCallStats and the buses through
  __erplibreBusDiagnostics (webview_stats); ready() reads the first two
  before anything else on the device (webview_stats.call_build);
- the app logged in to that account (bench_setup), its microphone
  allowed.

CallRun.ready() logs the PC in as both users over JSON-RPC (the
server's view: members, invitations, rtc sessions), logs the web peer
``a`` in as the peer user and finds the account's config id in the
app's chat sources. run_steps() runs a scenario's steps as checks: a
failed or skipped gate step skips the steps after it, and the run's
cleanup (every peer hangs up, the app's call is hung up, settings put
back) runs whatever happened.

Audio both ways (assert_audio_both_ways): over ``seconds``, each side
receives at least AUDIO_RATIO × PACKETS_PER_SECOND × seconds new audio
packets (Opus sends one every 20 ms). The app's received energy must
grow, since the peer sends a 440 Hz tone; the peer's must grow too
unless the app runs on an emulator, which sends silence.
"""

from __future__ import annotations

import dataclasses
import re
import shlex
import time
from typing import Callable
from urllib.parse import quote

from uia import chat, dumpsys_call, notifications, webview_stats
from uia.callpeer import CallPeer, CallPeerError
from uia.config import CallConfig, call_config
from uia.device import PACKAGE
from uia.errors import AdbError, ScenarioSkipped, UiError, UiTimeout
from uia.lang import tr
from uia.media_nfc import phone_time
from uia.odoo import OdooClient, OdooError
from uia.runner import PASS

CHANNEL_MODEL = "discuss.channel"
MEMBER_MODEL = "discuss.channel.member"

# The bench's conversations (ERPLibre script/todo/mobile_bench.py CHANNEL, CHANNEL_PUBLIC)
GROUP_CHANNEL = "Bench chat"
PUBLIC_CHANNEL = "Bench channel"

# The app's strings, src/i18n/fr.ts
VOICE_CALL_DESC = "Démarrer un appel"  # chat.header_voice_call, aria-label of the header's 📞
JOIN_LABEL = "Rejoindre"  # chat.header_join_call, the « Join » pill
MENU_DESC = "Options"  # nav.options, aria-label of the thread's ⋮
CALL_SETTINGS = "Paramètres de l'appel"  # chat.header_call_settings, item of the ⋮ menu
ANSWER = "Répondre"  # chat.call_answer
DECLINE = "Refuser"  # chat.call_decline
HANGUP = "Raccrocher"  # chat.call_hangup
ROUTE_BUTTON = "Sortie audio"  # chat.call_route
ROUTE_LABELS = {"earpiece": "Écouteur", "speaker": "Haut-parleur"}  # chat.call_route_earpiece, _speaker
RECONNECTING = "Reconnexion…"  # chat.call_reconnecting
HELD = "En attente"  # chat.call_held
KICKED = "Poursuivi sur un autre appareil"  # chat.call_kicked
SFU_REFUSED = "Ce serveur fait passer cet appel par un SFU"  # chat.call_sfu_unsupported, its start
SILENT_HINT = "Sans sonnerie"  # chat.call_silent, its start
ALWAYS_RING = "Toujours sonner pour les appels"  # chat.call_always_ring, the <label> of its box
CALL_SCREEN = "/chat/call"  # the call screen's route

PACKETS_PER_SECOND = 50
AUDIO_RATIO = 0.8
RING_TIMEOUT = 30  # seconds the app rings before the call is missed (callProtocol)
PEER_TIMEOUT = 30  # seconds for the peer's view to follow the app
SESSION_GONE = 10  # seconds for a left session to leave the peer's channel

LOG_TAGS = ("ErplibreCall:I", "Capacitor/Console:I", "AndroidRuntime:E", "NotificationService:W", "*:S")

_EMULATOR = re.compile(r"emulator-\d+")


def _ends_with(label: str) -> re.Pattern[str]:
    """A node text that is label, or ends with it after an icon (``✆ Raccrocher``)."""
    return re.compile(rf"(?:^|\s){re.escape(label)}$")


# ── Pure helpers ─────────────────────────────────────────────────────────


def _same_server(a: str, b: str) -> bool:
    def norm(u: str) -> str:
        return re.sub(r"^https?://", "", u.strip().lower()).rstrip("/")

    return norm(a) == norm(b)


def config_id_of(sources: list, server: str | None, login: str, db: str) -> str | None:
    """The config id of the app's chat source for (server, login, db); None when none or several match.

    A config id is ``<url>|<login>|<db>`` (syncConfigIdFor); the url is
    compared without scheme, case nor trailing slash (sameServerUrl).
    server None matches any url: an emulator reaches the bench by
    another address than the phone.
    """
    found = []
    for source in sources if isinstance(sources, list) else []:
        config_id = source.get("configId") if isinstance(source, dict) else None
        if not isinstance(config_id, str) or config_id.count("|") < 2:
            continue
        url, user, database = config_id.rsplit("|", 2)
        if user == login and database == db and (server is None or _same_server(url, server)):
            found.append(config_id)
    return found[0] if len(found) == 1 else None


def thread_path(config_id: str, channel_id: int) -> str:
    """The app's route of a conversation, its config id encoded (encodeURIComponent)."""
    return f"/chat/{quote(config_id, safe='')}/{channel_id}"


def peer_totals(connections: list[dict]) -> tuple[int, float]:
    """The inbound audio packets and energy of the web peer's stats, summed over its connections."""
    packets = sum(int(c.get("packetsReceived") or 0) for c in connections)
    energy = sum(float(c.get("totalAudioEnergy") or 0) for c in connections)
    return packets, energy


def audio_verdict(
    before: tuple[int, float], after: tuple[int, float], seconds: float, need_energy: bool = True
) -> str | None:
    """None when (packets, energy) grew as audio both ways asks over seconds, else why not."""
    wanted = int(AUDIO_RATIO * PACKETS_PER_SECOND * seconds)
    packets = after[0] - before[0]
    if packets < wanted:
        return tr(
            f"{packets} paquets reçus en {seconds:g} s, {wanted} attendus",
            f"{packets} packets in {seconds:g} s, {wanted} expected",
        )
    if need_energy and after[1] <= before[1]:
        return tr(f"énergie reçue figée à {after[1]:.4f}", f"received energy stuck at {after[1]:.4f}")
    return None


def per_connection_problems(before: dict[int, int], after: dict[int, int], seconds: float, count: int) -> list[str]:
    """Why the inbound packets of count connections did not each grow as audio asks over seconds; [] when they did.

    before and after map a connection (a session id, or the peer's
    connection id) to its inbound packets; a connection absent before
    counts from 0.
    """
    wanted = int(AUDIO_RATIO * PACKETS_PER_SECOND * seconds)
    problems = []
    if len(after) < count:
        problems.append(
            tr(f"{len(after)} connexion(s), {count} attendue(s)", f"{len(after)} connection(s), {count} expected")
        )
    for key, packets in sorted(after.items()):
        gained = packets - before.get(key, 0)
        if gained < wanted:
            problems.append(
                tr(f"#{key} : {gained} paquets, {wanted} attendus", f"#{key}: {gained} packets, {wanted} expected")
            )
    return problems


def other_sessions(state: dict) -> list[int]:
    """The rtc session ids of the peer's channel other than the peer's own, in order."""
    own = state.get("selfSessionId")
    ids = state.get("sessionIds") if isinstance(state.get("sessionIds"), list) else []
    return [i for i in ids if isinstance(i, int) and i != own]


def ping_sessions(result, channel_id: int) -> tuple[set[int], set[int]] | None:
    """The (current, removed) rtc session ids a ``/discuss/channel/ping`` answer gives channel_id; None when unreadable.

    The answer is a Store result: ``{"discuss.channel": [{"id": …,
    "rtcSessions": [["ADD", [ids]], ["DELETE", [ids]]]}], …}``, an id being
    an integer or ``{"id": …}``. Before answering, the server removes every
    session of the channel idle for 75 s; DELETE lists the asked ids it no
    longer holds.
    """
    channels = result.get(CHANNEL_MODEL) if isinstance(result, dict) else None
    rows = [c for c in channels if isinstance(c, dict)] if isinstance(channels, list) else []
    row = next((c for c in rows if c.get("id") == channel_id), None)
    if row is None or not isinstance(row.get("rtcSessions"), list):
        return None
    found: dict[str, set[int]] = {"ADD": set(), "DELETE": set()}
    for command in row["rtcSessions"]:
        if not (isinstance(command, list) and len(command) == 2 and command[0] in found):
            continue
        for item in command[1] if isinstance(command[1], list) else []:
            value = item.get("id") if isinstance(item, dict) else item
            if isinstance(value, int) and not isinstance(value, bool):
                found[command[0]].add(value)
    return found["ADD"], found["DELETE"]


def quiet_window(now: int) -> tuple[int, int]:
    """Quiet hours from an hour before now to an hour after, minutes from midnight, wrapped."""
    return (now - 60) % 1440, (now + 60) % 1440


def phone_minutes(date_output: str) -> int | None:
    """Minutes from midnight of the phone's ``date +%H:%M``; None when unreadable."""
    m = re.fullmatch(r"\s*(\d{1,2}):(\d{2})\s*", date_output or "")
    if not m or int(m.group(1)) > 23 or int(m.group(2)) > 59:
        return None
    return int(m.group(1)) * 60 + int(m.group(2))


def is_emulator(serial: str | None) -> bool:
    """Whether an adb serial is an emulator's (``emulator-<port>``)."""
    return bool(serial) and bool(_EMULATOR.fullmatch(serial))


def emulator_serials(devices_output: str) -> list[str]:
    """The emulators ``adb devices`` lists as ready (state ``device``)."""
    serials = []
    for line in devices_output.splitlines():
        parts = line.split()
        if len(parts) >= 2 and parts[1] == "device" and is_emulator(parts[0]):
            serials.append(parts[0])
    return serials


def choose_emulator(wanted: str, ready: list[str]) -> str:
    """The emulator a scenario drives beside the device of the run; ScenarioSkipped naming why none.

    wanted is UIA_EMU_SERIAL, the one the bench checked ready: it must be
    among ready (emulator_serials). Without it, the only emulator ready
    is taken; several leave the choice to UIA_EMU_SERIAL.
    """
    if wanted:
        if wanted in ready:
            return wanted
        raise ScenarioSkipped(
            tr(
                f"émulateur {wanted} (UIA_EMU_SERIAL) absent des appareils prêts d'adb",
                f"emulator {wanted} (UIA_EMU_SERIAL) not among adb's ready devices",
            )
        )
    if len(ready) == 1:
        return ready[0]
    if not ready:
        raise ScenarioSkipped(
            tr("aucun émulateur en marche (ERPLibre_API_35)", "no emulator running (ERPLibre_API_35)")
        )
    raise ScenarioSkipped(
        tr(
            f"{len(ready)} émulateurs en marche ({', '.join(ready)}) : UIA_EMU_SERIAL désigne le bon",
            f"{len(ready)} emulators running ({', '.join(ready)}): UIA_EMU_SERIAL names the one",
        )
    )


def skipper(reason: str) -> Callable[[], None]:
    def skip() -> None:
        raise ScenarioSkipped(reason)

    return skip


def wait_until(what: str, fn: Callable[[], object], timeout: float, poll: float = 1.0):
    """fn()'s first truthy value, polled every poll seconds; UiTimeout naming what after timeout."""
    deadline = time.monotonic() + timeout
    while True:
        value = fn()
        if value:
            return value
        if time.monotonic() >= deadline:
            raise UiTimeout(tr(f"{what} : rien après {timeout:.0f} s", f"{what}: nothing after {timeout:.0f} s"))
        time.sleep(poll)


# ── The run ──────────────────────────────────────────────────────────────


class CallRun:
    """The state a call scenario's steps share: configuration, Odoo sessions, web peers, the app's account.

    ready() prepares it once and raises ScenarioSkipped naming what is
    missing; a failure of the preparation is kept and raised again.
    device is the one the app's screens and Android's dumps are read on,
    ctx.device by default (on_device gives a run for a second one).
    emulator_account makes device the bench's emulator beside ctx.device:
    ready() then checks that ``adb devices`` lists it ready, and takes its
    app's account as UIA_EMU_LOGIN, its chat source on any server url.
    """

    def __init__(self, ctx, device=None, *, emulator_account: bool = False):
        self.ctx = ctx
        self.d = device or ctx.device
        self.emulator_account = emulator_account
        self.cfg: CallConfig | None = None
        self.self_client: OdooClient | None = None
        self.peer_client: OdooClient | None = None
        self.self_partner = 0
        self.peer_partner = 0
        self.config_id = ""
        self.peer: CallPeer | None = None
        self.peers: list[CallPeer] = []
        self.failure: Exception | None = None
        self.undo: list[tuple[str, Callable[[], None]]] = []
        self._direct = 0

    # ── setup ─────────────────────────────────────────────────────────────

    def ready(self) -> None:
        if self.failure is not None:
            raise ScenarioSkipped(tr(f"préparation impossible : {self.failure}", f"setup failed: {self.failure}"))
        if self.peer is None:
            try:
                self._prepare()
            except ScenarioSkipped:
                raise
            except Exception as exc:
                self.failure = exc
                raise

    def _prepare(self) -> None:
        try:
            cfg = call_config(self.ctx.config)
        except ValueError as exc:
            raise ScenarioSkipped(str(exc)) from None
        if cfg.missing:
            where = self.ctx.config.get("_path") or "private/mobile/uiautomator.env"
            keys = ", ".join(cfg.missing)
            raise ScenarioSkipped(
                tr(f"{keys} non défini(s) ({where} ou environnement)", f"{keys} not set ({where} or environment)")
            )
        if self.emulator_account:
            if not cfg.emu_login or not cfg.emu_password:
                raise ScenarioSkipped(
                    tr("UIA_EMU_LOGIN ou UIA_EMU_PASSWORD non défini", "UIA_EMU_LOGIN or UIA_EMU_PASSWORD not set")
                )
            emulator_chat = dataclasses.replace(cfg.chat, self_login=cfg.emu_login, self_password=cfg.emu_password)
            cfg = dataclasses.replace(cfg, chat=emulator_chat)
        try:
            peer = CallPeer(cfg.peer_url, cfg.peer_token, "a")
            self_client = OdooClient(cfg.chat.server, cfg.chat.db, allow_http=cfg.chat.allow_http)
            peer_client = OdooClient(cfg.chat.server, cfg.chat.db, allow_http=cfg.chat.allow_http)
        except ValueError as exc:
            raise ScenarioSkipped(str(exc)) from None
        if not peer.health():
            raise ScenarioSkipped(tr("pair web d'appel arrêté (banc d'essai)", "web call peer not running (bench)"))
        if self.emulator_account:
            choose_emulator(self.d.serial, emulator_serials(self.ctx.device.adb("devices").decode("utf-8", "replace")))
        problem = webview_stats.build_problem(webview_stats.call_build(self.d))
        if problem:
            raise ScenarioSkipped(problem)
        try:
            sources = webview_stats.call_hook(self.d, "chatSources")
        except webview_stats.HookUnavailable as exc:
            raise ScenarioSkipped(str(exc)) from None
        server = None if self.emulator_account else cfg.chat.server
        config_id = config_id_of(sources, server, cfg.chat.self_login, cfg.chat.db)
        if config_id is None:
            raise ScenarioSkipped(
                tr(
                    f"l'app n'a pas de compte de clavardage {cfg.chat.self_login} sur {cfg.chat.server} (bench_setup)",
                    f"the app has no chat account {cfg.chat.self_login} on {cfg.chat.server} (bench_setup)",
                )
            )
        self_client.login(cfg.chat.self_login, cfg.chat.self_password)
        peer_client.login(cfg.chat.peer_login, cfg.chat.peer_password)
        self.self_partner = self_client.partner_id()
        self.peer_partner = peer_client.partner_id()
        peer.login(cfg.chat.peer_login)
        self.cfg, self.self_client, self.peer_client, self.config_id = cfg, self_client, peer_client, config_id
        self.peer = peer
        self.peers.append(peer)
        self.ctx.log(
            tr(
                f"compte de l'app : {cfg.chat.self_login}, pair web : {cfg.chat.peer_login}",
                f"app account: {cfg.chat.self_login}, web peer: {cfg.chat.peer_login}",
            )
        )

    def on_device(self, device, config_id: str) -> CallRun:
        """A run of the same configuration and servers whose app is the one on device, its account config_id.

        It holds no web peer: cleanup() of the returned run only hangs up
        the app of device.
        """
        other = CallRun(self.ctx, device)
        other.cfg, other.self_client, other.peer_client = self.cfg, self.self_client, self.peer_client
        other.self_partner, other.peer_partner, other.config_id = self.self_partner, self.peer_partner, config_id
        other.peer = self.peer
        return other

    def new_peer(self, name: str, user: str) -> CallPeer:
        """A second web peer named name, logged in as the bench user user; hung up by cleanup."""
        peer = CallPeer(self.cfg.peer_url, self.cfg.peer_token, name)
        peer.login(user)
        self.peers.append(peer)
        return peer

    # ── server ────────────────────────────────────────────────────────────

    def direct_chat_id(self) -> int:
        """The direct chat between the peer and the phone's user; channel_get (which creates it) when none."""
        if self._direct:
            return self._direct
        rows = self.peer_client.call_kw(
            CHANNEL_MODEL,
            "search_read",
            [
                [
                    ["channel_type", "=", "chat"],
                    ["channel_member_ids.partner_id", "=", self.self_partner],
                    ["channel_member_ids.partner_id", "=", self.peer_partner],
                ]
            ],
            {"fields": ["id"], "limit": 1, "order": "id"},
        )
        if rows:
            self._direct = int(rows[0]["id"])
            return self._direct
        result = self.peer_client.call_kw(CHANNEL_MODEL, "channel_get", [], {"partners_to": [self.self_partner]})
        channels = result.get(CHANNEL_MODEL) if isinstance(result, dict) else None
        if isinstance(channels, list) and channels and isinstance(channels[0].get("id"), int):
            self._direct = channels[0]["id"]
        elif isinstance(result, dict) and isinstance(result.get("id"), int):
            self._direct = result["id"]
        else:
            raise UiError(tr("channel_get n'a pas rendu de conversation", "channel_get returned no channel"))
        return self._direct

    def channel_id(self, name: str) -> int:
        """The id of the bench's conversation name, the phone's user a member; ScenarioSkipped when absent."""
        rows = self.self_client.call_kw(
            CHANNEL_MODEL,
            "search_read",
            [[["name", "=", name], ["channel_member_ids.partner_id", "=", self.self_partner]]],
            {"fields": ["id"], "limit": 2, "order": "id"},
        )
        if len(rows) != 1:
            raise ScenarioSkipped(
                tr(
                    f"« {name} » introuvable ou en double pour {self.cfg.chat.self_login} (gabarit du banc)",
                    f"« {name} » missing or doubled for {self.cfg.chat.self_login} (bench template)",
                )
            )
        return int(rows[0]["id"])

    def inviting_session(self, channel_id: int) -> int:
        """The rtc session inviting the phone's user in channel_id (member's rtc_inviting_session_id), 0 when none."""
        rows = self.self_client.call_kw(
            MEMBER_MODEL,
            "search_read",
            [[["channel_id", "=", channel_id], ["partner_id", "=", self.self_partner]]],
            {"fields": ["rtc_inviting_session_id"], "limit": 1},
        )
        value = rows[0].get("rtc_inviting_session_id") if rows else False
        if isinstance(value, list) and value:
            return int(value[0])
        return int(value) if isinstance(value, int) and not isinstance(value, bool) else 0

    def mute_channel(self, channel_id: int, minutes: int) -> None:
        """Mutes channel_id for the phone's user for minutes (0 lifts it), as the phone's user."""
        self.self_client.route("/discuss/settings/mute", {"minutes": minutes, "channel_id": channel_id})

    # ── the app ───────────────────────────────────────────────────────────

    def open_path(self, path: str) -> None:
        """Shows the app's route path, as a tap on a link does (__erplibreTest.open); the app comes to the front."""
        if self.d.foreground_package() != PACKAGE:
            self.d.launch()
            time.sleep(1.5)
        webview_stats.call_hook(self.d, "open", path)
        time.sleep(1.0)

    def open_thread(self, channel_id: int) -> None:
        """Opens the conversation channel_id of the account and waits for its header."""
        self.open_path(thread_path(self.config_id, channel_id))
        self.d.wait_for(desc=MENU_DESC, timeout=20)

    def start_call(self, channel_id: int) -> None:
        """Opens the conversation and taps its 📞 « Démarrer un appel »."""
        self.open_thread(channel_id)
        self.d.tap(self.d.wait_for(desc=VOICE_CALL_DESC, timeout=20))

    def join_pill(self, timeout: float = 20):
        """The « Rejoindre » pill of the open conversation."""
        return self.d.wait_for(regex=_ends_with(JOIN_LABEL), timeout=timeout)

    def ringing_overlay(self, timeout: float = RING_TIMEOUT):
        """The in-app ringing overlay's nodes, once its « Répondre » shows."""
        return self.d.wait_dump(timeout, text=ANSWER, class_name="Button")

    def answer_in_app(self, timeout: float = RING_TIMEOUT) -> None:
        self.d.tap(self.d.wait_for(text=ANSWER, class_name="Button", timeout=timeout))

    def decline_in_app(self, timeout: float = RING_TIMEOUT) -> None:
        self.d.tap(self.d.wait_for(text=DECLINE, class_name="Button", timeout=timeout))

    def open_call_screen(self) -> None:
        self.open_path(CALL_SCREEN)

    def hangup_in_app(self) -> None:
        """Opens the call screen and taps « Raccrocher »."""
        self.open_call_screen()
        self.d.tap(self.d.wait_for(regex=_ends_with(HANGUP), timeout=15))

    def choose_route(self, route: str) -> bool:
        """Chooses route (ROUTE_LABELS) in the call settings sheet; False when the sheet does not offer it."""
        self.open_call_screen()
        self.d.tap(self.d.wait_for(regex=_ends_with(ROUTE_BUTTON), timeout=15))
        node = self.d.find(text=ROUTE_LABELS[route])
        if node is None:
            time.sleep(1.0)
            node = self.d.find(text=ROUTE_LABELS[route])
        if node is None:
            self.d.back()
            return False
        self.d.tap(node)
        time.sleep(0.5)
        self.d.back()
        return True

    def call_settings(self, channel_id: int) -> None:
        """Opens « Paramètres de l'appel » from the conversation's ⋮ menu."""
        self.open_thread(channel_id)
        self.d.tap(self.d.wait_for(desc=MENU_DESC, timeout=15))
        self.d.tap(self.d.wait_for(regex=_ends_with(CALL_SETTINGS), timeout=10))
        self.d.wait_for(text=ALWAYS_RING, timeout=10)

    # ── the web peer ──────────────────────────────────────────────────────

    def wait_peer_ringing(self, peer: CallPeer, channel_id: int, timeout: float = PEER_TIMEOUT) -> None:
        wait_until(
            tr(f"le pair {peer.name} sonne dans #{channel_id}", f"peer {peer.name} rings in #{channel_id}"),
            lambda: channel_id in (peer.state().get("ringing") or []),
            timeout,
        )

    def wait_new_session(self, peer: CallPeer, known: set[int], timeout: float = PEER_TIMEOUT) -> int:
        """The first rtc session of the peer's channel, other than its own and known, once one shows."""

        def new() -> int:
            fresh = [s for s in other_sessions(peer.state()) if s not in known]
            return fresh[0] if fresh else 0

        return wait_until(
            tr("une nouvelle session dans l'appel du pair", "a new session in the peer's call"), new, timeout
        )

    def wait_session_gone(self, peer: CallPeer, session_id: int, timeout: float = SESSION_GONE) -> None:
        wait_until(
            tr(f"la session {session_id} quitte l'appel du pair", f"session {session_id} leaves the peer's call"),
            lambda: session_id not in other_sessions(peer.state()),
            timeout,
        )

    def phone_in_call(self, peer: CallPeer, channel_id: int, timeout: float = PEER_TIMEOUT) -> int:
        """The phone starts a call in channel_id and peer answers; the phone's session id."""
        known = set(other_sessions(peer.state()))
        peer.open(channel_id)
        self.start_call(channel_id)
        self.wait_peer_ringing(peer, channel_id, timeout)
        peer.accept()
        session = self.wait_new_session(peer, known, timeout)
        self.ctx.log(tr(f"appel en cours : session {session} de l'app", f"call up: app session {session}"))
        return session

    def ring_from_peer(self, peer: CallPeer, channel_id: int) -> set[int]:
        """peer calls in channel_id; once the server holds the phone's invitation and the app's overlay shows.

        Returns the sessions of the peer's channel other than its own,
        before the call: a later new one is the phone's.
        """
        peer.open(channel_id)
        known = set(other_sessions(peer.state()))
        peer.call(channel_id)
        wait_until(
            tr(f"invitation du téléphone dans #{channel_id}", f"phone's invitation in #{channel_id}"),
            lambda: self.inviting_session(channel_id),
            PEER_TIMEOUT,
        )
        self.ringing_overlay()
        return known

    def wait_ring_over(self, timeout: float = 15) -> None:
        """The overlay's « Répondre » and the incoming notification gone."""
        self.d.wait_gone(timeout, text=ANSWER, class_name="Button")
        wait_until(
            tr("notification d'invitation retirée", "invitation notification removed"),
            lambda: not dumpsys_call.call_notifications(self.records(), dumpsys_call.CHANNEL_INCOMING),
            timeout,
            2.0,
        )

    def wait_invitation_withdrawn(self, channel_id: int, timeout: float = 15) -> None:
        wait_until(
            tr(f"invitation du téléphone retirée de #{channel_id}", f"phone's invitation withdrawn from #{channel_id}"),
            lambda: not self.inviting_session(channel_id),
            timeout,
        )

    def assert_peer_alone(self, peer: CallPeer, channel_id: int, known: set[int]) -> None:
        """peer keeps its own session in channel_id, and no session of the phone joined."""
        state = peer.state()
        if state.get("channelId") != channel_id or not state.get("selfSessionId"):
            raise UiError(tr(f"le pair a quitté l'appel : {state}", f"the peer left the call: {state}"))
        joined = [s for s in other_sessions(state) if s not in known]
        if joined:
            raise UiError(tr(f"session(s) {joined} entrée(s) dans l'appel", f"session(s) {joined} joined the call"))

    # ── Android ───────────────────────────────────────────────────────────

    def mark(self) -> str:
        """The phone's time, for logcat_since."""
        return phone_time(self.d)

    def logcat_since(self, mark: str) -> str:
        """The call's log lines (LOG_TAGS) since mark."""
        return self.d.shell("logcat", "-d", "-t", shlex.quote(mark), *LOG_TAGS, check=False, timeout=60)

    def records(self) -> list[notifications.NotificationRecord]:
        """Every posted notification (``dumpsys notification --noredact``)."""
        return notifications.parse_notifications(self.d.shell("dumpsys", "notification", "--noredact", timeout=60))

    def wait_call_notification(self, channel: str, timeout: float = 20) -> notifications.NotificationRecord:
        """The app's one call notification on channel; UiError when there are several."""

        def found():
            return dumpsys_call.call_notifications(self.records(), channel)

        records = wait_until(
            tr(f"notification d'appel sur {channel}", f"call notification on {channel}"), found, timeout, 2.0
        )
        if len(records) != 1:
            raise UiError(
                tr(
                    f"{len(records)} notifications d'appel sur {channel}",
                    f"{len(records)} call notifications on {channel}",
                )
            )
        return records[0]

    def assert_no_call_notification(self, channel: str, window: float) -> None:
        """No call notification of the app on channel during window seconds."""
        deadline = time.monotonic() + window
        while True:
            records = dumpsys_call.call_notifications(self.records(), channel)
            if records:
                raise UiError(
                    tr(
                        f"notification d'appel sur {channel} : {records[0].short()}",
                        f"call notification on {channel}: {records[0].short()}",
                    )
                )
            if time.monotonic() >= deadline:
                return
            time.sleep(3.0)

    def app_pid(self) -> int | None:
        out = self.d.shell("pidof", PACKAGE, check=False).split()
        return int(out[0]) if out and out[0].isdigit() else None

    def telecom_app_calls(self) -> list[dict]:
        return dumpsys_call.app_calls(dumpsys_call.telecom_calls(self.d.shell("dumpsys", "telecom", timeout=60)))

    def wait_telecom_state(self, state: str, timeout: float = 15) -> dict:
        """The app's one Telecom call once in state."""

        def one():
            calls = self.telecom_app_calls()
            return calls[0] if len(calls) == 1 and calls[0]["state"] == state else None

        return wait_until(tr(f"appel Telecom de l'app {state}", f"app's Telecom call {state}"), one, timeout, 2.0)

    def wait_no_telecom_call(self, timeout: float = 15) -> None:
        wait_until(
            tr("plus d'appel Telecom de l'app", "no Telecom call of the app left"),
            lambda: not self.telecom_app_calls(),
            timeout,
            2.0,
        )

    def remove_task(self) -> None:
        """Swipes the app's card away in Recents, as a person does; the process stays, the task goes."""
        self.d.keyevent(187)  # KEYCODE_APP_SWITCH
        time.sleep(2.0)
        width, height = self.d.screen_size()
        x = width // 2
        self.d.shell("input", "swipe", str(x), str(height * 55 // 100), str(x), str(height // 20), "250")
        time.sleep(1.5)
        self.d.keyevent(3)  # KEYCODE_HOME

    # ── audio ─────────────────────────────────────────────────────────────

    def app_stats(self) -> dict[int, dict]:
        stats = webview_stats.inbound(self.d)
        if stats is None:
            raise UiError(
                tr(
                    "__erplibreCallStats illisible : version de développement et DevTools nécessaires",
                    "__erplibreCallStats unreadable: a development build and DevTools are needed",
                )
            )
        return stats

    def assert_audio_both_ways(self, peer: CallPeer, seconds: float = 20) -> None:
        """Both sides receive audio over seconds (see the module comment)."""
        peer_before, app_before = peer_totals(peer.stats()), webview_stats.inbound_totals(self.app_stats())
        time.sleep(seconds)
        peer_after, app_after = peer_totals(peer.stats()), webview_stats.inbound_totals(self.app_stats())
        problems = []
        peer_problem = audio_verdict(peer_before, peer_after, seconds, need_energy=not is_emulator(self.d.serial))
        if peer_problem:
            problems.append(tr(f"pair : {peer_problem}", f"peer: {peer_problem}"))
        app_problem = audio_verdict(app_before, app_after, seconds)
        if app_problem:
            problems.append(tr(f"app : {app_problem}", f"app: {app_problem}"))
        if problems:
            raise UiError(" ; ".join(problems))
        peer_gain, app_gain = peer_after[0] - peer_before[0], app_after[0] - app_before[0]
        self.ctx.log(
            tr(
                f"audio : pair +{peer_gain} paquets, app +{app_gain} en {seconds:g} s",
                f"audio: peer +{peer_gain} packets, app +{app_gain} in {seconds:g} s",
            )
        )

    # ── cleanup ───────────────────────────────────────────────────────────

    def cleanup(self) -> None:
        """Puts back what the steps changed (undo, last first), then every peer and the app hang up."""
        while self.undo:
            what, fn = self.undo.pop()
            try:
                fn()
            except (AdbError, AssertionError, CallPeerError, OdooError, OSError) as exc:
                self.ctx.manual(tr(f"remettre à la main : {what} ({exc})", f"put back by hand: {what} ({exc})"))
        for peer in self.peers:
            try:
                peer.hangup()
            except CallPeerError:
                pass
        if self.peer is not None:
            self.hangup_if_in_call()

    def hangup_if_in_call(self) -> None:
        """Hangs the app's call up when Telecom holds one; a failure is ignored (cleanup)."""
        try:
            if self.telecom_app_calls():
                self.hangup_in_app()
        except (AdbError, AssertionError):
            pass


def run_steps(ctx, run: CallRun, steps: list[tuple[str, Callable[[], None]]], gates: int = 1) -> None:
    """Runs each (name, fn) of steps as a check, then run.cleanup().

    run.ready() goes first: when it skips, every check is skipped with its
    reason; when it fails, the first check fails with it and the others
    are skipped. A step among the first gates that does not pass skips
    every step after it.
    """
    try:
        run.ready()
    except ScenarioSkipped as exc:
        for name, _ in steps:
            ctx.check(name, skipper(str(exc)))
        return
    except Exception as exc:  # noqa: BLE001 — recorded as the first check's failure
        failure = exc

        def fail() -> None:
            raise failure

        ctx.check(steps[0][0], fail)
        for name, _ in steps[1:]:
            ctx.check(name, skipper(tr(f"{steps[0][0]} n'a pas réussi", f"{steps[0][0]} did not pass")))
        return
    blocked = ""
    try:
        for index, (name, fn) in enumerate(steps):
            if blocked:
                ctx.check(name, skipper(tr(f"{blocked} n'a pas réussi", f"{blocked} did not pass")))
                continue
            result = ctx.check(name, fn)
            if index < gates and result.status != PASS:
                blocked = name
    finally:
        run.cleanup()


# ── Checks shared by the scenarios ───────────────────────────────────────


def check_telecom_self_managed(run: CallRun) -> None:
    """dumpsys telecom shows one call of the app, self-managed and ACTIVE."""
    calls = run.telecom_app_calls()
    if len(calls) != 1:
        raise UiError(
            tr(
                f"{len(calls)} appel(s) Telecom de l'app, 1 attendu",
                f"{len(calls)} Telecom call(s) of the app, 1 expected",
            )
        )
    call = calls[0]
    if not call["self_managed"] or call["state"] != "ACTIVE":
        raise UiError(tr(f"appel Telecom {call}", f"Telecom call {call}"))
    run.ctx.log(f"telecom: {call['id']} {call['state']} self_mng")


def check_fgs(run: CallRun) -> None:
    """CallForegroundService runs in the foreground with the types phoneCall and microphone."""
    text = run.d.shell("dumpsys", "activity", "services", PACKAGE, timeout=60)
    types = dumpsys_call.fgs_types(text, PACKAGE, dumpsys_call.CALL_SERVICE)
    if not {"phoneCall", "microphone"} <= types:
        shown = ", ".join(sorted(types)) or tr("aucun", "none")
        raise UiError(tr(f"types du service d'appel : {shown}", f"call service types: {shown}"))


def check_audio_mode(run: CallRun) -> None:
    """dumpsys audio reads MODE_IN_COMMUNICATION."""
    mode = dumpsys_call.audio_mode(run.d.shell("dumpsys", "audio", timeout=60))
    if mode != "MODE_IN_COMMUNICATION":
        raise UiError(tr(f"mode audio : {mode or 'illisible'}", f"audio mode: {mode or 'unreadable'}"))


def check_route_matches_speaker(run: CallRun) -> None:
    """The call settings choose the speaker, then the earpiece; the speaker flag or the device follows.

    On API 26–30 CallSpeakerGuard logs at least one speakerphone line and
    none ``ineffective`` nor ``limit``; from API 31 the communication
    device of dumpsys audio is the route chosen last. Below 26 the legacy
    backend sets the speaker itself: skipped.
    """
    sdk = run.d.sdk()
    if sdk and sdk < 26:
        raise ScenarioSkipped(
            tr(f"API {sdk} : le haut-parleur suit le mode hérité", f"API {sdk}: the legacy backend owns the speaker")
        )
    mark = run.mark()
    chosen = []
    for route in ("speaker", "earpiece"):
        if run.choose_route(route):
            chosen.append(route)
            time.sleep(4.0)
    if not chosen:
        raise UiError(tr("aucune sortie audio offerte", "no audio route offered"))
    lines = dumpsys_call.speaker_lines(run.logcat_since(mark))
    if sdk >= 31:
        device = dumpsys_call.communication_device(run.d.shell("dumpsys", "audio", timeout=60))
        if not dumpsys_call.device_matches_route(chosen[-1], device):
            raise UiError(
                tr(
                    f"sortie {chosen[-1]}, appareil de communication {device}",
                    f"route {chosen[-1]}, communication device {device}",
                )
            )
        run.ctx.log(
            tr(
                f"API {sdk} : {chosen[-1]} → {device}, {len(lines)} ligne(s) du garde",
                f"API {sdk}: {chosen[-1]} → {device}, {len(lines)} guard line(s)",
            )
        )
        return
    if not lines:
        raise UiError(tr("aucune ligne speakerphone du garde", "no speakerphone line from the guard"))
    bad = dumpsys_call.speaker_problems(lines)
    if bad:
        raise UiError(tr(f"garde : {bad[0]}", f"guard: {bad[0]}"))
    run.ctx.log(
        tr(f"routes {chosen} : {[line['by'] for line in lines]}", f"routes {chosen}: {[line['by'] for line in lines]}")
    )


def check_incoming_posted(run: CallRun, mark: str) -> notifications.NotificationRecord:
    """Exactly one call notification on chat_call_incoming, and no IllegalArgumentException of NotificationManager."""
    record = run.wait_call_notification(dumpsys_call.CHANNEL_INCOMING, timeout=PEER_TIMEOUT)
    errors = dumpsys_call.notification_errors(run.logcat_since(mark), PACKAGE, run.app_pid())
    if errors:
        raise UiError(tr(f"NotificationManager : {errors[0].strip()}", f"NotificationManager: {errors[0].strip()}"))
    run.ctx.log(tr(f"invitation : {record.short()}", f"invitation: {record.short()}"))
    return record


def answer_from_shade(run: CallRun, record: notifications.NotificationRecord) -> None:
    """Taps « Répondre » on the invitation in the notification shade."""
    chat.expand_shade(run.d)
    needle = record.title or record.text
    for _ in range(2):
        row = chat.notification_row(run.d.dump(), needle)
        buttons = [n for n in row[1:] if n.label == ANSWER]
        if buttons:
            run.d.tap(buttons[0])
            return
        chevron = chat.expand_button(row)
        if chevron is None:
            break
        run.d.tap(chevron)
        time.sleep(1.0)
    chat.collapse_shade(run.d)
    raise UiError(
        tr(
            f"« {ANSWER} » absent de la notification « {needle} »",
            f"« {ANSWER} » missing from the notification « {needle} »",
        )
    )
