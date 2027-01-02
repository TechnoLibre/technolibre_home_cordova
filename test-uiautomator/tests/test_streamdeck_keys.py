"""Offline tests of the streamdeck_keys scenario and its helpers: no phone, no adb.

The screens are invented dumps of the key editor, shaped like a DOM read
of Options › Stream Deck › Touches et pages. The labels are checked
against src/i18n/fr.ts and en.ts, so a renamed string fails here before
a run.
"""

from __future__ import annotations

import os
import re
import sys
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
# The messages these tests read are the French ones, whatever UIA_LANG the shell exports.
os.environ["UIA_LANG"] = "fr"

from test_bench_setup import RecordingDevice, dump, node  # noqa: E402

from scenarios import DEFAULT, SCENARIOS  # noqa: E402
from scenarios import streamdeck_keys as scenario  # noqa: E402
from uia import streamdeck_keys  # noqa: E402
from uia.errors import ScenarioSkipped, UiError  # noqa: E402
from uia.nodes import parse_dump  # noqa: E402

I18N = ROOT.parent / "src" / "i18n"


def value(lang: str, key: str) -> str:
    """The text of key in src/i18n/<lang>.ts; fails the test when the key is absent."""
    text = (I18N / f"{lang}.ts").read_text(encoding="utf-8")
    m = re.search(rf'^\s*"{re.escape(key)}": "((?:[^"\\]|\\.)*)",?$', text, re.MULTILINE)
    if m is None:
        raise AssertionError(f"{key} absent from {lang}.ts")
    return m.group(1)


def key_desc(lang: str, key: int, row: int, col: int, action: str) -> str:
    """The aria-label the editor gives a key, from the key_label template of lang."""
    return (
        value(lang, "streamdeck.keys.key_label")
        .replace("{key}", str(key))
        .replace("{row}", str(row))
        .replace("{col}", str(col))
        .replace("{action}", action)
    )


def key_button(lang: str, i: int, cols: int, action: str) -> str:
    """The button of key i (0-based) of a grid of cols columns."""
    return node(cls="android.widget.Button", desc=key_desc(lang, i + 1, i // cols + 1, i % cols + 1, action))


def head(index: int, label: str) -> str:
    """The head of page index (0-based), its accessible name label."""
    return node(rid=f"deck-keys-page-{index}", cls="android.widget.Button", desc=label)


def page_name_field() -> str:
    """The page name field, which only the focused page has under its head."""
    return node(rid="deck-keys-page-name", cls="android.widget.EditText")


def status(text: str) -> str:
    return node(text, cls="android.widget.TextView")


UNPLUGGED_XL = value("fr", "streamdeck.keys.status_unplugged").replace("{name}", "Stream Deck XL")
DEFAULT_FR = value("fr", "streamdeck.keys.status_default")
DEFAULT_EN = value("en", "streamdeck.keys.status_default")
EMPTY = value("fr", "streamdeck.keys.key_empty")


def xl_editor(*lines: str, actions: dict[int, str] | None = None, lang: str = "fr") -> str:
    """The editor on an XL: the model picker, the status lines, then two pages of 32 keys, the second focused.

    The second page's keys all read « Page suivante », so a read that
    strays from the first page shows.
    """
    actions = actions or {}
    keys = [key_button(lang, i, 8, actions.get(i, EMPTY)) for i in range(32)]
    second = [key_button(lang, i, 8, value(lang, "streamdeck.keys.action.page_next")) for i in range(32)]
    return dump(
        node("Stream Deck XL", rid="deck-keys-model"),
        *(status(line) for line in lines),
        node(value("fr", "streamdeck.keys.profile.music"), cls="android.widget.Button"),
        head(0, "Page 1"),
        node(rid="deck-keys-grid-0", cls="android.view.View"),
        *keys,
        head(1, "Page 2 : Musique"),
        page_name_field(),
        node(rid="deck-keys-grid-1", cls="android.view.View"),
        *second,
        node(
            value("fr", "streamdeck.keys.key_panel_title")
            .replace("{key}", "6")
            .replace("{row}", "1")
            .replace("{col}", "6"),
            cls="android.widget.TextView",
        ),
        status(value("fr", "streamdeck.keys.saved")),
    )


class LabelsTest(unittest.TestCase):
    def test_labels_are_the_app_strings(self):
        self.assertEqual(streamdeck_keys.STATUS_DEFAULT, (DEFAULT_FR, DEFAULT_EN))
        self.assertEqual(
            streamdeck_keys.ROW_TITLES,
            (value("fr", "streamdeck.keys.row_title"), value("en", "streamdeck.keys.row_title")),
        )
        self.assertEqual(
            streamdeck_keys.RESET,
            (value("fr", "streamdeck.keys.reset"), value("en", "streamdeck.keys.reset")),
        )
        self.assertEqual(streamdeck_keys.ACTION_TOGGLE[0], value("fr", "streamdeck.keys.action.media_toggle"))
        self.assertEqual(streamdeck_keys.ACTION_PAGE_NEXT[0], value("fr", "streamdeck.keys.action.page_next"))
        self.assertEqual(streamdeck_keys.ACTION_VOLUME_UP[0], value("fr", "streamdeck.keys.action.media_volume_up"))
        self.assertEqual(
            streamdeck_keys.ICON_STAR,
            (value("fr", "streamdeck.keys.icon.star"), value("en", "streamdeck.keys.icon.star")),
        )
        self.assertEqual(streamdeck_keys.KEY_EMPTY, (EMPTY, value("en", "streamdeck.keys.key_empty")))

    def test_ids_are_the_editor_ones(self):
        page = (
            ROOT.parent
            / "src"
            / "components"
            / "options"
            / "streamdeck"
            / "keys"
            / "options_streamdeck_keys_component.ts"
        ).read_text(encoding="utf-8")
        for rid in (streamdeck_keys.PAGE_ID, streamdeck_keys.MODEL_ID, streamdeck_keys.PAGE_NAME_ID):
            self.assertIn(f'id="{rid}"', page)
        self.assertIn("'deck-keys-grid-' + pv.index", page)
        self.assertIn("'deck-keys-page-' + pv.index", page)
        self.assertTrue(streamdeck_keys.GRID_ID.match("deck-keys-grid-3"))
        self.assertTrue(streamdeck_keys.PAGE_HEAD_ID.match("deck-keys-page-3"))

    def test_xl_is_the_model_name(self):
        models = (ROOT.parent / "src" / "services" / "streamdeck" / "deckModels.ts").read_text(encoding="utf-8")
        self.assertIn(f'xl: "{streamdeck_keys.XL_NAME}"', models)


class KeyLabelTest(unittest.TestCase):
    def test_key_labels_in_grid_order(self):
        nodes = parse_dump(xl_editor(UNPLUGGED_XL, DEFAULT_FR, actions={1: "Lecture / pause"}))
        labels = streamdeck_keys.key_labels(nodes, 0)
        self.assertEqual(len(streamdeck_keys.key_labels(nodes)), 64)
        self.assertEqual(len(labels), 32)
        self.assertEqual(labels[0], "Touche 1, ligne 1, colonne 1 : vide")
        self.assertEqual(labels[1], "Touche 2, ligne 1, colonne 2 : Lecture / pause")
        self.assertEqual(labels[31], "Touche 32, ligne 4, colonne 8 : vide")
        self.assertEqual([streamdeck_keys.parse_key_label(t)[0] for t in labels], list(range(1, 33)))
        self.assertIsNone(streamdeck_keys.grid_problem(labels, 4, 8))
        self.assertEqual(streamdeck_keys.key_action(nodes, 1), "Lecture / pause")
        self.assertEqual(streamdeck_keys.key_action(nodes, 1, page=1), "Page suivante")
        self.assertIsNone(streamdeck_keys.key_action(nodes, 40))
        self.assertIsNone(streamdeck_keys.key_action(nodes, 1, page=2))
        self.assertEqual(streamdeck_keys.key_labels(nodes, 5), [])

    def test_parse_key_label_fr_and_en(self):
        self.assertEqual(
            streamdeck_keys.parse_key_label(key_desc("fr", 6, 1, 6, "Monter le volume")), (6, 1, 6, "Monter le volume")
        )
        self.assertEqual(
            streamdeck_keys.parse_key_label(key_desc("en", 32, 4, 8, "Next page")), (32, 4, 8, "Next page")
        )
        self.assertEqual(
            streamdeck_keys.parse_key_label("Touche 3, ligne 1, colonne 3 : Jouer « Ours : 2 », introuvable"),
            (3, 1, 3, "Jouer « Ours : 2 », introuvable"),
        )

    def test_parse_key_label_refuses_other_text(self):
        for text in (
            "",
            "Touche 6, ligne 1, colonne 6",  # the panel title, no action
            "Touches de la page 1 : 4 lignes de 8",  # the grid's label
            "Touche x, ligne 1, colonne 6 : vide",
            "Key 1, row 1, col 1: empty",
            "Touche 1, ligne 1, colonne 1 : ",
        ):
            self.assertIsNone(streamdeck_keys.parse_key_label(text), text)

    def test_grid_problem_names_a_missing_or_misplaced_key(self):
        labels = [key_desc("fr", k, (k - 1) // 8 + 1, (k - 1) % 8 + 1, "vide") for k in range(1, 33)]
        self.assertIsNotNone(streamdeck_keys.grid_problem(labels[:31], 4, 8))
        moved = labels[:9] + [key_desc("fr", 10, 1, 10, "vide")] + labels[10:]
        self.assertIn("10", streamdeck_keys.grid_problem(moved, 4, 8))


class PageTest(unittest.TestCase):
    def test_page_heads_and_the_focused_page(self):
        nodes = parse_dump(xl_editor(UNPLUGGED_XL))
        self.assertEqual(streamdeck_keys.page_heads(nodes), ["Page 1", "Page 2 : Musique"])
        self.assertEqual(streamdeck_keys.focused_page(nodes), 1)
        self.assertIsNone(streamdeck_keys.focused_page(parse_dump(dump(head(0, "Page 1")))))
        first = parse_dump(dump(head(0, "Page 1"), page_name_field(), head(1, "Page 2")))
        self.assertEqual(streamdeck_keys.focused_page(first), 0)

    def test_status_lines(self):
        nodes = parse_dump(xl_editor(UNPLUGGED_XL, DEFAULT_FR))
        self.assertEqual(streamdeck_keys.status_lines(nodes), [UNPLUGGED_XL, DEFAULT_FR])
        self.assertTrue(streamdeck_keys.unplugged(nodes, "Stream Deck XL"))
        self.assertFalse(streamdeck_keys.unplugged(nodes, "Stream Deck Mini"))
        plugged = value("en", "streamdeck.keys.status_plugged")
        self.assertEqual(streamdeck_keys.status_lines(parse_dump(xl_editor(plugged, lang="en"))), [plugged])
        self.assertFalse(streamdeck_keys.unplugged(parse_dump(xl_editor(plugged)), "Stream Deck XL"))

    def test_has_default_layout_fr_and_en(self):
        self.assertTrue(streamdeck_keys.has_default_layout(parse_dump(xl_editor(UNPLUGGED_XL, DEFAULT_FR))))
        unplugged_en = value("en", "streamdeck.keys.status_unplugged").replace("{name}", "Stream Deck XL")
        self.assertTrue(streamdeck_keys.has_default_layout(parse_dump(xl_editor(unplugged_en, DEFAULT_EN, lang="en"))))
        # A stored layout: the deck line alone.
        self.assertFalse(streamdeck_keys.has_default_layout(parse_dump(xl_editor(UNPLUGGED_XL))))
        # An unreadable stored row is not the default either.
        invalid = value("fr", "streamdeck.keys.status_invalid")
        self.assertFalse(streamdeck_keys.has_default_layout(parse_dump(xl_editor(UNPLUGGED_XL, invalid))))

    def test_loading_until_the_layouts_are_read(self):
        self.assertTrue(streamdeck_keys.loading(parse_dump(dump(status(value("fr", "streamdeck.keys.loading"))))))
        self.assertFalse(streamdeck_keys.loading(parse_dump(xl_editor(UNPLUGGED_XL, DEFAULT_FR))))


class ControlTest(unittest.TestCase):
    def test_model_option_matches_the_name_alone(self):
        self.assertTrue(streamdeck_keys.model_matches("Stream Deck XL", "Stream Deck XL"))
        self.assertTrue(streamdeck_keys.model_matches("Stream Deck XL · branché", "Stream Deck XL"))
        self.assertTrue(streamdeck_keys.model_matches("Stream Deck XL · plugged in", "Stream Deck XL"))
        self.assertFalse(streamdeck_keys.model_matches("Stream Deck XL (v2)", "Stream Deck XL"))

    def test_profile_button_by_its_name(self):
        nodes = parse_dump(
            dump(
                node("Notes Nouvelle note ; vidéo", cls="android.widget.Button"),
                node("Musique Lecture, volume", cls="android.widget.Button"),
                node("Mixte Les notes d'abord", cls="android.widget.Button"),
            )
        )
        self.assertEqual(streamdeck_keys.profile_button(nodes, "music").text, "Musique Lecture, volume")
        self.assertEqual(streamdeck_keys.profile_button(nodes, "mixed").text, "Mixte Les notes d'abord")

    def test_sheet_row_is_the_last_match(self):
        remove = value("fr", "streamdeck.keys.page_remove")
        nodes = parse_dump(
            dump(
                node(remove, cls="android.widget.Button", bounds="[0,100][500,200]"),
                node(remove, cls="android.view.MenuItem", bounds="[0,900][500,1000]"),
            )
        )
        row = streamdeck_keys.sheet_row(nodes, (remove,))
        self.assertEqual(row.class_name, "android.view.MenuItem")

    def test_icon_radio_named_by_the_text_after_it(self):
        nodes = parse_dump(
            dump(
                node(cls="android.view.View"),
                node(cls="android.widget.RadioButton", extra='checkable="true" checked="false"'),
                node("Lune", cls="android.widget.TextView", bounds="[0,0][0,0]"),
                node(cls="android.view.View"),
                node(cls="android.widget.RadioButton", extra='checkable="true" checked="true"'),
                node("Étoile", cls="android.widget.TextView", bounds="[0,0][0,0]"),
            )
        )
        self.assertTrue(streamdeck_keys.icon_radio(nodes, ("Étoile", "Star")).checked)
        self.assertIs(streamdeck_keys.icon_checked(nodes, ("Étoile", "Star")), True)
        self.assertIs(streamdeck_keys.icon_checked(nodes, ("Lune", "Moon")), False)
        named = parse_dump(dump(node("Star", cls="android.widget.RadioButton")))
        self.assertIsNotNone(streamdeck_keys.icon_radio(named, ("Étoile", "Star")))
        self.assertIsNone(streamdeck_keys.icon_checked(named, ("Étoile", "Star")))


    def test_key_in_width_refuses_a_key_past_the_right_edge(self):
        nodes = parse_dump(
            dump(
                node(desc="Touche 6, ligne 1, colonne 6 : Vide", bounds="[600,500][700,600]"),
                node(desc="Touche 7, ligne 1, colonne 7 : Vide", bounds="[1040,500][1140,600]"),
            )
        )
        self.assertTrue(streamdeck_keys.key_in_width(nodes[0], 1080))
        self.assertFalse(streamdeck_keys.key_in_width(nodes[1], 1080))

    def test_tap_key_names_a_clipped_key_and_taps_nothing(self):
        clipped = parse_dump(dump(node(desc="Touche 6, ligne 1, colonne 6 : Vide", bounds="[700,500][800,600]")))[0]
        taps = []

        class Phone:
            def screen_size(self):
                return (720, 1600)

            def tap(self, target):
                taps.append(target)

        with (
            mock.patch.object(streamdeck_keys.nfc, "bring_into_view", return_value=clipped),
            self.assertRaisesRegex(UiError, "touche 6 hors de l'écran"),
        ):
            streamdeck_keys.tap_key(Phone(), 5)
        self.assertEqual(taps, [])


class DragTest(unittest.TestCase):
    def test_drag_holds_then_moves_with_input_draganddrop(self):
        d = RecordingDevice()
        d.drag((100, 200), (300, 200), ms=900)
        self.assertIn(("shell", "input", "draganddrop", "100", "200", "300", "200", "900"), d.calls)

    def test_drag_refused_by_an_old_input_names_it(self):
        class Old(RecordingDevice):
            def adb(self, *args, timeout=30, check=True):
                return b"Error: Unknown command: draganddrop"

        with self.assertRaisesRegex(UiError, "glisser-déposer refusé"):
            Old().drag((1, 1), (2, 2))

    def test_drag_key_drops_on_the_other_key_of_the_page(self):
        nodes = parse_dump(xl_editor(UNPLUGGED_XL))
        moves = []

        class Phone:
            def screen_size(self):
                return (1080, 2400)

            def dump(self):
                return nodes

            def drag(self, start, end):
                moves.append((start.content_desc, end.content_desc))

        with mock.patch.object(streamdeck_keys.nfc, "bring_into_view", side_effect=lambda d, f, what, nodes=None: f(nodes)):
            streamdeck_keys.drag_key(Phone(), 5, 0)
        self.assertEqual(moves, [("Touche 6, ligne 1, colonne 6 : vide", "Touche 1, ligne 1, colonne 1 : vide")])

    def test_the_drag_check_skips_without_the_volume_key(self):
        ctx = Ctx()
        run = scenario.StreamDeckKeysRun(ctx)
        run.ready = True
        with (
            mock.patch.object(run, "editor", return_value=parse_dump(xl_editor(UNPLUGGED_XL))),
            self.assertRaisesRegex(ScenarioSkipped, "touche_choisie n'a pas abouti"),
        ):
            run.drag_and_drop()
        self.assertFalse(run.wrote)

    def test_undo_label_is_the_app_string(self):
        self.assertEqual(streamdeck_keys.UNDO, (value("fr", "streamdeck.keys.undo"), value("en", "streamdeck.keys.undo")))


def one_page_editor(actions: dict[int, str], undo: bool) -> str:
    """The editor on an XL with one page, focused, and the snackbar's « Annuler » when undo."""
    keys = [key_button("fr", i, 8, actions.get(i, EMPTY)) for i in range(32)]
    extra = [node(value("fr", "streamdeck.keys.undo"), cls="android.widget.Button")] if undo else []
    return dump(
        node("Stream Deck XL", rid="deck-keys-model"),
        status(UNPLUGGED_XL),
        head(0, "Page 1"),
        page_name_field(),
        node(rid="deck-keys-grid-0", cls="android.view.View"),
        *keys,
        *extra,
    )


VOLUME = value("fr", "streamdeck.keys.action.media_volume_up")
TOGGLE = value("fr", "streamdeck.keys.action.media_toggle")


class UndoGoesTest(unittest.TestCase):
    """annuler_retire: a page added after a drop takes « Annuler » away."""

    def run_check(self, after_add: str, monotonic=(100.0, 101.0)):
        ctx = Ctx()
        run = scenario.StreamDeckKeysRun(ctx)
        run.ready = True
        moved = parse_dump(one_page_editor({0: VOLUME, 1: TOGGLE}, undo=True))
        added = parse_dump(after_add)
        back = parse_dump(one_page_editor({0: VOLUME, 1: TOGGLE}, undo=False))
        screens = iter([moved, added, back])
        calls: list[tuple] = []

        def wait_until(d, ready, what, timeout=0):
            nodes = next(screens)
            if not ready(nodes):
                raise UiError(what[0])
            return nodes

        with (
            mock.patch.object(run, "editor", return_value=parse_dump(one_page_editor({1: TOGGLE, 5: VOLUME}, False))),
            mock.patch.object(scenario.keys, "wait_until", side_effect=wait_until),
            mock.patch.object(scenario.keys, "drag_key", side_effect=lambda d, a, b: calls.append(("drag", a, b))),
            mock.patch.object(scenario.keys, "tap_control", side_effect=lambda d, label: calls.append(("tap", label))),
            mock.patch.object(scenario.keys, "tap_sheet_row", side_effect=lambda d, *a: calls.append(("row", a[0]))),
            mock.patch.object(scenario.time, "monotonic", side_effect=list(monotonic)),
        ):
            run.undo_goes()
        return run, ctx, calls

    def two_pages(self, undo: bool) -> str:
        text = xl_editor(UNPLUGGED_XL, actions={0: VOLUME, 1: TOGGLE})
        if undo:
            button = node(value("fr", "streamdeck.keys.undo"), cls="android.widget.Button")
            text = text.replace("</hierarchy>", button + "</hierarchy>")
        return text

    def test_a_page_added_after_a_drop_takes_undo_away(self):
        run, ctx, calls = self.run_check(self.two_pages(undo=False))
        self.assertTrue(run.wrote)
        self.assertEqual(
            calls,
            [
                ("drag", scenario.CHOSEN_KEY, 0),
                ("tap", streamdeck_keys.PAGE_ADD),
                ("tap", streamdeck_keys.PAGE_REMOVE),
                ("row", streamdeck_keys.PAGE_REMOVE),
            ],
        )
        self.assertTrue(any("« Annuler » disparaît" in line for line in ctx.logs))

    def test_undo_still_offered_after_the_page_fails_once_the_page_is_removed(self):
        with self.assertRaisesRegex(UiError, "« Annuler » reste"):
            self.run_check(self.two_pages(undo=True))

    def test_too_slow_to_tell_skips_once_the_page_is_removed(self):
        with self.assertRaisesRegex(ScenarioSkipped, "trop lent"):
            self.run_check(self.two_pages(undo=False), monotonic=(100.0, 100.0 + scenario.UNDO_SECONDS))

    def test_skips_without_the_volume_key_back_in_slot_6(self):
        run = scenario.StreamDeckKeysRun(Ctx())
        run.ready = True
        with (
            mock.patch.object(run, "editor", return_value=parse_dump(one_page_editor({}, undo=False))),
            self.assertRaisesRegex(ScenarioSkipped, "glisser_deposer n'a pas abouti"),
        ):
            run.undo_goes()
        self.assertFalse(run.wrote)

    def test_undo_seconds_is_the_editor_s_undo_ms(self):
        component = ROOT.parent / "src/components/options/streamdeck/keys/options_streamdeck_keys_component.ts"
        source = component.read_text(encoding="utf-8")
        m = re.search(r"export const UNDO_MS = ([\d_]+);", source)
        self.assertIsNotNone(m)
        self.assertEqual(scenario.UNDO_SECONDS * 1000, int(m.group(1).replace("_", "")))


class Ctx:
    """A context that records logs and manual lines, and whose device is never used."""

    def __init__(self):
        self.device = None
        self.logs: list[str] = []
        self.manuals: list[str] = []

    def log(self, message):
        self.logs.append(message)

    def manual(self, item):
        self.manuals.append(item)


class GuardTest(unittest.TestCase):
    def test_a_stored_xl_layout_skips_before_any_write(self):
        ctx = Ctx()
        run = scenario.StreamDeckKeysRun(ctx)
        with self.assertRaises(ScenarioSkipped) as raised:
            run.require_default(parse_dump(xl_editor(UNPLUGGED_XL)))
        self.assertIn("rien n'est touché", str(raised.exception))
        self.assertFalse(run.wrote)
        # The later checks skip with the same reason, and nothing is put back.
        with self.assertRaises(ScenarioSkipped):
            run.music_profile()
        run.put_back()
        self.assertEqual(ctx.manuals, [])

    def test_the_default_layout_lets_the_checks_run(self):
        run = scenario.StreamDeckKeysRun(Ctx())
        run.require_default(parse_dump(xl_editor(UNPLUGGED_XL, DEFAULT_FR)))
        self.assertIsNone(run.skip_reason)


class RegistrationTest(unittest.TestCase):
    def test_scenario_is_registered_and_writes_are_documented(self):
        self.assertIs(SCENARIOS["streamdeck_keys"], scenario)
        self.assertIn("streamdeck_keys", DEFAULT)
        names = list(SCENARIOS)
        self.assertEqual(names[names.index("keep_awake") + 1], "streamdeck_keys")
        self.assertEqual(scenario.NAME, "streamdeck_keys")
        self.assertEqual(scenario.TITLE, ("Éditeur des touches du Stream Deck", "Stream Deck key editor"))
        self.assertEqual(
            scenario.CHECKS,
            ("grille_xl", "profil_musique", "page_et_retour", "touche_choisie", "glisser_deposer", "annuler_retire"),
        )
        readme = (ROOT / "README.md").read_text(encoding="utf-8")
        self.assertIn("### `streamdeck_keys`", readme)
        section = readme.split("### `streamdeck_keys`", 1)[1].split("\n### ", 1)[0]
        self.assertIn("streamdeck_layouts", section)
        self.assertIn("déjà enregistrée", section)
        self.assertIn("- `streamdeck_keys`:", readme)


if __name__ == "__main__":
    unittest.main()
