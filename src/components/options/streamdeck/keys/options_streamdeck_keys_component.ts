import { onMounted, onPatched, onWillUnmount, useRef, useState, xml } from "@odoo/owl";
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
import { DeckLivePad, type LivePart } from "../../../../services/streamdeck/deckLivePad";
import { deckScreenInput, type DeckScreenInput } from "../../../../services/streamdeck/deckScreenInput";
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
import { type KeySlot, type MoveError, type MoveResult, moveKey, moveKeyToPage, type StepDirection, stepSlot } from "../../../../services/streamdeck/deckLayoutMove";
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
/** What the page asks of the deck controller: show a page on the plugged decks of a model, read a deck's page, and whether it refuses presses from the screen. */
type EditorDecks = Pick<StreamDeckController, "showPage"> & Partial<Pick<StreamDeckController, "currentPage" | "screenPressesRefused">>;
/** What the live view reads of the record of what each deck shows. */
type EditorMirror = Pick<DeckMirror, "view" | "subscribe">;
/** Where the live view sends the presses made on the deck drawn on screen. */
type EditorScreenInput = Pick<DeckScreenInput, "emit">;
/** What the key previews read of the media library. */
type EditorLibrary = Pick<MediaLibraryStore, "listRoots" | "listAlbums">;
/** What the previews read of the player: the music the screens and the media keys show. */
type EditorPlayer = Pick<MediaPlayerService, "snapshot" | "subscribe">;

type SheetId = "profile" | "reset" | "removePage" | "action" | "pageGo" | "paste" | "move";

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

/** An edit refusal, a move refusal, or a refusal of the layout validation, with where it applies. */
interface Refusal {
    error: MoveError;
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
    /** The part of the live deck under a press, drawn sunk; null for none. */
    livePressed: LivePart | null;
    /** The key a drag lifted, null when no drag runs. */
    drag: KeySlot | null;
    /** Where the dragged key would land now, null when it is over neither a key nor a page. */
    drop: DropTarget | null;
    /** « page:key » → the transform that slides a key toward the slot the drop would give it. */
    slides: Record<string, string>;
    /** The layout before the last move, which « Annuler » restores, and what the snackbar says; null once gone. */
    undo: UndoMove | null;
}

interface KeyView {
    index: number;
    face: KeyFace;
    /** The face drawn by the deck's renderer, as a data URL; null where no canvas draws (the face shows as text). */
    tile: string | null;
    aria: string;
    style: string;
    selected: boolean;
    /** The key being dragged: its slot shows where it came from. */
    lifted: boolean;
    /** The drop marker on this slot: the key lands before or after what it holds now, or the drop is refused. */
    drop: "before" | "after" | "refused" | null;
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
    /** A drop on the page itself, not on one of its keys, is under way: the key goes to its first free slot. */
    drop: boolean;
    gridLabel: string;
    keys: KeyView[];
}

/** Where a dragged key would land: a key's slot, or a page (key null) for its first free slot. */
interface DropTarget {
    page: number;
    key: number | null;
    ok: boolean;
    /** The key lands before what the slot holds now (true) or after it (false, a forward move on its own page). */
    before: boolean;
    refusal: Refusal | null;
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
    /** The live view's button name: « Appuyer : … ». */
    press: string;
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

/** What « Annuler » brings back: the layout before a move, said in text, and where the moved key went from and to. */
interface UndoMove {
    layout: DeckLayout;
    text: string;
    from: KeySlot;
    at: KeySlot;
}

/** How long a key is held before it lifts for a drag, in ms. */
export const DRAG_PRESS_MS = 350;
/** How far a press moves before it lifts and is taken for a scroll, in px. */
const DRAG_SLOP_PX = 10;
/** The band at the top and the bottom of the page, and at the sides of a grid, that scrolls it while a key is dragged, in px. */
const DRAG_EDGE_PX = 56;
/** The most the page scrolls in one frame while a key is dragged in an edge band, in px. */
const DRAG_SCROLL_PX = 16;
/** How far past its slot's edge the finger goes before another slot, or the page, takes the target, in px. */
export const DRAG_STICK_PX = 8;
/** How long after a drop its release's click is ignored, in ms. */
const CLICK_AFTER_DRAG_MS = 400;
/** How long « Annuler » stays after a move, in ms. */
export const UNDO_MS = 8_000;

/** The keyboard moves of the selected key: Alt with an arrow steps it, Alt with Page Up or Down sends it to the page before or after. */
const KEYBOARD_MOVES: Readonly<Record<string, StepDirection | "page_before" | "page_after">> = {
    ArrowLeft: "left",
    ArrowRight: "right",
    ArrowUp: "up",
    ArrowDown: "down",
    PageUp: "page_before",
    PageDown: "page_after",
};

/** The dial turn of each arrow key in the live view, in ticks: right and up clockwise. */
const DIAL_ARROWS: Readonly<Record<string, 1 | -1>> = {
    ArrowRight: 1,
    ArrowUp: 1,
    ArrowLeft: -1,
    ArrowDown: -1,
};

/** The history state field that keeps the editor's view and model, so the way back to its entry finds them. */
const VIEW_MARK = "deckKeysView";

/** The view and model kept in the history state of the editor's entry, null when none or unreadable. */
function markedView(state: unknown): { view: "preview" | "live"; model: DeckModel } | null {
    if (!state || typeof state !== "object") return null;
    const mark = (state as Record<string, unknown>)[VIEW_MARK];
    if (!mark || typeof mark !== "object") return null;
    const { view, model } = mark as { view?: unknown; model?: unknown };
    if ((view !== "preview" && view !== "live") || typeof model !== "string" || !isDeckModel(model)) return null;
    return { view, model };
}

/** Whether target is a field that takes text, where the keyboard moves do not apply. */
function isTextField(target: EventTarget | null): boolean {
    if (!(target instanceof HTMLElement)) return false;
    return target.isContentEditable || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
        || (target instanceof HTMLInputElement && target.type !== "radio" && target.type !== "checkbox");
}

/** The id of a direction in the move sheet, and of a page. */
const MOVE_CHOICE = "move:";
const MOVE_PAGE_CHOICE = "movepage:";

/**
 * How far to scroll in one frame for a finger at pos on an axis where a
 * box runs from start to end: toward the edge whose DRAG_EDGE_PX band
 * holds the finger, faster the deeper in (DRAG_SCROLL_PX at most); 0
 * outside both bands.
 */
function edgeDelta(pos: number, start: number, end: number): number {
    if (pos < start + DRAG_EDGE_PX) return -DRAG_SCROLL_PX * Math.min(1, (start + DRAG_EDGE_PX - pos) / DRAG_EDGE_PX);
    if (pos > end - DRAG_EDGE_PX) return DRAG_SCROLL_PX * Math.min(1, (pos - end + DRAG_EDGE_PX) / DRAG_EDGE_PX);
    return 0;
}

/** Scrolls el by delta on axis; whether it moved (false at the end of its scroll, or for a delta of 0). */
function scrollAxis(el: HTMLElement, axis: "scrollTop" | "scrollLeft", delta: number): boolean {
    if (delta === 0) return false;
    const before = el[axis];
    el[axis] += delta;
    return el[axis] !== before;
}

/** A box in viewport coordinates. */
interface Box {
    left: number;
    top: number;
    right: number;
    bottom: number;
}

function contains(box: Box, x: number, y: number): boolean {
    return x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

/**
 * Where key sits in the viewport without its slide: its grid's box (a grid
 * is never transformed, and its box follows the page's and its scroller's
 * scroll) plus the key's layout offset and size in it. Layout values
 * ignore transforms, so a translate() or the scale() of a key pushed to a
 * page not drawn yet leaves the answer as it is, mid-transition too. The
 * offsets are taken against the grid when it is the key's offsetParent,
 * else as the difference with the grid's own offsets, both measured from
 * the same offsetParent.
 */
function restBox(key: HTMLElement, grid: HTMLElement, gridBox: Box = grid.getBoundingClientRect()): Box {
    const inGrid = key.offsetParent === grid;
    const left = gridBox.left + key.offsetLeft - (inGrid ? 0 : grid.offsetLeft + grid.clientLeft);
    const top = gridBox.top + key.offsetTop - (inGrid ? 0 : grid.offsetTop + grid.clientTop);
    return { left, top, right: left + key.offsetWidth, bottom: top + key.offsetHeight };
}

/** The centre of restBox(key): where key sits without its slide. */
function restCentre(key: HTMLElement): { x: number; y: number } {
    const grid = key.closest<HTMLElement>(".deck-keys__grid");
    const box = grid ? restBox(key, grid) : key.getBoundingClientRect();
    return { x: (box.left + box.right) / 2, y: (box.top + box.bottom) / 2 };
}

/** The square of the distance from the point x, y to box, 0 inside it. */
function distance2(box: Box, x: number, y: number): number {
    const dx = Math.max(box.left - x, 0, x - box.right);
    const dy = Math.max(box.top - y, 0, y - box.bottom);
    return dx * dx + dy * dy;
}

/**
 * The slot of grid for the point x, y, or null for a point outside the
 * grid's visible part (the grid's box clipped by its scroller's). Every
 * slot is read at rest (restBox), so a key sliding toward its new slot,
 * the slot it leaves empty and the one it slides over all answer as when
 * nothing slides. The slot stick, the target already shown, keeps the
 * point until it is more than DRAG_STICK_PX outside it, so a finger
 * resting on the line between two slots, or on the grid's edge, does not
 * flip between them. Otherwise the nearest slot answers, a point in the
 * gap between slots included, the first in the deck's order on a tie.
 */
function slotAt(grid: HTMLElement, x: number, y: number, stick: number | null): number | null {
    const g = grid.getBoundingClientRect();
    const s = grid.parentElement?.getBoundingClientRect() ?? g;
    const visible = { left: Math.max(g.left, s.left), top: g.top, right: Math.min(g.right, s.right), bottom: g.bottom };
    const keys = grid.querySelectorAll<HTMLElement>(".deck-keys__key[data-key]");
    const kept = stick === null ? undefined : [...keys].find((k) => Number(k.dataset.key) === stick);
    if (kept && distance2(visible, x, y) <= DRAG_STICK_PX ** 2 && distance2(restBox(kept, grid, g), x, y) <= DRAG_STICK_PX ** 2) return stick;
    if (!contains(visible, x, y)) return null;
    let best: number | null = null;
    let bestDistance = Infinity;
    for (const key of keys) {
        const d = distance2(restBox(key, grid, g), x, y);
        if (d < bestDistance) {
            bestDistance = d;
            best = Number(key.dataset.key);
        }
    }
    return best;
}

/** A drop target: a slot of a page, or a page itself (key null) for its first free slot. */
interface DropSpot {
    page: number;
    key: number | null;
}

/** A press on a key that may lift it for a drag. */
interface Press {
    pointerId: number;
    from: KeySlot;
    x: number;
    y: number;
    timer: ReturnType<typeof setTimeout>;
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
 * A key held DRAG_PRESS_MS without moving lifts for a drag (pointer
 * events, so a finger and a mouse alike); a press that moves sooner is a
 * scroll and lifts nothing, and one released sooner is a tap. Lifted, its
 * image follows the finger, the phone ticks where it can vibrate, the
 * page under a lifted key stops scrolling and scrolls by itself in a band
 * at its top and bottom edges, and a grid wider than the screen in a band
 * at its sides. The target is read from where the slots sit without their
 * slides, so a key sliding under the finger never changes it: over a
 * page's grid, the nearest slot, a gap between slots included, is marked
 * on the side the key lands, and the keys moveKey would shift slide
 * toward their new slots; over the rest of a page, the page is marked for
 * its first free slot (moveKeyToPage); a refused target is marked and
 * said, in the drag's live region, which takes the place of the pages'
 * hint inside a box that keeps its height. Nothing that changes during a
 * drag moves the pages under the finger: the selection, its panel, the
 * swap, the alert line and « Annuler » stay as they are until the drag
 * ends. The drop computes the move again from the layout as it is then,
 * saves it like every edit, and offers « Annuler » for UNDO_MS, which
 * saves back the layout from before the drop; any other layout kept
 * before then takes « Annuler » away. Escape puts the key back.
 * Dragging is never the only way: the key panel's « Déplacer… » sheet
 * steps the key left, right, up or down (stepSlot, disabled at the page's
 * edge) or sends it to another page's first free slot, Alt with an arrow
 * or with Page Up / Page Down does the same from the keyboard, each move
 * an insertion with « Annuler », the key staying selected and focused
 * where it went; « Échanger » stays too.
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
 * The live deck is pressed as the deck is (deckLivePad): a tap on a key
 * presses it, a finger held LIVE_HOLD_MS holds it, a move scrolls; a tap
 * on a Neo touch point taps it; a drag on a Plus dial turns it and a tap
 * presses it; a tap, a hold or a swipe on the Plus strip touches it. Each
 * goes out through deckScreenInput to the handlers of the deck's own
 * events, the controller's among them, so the press runs on the deck's
 * current page under every rule of a hardware press, and the view
 * follows what the deck then shows. The part under the finger sinks and
 * the phone ticks. While the plugin runs the keys, the controller refuses
 * the keys and touch points pressed here: nothing is sent, nothing sinks
 * nor ticks, and the status line says why. Each key is a button named « Appuyer : <action> »,
 * pressed by Enter or Space and held by Shift with either; a dial turns
 * with the arrows and is pressed by Enter or Space; the strip is touched
 * by Enter or Space, held by Shift with either, swiped by the side
 * arrows. The preview's keys are never pressed. A key that opens a screen
 * leaves the editor; the view and the model are kept in the history
 * state of the editor's entry, so the way back shows the live view again.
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
    <div id="options-streamdeck-keys-component" class="deck-keys" t-ref="root">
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
            <p id="deck-keys-live-hint" class="deck-keys__hint" t-esc="t('streamdeck.keys.live_hint')"/>
            <div class="deck-keys__deck deck-keys__live-deck" t-att-class="'deck-keys__deck--' + state.model">
              <div class="deck-keys__grid-scroll">
                <div id="deck-keys-live-grid" class="deck-keys__grid" role="group" t-att-aria-label="liveView().gridLabel"
                     t-att-style="gridStyle()">
                  <button t-foreach="liveView().keys" t-as="lk" t-key="lk.index" type="button"
                          class="deck-keys__key deck-keys__key--tile deck-keys__live-key"
                          t-att-class="{ 'deck-keys__live-key--unknown': lk.unknown, 'deck-keys__live--pressed': state.livePressed === 'key:' + lk.index }"
                          t-att-aria-label="lk.aria" aria-describedby="deck-keys-live-hint" aria-keyshortcuts="Enter Space Shift+Enter Shift+Space"
                          t-att-data-key="lk.index"
                          t-on-pointerdown="(ev) => this.onLiveKeyDown(ev, lk.index)"
                          t-on-keydown="(ev) => this.onLiveKeyKeydown(ev, lk.index)"
                          t-on-click="() => this.onLiveKeyClick(lk.index)">
                    <img t-if="lk.src" class="deck-keys__tile" t-att-src="lk.src" t-att-style="liveView().keyStyle" alt=""/>
                  </button>
                </div>
              </div>
              <div t-if="screens().infoBar" class="deck-keys__neo">
                <button t-foreach="touchViews()" t-as="touch" t-key="touch.side" type="button" class="deck-keys__touch deck-keys__live-touch"
                        t-att-class="liveTouchClass(touch.side, touch_index)"
                        t-att-aria-label="touch.press" t-on-click="() => this.onLiveTouch(touch_index)">
                  <span class="deck-keys__touch-dot deck-keys__touch-dot--dark" aria-hidden="true"/>
                  <span class="deck-keys__touch-label" aria-hidden="true" t-esc="touch.label"/>
                </button>
                <img t-if="liveView().screen" class="deck-keys__strip" t-att-src="liveView().screen" t-att-alt="t('streamdeck.keys.live_screen')"/>
              </div>
              <div t-if="screens().lcd" class="deck-keys__plus">
                <button type="button" class="deck-keys__live-lcd"
                        t-att-class="{ 'deck-keys__live--pressed': state.livePressed === 'lcd' }"
                        t-att-aria-label="t('streamdeck.keys.live_lcd')" aria-keyshortcuts="Enter Space Shift+Enter Shift+Space ArrowLeft ArrowRight"
                        t-on-pointerdown="(ev) => this.onLiveLcdDown(ev)"
                        t-on-keydown="(ev) => this.onLiveLcdKeydown(ev)"
                        t-on-click="() => this.onLiveLcdClick()">
                  <img t-if="liveView().screen" class="deck-keys__lcd" t-att-src="liveView().screen" t-att-alt="t('streamdeck.keys.live_screen')"/>
                </button>
                <div class="deck-keys__dials" role="group" t-att-aria-label="t('streamdeck.keys.dials', { count: screens().dials })">
                  <button t-foreach="dials()" t-as="dial" t-key="dial" type="button" class="deck-keys__dial deck-keys__live-dial"
                          t-att-class="{ 'deck-keys__live--pressed': state.livePressed === 'dial:' + dial }"
                          t-att-aria-label="t('streamdeck.keys.live_dial', { dial: dial + 1 })"
                          aria-keyshortcuts="Enter Space ArrowLeft ArrowRight ArrowUp ArrowDown" t-att-data-dial="dial"
                          t-on-pointerdown="(ev) => this.onLiveDialDown(ev, dial)"
                          t-on-keydown="(ev) => this.onLiveDialKeydown(ev, dial)"
                          t-on-click="() => this.onLiveDialClick(dial)"/>
                </div>
              </div>
            </div>
          </section>
          <div class="deck-keys__cue"
               t-att-class="{ 'deck-keys__cue--pages': !state.loading and !liveShown(), 'deck-keys__cue--dragging': state.drag }">
            <p t-if="!state.loading and !liveShown()" class="deck-keys__hint" t-esc="t('streamdeck.keys.pages_hint')"/>
            <p class="deck-keys__drag" role="status" t-esc="dragText()"/>
          </div>
          <div t-if="!state.loading and !liveShown()" class="deck-keys__stack"
               t-att-class="{ 'deck-keys__stack--dragging': state.drag }">
            <section t-foreach="pageViews()" t-as="pv" t-key="pv.index" class="deck-keys__page"
                     t-att-class="{ 'deck-keys__page--focused': pv.focused, 'deck-keys__page--drop': pv.drop }" t-att-data-page="pv.index"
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
                            t-att-class="{ 'deck-keys__key--blank': view.face.blank, 'deck-keys__key--playing': view.face.mark === 'playing', 'deck-keys__key--selected': view.selected, 'deck-keys__key--tile': view.tile, 'deck-keys__key--lifted': view.lifted, 'deck-keys__key--drop-before': view.drop === 'before', 'deck-keys__key--drop-after': view.drop === 'after', 'deck-keys__key--refused': view.drop === 'refused' }"
                            t-att-aria-label="view.aria" t-att-style="view.style" t-att-data-page="pv.index" t-att-data-key="view.index"
                            t-on-pointerdown="(ev) => this.onKeyPointerDown(ev, pv.index, view.index)"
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
                      <button type="button" class="deck-keys__action" t-on-click="() => this.openMoveSheet()"
                              aria-describedby="deck-keys-move-hint" t-esc="t('streamdeck.keys.move')"/>
                      <button type="button" class="deck-keys__action" t-att-disabled="state.swapFrom !== null"
                              t-on-click="() => this.startSwap()" t-esc="t('streamdeck.keys.swap')"/>
                      <button type="button" class="deck-keys__action deck-keys__action--danger"
                              t-on-click="() => this.clearKey()" t-esc="t('streamdeck.keys.clear')"/>
                    </div>
                    <p id="deck-keys-move-hint" class="deck-keys__hint" t-esc="t('streamdeck.keys.move_keys_hint')"/>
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

        <div t-if="state.undo" class="deck-keys__snackbar">
          <p class="deck-keys__snackbar-text" role="status" t-esc="state.undo.text"/>
          <button type="button" class="deck-keys__action" t-on-click="() => this.undoMove()" t-esc="t('streamdeck.keys.undo')"/>
        </div>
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
    private rootRef!: ReturnType<typeof useRef<HTMLElement>>;
    /**
     * The screen image last drawn, under the model and the view it shows.
     * Changed in place, never replaced: a template calls screenSrc on a
     * loop's scope, which inherits from the component, so a field set
     * there would stay on that scope.
     */
    private readonly screen: { key: string; src: string | null } = { key: "", src: null };
    /** The press that may lift a key, null when none runs. */
    private press: Press | null = null;
    /** The image that follows the finger during a drag, outside the page's own tree. */
    private ghost: HTMLElement | null = null;
    /** Where the pointer of the drag is, in viewport pixels. */
    private pointer = { x: 0, y: 0 };
    /** The frame of the edge scroll under way, 0 when none. */
    private scrollFrame = 0;
    /** A drag ended: the click that follows its release selects nothing. */
    private dragEnded = false;
    private undoTimer: ReturnType<typeof setTimeout> | undefined;
    /** The snackbar's time ran out during a drag: it goes once the drag ends. */
    private undoExpired = false;
    /** The key a keyboard move put somewhere: it takes the focus once drawn there. */
    private focusSlot: KeySlot | null = null;
    /** Turns the gestures on the live deck into the deck's own events (deckLivePad). */
    private livePad!: DeckLivePad;
    /** Until when a click on the live deck is the tail of a press already sent, in Unix ms. */
    private liveClickUntil = 0;
    /** The view and model the history entry kept, read once at setup. */
    private restored: { view: "preview" | "live"; model: DeckModel } | null = null;
    private onLiveMove = (ev: PointerEvent) => this.livePad.move(ev.pointerId, ev.clientX, ev.clientY);
    private onLiveUp = (ev: PointerEvent) => {
        this.livePad.up(ev.pointerId, ev.clientX, ev.clientY);
        this.liveGestureEnded();
    };
    private onLiveCancel = (ev: PointerEvent) => {
        this.livePad.cancel(ev.pointerId);
        this.liveGestureEnded();
    };
    /** No context menu over the live deck while a finger holds it. */
    private onLiveContextMenu = (ev: Event) => {
        if (this.livePad.active()) ev.preventDefault();
    };
    private onDragMove = (ev: PointerEvent) => this.dragMove(ev);
    private onDragUp = (ev: PointerEvent) => this.dragUp(ev);
    private onDragCancel = (ev: PointerEvent) => {
        if (this.press && ev.pointerId === this.press.pointerId) this.endDrag();
    };
    /** Keeps the page from scrolling under a lifted key; a press not lifted yet scrolls as usual. */
    private onTouchMove = (ev: TouchEvent) => {
        if (this.state.drag && ev.cancelable) ev.preventDefault();
    };
    /** No context menu over a key held for a drag. */
    private onContextMenu = (ev: Event) => {
        if (this.press) ev.preventDefault();
    };
    private onNeoLeds = (e: Event) => {
        const settings = (e as CustomEvent<{ settings?: NeoLedSettings } | undefined>).detail?.settings;
        if (!settings) return;
        this.neoLeds = settings;
        this.redraw();
    };
    private onKey = (ev: KeyboardEvent) => {
        if (ev.key === "Escape" && this.state.drag) {
            this.endDrag();
            return;
        }
        if (ev.key === "Escape" && this.state.swapFrom !== null && !this.state.sheet && !this.state.picker) this.cancelSwap();
        // In a text field, Alt and an arrow keep their own meaning (a word left or right).
        if (!ev.altKey || ev.ctrlKey || ev.metaKey || !KEYBOARD_MOVES[ev.key] || isTextField(ev.target)) return;
        if (this.keyboardMove(KEYBOARD_MOVES[ev.key])) ev.preventDefault();
    };

    setup(): void {
        this.rootRef = useRef("root");
        this.restored = markedView(window.history.state);
        this.livePad = new DeckLivePad({
            input: { emit: ((name, ev) => this.screenInput.emit(name, ev)) as EditorScreenInput["emit"] },
            // Only the live view sends: the preview's keys are edited, never pressed.
            deck: () => (this.liveShown() ? this.liveDeck() : null),
            pressed: (part) => {
                if (!this.unmounted) this.state.livePressed = part;
            },
            tick: () => this.tick(),
            refused: () => this.liveRefused(),
        });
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
            livePressed: null,
            drag: null,
            drop: null,
            slides: {},
            undo: null,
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
        onPatched(() => {
            const slot = this.focusSlot;
            if (!slot) return;
            this.focusSlot = null;
            this.keyElement(slot)?.focus();
        });
        onWillUnmount(() => {
            this.unmounted = true;
            document.removeEventListener("keydown", this.onKey);
            this.env.eventBus?.removeEventListener?.(Events.STREAMDECK_NEO_LEDS, this.onNeoLeds);
            this.playerUnsubscribe?.();
            this.playerUnsubscribe = undefined;
            this.mirrorUnsubscribe?.();
            this.mirrorUnsubscribe = undefined;
            this.endDrag();
            this.livePad.stop();
            this.detachLive();
            clearTimeout(this.undoTimer);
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

    private get screenInput(): EditorScreenInput {
        return this.env.deckScreenInput ?? deckScreenInput;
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
        // Back on the editor's entry (a key pressed live opened a screen), its view and model come back.
        const restored = this.restored;
        const model = restored?.model ?? firstPlugged ?? EDITOR_MODEL_ORDER.find((m) => this.layouts.stored(m)) ?? "mk2";
        this.state.model = model;
        this.state.layout = this.layouts.layoutFor(model);
        this.state.pageIndex = 0;
        this.state.loading = false;
        if (restored?.view === "live") {
            this.state.view = "live";
            this.keepView();
        }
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
        if (this.state.view !== "live" || this.liveDeck() !== null) return;
        this.livePad.stop();
        this.state.view = "preview";
        this.rememberView();
    }

    /**
     * Keeps the view and the model in the history state of the editor's
     * entry: a screen a live press opens pushes its own entry, and the
     * way back to this one finds them there (start). An entry pushed
     * afresh, from Options, has none and opens as before.
     */
    private rememberView(): void {
        try {
            const state: unknown = window.history.state;
            const base = state && typeof state === "object" ? state : {};
            window.history.replaceState({ ...base, [VIEW_MARK]: { view: this.state.view, model: this.state.model } }, "");
        } catch {
            // No history to write: the view is simply not kept.
        }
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
        this.livePad.stop();
        this.keepView();
        this.rememberView();
        this.unselect();
        this.pendingPaste = null;
        this.state.status = "";
        this.state.error = "";
        this.dropUndo();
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
            case "move":
                return this.moveSheetView();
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
        if (sheet === "action" || sheet === "pageGo" || sheet === "move") {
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
        else if (chosen.sheet === "move") this.chooseMove(chosen.id);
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
        // The layout « Annuler » would bring back predates this one: undoing would drop it.
        this.dropUndo();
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
        if (this.dragEnded) {
            this.dragEnded = false;
            return;
        }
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
        const { drag, drop, slides } = this.state;
        return layout.pages.map((page, p) => {
            const focused = p === this.state.pageIndex;
            const keys = page.keys.map((key, index): KeyView => {
                const face = this.faceFor(key, p, player);
                const slide = slides[`${p}:${index}`];
                const lifted = drag !== null && drag.page === p && drag.key === index;
                let mark: KeyView["drop"] = null;
                // Over its own slot, the lifted key would land where it is: no marker.
                if (drop && drop.page === p && drop.key === index && !lifted) mark = !drop.ok ? "refused" : drop.before ? "before" : "after";
                return {
                    index,
                    face,
                    tile: this.tileOf(face),
                    aria: this.keyAria(index, face, p),
                    style: slide ? `background: ${face.bg}; transform: ${slide}` : `background: ${face.bg}`,
                    // During a drag the panel stays open but only the lifted key and the target are marked.
                    selected: focused && index === this.state.selected && drag === null,
                    lifted,
                    drop: mark,
                };
            });
            const aria = page.name === undefined
                ? this.t("streamdeck.keys.page_tab", { page: p + 1 })
                : this.t("streamdeck.keys.page_head_named", { page: p + 1, name: page.name });
            const pageDrop = drop !== null && drop.key === null && drop.page === p;
            return { index: p, number: String(p + 1), label: entries[p].label, aria, focused, drop: pageDrop, gridLabel: this.gridLabel(p), keys };
        });
    }

    // ── Moving a key by drag and drop ───────────────────────────────────────

    /**
     * A press on key key of page: held DRAG_PRESS_MS without moving more
     * than DRAG_SLOP_PX, the key lifts for a drag; moved sooner, the press
     * is a scroll and lets go; released sooner, it is a tap. An empty key
     * and the live view have nothing to drag.
     */
    onKeyPointerDown(ev: PointerEvent, page: number, key: number): void {
        this.dragEnded = false;
        if (this.state.loading || this.liveShown() || this.state.sheet || this.state.picker || this.press) return;
        if (!ev.isPrimary || (ev.pointerType === "mouse" && ev.button !== 0)) return;
        if (this.keyAt(key, page) === null) return;
        this.pointer = { x: ev.clientX, y: ev.clientY };
        this.press = {
            pointerId: ev.pointerId,
            from: { page, key },
            x: ev.clientX,
            y: ev.clientY,
            timer: setTimeout(() => this.lift(), DRAG_PRESS_MS),
        };
        document.addEventListener("pointermove", this.onDragMove);
        document.addEventListener("pointerup", this.onDragUp);
        document.addEventListener("pointercancel", this.onDragCancel);
        document.addEventListener("touchmove", this.onTouchMove, { passive: false });
        document.addEventListener("contextmenu", this.onContextMenu);
    }

    private dragMove(ev: PointerEvent): void {
        const press = this.press;
        if (!press || ev.pointerId !== press.pointerId) return;
        this.pointer = { x: ev.clientX, y: ev.clientY };
        if (!this.state.drag) {
            if (Math.hypot(ev.clientX - press.x, ev.clientY - press.y) > DRAG_SLOP_PX) this.endDrag();
            return;
        }
        ev.preventDefault();
        this.moveGhost();
        this.hover(ev.clientX, ev.clientY);
        this.edgeScroll();
    }

    private dragUp(ev: PointerEvent): void {
        const press = this.press;
        if (!press || ev.pointerId !== press.pointerId) return;
        if (this.state.drag) void this.drop();
        else this.endDrag();
    }

    /**
     * The press held long enough: the key lifts, its image follows the
     * finger, the phone ticks. The selection, its panel, the swap and the
     * alert line stay as they are until the drag ends (settleDrag): a
     * panel closing or a line emptying would move the pages under the
     * finger.
     */
    private lift(): void {
        const press = this.press;
        if (!press || this.unmounted) return;
        this.state.drag = { ...press.from };
        const el = this.keyElement(press.from);
        if (el) {
            const rect = el.getBoundingClientRect();
            const ghost = el.cloneNode(true) as HTMLElement;
            ghost.removeAttribute("id");
            ghost.setAttribute("aria-hidden", "true");
            ghost.classList.add("deck-keys__ghost");
            ghost.style.width = `${rect.width}px`;
            ghost.style.height = `${rect.height}px`;
            document.body.appendChild(ghost);
            this.ghost = ghost;
            this.moveGhost();
        }
        this.tick();
        this.hover(this.pointer.x, this.pointer.y);
    }

    /** A short vibration where the WebView offers one: the key lifted, or dropped. */
    private tick(): void {
        try {
            navigator.vibrate?.(12);
        } catch {
            // No vibrator: the lifted key and the marker show it.
        }
    }

    private moveGhost(): void {
        const ghost = this.ghost;
        if (!ghost) return;
        const w = ghost.offsetWidth || parseFloat(ghost.style.width) || 0;
        const h = ghost.offsetHeight || parseFloat(ghost.style.height) || 0;
        ghost.style.transform = `translate(${this.pointer.x - w / 2}px, ${this.pointer.y - h / 2}px) scale(1.1)`;
    }

    /** The button of the key at slot in the stacked pages, null when not drawn. */
    private keyElement(slot: KeySlot): HTMLElement | null {
        return this.root()?.querySelector<HTMLElement>(`.deck-keys__stack [data-page="${slot.page}"][data-key="${slot.key}"]`) ?? null;
    }

    private root(): HTMLElement | null {
        return this.rootRef.el;
    }

    /**
     * The drop target under the point x, y of the viewport, read from where
     * the pages and the slots sit, never from what is painted there (the
     * keys a move shifts slide under the finger): inside the visible part of
     * a page's grid, the nearest slot (slotAt); elsewhere on that page (its
     * header, its strip, touch points, LCD or dials, the space around its
     * grid), the page itself; null between pages or outside the scrolling
     * body. Only the page under the point has its slots read. current,
     * the target shown, is the slot slotAt keeps.
     */
    private targetAt(x: number, y: number, current: DropSpot | null): DropSpot | null {
        const root = this.root();
        const body = root?.querySelector<HTMLElement>(".deck-keys__body");
        if (!root || !body || !contains(body.getBoundingClientRect(), x, y)) return null;
        for (const pageEl of root.querySelectorAll<HTMLElement>(".deck-keys__stack > .deck-keys__page[data-page]")) {
            if (!contains(pageEl.getBoundingClientRect(), x, y)) continue;
            const grid = pageEl.querySelector<HTMLElement>(".deck-keys__grid");
            const page = Number(pageEl.dataset.page);
            const stick = current && current.page === page ? current.key : null;
            return { page, key: grid ? slotAt(grid, x, y, stick) : null };
        }
        return null;
    }

    /** The move the dragged key would make onto target, from the layout shown. */
    private moveFor(from: KeySlot, target: DropSpot): MoveResult | null {
        const layout = this.state.layout;
        if (!layout) return null;
        return target.key === null ? moveKeyToPage(layout, from, target.page) : moveKey(layout, from, { page: target.page, key: target.key });
    }

    /**
     * The dragged key over the point x, y: the drop target, its marker and
     * the keys sliding toward the slots the drop would give them, computed
     * again only when the target changes.
     */
    private hover(x: number, y: number): void {
        const from = this.state.drag;
        if (!from) return;
        const current = this.state.drop;
        const target = this.targetAt(x, y, current);
        if (target && current && target.page === current.page && target.key === current.key) return;
        if (!target) {
            if (current) {
                this.state.drop = null;
                this.state.slides = {};
            }
            return;
        }
        const result = this.moveFor(from, target);
        const ok = result?.ok === true;
        const before = !(target.page === from.page && target.key !== null && from.key < target.key);
        this.state.drop = { page: target.page, key: target.key, ok, before, refusal: result && !result.ok ? result : null };
        this.state.slides = ok && result.ok ? this.slidesFor(result) : {};
    }

    /** The transform that slides each key the move shifts from its slot toward its new one; the dragged key stays. */
    private slidesFor(result: Extract<MoveResult, { ok: true }>): Record<string, string> {
        const out: Record<string, string> = {};
        for (const m of result.moved.slice(1)) {
            const fromEl = this.keyElement(m.from);
            const toEl = this.keyElement(m.to);
            if (!fromEl) continue;
            if (!toEl) {
                // A page the move adds is not drawn yet: the key shrinks where it is.
                out[`${m.from.page}:${m.from.key}`] = "scale(0.6)";
                continue;
            }
            const a = restCentre(fromEl);
            const b = restCentre(toEl);
            out[`${m.from.page}:${m.from.key}`] = `translate(${Math.round(b.x - a.x)}px, ${Math.round(b.y - a.y)}px)`;
        }
        return out;
    }

    /**
     * While the finger is in the band at the top or the bottom of the
     * page, the page scrolls toward it, one step a frame; in the band at
     * the left or the right side of the grid in the finger's row (a grid
     * wider than the screen scrolls sideways), that grid scrolls toward
     * it. The scroll stops once nothing moves any more.
     */
    private edgeScroll(): void {
        if (this.scrollFrame !== 0 || typeof requestAnimationFrame !== "function") return;
        const step = () => {
            this.scrollFrame = 0;
            const body = this.root()?.querySelector<HTMLElement>(".deck-keys__body");
            if (!this.state.drag || !body) return;
            const { x, y } = this.pointer;
            const rect = body.getBoundingClientRect();
            let moved = scrollAxis(body, "scrollTop", edgeDelta(y, rect.top, rect.bottom));
            const row = this.gridScrollAt(y);
            if (row) {
                const r = row.getBoundingClientRect();
                moved = scrollAxis(row, "scrollLeft", edgeDelta(x, r.left, r.right)) || moved;
            }
            if (!moved) return;
            // The pages moved under the finger: the target is read again.
            this.hover(x, y);
            this.scrollFrame = requestAnimationFrame(step);
        };
        this.scrollFrame = requestAnimationFrame(step);
    }

    /** The scrolling box of the stacked grid whose rows span the height y of the viewport, null between grids. */
    private gridScrollAt(y: number): HTMLElement | null {
        const rows = this.root()?.querySelectorAll<HTMLElement>(".deck-keys__stack .deck-keys__grid-scroll") ?? [];
        for (const row of rows) {
            const r = row.getBoundingClientRect();
            if (y >= r.top && y <= r.bottom) return row;
        }
        return null;
    }

    /**
     * The key released over its target: the move is computed again from
     * the layout as it is then and saved like every edit (commit), the
     * layout before it kept for « Annuler »; a refused drop says why in the
     * alert line and changes nothing.
     */
    private async drop(): Promise<void> {
        const from = this.state.drag;
        const target = this.state.drop;
        // The click that follows the release, in the same gesture, selects nothing.
        this.dragEnded = true;
        setTimeout(() => { this.dragEnded = false; }, CLICK_AFTER_DRAG_MS);
        if (!from || !target) {
            this.endDrag();
            return;
        }
        if (!target.ok) {
            this.endDrag();
            if (target.refusal) this.refused(target.refusal);
            return;
        }
        this.detachDrag();
        this.settleDrag();
        await this.applyMove((layout) => (target.key === null
            ? moveKeyToPage(layout, from, target.page)
            : moveKey(layout, from, { page: target.page, key: target.key })));
        this.clearDrag();
    }

    /**
     * Applies move to the layout shown after the edits queued before it.
     * A refusal is said and changes nothing; null means move said itself
     * why nothing moves; a move that changes nothing is not saved; an
     * accepted move is saved and shown at the page the key went to, and
     * the snackbar offers to undo it.
     */
    private applyMove(move: (layout: DeckLayout) => MoveResult | null, follow = false): Promise<void> {
        return this.enqueue(async (model) => {
            const before = this.state.layout ?? this.layouts.layoutFor(model);
            const result = move(before);
            if (result === null) return;
            if (!result.ok) {
                this.refused(result);
                return;
            }
            if (result.layout === before) return;
            // The sliding keys stay where the move puts them until the new layout shows, in the same render.
            if (!(await this.commit({ ok: true, layout: result.layout }, () => result.at.page))) return;
            this.tick();
            this.offerUndo({ layout: before, text: this.moveText(result), from: result.moved[0]?.from ?? result.at, at: { ...result.at } });
            if (follow) {
                // The key stays selected where it went, its panel open, and keeps the focus.
                this.state.selected = result.at.key;
                this.focusSlot = { ...result.at };
            }
        });
    }

    /**
     * The selected key's slot as the queue reaches a move: the page shown
     * and the key selected then, after the moves queued before it; null
     * when no key, or an empty slot, is selected any more.
     */
    private selectedSlot(layout: DeckLayout): KeySlot | null {
        const key = this.state.selected;
        const page = this.state.pageIndex;
        if (key === null || layout.pages[page]?.keys[key] == null) return null;
        return { page, key };
    }

    /**
     * Moves the selected key by keyboard: a step in direction on its page
     * (stepSlot, page keys passed over), or to the first free slot of the
     * page before or after; the key stays selected where it goes. The
     * slot it moves from and the one it goes to are read when the move's
     * turn in the queue comes, so a press that comes before the move
     * before it is saved steps on from where that move left the key.
     * Whether a move was asked: false with no key selected, a sheet or a
     * drag open, or the live view shown.
     */
    keyboardMove(direction: StepDirection | "page_before" | "page_after"): boolean {
        const k = this.state.selected;
        if (k === null || !this.state.layout || this.state.loading || this.state.sheet || this.state.picker || this.state.drag || this.liveShown()) return false;
        if (this.keyAt(k) === null) return false;
        this.state.swapFrom = null;
        void this.applyMove((l) => {
            const from = this.selectedSlot(l);
            if (from === null) return null;
            if (direction === "page_before" || direction === "page_after") {
                const page = from.page + (direction === "page_before" ? -1 : 1);
                if (page < 0 || page >= l.pages.length) return { ok: false, error: "page" };
                return moveKeyToPage(l, from, page);
            }
            const to = stepSlot(l, from, direction);
            if (to === null) {
                this.state.status = "";
                this.state.error = this.t("streamdeck.keys.move_edge");
                return null;
            }
            return moveKey(l, from, to);
        }, true);
        return true;
    }

    openMoveSheet(): void {
        if (this.state.loading || this.state.selected === null || this.selectedKey() === null) return;
        this.state.swapFrom = null;
        this.state.sheet = "move";
    }

    /**
     * The move sheet of the selected key: the four steps (each disabled at
     * the page's edge, where stepSlot gives none), then every other page,
     * for its first free slot.
     */
    private moveSheetView(): SheetView {
        const layout = this.state.layout;
        const k = this.state.selected ?? 0;
        const from: KeySlot = { page: this.state.pageIndex, key: k };
        const step = (dir: StepDirection, label: string, icon: string): SheetAction => {
            const row: SheetAction = { id: MOVE_CHOICE + dir, label, icon };
            if (!layout || stepSlot(layout, from, dir) === null) {
                row.disabled = true;
                row.hint = this.t("streamdeck.keys.move_edge_hint");
            }
            return row;
        };
        const pages = this.pageEntries()
            .filter((entry) => entry.index !== this.state.pageIndex)
            .map((entry): SheetAction => ({
                id: MOVE_PAGE_CHOICE + entry.index,
                label: this.t("streamdeck.keys.move_to_page", { page: entry.label }),
                icon: ICON_GLYPHS.page,
                hint: this.t("streamdeck.keys.move_to_page_hint"),
            }));
        const groups: SheetGroup[] = [{
            title: null,
            actions: [
                step("left", this.t("streamdeck.keys.move_left"), "⬅️"),
                step("right", this.t("streamdeck.keys.move_right"), "➡️"),
                step("up", this.t("streamdeck.keys.move_up"), "⬆️"),
                step("down", this.t("streamdeck.keys.move_down"), "⬇️"),
            ],
        }];
        if (pages.length > 0) groups.push({ title: this.t("streamdeck.keys.move_pages"), actions: pages });
        return { title: this.t("streamdeck.keys.move_title", { key: k + 1 }), text: "", groups };
    }

    /** The row chosen in the move sheet, once the sheet has closed. */
    private chooseMove(id: string): void {
        if (id.startsWith(MOVE_PAGE_CHOICE)) {
            const page = Number(id.slice(MOVE_PAGE_CHOICE.length));
            if (!Number.isInteger(page) || this.state.selected === null) return;
            void this.applyMove((l) => {
                const from = this.selectedSlot(l);
                return from === null ? null : moveKeyToPage(l, from, page);
            }, true);
            return;
        }
        const dir = id.slice(MOVE_CHOICE.length);
        if (dir === "left" || dir === "right" || dir === "up" || dir === "down") this.keyboardMove(dir);
    }

    /** What the snackbar says of a move: where the key went, where a key pushed off went, a page added. */
    private moveText(result: Extract<MoveResult, { ok: true }>): string {
        let text = this.t("streamdeck.keys.move_done", { page: result.at.page + 1, key: result.at.key + 1 });
        const last = result.moved.at(-1);
        if (result.moved.length > 1 && last && last.to.page !== result.at.page) {
            text += " " + this.t("streamdeck.keys.move_pushed", { page: last.to.page + 1, key: last.to.key + 1 });
        }
        if (result.addedPage) text += " " + this.t("streamdeck.keys.move_added_page");
        return text;
    }

    /**
     * The snackbar offers undo for UNDO_MS; any other layout kept before
     * then takes it away (shown). Time running out during a drag leaves it
     * until the drag ends (settleDrag): the body never shrinks under the
     * finger.
     */
    private offerUndo(undo: UndoMove): void {
        clearTimeout(this.undoTimer);
        this.undoExpired = false;
        this.state.undo = undo;
        this.undoTimer = setTimeout(() => {
            if (this.unmounted) return;
            if (this.state.drag) this.undoExpired = true;
            else this.state.undo = null;
        }, UNDO_MS);
    }

    private dropUndo(): void {
        clearTimeout(this.undoTimer);
        this.undoTimer = undefined;
        this.undoExpired = false;
        if (this.state.undo !== null) this.state.undo = null;
    }

    /**
     * « Annuler »: the layout before the last move comes back, saved like
     * any edit, at the page shown. A selection on the moved key follows it
     * back to its old slot when that slot is on the page shown; any other
     * selection goes, since the keys shift back under it.
     */
    undoMove(): Promise<void> {
        const undo = this.state.undo;
        this.dropUndo();
        if (!undo) return Promise.resolve();
        return this.enqueue(async (model) => {
            if (undo.layout.model !== model) return;
            const page = this.state.pageIndex;
            const onMoved = this.state.selected === undo.at.key && page === undo.at.page;
            if (!(await this.commit({ ok: true, layout: undo.layout }, () => page))) return;
            this.state.status = this.t("streamdeck.keys.undone");
            if (onMoved && undo.from.page === this.state.pageIndex) {
                this.state.swapFrom = null;
                this.state.selected = undo.from.key;
                this.focusSlot = { ...undo.from };
            } else {
                this.unselect();
            }
        });
    }

    /** What the drag's live region says: the key lifted, then where it would land. */
    dragText(): string {
        const from = this.state.drag;
        if (!from) return "";
        const drop = this.state.drop;
        // Over its own slot, as over nothing: the key would land where it is.
        if (!drop || (drop.page === from.page && drop.key === from.key)) {
            return this.t("streamdeck.keys.drag_lifted", { page: from.page + 1, key: from.key + 1 });
        }
        if (!drop.ok) return drop.refusal ? this.errorText(drop.refusal) : "";
        if (drop.key === null) return this.t("streamdeck.keys.drag_over_page", { page: drop.page + 1 });
        return this.t("streamdeck.keys.drag_over", { page: drop.page + 1, key: drop.key + 1 });
    }

    /** Stops listening to the drag's pointer, its timer and the ghost; the marks stay until clearDrag. */
    private detachDrag(): void {
        const press = this.press;
        if (press) clearTimeout(press.timer);
        this.press = null;
        document.removeEventListener("pointermove", this.onDragMove);
        document.removeEventListener("pointerup", this.onDragUp);
        document.removeEventListener("pointercancel", this.onDragCancel);
        document.removeEventListener("touchmove", this.onTouchMove);
        document.removeEventListener("contextmenu", this.onContextMenu);
        if (this.scrollFrame !== 0 && typeof cancelAnimationFrame === "function") cancelAnimationFrame(this.scrollFrame);
        this.scrollFrame = 0;
        this.ghost?.remove();
        this.ghost = null;
    }

    /** The lifted key, its marker and the sliding keys go. */
    private clearDrag(): void {
        if (this.unmounted) return;
        this.state.drag = null;
        this.state.drop = null;
        this.state.slides = {};
    }

    /**
     * What a lift leaves as it was, done once the drag ends: the key panel
     * and the swap close, the alert line empties, and a snackbar whose
     * time ran out during the drag goes.
     */
    private settleDrag(): void {
        this.unselect();
        this.state.error = "";
        if (this.undoExpired) this.dropUndo();
    }

    /** Ends a press or a drag without moving anything. */
    private endDrag(): void {
        const lifted = this.state.drag !== null;
        this.detachDrag();
        if (lifted && !this.unmounted) this.settleDrag();
        this.clearDrag();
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
        if (view !== this.state.view) {
            this.unselect();
            this.livePad.stop();
        }
        this.state.view = view;
        this.rememberView();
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
        const shownPage = page === null ? undefined : this.state.layout?.pages[page];
        const keys = Array.from({ length: count }, (_, index): LiveKeyView => {
            const known = record?.keys.has(index) ?? false;
            const src = record?.keys.get(index) ?? null;
            const state = !known
                ? this.t("streamdeck.keys.live_key_unknown")
                : src === null ? this.t("streamdeck.keys.live_key_black") : this.t("streamdeck.keys.live_key_shown");
            const row = Math.floor(index / grid.cols) + 1;
            const col = (index % grid.cols) + 1;
            const action = shownPage ? this.actionName(shownPage.keys[index] ?? null) : this.t("streamdeck.keys.live_action_unknown");
            const where = this.t("streamdeck.keys.live_key", { key: index + 1, row, col, state });
            return { index, src, unknown: !known, aria: this.t("streamdeck.keys.live_press", { action, where }) };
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

    // ── Pressing the live deck ──────────────────────────────────────────────

    /** Follows the pointer of a gesture on the live deck until it lifts. */
    private attachLive(): void {
        if (!this.livePad.active()) return;
        document.addEventListener("pointermove", this.onLiveMove);
        document.addEventListener("pointerup", this.onLiveUp);
        document.addEventListener("pointercancel", this.onLiveCancel);
        document.addEventListener("contextmenu", this.onLiveContextMenu);
    }

    private detachLive(): void {
        document.removeEventListener("pointermove", this.onLiveMove);
        document.removeEventListener("pointerup", this.onLiveUp);
        document.removeEventListener("pointercancel", this.onLiveCancel);
        document.removeEventListener("contextmenu", this.onLiveContextMenu);
    }

    /** A gesture ended: the click its lift brings is not a second press. */
    private liveGestureEnded(): void {
        if (this.livePad.active()) return;
        this.liveClickUntil = Date.now() + CLICK_AFTER_DRAG_MS;
        this.detachLive();
    }

    /** Whether a click on the live deck follows a press already sent, by a finger or the keyboard. */
    private liveClickHandled(): boolean {
        return Date.now() < this.liveClickUntil || this.livePad.active();
    }

    /** Whether ev is a press the live deck takes: the main pointer, a mouse's main button. */
    private livePointer(ev: PointerEvent): boolean {
        return ev.isPrimary !== false && !(ev.pointerType === "mouse" && ev.button !== 0);
    }

    /**
     * Whether the controller refuses a key or touch-point press from the
     * screen now (the plugin runs the keys); the status line says why
     * while it does, and drops that word at the first press it takes.
     */
    private liveRefused(): boolean {
        const refused = this.decks?.screenPressesRefused?.() ?? false;
        const why = this.t("streamdeck.keys.live_refused");
        if (refused) this.state.status = why;
        else if (this.state.status === why) this.state.status = "";
        return refused;
    }

    /** A finger down on a live key: a tap presses it, a hold holds it, a move scrolls (deckLivePad). */
    onLiveKeyDown(ev: PointerEvent, key: number): void {
        if (!this.livePointer(ev)) return;
        this.livePad.keyDown(ev.pointerId, key, ev.clientX, ev.clientY);
        this.attachLive();
    }

    /** Enter or Space presses a live key, Shift with either holds it. */
    onLiveKeyKeydown(ev: KeyboardEvent, key: number): void {
        if ((ev.key !== "Enter" && ev.key !== " ") || ev.altKey || ev.ctrlKey || ev.metaKey) return;
        ev.preventDefault();
        this.liveClickUntil = Date.now() + CLICK_AFTER_DRAG_MS;
        if (!ev.repeat) this.livePad.keyPress(key, ev.shiftKey);
    }

    /** A click no finger or key sent (a screen reader's activation): a short press. */
    onLiveKeyClick(key: number): void {
        if (!this.liveClickHandled()) this.livePad.keyPress(key, false);
    }

    /** A tap on a live Neo touch point, the keyboard's activation included. */
    onLiveTouch(index: number): void {
        this.livePad.touch(index);
    }

    liveTouchClass(side: "left" | "right", index: number): string {
        return `deck-keys__touch--${side}` + (this.state.livePressed === `touch:${index}` ? " deck-keys__live--pressed" : "");
    }

    /** A finger down on a live dial: a drag turns it, a tap presses it. */
    onLiveDialDown(ev: PointerEvent, dial: number): void {
        if (!this.livePointer(ev)) return;
        const box = (ev.currentTarget as HTMLElement).getBoundingClientRect();
        this.livePad.dialDown(ev.pointerId, dial, ev.clientX, ev.clientY, { x: box.left + box.width / 2, y: box.top + box.height / 2 });
        this.attachLive();
    }

    /** The arrows turn a live dial one tick, Enter or Space presses it. */
    onLiveDialKeydown(ev: KeyboardEvent, dial: number): void {
        if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
        const step = DIAL_ARROWS[ev.key];
        if (step !== undefined) {
            ev.preventDefault();
            this.livePad.dialStep(dial, step);
            return;
        }
        if (ev.key !== "Enter" && ev.key !== " ") return;
        ev.preventDefault();
        this.liveClickUntil = Date.now() + CLICK_AFTER_DRAG_MS;
        if (!ev.repeat) this.livePad.dialPress(dial);
    }

    onLiveDialClick(dial: number): void {
        if (!this.liveClickHandled()) this.livePad.dialPress(dial);
    }

    /** A finger down on the live strip: a tap, a hold or a swipe, told at the lift. */
    onLiveLcdDown(ev: PointerEvent): void {
        if (!this.livePointer(ev)) return;
        const box = (ev.currentTarget as HTMLElement).getBoundingClientRect();
        this.livePad.lcdDown(ev.pointerId, ev.clientX, ev.clientY, { left: box.left, top: box.top, width: box.width, height: box.height });
        this.attachLive();
    }

    /** Enter or Space touches the live strip, Shift with either holds it; the side arrows swipe it. */
    onLiveLcdKeydown(ev: KeyboardEvent): void {
        if (ev.altKey || ev.ctrlKey || ev.metaKey) return;
        if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
            ev.preventDefault();
            this.livePad.lcdSwipe(ev.key === "ArrowRight" ? 1 : -1);
            return;
        }
        if (ev.key !== "Enter" && ev.key !== " ") return;
        ev.preventDefault();
        this.liveClickUntil = Date.now() + CLICK_AFTER_DRAG_MS;
        if (!ev.repeat) this.livePad.lcdTap(ev.shiftKey);
    }

    onLiveLcdClick(): void {
        if (!this.liveClickHandled()) this.livePad.lcdTap(false);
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
                press: this.t(side === "left" ? "streamdeck.keys.live_touch_left" : "streamdeck.keys.live_touch_right", { action }),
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

    private reasonOf(error: MoveError): string {
        switch (error) {
            case "pinned": return this.t("streamdeck.keys.error.pinned");
            case "page_full": return this.t("streamdeck.keys.error.page_full");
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

