"""Offline tests of the gallery viewer scenario's readers and checks: no phone, no adb."""

from __future__ import annotations

import os
import re
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(Path(__file__).resolve().parent))
os.environ["UIA_LANG"] = "fr"

from test_bench_setup import dump, node  # noqa: E402

from scenarios import gallery_viewer  # noqa: E402
from uia.errors import ScenarioSkipped, UiError  # noqa: E402
from uia.nodes import parse_dump  # noqa: E402

SRC = Path(__file__).resolve().parents[2] / "src"
FR = (SRC / "i18n/fr.ts").read_text(encoding="utf-8")
GALLERY = (SRC / "components/applications/gallery/applications_gallery_component.ts").read_text(encoding="utf-8")


def fr_value(key: str) -> str:
    """The French text of key in src/i18n/fr.ts; fails the test when the key is absent."""
    m = re.search(rf'^\s*"{re.escape(key)}": "((?:[^"\\]|\\.)*)",?$', FR, re.MULTILINE)
    if m is None:
        raise AssertionError(f"{key} absent from fr.ts")
    return m.group(1)


def page(*texts: str, descs: tuple[str, ...] = ()):
    return parse_dump(dump(*(node(text=t) for t in texts), *(node(desc=d, cls="android.widget.Button") for d in descs)))


MOSAIC = (gallery_viewer.HEADING,), ("Ouvrir : Chantier", "Ouvrir : Sans titre")
VIEWER = (gallery_viewer.HEADING, "Chantier", "1 / 2"), (
    gallery_viewer.FULLSCREEN_ON,
    gallery_viewer.ROTATE,
    gallery_viewer.CLOSE,
)
FULL = ("Chantier", "1 / 2"), (gallery_viewer.FULLSCREEN_OFF, gallery_viewer.ROTATE, gallery_viewer.CLOSE)


class GalleryDevice:
    """A Device stand-in: serves dumps in order (the last one repeats) and records taps and backs."""

    def __init__(self, *screens):
        self.screens = [page(*texts, descs=descs) for texts, descs in screens]
        self.taps: list[str] = []
        self.backs = 0

    def dump(self):
        return self.screens.pop(0) if len(self.screens) > 1 else self.screens[0]

    def tap(self, target):
        self.taps.append(target.content_desc or target.text)

    def wait_for(self, timeout=15, **criteria):
        return parse_dump(dump(node(desc=criteria.get("desc", ""), cls="android.widget.Button")))[0]

    def back(self):
        self.backs += 1


class Ctx:
    def __init__(self, device):
        self.device = device
        self.lines: list[str] = []

    def log(self, message):
        self.lines.append(message)


class ConstantsTest(unittest.TestCase):
    def test_constants_follow_the_dictionary_and_the_template(self):
        self.assertEqual(gallery_viewer.GALLERY_LINK, fr_value("aria.image_gallery"))
        self.assertEqual(gallery_viewer.HEADING, fr_value("heading.gallery"))
        self.assertEqual(gallery_viewer.FULLSCREEN_ON, fr_value("aria.gallery_fullscreen_on"))
        self.assertEqual(gallery_viewer.FULLSCREEN_OFF, fr_value("aria.gallery_fullscreen_off"))
        self.assertEqual(gallery_viewer.CLOSE, fr_value("aria.back_to_grid"))
        self.assertTrue(gallery_viewer.TILE_RE.match(fr_value("aria.open_image").replace("{title}", "X")))
        self.assertEqual(gallery_viewer.EMPTY, fr_value("gallery.empty"))
        self.assertIn("t('gallery.empty')", GALLERY)
        self.assertEqual(gallery_viewer.MENU, fr_value("aria.options"))
        self.assertEqual(gallery_viewer.RECEIVE, fr_value("media.drop.photos_title"))
        self.assertEqual(gallery_viewer.DEBUG, fr_value("button.debug"))
        self.assertIn('id: "gallery-receive"', GALLERY)
        self.assertEqual(gallery_viewer.AUTO_ROTATE, fr_value("gallery.auto_rotate"))
        self.assertEqual(gallery_viewer.AUTO_ROTATE_ID, "heading-action-" + "gallery-auto-rotate")
        self.assertIn('id: "gallery-auto-rotate"', GALLERY)
        self.assertEqual(gallery_viewer.ROTATE, fr_value("aria.gallery_rotate"))
        self.assertIn("t-att-aria-label=\"t('aria.gallery_rotate')\"", GALLERY)
        self.assertTrue(gallery_viewer.COUNTER_RE.match("12 / 40"))
        heading = (SRC / "components/heading/heading_component.ts").read_text(encoding="utf-8")
        self.assertIn("t-att-id=\"'heading-action-' + action.id\"", heading)
        drop = (SRC / "components/media/drop/media_drop_component.ts").read_text(encoding="utf-8")
        self.assertIn(f'id="{gallery_viewer.PHOTOS_NOTE_ID}"', drop)
        self.assertIn(f'id="{gallery_viewer.DROP_SCREEN_ID}"', drop)
        # The two-arrow glyphs the owner reads on the button.
        self.assertIn("'⤡' : '⤢'", GALLERY)


class StateTest(unittest.TestCase):
    def test_each_screen_reads_its_state(self):
        self.assertEqual(gallery_viewer.state(page(*MOSAIC[0], descs=MOSAIC[1])), "mosaic")
        self.assertEqual(gallery_viewer.state(page(*VIEWER[0], descs=VIEWER[1])), "viewer")
        self.assertEqual(gallery_viewer.state(page(*FULL[0], descs=FULL[1])), "fullscreen")
        self.assertEqual(gallery_viewer.state(page(gallery_viewer.HEADING, gallery_viewer.EMPTY)), "empty")
        self.assertIsNone(gallery_viewer.state(page("Chargement…")))

    def test_heading_is_read_in_text_or_description(self):
        self.assertTrue(gallery_viewer.heading_shown(page(*VIEWER[0])))
        self.assertTrue(gallery_viewer.heading_shown(page(descs=(gallery_viewer.HEADING,))))
        self.assertFalse(gallery_viewer.heading_shown(page(*FULL[0], descs=FULL[1])))


class ChecksTest(unittest.TestCase):
    def setUp(self):
        from uia import applications

        self.applications = applications
        self.opened = 0
        self._open = applications.open_applications
        applications.open_applications = lambda d: setattr(self, "opened", self.opened + 1)

    def tearDown(self):
        self.applications.open_applications = self._open

    def test_fullscreen_goes_and_comes_back(self):
        d = GalleryDevice(MOSAIC, VIEWER, FULL, VIEWER, VIEWER, MOSAIC)
        ctx = Ctx(d)
        gallery_viewer.check_fullscreen(ctx)
        self.assertEqual(
            d.taps,
            [
                gallery_viewer.GALLERY_LINK,
                "Ouvrir : Chantier",
                gallery_viewer.FULLSCREEN_ON,
                gallery_viewer.FULLSCREEN_OFF,
                gallery_viewer.CLOSE,
            ],
        )
        self.assertEqual(len(ctx.lines), 1)

    def test_a_heading_left_in_full_screen_fails_and_the_viewer_is_closed(self):
        stuck = ((gallery_viewer.HEADING, "Chantier"), FULL[1])
        d = GalleryDevice(MOSAIC, VIEWER, stuck, stuck, VIEWER, MOSAIC)
        with self.assertRaises(UiError):
            gallery_viewer.check_fullscreen(Ctx(d))
        self.assertEqual(d.taps[-2:], [gallery_viewer.FULLSCREEN_OFF, gallery_viewer.CLOSE])

    def test_back_in_full_screen_keeps_the_viewer(self):
        d = GalleryDevice(MOSAIC, VIEWER, FULL, VIEWER, VIEWER, MOSAIC)
        gallery_viewer.check_back(Ctx(d))
        self.assertEqual(d.backs, 1)
        self.assertEqual(d.taps[-1], gallery_viewer.CLOSE)

    def test_back_that_leaves_the_viewer_fails(self):
        d = GalleryDevice(MOSAIC, VIEWER, FULL, MOSAIC)
        with self.assertRaises(UiError):
            gallery_viewer.check_back(Ctx(d))

    def test_an_empty_gallery_skips(self):
        d = GalleryDevice(((gallery_viewer.HEADING, gallery_viewer.EMPTY), ()))
        with self.assertRaises(ScenarioSkipped):
            gallery_viewer.check_fullscreen(Ctx(d))
        self.assertEqual(d.taps, [gallery_viewer.GALLERY_LINK])


if __name__ == "__main__":
    unittest.main()


class MenuDevice(GalleryDevice):
    """A GalleryDevice whose wait_dump serves the open ⋮ menu, then the drop screen."""

    def __init__(self, menu_nodes, *screens):
        super().__init__(*screens)
        self.menu = parse_dump(dump(*menu_nodes))
        self.waited: list[str] = []

    def wait_dump(self, timeout=15, **criteria):
        self.waited.append(criteria.get("resource_id", ""))
        return self.menu


class MenuTest(unittest.TestCase):
    RECEIVE = node(text=gallery_viewer.RECEIVE, rid=gallery_viewer.RECEIVE_ID, bounds="[0,100][300,150]")
    ROTATE = node(
        text=gallery_viewer.AUTO_ROTATE,
        rid=gallery_viewer.AUTO_ROTATE_ID,
        bounds="[0,150][300,200]",
        extra='checkable="true" checked="true"',
    )
    DEBUG = node(text=gallery_viewer.DEBUG, bounds="[0,200][300,250]")

    def setUp(self):
        from uia import applications

        self.applications = applications
        self._open = applications.open_applications
        applications.open_applications = lambda d: None

    def tearDown(self):
        self.applications.open_applications = self._open

    def test_menu_labels_read_top_to_bottom(self):
        nodes = parse_dump(dump(self.DEBUG, self.ROTATE, self.RECEIVE, node(text="Autre")))
        self.assertEqual(
            gallery_viewer.menu_labels(nodes),
            [gallery_viewer.RECEIVE, gallery_viewer.AUTO_ROTATE, gallery_viewer.DEBUG],
        )

    def test_the_page_actions_above_debug_then_the_drop_screen_then_back(self):
        d = MenuDevice((self.RECEIVE, self.ROTATE, self.DEBUG), MOSAIC)
        ctx = Ctx(d)
        gallery_viewer.check_menu(ctx)
        self.assertEqual(d.taps[-1], gallery_viewer.RECEIVE)
        self.assertIn(gallery_viewer.PHOTOS_NOTE_ID, d.waited)
        self.assertEqual(d.backs, 1)
        self.assertIn("cochable=True, cochée=True", ctx.lines[0])

    def test_a_menu_without_the_auto_rotate_setting_fails(self):
        d = MenuDevice((self.RECEIVE, self.DEBUG), MOSAIC)
        with self.assertRaises(UiError):
            gallery_viewer.check_menu(Ctx(d))

    def test_an_auto_rotate_item_not_checkable_fails(self):
        plain = node(text=gallery_viewer.AUTO_ROTATE, rid=gallery_viewer.AUTO_ROTATE_ID, bounds="[0,150][300,200]")
        d = MenuDevice((self.RECEIVE, plain, self.DEBUG), MOSAIC)
        with self.assertRaises(UiError):
            gallery_viewer.check_menu(Ctx(d))
        self.assertNotIn(gallery_viewer.RECEIVE, d.taps)

    def test_an_unchecked_auto_rotate_item_passes_its_state_logged(self):
        off = node(
            text=gallery_viewer.AUTO_ROTATE,
            rid=gallery_viewer.AUTO_ROTATE_ID,
            bounds="[0,150][300,200]",
            extra='checkable="true" checked="false"',
        )
        d = MenuDevice((self.RECEIVE, off, self.DEBUG), MOSAIC)
        ctx = Ctx(d)
        gallery_viewer.check_menu(ctx)
        self.assertIn("cochée=False", ctx.lines[0])

    def test_debug_above_the_action_fails(self):
        low_debug = node(text=gallery_viewer.DEBUG, bounds="[0,50][300,90]")
        d = MenuDevice((self.RECEIVE, self.ROTATE, low_debug), MOSAIC)
        with self.assertRaises(UiError):
            gallery_viewer.check_menu(Ctx(d))


class RotateTest(unittest.TestCase):
    def setUp(self):
        from uia import applications

        self.applications = applications
        self._open = applications.open_applications
        applications.open_applications = lambda d: None

    def tearDown(self):
        self.applications.open_applications = self._open

    def test_two_presses_keep_the_viewer_on_the_same_image(self):
        d = GalleryDevice(MOSAIC, VIEWER, VIEWER, VIEWER, VIEWER, MOSAIC)
        ctx = Ctx(d)
        gallery_viewer.check_rotate(ctx)
        self.assertEqual(
            d.taps,
            [
                gallery_viewer.GALLERY_LINK,
                "Ouvrir : Chantier",
                gallery_viewer.ROTATE,
                gallery_viewer.ROTATE,
                gallery_viewer.CLOSE,
            ],
        )
        self.assertEqual(len(ctx.lines), 1)

    def test_a_button_that_renames_itself_fails(self):
        renamed = (VIEWER[0], (gallery_viewer.FULLSCREEN_ON, "Auto-rotation désactivée", gallery_viewer.CLOSE))
        d = GalleryDevice(MOSAIC, VIEWER, renamed, renamed, MOSAIC)
        with self.assertRaises(UiError):
            gallery_viewer.check_rotate(Ctx(d))
        self.assertEqual(d.taps[-1], gallery_viewer.CLOSE)

    def test_a_press_that_pages_fails(self):
        paged = ((gallery_viewer.HEADING, "Chantier", "2 / 2"), VIEWER[1])
        d = GalleryDevice(MOSAIC, VIEWER, paged, paged, paged, MOSAIC)
        with self.assertRaises(UiError):
            gallery_viewer.check_rotate(Ctx(d))

    def test_the_counter_reads_n_of_total(self):
        self.assertEqual(gallery_viewer.counter(page(*VIEWER[0], descs=VIEWER[1])), "1 / 2")
        self.assertIsNone(gallery_viewer.counter(page(gallery_viewer.HEADING)))
