"""A call into a muted conversation or inside quiet hours rings silently; « Toujours sonner pour les appels » rings.

Needs what every call scenario needs (call_common). The app stays in the
foreground (its home screen) while the peer calls.

Checks, each on its own setting, in order. « Toujours sonner pour les
appels » is a setting of the whole app that overrides the mute and the
quiet hours: the first two checks untick it first, the third ticks it,
and the box is put back at the end as the first check found it.

- ``muted_conversation_silent``: the phone's user mutes the direct chat
  for an hour (``/discuss/settings/mute`` as that user, which the app
  learns by its bus); the peer calls: the app's invitation is on
  chat_call_silent, none is on chat_call_incoming, and the overlay says
  « Sans sonnerie… ». The mute is lifted afterwards;
- ``quiet_hours_silent``: the account's quiet hours are set from an
  hour before the phone's time to an hour after
  (__erplibreTest.chatPushQuietHours, as the account card sets them);
  the peer calls: silent as above. The account's quiet hours read
  before (chatPushRow) are put back;
- ``always_ring_rings``: the chat muted again, « Toujours sonner pour
  les appels » ticked in the conversation's « Paramètres de l'appel »;
  the peer calls: the invitation is on chat_call_incoming. The mute is
  lifted afterwards.

Writes on the server: three short calls of the peer, the mute and its
removal. On the phone: the quiet hours and the always-ring box, put
back; a put-back that fails is printed as a MANUAL line.
"""

from __future__ import annotations

import re
import time

from scenarios import call_common
from scenarios.call_common import CallRun
from uia import dumpsys_call, webview, webview_stats
from uia.errors import UiError
from uia.lang import tr

NAME = "call_in_muted"
TITLE = ("Appel en sourdine et « Toujours sonner »", "Muted call and « Always ring »")

CHECKS = ("muted_conversation_silent", "quiet_hours_silent", "always_ring_rings")

MUTE_MINUTES = 60
BUS_SETTLE = 3.0  # seconds for the mute to reach the app through its bus


def run(ctx) -> None:
    run_ = CallRun(ctx)
    state: dict = {"always_ring": None}  # the box as the first check read it

    def ring_once(channel_id: int, wanted: str) -> None:
        """The peer calls; the app's invitation is on the channel wanted, on no other; then the peer hangs up."""
        other = (
            dumpsys_call.CHANNEL_SILENT if wanted == dumpsys_call.CHANNEL_INCOMING else dumpsys_call.CHANNEL_INCOMING
        )
        try:
            run_.ring_from_peer(run_.peer, channel_id)
            hint = run_.d.find(regex=re.compile(rf"^{re.escape(call_common.SILENT_HINT)}"))
            run_.wait_call_notification(wanted)
            run_.assert_no_call_notification(other, 3)
            if (wanted == dumpsys_call.CHANNEL_SILENT) != (hint is not None):
                raise UiError(
                    tr(
                        f"mention « {call_common.SILENT_HINT} » {'absente' if hint is None else 'présente'}",
                        f"« {call_common.SILENT_HINT} » hint {'missing' if hint is None else 'shown'}",
                    )
                )
        finally:
            run_.peer.hangup()
            run_.wait_ring_over()

    def muted() -> None:
        channel = run_.direct_chat_id()
        always_ring(channel, False)
        run_.mute_channel(channel, MUTE_MINUTES)
        try:
            time.sleep(BUS_SETTLE)
            ring_once(channel, dumpsys_call.CHANNEL_SILENT)
        finally:
            run_.mute_channel(channel, 0)

    def quiet() -> None:
        now = call_common.phone_minutes(run_.d.shell("date", "+%H:%M"))
        if now is None:
            raise UiError(tr("heure du téléphone illisible", "phone time unreadable"))
        row = webview_stats.call_hook(run_.d, "chatPushRow", run_.config_id)
        before = (
            {"on": bool(row.get("quietOn")), "from": int(row.get("quietFrom", 0)), "to": int(row.get("quietTo", 0))}
            if isinstance(row, dict)
            else {"on": False, "from": 0, "to": 0}
        )
        start, end = call_common.quiet_window(now)
        always_ring(run_.direct_chat_id(), False)
        webview_stats.call_hook(run_.d, "chatPushQuietHours", run_.config_id, {"on": True, "from": start, "to": end})
        try:
            ring_once(run_.direct_chat_id(), dumpsys_call.CHANNEL_SILENT)
        finally:
            webview_stats.call_hook(run_.d, "chatPushQuietHours", run_.config_id, before)

    def set_always_ring(channel: int, wanted: bool) -> bool:
        """Sets the box; returns what it read before."""
        run_.call_settings(channel)
        before = webview.checkbox_state(run_.d, call_common.ALWAYS_RING)
        if before is None:
            run_.d.back()
            raise UiError(tr("état de « Toujours sonner » illisible", "« Always ring » state unreadable"))
        if before != wanted:
            run_.d.tap(run_.d.require(text=call_common.ALWAYS_RING))
            time.sleep(0.5)
            if webview.checkbox_state(run_.d, call_common.ALWAYS_RING) != wanted:
                run_.d.back()
                raise UiError(tr("« Toujours sonner » ne change pas", "« Always ring » does not change"))
        run_.d.back()
        return before

    def always_ring(channel: int, wanted: bool) -> None:
        """Sets the box to wanted; the first call keeps what it read, which cleanup puts back."""
        before = set_always_ring(channel, wanted)
        if state["always_ring"] is None:
            state["always_ring"] = before
            run_.undo.append(
                (
                    tr(
                        f"« {call_common.ALWAYS_RING} » à {'cocher' if before else 'décocher'}",
                        f"« {call_common.ALWAYS_RING} » to {'tick' if before else 'untick'}",
                    ),
                    lambda: set_always_ring(channel, before),
                )
            )

    def always() -> None:
        channel = run_.direct_chat_id()
        always_ring(channel, True)
        run_.mute_channel(channel, MUTE_MINUTES)
        try:
            time.sleep(BUS_SETTLE)
            ring_once(channel, dumpsys_call.CHANNEL_INCOMING)
        finally:
            run_.mute_channel(channel, 0)

    call_common.run_steps(ctx, run_, list(zip(CHECKS, (muted, quiet, always), strict=True)), gates=0)
