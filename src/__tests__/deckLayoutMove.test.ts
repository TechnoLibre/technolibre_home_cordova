import { describe, expect, it } from "vitest";
import type { DeckModel } from "../plugins/streamDeckPlugin";
import { type DeckKey, type DeckLayout, type DeckPage, encodeLayout, MAX_PAGES, validateLayout } from "../services/streamdeck/deckLayout";
import { isPinned, type MoveResult, moveKey, moveKeyToPage, stepSlot } from "../services/streamdeck/deckLayoutMove";
import { keyCountOf } from "../services/streamdeck/deckModels";

// The Mini: 2 rows of 3 keys, 6 keys a page, small enough to write pages out whole.
const MODEL: DeckModel = "mini";
const NEXT: DeckKey = { action: "page_next" };
const PREV: DeckKey = { action: "page_previous" };

/** A key told apart by its label: a plain note key. */
function k(label: string): DeckKey {
    return { action: "note_new", label };
}

/** A page written as letters, "_" for an empty key, ">" for page_next, "<" for page_previous. */
function page(spec: string, model: DeckModel = MODEL): DeckPage {
    const keys = spec.split(" ").map((s): DeckKey | null => {
        if (s === "_") return null;
        if (s === ">") return NEXT;
        if (s === "<") return PREV;
        return k(s);
    });
    if (keys.length !== keyCountOf(model)) throw new Error(`page of ${keys.length} keys: ${spec}`);
    return { keys };
}

function layoutOf(specs: string[], model: DeckModel = MODEL): DeckLayout {
    const check = validateLayout({ v: 1, model, pages: specs.map((s) => page(s, model)) });
    if (!check.ok) throw new Error(`refused: ${JSON.stringify(check)}`);
    return check.layout;
}

/** The pages of layout written back as letters. */
function specsOf(layout: DeckLayout): string[] {
    return layout.pages.map((p) => p.keys.map((key) => {
        if (key === null) return "_";
        if (key.action === "page_next") return ">";
        if (key.action === "page_previous") return "<";
        return key.label ?? "?";
    }).join(" "));
}

function validateOk(layout: DeckLayout): DeckLayout {
    const check = validateLayout(layout);
    if (!check.ok) throw new Error(`refused: ${JSON.stringify(check)}`);
    return check.layout;
}

function moved(result: MoveResult): DeckLayout {
    if (!result.ok) throw new Error(`refused: ${JSON.stringify(result)}`);
    return result.layout;
}

describe("deckLayoutMove — pinned keys", () => {
    it("pins the page keys only", () => {
        expect(isPinned(NEXT)).toBe(true);
        expect(isPinned(PREV)).toBe(true);
        expect(isPinned({ action: "page_go", page: 0 })).toBe(true);
        expect(isPinned(k("A"))).toBe(false);
        expect(isPinned({ action: "media_toggle" })).toBe(false);
        expect(isPinned(null)).toBe(false);
    });
});

describe("deckLayoutMove — on one page", () => {
    it("a key moved back takes its slot and the keys between slide forward", () => {
        const l = layoutOf(["A B C D E _"]);
        const r = moveKey(l, { page: 0, key: 3 }, { page: 0, key: 1 });
        expect(specsOf(moved(r))).toEqual(["A D B C E _"]);
        expect(r.ok && r.at).toEqual({ page: 0, key: 1 });
    });

    it("a key moved forward takes its slot and the keys between slide back", () => {
        const l = layoutOf(["A B C D E _"]);
        expect(specsOf(moved(moveKey(l, { page: 0, key: 0 }, { page: 0, key: 3 })))).toEqual(["B C D A E _"]);
    });

    it("moving a key to the next slot swaps the two", () => {
        const l = layoutOf(["A B C _ _ _"]);
        expect(specsOf(moved(moveKey(l, { page: 0, key: 1 }, { page: 0, key: 2 })))).toEqual(["A C B _ _ _"]);
    });

    it("a key dropped on an empty slot lands there and nothing else moves", () => {
        const l = layoutOf(["A B C _ _ _"]);
        const r = moveKey(l, { page: 0, key: 0 }, { page: 0, key: 4 });
        expect(specsOf(moved(r))).toEqual(["_ B C _ A _"]);
        expect(r.ok && r.moved).toEqual([{ from: { page: 0, key: 0 }, to: { page: 0, key: 4 } }]);
    });

    it("an empty slot stops a backward shift", () => {
        const l = layoutOf(["A B _ C D _"]);
        expect(specsOf(moved(moveKey(l, { page: 0, key: 4 }, { page: 0, key: 0 })))).toEqual(["D A B C _ _"]);
    });

    it("an empty slot stops a forward shift", () => {
        const l = layoutOf(["A B _ C D _"]);
        expect(specsOf(moved(moveKey(l, { page: 0, key: 0 }, { page: 0, key: 3 })))).toEqual(["_ B C A D _"]);
    });

    it("the shift skips a page key, which stays in its slot", () => {
        const l = layoutOf(["A > B C _ _"]);
        expect(specsOf(moved(moveKey(l, { page: 0, key: 3 }, { page: 0, key: 0 })))).toEqual(["C > A B _ _"]);
        const f = layoutOf(["A B > C _ _"]);
        expect(specsOf(moved(moveKey(f, { page: 0, key: 0 }, { page: 0, key: 3 })))).toEqual(["B C > A _ _"]);
    });

    it("lists every key that moved, from where to where", () => {
        const l = layoutOf(["A > B C _ _"]);
        const r = moveKey(l, { page: 0, key: 3 }, { page: 0, key: 0 });
        expect(r.ok && r.moved).toEqual([
            { from: { page: 0, key: 3 }, to: { page: 0, key: 0 } },
            { from: { page: 0, key: 0 }, to: { page: 0, key: 2 } },
            { from: { page: 0, key: 2 }, to: { page: 0, key: 3 } },
        ]);
        expect(r.ok && r.addedPage).toBe(false);
    });

    it("a page key can itself be moved, and the others shift round it", () => {
        const l = layoutOf(["A B > _ _ _"]);
        expect(specsOf(moved(moveKey(l, { page: 0, key: 2 }, { page: 0, key: 0 })))).toEqual(["> A B _ _ _"]);
    });

    it("a drop on a page key is refused", () => {
        const l = layoutOf(["A B > _ _ _"]);
        const r = moveKey(l, { page: 0, key: 0 }, { page: 0, key: 2 });
        expect(r).toEqual({ ok: false, error: "pinned", page: 0, key: 2 });
    });

    it("a key dropped on itself changes nothing and gives back the same layout", () => {
        const l = layoutOf(["A B C _ _ _"]);
        const r = moveKey(l, { page: 0, key: 1 }, { page: 0, key: 1 });
        expect(r.ok && r.layout).toBe(l);
        expect(r.ok && r.moved).toEqual([]);
    });

    it("an empty slot cannot be dragged", () => {
        const l = layoutOf(["A _ _ _ _ _"]);
        expect(moveKey(l, { page: 0, key: 3 }, { page: 0, key: 0 })).toEqual({ ok: false, error: "action", page: 0, key: 3 });
    });

    it("refuses slots outside the layout", () => {
        const l = layoutOf(["A _ _ _ _ _"]);
        expect(moveKey(l, { page: 1, key: 0 }, { page: 0, key: 0 })).toEqual({ ok: false, error: "page" });
        expect(moveKey(l, { page: 0, key: 0 }, { page: 0, key: 6 })).toEqual({ ok: false, error: "key_count", page: 0 });
        expect(moveKey(l, { page: 0, key: -1 }, { page: 0, key: 0 })).toEqual({ ok: false, error: "key_count", page: 0 });
    });
});

describe("deckLayoutMove — across pages", () => {
    it("a key dropped on another page takes its slot, the following keys shift and the source keeps a hole", () => {
        const l = layoutOf(["A B _ _ _ >", "C D _ _ _ <"]);
        const r = moveKey(l, { page: 0, key: 0 }, { page: 1, key: 0 });
        expect(specsOf(moved(r))).toEqual(["_ B _ _ _ >", "A C D _ _ <"]);
        expect(r.ok && r.at).toEqual({ page: 1, key: 0 });
    });

    it("a full target page pushes its last movable key to the first free slot of the next page", () => {
        const l = layoutOf(["X _ _ _ _ >", "A B C D E >", "_ F _ _ _ >"]);
        const r = moveKey(l, { page: 0, key: 0 }, { page: 1, key: 1 });
        expect(specsOf(moved(r))).toEqual(["_ _ _ _ _ >", "A X B C D >", "E F _ _ _ >"]);
        expect(r.ok && r.moved.at(-1)).toEqual({ from: { page: 1, key: 4 }, to: { page: 2, key: 0 } });
    });

    it("the cascade passes over a full page to the next one with a free slot", () => {
        const l = layoutOf(["X _ _ _ _ >", "A B C D E >", "F G H I J >", "_ _ _ _ _ >"]);
        expect(specsOf(moved(moveKey(l, { page: 0, key: 0 }, { page: 1, key: 0 })))).toEqual([
            "_ _ _ _ _ >", "X A B C D >", "F G H I J >", "E _ _ _ _ >",
        ]);
    });

    it("the cascade lands in the hole the key left on a later page", () => {
        const l = layoutOf(["A B C D E >", "X _ _ _ _ <"]);
        expect(specsOf(moved(moveKey(l, { page: 1, key: 0 }, { page: 0, key: 0 })))).toEqual(["X A B C D >", "E _ _ _ _ <"]);
    });

    it("with no free slot after the target page, a page is added at the end for the key pushed off", () => {
        const l = layoutOf(["A B C D E >", "X F G H I <"]);
        const r = moveKey(l, { page: 1, key: 0 }, { page: 1, key: 1 });
        // Same page: the hole absorbs, no page is needed.
        expect(specsOf(moved(r))).toEqual(["A B C D E >", "F X G H I <"]);
        const full = layoutOf(["X _ _ _ _ >", "A B C D E <"]);
        const c = moveKey(full, { page: 0, key: 0 }, { page: 1, key: 0 });
        const out = moved(c);
        expect(out.pages).toHaveLength(3);
        expect(specsOf(out)[1]).toBe("X A B C D <");
        expect(out.pages[2].keys[0]).toEqual(k("E"));
        expect(c.ok && c.addedPage).toBe(true);
        expect(validateLayout(out).ok).toBe(true);
    });

    it("refuses the drop, changing nothing, when the page to add would pass the page limit", () => {
        const specs = ["X _ _ _ _ >"];
        for (let i = 1; i < MAX_PAGES; i++) specs.push("A B C D E >");
        const l = layoutOf(specs);
        const before = encodeLayout(l);
        expect(moveKey(l, { page: 0, key: 0 }, { page: 1, key: 0 })).toEqual({ ok: false, error: "max_pages" });
        expect(encodeLayout(l)).toBe(before);
    });

    it("the cascade skips the page keys of the target page", () => {
        const l = layoutOf(["X _ _ _ _ >", "A B > C D <", "_ _ _ _ _ <"]);
        expect(specsOf(moved(moveKey(l, { page: 0, key: 0 }, { page: 1, key: 0 })))).toEqual([
            "_ _ _ _ _ >", "X A > B C <", "D _ _ _ _ <",
        ]);
    });

    it("refuses moving a page's only exit away, as the layout rules do", () => {
        const l = layoutOf(["A _ _ _ _ >", "B _ _ _ _ <"]);
        const r = moveKey(l, { page: 0, key: 5 }, { page: 1, key: 1 });
        expect(r.ok).toBe(false);
        expect(!r.ok && r.error).toBe("page_exit");
    });

    it("refuses moving a page's only exit onto a full page, rather than adding a page that would give it a new one", () => {
        const l = layoutOf(["A B C D E >", "F G H I J <"]);
        const r = moveKey(l, { page: 0, key: 5 }, { page: 1, key: 0 });
        expect(r).toEqual({ ok: false, error: "page_exit", page: 0 });
        // A page_go with its own look is refused the same way, never replaced by a plain page_next.
        const go = layoutOf(["A B C D E >", "F G H I J <"]);
        go.pages[0].keys[5] = { action: "page_go", page: 1, label: "Go" };
        const g = moveKey(validateOk(go), { page: 0, key: 5 }, { page: 1, key: 0 });
        expect(g.ok).toBe(false);
        expect(!g.ok && g.error).toBe("page_exit");
    });

    it("moveKeyToPage puts the key in the page's first free slot", () => {
        const l = layoutOf(["A B _ _ _ >", "C _ _ D _ <"]);
        const r = moveKeyToPage(l, { page: 0, key: 1 }, 1);
        expect(specsOf(moved(r))).toEqual(["A _ _ _ _ >", "C B _ D _ <"]);
        expect(r.ok && r.at).toEqual({ page: 1, key: 1 });
    });

    it("moveKeyToPage refuses a full page and its own page", () => {
        const l = layoutOf(["A _ _ _ _ >", "B C D E F <"]);
        expect(moveKeyToPage(l, { page: 0, key: 0 }, 1)).toEqual({ ok: false, error: "page_full", page: 1 });
        const same = moveKeyToPage(l, { page: 0, key: 0 }, 0);
        expect(same.ok && same.layout).toBe(l);
        expect(moveKeyToPage(l, { page: 0, key: 0 }, 2)).toEqual({ ok: false, error: "page" });
    });
});

describe("deckLayoutMove — the layout given is never changed", () => {
    it("a move, a refusal and a cascade leave the original as it was, so it restores exactly", () => {
        const l = layoutOf(["X _ _ _ _ >", "A B C D E <"]);
        const before = encodeLayout(l);
        const r = moveKey(l, { page: 0, key: 0 }, { page: 1, key: 2 });
        expect(r.ok).toBe(true);
        moveKey(l, { page: 0, key: 0 }, { page: 0, key: 5 });
        expect(encodeLayout(l)).toBe(before);
        expect(validateLayout(JSON.parse(before)).ok).toBe(true);
    });
});

describe("deckLayoutMove — keyboard steps", () => {
    it("steps left, right, up and down inside the page", () => {
        const l = layoutOf(["A B C D E _"]);
        expect(stepSlot(l, { page: 0, key: 1 }, "left")).toEqual({ page: 0, key: 0 });
        expect(stepSlot(l, { page: 0, key: 1 }, "right")).toEqual({ page: 0, key: 2 });
        expect(stepSlot(l, { page: 0, key: 1 }, "down")).toEqual({ page: 0, key: 4 });
        expect(stepSlot(l, { page: 0, key: 4 }, "up")).toEqual({ page: 0, key: 1 });
    });

    it("stops at the page's edges: no wrap to the next row", () => {
        const l = layoutOf(["A B C D E _"]);
        expect(stepSlot(l, { page: 0, key: 0 }, "left")).toBeNull();
        expect(stepSlot(l, { page: 0, key: 2 }, "right")).toBeNull();
        expect(stepSlot(l, { page: 0, key: 1 }, "up")).toBeNull();
        expect(stepSlot(l, { page: 0, key: 4 }, "down")).toBeNull();
    });

    it("passes over a page key in its way, and stops when only page keys are left", () => {
        const l = layoutOf(["A > C _ _ >"]);
        expect(stepSlot(l, { page: 0, key: 0 }, "right")).toEqual({ page: 0, key: 2 });
        const m = layoutOf(["A > > _ _ _", "_ _ _ _ _ <"]);
        expect(stepSlot(m, { page: 0, key: 0 }, "right")).toBeNull();
    });
});
