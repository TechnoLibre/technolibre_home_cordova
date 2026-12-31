"""The Stream Deck key editor, Options › Stream Deck › « Touches et pages », as uiautomator sees it.

The page is ``src/components/options/streamdeck/keys/options_streamdeck_keys_component.ts``
(``/options/streamdeck/keys``). From the top: the model picker, a
``<select id="deck-keys-model">`` whose touch opens a native list of
``android:id/text1`` rows; the status lines (the deck line, then the
layout line when the model has no stored layout or an unreadable one);
the ready profiles, one button each, its name then its hint, and
« Revenir au profil Notes par défaut »; then every page, one under the
other: its head (``deck-keys-page-<index>``, named « Page 2 » or « Page 2 :
Musique »), under the focused page's head its page buttons and the page
name field (``deck-keys-page-name``, which only the focused page has),
then its grid (``deck-keys-grid-<index>``), one button per key, named by
its aria-label ``streamdeck.keys.key_label`` (« Touche 6, ligne 1,
colonne 6 : Aléatoire », 1-based) in the order the deck numbers its keys;
« Ajouter une page » follows the last page. The keys of page p are the
key buttons between its grid and the next page's head. A key touched
opens its panel under its page (« Changer l'action », the icon radios,
the label field), or the action sheet at once when it is empty. Every
confirmation and the action choice are rows of an ActionSheetComponent,
rendered after the page: the last button or menu item reading a label is
the sheet's.

The XL grid scrolls sideways past the screen's width: the keys the
checks touch (indexes 1 and 5) are in its first six columns, which fit
a screen of 360 dp or more at 100 % text zoom. A key off screen is
still listed with its aria-label, so reading the 32 labels needs no
scrolling. A DOM read does not clip a node to its scroll container, so
a key past the screen's right edge still reads visible: tap_key refuses
a key whose centre is not inside the screen width (key_in_width) and
names it, rather than tapping outside the grid.

Labels are the texts of ``src/i18n/fr.ts`` then ``en.ts``, key in the
comment; a status line is told by its text, which both languages give.
The pure functions take a dump and return data; the others drive the
phone. Nothing here touches the copy and paste section nor the album
picker.
"""

from __future__ import annotations

import re
import time

from . import app, nfc, options
from .device import Device
from .errors import UiError, UiTimeout
from .lang import tr
from .nodes import Node, find_all

# ── Labels and ids (src/i18n/fr.ts, en.ts, the component) ───────────────

PAGE_ID = "options-streamdeck-keys-component"
MODEL_ID = "deck-keys-model"
GRID_ID = re.compile(r"^deck-keys-grid-(\d+)$")
PAGE_HEAD_ID = re.compile(r"^deck-keys-page-(\d+)$")
#: The page name field, under the focused page's head only.
PAGE_NAME_ID = "deck-keys-page-name"
#: The Stream Deck row of Options (optionsRegistry id) and its title, options.streamdeck.
ROW_STREAMDECK = "streamdeck"
SECTION_TITLE = "Stream Deck"
#: A query the Options search answers with the Stream Deck row (its keyword « touches »).
SEARCH = "touches"
#: The rows of the native list a <select> opens.
SELECT_ROW_ID = "android:id/text1"

XL_NAME = "Stream Deck XL"  # DECK_MODEL_NAMES.xl in src/services/streamdeck/deckModels.ts
XL_ROWS, XL_COLS = 4, 8  # DECK_GRIDS.xl

ROW_TITLES = ("Touches et pages", "Keys and pages")  # streamdeck.keys.row_title
LOADING = ("Lecture des dispositions enregistrées…", "Reading the saved layouts…")  # streamdeck.keys.loading
STATUS_PLUGGED = (  # streamdeck.keys.status_plugged
    "Ce modèle est branché : chaque changement s'affiche aussitôt sur le deck.",
    "This model is plugged in: each change shows on the deck at once.",
)
STATUS_UNPLUGGED = (  # streamdeck.keys.status_unplugged, {name} the model's name
    "Aucun {name} branché : cette disposition s'appliquera dès qu'il le sera.",
    "No {name} plugged in: this layout applies as soon as one is.",
)
STATUS_DEFAULT = (  # streamdeck.keys.status_default
    "Profil Notes par défaut : rien n'est encore enregistré pour ce modèle.",
    "Default Notes profile: nothing is saved for this model yet.",
)
STATUS_INVALID = (  # streamdeck.keys.status_invalid
    "La disposition enregistrée pour ce modèle est illisible : le profil Notes est affiché à sa place."
    " Le prochain changement la remplace.",
    "The layout saved for this model cannot be read: the Notes profile shows instead. The next change replaces it.",
)
STATUS_NO_PERMISSION = (  # streamdeck.keys.status_no_permission
    "Un Stream Deck est branché, mais l'appli n'a pas la permission USB : rien ne s'y affiche.",
    "A Stream Deck is plugged in, but the app has no USB permission: nothing shows on it.",
)
#: model_plugged: « {name} · branché », the picker's option of a plugged model.
PLUGGED_SUFFIXES = (" · branché", " · plugged in")

#: streamdeck.keys.profile.*: the profile buttons start with these names.
PROFILES = {"notes": ("Notes", "Notes"), "music": ("Musique", "Music"), "mixed": ("Mixte", "Mixed")}
APPLY = ("Appliquer", "Apply")  # streamdeck.keys.apply, the profile sheet's row
RESET = ("Revenir au profil Notes par défaut", "Back to the default Notes profile")  # streamdeck.keys.reset
RESET_APPLY = ("Effacer", "Erase")  # streamdeck.keys.reset_apply, the reset sheet's row
PAGE_ADD = ("Ajouter une page", "Add a page")  # streamdeck.keys.page_add
PAGE_REMOVE = ("Supprimer la page", "Delete the page")  # streamdeck.keys.page_remove, button and sheet row
CHANGE_ACTION = ("Changer l'action", "Change the action")  # streamdeck.keys.change_action
SAVED = ("Disposition enregistrée.", "Layout saved.")  # streamdeck.keys.saved
UNDO = ("Annuler", "Undo")  # streamdeck.keys.undo, the snackbar's button after a move
UNDONE = ("Déplacement annulé.", "Move undone.")  # streamdeck.keys.undone

KEY_EMPTY = ("vide", "empty")  # streamdeck.keys.key_empty, the action of an empty key
ACTION_TOGGLE = ("Lecture / pause", "Play / pause")  # streamdeck.keys.action.media_toggle
ACTION_PAGE_NEXT = ("Page suivante", "Next page")  # streamdeck.keys.action.page_next
ACTION_VOLUME_UP = ("Monter le volume", "Volume up")  # streamdeck.keys.action.media_volume_up
ICON_STAR = ("Étoile", "Star")  # streamdeck.keys.icon.star

# streamdeck.keys.key_label: « Touche {key}, ligne {row}, colonne {col} : {action} », « Key …: {action} ».
_KEY_LABELS = (
    re.compile(r"Touche (\d+), ligne (\d+), colonne (\d+) : (\S.*)", re.DOTALL),
    re.compile(r"Key (\d+), row (\d+), column (\d+): (\S.*)", re.DOTALL),
)

#: Seconds a change of the editor (a model, a profile, a page, a key) is waited for.
SETTLE = options.SETTLE


# ── Pure helpers ─────────────────────────────────────────────────────────


def parse_key_label(text: str) -> tuple[int, int, int, str] | None:
    """(key, row, column, action) of a key's aria-label in either language, 1-based; None for any other text."""
    for pattern in _KEY_LABELS:
        m = pattern.fullmatch(text)
        if m:
            return int(m.group(1)), int(m.group(2)), int(m.group(3)), m.group(4)
    return None


def _page_nodes(nodes: list[Node], page: int | None) -> list[Node]:
    """The nodes of page's grid, from its grid to the next page's head; every node for None, [] without that grid."""
    if page is None:
        return nodes
    start = next((i for i, n in enumerate(nodes) if (m := GRID_ID.match(n.resource_id)) and int(m.group(1)) == page), None)
    if start is None:
        return []
    out = []
    for n in nodes[start + 1 :]:
        if GRID_ID.match(n.resource_id) or PAGE_HEAD_ID.match(n.resource_id):
            break
        out.append(n)
    return out


def key_labels(nodes: list[Node], page: int | None = None) -> list[str]:
    """The key buttons' content descriptions in document order, which is the grids' order: of page only when given."""
    return [n.content_desc for n in _page_nodes(nodes, page) if parse_key_label(n.content_desc) is not None]


def key_action(nodes: list[Node], index: int, page: int = 0) -> str | None:
    """The action the label of key index (0-based) of page names; None when the dump shows no such key."""
    for text in key_labels(nodes, page):
        parsed = parse_key_label(text)
        if parsed is not None and parsed[0] == index + 1:
            return parsed[3]
    return None


def grid_problem(labels: list[str], rows: int, cols: int) -> str | None:
    """What is wrong with labels for a grid of rows × cols, keys 1… in order; None when each key sits in its cell."""
    if len(labels) != rows * cols:
        return tr(f"{len(labels)} touches au lieu de {rows * cols}", f"{len(labels)} keys instead of {rows * cols}")
    for i, text in enumerate(labels):
        parsed = parse_key_label(text)
        want = (i + 1, i // cols + 1, i % cols + 1)
        if parsed is None or parsed[:3] != want:
            return tr(
                f"touche {i + 1} : {text!r}, attendu ligne {want[1]}, colonne {want[2]}",
                f"key {i + 1}: {text!r}, expected row {want[1]}, column {want[2]}",
            )
    return None


def page_heads(nodes: list[Node]) -> list[str]:
    """The page heads' labels, in page order."""
    return [n.label for n in nodes if PAGE_HEAD_ID.match(n.resource_id)]


def focused_page(nodes: list[Node]) -> int | None:
    """The focused page's index: the last page head before the page name field; None without that field."""
    page = None
    for n in nodes:
        m = PAGE_HEAD_ID.match(n.resource_id)
        if m:
            page = int(m.group(1))
        elif n.resource_id == PAGE_NAME_ID:
            return page
    return None


def _template(text: str) -> re.Pattern[str]:
    """text as a full-match pattern, its {name} any text."""
    return re.compile(re.escape(text).replace(re.escape("{name}"), ".+"))


_STATUS = tuple(
    _template(t)
    for pair in (LOADING, STATUS_PLUGGED, STATUS_UNPLUGGED, STATUS_DEFAULT, STATUS_INVALID, STATUS_NO_PERMISSION)
    for t in pair
)


def status_lines(nodes: list[Node]) -> list[str]:
    """The status lines under the model picker, in page order: the deck line, then the layout line when present.

    The permission line follows them while a deck lacks USB permission;
    the loading line stands alone until the stored layouts are read.
    """
    return [n.text for n in nodes if n.text and any(p.fullmatch(n.text) for p in _STATUS)]


def loading(nodes: list[Node]) -> bool:
    """Whether the page still reads the stored layouts (its controls disabled)."""
    return any(line in LOADING for line in status_lines(nodes))


def has_default_layout(nodes: list[Node]) -> bool:
    """Whether a status line says the model shown has no stored layout (status_default, either language)."""
    return any(line in STATUS_DEFAULT for line in status_lines(nodes))


def unplugged(nodes: list[Node], name: str) -> bool:
    """Whether the deck line says no deck of the model name is plugged in."""
    wanted = {t.replace("{name}", name) for t in STATUS_UNPLUGGED}
    return any(line in wanted for line in status_lines(nodes))


def saved(nodes: list[Node]) -> bool:
    """Whether the confirmation line says the last change is saved."""
    return any(n.text in SAVED for n in nodes)


def model_matches(text: str, name: str) -> bool:
    """Whether a picker option or the picker's text names the model name, plugged or not."""
    return text == name or any(text == name + suffix for suffix in PLUGGED_SUFFIXES)


def model_picker(nodes: list[Node]) -> Node | None:
    found = find_all(nodes, resource_id=MODEL_ID)
    return found[0] if found else None


def _button_starting(nodes: list[Node], names: tuple[str, ...]) -> Node | None:
    """The first button whose text starts with one of names, as a whole word."""
    pattern = re.compile("^(?:" + "|".join(re.escape(n) for n in names) + r")(?!\w)")
    for n in nodes:
        if n.class_name.endswith("Button") and pattern.match(n.text.strip()):
            return n
    return None


def profile_button(nodes: list[Node], profile: str) -> Node | None:
    """The ready profile button of profile (a key of PROFILES): its text is the name, then the hint."""
    return _button_starting(nodes, PROFILES[profile])


def keys_row(nodes: list[Node]) -> Node | None:
    """The « Touches et pages » button of the open Stream Deck row."""
    return _button_starting(nodes, ROW_TITLES)


def section_header(nodes: list[Node]) -> Node | None:
    """The Stream Deck row's header, the button whose text starts with its title (the star has a content-desc only)."""
    found = find_all(nodes, resource_id=ROW_STREAMDECK)
    rows = options.descendants(nodes, found[0]) if found else []
    return _button_starting(rows, (SECTION_TITLE,))


def sheet_row(nodes: list[Node], labels: tuple[str, ...]) -> Node | None:
    """The last button or menu item whose text is one of labels, or starts with one before a space: the sheet's row.

    The sheet renders after the page, so a page button of the same text
    (« Supprimer la page ») comes first; a row's hint follows its label.
    """
    found = None
    for n in nodes:
        text = n.text.strip()
        if n.class_name.endswith(("Button", "MenuItem")) and any(text == t or text.startswith(t + " ") for t in labels):
            found = n
    return found


def control(nodes: list[Node], labels: tuple[str, ...]) -> Node | None:
    """The first page button reading one of labels."""
    for n in nodes:
        if n.class_name.endswith("Button") and n.text.strip() in labels:
            return n
    return None


def icon_radio(nodes: list[Node], names: tuple[str, ...]) -> Node | None:
    """The icon radio named by one of names: by its own label, else by the text that follows it in its choice."""
    radios = [n for n in nodes if n.class_name.endswith("RadioButton")]
    for n in radios:
        if n.label.strip() in names:
            return n
    for n in nodes:
        if n.text.strip() in names and not n.class_name.endswith("RadioButton"):
            before = [r for r in radios if r.index < n.index]
            if before and n.index - before[-1].index <= 2:
                return before[-1]
    return None


def icon_checked(nodes: list[Node], names: tuple[str, ...]) -> bool | None:
    """Whether the icon radio of names is checked; None without it or when the dump exposes no state."""
    radio = icon_radio(nodes, names)
    if radio is None or not radio.checkable:
        return None
    return radio.checked


def key_in_width(node: Node, width: int) -> bool:
    """Whether node's centre lies inside a screen width pixels wide, where a tap reaches the grid."""
    return 0 <= node.center[0] < width


# ── Phone ────────────────────────────────────────────────────────────────


def wait_until(d: Device, ready, what: tuple[str, str], timeout: float = SETTLE) -> list[Node]:
    """Dumps until ready(nodes) holds; UiTimeout naming what after timeout seconds."""
    deadline = time.monotonic() + timeout
    while True:
        nodes = d.dump()
        if ready(nodes):
            return nodes
        if time.monotonic() > deadline:
            raise UiTimeout(tr(f"{what[0]} après {timeout:.0f}s", f"{what[1]} after {timeout:.0f}s"))
        time.sleep(0.3)


def _tap(d: Device, finder, what: str, nodes: list[Node] | None = None) -> Node:
    """Brings the node finder picks into view and taps it; UiError naming what when it never shows."""
    node = nfc.bring_into_view(d, finder, what, nodes=nodes)
    d.tap(node)
    return node


def wait_editor(d: Device) -> list[Node]:
    """The editor shown with its stored layouts read: the picker, a deck line and the first page's keys."""
    return wait_until(
        d,
        lambda ns: model_picker(ns) is not None and bool(status_lines(ns)) and not loading(ns) and bool(key_labels(ns, 0)),
        ("l'éditeur des touches ne se charge pas", "the key editor does not load"),
    )


def open_editor(d: Device) -> list[Node]:
    """From anywhere: Options, the search « touches », the Stream Deck row opened, « Touches et pages »."""
    options.open_page(d, app.reset_to_home(d))
    nodes = options.search(d, SEARCH)
    if keys_row(nodes) is None:
        _tap(d, section_header, SECTION_TITLE, nodes)
        nodes = wait_until(
            d,
            lambda ns: keys_row(ns) is not None,
            ("la ligne Stream Deck ne s'ouvre pas", "the Stream Deck row does not open"),
        )
    _tap(d, keys_row, ROW_TITLES[0], nodes)
    return wait_editor(d)


def choose_model(d: Device, name: str) -> list[Node]:
    """Sets the model picker to name through its native list; returns the dump once the editor shows it."""
    nodes = d.dump()
    picker = model_picker(nodes)
    if picker is not None and model_matches(picker.text, name):
        return wait_editor(d)
    _tap(d, model_picker, MODEL_ID, nodes)
    rows = find_all(d.wait_dump(timeout=SETTLE, resource_id=SELECT_ROW_ID), resource_id=SELECT_ROW_ID)
    row = next((n for n in rows if model_matches(n.text, name)), None)
    if row is None:
        d.back()
        raise UiError(tr(f"modèle « {name} » absent de la liste", f"model « {name} » not in the list"))
    d.tap(row)
    d.wait_gone(timeout=SETTLE, resource_id=SELECT_ROW_ID)

    def shown(ns: list[Node]) -> bool:
        p = model_picker(ns)
        return bool(key_labels(ns, 0)) and ((p is not None and model_matches(p.text, name)) or unplugged(ns, name))

    return wait_until(d, shown, (f"l'éditeur ne montre pas « {name} »", f"the editor does not show « {name} »"))


def title_shown(nodes: list[Node], titles: tuple[str, ...]) -> bool:
    """Whether a node's text fully matches one of the patterns titles: a sheet's title is up."""
    return any(re.fullmatch(t, n.text) for n in nodes if n.text for t in titles)


def tap_sheet_row(d: Device, labels: tuple[str, ...], titles: tuple[str, ...] = ()) -> None:
    """Waits for the open sheet's row reading one of labels, brings it into view and taps it.

    titles, patterns of the sheet's title, are waited for too when a page
    button reads the same as the row: the row is then the last match only
    once the sheet is up.
    """
    nodes = wait_until(
        d,
        lambda ns: sheet_row(ns, labels) is not None and (not titles or title_shown(ns, titles)),
        (f"feuille sans « {labels[0]} »", f"sheet without « {labels[0]} »"),
    )
    _tap(d, lambda ns: sheet_row(ns, labels), labels[0], nodes)


def apply_profile(d: Device, profile: str) -> list[Node]:
    """Touches the profile button, then « Appliquer »; returns the dump once the layout reads stored and saved."""
    _tap(d, lambda ns: profile_button(ns, profile), PROFILES[profile][0])
    tap_sheet_row(d, APPLY)
    return wait_until(
        d,
        lambda ns: sheet_row(ns, APPLY) is None and not has_default_layout(ns) and saved(ns),
        (
            f"le profil « {PROFILES[profile][0]} » ne s'enregistre pas",
            f"the « {PROFILES[profile][0]} » profile is not saved",
        ),
    )


def key_node(nodes: list[Node], index: int, page: int = 0) -> Node | None:
    """The button of key index (0-based) of page; None when the dump shows no such key."""
    for n in _page_nodes(nodes, page):
        parsed = parse_key_label(n.content_desc)
        if parsed is not None and parsed[0] == index + 1:
            return n
    return None


def tap_key(d: Device, index: int, page: int = 0) -> None:
    """Touches key index (0-based) of page, brought into view first.

    UiError naming the key when its centre is outside the screen width
    (key_in_width): the grid scrolls sideways and this does not scroll it.
    """

    def finder(nodes: list[Node]) -> Node | None:
        return key_node(nodes, index, page)

    what = tr(f"touche {index + 1}", f"key {index + 1}")
    node = nfc.bring_into_view(d, finder, what)
    width = d.screen_size()[0]
    if not key_in_width(node, width):
        raise UiError(
            tr(
                f"{what} hors de l'écran (centre x={node.center[0]}, largeur {width}) : "
                "grille plus large que l'écran, zoom du texte ou écran sous 360 dp",
                f"{what} off screen (centre x={node.center[0]}, width {width}): "
                "grid wider than the screen, text zoom or a screen under 360 dp",
            )
        )
    d.tap(node)


def drag_key(d: Device, index: int, onto: int, page: int = 0) -> None:
    """Holds key index of page until it lifts, drags it onto key onto of the same page and drops it there.

    Both keys are brought into view first; UiError naming a key whose
    centre is outside the screen width (key_in_width).
    """
    width = d.screen_size()[0]
    nodes = d.dump()
    ends = []
    for i in (index, onto):
        what = tr(f"touche {i + 1}", f"key {i + 1}")
        node = nfc.bring_into_view(d, lambda ns, i=i: key_node(ns, i, page), what, nodes=nodes)
        if not key_in_width(node, width):
            raise UiError(tr(f"{what} hors de l'écran", f"{what} off screen"))
        nodes = d.dump()
        ends.append(key_node(nodes, i, page) or node)
    d.drag(ends[0], ends[1])


def tap_control(d: Device, labels: tuple[str, ...]) -> None:
    """Touches the page button reading one of labels, brought into view first."""
    _tap(d, lambda ns: control(ns, labels), labels[0])


def tap_icon(d: Device, names: tuple[str, ...]) -> None:
    """Touches the icon radio of names in the open key panel, brought into view first."""
    _tap(d, lambda ns: icon_radio(ns, names), names[0])
