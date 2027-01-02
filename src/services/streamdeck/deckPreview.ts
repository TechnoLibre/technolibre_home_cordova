/**
 * The key editor's picture of a deck, drawn by the deck's own renderers
 * so that what the editor shows is what the deck shows: each key face by
 * renderFaceTile, the Neo's info strip by renderInfoBar and the Plus's
 * LCD by renderLcd, encoded as the deck takes them, then shown as data
 * URLs.
 *
 * The editor draws a key upright (rotation 0): the deck's pre-rotation
 * only undoes how its screen is mounted. The info strip comes out of
 * renderInfoBar rotated as the Neo takes it, so the editor turns it back
 * when it shows it.
 *
 * Every face drawn is kept in a TileCache under the look that draws it
 * (faceKey, the model's key size and format, the cover at hand), so
 * pages that share keys share their images, and a re-render draws only
 * the faces that changed. The cache holds at most PREVIEW_TILE_MAX images
 * and lets go of the one used least recently when full, one at a time:
 * the faces a render shows stay, and the stale looks (a face drawn
 * before its cover loaded, before the music changed) go first.
 */
import type { DeckInfo, DeckModel } from "../../plugins/streamDeckPlugin";
import { actionBackground, faceKey, type KeyFace, type Translate } from "./deckKeyFaces";
import { DECK_GRIDS } from "./deckModels";
import { renderInfoBar, renderLcd, type NowPlayingView } from "./deckNowPlaying";
import { renderFaceTile, tileFormat } from "./deckTileRenderer";
import type { NeoLedSettings } from "./neoLeds";

/**
 * Images a TileCache keeps: twice the keys of ten XL pages, so the faces
 * one render shows fit beside as many stale looks.
 */
export const PREVIEW_TILE_MAX = 640;

/** The models whose keys take BMP, written from PNG (DeckRegistry.java). */
const BMP_MODELS: readonly DeckModel[] = ["original_v1", "mini"];

/** The screens beside the keys, as DeckRegistry.java declares them; a plugged deck's DeckInfo stays authoritative. */
export interface DeckScreens {
    infoBar?: { w: number; h: number };
    touchPoints?: number;
    lcd?: { w: number; h: number };
    dials?: number;
}

export const DECK_SCREENS: Readonly<Partial<Record<DeckModel, DeckScreens>>> = {
    neo: { infoBar: { w: 248, h: 58 }, touchPoints: 2 },
    plus: { lcd: { w: 800, h: 100 }, dials: 4 },
};

/** The key image of model as the editor draws it: the deck's size and format, upright. */
export function previewKeyImage(model: DeckModel): DeckInfo["keyImage"] {
    const px = DECK_GRIDS[model].keyPx;
    return { w: px, h: px, format: BMP_MODELS.includes(model) ? "bmp_bgr_rot180" : "jpeg", rotation: 0 };
}

/** The faces drawn, by look, the one used last at the end of the Map's order. */
export class TileCache {
    private readonly tiles = new Map<string, string>();
    /** A draw failed for want of a canvas: no other is tried. */
    private unavailable = false;

    /**
     * The data URL of face drawn on a key of model, cover drawn over it
     * when at hand; null where no canvas can be drawn (the caller then
     * shows the face as text).
     */
    tile(face: KeyFace, model: DeckModel, cover: HTMLImageElement | null): string | null {
        if (this.unavailable) return null;
        const keyImage = previewKeyImage(model);
        const format = tileFormat(keyImage);
        const id = `${faceKey(face)}|${keyImage.w}|${format}|${cover ? face.cover : ""}`;
        const hit = this.tiles.get(id);
        if (hit !== undefined) {
            this.tiles.delete(id);
            this.tiles.set(id, hit);
            return hit;
        }
        let url: string;
        try {
            url = `data:image/${format};base64,${renderFaceTile(keyImage, face, cover)}`;
        } catch {
            this.unavailable = true;
            return null;
        }
        if (this.tiles.size >= PREVIEW_TILE_MAX) {
            const oldest = this.tiles.keys().next();
            if (!oldest.done) this.tiles.delete(oldest.value);
        }
        this.tiles.set(id, url);
        return url;
    }

    size(): number {
        return this.tiles.size;
    }
}

/** What the screens show in the editor when no music plays: a song of an album, playing. */
export function sampleNowPlaying(t: Translate): NowPlayingView {
    return {
        title: t("streamdeck.keys.sample_title"),
        track: t("media.player.track_of", { index: 3, count: 12 }),
        album: t("streamdeck.keys.sample_album"),
        time: "-2:31",
        playing: true,
        albumId: null,
    };
}

/**
 * The data URL of the screen of model showing view: the Neo's strip (as
 * the deck takes it, rotated 180°) or the Plus's LCD; null for a model
 * without a screen, or where no canvas can be drawn.
 */
export function screenImage(model: DeckModel, view: NowPlayingView): string | null {
    const screens = DECK_SCREENS[model];
    try {
        if (screens?.infoBar) return `data:image/jpeg;base64,${renderInfoBar(screens.infoBar, view)}`;
        if (screens?.lcd) return `data:image/jpeg;base64,${renderLcd(screens.lcd, view, null)}`;
    } catch {
        return null;
    }
    return null;
}

/**
 * The colour each Neo touch point glows in at rest, [left, right], as
 * the LED settings choose it: the music keys' own (previous, next) or
 * white; null for a LED that stays dark at rest (lights off, or no glow).
 */
export function neoTouchGlow(settings: NeoLedSettings): [string | null, string | null] {
    if (!settings.enabled || settings.idle === "off") return [null, null];
    if (settings.colour === "white") return ["#ffffff", "#ffffff"];
    return [actionBackground("media_previous"), actionBackground("media_next")];
}
