import { describe, expect, it, vi } from "vitest";
import {
    DeckMirror,
    MIRROR_MAX_BYTES,
    MIRROR_MAX_DECKS,
    MIRROR_MAX_INFO_BARS,
    MIRROR_MAX_KEYS,
    recordWrite,
} from "../services/streamdeck/deckMirror";

describe("DeckMirror — what a deck shows", () => {
    it("keeps the last image of each key as a data URL of its format", () => {
        const m = new DeckMirror();
        m.keyWritten("D1", 0, "jpeg", "AAAA");
        m.keyWritten("D1", 3, "png", "BBBB");
        m.keyWritten("D1", 0, "jpeg", "CCCC");
        const v = m.view("D1");
        expect(v?.keys.get(0)).toBe("data:image/jpeg;base64,CCCC");
        expect(v?.keys.get(3)).toBe("data:image/png;base64,BBBB");
        expect(v?.keys.has(1)).toBe(false);
    });

    it("a batch of keys is one change, its keys out of bounds dropped", () => {
        const m = new DeckMirror();
        const fn = vi.fn();
        m.subscribe(fn);
        m.keysWritten("D1", "jpeg", [{ key: 0, bytes: "AAAA" }, { key: 1, bytes: "BBBB" }, { key: MIRROR_MAX_KEYS, bytes: "CCCC" }]);
        expect([...m.view("D1")!.keys.keys()]).toEqual([0, 1]);
        expect(fn).toHaveBeenCalledTimes(1);
        m.keysWritten("D2", "jpeg", [{ key: -1, bytes: "AAAA" }]);
        expect(m.view("D2")).toBeNull();
    });

    it("a cleared key reads null, every key at once with allCleared", () => {
        const m = new DeckMirror();
        m.keyWritten("D1", 0, "jpeg", "AAAA");
        m.keyWritten("D1", 1, "jpeg", "BBBB");
        m.keyCleared("D1", 1);
        expect(m.view("D1")?.keys.get(1)).toBeNull();
        m.allCleared("D1", 4);
        expect([...m.view("D1")!.keys.entries()]).toEqual([[0, null], [1, null], [2, null], [3, null]]);
    });

    it("keeps the LCD and the info strip apart from the keys", () => {
        const m = new DeckMirror();
        m.lcdWritten("P", "LLLL");
        m.infoBarWritten("N", 0, "IIII");
        expect(m.view("P")?.lcd).toBe("data:image/jpeg;base64,LLLL");
        expect(m.view("N")?.infoBars.get(0)).toBe("data:image/jpeg;base64,IIII");
        expect(m.view("N")?.lcd).toBeNull();
    });

    it("a deck never written has no view", () => {
        expect(new DeckMirror().view("nope")).toBeNull();
    });

    it("forget releases everything of a deck", () => {
        const m = new DeckMirror();
        m.keyWritten("D1", 0, "jpeg", "AAAA");
        m.forget("D1");
        expect(m.view("D1")).toBeNull();
        expect(m.decks()).toEqual([]);
    });

    it("a view is a copy: changing it changes nothing kept", () => {
        const m = new DeckMirror();
        m.keyWritten("D1", 0, "jpeg", "AAAA");
        const v = m.view("D1")!;
        (v.keys as Map<number, string | null>).set(0, "x");
        expect(m.view("D1")?.keys.get(0)).toBe("data:image/jpeg;base64,AAAA");
    });

    it("the version grows with every change of the deck", () => {
        const m = new DeckMirror();
        m.keyWritten("D1", 0, "jpeg", "AAAA");
        const a = m.view("D1")!.version;
        m.infoBarWritten("D1", 0, "BBBB");
        expect(m.view("D1")!.version).toBeGreaterThan(a);
    });
});

describe("DeckMirror — bounds", () => {
    it("drops a key, a strip or an image out of bounds", () => {
        const m = new DeckMirror();
        m.keyWritten("D1", MIRROR_MAX_KEYS, "jpeg", "AAAA");
        m.keyWritten("D1", -1, "jpeg", "AAAA");
        m.keyWritten("D1", 1.5, "jpeg", "AAAA");
        m.infoBarWritten("D1", MIRROR_MAX_INFO_BARS, "AAAA");
        m.keyWritten("D1", 0, "jpeg", "A".repeat(MIRROR_MAX_BYTES + 1));
        m.lcdWritten("D1", "");
        m.keyWritten("", 0, "jpeg", "AAAA");
        expect(m.view("D1")).toBeNull();
        expect(m.view("")).toBeNull();
    });

    it("keeps MIRROR_MAX_DECKS decks, dropping the one written longest ago", () => {
        const m = new DeckMirror();
        for (let i = 0; i <= MIRROR_MAX_DECKS; i++) m.keyWritten(`D${i}`, 0, "jpeg", "AAAA");
        expect(m.decks()).toHaveLength(MIRROR_MAX_DECKS);
        expect(m.view("D0")).toBeNull();
        expect(m.view(`D${MIRROR_MAX_DECKS}`)).not.toBeNull();
    });
});

describe("DeckMirror — change events", () => {
    it("tells each subscriber the deck that changed, until it unsubscribes", () => {
        const m = new DeckMirror();
        const fn = vi.fn();
        const off = m.subscribe(fn);
        m.keyWritten("D1", 0, "jpeg", "AAAA");
        m.forget("D1");
        off();
        m.keyWritten("D1", 0, "jpeg", "AAAA");
        expect(fn.mock.calls).toEqual([["D1"], ["D1"]]);
    });

    it("a subscriber that throws does not stop the others", () => {
        const m = new DeckMirror();
        const fn = vi.fn();
        m.subscribe(() => { throw new Error("boom"); });
        m.subscribe(fn);
        m.keyWritten("D1", 0, "jpeg", "AAAA");
        expect(fn).toHaveBeenCalledWith("D1");
    });

    it("forgetting a deck it never saw tells nobody", () => {
        const m = new DeckMirror();
        const fn = vi.fn();
        m.subscribe(fn);
        m.forget("D9");
        expect(fn).not.toHaveBeenCalled();
    });
});

describe("recordWrite", () => {
    it("records once the write goes through, and gives its result back", async () => {
        const record = vi.fn();
        await expect(recordWrite(Promise.resolve({}), record)).resolves.toEqual({});
        expect(record).toHaveBeenCalledTimes(1);
    });

    it("records nothing for a dropped or a failed write", async () => {
        const record = vi.fn();
        await recordWrite(Promise.resolve({ dropped: true }), record);
        await expect(recordWrite(Promise.reject(new Error("usb")), record)).rejects.toThrow("usb");
        expect(record).not.toHaveBeenCalled();
    });

    it("a write that resolves with nothing went through", async () => {
        const record = vi.fn();
        await recordWrite(Promise.resolve(undefined), record);
        expect(record).toHaveBeenCalledTimes(1);
    });
});
