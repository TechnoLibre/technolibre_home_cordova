"""The scenarios, in the order run.py runs them when none is named.

A module with ``SEMI_AUTOMATIC = True`` needs a person during the run
(nfc_card: a card held to the phone): run.py runs it only when it is
named (DEFAULT leaves it out).

The call scenarios (call_*) skip every check unless the bench's web call
peer runs (UIA_CALLPEER_URL, see scenarios.call_common); call_common
itself is their shared code, not a scenario. They run by default, like
the others: call_hold skips itself without an emulator (the device of
the run, or UIA_EMU_SERIAL beside a phone), call_group_mesh3 without an
emulator beside the phone, call_reconnect over adb tcp.

graphic stays last: it switches the app's theme, accent and font and puts
them back in a ``finally``, so a put-back that fails changes no screen a
later scenario of the run reads. A new scenario goes before it.
"""

from . import (
    bench_setup,
    call_cancelled,
    call_channel_join,
    call_decline,
    call_group_mesh3,
    call_hold,
    call_in_muted,
    call_in_voice_background,
    call_in_voice_foreground,
    call_kicked,
    call_missed,
    call_out_voice,
    call_reconnect,
    call_screen_off,
    call_sfu_refused,
    charger_test,
    chat_push,
    create_and_sync,
    data_map,
    gallery_viewer,
    graphic,
    hardware,
    hardware_report,
    home_custom,
    keep_awake,
    maps,
    media_import,
    media_library,
    media_nfc,
    media_odoo,
    media_player,
    migration_history,
    nfc_card,
    nfc_read_actions,
    nfc_transfer_ui,
    nfc_ui,
    note_share,
    options,
    pull_visible,
    qr_generate,
    resources,
    screen_test,
    security,
    speaker_test,
    streamdeck_keys,
    sync_stars,
)

SCENARIOS = {
    module.NAME: module
    for module in (
        bench_setup,
        migration_history,
        create_and_sync,
        pull_visible,
        sync_stars,
        chat_push,
        nfc_ui,
        nfc_transfer_ui,
        maps,
        nfc_card,
        nfc_read_actions,
        qr_generate,
        note_share,
        options,
        data_map,
        resources,
        hardware,
        speaker_test,
        screen_test,
        gallery_viewer,
        charger_test,
        hardware_report,
        keep_awake,
        streamdeck_keys,
        home_custom,
        media_library,
        media_player,
        media_nfc,
        media_import,
        media_odoo,
        call_out_voice,
        call_in_voice_foreground,
        call_in_voice_background,
        call_decline,
        call_missed,
        call_cancelled,
        call_in_muted,
        call_kicked,
        call_screen_off,
        call_hold,
        call_reconnect,
        call_group_mesh3,
        call_channel_join,
        call_sfu_refused,
        security,
        graphic,
    )
}

#: The scenarios a run without names runs, in order: every one but the semi-automatic.
DEFAULT = [name for name, module in SCENARIOS.items() if not getattr(module, "SEMI_AUTOMATIC", False)]
