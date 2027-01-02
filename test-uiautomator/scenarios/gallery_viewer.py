"""The Services › Galerie viewer's two-arrow and ↻ buttons, and its ⋮ menu.

Opens Services, then « 🖼️ Galerie », and the first image of the mosaic.
A gallery without an image skips the three viewer checks: the run adds
none. The first check needs no image:

- ``menu_page``: the heading's ⋮ (« Options ») lists the page's actions
  « Recevoir des photos par le réseau » (``heading-action-gallery-receive``)
  then « Rotation automatique » (``heading-action-gallery-auto-rotate``)
  above « 🐛 Debug », which stays last; « Rotation automatique » must
  read as checkable (``menuitemcheckbox``), whether it is checked is
  logged, the phone's own setting; « Recevoir » opens
  the drop screen on the photo album (``media-drop-photos-note``, no page
  opened), and back returns to the gallery.

Three checks, each from the open viewer:

- ``plein_ecran``: the ⤢ button (« Plein écran ») hides the page's
  heading « Services › Galerie » and turns into ⤡ (« Quitter le plein
  écran »); ⤡ gives the heading back and turns into ⤢ again, the viewer
  still open on the same image;
- ``retour_quitte_le_plein_ecran``: in full screen, Android's back leaves
  the full screen only: the viewer stays open, its ⤢ button back;
- ``tourner_90``: ↻ (« Tourner de 90° ») pressed twice keeps the viewer
  open on the same image (its counter unchanged) and keeps its name: the
  button turns the image, it is not a setting whose state its label says.

Each check closes the viewer in its own ``finally`` (⤡ first when the
full screen is still on, then « Retour à la mosaïque »). Left to a
person (MANUAL): the system bars hidden in full screen, and back after;
the image turning a quarter per ↻, back upright on the next image.
Writes: nothing.
"""

from __future__ import annotations

import re
import time

from uia import applications
from uia.errors import ScenarioSkipped, UiError
from uia.lang import tr
from uia.nodes import Node, find_all

NAME = "gallery_viewer"
TITLE = (
    "Galerie : le bouton à deux flèches met l'image en plein écran, ↻ la tourne",
    "Gallery: the two-arrow button puts the image in full screen, ↻ turns it",
)

GALLERY_LINK = "Galerie d'images"  # aria.image_gallery, the Services tools row
HEADING = "Services › Galerie"  # heading.gallery
EMPTY = "Aucune photo pour l'instant : celles des notes et celles reçues par le réseau s'affichent ici."  # gallery.empty
MENU = "Options"  # aria.options, the heading's ⋮
RECEIVE = "Recevoir des photos par le réseau"  # media.drop.photos_title, the gallery's page action
RECEIVE_ID = "heading-action-gallery-receive"
AUTO_ROTATE = "Rotation automatique"  # gallery.auto_rotate, the gallery's setting in the ⋮ menu
AUTO_ROTATE_ID = "heading-action-gallery-auto-rotate"
DEBUG = "🐛 Debug"  # button.debug, always the menu's last item
ACTION_PREFIX = "heading-action-"
DROP_SCREEN_ID = "media-drop-screen"
PHOTOS_NOTE_ID = "media-drop-photos-note"  # the drop screen locked on the photo album
#: aria.open_image « Ouvrir : {title} », the label of a mosaic tile.
TILE_RE = re.compile(r"^Ouvrir : ")
FULLSCREEN_ON = "Plein écran"  # aria.gallery_fullscreen_on, the ⤢ button
FULLSCREEN_OFF = "Quitter le plein écran"  # aria.gallery_fullscreen_off, the ⤡ button
CLOSE = "Retour à la mosaïque"  # aria.back_to_grid, the × button
ROTATE = "Tourner de 90°"  # aria.gallery_rotate, the ↻ button
#: The viewer's counter « 1 / 2 ».
COUNTER_RE = re.compile(r"^\d+ / \d+$")

NO_IMAGE = (
    "aucune image dans les notes : rien à ouvrir en plein écran",
    "no image in the notes: nothing to open in full screen",
)

MANUAL = (
    (
        "Plein écran : les barres d'état et de navigation disparaissent, un glissement depuis un bord les "
        "montre un moment ; ⤡ ou retour les ramène",
        "Full screen: the status and navigation bars hide, a swipe from an edge shows them for a moment; "
        "⤡ or back brings them back",
    ),
    (
        "↻ : chaque appui tourne l'image d'un quart de tour horaire, zoom et glissement compris ; l'image "
        "suivante, ou la visionneuse rouverte, repart droite ; ⋮ › Rotation automatique décochée, une photo "
        "paysage reste couchée",
        "↻: each press turns the image a quarter clockwise, zoom and swipe included; the next image, or the "
        "viewer opened again, starts upright; ⋮ › Rotation automatique unchecked, a landscape photo stays "
        "on its side",
    ),
)


def state(nodes: list[Node]) -> str | None:
    """What the gallery shows: fullscreen, viewer, mosaic or empty; None while none reads yet."""
    if find_all(nodes, desc=FULLSCREEN_OFF):
        return "fullscreen"
    if find_all(nodes, desc=FULLSCREEN_ON):
        return "viewer"
    if find_all(nodes, regex=TILE_RE):
        return "mosaic"
    if find_all(nodes, text=EMPTY):
        return "empty"
    return None


def heading_shown(nodes: list[Node]) -> bool:
    """Whether the page's heading « Services › Galerie » is on screen."""
    return any(HEADING in (n.text, n.content_desc) for n in nodes)


def menu_labels(nodes: list[Node]) -> list[str]:
    """The open ⋮ menu's items top to bottom: the page actions (heading-action-*) and « 🐛 Debug »."""
    items = [n for n in nodes if n.resource_id.startswith(ACTION_PREFIX) or DEBUG in (n.text, n.content_desc)]
    items.sort(key=lambda n: n.bounds[1])
    return [n.text or n.content_desc for n in items]


def wait_state(d, wanted: set[str], timeout: float = 10) -> list[Node]:
    """Dumps until state() is one of wanted; UiError naming the last state otherwise."""
    deadline = time.monotonic() + timeout
    while True:
        nodes = d.dump()
        if state(nodes) in wanted:
            return nodes
        if time.monotonic() >= deadline:
            raise UiError(
                tr(
                    f"galerie : {state(nodes)} au lieu de {sorted(wanted)}",
                    f"gallery: {state(nodes)} instead of {sorted(wanted)}",
                )
            )
        time.sleep(0.3)


def open_viewer(d) -> list[Node]:
    """Opens Services › Galerie and its first image; ScenarioSkipped when the gallery is empty."""
    applications.open_applications(d)
    d.tap(d.wait_for(timeout=10, desc=GALLERY_LINK))
    nodes = wait_state(d, {"mosaic", "empty"})
    if state(nodes) == "empty":
        raise ScenarioSkipped(tr(*NO_IMAGE))
    d.tap(find_all(nodes, regex=TILE_RE)[0])
    return wait_state(d, {"viewer"})


def check_menu(ctx) -> None:
    """The ⋮ menu lists « Recevoir des photos par le réseau », then the checkable « Rotation automatique », above Debug; « Recevoir » opens the drop screen on the photo album."""
    d = ctx.device
    applications.open_applications(d)
    d.tap(d.wait_for(timeout=10, desc=GALLERY_LINK))
    wait_state(d, {"mosaic", "empty"})
    d.tap(d.wait_for(timeout=10, desc=MENU))
    nodes = d.wait_dump(timeout=10, resource_id=RECEIVE_ID)
    labels = menu_labels(nodes)
    if labels != [RECEIVE, AUTO_ROTATE, DEBUG]:
        raise UiError(tr(f"menu ⋮ : {labels}", f"⋮ menu: {labels}"))
    rotate = find_all(nodes, resource_id=AUTO_ROTATE_ID)[0]
    if not rotate.checkable:
        raise UiError(
            tr(
                "⋮ › Rotation automatique : pas lue comme une case à cocher (menuitemcheckbox)",
                "⋮ › Rotation automatique: not read as a checkbox (menuitemcheckbox)",
            )
        )
    ctx.log(
        tr(
            f"⋮ › Rotation automatique : cochable={rotate.checkable}, cochée={rotate.checked}",
            f"⋮ › Rotation automatique: checkable={rotate.checkable}, checked={rotate.checked}",
        )
    )
    d.tap(find_all(nodes, resource_id=RECEIVE_ID)[0])
    d.wait_dump(timeout=10, resource_id=PHOTOS_NOTE_ID)
    ctx.log(tr("⋮ › Recevoir des photos : écran de dépôt sur l'album photo", "⋮ › Receive photos: drop screen on the photo album"))
    d.back()
    wait_state(d, {"mosaic", "empty"})


def close_viewer(d) -> None:
    """Leaves the full screen when on, then the viewer: back on the mosaic, whatever the check left."""
    nodes = d.dump()
    if state(nodes) == "fullscreen":
        d.tap(find_all(nodes, desc=FULLSCREEN_OFF)[0])
        nodes = wait_state(d, {"viewer"})
    if state(nodes) == "viewer":
        d.tap(find_all(nodes, desc=CLOSE)[0])
        wait_state(d, {"mosaic"})


def check_fullscreen(ctx) -> None:
    """⤢ hides the heading and turns into ⤡; ⤡ gives the heading back, the viewer still open."""
    d = ctx.device
    try:
        nodes = open_viewer(d)
        if not heading_shown(nodes):
            raise UiError(tr("visionneuse : l'en-tête manque avant ⤢", "viewer: the heading is missing before ⤢"))
        d.tap(find_all(nodes, desc=FULLSCREEN_ON)[0])
        nodes = wait_state(d, {"fullscreen"})
        if heading_shown(nodes):
            raise UiError(tr("plein écran : l'en-tête reste", "full screen: the heading stays"))
        d.tap(find_all(nodes, desc=FULLSCREEN_OFF)[0])
        nodes = wait_state(d, {"viewer"})
        if not heading_shown(nodes):
            raise UiError(tr("après ⤡ : l'en-tête ne revient pas", "after ⤡: the heading does not come back"))
        ctx.log(tr("⤢ plein écran, ⤡ retour à la visionneuse", "⤢ full screen, ⤡ back to the viewer"))
    finally:
        close_viewer(d)


def check_back(ctx) -> None:
    """In full screen, Android's back leaves the full screen and keeps the viewer open."""
    d = ctx.device
    try:
        nodes = open_viewer(d)
        d.tap(find_all(nodes, desc=FULLSCREEN_ON)[0])
        wait_state(d, {"fullscreen"})
        d.back()
        nodes = wait_state(d, {"viewer", "mosaic", "empty"})
        if state(nodes) != "viewer":
            raise UiError(
                tr(
                    f"retour en plein écran : {state(nodes)} au lieu de la visionneuse",
                    f"back in full screen: {state(nodes)} instead of the viewer",
                )
            )
        ctx.log(tr("retour : visionneuse ouverte, plein écran quitté", "back: viewer open, full screen left"))
    finally:
        close_viewer(d)


def counter(nodes: list[Node]) -> str | None:
    """The viewer's counter « n / total », None when none reads."""
    found = find_all(nodes, regex=COUNTER_RE)
    return found[0].label if found else None


def check_rotate(ctx) -> None:
    """↻ pressed twice keeps the viewer open on the same image, the button's name unchanged."""
    d = ctx.device
    try:
        nodes = open_viewer(d)
        before = counter(nodes)
        for _ in range(2):
            buttons = find_all(nodes, desc=ROTATE)
            if not buttons:
                raise UiError(tr(f"visionneuse : pas de bouton « {ROTATE} »", f"viewer: no « {ROTATE} » button"))
            d.tap(buttons[0])
            nodes = wait_state(d, {"viewer"})
        if not find_all(nodes, desc=ROTATE):
            raise UiError(tr("après ↻ : le bouton change de nom", "after ↻: the button changes its name"))
        if counter(nodes) != before:
            raise UiError(
                tr(f"après ↻ : image {counter(nodes)} au lieu de {before}", f"after ↻: image {counter(nodes)} instead of {before}")
            )
        ctx.log(tr("↻ deux fois : visionneuse ouverte sur la même image", "↻ twice: viewer open on the same image"))
    finally:
        close_viewer(d)


def run(ctx) -> None:
    ctx.check("menu_page", lambda: check_menu(ctx))
    ctx.check("plein_ecran", lambda: check_fullscreen(ctx))
    ctx.check("retour_quitte_le_plein_ecran", lambda: check_back(ctx))
    ctx.check("tourner_90", lambda: check_rotate(ctx))
    for item in MANUAL:
        ctx.manual(tr(*item))
