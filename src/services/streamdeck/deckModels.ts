/**
 * The key grid of every Stream Deck model the plugin drives. The table
 * mirrors DeckRegistry.java so that the key editor can show the grid of a
 * model that is not plugged in; for a plugged deck, its DeckInfo stays
 * authoritative. Dials, the LCD strip, the info bar and the touch points
 * are not part of the grid.
 */
import type { DeckModel } from "../../plugins/streamDeckPlugin";

export interface DeckGrid {
    rows: number;
    cols: number;
    /** Side of a key image, in pixels; key images are square. */
    keyPx: number;
}

export const DECK_MODELS: readonly DeckModel[] = ["original_v1", "original_v2", "mini", "mk2", "xl", "xl_v2", "plus", "neo"];

export const DECK_GRIDS: Readonly<Record<DeckModel, DeckGrid>> = {
    original_v1: { rows: 3, cols: 5, keyPx: 72 },
    original_v2: { rows: 3, cols: 5, keyPx: 72 },
    mini: { rows: 2, cols: 3, keyPx: 80 },
    mk2: { rows: 3, cols: 5, keyPx: 72 },
    xl: { rows: 4, cols: 8, keyPx: 96 },
    xl_v2: { rows: 4, cols: 8, keyPx: 96 },
    plus: { rows: 2, cols: 4, keyPx: 120 },
    neo: { rows: 2, cols: 4, keyPx: 96 },
};

/** Product names, shown as they are in every language. */
export const DECK_MODEL_NAMES: Readonly<Record<DeckModel, string>> = {
    original_v1: "Stream Deck (v1)",
    original_v2: "Stream Deck (v2)",
    mini: "Stream Deck Mini",
    mk2: "Stream Deck MK.2",
    xl: "Stream Deck XL",
    xl_v2: "Stream Deck XL (v2)",
    plus: "Stream Deck +",
    neo: "Stream Deck Neo",
};

/** The order of the editor's model picker: the most common grid first. */
export const EDITOR_MODEL_ORDER: readonly DeckModel[] = ["mk2", "original_v2", "original_v1", "xl", "xl_v2", "mini", "plus", "neo"];

/** Whether s names a model of DECK_MODELS; inherited names such as `__proto__` are not models. */
export function isDeckModel(s: string): s is DeckModel {
    return DECK_MODELS.some((m) => m === s);
}

export function keyCountOf(model: DeckModel): number {
    const grid = DECK_GRIDS[model];
    return grid.rows * grid.cols;
}

/** Whether a and b have the same rows and columns, so that a layout of one fits the other. */
export function sameGrid(a: DeckModel, b: DeckModel): boolean {
    const ga = DECK_GRIDS[a];
    const gb = DECK_GRIDS[b];
    return ga.rows === gb.rows && ga.cols === gb.cols;
}
