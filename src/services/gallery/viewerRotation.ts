/**
 * The gallery viewer's rotation, on screen only: the image file is never
 * changed. A rotation is a quarter turn clockwise, 0, 90, 180 or 270
 * degrees; the shown rotation is the automatic one (autoRotation) plus
 * the manual one the ↻ button adds (nextQuarterTurn).
 */

/** A rotation of the viewer's image, in degrees clockwise. */
export type QuarterTurn = 0 | 90 | 180 | 270;

/** Below this relative difference between its sides an image counts as square. */
const SQUARE_RATIO = 0.05;

/** The rotation after one more ↻: a quarter turn clockwise, 270 back to 0. */
export function nextQuarterTurn(rot: QuarterTurn): QuarterTurn {
    return ((rot + 90) % 360) as QuarterTurn;
}

/** The shown rotation: the automatic one plus the manual one, modulo a full turn. */
export function totalRotation(auto: QuarterTurn, manual: QuarterTurn): QuarterTurn {
    return ((auto + manual) % 360) as QuarterTurn;
}

/**
 * The automatic rotation of an image of natural size iw × ih in a viewer of
 * vw × vh: 90 when one is landscape and the other portrait, so the image
 * fills the viewer; 0 when they match, for a nearly square image (sides
 * within SQUARE_RATIO) and for an image not loaded yet (a side 0).
 */
export function autoRotation(iw: number, ih: number, vw: number, vh: number): QuarterTurn {
    if (!iw || !ih) return 0;
    if (Math.abs(iw - ih) / Math.max(iw, ih) < SQUARE_RATIO) return 0;
    return iw > ih === vw > vh ? 0 : 90;
}

/**
 * The CSS size of the <img> box for rotation rot in a viewer of vw × vh
 * whose caption strip takes captionPx at the bottom. At 0 and 180 the box
 * fills the viewer above the caption, in percentages. At 90 and 270 its
 * sides swap, so the turned box fits the same area: width the viewer's
 * height less the caption, height the viewer's width. Percentages of the
 * parent cannot say « width = parent's height », so these are pixels; a
 * viewer not measured yet (a side 0) falls back to percentages.
 */
export function imageBox(
    rot: QuarterTurn,
    vw: number,
    vh: number,
    captionPx: number,
): { width: string; height: string } {
    if (rot === 0 || rot === 180) return { width: "100%", height: `calc(100% - ${captionPx}px)` };
    return {
        width: vh > 0 ? `${vh - captionPx}px` : `calc(100% - ${captionPx}px)`,
        height: vw > 0 ? `${vw}px` : "100%",
    };
}

/**
 * The pan (tx, ty, screen pixels) after the image turns a quarter
 * clockwise about its centre: the same vector turned with it, so the part
 * of a zoomed image at the viewer's centre stays near it. Near and not
 * exactly: the box swaps its sides at each quarter turn, which changes the
 * scale at which the image fits it.
 */
export function turnPan(tx: number, ty: number): { tx: number; ty: number } {
    return { tx: 0 - ty, ty: tx };
}
