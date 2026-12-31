"""The Services › Galerie viewer's two-arrow button: full screen, then back.

Opens Services, then « 🖼️ Galerie », and the first image of the mosaic.
A gallery without an image skips both checks: the run adds none. Two
checks, each from the open viewer:

- ``plein_ecran``: the ⤢ button (« Plein écran ») hides the page's
  heading « Services › Galerie » and turns into ⤡ (« Quitter le plein
  écran »); ⤡ gives the heading back and turns into ⤢ again, the viewer
  still open on the same image;
- ``retour_quitte_le_plein_ecran``: in full screen, Android's back leaves
  the full screen only: the viewer stays open, its ⤢ button back.

Each check closes the viewer in its own ``finally`` (⤡ first when the
full screen is still on, then « Retour à la mosaïque »). Left to a
person (MANUAL): the system bars hidden in full screen, and back after.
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
    "Galerie : le bouton à deux flèches met l'image en plein écran",
    "Gallery: the two-arrow button puts the image in full screen",
)

GALLERY_LINK = "Galerie d'images"  # aria.image_gallery, the Services tools row
HEADING = "Services › Galerie"  # heading.gallery
EMPTY = "Aucune image dans les notes pour l'instant."  # the gallery template's empty text
#: aria.open_image « Ouvrir : {title} », the label of a mosaic tile.
TILE_RE = re.compile(r"^Ouvrir : ")
FULLSCREEN_ON = "Plein écran"  # aria.gallery_fullscreen_on, the ⤢ button
FULLSCREEN_OFF = "Quitter le plein écran"  # aria.gallery_fullscreen_off, the ⤡ button
CLOSE = "Retour à la mosaïque"  # aria.back_to_grid, the × button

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


def run(ctx) -> None:
    ctx.check("plein_ecran", lambda: check_fullscreen(ctx))
    ctx.check("retour_quitte_le_plein_ecran", lambda: check_back(ctx))
    for item in MANUAL:
        ctx.manual(tr(*item))
