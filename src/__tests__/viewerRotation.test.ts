import { describe, expect, it } from "vitest";

import { autoRotation, imageBox, nextQuarterTurn, totalRotation, turnPan } from "../services/gallery/viewerRotation";

describe("viewer rotation", () => {
    it("↻ turns a quarter clockwise, 270 back to 0", () => {
        expect(nextQuarterTurn(0)).toBe(90);
        expect(nextQuarterTurn(90)).toBe(180);
        expect(nextQuarterTurn(180)).toBe(270);
        expect(nextQuarterTurn(270)).toBe(0);
    });

    it("the manual turn adds to the automatic one, modulo a full turn", () => {
        expect(totalRotation(0, 0)).toBe(0);
        expect(totalRotation(0, 270)).toBe(270);
        expect(totalRotation(90, 90)).toBe(180);
        expect(totalRotation(90, 270)).toBe(0);
        expect(totalRotation(90, 180)).toBe(270);
    });

    it("auto-rotation turns an image whose orientation differs from the viewer's", () => {
        // A landscape photo in a portrait viewer, and the reverse
        expect(autoRotation(1600, 900, 400, 700)).toBe(90);
        expect(autoRotation(900, 1600, 700, 400)).toBe(90);
        // Same orientation
        expect(autoRotation(900, 1600, 400, 700)).toBe(0);
        expect(autoRotation(1600, 900, 700, 400)).toBe(0);
        // A nearly square image: nothing to gain
        expect(autoRotation(1000, 970, 400, 700)).toBe(0);
        // An image not loaded yet
        expect(autoRotation(0, 0, 400, 700)).toBe(0);
    });

    it("the box keeps the viewer's size for 0 and 180 and swaps it for 90 and 270", () => {
        const normal = { width: "100%", height: "calc(100% - 64px)" };
        const swapped = { width: "636px", height: "400px" };
        expect(imageBox(0, 400, 700, 64)).toEqual(normal);
        expect(imageBox(180, 400, 700, 64)).toEqual(normal);
        expect(imageBox(90, 400, 700, 64)).toEqual(swapped);
        expect(imageBox(270, 400, 700, 64)).toEqual(swapped);
    });

    it("a turned box falls back to percentages before the viewer is measured", () => {
        expect(imageBox(90, 0, 0, 64)).toEqual({ width: "calc(100% - 64px)", height: "100%" });
        expect(imageBox(270, 0, 0, 64)).toEqual({ width: "calc(100% - 64px)", height: "100%" });
    });

    it("a quarter turn turns the pan with the image, a centred image stays centred", () => {
        expect(turnPan(10, 20)).toEqual({ tx: -20, ty: 10 });
        expect(turnPan(-20, 10)).toEqual({ tx: -10, ty: -20 });
        expect(turnPan(0, 0)).toEqual({ tx: 0, ty: 0 });
        // Four quarter turns bring the pan back
        let pan = { tx: 7, ty: -3 };
        for (let i = 0; i < 4; i++) pan = turnPan(pan.tx, pan.ty);
        expect(pan).toEqual({ tx: 7, ty: -3 });
    });
});
