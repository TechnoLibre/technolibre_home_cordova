/**
 * Moving a key of a layout by insertion, as phone icons move: the key
 * dropped on a slot takes that slot, and the keys in its way shift by one
 * slot in the deck's order (row-major, key i at row ⌊i / cols⌋).
 *
 * - On the key's own page, the keys between its old slot and its new one
 *   shift toward the slot it left: forward when it moves back, back when
 *   it moves forward. The slot it left always ends the shift.
 * - On another page, the keys from the target slot on shift forward, and
 *   the page it came from keeps an empty slot where it was. A key pushed
 *   past the target page's last slot goes to the first empty slot of the
 *   pages after it, in their order; with none, a page is added at the end
 *   (addPage) and the key takes its first slot. At MAX_PAGES pages the
 *   move is refused with max_pages.
 * - An empty slot ends a shift: the key shifted onto it stays there, and
 *   the keys beyond do not move.
 * - The page keys (page_next, page_previous, page_go) are pinned: a shift
 *   passes over them, they never move by insertion, and a drop on one is
 *   refused with pinned. A page key can itself be moved.
 *
 * Like every edit of deckLayoutEdit, a move gives back a new layout that
 * validateLayout accepts, or a refusal; the layout given is never changed,
 * so keeping it is all an undo needs. A move whose result leaves a page
 * without a way out or a way back to page 0 is refused with page_exit,
 * a move that adds a page included: the new page never stands in for
 * the exit the move took away.
 */
import type { DeckKey, DeckLayout, DeckPage } from "./deckLayout";
import { MAX_PAGES, validateLayout } from "./deckLayout";
import { addPage, type EditError } from "./deckLayoutEdit";
import { DECK_GRIDS, keyCountOf } from "./deckModels";

/** A key's place: its page and its index on the page, both 0-based. */
export interface KeySlot {
    page: number;
    key: number;
}

/** A key that moved, from its old slot to its new one. */
export interface KeyMove {
    from: KeySlot;
    to: KeySlot;
}

export type MoveError = EditError | "pinned" | "page_full";

export type MoveResult =
    | {
        ok: true;
        layout: DeckLayout;
        /** Where the moved key ended. */
        at: KeySlot;
        /** The moved key first, then each key the shift moved, in shift order; empty when nothing moved. */
        moved: KeyMove[];
        /** A page was added at the end for the key pushed off the last one. */
        addedPage: boolean;
    }
    | { ok: false; error: MoveError; page?: number; key?: number };

type MoveFailure = Extract<MoveResult, { ok: false }>;

export type StepDirection = "left" | "right" | "up" | "down";

function refuse(error: MoveError, page?: number, key?: number): MoveFailure {
    if (page === undefined) return { ok: false, error };
    return key === undefined ? { ok: false, error, page } : { ok: false, error, page, key };
}

/** Whether key is a page key: pinned, it never moves by insertion. */
export function isPinned(key: DeckKey | null): boolean {
    return key !== null && (key.action === "page_next" || key.action === "page_previous" || key.action === "page_go");
}

function inRange(i: number, count: number): boolean {
    return Number.isInteger(i) && i >= 0 && i < count;
}

/** The refusal of a slot outside layout, null for a slot inside it. */
function slotError(layout: DeckLayout, slot: KeySlot): MoveFailure | null {
    if (!inRange(slot.page, layout.pages.length)) return refuse("page");
    if (!inRange(slot.key, keyCountOf(layout.model))) return refuse("key_count", slot.page);
    return null;
}

function same(a: KeySlot, b: KeySlot): boolean {
    return a.page === b.page && a.key === b.key;
}

/** The lowest empty slot of keys, null when none is. */
function firstFree(keys: readonly (DeckKey | null)[]): number | null {
    const i = keys.indexOf(null);
    return i < 0 ? null : i;
}

/**
 * Moves the key at from so that it takes slot to, as the module comment
 * says. A key dropped on itself gives back the layout given, nothing
 * moved; an empty slot cannot be moved (action).
 */
export function moveKey(layout: DeckLayout, from: KeySlot, to: KeySlot): MoveResult {
    const bad = slotError(layout, from) ?? slotError(layout, to);
    if (bad) return bad;
    const key = layout.pages[from.page].keys[from.key];
    if (key === null) return refuse("action", from.page, from.key);
    if (same(from, to)) return { ok: true, layout, at: { ...to }, moved: [], addedPage: false };
    if (isPinned(layout.pages[to.page].keys[to.key])) return refuse("pinned", to.page, to.key);

    // Working copies of the key arrays; the keys themselves are shared, never changed in place.
    const pages: (DeckKey | null)[][] = layout.pages.map((p) => [...p.keys]);
    pages[from.page][from.key] = null;
    const moved: KeyMove[] = [];
    const keys = pages[to.page];
    const step = to.page === from.page && from.key < to.key ? -1 : 1;
    let carry: DeckKey | null = key;
    let carryFrom: KeySlot = from;
    for (let s = to.key; s >= 0 && s < keys.length && carry !== null; s += step) {
        if (s !== to.key && isPinned(keys[s])) continue;
        const out: DeckKey | null = keys[s];
        keys[s] = carry;
        moved.push({ from: carryFrom, to: { page: to.page, key: s } });
        carry = out;
        carryFrom = { page: to.page, key: s };
    }

    let addedPage = false;
    let named: DeckPage[] | null = null;
    if (carry !== null) {
        // Only a forward shift on another page runs out of slots: the slot the key left ends any other.
        const p = pages.findIndex((later, i) => i > to.page && firstFree(later) !== null);
        if (p >= 0) {
            const free = firstFree(pages[p]) ?? 0;
            pages[p][free] = carry;
            moved.push({ from: carryFrom, to: { page: p, key: free } });
        } else {
            if (layout.pages.length >= MAX_PAGES) return refuse("max_pages");
            const working: DeckLayout = { v: 1, model: layout.model, pages: layout.pages.map((pg, i) => withKeys(pg, pages[i])) };
            // addPage gives a page_next to any page left without a way out; the pages as the
            // move leaves them are checked first, so that a lost exit is refused, not replaced.
            // The key set aside is never a page key: a shift passes over them.
            const exits = validateLayout(working);
            if (!exits.ok) return exits;
            const grown = addPage(working);
            if (!grown.ok) return grown;
            const last = grown.layout.pages.length - 1;
            const lastKeys = [...grown.layout.pages[last].keys];
            const free = firstFree(lastKeys) ?? 0;
            lastKeys[free] = carry;
            moved.push({ from: carryFrom, to: { page: last, key: free } });
            named = grown.layout.pages.map((pg, i) => (i === last ? withKeys(pg, lastKeys) : pg));
            addedPage = true;
        }
    }
    named ??= layout.pages.map((pg, i) => withKeys(pg, pages[i]));

    const check = validateLayout({ v: 1, model: layout.model, pages: named });
    if (!check.ok) return check;
    return { ok: true, layout: check.layout, at: { ...to }, moved, addedPage };
}

/** A page of the same name holding keys. */
function withKeys(page: DeckPage, keys: (DeckKey | null)[]): DeckPage {
    return page.name === undefined ? { keys } : { name: page.name, keys };
}

/**
 * Moves the key at from to the first empty slot of page: a drop on a
 * page rather than on one of its keys. Refused with page_full when the
 * page has none; on its own page, nothing moves.
 */
export function moveKeyToPage(layout: DeckLayout, from: KeySlot, page: number): MoveResult {
    const bad = slotError(layout, from);
    if (bad) return bad;
    if (!inRange(page, layout.pages.length)) return refuse("page");
    if (page === from.page) return moveKey(layout, from, from);
    const free = firstFree(layout.pages[page].keys);
    if (free === null) return refuse("page_full", page);
    return moveKey(layout, from, { page, key: free });
}

/**
 * The slot a keyboard move of the key at slot goes to: the next slot in
 * direction on the same page, passing over the page keys, which a key
 * never takes by insertion; null at the page's edge, where a row never
 * wraps to the next.
 */
export function stepSlot(layout: DeckLayout, slot: KeySlot, direction: StepDirection): KeySlot | null {
    if (slotError(layout, slot)) return null;
    const { rows, cols } = DECK_GRIDS[layout.model];
    const keys = layout.pages[slot.page].keys;
    let row = Math.floor(slot.key / cols);
    let col = slot.key % cols;
    for (;;) {
        if (direction === "left") col--;
        else if (direction === "right") col++;
        else if (direction === "up") row--;
        else row++;
        if (row < 0 || row >= rows || col < 0 || col >= cols) return null;
        const key = row * cols + col;
        if (!isPinned(keys[key])) return { page: slot.page, key };
    }
}
