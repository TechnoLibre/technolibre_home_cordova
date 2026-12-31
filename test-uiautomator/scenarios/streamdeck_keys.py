"""The Stream Deck key editor on an unplugged XL: its grid, a ready profile, a page, a key.

No deck is needed: the model « Stream Deck XL » is chosen in the editor's
picker while none is plugged in. Each check opens the editor again from
the home screen (Options, the search « touches », the Stream Deck row,
« Touches et pages ») and chooses the XL:

- ``grille_xl``: first, before anything is written, the layout line must
  say the XL has no stored layout (« Profil Notes par défaut… »); a stored
  XL layout, readable or not, skips the whole scenario, and nothing is
  touched. Then the 32 key labels name rows 1 to 4 and columns 1 to 8 in
  the deck's order, and the deck line says no XL is plugged in. A plugged
  XL fails the check, and the following ones skip: the edits would show
  on that deck;
- ``profil_musique``: « Musique » applied after its confirmation, the
  layout reads stored, and key 2 (index 1) names « Lecture / pause »;
- ``page_et_retour``: « Ajouter une page » gives two pages one under the
  other, the new page focused, its last key « Page suivante »;
  « Supprimer la page », confirmed, leaves one page. Skipped when page 1 has no empty key (24
  albums or more fill the Music profile): the new page would be refused;
- ``touche_choisie``: key 6 (index 5) gets « Monter le volume » from the
  action sheet, then the icon « Étoile »; its label names the action
  again once the icon is set, and the icon radio reads checked when the
  dump exposes its state.

At the end, when a check wrote anything, the XL layout is erased
(« Revenir au profil Notes par défaut », « Effacer »), which is safe
because the run started from no XL row; a put-back that fails leaves a
``À LA MAIN :`` line. Writes: the XL row of ``streamdeck_layouts``, only
when there was none, erased at the end. No sound, no note, nothing sent.
"""

from __future__ import annotations

from uia import streamdeck_keys as keys
from uia.errors import ScenarioSkipped, UiError
from uia.lang import tr

NAME = "streamdeck_keys"
TITLE = ("Éditeur des touches du Stream Deck", "Stream Deck key editor")

CHECKS = ("grille_xl", "profil_musique", "page_et_retour", "touche_choisie")

STORED = (
    "une disposition XL est déjà enregistrée : rien n'est touché",
    "an XL layout is already saved: nothing is touched",
)
NOT_READY = ("grille_xl n'a pas abouti : rien n'est écrit", "grille_xl did not complete: nothing is written")

#: The keys the checks read and set, 0-based: Music's play/pause, a key of row 1 it fills with shuffle.
#: Messages print index + 1, the number the editor's own key labels show.
TOGGLE_KEY = 1
CHOSEN_KEY = 5
LAST_KEY = keys.XL_ROWS * keys.XL_COLS - 1

# streamdeck.keys.page_remove_title and reset_title, the titles of the confirmations.
REMOVE_TITLE = (r"Supprimer la page \d+ \?", r"Delete page \d+\?")
RESET_TITLE = (r"Effacer la disposition du .+ \?", r"Erase the .+ layout\?")


class StreamDeckKeysRun:
    """One run: why the checks skip, whether grille_xl passed, and whether anything was written."""

    def __init__(self, ctx):
        self.ctx = ctx
        self.skip_reason: tuple[str, str] | None = None
        self.ready = False
        self.wrote = False

    def require_default(self, nodes: list) -> None:
        """ScenarioSkipped, kept for the following checks, unless the XL shown has no stored layout."""
        if not keys.has_default_layout(nodes):
            self.skip_reason = STORED
            raise ScenarioSkipped(tr(*STORED))

    def _need(self) -> None:
        """Skips a writing check when grille_xl skipped or did not pass."""
        if self.skip_reason is not None:
            raise ScenarioSkipped(tr(*self.skip_reason))
        if not self.ready:
            raise ScenarioSkipped(tr(*NOT_READY))

    def editor(self) -> list:
        """The editor opened from home, on the XL; returns its dump."""
        d = self.ctx.device
        keys.open_editor(d)
        return keys.choose_model(d, keys.XL_NAME)

    def xl_grid(self) -> None:
        """No stored XL layout (else skip), then 32 keys in their cells and the unplugged deck line."""
        nodes = self.editor()
        self.require_default(nodes)
        problem = keys.grid_problem(keys.key_labels(nodes, 0), keys.XL_ROWS, keys.XL_COLS)
        if problem is not None:
            raise UiError(problem)
        if not keys.unplugged(nodes, keys.XL_NAME):
            raise UiError(
                tr(
                    f"ligne du deck {keys.status_lines(nodes)} : un XL non branché était attendu",
                    f"deck line {keys.status_lines(nodes)}: an unplugged XL was expected",
                )
            )
        self.ready = True
        self.ctx.log(
            tr(
                "✓ 32 touches, lignes 1–4, colonnes 1–8 ; XL non branché, profil Notes par défaut",
                "✓ 32 keys, rows 1–4, columns 1–8; XL unplugged, default Notes profile",
            )
        )

    def music_profile(self) -> None:
        """« Musique » applied: the layout reads stored and key 2 (index 1) names « Lecture / pause »."""
        self._need()
        self.editor()
        self.wrote = True
        nodes = keys.apply_profile(self.ctx.device, "music")
        action = keys.key_action(nodes, TOGGLE_KEY)
        if action not in keys.ACTION_TOGGLE:
            raise UiError(
                tr(
                    f"touche {TOGGLE_KEY + 1} : {action!r} au lieu de « {keys.ACTION_TOGGLE[0]} »",
                    f"key {TOGGLE_KEY + 1}: {action!r} instead of « {keys.ACTION_TOGGLE[0]} »",
                )
            )
        self.ctx.log(
            tr(
                f"✓ Musique appliquée : touche {TOGGLE_KEY + 1} « {action} »",
                f"✓ Music applied: key {TOGGLE_KEY + 1} « {action} »",
            )
        )

    def page_and_back(self) -> None:
        """A page added: two pages, the new one focused, its last key « Page suivante »; removed: one page."""
        self._need()
        d = self.ctx.device
        nodes = self.editor()
        if len(keys.page_heads(nodes)) != 1:
            raise UiError(
                tr(
                    f"pages {keys.page_heads(nodes)} : une page attendue",
                    f"pages {keys.page_heads(nodes)}: one page expected",
                )
            )
        actions = [keys.parse_key_label(t)[3] for t in keys.key_labels(nodes, 0)]
        if not any(a in keys.KEY_EMPTY for a in actions):
            raise ScenarioSkipped(
                tr(
                    "la page 1 n'a aucune touche vide (24 albums ou plus) : la nouvelle page serait refusée",
                    "page 1 has no empty key (24 albums or more): the new page would be refused",
                )
            )
        self.wrote = True
        keys.tap_control(d, keys.PAGE_ADD)
        nodes = keys.wait_until(
            d,
            lambda ns: len(keys.page_heads(ns)) == 2 and bool(keys.key_labels(ns, 1)),
            ("« Ajouter une page » ne donne pas deux pages", "« Ajouter une page » does not give two pages"),
        )
        heads, shown = keys.page_heads(nodes), keys.focused_page(nodes)
        if shown != 1:
            raise UiError(
                tr(f"page choisie {shown!r} au lieu de la page 2", f"page focused {shown!r} instead of page 2")
            )
        last = keys.key_action(nodes, LAST_KEY, page=1)
        if last not in keys.ACTION_PAGE_NEXT:
            raise UiError(
                tr(
                    f"dernière touche de la page 2 : {last!r} au lieu de « {keys.ACTION_PAGE_NEXT[0]} »",
                    f"last key of page 2: {last!r} instead of « {keys.ACTION_PAGE_NEXT[0]} »",
                )
            )
        self.ctx.log(
            tr(
                f"✓ pages {heads}, la 2 choisie, touche {LAST_KEY + 1} « {last} »",
                f"✓ pages {heads}, page 2 focused, key {LAST_KEY + 1} « {last} »",
            )
        )
        keys.tap_control(d, keys.PAGE_REMOVE)
        keys.tap_sheet_row(d, keys.PAGE_REMOVE, REMOVE_TITLE)
        nodes = keys.wait_until(
            d,
            lambda ns: len(keys.page_heads(ns)) == 1 and not keys.title_shown(ns, REMOVE_TITLE),
            ("la page ajoutée ne se supprime pas", "the added page is not removed"),
        )
        self.ctx.log(
            tr(f"✓ page supprimée : pages {keys.page_heads(nodes)}", f"✓ page removed: pages {keys.page_heads(nodes)}")
        )

    def chosen_key(self) -> None:
        """Key 6 (index 5) set to « Monter le volume », then the icon « Étoile »; its label read back."""
        self._need()
        d = self.ctx.device
        self.editor()
        self.wrote = True
        keys.tap_key(d, CHOSEN_KEY)
        nodes = keys.wait_until(
            d,
            lambda ns: (
                keys.sheet_row(ns, keys.ACTION_VOLUME_UP) is not None
                or keys.control(ns, keys.CHANGE_ACTION) is not None
            ),
            (
                f"la touche {CHOSEN_KEY + 1} n'ouvre ni son panneau ni la feuille",
                f"key {CHOSEN_KEY + 1} opens neither its panel nor the sheet",
            ),
        )
        if keys.sheet_row(nodes, keys.ACTION_VOLUME_UP) is None:
            keys.tap_control(d, keys.CHANGE_ACTION)
        keys.tap_sheet_row(d, keys.ACTION_VOLUME_UP)
        keys.wait_until(
            d,
            lambda ns: (
                keys.key_action(ns, CHOSEN_KEY) in keys.ACTION_VOLUME_UP
                and keys.sheet_row(ns, keys.ACTION_VOLUME_UP) is None
            ),
            (
                f"la touche {CHOSEN_KEY + 1} ne prend pas « Monter le volume »",
                f"key {CHOSEN_KEY + 1} does not take « Monter le volume »",
            ),
        )
        keys.tap_icon(d, keys.ICON_STAR)
        # A dump that exposes no radio state answers None at once; otherwise the radio must tick.
        nodes = keys.wait_until(
            d,
            lambda ns: keys.icon_checked(ns, keys.ICON_STAR) is not False,
            ("l'icône « Étoile » ne se coche pas", "the « Étoile » icon does not tick"),
        )
        checked = keys.icon_checked(nodes, keys.ICON_STAR)
        action = keys.key_action(nodes, CHOSEN_KEY)
        if action not in keys.ACTION_VOLUME_UP:
            raise UiError(
                tr(
                    f"touche {CHOSEN_KEY + 1} relue : {action!r} au lieu de « {keys.ACTION_VOLUME_UP[0]} »",
                    f"key {CHOSEN_KEY + 1} read back: {action!r} instead of « {keys.ACTION_VOLUME_UP[0]} »",
                )
            )
        icon = (
            tr("icône « Étoile » cochée", "icon « Étoile » checked")
            if checked
            else tr("état de l'icône illisible dans ce dump", "icon state unreadable in this dump")
        )
        label = keys.key_labels(nodes, 0)[CHOSEN_KEY]
        self.ctx.log(tr(f"✓ {label} ; {icon}", f"✓ {label}; {icon}"))

    def put_back(self) -> None:
        """Erases the XL layout the run wrote; À LA MAIN on failure. Nothing when nothing was written."""
        if not self.wrote:
            return
        ctx, d = self.ctx, self.ctx.device
        try:
            nodes = self.editor()
            if not keys.has_default_layout(nodes):
                keys.tap_control(d, keys.RESET)
                keys.tap_sheet_row(d, keys.RESET_APPLY, RESET_TITLE)
                keys.wait_until(
                    d,
                    keys.has_default_layout,
                    ("la disposition XL ne s'efface pas", "the XL layout is not erased"),
                )
            ctx.log(tr("disposition XL effacée : profil Notes par défaut", "XL layout erased: default Notes profile"))
        except Exception:  # noqa: BLE001 — whatever stops the reset, a person erases the layout
            ctx.manual(
                tr(
                    "effacer la disposition du Stream Deck XL (Options › Stream Deck › Touches et pages, "
                    "« Revenir au profil Notes par défaut »)",
                    "erase the Stream Deck XL layout (Options › Stream Deck › Touches et pages, "
                    "« Revenir au profil Notes par défaut »)",
                )
            )


def run(ctx) -> None:
    state = StreamDeckKeysRun(ctx)
    steps = (state.xl_grid, state.music_profile, state.page_and_back, state.chosen_key)
    try:
        for name, step in zip(CHECKS, steps, strict=True):
            ctx.check(name, step)
    finally:
        state.put_back()
