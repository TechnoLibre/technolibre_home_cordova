import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type KeyFace } from "../services/streamdeck/deckKeyFaces";
import { NEO_LED_DEFAULTS } from "../services/streamdeck/neoLeds";
import {
    DECK_SCREENS,
    neoTouchGlow,
    previewKeyImage,
    PREVIEW_TILE_MAX,
    sampleNowPlaying,
    screenImage,
    TileCache,
} from "../services/streamdeck/deckPreview";

const echo = (key: string, params?: Record<string, string | number>) =>
    params ? `${key}${JSON.stringify(params)}` : key;

interface Drawn {
    texts: string[];
    rotated: boolean;
    image: boolean;
}

let created = 0;

function stubCanvas(): void {
    created = 0;
    vi.stubGlobal("document", {
        createElement: () => {
            created++;
            const drawn: Drawn = { texts: [], rotated: false, image: false };
            const ctx = {
                font: "", textAlign: "", textBaseline: "", fillStyle: "",
                translate() {}, rotate() { drawn.rotated = true; },
                fillRect() {}, drawImage() { drawn.image = true; },
                fillText(s: string) { if (s !== "") drawn.texts.push(s); },
                measureText: (s: string) => ({ width: s.length * 10 }),
            };
            return {
                width: 0, height: 0,
                getContext: () => ctx,
                toDataURL: (mime: string) => `data:${mime};base64,` + Buffer.from(JSON.stringify(drawn)).toString("base64"),
            };
        },
    });
}

function drawnOf(url: string): Drawn {
    return JSON.parse(Buffer.from(url.slice(url.indexOf(",") + 1), "base64").toString());
}

function face(over: Partial<KeyFace> = {}): KeyFace {
    return { icon: "▶️", label: "Lecture", bg: "#be185d", cover: null, mark: "none", missing: false, blank: false, ...over };
}

describe("deckPreview — key images", () => {
    it("draws a key upright, at the model's key size, in the model's image format", () => {
        expect(previewKeyImage("mk2")).toEqual({ w: 72, h: 72, format: "jpeg", rotation: 0 });
        expect(previewKeyImage("mini").format).not.toBe("jpeg");
        expect(previewKeyImage("plus")).toMatchObject({ w: 120, h: 120 });
    });

    it("names the screens beside the keys: the Neo's strip and touch points, the Plus's LCD and dials", () => {
        expect(DECK_SCREENS.neo).toEqual({ infoBar: { w: 248, h: 58 }, touchPoints: 2 });
        expect(DECK_SCREENS.plus).toEqual({ lcd: { w: 800, h: 100 }, dials: 4 });
        expect(DECK_SCREENS.mk2).toBeUndefined();
    });
});

describe("deckPreview — TileCache", () => {
    beforeEach(stubCanvas);
    afterEach(() => vi.unstubAllGlobals());

    it("renders a face with the deck's renderer and gives it back as a data URL", () => {
        const cache = new TileCache();
        const url = cache.tile(face(), "mk2", null);
        expect(url?.startsWith("data:image/jpeg;base64,")).toBe(true);
        expect(drawnOf(url!).texts).toEqual(["▶️", "Lecture"]);
        expect(drawnOf(url!).rotated).toBe(false);
    });

    it("draws a face once per look: the same face again is read from the cache", () => {
        const cache = new TileCache();
        const a = cache.tile(face(), "mk2", null);
        const b = cache.tile(face(), "mk2", null);
        expect(b).toBe(a);
        expect(created).toBe(1);
        cache.tile(face(), "plus", null);
        expect(created).toBe(2);
    });

    it("draws the cover once it is loaded, in place of the face without it", () => {
        const cache = new TileCache();
        const cover = { naturalWidth: 10, naturalHeight: 10 } as HTMLImageElement;
        const without = cache.tile(face({ cover: "file://c.jpg" }), "mk2", null);
        const withCover = cache.tile(face({ cover: "file://c.jpg" }), "mk2", cover);
        expect(drawnOf(without!).image).toBe(false);
        expect(drawnOf(withCover!).image).toBe(true);
    });

    it("keeps at most PREVIEW_TILE_MAX images, twice the keys of ten XL pages", () => {
        expect(PREVIEW_TILE_MAX).toBeGreaterThanOrEqual(2 * 10 * 32);
        const cache = new TileCache();
        for (let i = 0; i <= PREVIEW_TILE_MAX; i++) cache.tile(face({ label: `L${i}` }), "mk2", null);
        expect(cache.size()).toBe(PREVIEW_TILE_MAX);
    });

    it("a full cache lets go of the image used least recently, one at a time, never all of them", () => {
        const cache = new TileCache();
        for (let i = 0; i < PREVIEW_TILE_MAX; i++) cache.tile(face({ label: `L${i}` }), "mk2", null);
        // L0 is used again: L1 is now the oldest.
        cache.tile(face({ label: "L0" }), "mk2", null);
        cache.tile(face({ label: "new" }), "mk2", null);
        const drawn = created;
        cache.tile(face({ label: "L0" }), "mk2", null);
        cache.tile(face({ label: `L${PREVIEW_TILE_MAX - 1}` }), "mk2", null);
        expect(created).toBe(drawn);
        cache.tile(face({ label: "L1" }), "mk2", null);
        expect(created).toBe(drawn + 1);
    });

    it("answers null where no canvas can be drawn, and tries no other", () => {
        let tries = 0;
        vi.stubGlobal("document", { createElement: () => { tries++; return { getContext: () => null }; } });
        const cache = new TileCache();
        expect(cache.tile(face(), "mk2", null)).toBeNull();
        expect(cache.tile(face({ label: "B" }), "mk2", null)).toBeNull();
        expect(tries).toBe(1);
    });
});

describe("deckPreview — screens", () => {
    beforeEach(stubCanvas);
    afterEach(() => vi.unstubAllGlobals());

    it("the sample now playing has a title, a track and a time", () => {
        const v = sampleNowPlaying(echo);
        expect(v.title).toBe("streamdeck.keys.sample_title");
        expect(v.track).toBe('media.player.track_of{"index":3,"count":12}');
        expect(v.time).toMatch(/^-\d+:\d\d$/);
        expect(v.playing).toBe(true);
    });

    it("draws the Neo's strip with the deck's renderer, rotated as the deck takes it", () => {
        const url = screenImage("neo", sampleNowPlaying(echo));
        expect(drawnOf(url!).rotated).toBe(true);
        // The strip cuts the title to its width with « … ».
        expect(drawnOf(url!).texts[0].startsWith("streamdeck.keys.sam")).toBe(true);
        expect(drawnOf(url!).texts).toContain("-2:31");
    });

    it("draws the Plus's LCD upright, and nothing for a model without a screen", () => {
        const url = screenImage("plus", sampleNowPlaying(echo));
        expect(drawnOf(url!).rotated).toBe(false);
        expect(drawnOf(url!).texts).toContain("streamdeck.keys.sample_title");
        expect(screenImage("mk2", sampleNowPlaying(echo))).toBeNull();
    });
});

describe("deckPreview — Neo touch point glow", () => {
    it("glows in the music keys' colour, or white", () => {
        expect(neoTouchGlow(NEO_LED_DEFAULTS)).toEqual(["#be185d", "#be185d"]);
        expect(neoTouchGlow({ ...NEO_LED_DEFAULTS, colour: "white" })).toEqual(["#ffffff", "#ffffff"]);
    });

    it("stays dark when the lights are off or never glow at rest", () => {
        expect(neoTouchGlow({ ...NEO_LED_DEFAULTS, enabled: false })).toEqual([null, null]);
        expect(neoTouchGlow({ ...NEO_LED_DEFAULTS, idle: "off" })).toEqual([null, null]);
    });
});
