/**
 * The layout of a Stream Deck model's keys: one to MAX_PAGES pages, each
 * holding exactly one entry per key of the model's grid. An entry is null
 * (an empty key) or an action from the closed list DECK_ACTIONS, with the
 * parameters that action needs, an optional icon from ICON_IDS and an
 * optional label. Page and key indexes are 0-based; key i is row
 * ⌊i / cols⌋, column i mod cols, as the deck numbers its keys.
 *
 * A layout's text comes from storage or from a paste, so it is external
 * input: validateLayout checks it whole before any use, and refuses it at
 * the first rule it breaks, naming the page and key at fault. What it
 * returns is a fresh copy built field by field, which carries no property
 * the format does not name. A property set to undefined counts as absent,
 * as JSON.stringify drops it.
 *
 * An album is named as a media tag names it: root id, relative path and
 * the album name cut by cutMediaName, never a URI. albumRefFits holds the
 * reference to the rules of the media tag, its 512-byte bound included,
 * because an album key plays through the same native path as a tag.
 *
 * With several pages, every page has a page key that leaves it, and the
 * page keys lead back to page 0 from every page.
 */
import type { DeckModel } from "../../plugins/streamDeckPlugin";
import { encodeMediaTag, MEDIA_TAG_MAX_BYTES, type MediaTag, validMediaTag } from "../media/mediaTag";
import { isDeckModel, keyCountOf, sameGrid } from "./deckModels";

export const DECK_LAYOUT_VERSION = 1;
export const MAX_PAGES = 10;
/** UTF-16 units of a key label, after trim. */
export const MAX_LABEL = 24;
/** UTF-16 units of a page name, after trim. */
export const MAX_PAGE_NAME = 24;
/**
 * UTF-8 bytes of a layout's text, stored or pasted. It holds the largest
 * layout the other bounds allow: 10 pages of 32 album keys with 300-unit
 * paths.
 */
export const MAX_LAYOUT_BYTES = 524_288;

export const DECK_ACTIONS = [
    "note_new",
    "note_add_video",
    "note_add_audio",
    "note_add_location",
    "open_gallery",
    "open_media",
    "media_toggle",
    "media_next",
    "media_previous",
    "media_volume_down",
    "media_volume_up",
    "media_shuffle",
    "media_repeat",
    "media_album",
    "page_next",
    "page_previous",
    "page_go",
] as const;
export type DeckActionId = (typeof DECK_ACTIONS)[number];

export const ICON_IDS = [
    "note",
    "video",
    "audio",
    "place",
    "gallery",
    "library",
    "play_pause",
    "next",
    "previous",
    "volume_down",
    "volume_up",
    "shuffle",
    "repeat",
    "album",
    "music",
    "star",
    "heart",
    "bear",
    "moon",
    "sun",
    "page_next",
    "page_previous",
    "page",
    "home",
] as const;
export type DeckIconId = (typeof ICON_IDS)[number];

export const ICON_GLYPHS: Readonly<Record<DeckIconId, string>> = {
    note: "📝",
    video: "🎥",
    audio: "🎤",
    place: "📍",
    gallery: "🖼️",
    library: "📚",
    play_pause: "⏯️",
    next: "⏭️",
    previous: "⏮️",
    volume_down: "🔉",
    volume_up: "🔊",
    shuffle: "🔀",
    repeat: "🔁",
    album: "💿",
    music: "🎵",
    star: "⭐",
    heart: "❤️",
    bear: "🧸",
    moon: "🌙",
    sun: "☀️",
    page_next: "➡️",
    page_previous: "⬅️",
    page: "📄",
    home: "🏠",
};

export interface DeckAlbumRef {
    rootId: string;
    relPath: string;
    /** The album name, cut by cutMediaName. */
    name: string;
}

interface KeyLook {
    icon?: DeckIconId;
    label?: string;
}

export type DeckKey =
    | ({ action: Exclude<DeckActionId, "media_album" | "page_go"> } & KeyLook)
    | ({ action: "media_album"; album: DeckAlbumRef } & KeyLook)
    | ({ action: "page_go"; page: number } & KeyLook);

export interface DeckPage {
    name?: string;
    keys: (DeckKey | null)[];
}

export interface DeckLayout {
    v: 1;
    model: DeckModel;
    pages: DeckPage[];
}

export type LayoutError =
    | "json"
    | "too_large"
    | "shape"
    | "version"
    | "model"
    | "pages"
    | "page_name"
    | "key_count"
    | "action"
    | "album"
    | "page"
    | "icon"
    | "label"
    | "page_exit";

export type LayoutCheck =
    | { ok: true; layout: DeckLayout }
    | { ok: false; error: LayoutError; page?: number; key?: number };

type LayoutFailure = Extract<LayoutCheck, { ok: false }>;

const LAYOUT_FIELDS = ["v", "model", "pages"];
const PAGE_FIELDS = ["name", "keys"];
const KEY_FIELDS = ["action", "icon", "label"];
const ALBUM_FIELDS = ["rootId", "relPath", "name"];

function failure(error: LayoutError, page?: number, key?: number): LayoutFailure {
    const out: LayoutFailure = { ok: false, error };
    if (page !== undefined) out.page = page;
    if (key !== undefined) out.key = key;
    return out;
}

/**
 * No control character (U+0000 to U+001F, U+007F) and no lone surrogate.
 * Unlike the media tag's own check, a text that starts like `scheme://`
 * passes: a label is shown, never followed.
 */
export function isPlainText(s: string): boolean {
    for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if (c < 0x20 || c === 0x7f) return false;
        if (c >= 0xd800 && c <= 0xdbff) {
            const next = s.charCodeAt(i + 1);
            if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
            i++;
        } else if (c >= 0xdc00 && c <= 0xdfff) {
            return false;
        }
    }
    return true;
}

function utf8Bytes(s: string): number {
    return new TextEncoder().encode(s).length;
}

/** The media tag that plays ref: the whole album, from its saved position. */
export function albumTagOf(ref: DeckAlbumRef): MediaTag {
    return { action: "album", rootId: ref.rootId, relPath: ref.relPath, name: ref.name, file: null, mode: "continue" };
}

/**
 * Whether ref names an album the way a media tag may. validMediaTag does
 * not bound the size of the text, and the native MediaTag.parse refuses a
 * text over MEDIA_TAG_MAX_BYTES: a reference that passed validMediaTag
 * alone would be drawn as found and fail on every press. A long accented
 * path stays within the 300-unit path bound yet goes over 512 bytes.
 */
export function albumRefFits(ref: DeckAlbumRef): boolean {
    const tag = albumTagOf(ref);
    return validMediaTag(tag) && utf8Bytes(encodeMediaTag(tag)) <= MEDIA_TAG_MAX_BYTES;
}

/** An object written as `{…}`: not null, not an array, and of no class other than Object. */
function isRecord(value: unknown): value is Record<string, unknown> {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
    const proto: unknown = Object.getPrototypeOf(value);
    return proto === Object.prototype || proto === null;
}

/** The own keys of o whose value is not undefined; symbol keys always count. */
function presentKeys(o: Record<string, unknown>): (string | symbol)[] {
    return Reflect.ownKeys(o).filter((k) => typeof k === "symbol" || o[k] !== undefined);
}

/** Whether o has every key of required, and no key outside required and optional. */
function hasFields(o: Record<string, unknown>, required: readonly string[], optional: readonly string[]): boolean {
    const present = presentKeys(o);
    return present.every((k) => typeof k === "string" && (required.includes(k) || optional.includes(k)))
        && required.every((k) => present.includes(k));
}

function isAction(value: unknown): value is DeckActionId {
    return DECK_ACTIONS.some((a) => a === value);
}

function isIcon(value: unknown): value is DeckIconId {
    return ICON_IDS.some((i) => i === value);
}

/** The trimmed text when value is a string that is not blank, fits max units and is plain; else null. */
function boundedText(value: unknown, max: number): string | null {
    if (typeof value !== "string") return null;
    const text = value.trim();
    return text !== "" && text.length <= max && isPlainText(text) ? text : null;
}

/** Whether key leaves page: a next or previous page key, or a go-to key aimed at another page. */
export function exitsPage(key: DeckKey | null, page: number): boolean {
    if (key === null) return false;
    if (key.action === "page_next" || key.action === "page_previous") return true;
    return key.action === "page_go" && key.page !== page;
}

/** The page key leads to from page among count pages, wrapping around; null for any other key. */
export function pageTargets(key: DeckKey | null, page: number, count: number): number | null {
    if (key === null) return null;
    if (key.action === "page_next") return (page + 1) % count;
    if (key.action === "page_previous") return (page - 1 + count) % count;
    if (key.action === "page_go") return key.page;
    return null;
}

type KeyResult = { key: DeckKey | null } | { error: LayoutError };

/** value as an album reference with exactly rootId, relPath and name, that albumRefFits accepts; else null. */
function checkAlbum(value: unknown): DeckAlbumRef | null {
    if (!isRecord(value) || !hasFields(value, ALBUM_FIELDS, [])) return null;
    const { rootId, relPath, name } = value;
    if (typeof rootId !== "string" || typeof relPath !== "string" || typeof name !== "string") return null;
    const album = { rootId, relPath, name };
    return albumRefFits(album) ? album : null;
}

/** The icon and the trimmed label of raw, or the error of the first one out of bounds. */
function checkLook(raw: Record<string, unknown>): KeyLook | LayoutError {
    const look: KeyLook = {};
    if (raw.icon !== undefined) {
        if (!isIcon(raw.icon)) return "icon";
        look.icon = raw.icon;
    }
    if (raw.label !== undefined) {
        const label = boundedText(raw.label, MAX_LABEL);
        if (label === null) return "label";
        look.label = label;
    }
    return look;
}

/** raw as a key of a layout of pageCount pages: action, then fields, album, page, icon and label. */
function checkKey(raw: unknown, pageCount: number): KeyResult {
    if (raw === null) return { key: null };
    if (!isRecord(raw)) return { error: "shape" };
    const action = raw.action;
    if (!isAction(action)) return { error: "action" };
    const param = action === "media_album" ? ["album"] : action === "page_go" ? ["page"] : [];
    if (!hasFields(raw, ["action", ...param], KEY_FIELDS)) return { error: "shape" };

    if (action === "media_album") {
        const album = checkAlbum(raw.album);
        if (album === null) return { error: "album" };
        const look = checkLook(raw);
        return typeof look === "string" ? { error: look } : { key: { action, album, ...look } };
    }
    if (action === "page_go") {
        const page = raw.page;
        if (typeof page !== "number" || !Number.isInteger(page) || page < 0 || page >= pageCount) return { error: "page" };
        const look = checkLook(raw);
        return typeof look === "string" ? { error: look } : { key: { action, page, ...look } };
    }
    const look = checkLook(raw);
    return typeof look === "string" ? { error: look } : { key: { action, ...look } };
}

/** The lowest page with no exit, or from which the page keys never lead to page 0; null when none. */
function pageWithoutWayBack(pages: readonly DeckPage[]): number | null {
    const count = pages.length;
    const reachesHome = new Set<number>([0]);
    let grew = true;
    while (grew) {
        grew = false;
        pages.forEach((page, p) => {
            if (reachesHome.has(p)) return;
            if (page.keys.some((key) => {
                const target = pageTargets(key, p, count);
                return target !== null && reachesHome.has(target);
            })) {
                reachesHome.add(p);
                grew = true;
            }
        });
    }
    for (let p = 0; p < count; p++) {
        if (!pages[p].keys.some((key) => exitsPage(key, p)) || !reachesHome.has(p)) return p;
    }
    return null;
}

/** value as a DeckLayout, checked whole; the order of the checks is the order of the module comment's rules. */
export function validateLayout(value: unknown): LayoutCheck {
    if (!isRecord(value) || !hasFields(value, LAYOUT_FIELDS, [])) return failure("shape");
    if (value.v !== DECK_LAYOUT_VERSION) return failure("version");
    const model = value.model;
    if (typeof model !== "string" || !isDeckModel(model)) return failure("model");
    const rawPages = value.pages;
    if (!Array.isArray(rawPages) || rawPages.length === 0 || rawPages.length > MAX_PAGES) return failure("pages");

    const keyCount = keyCountOf(model);
    const pages: DeckPage[] = [];
    for (let p = 0; p < rawPages.length; p++) {
        const rawPage: unknown = rawPages[p];
        if (!isRecord(rawPage) || !hasFields(rawPage, ["keys"], PAGE_FIELDS)) return failure("shape", p);
        const page: DeckPage = { keys: [] };
        if (rawPage.name !== undefined) {
            const name = boundedText(rawPage.name, MAX_PAGE_NAME);
            if (name === null) return failure("page_name", p);
            page.name = name;
        }
        const rawKeys = rawPage.keys;
        if (!Array.isArray(rawKeys) || rawKeys.length !== keyCount) return failure("key_count", p);
        for (let k = 0; k < keyCount; k++) {
            const result = checkKey(rawKeys[k], rawPages.length);
            if ("error" in result) return failure(result.error, p, k);
            page.keys.push(result.key);
        }
        pages.push(page);
    }
    if (pages.length > 1) {
        const stuck = pageWithoutWayBack(pages);
        if (stuck !== null) return failure("page_exit", stuck);
    }
    return { ok: true, layout: { v: DECK_LAYOUT_VERSION, model, pages } };
}

/** text as a DeckLayout: refused as too large before it is parsed, then parsed and checked whole. */
export function parseLayoutText(text: string): LayoutCheck {
    // A UTF-16 unit takes at least one UTF-8 byte, so a longer text is too large without encoding it.
    if (text.length > MAX_LAYOUT_BYTES || utf8Bytes(text) > MAX_LAYOUT_BYTES) return failure("too_large");
    let parsed: unknown;
    try {
        parsed = JSON.parse(text);
    } catch {
        return failure("json");
    }
    return validateLayout(parsed);
}

function encodeKey(key: DeckKey | null): DeckKey | null {
    if (key === null) return null;
    const look: KeyLook = {};
    if (key.icon !== undefined) look.icon = key.icon;
    if (key.label !== undefined) look.label = key.label;
    if (key.action === "media_album") {
        const { rootId, relPath, name } = key.album;
        return { action: key.action, album: { rootId, relPath, name }, ...look };
    }
    if (key.action === "page_go") return { action: key.action, page: key.page, ...look };
    return { action: key.action, ...look };
}

/**
 * The text of layout, its keys in one order: `{v, model, pages: [{name?,
 * keys: [{action, album?: {rootId, relPath, name}, page?, icon?, label?} |
 * null]}]}`. For a layout validateLayout returned, parseLayoutText gives it
 * back.
 */
export function encodeLayout(layout: DeckLayout): string {
    const pages = layout.pages.map((page) => {
        const keys = page.keys.map(encodeKey);
        return page.name === undefined ? { keys } : { name: page.name, keys };
    });
    return JSON.stringify({ v: layout.v, model: layout.model, pages });
}

/**
 * layout for model: as it is for its own model, a checked copy for a model
 * of the same grid, refused with key_count for another grid.
 */
export function adoptModel(layout: DeckLayout, model: DeckModel): LayoutCheck {
    if (layout.model === model) return { ok: true, layout };
    if (!sameGrid(layout.model, model)) return failure("key_count");
    return validateLayout({ v: layout.v, model, pages: layout.pages });
}
