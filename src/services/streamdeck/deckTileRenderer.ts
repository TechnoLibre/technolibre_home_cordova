/**
 * Draws Stream Deck key images on a canvas of the key's size and encodes
 * them as setKeyImage takes them. The canvas is rotated first on the
 * models whose LCD is mounted upside down, so the bytes come out
 * pre-rotated and the person sees the key upright.
 *
 * Only these canvas calls are used: translate, rotate, fillRect,
 * fillText, fillStyle, font, textAlign, textBaseline and toDataURL, plus
 * drawImage for a cover or a thumbnail.
 */
import type { DeckInfo } from "../../plugins/streamDeckPlugin";
import type { KeyFace } from "./deckKeyFaces";

export type TileFormat = "jpeg" | "png";

type KeyImage = DeckInfo["keyImage"];

/** The border drawn round the key of the album playing. */
const PLAYING_BORDER = "#f59e0b";

/** What setKeyImage takes for a deck: JPEG on the JPEG models, PNG on the
 *  BMP ones (Original v1, Mini), which the plugin converts to BMP and
 *  refuses in any other format. */
export function tileFormat(keyImage: KeyImage): TileFormat {
    return keyImage.format === "jpeg" ? "jpeg" : "png";
}

/** Base64 encoding of a tile's canvas, as setKeyImage takes it;
 *  `quality` only applies to JPEG. The encode is synchronous on purpose:
 *  a mobile WebView can run toBlob() as an idle task, which a page that
 *  is not redrawing only forces after a 4 s timeout; a paint that
 *  awaits its keys one by one pays that wait on every key. */
export function encodeCanvas(
    canvas: HTMLCanvasElement, format: TileFormat, quality: number,
): string {
    const dataUrl = canvas.toDataURL(
        format === "jpeg" ? "image/jpeg" : "image/png", quality,
    );
    const comma = dataUrl.indexOf(",");
    if (comma < 0) throw new Error("toDataURL returned no data");
    return dataUrl.substring(comma + 1);
}

/** A canvas of the key's size, its context rotated by the key's rotation. */
function keyCanvas(keyImage: KeyImage): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
    const { w, h } = keyImage;
    const rotationDeg = keyImage.rotation ?? 0;
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas 2d context unavailable");
    if (rotationDeg !== 0) {
        ctx.translate(w / 2, h / 2);
        ctx.rotate((rotationDeg * Math.PI) / 180);
        ctx.translate(-w / 2, -h / 2);
    }
    return { canvas, ctx };
}

function drawText(ctx: CanvasRenderingContext2D, w: number, h: number, icon: string, label: string): void {
    ctx.fillStyle = "#ffffff";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    // Icon (emoji): big, top half.
    ctx.font = `${Math.floor(h * 0.42)}px sans-serif`;
    ctx.fillText(icon, w / 2, h * 0.4);
    // Label: smaller, bottom quarter.
    ctx.font = `bold ${Math.floor(h * 0.18)}px sans-serif`;
    ctx.fillText(label, w / 2, h * 0.78);
}

/** Draws img over the whole key, cropped to the key's shape around its centre. */
function drawCover(ctx: CanvasRenderingContext2D, w: number, h: number, img: HTMLImageElement): void {
    const srcRatio = img.naturalWidth / img.naturalHeight;
    const dstRatio = w / h;
    let sx = 0, sy = 0, sw = img.naturalWidth, sh = img.naturalHeight;
    if (srcRatio > dstRatio) {
        sw = img.naturalHeight * dstRatio;
        sx = (img.naturalWidth - sw) / 2;
    } else {
        sh = img.naturalWidth / dstRatio;
        sy = (img.naturalHeight - sh) / 2;
    }
    ctx.drawImage(img, sx, sy, sw, sh, 0, 0, w, h);
}

/** A key with a background, an icon in its top half and a label below. */
export function renderTextTile(keyImage: KeyImage, icon: string, label: string, bg: string): string {
    const { w, h } = keyImage;
    const { canvas, ctx } = keyCanvas(keyImage);
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);
    drawText(ctx, w, h, icon, label);
    return encodeCanvas(canvas, tileFormat(keyImage), 0.9);
}

/** A key filled by img, cropped to the key's shape: a gallery thumbnail. */
export function renderCoverTile(keyImage: KeyImage, img: HTMLImageElement): string {
    const { w, h } = keyImage;
    const { canvas, ctx } = keyCanvas(keyImage);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, w, h);
    drawCover(ctx, w, h, img);
    return encodeCanvas(canvas, tileFormat(keyImage), 0.85);
}

/**
 * The key image of face. With cover, the cover fills the key and the
 * label, if any, sits on a dark band at the bottom; without, the icon
 * and the label are drawn on the face's background. The album playing
 * gets a border of max(3, w / 24) pixels.
 */
export function renderFaceTile(keyImage: KeyImage, face: KeyFace, cover: HTMLImageElement | null): string {
    if (face.blank) return renderTextTile(keyImage, "", "", "#000000");
    const { w, h } = keyImage;
    const { canvas, ctx } = keyCanvas(keyImage);
    ctx.fillStyle = face.bg;
    ctx.fillRect(0, 0, w, h);
    if (cover) {
        drawCover(ctx, w, h, cover);
        if (face.label !== "") {
            ctx.fillStyle = "rgba(0, 0, 0, 0.6)";
            ctx.fillRect(0, h * 0.64, w, h * 0.36);
            ctx.fillStyle = "#ffffff";
            ctx.textAlign = "center";
            ctx.textBaseline = "middle";
            ctx.font = `bold ${Math.floor(h * 0.18)}px sans-serif`;
            ctx.fillText(face.label, w / 2, h * 0.82);
        }
    } else {
        drawText(ctx, w, h, face.icon, face.label);
    }
    if (face.mark === "playing") {
        const b = Math.max(3, Math.round(w / 24));
        ctx.fillStyle = PLAYING_BORDER;
        ctx.fillRect(0, 0, w, b);
        ctx.fillRect(0, h - b, w, b);
        ctx.fillRect(0, 0, b, h);
        ctx.fillRect(w - b, 0, b, h);
    }
    return encodeCanvas(canvas, tileFormat(keyImage), cover ? 0.85 : 0.9);
}

/** Loads url into an image element; rejects when it does not load. */
export function loadImage(url: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        // Capacitor file:// URLs are same-origin to the WebView via its
        // custom scheme: no CORS attribute is needed and toDataURL() does
        // not taint the canvas.
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error(`load failed: ${url}`));
        img.src = url;
    });
}
