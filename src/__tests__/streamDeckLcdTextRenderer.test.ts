import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("../plugins/streamDeckPlugin", () => ({
    StreamDeckPlugin: {
        listDecks: vi.fn().mockResolvedValue({ decks: [] }),
        getDeckInfo: vi.fn(),
        addListener: vi.fn(async () => ({ remove: vi.fn() })),
        setLcdImage: vi.fn().mockResolvedValue(undefined),
    },
    DeckInfo: {} as any,
}));

import { StreamDeckLcdTextRenderer } from "../services/streamDeckLcdTextRenderer";

describe("StreamDeckLcdTextRenderer config", () => {
    let r: StreamDeckLcdTextRenderer;
    beforeEach(() => {
        r = new StreamDeckLcdTextRenderer();
    });

    describe("defaults", () => {
        it("starts with empty text, 48 px font, white, 2 px/tick scroll", () => {
            expect(r.getText("AL01")).toBe("");
            expect(r.getFontSize("AL01")).toBe(48);
            expect(r.getColor("AL01")).toBe("#ffffff");
            expect(r.getScrollSpeed("AL01")).toBe(2);
        });

        it("isolates configuration per deck", () => {
            r.setText("AL01", "hello");
            r.setText("AL02", "world");
            expect(r.getText("AL01")).toBe("hello");
            expect(r.getText("AL02")).toBe("world");
        });
    });

    describe("setText", () => {
        it("stores the text verbatim", () => {
            r.setText("AL01", "Marquee 🌈");
            expect(r.getText("AL01")).toBe("Marquee 🌈");
        });
    });

    describe("setFontSize", () => {
        it("clamps to 8–120 and rounds", () => {
            r.setFontSize("AL01", 200);
            expect(r.getFontSize("AL01")).toBe(120);
            r.setFontSize("AL01", 1);
            expect(r.getFontSize("AL01")).toBe(8);
            r.setFontSize("AL01", 36.6);
            expect(r.getFontSize("AL01")).toBe(37);
        });
    });

    describe("setColor", () => {
        it("stores the value as-is (no validation)", () => {
            r.setColor("AL01", "#ff0080");
            expect(r.getColor("AL01")).toBe("#ff0080");
            r.setColor("AL01", "rgb(0, 0, 0)");
            expect(r.getColor("AL01")).toBe("rgb(0, 0, 0)");
        });
    });

    describe("setScrollSpeed", () => {
        it("clamps to 0–30 and rounds", () => {
            r.setScrollSpeed("AL01", -5);
            expect(r.getScrollSpeed("AL01")).toBe(0);
            r.setScrollSpeed("AL01", 99);
            expect(r.getScrollSpeed("AL01")).toBe(30);
            r.setScrollSpeed("AL01", 7.7);
            expect(r.getScrollSpeed("AL01")).toBe(8);
        });
    });

    describe("hasLcd", () => {
        it("returns false for a deck not seen via listDecks", () => {
            expect(r.hasLcd("AL01")).toBe(false);
        });
    });
});

describe("StreamDeckLcdTextRenderer hold", () => {
    const PLUS = { deckId: "PL01", lcd: { w: 800, h: 100 } };
    /** One paint of the renderer's tick for PLUS. */
    const paint = (r: StreamDeckLcdTextRenderer) =>
        (r as unknown as { renderDeck(d: typeof PLUS): void }).renderDeck(PLUS);

    function stubCanvas() {
        vi.stubGlobal("document", {
            visibilityState: "visible",
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            createElement: () => ({
                width: 0, height: 0,
                getContext: () => ({
                    fillRect() {}, fillText() {},
                    measureText: (s: string) => ({ width: s.length * 10 }),
                    font: "", textAlign: "", textBaseline: "", fillStyle: "",
                }),
                toDataURL: () => "data:image/jpeg;base64,AAAA",
            }),
        });
    }

    it("a held deck is not painted; released, its text is painted again", async () => {
        const { StreamDeckPlugin } = await import("../plugins/streamDeckPlugin");
        const setLcdImage = vi.mocked(StreamDeckPlugin.setLcdImage);
        stubCanvas();
        const r = new StreamDeckLcdTextRenderer();
        r.setText("PL01", "Bonjour");
        r.hold("PL01", true);
        setLcdImage.mockClear();
        paint(r);
        expect(setLcdImage).not.toHaveBeenCalled();
        r.hold("PL01", false);
        paint(r);
        expect(setLcdImage).toHaveBeenCalledTimes(1);
        // Unchanged, the text is not sent again.
        paint(r);
        expect(setLcdImage).toHaveBeenCalledTimes(1);
        vi.unstubAllGlobals();
    });
});
