// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the page on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
const heading = vi.hoisted(() => ({ last: null as { props: { actions?: HeadingAction[] } } | null }));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<h1 class="heading-stub" t-esc="props.title"/>`;
        setup() {
            heading.last = this as unknown as { props: { actions?: HeadingAction[] } };
        }
    }
    return { HeadingComponent };
});

import { App } from "@odoo/owl";
import { __clearPluginMocks, __setPluginMock } from "../__mocks__/@capacitor/core";
import { ApplicationsGalleryComponent } from "../components/applications/gallery/applications_gallery_component";
import type { HeadingAction } from "../components/heading/heading_actions";
import { t } from "../i18n";
import { translations as fr } from "../i18n/fr";
import { declsOf, sheet } from "./themeSheets";

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };

const PIXEL = "data:image/png;base64,iVBORw0KGgo=";

let root: HTMLElement;
let owlApp: { destroy(): void } | null = null;
let setImmersive: ReturnType<typeof vi.fn>;

async function mountGallery(): Promise<void> {
    const notes = [{
        id: "n1", title: "Chantier", date: "2026-01-01T00:00:00Z",
        entries: [
            { id: "e1", type: "photo", params: { path: PIXEL } },
            { id: "e2", type: "photo", params: { path: PIXEL } },
        ],
    }];
    const env = {
        eventBus: Object.assign(new EventTarget(), { trigger: vi.fn() }),
        databaseService: { getAllNotes: vi.fn(async () => notes) },
    };
    const app = new App(ApplicationsGalleryComponent, { env, props: {} });
    await app.mount(root);
    owlApp = app;
    await settle();
}

const q = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector<T>(sel);
const viewer = () => q(".gallery__viewer");
const fullscreenButton = () => q<HTMLButtonElement>(".gallery__viewer__btn--fullscreen");

/** The popstate of Android's back over the history entry the full screen took. */
function back(): void {
    const rest = { ...(window.history.state ?? {}) };
    delete rest.galleryFullscreen;
    window.history.replaceState(rest, "");
    window.dispatchEvent(new PopStateEvent("popstate", { state: rest }));
}

async function openViewer(): Promise<void> {
    q<HTMLButtonElement>(".gallery__tile")!.click();
    await settle();
}

beforeEach(() => {
    vi.spyOn(window.history, "back").mockImplementation(() => back());
    window.history.replaceState({}, "");
    setImmersive = vi.fn(async () => undefined);
    __setPluginMock("HardwarePlugin", { setImmersive });
    root = document.createElement("div");
    document.body.appendChild(root);
});

afterEach(() => {
    owlApp?.destroy();
    owlApp = null;
    root.remove();
    __clearPluginMocks();
    vi.restoreAllMocks();
});

describe("Gallery viewer — full screen", () => {
    it("the two-arrow button puts the image in full screen and back", async () => {
        await mountGallery();
        await openViewer();
        const button = fullscreenButton()!;
        expect(button.textContent).toBe("⤢");
        expect(button.getAttribute("aria-label")).toBe(t("aria.gallery_fullscreen_on"));
        expect(viewer()!.classList.contains("gallery__viewer--fullscreen")).toBe(false);
        expect(q(".heading-stub")).not.toBeNull();

        button.click();
        await settle();
        expect(viewer()!.classList.contains("gallery__viewer--fullscreen")).toBe(true);
        expect(q(".heading-stub")).toBeNull();
        expect(setImmersive).toHaveBeenLastCalledWith({ on: true });
        expect(fullscreenButton()!.textContent).toBe("⤡");
        expect(fullscreenButton()!.getAttribute("aria-label")).toBe(t("aria.gallery_fullscreen_off"));

        fullscreenButton()!.click();
        await settle();
        expect(viewer()!.classList.contains("gallery__viewer--fullscreen")).toBe(false);
        expect(q(".heading-stub")).not.toBeNull();
        expect(setImmersive).toHaveBeenLastCalledWith({ on: false });
        // The viewer stays on the same image.
        expect(q(".gallery__viewer__counter")?.textContent).toBe("1 / 2");
    });

    it("Android's back leaves the full screen first, the viewer stays open", async () => {
        await mountGallery();
        await openViewer();
        fullscreenButton()!.click();
        await settle();
        back();
        await settle();
        expect(viewer()!.classList.contains("gallery__viewer--fullscreen")).toBe(false);
        expect(viewer()).not.toBeNull();
        expect(setImmersive).toHaveBeenLastCalledWith({ on: false });
    });

    it("closing the viewer in full screen gives the bars back", async () => {
        await mountGallery();
        await openViewer();
        fullscreenButton()!.click();
        await settle();
        q<HTMLButtonElement>(".gallery__viewer__btn--close")!.click();
        await settle();
        expect(viewer()).toBeNull();
        expect(q(".gallery__mosaic")).not.toBeNull();
        expect(q(".heading-stub")).not.toBeNull();
        expect(setImmersive).toHaveBeenLastCalledWith({ on: false });
    });

    it("leaving the page in full screen gives the bars back", async () => {
        await mountGallery();
        await openViewer();
        fullscreenButton()!.click();
        await settle();
        owlApp!.destroy();
        owlApp = null;
        expect(setImmersive).toHaveBeenLastCalledWith({ on: false });
    });

    describe("the rotation of the shown image", () => {
        /** The viewer's size, by whether it covers the window. */
        let sizes = { normal: { w: 400, h: 700 }, full: { w: 400, h: 800 } };
        /** The natural size of every image. */
        let natural = { w: 1600, h: 900 };
        /** Date.now, moved by the tests so two touches read as a double tap or not. */
        let clock = 0;
        const sizeOf = (el: HTMLElement) =>
            el.classList.contains("gallery__viewer--fullscreen") ? sizes.full : sizes.normal;

        beforeEach(() => {
            sizes = { normal: { w: 400, h: 700 }, full: { w: 400, h: 800 } };
            natural = { w: 1600, h: 900 };
            clock = 100_000;
            heading.last = null;
            localStorage.removeItem("gallery.autoRotate");
            vi.spyOn(Date, "now").mockImplementation(() => clock);
            vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
                return sizeOf(this).w;
            });
            vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
                return sizeOf(this).h;
            });
            vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockImplementation(() => natural.w);
            vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockImplementation(() => natural.h);
        });

        afterEach(() => localStorage.removeItem("gallery.autoRotate"));

        const image = () => q<HTMLImageElement>(".gallery__viewer__img")!;
        const rotateButton = () => q<HTMLButtonElement>(".gallery__viewer__btn--rotate")!;
        const style = () => image().getAttribute("style") ?? "";
        /** The shown rotation, in degrees. */
        const rotation = () => Number(/rotate\((\d+)deg\)/.exec(style())?.[1]);
        const scale = () => Number(/scale\(([\d.]+)\)/.exec(style())?.[1]);
        const pan = () => /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(style())!.slice(1).map(Number);
        const NORMAL = "width: 100%; height: calc(100% - 64px);";
        const SWAPPED = "width: 636px; height: 400px;";

        async function load(): Promise<void> {
            image().dispatchEvent(new Event("load"));
            await settle();
        }
        async function openLoaded(): Promise<void> {
            await openViewer();
            await load();
        }
        async function turn(): Promise<void> {
            rotateButton().click();
            await settle();
        }
        /** A touch event on the viewer; each point is [clientX, clientY]. */
        async function touch(type: string, points: number[][], target: Element = image()): Promise<void> {
            const list = points.map(([clientX, clientY]) => ({ clientX, clientY }));
            const ev = new Event(type, { bubbles: true });
            Object.defineProperty(ev, "touches", { value: type === "touchend" ? [] : list });
            Object.defineProperty(ev, "changedTouches", { value: list });
            target.dispatchEvent(ev);
            await settle();
        }
        /** Pinches from fingers 100 px apart to 200 px: scale 2. */
        async function pinchToTwo(): Promise<void> {
            clock += 1000;
            await touch("touchstart", [[100, 300], [200, 300]]);
            await touch("touchmove", [[50, 300], [250, 300]]);
            await touch("touchend", []);
        }
        /** The menu's « Rotation automatique » action, from the heading's props. */
        const autoRotateAction = () => (heading.last!.props.actions ?? []).find((a) => a.id === "gallery-auto-rotate")!;

        it("↻ is a plain button « Tourner de 90° »: its colour tells no state", async () => {
            await mountGallery();
            await openLoaded();
            expect(rotateButton().textContent).toBe("↻");
            expect(rotateButton().getAttribute("aria-label")).toBe(t("aria.gallery_rotate"));
            expect(fr["aria.gallery_rotate"]).toBe("Tourner de 90°");
            expect(rotateButton().hasAttribute("aria-pressed")).toBe(false);
            await turn();
            expect(rotateButton().className).toBe("gallery__viewer__btn gallery__viewer__btn--rotate");
            expect(rotateButton().getAttribute("aria-label")).toBe(t("aria.gallery_rotate"));
            expect(viewer()!.classList.contains("gallery__viewer--fullscreen")).toBe(false);
        });

        it("without auto-rotation each ↻ turns 90° more, the box swapped at 90 and 270", async () => {
            localStorage.setItem("gallery.autoRotate", "false");
            natural = { w: 900, h: 1600 };
            await mountGallery();
            await openLoaded();
            const seen: Array<[number, boolean]> = [[rotation(), style().includes(SWAPPED)]];
            for (let i = 0; i < 4; i++) {
                await turn();
                seen.push([rotation(), style().includes(SWAPPED)]);
            }
            expect(seen).toEqual([[0, false], [90, true], [180, false], [270, true], [0, false]]);
            expect(style()).toContain(NORMAL);
        });

        it("with auto-rotation the manual turn adds to the automatic one", async () => {
            await mountGallery();
            await openLoaded();
            expect(rotation()).toBe(90);
            expect(style()).toContain(SWAPPED);
            await turn();
            expect(rotation()).toBe(180);
            expect(style()).toContain(NORMAL);
            await turn();
            expect(rotation()).toBe(270);
            expect(style()).toContain(SWAPPED);
            await turn();
            expect(rotation()).toBe(0);
            expect(style()).toContain(NORMAL);
        });

        it("an image already matching the screen, or nearly square, turns too", async () => {
            for (const size of [{ w: 900, h: 1600 }, { w: 1000, h: 970 }]) {
                natural = size;
                await mountGallery();
                await openLoaded();
                expect(rotation()).toBe(0);
                await turn();
                expect(rotation()).toBe(90);
                owlApp!.destroy();
                owlApp = null;
                root.replaceChildren();
            }
        });

        it("another image, or the viewer opened again, starts from its own orientation", async () => {
            await mountGallery();
            await openLoaded();
            await turn();
            await turn();
            expect(rotation()).toBe(270);
            q<HTMLButtonElement>(".gallery__viewer__btn--next")!.click();
            await settle();
            expect(rotation()).toBe(0);
            await load();
            expect(rotation()).toBe(90);
            await turn();
            q<HTMLButtonElement>(".gallery__viewer__btn--prev")!.click();
            await settle();
            await load();
            expect(rotation()).toBe(90);
            await turn();
            q<HTMLButtonElement>(".gallery__viewer__btn--close")!.click();
            await settle();
            await openLoaded();
            expect(rotation()).toBe(90);
            expect(style()).toContain(SWAPPED);
        });

        it("pinch, pan and double tap work on the turned image, which stays turned", async () => {
            localStorage.setItem("gallery.autoRotate", "false");
            await mountGallery();
            await openLoaded();
            await turn();
            await pinchToTwo();
            expect(scale()).toBe(2);
            expect(rotation()).toBe(90);
            clock += 1000;
            await touch("touchstart", [[100, 100]]);
            await touch("touchmove", [[130, 80]]);
            await touch("touchend", [[130, 80]]);
            expect(pan()).toEqual([30, -20]);
            expect(rotation()).toBe(90);
            expect(style()).toContain(SWAPPED);
            // A double tap zooms back out, the rotation kept
            clock += 1000;
            await touch("touchstart", [[100, 100]]);
            await touch("touchend", [[100, 100]]);
            clock += 100;
            await touch("touchstart", [[100, 100]]);
            await touch("touchend", [[100, 100]]);
            expect(scale()).toBe(1);
            expect(pan()).toEqual([0, 0]);
            expect(rotation()).toBe(90);
            // And zooms in again
            clock += 1000;
            await touch("touchstart", [[100, 100]]);
            clock += 100;
            await touch("touchstart", [[100, 100]]);
            expect(scale()).toBe(2);
            expect(rotation()).toBe(90);
        });

        it("↻ tapped quickly several times turns the image without zooming it", async () => {
            localStorage.setItem("gallery.autoRotate", "false");
            await mountGallery();
            await openLoaded();
            /** A finger tap on ↻: touchstart, touchend, then the click. */
            async function tapRotate(): Promise<void> {
                await touch("touchstart", [[380, 20]], rotateButton());
                await touch("touchend", [[380, 20]], rotateButton());
                await turn();
            }
            clock += 1000;
            await tapRotate();
            clock += 150;
            await tapRotate();
            expect(rotation()).toBe(180);
            expect(scale()).toBe(1);
            clock += 150;
            await tapRotate();
            expect(rotation()).toBe(270);
            expect(scale()).toBe(1);
            // A tap on the image right after ↻ is no double tap either
            clock += 150;
            await touch("touchstart", [[100, 100]]);
            await touch("touchend", [[100, 100]]);
            expect(scale()).toBe(1);
        });

        it("↻ while zoomed keeps the zoom and turns the pan with the image", async () => {
            localStorage.setItem("gallery.autoRotate", "false");
            await mountGallery();
            await openLoaded();
            await pinchToTwo();
            clock += 1000;
            await touch("touchstart", [[100, 100]]);
            await touch("touchmove", [[130, 80]]);
            await touch("touchend", [[130, 80]]);
            await turn();
            expect(scale()).toBe(2);
            expect(pan()).toEqual([20, 30]);
            expect(rotation()).toBe(90);
        });

        it("a swipe on the turned image pages to the next one, unturned", async () => {
            localStorage.setItem("gallery.autoRotate", "false");
            await mountGallery();
            await openLoaded();
            await turn();
            clock += 1000;
            await touch("touchstart", [[300, 300]]);
            await touch("touchend", [[200, 300]]);
            expect(q(".gallery__viewer__counter")?.textContent).toBe("2 / 2");
            await load();
            expect(rotation()).toBe(0);
        });

        it("a manual turn follows the full screen: the box takes the whole window", async () => {
            localStorage.setItem("gallery.autoRotate", "false");
            natural = { w: 900, h: 1600 };
            await mountGallery();
            await openLoaded();
            await turn();
            await turn();
            await turn();
            expect(rotation()).toBe(270);
            expect(style()).toContain(SWAPPED);
            fullscreenButton()!.click();
            await settle();
            expect(rotation()).toBe(270);
            expect(style()).toContain("width: 736px; height: 400px;");
        });

        it("the full screen gives the rotated image the whole window, and back", async () => {
            await mountGallery();
            await openLoaded();
            expect(style()).toContain(SWAPPED);
            fullscreenButton()!.click();
            await settle();
            expect(style()).toContain("width: 736px; height: 400px;");
            fullscreenButton()!.click();
            await settle();
            expect(style()).toContain(SWAPPED);
        });

        it("the system bars hiding resize the window: the image follows", async () => {
            await mountGallery();
            await openLoaded();
            fullscreenButton()!.click();
            await settle();
            sizes.full = { w: 400, h: 860 };
            window.dispatchEvent(new Event("resize"));
            await settle();
            expect(style()).toContain("width: 796px; height: 400px;");
        });

        it("⋮ › « Rotation automatique » re-evaluates the open image, the manual turn kept", async () => {
            await mountGallery();
            await openLoaded();
            expect(autoRotateAction().checked).toBe(true);
            await turn();
            expect(rotation()).toBe(180);
            autoRotateAction().onSelect();
            await settle();
            expect(autoRotateAction().checked).toBe(false);
            expect(localStorage.getItem("gallery.autoRotate")).toBe("false");
            expect(rotation()).toBe(90);
            expect(style()).toContain(SWAPPED);
            autoRotateAction().onSelect();
            await settle();
            expect(autoRotateAction().checked).toBe(true);
            expect(localStorage.getItem("gallery.autoRotate")).toBe("true");
            expect(rotation()).toBe(180);
        });
    });

    it("the full screen viewer covers the whole window", () => {
        const d = declsOf(sheet("components/applications/gallery/applications_gallery_component.scss"), ".gallery__viewer--fullscreen");
        expect(d.position).toBe("fixed");
        expect(d.inset).toBe("0");
    });
});
