import { afterEach, describe, expect, it, vi } from "vitest";
import type { DeckModel } from "../plugins/streamDeckPlugin";
import { encodeMediaTag, MEDIA_TAG_MAX_BYTES, validMediaTag } from "../services/media/mediaTag";
import {
    adoptModel,
    albumRefFits,
    albumTagOf,
    DECK_ACTIONS,
    type DeckAlbumRef,
    type DeckKey,
    type DeckLayout,
    encodeLayout,
    exitsPage,
    ICON_GLYPHS,
    ICON_IDS,
    isPlainText,
    MAX_LAYOUT_BYTES,
    pageTargets,
    parseLayoutText,
    validateLayout,
} from "../services/streamdeck/deckLayout";
import { keyCountOf } from "../services/streamdeck/deckModels";

const ROOT_ID = "saf-0123456789abcdef";
const REF: DeckAlbumRef = { rootId: ROOT_ID, relPath: "Enfants/Comptines", name: "Comptines" };
const NEXT: DeckKey = { action: "page_next" };

function bytes(s: string): number {
    return new TextEncoder().encode(s).length;
}

/** The keys of one page of model: first at key 0, null elsewhere, page_next on the last key when exit. */
function keys(first: readonly unknown[], model: DeckModel = "mk2", exit = false): unknown[] {
    const out: unknown[] = new Array(keyCountOf(model)).fill(null);
    first.forEach((k, i) => (out[i] = k));
    if (exit) out[out.length - 1] = NEXT;
    return out;
}

/** A raw layout of one page per entry of pages; several pages each end with page_next. */
function raw(pages: readonly (readonly unknown[])[], model: DeckModel = "mk2"): Record<string, unknown> {
    return { v: 1, model, pages: pages.map((first) => ({ keys: keys(first, model, pages.length > 1) })) };
}

/** A raw layout whose page 0 key 0 is key. */
function oneKey(key: unknown, model: DeckModel = "mk2"): Record<string, unknown> {
    return raw([[key]], model);
}

function valid(value: unknown): DeckLayout {
    const check = validateLayout(value);
    if (!check.ok) throw new Error(`refused: ${JSON.stringify(check)}`);
    return check.layout;
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe("deckLayout", () => {
    it("accepts a minimal layout and returns an equal copy", () => {
        const input: DeckLayout = {
            v: 1,
            model: "mk2",
            pages: [{ keys: [{ action: "note_new" }, ...new Array<null>(14).fill(null)] }],
        };
        const check = validateLayout(input);
        expect(check.ok).toBe(true);
        if (!check.ok) return;
        expect(check.layout).toEqual(input);
        expect(check.layout).not.toBe(input);
        expect(check.layout.pages[0]).not.toBe(input.pages[0]);
        expect(check.layout.pages[0].keys[0]).not.toBe(input.pages[0].keys[0]);
    });

    it("round-trips through encodeLayout and parseLayoutText", () => {
        const all: DeckKey[] = DECK_ACTIONS.map((action, i): DeckKey => {
            const look = { icon: ICON_IDS[i % ICON_IDS.length], label: `Touche ${i + 1}` };
            if (action === "media_album") return { action, album: { ...REF }, ...look };
            if (action === "page_go") return { action, page: 2, ...look };
            return { action, ...look };
        });
        // Page 1: the first 15 actions, page_next last; pages 2 and 3 lead back through page_previous.
        const layout = valid({
            v: 1,
            model: "mk2",
            pages: [
                { name: "Accueil", keys: all.slice(0, 15) },
                { keys: keys([{ action: "page_previous", icon: "home", label: "Retour" }, all[16]]) },
                { name: "Fin", keys: keys([all[15]]) },
            ],
        });
        const text = encodeLayout(layout);
        const back = parseLayoutText(text);
        expect(back).toEqual({ ok: true, layout });
        if (back.ok) expect(encodeLayout(back.layout)).toBe(text);
        expect(text).toContain(
            '{"action":"media_album","album":{"rootId":"saf-0123456789abcdef","relPath":"Enfants/Comptines",'
                + '"name":"Comptines"},"icon":"album","label":"Touche 14"}',
        );
        expect(text.startsWith('{"v":1,"model":"mk2","pages":[{"name":"Accueil","keys":[')).toBe(true);
        // The same layout written with its keys in another order encodes to the same text.
        const reordered = {
            pages: layout.pages.map((p) => ({ keys: p.keys, ...(p.name === undefined ? {} : { name: p.name }) })),
            model: layout.model,
            v: layout.v,
        };
        expect(encodeLayout(valid(reordered))).toBe(text);
    });

    it("refuses every action outside the closed list", () => {
        for (const action of ["play", "note_delete", "", 42, null, "toString", "__proto__", "NOTE_NEW"]) {
            const layout = raw([[{ action: "note_new" }, null, null, { action }]]);
            expect(validateLayout(layout), JSON.stringify(action)).toEqual({ ok: false, error: "action", page: 0, key: 3 });
        }
        expect(validateLayout(oneKey({ label: "x" }))).toEqual({ ok: false, error: "action", page: 0, key: 0 });
        expect(DECK_ACTIONS).toHaveLength(17);
    });

    it("refuses a key array of another length than the model's grid", () => {
        const at = (n: number, model: DeckModel): unknown => ({ v: 1, model, pages: [{ keys: new Array(n).fill(null) }] });
        expect(validateLayout(at(14, "mk2"))).toEqual({ ok: false, error: "key_count", page: 0 });
        expect(validateLayout(at(16, "mk2"))).toEqual({ ok: false, error: "key_count", page: 0 });
        expect(validateLayout(at(6, "xl"))).toEqual({ ok: false, error: "key_count", page: 0 });
        expect(validateLayout(at(15, "mk2")).ok).toBe(true);
        const second = { v: 1, model: "mini", pages: [{ keys: keys([], "mini", true) }, { keys: { length: 6 } }] };
        expect(validateLayout(second)).toEqual({ ok: false, error: "key_count", page: 1 });
    });

    it("refuses page_go outside the pages", () => {
        for (const page of [-1, 3, 1.5, "1", null]) {
            const layout = raw([[], [{ action: "page_go", page }], []]);
            expect(validateLayout(layout), JSON.stringify(page)).toEqual({ ok: false, error: "page", page: 1, key: 0 });
        }
        expect(validateLayout(raw([[], [{ action: "page_go", page: 2 }], []])).ok).toBe(true);
    });

    it("refuses unknown properties, __proto__ included", () => {
        expect(validateLayout(oneKey({ action: "note_new", url: "https://example.invalid" })))
            .toEqual({ ok: false, error: "shape", page: 0, key: 0 });
        expect(validateLayout({ ...raw([[]]), extra: 1 })).toEqual({ ok: false, error: "shape" });
        expect(validateLayout({ v: 1, model: "mini", pages: [{ keys2: keys([], "mini"), keys: keys([], "mini") }] }))
            .toEqual({ ok: false, error: "shape", page: 0 });
        expect(validateLayout({ v: 1, model: "mini", pages: [{ name: "x" }] })).toEqual({ ok: false, error: "shape", page: 0 });

        const nulls = JSON.stringify(new Array(6).fill(null));
        const rest = `"v":1,"model":"mini","pages":[{"keys":${nulls}}]`;
        expect(validateLayout(JSON.parse(`{"__proto__":{},${rest}}`))).toEqual({ ok: false, error: "shape" });
        expect(validateLayout(JSON.parse(`{"constructor":{},${rest}}`))).toEqual({ ok: false, error: "shape" });
        expect(validateLayout(JSON.parse(`{"v":1,"model":"mini","pages":[{"__proto__":{},"keys":${nulls}}]}`)))
            .toEqual({ ok: false, error: "shape", page: 0 });
        const keyProto = `[{"__proto__":{"page":0},"action":"note_new"},null,null,null,null,null]`;
        expect(validateLayout(JSON.parse(`{"v":1,"model":"mini","pages":[{"keys":${keyProto}}]}`)))
            .toEqual({ ok: false, error: "shape", page: 0, key: 0 });
        const albumProto = `{"__proto__":{},"rootId":"${ROOT_ID}","relPath":"Enfants/Comptines","name":"Comptines"}`;
        const albumKey = `[{"action":"media_album","album":${albumProto}},null,null,null,null,null]`;
        expect(validateLayout(JSON.parse(`{"v":1,"model":"mini","pages":[{"keys":${albumKey}}]}`)))
            .toEqual({ ok: false, error: "album", page: 0, key: 0 });

        expect(validateLayout(oneKey({ action: "note_new", page: 0 }))).toEqual({ ok: false, error: "shape", page: 0, key: 0 });
        expect(validateLayout(oneKey({ action: "media_toggle", album: { ...REF } })))
            .toEqual({ ok: false, error: "shape", page: 0, key: 0 });
        expect(validateLayout(oneKey({ action: "media_album" }))).toEqual({ ok: false, error: "shape", page: 0, key: 0 });
        expect(validateLayout(oneKey({ action: "page_go" }))).toEqual({ ok: false, error: "shape", page: 0, key: 0 });
        expect(validateLayout(oneKey(["note_new"]))).toEqual({ ok: false, error: "shape", page: 0, key: 0 });
        expect(validateLayout(oneKey("note_new"))).toEqual({ ok: false, error: "shape", page: 0, key: 0 });
        expect(validateLayout(oneKey(new Date(0)))).toEqual({ ok: false, error: "shape", page: 0, key: 0 });
        for (const top of [null, [], "layout", 1, new Date(0), undefined]) {
            expect(validateLayout(top), String(top)).toEqual({ ok: false, error: "shape" });
        }
        expect(validateLayout({ v: 1, model: "mini", pages: [null] })).toEqual({ ok: false, error: "shape", page: 0 });
    });

    it("refuses an album reference the media tag rules refuse", () => {
        const refused: unknown[] = [
            { ...REF, rootId: "saf-XYZ" },
            { ...REF, relPath: "../x" },
            { ...REF, relPath: "a//b" },
            { ...REF, relPath: "content://x" },
            { ...REF, relPath: "a".repeat(301) },
            { ...REF, name: "   " },
            { ...REF, name: "Comp\u0007tines" },
            { rootId: REF.rootId, relPath: REF.relPath },
            { ...REF, uri: "content://x" },
            { ...REF, name: 7 },
            [REF.rootId, REF.relPath, REF.name],
            null,
        ];
        for (const album of refused) {
            expect(validateLayout(oneKey({ action: "media_album", album })), JSON.stringify(album))
                .toEqual({ ok: false, error: "album", page: 0, key: 0 });
        }
        expect(validateLayout(oneKey({ action: "media_album", album: { ...REF } })).ok).toBe(true);
        expect(validateLayout(oneKey({ action: "media_album", album: { ...REF, rootId: "phone", relPath: "" } })).ok)
            .toBe(true);
    });

    it("refuses an album reference whose tag text exceeds 512 bytes", () => {
        const long: DeckAlbumRef = { rootId: ROOT_ID, relPath: "Enfants/" + "é".repeat(272), name: "C".repeat(120) };
        expect(long.relPath).toHaveLength(280);
        expect(validMediaTag(albumTagOf(long))).toBe(true);
        expect(bytes(encodeMediaTag(albumTagOf(long)))).toBeGreaterThan(MEDIA_TAG_MAX_BYTES);
        expect(albumRefFits(long)).toBe(false);
        expect(validateLayout(oneKey({ action: "media_album", album: long })))
            .toEqual({ ok: false, error: "album", page: 0, key: 0 });

        const base = bytes(encodeMediaTag(albumTagOf({ ...REF, relPath: "Enfants/" })));
        const room = MEDIA_TAG_MAX_BYTES - base;
        const exact: DeckAlbumRef = { ...REF, relPath: "Enfants/" + "é".repeat(Math.floor(room / 2)) + "a".repeat(room % 2) };
        expect(bytes(encodeMediaTag(albumTagOf(exact)))).toBe(MEDIA_TAG_MAX_BYTES);
        expect(albumRefFits(exact)).toBe(true);
        expect(validateLayout(oneKey({ action: "media_album", album: exact })).ok).toBe(true);
        expect(albumRefFits({ ...exact, relPath: exact.relPath + "a" })).toBe(false);
    });

    it("names an album as a media tag does: continue, no file", () => {
        expect(albumTagOf(REF)).toEqual({ action: "album", ...REF, file: null, mode: "continue" });
    });

    it("refuses icons and labels outside the bounds", () => {
        expect(validateLayout(oneKey({ action: "note_new", icon: "rocket" }))).toEqual({ ok: false, error: "icon", page: 0, key: 0 });
        expect(validateLayout(oneKey({ action: "note_new", icon: 3 }))).toEqual({ ok: false, error: "icon", page: 0, key: 0 });
        for (const label of ["x".repeat(25), "   ", "a\u0000b", "a\uD800", "\uDC00", "a\u007fb", "a\nb", 5, null]) {
            expect(validateLayout(oneKey({ action: "note_new", label })), JSON.stringify(label))
                .toEqual({ ok: false, error: "label", page: 0, key: 0 });
        }
        const kept = valid(oneKey({ action: "note_new", label: `  ${"x".repeat(24)}  `, icon: "star" }));
        expect(kept.pages[0].keys[0]).toEqual({ action: "note_new", icon: "star", label: "x".repeat(24) });
        expect(valid(oneKey({ action: "note_new", label: "🎵 Comptines" })).pages[0].keys[0])
            .toEqual({ action: "note_new", label: "🎵 Comptines" });
        expect(valid(oneKey({ action: "note_new", label: "https://x" })).pages[0].keys[0])
            .toEqual({ action: "note_new", label: "https://x" });
        expect(ICON_IDS).toHaveLength(24);
        expect(Object.keys(ICON_GLYPHS).sort()).toEqual([...ICON_IDS].sort());
    });

    it("refuses page names outside the bounds", () => {
        for (const name of ["x".repeat(25), "   ", "", "a\u0000b", "a\uD800", 5, null]) {
            const layout = { v: 1, model: "mini", pages: [{ name, keys: keys([], "mini") }] };
            expect(validateLayout(layout), JSON.stringify(name)).toEqual({ ok: false, error: "page_name", page: 0 });
        }
        const kept = valid({ v: 1, model: "mini", pages: [{ name: `  ${"p".repeat(24)} `, keys: keys([], "mini") }] });
        expect(kept.pages[0].name).toBe("p".repeat(24));
    });

    it("refuses another version", () => {
        expect(validateLayout({ ...raw([[]]), v: 2 })).toEqual({ ok: false, error: "version" });
        expect(validateLayout({ ...raw([[]]), v: "1" })).toEqual({ ok: false, error: "version" });
        expect(validateLayout({ model: "mk2", pages: raw([[]]).pages })).toEqual({ ok: false, error: "shape" });
        expect(validateLayout({ ...raw([[]]), model: "pedal" })).toEqual({ ok: false, error: "model" });
        expect(validateLayout({ ...raw([[]]), model: "__proto__" })).toEqual({ ok: false, error: "model" });
    });

    it("refuses a text over 512 KiB before parsing it", () => {
        const parse = vi.spyOn(JSON, "parse");
        expect(parseLayoutText("{".repeat(MAX_LAYOUT_BYTES + 1))).toEqual({ ok: false, error: "too_large" });
        expect(parseLayoutText("é".repeat(MAX_LAYOUT_BYTES / 2 + 1))).toEqual({ ok: false, error: "too_large" });
        expect(parse).not.toHaveBeenCalled();
        expect(parseLayoutText("{")).toEqual({ ok: false, error: "json" });
        expect(parseLayoutText("")).toEqual({ ok: false, error: "json" });
        expect(parseLayoutText("null")).toEqual({ ok: false, error: "shape" });
        expect(parseLayoutText(JSON.stringify(raw([[{ action: "note_new" }]]))).ok).toBe(true);
    });

    it("refuses 0 and 11 pages", () => {
        expect(validateLayout(raw([]))).toEqual({ ok: false, error: "pages" });
        expect(validateLayout(raw(new Array(11).fill([])))).toEqual({ ok: false, error: "pages" });
        expect(validateLayout(raw(new Array(10).fill([]))).ok).toBe(true);
        expect(validateLayout({ v: 1, model: "mk2", pages: { 0: { keys: keys([]) } } })).toEqual({ ok: false, error: "pages" });
    });

    it("a layout of several pages needs an exit on each page", () => {
        const stuck = { v: 1, model: "mini", pages: [{ keys: keys([], "mini", true) }, { keys: keys([{ action: "page_go", page: 1 }], "mini") }] };
        expect(validateLayout(stuck)).toEqual({ ok: false, error: "page_exit", page: 1 });
        const back = { v: 1, model: "mini", pages: [{ keys: keys([], "mini", true) }, { keys: keys([{ action: "page_previous" }], "mini") }] };
        expect(validateLayout(back).ok).toBe(true);
        const noExitFirst = { v: 1, model: "mini", pages: [{ keys: keys([], "mini") }, { keys: keys([], "mini", true) }] };
        expect(validateLayout(noExitFirst)).toEqual({ ok: false, error: "page_exit", page: 0 });
        // A single page needs no page key.
        expect(validateLayout({ v: 1, model: "mini", pages: [{ keys: keys([], "mini") }] }).ok).toBe(true);
    });

    it("pages that cycle away from page 0 are refused", () => {
        const go = (page: number): DeckKey => ({ action: "page_go", page });
        const cycle = (p2: DeckKey, p1: readonly unknown[] = [go(2)]): unknown => ({
            v: 1,
            model: "mini",
            pages: [{ keys: keys([go(1)], "mini") }, { keys: keys(p1, "mini") }, { keys: keys([p2], "mini") }],
        });
        expect(validateLayout(cycle(go(1)))).toEqual({ ok: false, error: "page_exit", page: 1 });
        expect(validateLayout(cycle(NEXT)).ok).toBe(true);
        expect(validateLayout(cycle(go(1), [go(2), { action: "page_previous" }])).ok).toBe(true);

        expect(exitsPage(go(1), 1)).toBe(false);
        expect(exitsPage(go(0), 1)).toBe(true);
        expect(exitsPage({ action: "note_new" }, 0)).toBe(false);
        expect(exitsPage(null, 0)).toBe(false);
        expect(pageTargets(NEXT, 2, 3)).toBe(0);
        expect(pageTargets({ action: "page_previous" }, 0, 3)).toBe(2);
        expect(pageTargets(go(1), 2, 3)).toBe(1);
        expect(pageTargets({ action: "media_toggle" }, 0, 3)).toBeNull();
        expect(pageTargets(null, 0, 3)).toBeNull();
    });

    it("the copy it returns carries nothing the format does not name", () => {
        const album = { name: "Comptines", relPath: REF.relPath, rootId: ROOT_ID };
        const input = {
            v: 1,
            model: "mini",
            pages: [
                {
                    name: "  Musique ",
                    keys: [
                        { label: " Album ", icon: "album", album, action: "media_album" },
                        { action: "media_toggle", icon: undefined, label: undefined },
                        { page: 1, action: "page_go" },
                        null,
                        null,
                        NEXT,
                    ],
                },
                { name: undefined, keys: keys([{ action: "page_previous" }], "mini") },
            ],
        };
        const layout = valid(input);
        expect(layout).toStrictEqual({
            v: 1,
            model: "mini",
            pages: [
                {
                    name: "Musique",
                    keys: [
                        { action: "media_album", album: { ...REF }, icon: "album", label: "Album" },
                        { action: "media_toggle" },
                        { action: "page_go", page: 1 },
                        null,
                        null,
                        { action: "page_next" },
                    ],
                },
                { keys: keys([{ action: "page_previous" }], "mini") },
            ],
        });
        const allowed = new Set(["v", "model", "pages", "name", "keys", "action", "album", "page", "icon", "label", "rootId", "relPath"]);
        const walk = (o: unknown): void => {
            if (o === null || typeof o !== "object") return;
            if (Array.isArray(o)) {
                o.forEach(walk);
                return;
            }
            expect(Object.getPrototypeOf(o)).toBe(Object.prototype);
            for (const k of Reflect.ownKeys(o)) {
                expect(typeof k === "string" && allowed.has(k), String(k)).toBe(true);
                walk(Reflect.get(o, k));
            }
        };
        walk(layout);
        const first = layout.pages[0].keys[0];
        expect(first !== null && first.action === "media_album" ? first.album : null).not.toBe(album);
        expect(first !== null && first.action === "media_album" ? first.album : null).toEqual(album);
    });

    it("isPlainText refuses control characters and lone surrogates only", () => {
        expect(isPlainText("Comptines 🎵 https://x : é")).toBe(true);
        expect(isPlainText("")).toBe(true);
        for (const s of ["\u0000", "a\u001f", "\u007f", "\uD800", "a\uDC00b", "\uDBFFA"]) {
            expect(isPlainText(s), JSON.stringify(s)).toBe(false);
        }
    });

    it("adoptModel moves between grids of the same shape and refuses another", () => {
        const layout = valid(raw([[{ action: "note_new" }], [{ action: "page_go", page: 0 }]], "mk2"));
        expect(adoptModel(layout, "mk2")).toEqual({ ok: true, layout });
        const same = adoptModel(layout, "mk2");
        if (same.ok) expect(same.layout).toBe(layout);
        const moved = adoptModel(layout, "original_v1");
        expect(moved).toEqual({ ok: true, layout: { ...layout, model: "original_v1" } });
        expect(layout.model).toBe("mk2");
        expect(adoptModel(layout, "xl")).toEqual({ ok: false, error: "key_count" });
        const mini = valid(raw([[]], "mini"));
        expect(adoptModel(mini, "plus")).toEqual({ ok: false, error: "key_count" });
        const plus = valid(raw([[]], "plus"));
        expect(adoptModel(plus, "neo")).toEqual({ ok: true, layout: { ...plus, model: "neo" } });
    });
});
