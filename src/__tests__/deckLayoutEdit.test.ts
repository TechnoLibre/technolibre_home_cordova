import { describe, expect, it } from "vitest";
import type { DeckModel } from "../plugins/streamDeckPlugin";
import {
    type DeckAlbumRef,
    type DeckKey,
    type DeckLayout,
    type DeckPage,
    encodeLayout,
    MAX_PAGES,
    validateLayout,
} from "../services/streamdeck/deckLayout";
import {
    addPage,
    applyProfile,
    type EditResult,
    movePage,
    removePage,
    renamePage,
    setAction,
    setKey,
    setKeyLook,
    swapKeys,
} from "../services/streamdeck/deckLayoutEdit";
import { DECK_MODELS, keyCountOf } from "../services/streamdeck/deckModels";
import { buildProfile, defaultLayout, PROFILE_IDS } from "../services/streamdeck/deckProfiles";

const REF: DeckAlbumRef = { rootId: "saf-0123456789abcdef", relPath: "Enfants/Comptines", name: "Comptines" };
const ALBUMS = [REF, { rootId: REF.rootId, relPath: "Contes", name: "Contes" }];
const NEXT: DeckKey = { action: "page_next" };
const NOTE: DeckKey = { action: "note_new" };

function goTo(page: number): DeckKey {
    return { action: "page_go", page };
}

/** A page of model whose first keys are first, the rest empty. */
function page(first: readonly (DeckKey | null)[], model: DeckModel = "mk2", name?: string): DeckPage {
    const keys: (DeckKey | null)[] = new Array<DeckKey | null>(keyCountOf(model)).fill(null);
    first.forEach((k, i) => (keys[i] = k));
    return name === undefined ? { keys } : { name, keys };
}

function layoutOf(pages: DeckPage[], model: DeckModel = "mk2"): DeckLayout {
    const check = validateLayout({ v: 1, model, pages });
    if (!check.ok) throw new Error(`refused: ${JSON.stringify(check)}`);
    return check.layout;
}

function ok(result: EditResult): DeckLayout {
    if (!result.ok) throw new Error(`refused: ${JSON.stringify(result)}`);
    return result.layout;
}

describe("deckLayoutEdit — pages", () => {
    it("adding a second page puts an exit on the first", () => {
        const l = ok(addPage(defaultLayout("mk2")));
        expect(l.pages).toHaveLength(2);
        const last = keyCountOf("mk2") - 1;
        expect(l.pages[0].keys[last]).toEqual(NEXT);
        expect(l.pages[0].keys[0]).toEqual(NOTE);
        expect(l.pages[1].keys[last]).toEqual(NEXT);
        expect(l.pages[1].keys.slice(0, last).every((k) => k === null)).toBe(true);
        expect(validateLayout(l).ok).toBe(true);
    });

    it("an occupied last key puts the exit on the highest empty key", () => {
        const keys: (DeckKey | null)[] = new Array<DeckKey | null>(keyCountOf("mini")).fill(NOTE);
        keys[2] = null;
        keys[4] = null;
        const l = ok(addPage(layoutOf([{ keys }], "mini")));
        expect(l.pages[0].keys[4]).toEqual(NEXT);
        expect(l.pages[0].keys[2]).toBeNull();
        expect(l.pages[0].keys[5]).toEqual(NOTE);
    });

    it("a page with no free key refuses the new page", () => {
        const full = layoutOf([{ keys: new Array<DeckKey | null>(keyCountOf("mini")).fill(NOTE) }], "mini");
        const before = encodeLayout(full);
        expect(addPage(full)).toEqual({ ok: false, error: "no_free_key", page: 0 });
        expect(encodeLayout(full)).toBe(before);
    });

    it("the eleventh page is refused", () => {
        let l = defaultLayout("mk2");
        for (let i = 1; i < MAX_PAGES; i++) l = ok(addPage(l));
        expect(l.pages).toHaveLength(MAX_PAGES);
        expect(addPage(l)).toEqual({ ok: false, error: "max_pages" });
    });

    it("removing a page retargets page_go keys", () => {
        const l = layoutOf([
            page([goTo(1), goTo(2), goTo(3), NEXT]),
            page([goTo(0)]),
            page([goTo(0), goTo(3)]),
            page([goTo(0), goTo(2)]),
        ]);
        const out = ok(removePage(l, 2));
        expect(out.pages).toHaveLength(3);
        // To the removed page: page_next, its own look dropped; after it: one lower.
        expect(out.pages[0].keys.slice(0, 4)).toEqual([goTo(1), NEXT, goTo(2), NEXT]);
        expect(out.pages[2].keys.slice(0, 2)).toEqual([goTo(0), NEXT]);
    });

    it("a page_go to a removed page loses its icon and label", () => {
        const l = layoutOf([
            page([{ action: "page_go", page: 1, icon: "star", label: "Contes" }, NEXT]),
            page([goTo(0)]),
            page([goTo(0)]),
        ]);
        expect(ok(removePage(l, 1)).pages[0].keys[0]).toEqual(NEXT);
    });

    it("moving a page keeps page_go targets", () => {
        const l = layoutOf([
            page([goTo(1), goTo(2), NEXT], "mk2", "Accueil"),
            page([goTo(0)], "mk2", "Albums"),
            page([goTo(0), goTo(1)], "mk2", "Contes"),
        ]);
        const out = ok(movePage(l, 2, 1));
        expect(out.pages.map((p) => p.name)).toEqual(["Accueil", "Contes", "Albums"]);
        expect(out.pages[0].keys.slice(0, 2)).toEqual([goTo(2), goTo(1)]);
        expect(out.pages[1].keys.slice(0, 2)).toEqual([goTo(0), goTo(2)]);
        expect(out.pages[2].keys[0]).toEqual(goTo(0));
    });

    it("a move that leaves a page without a way back to page 1 is refused", () => {
        const l = layoutOf([page([goTo(1)], "mk2", "A"), page([goTo(0)], "mk2", "B"), page([goTo(0)], "mk2", "C")]);
        const before = encodeLayout(l);
        const out = movePage(l, 2, 0);
        expect(out.ok).toBe(false);
        if (!out.ok) expect(out.error).toBe("page_exit");
        expect(encodeLayout(l)).toBe(before);
    });

    it("a removal that leaves a page without a way back to page 1 is refused", () => {
        // Removing page 1 turns page 2's way back into page_next, which then leads to page 3,
        // and page 3 leads only to page 2: the two cycle away from page 0.
        const l = layoutOf([page([goTo(1)]), page([goTo(0)]), page([goTo(3), goTo(1)]), page([goTo(2)])]);
        const before = encodeLayout(l);
        const out = removePage(l, 1);
        expect(out.ok).toBe(false);
        if (!out.ok) expect(out.error).toBe("page_exit");
        expect(encodeLayout(l)).toBe(before);
    });

    it("the last page cannot be removed", () => {
        expect(removePage(defaultLayout("xl"), 0)).toEqual({ ok: false, error: "last_page" });
    });

    it("a page index out of range is refused", () => {
        const l = ok(addPage(defaultLayout("mk2")));
        expect(removePage(l, 2)).toEqual({ ok: false, error: "page" });
        expect(movePage(l, 0, 2)).toEqual({ ok: false, error: "page" });
        expect(renamePage(l, -1, "x")).toEqual({ ok: false, error: "page" });
        expect(setKey(l, 0, keyCountOf("mk2"), null)).toEqual({ ok: false, error: "key_count", page: 0 });
        expect(setAction(l, 2, 0, NOTE)).toEqual({ ok: false, error: "page" });
        expect(setKeyLook(l, 0, -1, { icon: "star" })).toEqual({ ok: false, error: "key_count", page: 0 });
    });

    it("renaming trims and an empty name removes it", () => {
        const named = ok(renamePage(defaultLayout("mk2"), 0, "  Accueil  "));
        expect(named.pages[0].name).toBe("Accueil");
        const unnamed = ok(renamePage(named, 0, "   "));
        expect("name" in unnamed.pages[0]).toBe(false);
        expect(renamePage(named, 0, "x".repeat(25))).toEqual({ ok: false, error: "page_name", page: 0 });
        expect(named.pages[0].name).toBe("Accueil");
    });
});

describe("deckLayoutEdit — keys and profiles", () => {
    it("setKey and swapKeys give a checked copy and leave the layout as it was", () => {
        const l = defaultLayout("mk2");
        const before = encodeLayout(l);
        const set = ok(setKey(l, 0, 14, { action: "media_album", album: REF, label: "  Comptines " }));
        expect(set.pages[0].keys[14]).toEqual({ action: "media_album", album: REF, label: "Comptines" });
        const swapped = ok(swapKeys(set, 0, 0, 14));
        expect(swapped.pages[0].keys[0]).toEqual(set.pages[0].keys[14]);
        expect(swapped.pages[0].keys[14]).toEqual(NOTE);
        expect(encodeLayout(l)).toBe(before);
    });

    it("an edit that removes a page's last exit is refused", () => {
        const l = ok(addPage(defaultLayout("mk2")));
        const last = keyCountOf("mk2") - 1;
        expect(l.pages[0].keys[last]).toEqual(NEXT);
        // Moved within the page, or replaced by another exit, the page keeps its way out.
        expect(ok(swapKeys(l, 0, last, 7)).pages[0].keys[7]).toEqual(NEXT);
        expect(ok(setKey(l, 0, last, { action: "page_previous" })).pages[0].keys[last]).toEqual({ action: "page_previous" });
        const before = encodeLayout(l);
        expect(setKey(l, 0, last, null)).toEqual({ ok: false, error: "page_exit", page: 0 });
        expect(setAction(l, 0, last, NOTE)).toEqual({ ok: false, error: "page_exit", page: 0 });
        expect(encodeLayout(l)).toBe(before);
    });

    it("an edit that makes pages cycle away from page 1 is refused", () => {
        const l = layoutOf([page([NEXT]), page([goTo(2)]), page([NEXT])]);
        const before = encodeLayout(l);
        // Page 2 (index 2) would lead only to page 1, and page 1 only to page 2.
        expect(setKey(l, 2, 0, goTo(1))).toEqual({ ok: false, error: "page_exit", page: 1 });
        expect(setAction(l, 2, 0, goTo(1))).toEqual({ ok: false, error: "page_exit", page: 1 });
        expect(encodeLayout(l)).toBe(before);
        // Leading back to page 0 instead passes.
        expect(ok(setAction(l, 2, 0, goTo(0))).pages[2].keys[0]).toEqual(goTo(0));
    });

    it("a new action resets icon and label", () => {
        const l = layoutOf([page([{ action: "media_toggle", icon: "star", label: "Lecture" }])]);
        expect(ok(setAction(l, 0, 0, { action: "media_next" })).pages[0].keys[0]).toEqual({ action: "media_next" });
        // The same action, chosen again, keeps its look.
        expect(ok(setAction(l, 0, 0, { action: "media_toggle" })).pages[0].keys[0])
            .toEqual({ action: "media_toggle", icon: "star", label: "Lecture" });
        // Another album or another page is a new action too: the old label named the old target.
        const albumKey = layoutOf([page([{ action: "media_album", album: REF, icon: "bear", label: "Comptines" }])]);
        const other = ALBUMS[1];
        expect(ok(setAction(albumKey, 0, 0, { action: "media_album", album: other })).pages[0].keys[0])
            .toEqual({ action: "media_album", album: other });
        expect(ok(setAction(albumKey, 0, 0, { action: "media_album", album: { ...REF } })).pages[0].keys[0])
            .toEqual({ action: "media_album", album: REF, icon: "bear", label: "Comptines" });
        // An icon or a label given with the new action is dropped.
        expect(ok(setAction(l, 0, 0, { action: "media_next", icon: "moon", label: "x" })).pages[0].keys[0])
            .toEqual({ action: "media_next" });
        expect(ok(setAction(l, 0, 0, null)).pages[0].keys[0]).toBeNull();
    });

    it("setKeyLook sets or removes the icon and the label", () => {
        const l = layoutOf([page([{ action: "media_toggle" }])]);
        const starred = ok(setKeyLook(l, 0, 0, { icon: "star" }));
        expect(starred.pages[0].keys[0]).toEqual({ action: "media_toggle", icon: "star" });
        const labelled = ok(setKeyLook(starred, 0, 0, { label: "  Pause  " }));
        expect(labelled.pages[0].keys[0]).toEqual({ action: "media_toggle", icon: "star", label: "Pause" });
        expect(ok(setKeyLook(labelled, 0, 0, { icon: null })).pages[0].keys[0]).toEqual({ action: "media_toggle", label: "Pause" });
        expect(ok(setKeyLook(labelled, 0, 0, { label: "   " })).pages[0].keys[0]).toEqual({ action: "media_toggle", icon: "star" });
        expect(setKeyLook(l, 0, 0, { label: "x".repeat(25) })).toEqual({ ok: false, error: "label", page: 0, key: 0 });
        expect(setKeyLook(l, 0, 1, { icon: "star" })).toEqual({ ok: false, error: "action", page: 0, key: 1 });
    });

    it("swapKeys swaps within the page", () => {
        const l = layoutOf([page([NOTE, { action: "media_toggle", icon: "star" }, NEXT]), page([NEXT])]);
        const out = ok(swapKeys(l, 0, 0, 1));
        expect(out.pages[0].keys.slice(0, 3)).toEqual([{ action: "media_toggle", icon: "star" }, NOTE, NEXT]);
        expect(out.pages[1]).toEqual(l.pages[1]);
        expect(ok(swapKeys(l, 0, 1, 1))).toEqual(l);
    });

    it("applyProfile is buildProfile", () => {
        for (const model of DECK_MODELS) {
            for (const id of PROFILE_IDS) {
                expect(ok(applyProfile(id, model, ALBUMS))).toEqual(buildProfile(id, model, ALBUMS));
            }
        }
    });
});

/** A seeded generator of numbers in [0, 1), so a failing sequence replays. */
function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

describe("deckLayoutEdit — property", () => {
    it("every result passes validateLayout", () => {
        const models: DeckModel[] = ["mini", "mk2", "plus"];
        for (let seed = 1; seed <= 200; seed++) {
            const rnd = mulberry32(seed);
            const int = (n: number) => Math.floor(rnd() * n);
            const model = models[int(models.length)];
            let l: DeckLayout = int(2) === 0 ? defaultLayout(model) : buildProfile("music", model, ALBUMS);
            for (let step = 0; step < 25; step++) {
                const count = l.pages.length;
                const keyCount = keyCountOf(model);
                const pool: (DeckKey | null)[] = [
                    null, NOTE, NEXT, { action: "page_previous" }, goTo(int(count)),
                    { action: "media_toggle", icon: "star" }, { action: "media_album", album: REF },
                ];
                const before = encodeLayout(l);
                let result: EditResult;
                switch (int(9)) {
                    case 0: result = addPage(l); break;
                    case 1: result = removePage(l, int(count)); break;
                    case 2: result = movePage(l, int(count), int(count)); break;
                    case 3: result = renamePage(l, int(count), int(3) === 0 ? "" : `P${step}`); break;
                    case 4: result = swapKeys(l, int(count), int(keyCount), int(keyCount)); break;
                    case 5: result = setAction(l, int(count), int(keyCount), pool[int(pool.length)]); break;
                    case 6: result = setKeyLook(l, int(count), int(keyCount), int(2) === 0 ? { icon: int(2) === 0 ? null : "moon" } : { label: int(2) === 0 ? "" : `K${step}` }); break;
                    default: result = setKey(l, int(count), int(keyCount), pool[int(pool.length)]); break;
                }
                expect(encodeLayout(l), `seed ${seed} step ${step}: the input changed`).toBe(before);
                if (!result.ok) continue;
                const check = validateLayout(result.layout);
                expect(check.ok, `seed ${seed} step ${step}`).toBe(true);
                if (check.ok) expect(check.layout).toEqual(result.layout);
                l = result.layout;
            }
        }
    });
});
