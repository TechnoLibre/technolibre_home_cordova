/**
 * The age of a deck press when the page receives it: a press delivered
 * more than STALE_PRESS_MS after the reader saw it is stale, unless the
 * plugin held it on purpose until the page listened (held) or ran it
 * itself (handledNatively); a press without atMs is never stale.
 */
import { describe, expect, it } from "vitest";
import { STALE_PRESS_MS, staleBy } from "../services/streamdeck/deckPressAge";

describe("staleBy", () => {
    it("is null for a press delivered within the bound", () => {
        expect(staleBy({ atMs: 10_000 }, 10_000)).toBeNull();
        expect(staleBy({ atMs: 10_000 }, 10_000 + STALE_PRESS_MS)).toBeNull();
    });

    it("tells how late a press delivered past the bound is", () => {
        expect(staleBy({ atMs: 10_000 }, 10_000 + STALE_PRESS_MS + 1)).toBe(STALE_PRESS_MS + 1);
        expect(staleBy({ atMs: 10_000 }, 40_000)).toBe(30_000);
    });

    it("never drops a press without atMs, held on purpose or run natively", () => {
        expect(staleBy({}, 40_000)).toBeNull();
        expect(staleBy({ atMs: 10_000, held: true }, 40_000)).toBeNull();
        expect(staleBy({ atMs: 10_000, handledNatively: true }, 40_000)).toBeNull();
    });

    it("never drops a press stamped ahead of the page's clock", () => {
        expect(staleBy({ atMs: 50_000 }, 40_000)).toBeNull();
    });
});
