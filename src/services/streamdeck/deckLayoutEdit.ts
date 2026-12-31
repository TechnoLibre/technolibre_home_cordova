/**
 * The key editor's operations on a layout. Each takes a layout and gives
 * back either a new layout that validateLayout accepts, or a refusal; the
 * layout it was given is never changed, so a refused edit leaves the
 * editor, the store and the deck as they were.
 *
 * The page operations keep the rule of validateLayout that, with several
 * pages, every page has a page key leaving it and the page keys lead back
 * to page 0 from every page: addPage places the page keys that rule
 * needs, removePage and movePage carry the page_go keys along, and an
 * operation whose result still breaks the rule is refused with page_exit,
 * naming the page that would be stuck. The key operations (setKey,
 * setAction, swapKeys) are refused the same way when they take away a
 * page's last way out or its way back to page 0.
 */
import type { DeckModel } from "../../plugins/streamDeckPlugin";
import {
    exitsPage,
    type DeckIconId,
    type DeckKey,
    type DeckLayout,
    type DeckPage,
    type LayoutCheck,
    type LayoutError,
    MAX_PAGES,
    validateLayout,
} from "./deckLayout";
import { keyCountOf } from "./deckModels";
import { type AlbumSlotSource, buildProfile, type ProfileId } from "./deckProfiles";

export type EditError = LayoutError | "max_pages" | "last_page" | "no_free_key";

export type EditResult =
    | { ok: true; layout: DeckLayout }
    | { ok: false; error: EditError; page?: number; key?: number };

const NEXT_PAGE: DeckKey = { action: "page_next" };

function refuse(error: EditError, page?: number, key?: number): EditResult {
    if (page === undefined) return { ok: false, error };
    return key === undefined ? { ok: false, error, page } : { ok: false, error, page, key };
}

/** The result of validateLayout on the layout of model made of pages. */
function checked(model: DeckModel, pages: DeckPage[]): LayoutCheck {
    return validateLayout({ v: 1, model, pages });
}

/** A page of the same name holding keys; the keys themselves are shared, never changed in place. */
function withKeys(page: DeckPage, keys: (DeckKey | null)[]): DeckPage {
    return page.name === undefined ? { keys } : { name: page.name, keys };
}

function inRange(i: number, count: number): boolean {
    return Number.isInteger(i) && i >= 0 && i < count;
}

/**
 * The pages with each page_go key retargeted by target: a number is its
 * new page, null turns the key into a plain page_next, without the icon
 * and the label it had for its former page.
 */
function retarget(pages: readonly DeckPage[], target: (page: number) => number | null): DeckPage[] {
    return pages.map((page) => withKeys(page, page.keys.map((key) => {
        if (key === null || key.action !== "page_go") return key;
        const to = target(key.page);
        return to === null ? NEXT_PAGE : { ...key, page: to };
    })));
}

/**
 * The index where a page key goes on keys: the last key when it is
 * empty, else the highest empty key; null when every key is taken.
 */
function freeKeyFor(keys: readonly (DeckKey | null)[]): number | null {
    for (let k = keys.length - 1; k >= 0; k--) {
        if (keys[k] === null) return k;
    }
    return null;
}

/**
 * Appends a page whose last key is page_next, the rest empty, then puts
 * page_next on every page that has no key leaving it (a single page has
 * none). Refused at MAX_PAGES pages, and with no_free_key when such a
 * page has no empty key to take it.
 */
export function addPage(layout: DeckLayout): EditResult {
    if (layout.pages.length >= MAX_PAGES) return refuse("max_pages");
    const keyCount = keyCountOf(layout.model);
    const added: (DeckKey | null)[] = new Array<DeckKey | null>(keyCount).fill(null);
    added[keyCount - 1] = NEXT_PAGE;
    const pages: DeckPage[] = [...layout.pages.map((page) => withKeys(page, [...page.keys])), { keys: added }];
    for (let p = 0; p < pages.length; p++) {
        const keys = pages[p].keys;
        if (keys.some((key) => exitsPage(key, p))) continue;
        const free = freeKeyFor(keys);
        if (free === null) return refuse("no_free_key", p);
        keys[free] = NEXT_PAGE;
    }
    return checked(layout.model, pages);
}

/**
 * Removes page p. A page_go key that led to it becomes page_next, one
 * that led to a later page follows that page down by one. The last page
 * is never removed.
 */
export function removePage(layout: DeckLayout, p: number): EditResult {
    if (!inRange(p, layout.pages.length)) return refuse("page");
    if (layout.pages.length === 1) return refuse("last_page");
    const rest = layout.pages.filter((_, i) => i !== p);
    return checked(layout.model, retarget(rest, (to) => (to === p ? null : to > p ? to - 1 : to)));
}

/** Moves page from to index to; every page_go key keeps leading to the page it led to. */
export function movePage(layout: DeckLayout, from: number, to: number): EditResult {
    const count = layout.pages.length;
    if (!inRange(from, count) || !inRange(to, count)) return refuse("page");
    const order = layout.pages.map((_, i) => i);
    const [moved] = order.splice(from, 1);
    order.splice(to, 0, moved);
    const newIndex = new Array<number>(count);
    order.forEach((old, i) => (newIndex[old] = i));
    return checked(layout.model, retarget(order.map((old) => layout.pages[old]), (old) => newIndex[old]));
}

/** Names page p; a name blank after trim removes the page's name. */
export function renamePage(layout: DeckLayout, p: number, name: string): EditResult {
    if (!inRange(p, layout.pages.length)) return refuse("page");
    const text = name.trim();
    const pages = layout.pages.map((page, i) => {
        if (i !== p) return page;
        return text === "" ? { keys: page.keys } : { name: text, keys: page.keys };
    });
    return checked(layout.model, pages);
}

/** The layout with key k of page p replaced by key, null for an empty key. */
export function setKey(layout: DeckLayout, p: number, k: number, key: DeckKey | null): EditResult {
    if (!inRange(p, layout.pages.length)) return refuse("page");
    if (!inRange(k, keyCountOf(layout.model))) return refuse("key_count", p);
    const pages = layout.pages.map((page, i) => {
        if (i !== p) return page;
        const keys = [...page.keys];
        keys[k] = key;
        return withKeys(page, keys);
    });
    return checked(layout.model, pages);
}

/** Whether a and b do the same thing: the same action, on the same album or page. */
function sameTarget(a: DeckKey, b: DeckKey): boolean {
    if (a.action === "media_album" && b.action === "media_album") {
        return a.album.rootId === b.album.rootId && a.album.relPath === b.album.relPath && a.album.name === b.album.name;
    }
    if (a.action === "page_go" && b.action === "page_go") return a.page === b.page;
    return a.action === b.action;
}

/** key without its icon and label: the bare action, with its album or page. */
function bare(key: DeckKey): DeckKey {
    switch (key.action) {
        case "media_album": return { action: "media_album", album: { ...key.album } };
        case "page_go": return { action: "page_go", page: key.page };
        default: return { action: key.action };
    }
}

/**
 * The layout with key k of page p doing what key does. A key that already
 * does it (same action, same album or page) stays as it is, its icon and
 * label kept; any other change starts from the bare action, without an
 * icon or a label, since those described what the key did before. null
 * empties the key.
 */
export function setAction(layout: DeckLayout, p: number, k: number, key: DeckKey | null): EditResult {
    if (!inRange(p, layout.pages.length) || !inRange(k, keyCountOf(layout.model))) return setKey(layout, p, k, key);
    const current = layout.pages[p].keys[k];
    if (key !== null && current !== null && sameTarget(current, key)) return setKey(layout, p, k, current);
    return setKey(layout, p, k, key === null ? null : bare(key));
}

/** A change of a key's look: an icon (null for the action's default) or a label ("" or blank removes it). */
export type KeyLookChange = { icon: DeckIconId | null } | { label: string };

/**
 * The layout with the icon or the label of key k of page p changed. A
 * label is trimmed, and validateLayout bounds it. An empty key has no
 * look: it is refused with action.
 */
export function setKeyLook(layout: DeckLayout, p: number, k: number, change: KeyLookChange): EditResult {
    if (!inRange(p, layout.pages.length) || !inRange(k, keyCountOf(layout.model))) return setKey(layout, p, k, null);
    const current = layout.pages[p].keys[k];
    if (current === null) return refuse("action", p, k);
    const next: DeckKey = { ...current };
    if ("icon" in change) {
        if (change.icon === null) delete next.icon;
        else next.icon = change.icon;
    } else {
        const text = change.label.trim();
        if (text === "") delete next.label;
        else next.label = text;
    }
    return setKey(layout, p, k, next);
}

/** The layout with keys a and b of page p exchanged. */
export function swapKeys(layout: DeckLayout, p: number, a: number, b: number): EditResult {
    if (!inRange(p, layout.pages.length)) return refuse("page");
    const keyCount = keyCountOf(layout.model);
    if (!inRange(a, keyCount) || !inRange(b, keyCount)) return refuse("key_count", p);
    const pages = layout.pages.map((page, i) => {
        if (i !== p) return page;
        const keys = [...page.keys];
        [keys[a], keys[b]] = [keys[b], keys[a]];
        return withKeys(page, keys);
    });
    return checked(layout.model, pages);
}

/** The ready profile id on model, its album slots filled from albums in their order. */
export function applyProfile(id: ProfileId, model: DeckModel, albums: readonly AlbumSlotSource[]): EditResult {
    return validateLayout(buildProfile(id, model, albums));
}
