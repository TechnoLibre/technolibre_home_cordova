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
 * naming the page that would be stuck.
 */
import type { DeckModel } from "../../plugins/streamDeckPlugin";
import {
    exitsPage,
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

function refuse(error: EditError, page?: number): EditResult {
    return page === undefined ? { ok: false, error } : { ok: false, error, page };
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
