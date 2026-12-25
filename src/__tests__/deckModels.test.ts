import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { DeckModel } from "../plugins/streamDeckPlugin";
import {
    DECK_GRIDS,
    DECK_MODEL_NAMES,
    DECK_MODELS,
    EDITOR_MODEL_ORDER,
    isDeckModel,
    keyCountOf,
    sameGrid,
} from "../services/streamdeck/deckModels";

const ROOT = resolve(__dirname, "../..");
const REGISTRY = resolve(ROOT, "android/app/src/main/java/ca/erplibre/home/streamdeck/DeckRegistry.java");
const PLUGIN = resolve(ROOT, "src/plugins/streamDeckPlugin.ts");

/** model → { rows, cols, keyPx } read from each `.model("x")…grid(r, c)…keyImage(w, h,` block. */
function registryGrids(): Map<string, { rows: number; cols: number; keyPx: number }> {
    const java = readFileSync(REGISTRY, "utf8");
    const block = /\.model\("(\w+)"\)[\s\S]*?\.grid\((\d+),\s*(\d+)\)[\s\S]*?\.keyImage\((\d+),\s*(\d+),/g;
    const grids = new Map<string, { rows: number; cols: number; keyPx: number }>();
    for (const m of java.matchAll(block)) {
        expect(m[4], `${m[1]}: square key image`).toBe(m[5]);
        grids.set(m[1], { rows: Number(m[2]), cols: Number(m[3]), keyPx: Number(m[4]) });
    }
    return grids;
}

describe("deckModels", () => {
    it("matches DeckRegistry.java", () => {
        const grids = registryGrids();
        expect(grids.size).toBe(8);
        for (const [model, grid] of grids) {
            expect(isDeckModel(model), `${model} is in DECK_MODELS`).toBe(true);
            if (isDeckModel(model)) expect(DECK_GRIDS[model], model).toEqual(grid);
        }
        for (const model of DECK_MODELS) {
            expect(grids.get(model), `${model} is in DeckRegistry.java`).toEqual(DECK_GRIDS[model]);
        }
    });

    it("lists the DeckModel union once", () => {
        expect(new Set(DECK_MODELS).size).toBe(8);
        expect(DECK_MODELS).toHaveLength(8);
        expect(EDITOR_MODEL_ORDER).toHaveLength(8);
        expect([...EDITOR_MODEL_ORDER].sort()).toEqual([...DECK_MODELS].sort());
        const source = readFileSync(PLUGIN, "utf8");
        const union = /export type DeckModel =([^;]*);/.exec(source);
        expect(union).not.toBeNull();
        const literals = [...(union?.[1] ?? "").matchAll(/"(\w+)"/g)].map((m) => m[1]);
        expect(literals.sort()).toEqual([...DECK_MODELS].sort());
        for (const model of DECK_MODELS) {
            expect(DECK_MODEL_NAMES[model].startsWith("Stream Deck"), model).toBe(true);
        }
        expect(new Set(DECK_MODELS.map((m) => DECK_MODEL_NAMES[m])).size).toBe(8);
    });

    it("isDeckModel refuses anything else", () => {
        for (const s of ["pedal", "", "MK2", "__proto__", "constructor", "toString"]) {
            expect(isDeckModel(s), JSON.stringify(s)).toBe(false);
        }
        for (const m of DECK_MODELS) expect(isDeckModel(m)).toBe(true);
    });

    it("keyCountOf is rows times columns", () => {
        expect(keyCountOf("mini")).toBe(6);
        expect(keyCountOf("plus")).toBe(8);
        expect(keyCountOf("mk2")).toBe(15);
        expect(keyCountOf("xl")).toBe(32);
    });

    it("sameGrid pairs mk2 with original_v1 and original_v2, xl with xl_v2, plus with neo, and nothing else", () => {
        const groups: DeckModel[][] = [["mk2", "original_v1", "original_v2"], ["xl", "xl_v2"], ["plus", "neo"], ["mini"]];
        const groupOf = (m: DeckModel): number => groups.findIndex((g) => g.includes(m));
        for (const a of DECK_MODELS) {
            for (const b of DECK_MODELS) {
                expect(sameGrid(a, b), `${a} ${b}`).toBe(groupOf(a) === groupOf(b));
            }
        }
    });
});
