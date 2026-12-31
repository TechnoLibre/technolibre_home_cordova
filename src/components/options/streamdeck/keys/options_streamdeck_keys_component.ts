import { onMounted, onWillUnmount, useState, xml } from "@odoo/owl";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";

import { EnhancedComponent } from "../../../../js/enhancedComponent";
import { ActionSheetComponent, type SheetAction, type SheetGroup } from "../../../action_sheet/action_sheet_component";
import { HeadingComponent } from "../../../heading/heading_component";
import { copyText } from "../../reader/readerText";
import { StreamDeckPlugin, type DeckInfo, type DeckModel } from "../../../../plugins/streamDeckPlugin";
import type { MediaAlbum, MediaLibraryStore, MediaRoot } from "../../../../services/media/mediaLibraryStore";
import type { StreamDeckController } from "../../../../services/streamDeckController";
import type { DeckAlbumState } from "../../../../services/streamdeck/deckActions";
import { resolveDeckAlbum } from "../../../../services/streamdeck/deckAlbum";
import { keyFace, playerFaceState, type KeyFace, type PlayerFaceState } from "../../../../services/streamdeck/deckKeyFaces";
import { nowPlayingView } from "../../../../services/streamdeck/deckNowPlaying";
import { DECK_SCREENS, type DeckScreens, neoTouchGlow, sampleNowPlaying, screenImage, TileCache } from "../../../../services/streamdeck/deckPreview";
import { storedNeoLedSettings, type NeoLedSettings } from "../../../../services/streamdeck/neoLeds";
import type { DeckMirror } from "../../../../services/streamdeck/deckMirror";
import { loadImage } from "../../../../services/streamdeck/deckTileRenderer";
import { Events } from "../../../../constants/events";
import type { MediaPlayerService } from "../../../../services/media/mediaPlayerService";
import {
    DECK_ACTIONS,
    type DeckActionId,
    type DeckAlbumRef,
    type DeckIconId,
    type DeckKey,
    type DeckLayout,
    adoptModel,
    encodeLayout,
    ICON_GLYPHS,
    ICON_IDS,
    MAX_LABEL,
    MAX_PAGE_NAME,
    MAX_PAGES,
    parseLayoutText,
} from "../../../../services/streamdeck/deckLayout";
import {
    addPage,
    applyProfile,
    type EditError,
    type EditResult,
    movePage,
    removePage,
    renamePage,
    setAction,
    setKeyLook,
    swapKeys,
} from "../../../../services/streamdeck/deckLayoutEdit";
import { LayoutRefused, type DeckLayoutStore } from "../../../../services/streamdeck/deckLayoutStore";
import { DECK_GRIDS, DECK_MODEL_NAMES, DECK_MODELS, EDITOR_MODEL_ORDER, isDeckModel } from "../../../../services/streamdeck/deckModels";
import { PROFILE_IDS, type ProfileId } from "../../../../services/streamdeck/deckProfiles";
import { DeckAlbumPickerComponent } from "./deck_album_picker_component";

/** What the page reads and writes of the stored layouts. */
type EditorLayouts = Pick<DeckLayoutStore, "ready" | "layoutFor" | "stored" | "invalid" | "save" | "reset">;
/** What the page asks of the deck controller: show a page on the plugged decks of a model, and read a deck's page. */
type EditorDecks = Pick<StreamDeckController, "showPage"> & Partial<Pick<StreamDeckController, "currentPage">>;
/** What the live view reads of the record of what each deck shows. */
type EditorMirror = Pick<DeckMirror, "view" | "subscribe">;
/** What the key previews read of the media library. */
type EditorLibrary = Pick<MediaLibraryStore, "listRoots" | "listAlbums">;
/** What the previews read of the player: the music the screens and the media keys show. */
type EditorPlayer = Pick<MediaPlayerService, "snapshot" | "subscribe">;

type SheetId = "profile" | "reset" | "removePage" | "action" | "pageGo" | "paste";

/** The actions a key takes with no parameter: every action but an album and a page. */
type SimpleActionId = Exclude<DeckActionId, "media_album" | "page_go">;

function isSimpleAction(id: string): id is SimpleActionId {
    return id !== "media_album" && id !== "page_go" && DECK_ACTIONS.some((a) => a === id);
}

/** The glyph of each action in the action sheet: its key's default icon. */
const ACTION_ICONS: Readonly<Record<DeckActionId, DeckIconId>> = {
    note_new: "note",
    note_add_video: "video",
    note_add_audio: "audio",
    note_add_location: "place",
    open_gallery: "gallery",
    open_media: "library",
    media_toggle: "play_pause",
    media_next: "next",
    media_previous: "previous",
    media_volume_down: "volume_down",
    media_volume_up: "volume_up",
    media_shuffle: "shuffle",
    media_repeat: "repeat",
    media_album: "album",
    page_next: "page_next",
    page_previous: "page_previous",
    page_go: "page",
};

/** The groups of the action sheet, in their order; the empty key comes last, in a group of its own. */
const ACTION_GROUPS: ReadonlyArray<{ id: "notes" | "open" | "media" | "pages"; actions: readonly DeckActionId[] }> = [
    { id: "notes", actions: ["note_new", "note_add_video", "note_add_audio", "note_add_location"] },
    { id: "open", actions: ["open_gallery", "open_media"] },
    {
        id: "media",
        actions: ["media_toggle", "media_previous", "media_next", "media_volume_down", "media_volume_up", "media_shuffle", "media_repeat", "media_album"],
    },
    { id: "pages", actions: ["page_next", "page_previous", "page_go"] },
];

/** The id of a page in the page_go sheet. */
const PAGE_CHOICE = "page:";

/** An edit refusal, or a refusal of the layout validation, with where it applies. */
interface Refusal {
    error: EditError;
    page?: number;
    key?: number;
}

interface KeysState {
    /** True until the stored layouts are read: every control is disabled. */
    loading: boolean;
    model: DeckModel;
    /** The layout of model as stored, null while loading. */
    layout: DeckLayout | null;
    pageIndex: number;
    /** The number of plugged decks of each model. */
    plugged: Record<DeckModel, number>;
    /** Some known Stream Deck is attached without USB permission. */
    noPermission: boolean;
    asking: boolean;
    /** The last confirmation, e.g. « Disposition enregistrée. ». */
    status: string;
    /** Why the last action did nothing, for the alert line. */
    error: string;
    sheet: SheetId | null;
    pendingProfile: ProfileId | null;
    /** The key of the page shown whose panel is open, null for none. */
    selected: number | null;
    /** The key a swap started from, null outside swap mode. */
    swapFrom: number | null;
    /** The album picker is open, for the selected key. */
    picker: boolean;
    /** The library the album keys resolve against, null until read or when it cannot be. */
    library: { roots: MediaRoot[]; albums: MediaAlbum[] } | null;
    /** The paste field is open. */
    pasting: boolean;
    /** The text of the paste field. */
    pasteText: string;
    /** Grows when a cover the tiles wait for loads, or the music shown changes: the previews draw again. */
    drawn: number;
    /** The plugged decks, as listDecks last answered. */
    decks: DeckInfo[];
    /** The preview of every page, or what the plugged deck shows now. */
    view: "preview" | "live";
    /** Grows at each change the record of the deck shown live tells. */
    mirrored: number;
}

interface KeyView {
    index: number;
    face: KeyFace;
    /** The face drawn by the deck's renderer, as a data URL; null where no canvas draws (the face shows as text). */
    tile: string | null;
    aria: string;
    style: string;
    selected: boolean;
}

/** One page of the stacked preview. */
interface PageView {
    index: number;
    /** « 1 », « 2 »…: the page's number, 1-based. */
    number: string;
    label: string;
    /** The head's accessible name: « Page 2 », or « Page 2 : Musique » for a named page. */
    aria: string;
    focused: boolean;
    gridLabel: string;
    keys: KeyView[];
}

/** A key of the live view: the image the deck last received, rotated back by the view. */
interface LiveKeyView {
    index: number;
    /** The image's data URL; null for a key cleared (black) or never written. */
    src: string | null;
    /** Nothing was written on this key since the app started. */
    unknown: boolean;
    aria: string;
}

/** What the live view shows of the plugged deck of the model. */
interface LiveView {
    title: string;
    gridLabel: string;
    keys: LiveKeyView[];
    /** The info strip's or the LCD's image, null until written. */
    screen: string | null;
    /** Turns a key image back from the deck's pre-rotation. */
    keyStyle: string;
    version: number;
}

/** A Neo touch point as the preview draws it. */
interface TouchView {
    side: "left" | "right";
    label: string;
    aria: string;
    /** The colour it glows in at rest, null when it stays dark. */
    glow: string | null;
    style: string;
}

interface SheetView {
    title: string;
    text: string;
    groups: SheetGroup[];
}

/** One of the 25 icon choices of the key panel: the action's default (icon null), then ICON_IDS. */
interface IconChoice {
    value: string;
    icon: DeckIconId | null;
    /** The glyph, "" for the default choice, which shows its name. */
    glyph: string;
    name: string;
    checked: boolean;
}

function noDecks(): Record<DeckModel, number> {
    const out = {} as Record<DeckModel, number>;
    for (const m of DECK_MODELS) out[m] = 0;
    return out;
}

/**
 * The key editor, /options/streamdeck/keys: the layout of one Stream Deck
 * model at a time, every page of it drawn as the deck draws it.
 *
 * Top to bottom: the model picker (plugged models first, then
 * EDITOR_MODEL_ORDER); the status lines (the deck line says whether a deck
 * of the model is plugged in, the layout line whether the model has no
 * stored layout or an unreadable one, and a third line, with a button
 * that asks for it, says a Stream Deck is attached without USB
 * permission); the ready profiles and the way back to the Notes profile,
 * each confirmed in an action sheet; the pages, one under the other, then
 * « Ajouter une page »; the sharing section; and the alert line, which
 * says why an edit was refused.
 *
 * Each page shows its number and name as a button that makes it the
 * focused page (aria-current), whose page actions (move, delete, name)
 * and key panel show under its header and its deck; the plugged decks
 * show the focused page. A page is drawn as the real deck: every key face
 * is the image the deck's own renderer draws (deckPreview, the faces of
 * keyFace with the player's state), so page keys read « 2/3 » or their
 * page's name as on the deck; where no canvas draws, the face shows as
 * text. The Neo adds its info strip between its two touch points
 * (previous on the left, next on the right, each glowing in the colour
 * the LED settings give it at rest); the Plus its LCD and four dials. Both
 * screens show the music playing, else a sample song, drawn by the
 * now-playing renderers, and follow the player's changes.
 *
 * « Aperçu » / « En direct » above the pages switches to the live view:
 * what the first plugged deck of the model shows now, read from the
 * record of the images the app last wrote there (deckMirror), each key
 * turned back from the deck's pre-rotation, its strip or LCD below, and
 * the page the controller says it shows; it follows each change the
 * record tells for that deck. A key nothing was written on since the app
 * opened is marked as unknown. The record holds what the gallery remote
 * writes too: the page is inside the app, the phone unlocked, and the
 * controller writes neutral faces on a locked phone. With no deck of the
 * model plugged in, « En direct » is disabled and says so, and the view
 * falls back to the preview when the deck goes, and stays there when a
 * deck comes back; nothing is edited live.
 *
 * Every change goes through deckLayoutEdit, so it is checked before it is
 * kept, and is saved at once: there is no draft. The page then calls
 * showPage, so the plugged decks of the model show the edited page as it
 * changes. Edits run one after the other, each from the layout the one
 * before left, so two quick taps never save a layout that lost the first.
 *
 * Nothing is editable before the stored layouts are read: until then
 * layoutFor answers the Notes profile, and an edit started from it would
 * replace the stored row. The page waits for ready() and shows only the
 * loading line, every control disabled, meanwhile.
 *
 * The permission line reads listAllUsbDevices rather than listDecks: a
 * deck without USB permission is never opened, so listDecks does not list
 * it. Both are read again on deckConnected, deckDisconnected and
 * permissionDenied, and after a permission request.
 *
 * The grid keeps every key at 48 px or more, and scrolls sideways (the
 * XL's 8 columns on a narrow phone) rather than shrinking them.
 *
 * A tap on a key focuses its page, selects it and opens its panel under
 * that page: its action, « Changer l'action », the icon (the action's
 * default, the album's cover for an album key, or one of ICON_IDS), the
 * label, the swap and the clear. An empty key opens the action sheet at once. Every
 * choice is closed: the actions of DECK_ACTIONS in the action sheet, a
 * page of the layout in the page sheet, an album of the library's index
 * in DeckAlbumPickerComponent, an icon of ICON_IDS; the label field is
 * bounded at MAX_LABEL. The editor therefore writes only what
 * validateLayout accepts, and the edit still goes through it. A choice
 * that opens a second sheet (an album, a page) runs once the first
 * sheet's popstate has landed, so the two never share a history entry,
 * and the focus comes back to the key. In swap mode, the next key tapped
 * on the same page changes places with the selected one; a key of another
 * page focuses that page and leaves the swap, as do Escape and « Annuler
 * l'échange ». An album key whose album the library no longer holds is
 * said in the panel and kept as it is: it plays again once the album is
 * back.
 *
 * « Partager la disposition », at the bottom, copies the layout shown as
 * the text encodeLayout writes, and pastes one. A pasted text is external
 * input: checkPaste runs it through parseLayoutText, the check a stored
 * row goes through (the size bound before any parsing, then the whole
 * layout), then adoptModel, which takes a layout of another model of the
 * same grid and refuses another grid. A refusal is said with its page and
 * key and changes nothing; an accepted layout replaces the model's whole
 * layout only once its confirmation sheet, which names the model it came
 * from, is accepted.
 */
export class OptionsStreamDeckKeysComponent extends EnhancedComponent {
    static template = xml`
    <div id="options-streamdeck-keys-component" class="deck-keys">
      <HeadingComponent title="t('streamdeck.keys.title')" breadcrumbs="breadcrumbs"/>
      <div class="deck-keys__body">
        <label class="deck-keys__field" for="deck-keys-model">
          <span class="deck-keys__field-label" t-esc="t('streamdeck.keys.model')"/>
          <select id="deck-keys-model" class="deck-keys__select" t-att-disabled="state.loading"
                  t-on-change="(ev) => this.chooseModel(ev.target.value)">
            <option t-foreach="modelOptions()" t-as="opt" t-key="opt.model" t-att-value="opt.model"
                    t-att-selected="opt.model === state.model" t-esc="opt.label"/>
          </select>
        </label>

        <div class="deck-keys__status">
          <p t-if="state.loading" role="status" t-esc="t('streamdeck.keys.loading')"/>
          <t t-else="">
            <p role="status" t-esc="deckLine()"/>
            <p t-if="layoutLine()" role="status" t-esc="layoutLine()"/>
            <t t-if="state.noPermission">
              <p role="status" t-esc="t('streamdeck.keys.status_no_permission')"/>
              <button type="button" class="deck-keys__action" t-att-disabled="state.asking"
                      t-on-click="() => this.askPermission()" t-esc="t('streamdeck.keys.ask_permission')"/>
            </t>
          </t>
        </div>

        <section class="deck-keys__section" aria-labelledby="deck-keys-profiles">
          <h2 id="deck-keys-profiles" class="deck-keys__heading" t-esc="t('streamdeck.keys.profiles')"/>
          <div class="deck-keys__profiles">
            <button t-foreach="profiles()" t-as="p" t-key="p.id" type="button" class="deck-keys__profile"
                    t-att-disabled="state.loading" t-on-click="() => this.askProfile(p.id)">
              <span class="deck-keys__profile-name" t-esc="p.label"/>
              <span class="deck-keys__hint" t-esc="p.hint"/>
            </button>
          </div>
          <button type="button" class="deck-keys__action" t-att-disabled="state.loading"
                  t-on-click="() => this.askReset()" t-esc="t('streamdeck.keys.reset')"/>
        </section>

        <section class="deck-keys__section" aria-labelledby="deck-keys-pages">
          <h2 id="deck-keys-pages" class="deck-keys__heading" t-esc="t('streamdeck.keys.pages')"/>
          <div t-if="!state.loading" class="deck-keys__views" role="group" t-att-aria-label="t('streamdeck.keys.view')">
            <button type="button" class="deck-keys__view" t-att-aria-pressed="liveShown() ? 'false' : 'true'"
                    t-on-click="() => this.setView('preview')" t-esc="t('streamdeck.keys.view_preview')"/>
            <button type="button" class="deck-keys__view" t-att-aria-pressed="liveShown() ? 'true' : 'false'"
                    t-att-disabled="!liveDeck()" t-on-click="() => this.setView('live')" t-esc="t('streamdeck.keys.view_live')"/>
          </div>
          <p t-if="!state.loading and !liveDeck()" class="deck-keys__hint" t-esc="liveUnavailable()"/>
          <section t-if="!state.loading and liveShown()" class="deck-keys__page deck-keys__live" aria-labelledby="deck-keys-live-title"
                   t-att-data-version="liveView().version">
            <h3 id="deck-keys-live-title" class="deck-keys__page-title" t-esc="liveView().title"/>
            <p class="deck-keys__hint" t-esc="t('streamdeck.keys.live_hint')"/>
            <div class="deck-keys__deck" t-att-class="'deck-keys__deck--' + state.model">
              <div class="deck-keys__grid-scroll">
                <div id="deck-keys-live-grid" class="deck-keys__grid" role="group" t-att-aria-label="liveView().gridLabel"
                     t-att-style="gridStyle()">
                  <span t-foreach="liveView().keys" t-as="lk" t-key="lk.index" class="deck-keys__key deck-keys__key--tile deck-keys__live-key"
                        t-att-class="{ 'deck-keys__live-key--unknown': lk.unknown }" role="img" t-att-aria-label="lk.aria" t-att-data-key="lk.index">
                    <img t-if="lk.src" class="deck-keys__tile" t-att-src="lk.src" t-att-style="liveView().keyStyle" alt=""/>
                  </span>
                </div>
              </div>
              <div t-if="screens().infoBar" class="deck-keys__neo">
                <span t-foreach="touchViews()" t-as="touch" t-key="touch.side" class="deck-keys__touch"
                      t-att-class="'deck-keys__touch--' + touch.side" role="img" t-att-aria-label="touch.label">
                  <span class="deck-keys__touch-dot deck-keys__touch-dot--dark" aria-hidden="true"/>
                  <span class="deck-keys__touch-label" aria-hidden="true" t-esc="touch.label"/>
                </span>
                <img t-if="liveView().screen" class="deck-keys__strip" t-att-src="liveView().screen" t-att-alt="t('streamdeck.keys.live_screen')"/>
              </div>
              <div t-if="screens().lcd" class="deck-keys__plus">
                <img t-if="liveView().screen" class="deck-keys__lcd" t-att-src="liveView().screen" t-att-alt="t('streamdeck.keys.live_screen')"/>
                <div class="deck-keys__dials" role="img" t-att-aria-label="t('streamdeck.keys.dials', { count: screens().dials })">
                  <span t-foreach="dials()" t-as="dial" t-key="dial" class="deck-keys__dial" aria-hidden="true"/>
                </div>
              </div>
            </div>
          </section>
          <p t-if="!state.loading and !liveShown()" class="deck-keys__hint" t-esc="t('streamdeck.keys.pages_hint')"/>
          <div t-if="!state.loading and !liveShown()" class="deck-keys__stack">
            <section t-foreach="pageViews()" t-as="pv" t-key="pv.index" class="deck-keys__page"
                     t-att-class="{ 'deck-keys__page--focused': pv.focused }" t-att-data-page="pv.index"
                     t-att-aria-labelledby="'deck-keys-page-' + pv.index">
              <h3 class="deck-keys__page-title">
                <button type="button" class="deck-keys__page-head" t-att-id="'deck-keys-page-' + pv.index"
                        t-att-aria-label="pv.aria" t-att-aria-current="pv.focused ? 'true' : 'false'"
                        t-on-click="() => this.selectPage(pv.index)">
                  <span class="deck-keys__page-number" t-esc="pv.number"/>
                  <span class="deck-keys__page-name" t-esc="pv.label"/>
                </button>
              </h3>
              <t t-if="pv.focused">
                <div class="deck-keys__page-actions">
                  <button type="button" class="deck-keys__action" t-att-disabled="pv.index === 0"
                          t-on-click="() => this.movePage(-1)" t-esc="t('streamdeck.keys.page_before')"/>
                  <button type="button" class="deck-keys__action" t-att-disabled="pv.index >= pageCount() - 1"
                          t-on-click="() => this.movePage(1)" t-esc="t('streamdeck.keys.page_after')"/>
                  <button type="button" class="deck-keys__action deck-keys__action--danger" t-att-disabled="pageCount() === 1"
                          t-on-click="() => this.askRemovePage()" t-esc="t('streamdeck.keys.page_remove')"/>
                </div>
                <label class="deck-keys__field" for="deck-keys-page-name">
                  <span class="deck-keys__field-label" t-esc="t('streamdeck.keys.page_name')"/>
                  <input id="deck-keys-page-name" class="deck-keys__name" type="text" t-att-maxlength="maxPageName"
                         t-att-value="pageName()" t-on-change="(ev) => this.renamePage(ev.target.value)"/>
                </label>
              </t>
              <div class="deck-keys__deck" t-att-class="'deck-keys__deck--' + state.model">
                <div class="deck-keys__grid-scroll">
                  <div class="deck-keys__grid" role="group" t-att-id="'deck-keys-grid-' + pv.index"
                       t-att-aria-label="pv.gridLabel" t-att-style="gridStyle()">
                    <button t-foreach="pv.keys" t-as="view" t-key="view.index" type="button" class="deck-keys__key"
                            t-att-class="{ 'deck-keys__key--blank': view.face.blank, 'deck-keys__key--playing': view.face.mark === 'playing', 'deck-keys__key--selected': view.selected, 'deck-keys__key--tile': view.tile }"
                            t-att-aria-label="view.aria" t-att-style="view.style" t-att-data-page="pv.index" t-att-data-key="view.index"
                            t-on-click="() => this.tapKey(pv.index, view.index)">
                      <img t-if="view.tile" class="deck-keys__tile" t-att-src="view.tile" alt=""/>
                      <t t-else="">
                        <img t-if="view.face.cover" class="deck-keys__cover" t-att-src="view.face.cover" alt=""/>
                        <span t-elif="view.face.icon" class="deck-keys__glyph" aria-hidden="true" t-esc="view.face.icon"/>
                        <span t-if="view.face.label" class="deck-keys__label" aria-hidden="true" t-esc="view.face.label"/>
                      </t>
                      <span t-if="view.face.missing" class="deck-keys__badge" aria-hidden="true">?</span>
                    </button>
                  </div>
                </div>
                <div t-if="screens().infoBar" class="deck-keys__neo">
                  <span t-foreach="touchViews()" t-as="touch" t-key="touch.side" class="deck-keys__touch"
                        t-att-class="'deck-keys__touch--' + touch.side" role="img" t-att-aria-label="touch.aria">
                    <span class="deck-keys__touch-dot" t-att-class="{ 'deck-keys__touch-dot--dark': !touch.glow }"
                          t-att-style="touch.style" aria-hidden="true"/>
                    <span class="deck-keys__touch-label" aria-hidden="true" t-esc="touch.label"/>
                  </span>
                  <img t-if="screenSrc()" class="deck-keys__strip" t-att-src="screenSrc()" t-att-alt="screenAlt()"/>
                </div>
                <div t-if="screens().lcd" class="deck-keys__plus">
                  <img t-if="screenSrc()" class="deck-keys__lcd" t-att-src="screenSrc()" t-att-alt="screenAlt()"/>
                  <div class="deck-keys__dials" role="img" t-att-aria-label="t('streamdeck.keys.dials', { count: screens().dials })">
                    <span t-foreach="dials()" t-as="dial" t-key="dial" class="deck-keys__dial" aria-hidden="true"/>
                  </div>
                </div>
              </div>
              <t t-if="pv.focused">
                <p class="deck-keys__swap" role="status">
                  <t t-if="state.swapFrom !== null" t-esc="t('streamdeck.keys.swap_status', { key: state.swapFrom + 1 })"/>
                </p>
                <button t-if="state.swapFrom !== null" type="button" class="deck-keys__action"
                        t-on-click="() => this.cancelSwap()" t-esc="t('streamdeck.keys.swap_cancel')"/>
                <section t-if="state.selected !== null" class="deck-keys__section deck-keys__panel"
                         aria-labelledby="deck-keys-panel-title">
                  <h2 id="deck-keys-panel-title" class="deck-keys__heading" aria-live="polite" t-esc="panelTitle()"/>
                  <p class="deck-keys__panel-line" t-esc="t('streamdeck.keys.action_current', { name: actionName(selectedKey()) })"/>
                  <p t-if="albumText()" class="deck-keys__panel-line deck-keys__panel-line--warn" t-esc="albumText()"/>
                  <button type="button" class="deck-keys__action" t-on-click="() => this.openActionSheet()"
                          t-esc="t('streamdeck.keys.change_action')"/>
                  <t t-if="selectedKey()">
                    <fieldset class="deck-keys__icons">
                      <legend class="deck-keys__field-label" t-esc="t('streamdeck.keys.icon')"/>
                      <label t-foreach="iconChoices()" t-as="choice" t-key="choice.value" class="deck-keys__icon-choice">
                        <input type="radio" class="deck-keys__icon-input" name="deck-keys-icon" t-att-value="choice.value"
                               t-att-checked="choice.checked" t-on-change="() => this.chooseIcon(choice.icon)"/>
                        <span class="deck-keys__icon-box">
                          <span t-if="choice.glyph" class="deck-keys__icon-glyph" aria-hidden="true" t-esc="choice.glyph"/>
                          <span t-att-class="choice.glyph ? 'sr-only' : 'deck-keys__icon-name'" t-esc="choice.name"/>
                        </span>
                      </label>
                    </fieldset>
                    <label class="deck-keys__field" for="deck-keys-label">
                      <span class="deck-keys__field-label" t-esc="t('streamdeck.keys.label')"/>
                      <input id="deck-keys-label" class="deck-keys__name" type="text" t-att-maxlength="maxLabel"
                             t-att-value="labelValue()" t-att-placeholder="labelPlaceholder()" aria-describedby="deck-keys-label-hint"
                             t-on-change="(ev) => this.setLabel(ev.target.value)"/>
                      <span id="deck-keys-label-hint" class="deck-keys__hint" t-esc="t('streamdeck.keys.label_hint', { max: maxLabel })"/>
                    </label>
                    <div class="deck-keys__page-actions">
                      <button type="button" class="deck-keys__action" t-att-disabled="state.swapFrom !== null"
                              t-on-click="() => this.startSwap()" t-esc="t('streamdeck.keys.swap')"/>
                      <button type="button" class="deck-keys__action deck-keys__action--danger"
                              t-on-click="() => this.clearKey()" t-esc="t('streamdeck.keys.clear')"/>
                    </div>
                  </t>
                </section>
              </t>
            </section>
          </div>
          <t t-if="!liveShown()">
            <button type="button" class="deck-keys__action" t-att-disabled="state.loading or atMaxPages()"
                    t-on-click="() => this.addPage()" t-esc="t('streamdeck.keys.page_add')"/>
            <p t-if="!state.loading and atMaxPages()" class="deck-keys__hint" t-esc="t('streamdeck.keys.page_max', { max: maxPages })"/>
          </t>
        </section>

        <section class="deck-keys__section deck-keys__io" aria-labelledby="deck-keys-io">
          <h2 id="deck-keys-io" class="deck-keys__heading" t-esc="t('streamdeck.keys.io')"/>
          <div class="deck-keys__page-actions">
            <button type="button" class="deck-keys__action" t-att-disabled="state.loading"
                    t-on-click="() => this.copyLayout()" t-esc="t('streamdeck.keys.copy')"/>
            <button type="button" class="deck-keys__action" t-att-disabled="state.loading"
                    t-att-aria-expanded="state.pasting ? 'true' : 'false'"
                    t-on-click="() => this.openPaste()" t-esc="t('streamdeck.keys.paste')"/>
          </div>
          <div t-if="!state.loading and state.pasting" class="deck-keys__field">
            <label class="deck-keys__field-label" for="deck-keys-paste-text" t-esc="t('streamdeck.keys.paste_field')"/>
            <textarea id="deck-keys-paste-text" class="deck-keys__paste" rows="6" spellcheck="false"
                      autocapitalize="off" autocomplete="off" t-model="state.pasteText"/>
            <button type="button" class="deck-keys__action" t-att-disabled="!state.pasteText.trim()"
                    t-on-click="() => this.checkPaste(state.pasteText)" t-esc="t('streamdeck.keys.paste_check')"/>
          </div>
        </section>

        <p class="deck-keys__saved" role="status" t-esc="state.status"/>
        <p class="deck-keys__error" role="alert" t-esc="state.error"/>
      </div>
      <ActionSheetComponent t-if="state.sheet" t-key="state.sheet" title="sheetView().title" text="sheetView().text"
                            groups="sheetView().groups" onChoose.bind="onSheetChoose" onClose.bind="onSheetClose"/>
      <DeckAlbumPickerComponent t-if="state.picker" title="t('streamdeck.keys.album_title')"
                                onChoose.bind="onAlbumChoose" onClose.bind="onAlbumClose"/>
    </div>
  `;

    static components = { HeadingComponent, ActionSheetComponent, DeckAlbumPickerComponent };

    declare state: KeysState;

    readonly maxPages = MAX_PAGES;
    readonly maxPageName = MAX_PAGE_NAME;
    readonly maxLabel = MAX_LABEL;

    private listeners: PluginListenerHandle[] = [];
    private unmounted = false;
    /** The edit running now; the next one starts when it ends. */
    private queue: Promise<void> = Promise.resolve();
    /** The row chosen in the action or page sheet, run once the sheet has closed. */
    private chosen: { sheet: SheetId; id: string } | null = null;
    /** The album chosen in the picker, set on the key once the picker has closed. */
    private pickedAlbum: DeckAlbumRef | null = null;
    /** The pasted layout the paste sheet asks to confirm, adopted for the model shown, and its own model. */
    private pendingPaste: { layout: DeckLayout; from: DeckModel } | null = null;
    /** The faces drawn by the deck's renderer. */
    private readonly tiles = new TileCache();
    /** Album covers for the tiles, by URL: the image once loaded, null when it failed, undefined while it loads. */
    private readonly covers = new Map<string, HTMLImageElement | null | undefined>();
    /** The Neo LED settings the touch points glow by, read at mount and on STREAMDECK_NEO_LEDS. */
    private neoLeds: NeoLedSettings = storedNeoLedSettings();
    private playerUnsubscribe?: () => void;
    private mirrorUnsubscribe?: () => void;
    /**
     * The screen image last drawn, under the model and the view it shows.
     * Changed in place, never replaced: a template calls screenSrc on a
     * loop's scope, which inherits from the component, so a field set
     * there would stay on that scope.
     */
    private readonly screen: { key: string; src: string | null } = { key: "", src: null };
    private onNeoLeds = (e: Event) => {
        const settings = (e as CustomEvent<{ settings?: NeoLedSettings } | undefined>).detail?.settings;
        if (!settings) return;
        this.neoLeds = settings;
        this.redraw();
    };
    private onKey = (ev: KeyboardEvent) => {
        if (ev.key === "Escape" && this.state.swapFrom !== null && !this.state.sheet && !this.state.picker) this.cancelSwap();
    };

    setup(): void {
        this.state = useState<KeysState>({
            loading: true,
            model: "mk2",
            layout: null,
            pageIndex: 0,
            plugged: noDecks(),
            noPermission: false,
            asking: false,
            status: "",
            error: "",
            sheet: null,
            pendingProfile: null,
            selected: null,
            swapFrom: null,
            picker: false,
            library: null,
            pasting: false,
            pasteText: "",
            drawn: 0,
            decks: [],
            view: "preview",
            mirrored: 0,
        });
        onMounted(() => {
            document.addEventListener("keydown", this.onKey);
            this.env.eventBus?.addEventListener?.(Events.STREAMDECK_NEO_LEDS, this.onNeoLeds);
            this.playerUnsubscribe = this.player?.subscribe(() => this.redraw());
            // Only the live view reads the record: in the preview, a write on the deck draws nothing again.
            this.mirrorUnsubscribe = this.mirror?.subscribe((deckId) => {
                if (!this.unmounted && this.liveShown() && deckId === this.liveDeck()?.deckId) this.state.mirrored++;
            });
            void this.wireListeners();
            void this.start();
        });
        onWillUnmount(() => {
            this.unmounted = true;
            document.removeEventListener("keydown", this.onKey);
            this.env.eventBus?.removeEventListener?.(Events.STREAMDECK_NEO_LEDS, this.onNeoLeds);
            this.playerUnsubscribe?.();
            this.playerUnsubscribe = undefined;
            this.mirrorUnsubscribe?.();
            this.mirrorUnsubscribe = undefined;
            for (const h of this.listeners) void h.remove().catch(() => {});
            this.listeners = [];
        });
    }

    private get layouts(): EditorLayouts {
        return this.env.deckLayouts;
    }

    private get decks(): EditorDecks | undefined {
        return this.env.streamDeckController;
    }

    private get library(): EditorLibrary | undefined {
        return this.env.mediaLibraryStore;
    }

    private get player(): EditorPlayer | undefined {
        return this.env.mediaPlayer;
    }

    private get mirror(): EditorMirror | undefined {
        return this.env.deckMirror;
    }

    /** The previews draw again: a cover loaded, the music or the LED settings changed. */
    private redraw(): void {
        if (!this.unmounted) this.state.drawn++;
    }

    get breadcrumbs(): Array<{ label: string; url: string }> {
        return [
            { label: this.t("options.title"), url: "/options" },
            { label: this.t("options.streamdeck"), url: "/options#streamdeck" },
        ];
    }

    /** Reads the decks, the USB devices and the stored layouts, then opens the first model to show. */
    private async start(): Promise<void> {
        const [decks] = await Promise.all([this.listDecks(), this.readUsb(), this.layouts.ready()]);
        if (this.unmounted) return;
        this.state.plugged = this.countPlugged(decks);
        this.state.decks = decks;
        const firstPlugged = decks.map((d) => d.model).find((m) => isDeckModel(m));
        const model = firstPlugged ?? EDITOR_MODEL_ORDER.find((m) => this.layouts.stored(m)) ?? "mk2";
        this.state.model = model;
        this.state.layout = this.layouts.layoutFor(model);
        this.state.pageIndex = 0;
        this.state.loading = false;
        void this.readLibrary();
    }

    private async wireListeners(): Promise<void> {
        const reread = () => void this.readDevices();
        await this.keep(() => StreamDeckPlugin.addListener("deckConnected", reread));
        await this.keep(() => StreamDeckPlugin.addListener("deckDisconnected", reread));
        await this.keep(() => StreamDeckPlugin.addListener("permissionDenied", reread));
    }

    /** Keeps the handle add gives for removal on unmount, or removes it at once when the page is gone. */
    private async keep(add: () => Promise<PluginListenerHandle>): Promise<void> {
        try {
            const handle = await add();
            if (this.unmounted) void handle.remove().catch(() => {});
            else this.listeners.push(handle);
        } catch {
            // No plugin off Android: the lines keep what the first read gave.
        }
    }

    private async listDecks(): Promise<DeckInfo[]> {
        try {
            return (await StreamDeckPlugin.listDecks()).decks;
        } catch {
            return [];
        }
    }

    private countPlugged(decks: readonly DeckInfo[]): Record<DeckModel, number> {
        const out = noDecks();
        for (const d of decks) if (isDeckModel(d.model)) out[d.model]++;
        return out;
    }

    private async readUsb(): Promise<void> {
        try {
            const { devices } = await StreamDeckPlugin.listAllUsbDevices();
            if (!this.unmounted) this.state.noPermission = devices.some((d) => d.knownStreamDeck && !d.hasPermission);
        } catch {
            if (!this.unmounted) this.state.noPermission = false;
        }
    }

    /** The plugged decks and the USB permission line, read again. */
    private async readDevices(): Promise<void> {
        const [decks] = await Promise.all([this.listDecks(), this.readUsb()]);
        if (this.unmounted) return;
        this.state.plugged = this.countPlugged(decks);
        this.state.decks = decks;
        this.keepView();
    }

    /**
     * With no deck of the model shown plugged in, the view goes back to the
     * preview: a deck plugged in again, or restarted, leaves it there, and
     * « En direct » stays a choice made again.
     */
    private keepView(): void {
        if (this.state.view === "live" && this.liveDeck() === null) this.state.view = "preview";
    }

    /** The library the album keys resolve against; a failed read leaves them « unknown ». */
    private async readLibrary(): Promise<void> {
        const lib = this.library;
        if (!lib) return;
        try {
            const [roots, albums] = await Promise.all([lib.listRoots(), lib.listAlbums()]);
            if (!this.unmounted) this.state.library = { roots, albums };
        } catch {
            if (!this.unmounted) this.state.library = null;
        }
    }

    /** Asks Android for the USB permission of the attached decks, then reads the devices again. */
    async askPermission(): Promise<void> {
        if (this.state.asking) return;
        this.state.asking = true;
        this.state.error = "";
        try {
            await StreamDeckPlugin.requestPermission();
        } catch {
            this.state.error = this.t("streamdeck.keys.permission_failed");
        }
        await this.readDevices();
        if (!this.unmounted) this.state.asking = false;
    }

    modelOptions(): Array<{ model: DeckModel; label: string }> {
        const plugged = EDITOR_MODEL_ORDER.filter((m) => this.state.plugged[m] > 0);
        const rest = EDITOR_MODEL_ORDER.filter((m) => this.state.plugged[m] === 0);
        return [
            ...plugged.map((model) => ({ model, label: this.t("streamdeck.keys.model_plugged", { name: DECK_MODEL_NAMES[model] }) })),
            ...rest.map((model) => ({ model, label: DECK_MODEL_NAMES[model] })),
        ];
    }

    chooseModel(value: string): void {
        if (this.state.loading || !isDeckModel(value)) return;
        this.state.model = value;
        this.state.layout = this.layouts.layoutFor(value);
        this.state.pageIndex = 0;
        this.keepView();
        this.unselect();
        this.pendingPaste = null;
        this.state.status = "";
        this.state.error = "";
    }

    deckLine(): string {
        const model = this.state.model;
        return this.state.plugged[model] > 0
            ? this.t("streamdeck.keys.status_plugged")
            : this.t("streamdeck.keys.status_unplugged", { name: DECK_MODEL_NAMES[model] });
    }

    /** Says the model has no stored layout, or an unreadable one; "" for a stored layout. */
    layoutLine(): string {
        const model = this.state.model;
        if (this.layouts.invalid(model) !== null) return this.t("streamdeck.keys.status_invalid");
        if (!this.layouts.stored(model)) return this.t("streamdeck.keys.status_default");
        return "";
    }

    profiles(): Array<{ id: ProfileId; label: string; hint: string }> {
        return PROFILE_IDS.map((id) => ({ id, label: this.profileName(id), hint: this.profileHint(id) }));
    }

    private profileName(id: ProfileId): string {
        switch (id) {
            case "notes": return this.t("streamdeck.keys.profile.notes");
            case "music": return this.t("streamdeck.keys.profile.music");
            case "mixed": return this.t("streamdeck.keys.profile.mixed");
        }
    }

    private profileHint(id: ProfileId): string {
        switch (id) {
            case "notes": return this.t("streamdeck.keys.profile_hint.notes");
            case "music": return this.t("streamdeck.keys.profile_hint.music");
            case "mixed": return this.t("streamdeck.keys.profile_hint.mixed");
        }
    }

    askProfile(id: ProfileId): void {
        if (this.state.loading) return;
        this.state.pendingProfile = id;
        this.state.sheet = "profile";
    }

    askReset(): void {
        if (this.state.loading) return;
        this.state.sheet = "reset";
    }

    askRemovePage(): void {
        if (this.state.loading || this.pageCount() === 1) return;
        this.state.sheet = "removePage";
    }

    sheetView(): SheetView {
        const name = DECK_MODEL_NAMES[this.state.model];
        switch (this.state.sheet) {
            case "profile": {
                const profile = this.profileName(this.state.pendingProfile ?? "notes");
                return {
                    title: this.t("streamdeck.keys.apply_title", { profile }),
                    text: this.t("streamdeck.keys.apply_text", { name }),
                    groups: [{ title: null, actions: [{ id: "apply", label: this.t("streamdeck.keys.apply"), icon: "", primary: true }] }],
                };
            }
            case "reset":
                return {
                    title: this.t("streamdeck.keys.reset_title", { name }),
                    text: "",
                    groups: [{ title: null, actions: [{ id: "reset", label: this.t("streamdeck.keys.reset_apply"), icon: "🗑️", danger: true }] }],
                };
            case "action":
                return this.actionSheetView();
            case "pageGo":
                return this.pageGoSheetView();
            case "paste": {
                const pending = this.pendingPaste;
                return {
                    title: this.t("streamdeck.keys.paste_title", { name }),
                    text: this.t("streamdeck.keys.paste_text", {
                        pages: pending?.layout.pages.length ?? 0,
                        from: DECK_MODEL_NAMES[pending?.from ?? this.state.model],
                    }),
                    groups: [{ title: null, actions: [{ id: "paste", label: this.t("streamdeck.keys.paste_apply"), icon: "📋" }] }],
                };
            }
            default:
                return {
                    title: this.t("streamdeck.keys.page_remove_title", { page: this.state.pageIndex + 1 }),
                    text: this.t("streamdeck.keys.page_remove_text"),
                    groups: [{ title: null, actions: [{ id: "remove", label: this.t("streamdeck.keys.page_remove"), icon: "🗑️", danger: true }] }],
                };
        }
    }

    /**
     * The row chosen in the open sheet, inside the tap. A confirmation
     * runs at once, before the sheet closes. A key's action or page is
     * kept and runs in onSheetClose, once the sheet's popstate has landed,
     * so the sheet or the picker it may open never shares its history
     * entry.
     */
    onSheetChoose(id: string): void {
        const sheet = this.state.sheet;
        if (sheet === "action" || sheet === "pageGo") {
            this.chosen = { sheet, id };
            return;
        }
        if (id === "apply") void this.applyProfile();
        else if (id === "reset") void this.reset();
        else if (id === "remove") void this.removePage();
        else if (id === "paste") void this.confirmPaste();
    }

    /** The sheet's popstate landed: the sheet goes, then the action or page chosen in it runs. */
    onSheetClose(): void {
        const chosen = this.chosen;
        this.chosen = null;
        this.state.sheet = null;
        this.state.pendingProfile = null;
        this.pendingPaste = null;
        if (!chosen || this.unmounted) return;
        if (chosen.sheet === "action") this.chooseAction(chosen.id);
        else this.choosePage(chosen.id);
    }

    /**
     * Runs step after the edit before it ends. The model is read when the
     * tap comes: a step whose model is no longer the one shown does
     * nothing.
     */
    private enqueue(step: (model: DeckModel) => Promise<void>): Promise<void> {
        const model = this.state.model;
        const run = async () => {
            if (this.unmounted || this.state.loading || this.state.model !== model) return;
            await step(model);
        };
        this.queue = this.queue.then(run, run);
        return this.queue;
    }

    /**
     * Applies edit to the layout shown, after the edits queued before it:
     * see commit.
     */
    private edit(edit: (layout: DeckLayout) => EditResult, pageAfter?: (layout: DeckLayout) => number): Promise<void> {
        return this.enqueue(async (model) => {
            await this.commit(edit(this.state.layout ?? this.layouts.layoutFor(model)), pageAfter);
        });
    }

    /**
     * Applies edit, a change of keys on page p, after the edits queued
     * before it. It does nothing when the page shown is no longer p: its
     * key indexes would name the keys of another page.
     */
    private editKeys(p: number, edit: (layout: DeckLayout) => EditResult): Promise<void> {
        return this.enqueue(async (model) => {
            if (this.state.pageIndex !== p) return;
            await this.commit(edit(this.state.layout ?? this.layouts.layoutFor(model)));
        });
    }

    /**
     * Keeps result: a refusal is said in the alert line and changes
     * nothing; an accepted layout is saved, shown, and painted on the
     * plugged decks of its model at page pageAfter (the page shown when
     * absent), clamped to its pages. Resolves true once the layout is
     * kept.
     */
    private async commit(result: EditResult, pageAfter?: (layout: DeckLayout) => number): Promise<boolean> {
        if (!result.ok) {
            this.refused(result);
            return false;
        }
        try {
            await this.layouts.save(result.layout);
        } catch (e) {
            if (e instanceof LayoutRefused) this.refused(e.check);
            else {
                this.state.status = "";
                this.state.error = this.t("streamdeck.keys.save_failed");
            }
            return false;
        }
        const count = result.layout.pages.length;
        const page = pageAfter ? pageAfter(result.layout) : this.state.pageIndex;
        this.shown(result.layout, Math.min(Math.max(0, page), count - 1));
        return true;
    }

    private refused(r: Refusal): void {
        this.state.status = "";
        this.state.error = this.errorText(r);
    }

    /**
     * layout becomes the one shown, at page, and the plugged decks of its
     * model show that page. The key panel stays open only on a change of
     * keys; a change of pages closes it.
     */
    private shown(layout: DeckLayout, page: number): void {
        if (page !== this.state.pageIndex) this.unselect();
        this.state.layout = layout;
        this.state.pageIndex = page;
        this.state.error = "";
        this.state.status = this.t("streamdeck.keys.saved");
        this.decks?.showPage(layout.model, page);
    }

    /** Applies the profile the sheet confirmed, its album slots taken from the library in its order. */
    applyProfile(): Promise<void> {
        const id = this.state.pendingProfile;
        if (id === null) return Promise.resolve();
        return this.enqueue(async (model) => {
            let albums: MediaAlbum[] = [];
            try {
                albums = (await this.library?.listAlbums()) ?? [];
            } catch {
                // An unreadable library leaves the album slots empty.
            }
            this.unselect();
            await this.commit(applyProfile(id, model, albums), () => 0);
        });
    }

    /** Erases the model's stored row, readable or not: the model goes back to the Notes profile. */
    reset(): Promise<void> {
        return this.enqueue(async (model) => {
            try {
                await this.layouts.reset(model);
            } catch {
                this.state.status = "";
                this.state.error = this.t("streamdeck.keys.save_failed");
                return;
            }
            this.unselect();
            this.shown(this.layouts.layoutFor(model), 0);
        });
    }

    pageCount(): number {
        return this.state.layout?.pages.length ?? 1;
    }

    atMaxPages(): boolean {
        return this.pageCount() >= MAX_PAGES;
    }

    /** Each page's index and the name it shows: its own, else « Page n ». */
    pageEntries(): Array<{ index: number; label: string }> {
        const pages = this.state.layout?.pages ?? [];
        return pages.map((page, index) => ({ index, label: page.name ?? this.t("streamdeck.keys.page_tab", { page: index + 1 }) }));
    }

    pageName(): string {
        return this.state.layout?.pages[this.state.pageIndex]?.name ?? "";
    }

    /** Page i becomes the page the page actions and the key panel apply to, and the plugged decks show it. */
    selectPage(i: number): void {
        if (this.state.loading || !this.state.layout || i < 0 || i >= this.state.layout.pages.length) return;
        if (i !== this.state.pageIndex) this.unselect();
        this.state.pageIndex = i;
        this.decks?.showPage(this.state.model, i);
    }

    addPage(): Promise<void> {
        if (this.state.loading) return Promise.resolve();
        return this.edit(addPage, (l) => l.pages.length - 1);
    }

    movePage(delta: number): Promise<void> {
        if (this.state.loading) return Promise.resolve();
        const from = this.state.pageIndex;
        const to = from + delta;
        if (to < 0 || to >= this.pageCount()) return Promise.resolve();
        this.unselect();
        return this.edit((l) => movePage(l, from, to), () => to);
    }

    removePage(): Promise<void> {
        if (this.state.loading) return Promise.resolve();
        const p = this.state.pageIndex;
        this.unselect();
        return this.edit((l) => removePage(l, p), (l) => Math.min(p, l.pages.length - 1));
    }

    renamePage(name: string): Promise<void> {
        if (this.state.loading) return Promise.resolve();
        const p = this.state.pageIndex;
        if (name.trim() === (this.state.layout?.pages[p]?.name ?? "")) return Promise.resolve();
        return this.edit((l) => renamePage(l, p, name));
    }

    // ── Sharing a layout ────────────────────────────────────────────────────

    /** Copies the layout shown as the text encodeLayout writes, the one a paste reads back. */
    async copyLayout(): Promise<void> {
        if (this.state.loading) return;
        const layout = this.state.layout ?? this.layouts.layoutFor(this.state.model);
        const result = await copyText(encodeLayout(layout));
        if (this.unmounted) return;
        if (result === "copied") {
            this.state.error = "";
            this.state.status = this.t("streamdeck.keys.copied");
        } else {
            this.state.status = "";
            this.state.error = this.t("streamdeck.keys.copy_failed");
        }
    }

    /** Opens the paste field, or closes it when it is open. */
    openPaste(): void {
        if (this.state.loading) return;
        this.state.pasting = !this.state.pasting;
    }

    /**
     * Checks text as a layout for the model shown, and opens the
     * confirmation sheet when it passes. parseLayoutText refuses a text
     * over MAX_LAYOUT_BYTES before parsing it, then checks the whole
     * layout; adoptModel takes a layout of a model of the same grid. A
     * refusal goes to the alert line with its page and key, and a layout
     * of another grid names both models. Nothing is saved here.
     */
    checkPaste(text: string): void {
        if (this.state.loading) return;
        this.pendingPaste = null;
        const parsed = parseLayoutText(text);
        if (!parsed.ok) {
            this.refused(parsed);
            return;
        }
        const model = this.state.model;
        const from = parsed.layout.model;
        const adopted = adoptModel(parsed.layout, model);
        if (!adopted.ok) {
            if (from !== model && adopted.error === "key_count") {
                this.state.status = "";
                this.state.error = this.t("streamdeck.keys.paste_grid", { from: DECK_MODEL_NAMES[from], name: DECK_MODEL_NAMES[model] });
            } else {
                this.refused(adopted);
            }
            return;
        }
        this.state.error = "";
        this.pendingPaste = { layout: adopted.layout, from };
        this.state.sheet = "paste";
    }

    /**
     * Saves the pasted layout the sheet confirmed, whole, as the layout of
     * its model, and shows its first page on the plugged decks. The paste
     * field closes once it is kept.
     */
    confirmPaste(): Promise<void> {
        const pending = this.pendingPaste;
        this.pendingPaste = null;
        if (pending === null) return Promise.resolve();
        return this.enqueue(async (model) => {
            if (pending.layout.model !== model) return;
            this.unselect();
            if (!(await this.commit({ ok: true, layout: pending.layout }, () => 0))) return;
            this.state.status = this.t("streamdeck.keys.pasted");
            this.state.pasting = false;
            this.state.pasteText = "";
        });
    }

    // ── The keys ────────────────────────────────────────────────────────────

    private unselect(): void {
        this.state.selected = null;
        this.state.swapFrom = null;
    }

    /**
     * A tap on key i. In swap mode it swaps the key the swap started from
     * with i (a tap on that same key cancels), and i becomes the key
     * selected. Otherwise i is selected and its panel opens; an empty key
     * opens the action sheet at once, since an action is all it can take.
     */
    tapKey(page: number, i: number): void {
        if (this.state.loading || !this.state.layout) return;
        if (page !== this.state.pageIndex) this.selectPage(page);
        if (page !== this.state.pageIndex) return;
        const from = this.state.swapFrom;
        if (from !== null) {
            this.state.swapFrom = null;
            if (from === i) return;
            this.state.selected = i;
            const p = this.state.pageIndex;
            void this.editKeys(p, (l) => swapKeys(l, p, from, i));
            return;
        }
        this.state.selected = i;
        if (this.keyAt(i) === null) this.openActionSheet();
    }

    openActionSheet(): void {
        if (this.state.loading || this.state.selected === null) return;
        this.state.sheet = "action";
    }

    selectedKey(): DeckKey | null {
        return this.state.selected === null ? null : this.keyAt(this.state.selected);
    }

    /**
     * Gives the selected key the action id chosen in the action sheet:
     * « none » empties it, an album opens the album picker, « page_go »
     * the sheet of the other pages; any other action is set at once.
     */
    chooseAction(id: string): void {
        if (this.state.selected === null) return;
        if (id === "none") void this.editSelected(null);
        else if (id === "media_album") this.state.picker = true;
        else if (id === "page_go") this.state.sheet = "pageGo";
        else if (isSimpleAction(id)) void this.editSelected({ action: id });
    }

    /** The page chosen in the page_go sheet, as « page:<index> ». */
    private choosePage(id: string): void {
        if (!id.startsWith(PAGE_CHOICE)) return;
        const page = Number(id.slice(PAGE_CHOICE.length));
        if (Number.isInteger(page)) void this.editSelected({ action: "page_go", page });
    }

    /** Inside the picker's tap: the album is kept, and set once the picker has closed. */
    onAlbumChoose(ref: DeckAlbumRef): void {
        this.pickedAlbum = ref;
    }

    /** The picker's popstate landed: the picker goes, then its album goes on the key. */
    onAlbumClose(): void {
        const album = this.pickedAlbum;
        this.pickedAlbum = null;
        this.state.picker = false;
        if (album && !this.unmounted) void this.editSelected({ action: "media_album", album });
    }

    /** Sets what the selected key does: see setAction, which keeps the look of a key that already did it. */
    private editSelected(key: DeckKey | null): Promise<void> {
        const k = this.state.selected;
        if (k === null) return Promise.resolve();
        const p = this.state.pageIndex;
        return this.editKeys(p, (l) => setAction(l, p, k, key));
    }

    /** The icon of the selected key; null gives back the action's default (the cover for an album). */
    chooseIcon(icon: DeckIconId | null): Promise<void> {
        const k = this.state.selected;
        if (k === null) return Promise.resolve();
        const p = this.state.pageIndex;
        return this.editKeys(p, (l) => setKeyLook(l, p, k, { icon }));
    }

    /** The label of the selected key, trimmed; a blank one gives back the action's label. */
    setLabel(text: string): Promise<void> {
        const k = this.state.selected;
        const key = this.selectedKey();
        if (k === null || key === null || text.trim() === (key.label ?? "")) return Promise.resolve();
        const p = this.state.pageIndex;
        return this.editKeys(p, (l) => setKeyLook(l, p, k, { label: text }));
    }

    startSwap(): void {
        if (this.state.selected !== null) this.state.swapFrom = this.state.selected;
    }

    cancelSwap(): void {
        this.state.swapFrom = null;
    }

    /** Empties the selected key; the key that is a page's last way out is refused, and said. */
    clearKey(): Promise<void> {
        return this.editSelected(null);
    }

    panelTitle(): string {
        const k = this.state.selected ?? 0;
        const cols = DECK_GRIDS[this.state.model].cols;
        return this.t("streamdeck.keys.key_panel_title", { key: k + 1, row: Math.floor(k / cols) + 1, col: (k % cols) + 1 });
    }

    /** Why the selected album key plays nothing, "" when its album is found or the key is not an album. */
    albumText(): string {
        const key = this.selectedKey();
        if (key?.action !== "media_album") return "";
        const state = this.albumState(key.album);
        if (state.kind === "missing") return this.t("streamdeck.keys.album_missing_text");
        if (state.kind === "ambiguous") return this.t("streamdeck.keys.album_ambiguous_text");
        return "";
    }

    /** The default choice (the cover for an album), then the 24 icons; the key's own icon is checked. */
    iconChoices(): IconChoice[] {
        const key = this.selectedKey();
        const defaultName = key?.action === "media_album"
            ? this.t("streamdeck.keys.icon_cover")
            : this.t("streamdeck.keys.icon_default");
        return [
            { value: "default", icon: null, glyph: "", name: defaultName, checked: key?.icon === undefined },
            ...ICON_IDS.map((id) => ({ value: id, icon: id, glyph: ICON_GLYPHS[id], name: this.iconName(id), checked: key?.icon === id })),
        ];
    }

    labelValue(): string {
        return this.selectedKey()?.label ?? "";
    }

    /** The label the selected key shows without one of its own, as the deck draws it. */
    labelPlaceholder(): string {
        const key = this.selectedKey();
        if (key === null || this.state.selected === null) return "";
        const bare: DeckKey = { ...key };
        delete bare.label;
        return this.faceFor(bare).label;
    }

    private actionLabel(id: DeckActionId): string {
        switch (id) {
            case "note_new": return this.t("streamdeck.keys.action.note_new");
            case "note_add_video": return this.t("streamdeck.keys.action.note_add_video");
            case "note_add_audio": return this.t("streamdeck.keys.action.note_add_audio");
            case "note_add_location": return this.t("streamdeck.keys.action.note_add_location");
            case "open_gallery": return this.t("streamdeck.keys.action.open_gallery");
            case "open_media": return this.t("streamdeck.keys.action.open_media");
            case "media_toggle": return this.t("streamdeck.keys.action.media_toggle");
            case "media_next": return this.t("streamdeck.keys.action.media_next");
            case "media_previous": return this.t("streamdeck.keys.action.media_previous");
            case "media_volume_down": return this.t("streamdeck.keys.action.media_volume_down");
            case "media_volume_up": return this.t("streamdeck.keys.action.media_volume_up");
            case "media_shuffle": return this.t("streamdeck.keys.action.media_shuffle");
            case "media_repeat": return this.t("streamdeck.keys.action.media_repeat");
            case "media_album": return this.t("streamdeck.keys.action.media_album");
            case "page_next": return this.t("streamdeck.keys.action.page_next");
            case "page_previous": return this.t("streamdeck.keys.action.page_previous");
            case "page_go": return this.t("streamdeck.keys.action.page_go");
        }
    }

    private groupTitle(id: (typeof ACTION_GROUPS)[number]["id"]): string {
        switch (id) {
            case "notes": return this.t("streamdeck.keys.group.notes");
            case "open": return this.t("streamdeck.keys.group.open");
            case "media": return this.t("streamdeck.keys.group.media");
            case "pages": return this.t("streamdeck.keys.group.pages");
        }
    }

    private iconName(id: DeckIconId): string {
        switch (id) {
            case "note": return this.t("streamdeck.keys.icon.note");
            case "video": return this.t("streamdeck.keys.icon.video");
            case "audio": return this.t("streamdeck.keys.icon.audio");
            case "place": return this.t("streamdeck.keys.icon.place");
            case "gallery": return this.t("streamdeck.keys.icon.gallery");
            case "library": return this.t("streamdeck.keys.icon.library");
            case "play_pause": return this.t("streamdeck.keys.icon.play_pause");
            case "next": return this.t("streamdeck.keys.icon.next");
            case "previous": return this.t("streamdeck.keys.icon.previous");
            case "volume_down": return this.t("streamdeck.keys.icon.volume_down");
            case "volume_up": return this.t("streamdeck.keys.icon.volume_up");
            case "shuffle": return this.t("streamdeck.keys.icon.shuffle");
            case "repeat": return this.t("streamdeck.keys.icon.repeat");
            case "album": return this.t("streamdeck.keys.icon.album");
            case "music": return this.t("streamdeck.keys.icon.music");
            case "star": return this.t("streamdeck.keys.icon.star");
            case "heart": return this.t("streamdeck.keys.icon.heart");
            case "bear": return this.t("streamdeck.keys.icon.bear");
            case "moon": return this.t("streamdeck.keys.icon.moon");
            case "sun": return this.t("streamdeck.keys.icon.sun");
            case "page_next": return this.t("streamdeck.keys.icon.page_next");
            case "page_previous": return this.t("streamdeck.keys.icon.page_previous");
            case "page": return this.t("streamdeck.keys.icon.page");
            case "home": return this.t("streamdeck.keys.icon.home");
        }
    }

    /** Whether the library read holds an album an album key can name. */
    private hasAlbums(): boolean {
        const lib = this.state.library;
        if (!lib) return false;
        const roots = new Set(lib.roots.map((r) => r.id));
        return lib.albums.some((a) => roots.has(a.rootId));
    }

    /**
     * The action sheet of the selected key: the closed list of actions in
     * its groups, then « Touche vide » apart, the current action marked by
     * ✓. An album needs an album in the library, « Aller à une page »
     * another page; each says so when it cannot be chosen.
     */
    private actionSheetView(): SheetView {
        const current = this.selectedKey();
        const mark = (id: DeckActionId | "none", icon: string) => ((current?.action ?? "none") === id ? "✓" : icon);
        const row = (id: DeckActionId): SheetAction => {
            const action: SheetAction = { id, label: this.actionLabel(id), icon: mark(id, ICON_GLYPHS[ACTION_ICONS[id]]) };
            if (id === "note_add_video" || id === "note_add_audio" || id === "note_add_location") {
                action.hint = this.t("streamdeck.keys.in_note_hint");
            } else if (id === "media_album") {
                action.chevron = true;
                if (!this.hasAlbums()) {
                    action.disabled = true;
                    action.hint = this.t("streamdeck.keys.no_album_hint");
                }
            } else if (id === "page_go") {
                action.chevron = true;
                if (this.pageCount() === 1) {
                    action.disabled = true;
                    action.hint = this.t("streamdeck.keys.one_page_hint");
                }
            }
            return action;
        };
        return {
            title: this.t("streamdeck.keys.action_sheet_title", { key: (this.state.selected ?? 0) + 1 }),
            text: "",
            groups: [
                ...ACTION_GROUPS.map((g) => ({ title: this.groupTitle(g.id), actions: g.actions.map(row) })),
                { title: null, actions: [{ id: "none", label: this.t("streamdeck.keys.action.none"), icon: mark("none", "⬛") }] },
            ],
        };
    }

    /** The sheet of the pages a page_go key can lead to: every page but the one shown, its current target marked. */
    private pageGoSheetView(): SheetView {
        const current = this.selectedKey();
        const target = current?.action === "page_go" ? current.page : null;
        const actions = this.pageEntries()
            .filter((tab) => tab.index !== this.state.pageIndex)
            .map((tab) => ({ id: PAGE_CHOICE + tab.index, label: tab.label, icon: tab.index === target ? "✓" : ICON_GLYPHS.page }));
        return { title: this.t("streamdeck.keys.page_go_title"), text: "", groups: [{ title: null, actions }] };
    }

    gridLabel(page: number): string {
        const grid = DECK_GRIDS[this.state.model];
        return this.t("streamdeck.keys.grid_label", { page: page + 1, rows: grid.rows, cols: grid.cols });
    }

    /** The columns of the model's grid, none narrower than 48 px: the grid scrolls rather than shrink them. */
    gridStyle(): string {
        return `grid-template-columns: repeat(${DECK_GRIDS[this.state.model].cols}, minmax(3rem, 1fr))`;
    }

    private keyAt(i: number, page: number = this.state.pageIndex): DeckKey | null {
        return this.state.layout?.pages[page]?.keys[i] ?? null;
    }

    private albumState(ref: DeckAlbumRef): DeckAlbumState {
        const lib = this.state.library;
        if (!lib) return { kind: "unknown" };
        return resolveDeckAlbum(ref, lib.roots, lib.albums, (uri) => Capacitor.convertFileSrc(uri));
    }

    /** The face key i of page has on the deck: see faceFor. */
    faceOf(i: number, page: number = this.state.pageIndex): KeyFace {
        return this.faceFor(this.keyAt(i, page), page);
    }

    /** The player's fields the faces read, null without a player. */
    private playerFace(): PlayerFaceState | null {
        const player = this.player;
        return player ? playerFaceState(player.snapshot()) : null;
    }

    /**
     * The face key shows on the deck, on page. The note-page keys are
     * drawn as inside a note, since the deck shows them there, and the
     * media keys follow the player, as on the deck.
     */
    private faceFor(key: DeckKey | null, page: number = this.state.pageIndex, player: PlayerFaceState | null = this.playerFace()): KeyFace {
        const layout = this.state.layout;
        const grid = DECK_GRIDS[this.state.model];
        return keyFace(key, {
            noteActive: true,
            page,
            pageCount: layout?.pages.length ?? 1,
            pageNames: layout?.pages.map((p) => p.name) ?? [],
            keyPx: grid.keyPx,
            t: this.t,
            player,
            album: (ref) => this.albumState(ref),
        });
    }

    /** The image of face drawn by the deck's renderer, its cover once loaded; null where no canvas draws. */
    private tileOf(face: KeyFace): string | null {
        return this.tiles.tile(face, this.state.model, face.cover ? this.coverFor(face.cover) : null);
    }

    /** The cover at url once loaded, null until then; its load, started once, draws the previews again. */
    private coverFor(url: string): HTMLImageElement | null {
        if (this.covers.has(url)) return this.covers.get(url) ?? null;
        this.covers.set(url, undefined);
        loadImage(url).then(
            (img) => { this.covers.set(url, img); this.redraw(); },
            () => this.covers.set(url, null),
        );
        return null;
    }

    /** What key does, as a screen reader says it. */
    actionName(key: DeckKey | null): string {
        if (key === null) return this.t("streamdeck.keys.key_empty");
        switch (key.action) {
            case "note_new": return this.t("streamdeck.keys.action.note_new");
            case "note_add_video": return this.t("streamdeck.keys.action.note_add_video");
            case "note_add_audio": return this.t("streamdeck.keys.action.note_add_audio");
            case "note_add_location": return this.t("streamdeck.keys.action.note_add_location");
            case "open_gallery": return this.t("streamdeck.keys.action.open_gallery");
            case "open_media": return this.t("streamdeck.keys.action.open_media");
            case "media_toggle": return this.t("streamdeck.keys.action.media_toggle");
            case "media_next": return this.t("streamdeck.keys.action.media_next");
            case "media_previous": return this.t("streamdeck.keys.action.media_previous");
            case "media_volume_down": return this.t("streamdeck.keys.action.media_volume_down");
            case "media_volume_up": return this.t("streamdeck.keys.action.media_volume_up");
            case "media_shuffle": return this.t("streamdeck.keys.action.media_shuffle");
            case "media_repeat": return this.t("streamdeck.keys.action.media_repeat");
            case "media_album": return this.t("streamdeck.keys.action_album_named", { name: key.album.name });
            case "page_next": return this.t("streamdeck.keys.action.page_next");
            case "page_previous": return this.t("streamdeck.keys.action.page_previous");
            case "page_go": return this.t("streamdeck.keys.action_page_named", { page: key.page + 1 });
        }
    }

    /** The accessible name of key i of page: its number, row, column (1-based) and action. */
    keyAria(i: number, face: KeyFace = this.faceOf(i), page: number = this.state.pageIndex): string {
        const cols = DECK_GRIDS[this.state.model].cols;
        const name = this.actionName(this.keyAt(i, page));
        const action = face.missing ? this.t("streamdeck.keys.key_missing", { action: name }) : name;
        return this.t("streamdeck.keys.key_label", { key: i + 1, row: Math.floor(i / cols) + 1, col: (i % cols) + 1, action });
    }

    /** Every page of the layout, one under the other, each key with its face as the deck draws it. */
    pageViews(): PageView[] {
        void this.state.drawn;
        const layout = this.state.layout;
        if (!layout) return [];
        const player = this.playerFace();
        const entries = this.pageEntries();
        return layout.pages.map((page, p) => {
            const focused = p === this.state.pageIndex;
            const keys = page.keys.map((key, index): KeyView => {
                const face = this.faceFor(key, p, player);
                return {
                    index,
                    face,
                    tile: this.tileOf(face),
                    aria: this.keyAria(index, face, p),
                    style: `background: ${face.bg}`,
                    selected: focused && index === this.state.selected,
                };
            });
            const aria = page.name === undefined
                ? this.t("streamdeck.keys.page_tab", { page: p + 1 })
                : this.t("streamdeck.keys.page_head_named", { page: p + 1, name: page.name });
            return { index: p, number: String(p + 1), label: entries[p].label, aria, focused, gridLabel: this.gridLabel(p), keys };
        });
    }

    // ── The live view ───────────────────────────────────────────────────────

    /** The plugged deck of the model shown that the live view mirrors: the first one listed; null with none, or without a record. */
    liveDeck(): DeckInfo | null {
        if (!this.mirror) return null;
        return this.state.decks.find((d) => d.model === this.state.model) ?? null;
    }

    /** Whether the live view shows: chosen, with a deck of the model plugged in. */
    liveShown(): boolean {
        return this.state.view === "live" && this.liveDeck() !== null;
    }

    /** Why « En direct » cannot be chosen: no deck of the model plugged in. */
    liveUnavailable(): string {
        return this.t("streamdeck.keys.live_unplugged", { name: DECK_MODEL_NAMES[this.state.model] });
    }

    /** Shows the preview of every page, or what the plugged deck shows now; the key panel closes. */
    setView(view: "preview" | "live"): void {
        if (this.state.loading || (view === "live" && !this.liveDeck())) return;
        if (view !== this.state.view) this.unselect();
        this.state.view = view;
    }

    /**
     * What the plugged deck of the model shows now, as the record of its
     * writes holds it: each key's last image, turned back from the deck's
     * pre-rotation, and its strip or LCD; the page the controller says it
     * shows.
     */
    liveView(): LiveView {
        void this.state.mirrored;
        const deck = this.liveDeck();
        const grid = DECK_GRIDS[this.state.model];
        const record = deck ? this.mirror?.view(deck.deckId) ?? null : null;
        const page = deck && this.decks?.currentPage ? this.decks.currentPage(deck.deckId) : null;
        const count = deck?.keyCount ?? grid.rows * grid.cols;
        const keys = Array.from({ length: count }, (_, index): LiveKeyView => {
            const known = record?.keys.has(index) ?? false;
            const src = record?.keys.get(index) ?? null;
            const state = !known
                ? this.t("streamdeck.keys.live_key_unknown")
                : src === null ? this.t("streamdeck.keys.live_key_black") : this.t("streamdeck.keys.live_key_shown");
            const row = Math.floor(index / grid.cols) + 1;
            const col = (index % grid.cols) + 1;
            return { index, src, unknown: !known, aria: this.t("streamdeck.keys.live_key", { key: index + 1, row, col, state }) };
        });
        const rotation = deck?.keyImage.rotation ?? 0;
        return {
            title: page === null
                ? this.t("streamdeck.keys.live_title_unknown")
                : this.t("streamdeck.keys.live_title", { page: page + 1 }),
            gridLabel: this.t("streamdeck.keys.live_grid", { rows: grid.rows, cols: grid.cols }),
            keys,
            screen: record?.infoBars.get(0) ?? record?.lcd ?? null,
            keyStyle: rotation === 0 ? "" : `transform: rotate(${-rotation}deg)`,
            version: record?.version ?? 0,
        };
    }

    // ── The screens beside the keys ─────────────────────────────────────────

    /** The screens of the model shown: the Neo's strip and touch points, the Plus's LCD and dials; none for the others. */
    screens(): DeckScreens {
        return DECK_SCREENS[this.state.model] ?? {};
    }

    dials(): number[] {
        return Array.from({ length: this.screens().dials ?? 0 }, (_, i) => i);
    }

    /** Whether the screens show the music playing, rather than the sample. */
    private playingView(): ReturnType<typeof nowPlayingView> {
        const player = this.player;
        return player ? nowPlayingView(player.snapshot(), Date.now(), this.t) : null;
    }

    /**
     * The image of the model's screen, as the deck draws it: the music
     * playing, else a sample song. Every page shows the same image: it is
     * drawn again only when the model or what the screen shows changes,
     * however many pages and renders read it.
     */
    screenSrc(): string | null {
        void this.state.drawn;
        const model = this.state.model;
        const view = this.playingView() ?? sampleNowPlaying(this.t);
        const key = `${model}|${JSON.stringify(view)}`;
        const cache = this.screen;
        if (cache.key !== key) {
            cache.src = screenImage(model, view);
            cache.key = key;
        }
        return cache.src;
    }

    screenAlt(): string {
        return this.playingView() ? this.t("streamdeck.keys.screen_live") : this.t("streamdeck.keys.screen_sample");
    }

    /** The two Neo touch points: previous on the left, next on the right, with the colour each glows in at rest. */
    touchViews(): TouchView[] {
        void this.state.drawn;
        const glow = neoTouchGlow(this.neoLeds);
        const view = (side: "left" | "right", i: 0 | 1): TouchView => {
            const action = side === "left" ? this.t("streamdeck.keys.touch_previous") : this.t("streamdeck.keys.touch_next");
            const light = glow[i] === null ? this.t("streamdeck.keys.touch_dark") : this.t("streamdeck.keys.touch_glow");
            return {
                side,
                label: action,
                aria: this.t(side === "left" ? "streamdeck.keys.touch_left" : "streamdeck.keys.touch_right", { action, light }),
                glow: glow[i],
                style: glow[i] === null ? "" : `background: ${glow[i]}; box-shadow: 0 0 0.6rem ${glow[i]}`,
            };
        };
        return [view("left", 0), view("right", 1)];
    }

    /** The reason of a refusal, with its page and key (1-based) when it names them. */
    errorText(check: Refusal): string {
        const reason = this.reasonOf(check.error);
        if (check.page !== undefined && check.key !== undefined) {
            return this.t("streamdeck.keys.error_at", { page: check.page + 1, key: check.key + 1, reason });
        }
        if (check.page !== undefined) return this.t("streamdeck.keys.error_at_page", { page: check.page + 1, reason });
        return reason;
    }

    private reasonOf(error: EditError): string {
        switch (error) {
            case "json": return this.t("streamdeck.keys.error.json");
            case "too_large": return this.t("streamdeck.keys.error.too_large");
            case "shape": return this.t("streamdeck.keys.error.shape");
            case "version": return this.t("streamdeck.keys.error.version");
            case "model": return this.t("streamdeck.keys.error.model");
            case "pages": return this.t("streamdeck.keys.error.pages");
            case "page_name": return this.t("streamdeck.keys.error.page_name");
            case "key_count": return this.t("streamdeck.keys.error.key_count");
            case "action": return this.t("streamdeck.keys.error.action");
            case "album": return this.t("streamdeck.keys.error.album");
            case "page": return this.t("streamdeck.keys.error.page");
            case "icon": return this.t("streamdeck.keys.error.icon");
            case "label": return this.t("streamdeck.keys.error.label");
            case "page_exit": return this.t("streamdeck.keys.error.page_exit");
            case "max_pages": return this.t("streamdeck.keys.error.max_pages");
            case "last_page": return this.t("streamdeck.keys.error.last_page");
            case "no_free_key": return this.t("streamdeck.keys.error.no_free_key");
        }
    }
}

