// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the page on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("../components/heading/heading_component", async () => {
    const { Component, xml } = await import("@odoo/owl");
    class HeadingComponent extends Component {
        static template = xml`<h1 class="heading-stub" t-esc="props.title"/>`;
    }
    return { HeadingComponent };
});

import { App } from "@odoo/owl";
import { __clearPluginMocks, __setPluginMock } from "../__mocks__/@capacitor/core";
import { ApplicationsGalleryComponent } from "../components/applications/gallery/applications_gallery_component";
import { t } from "../i18n";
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

    it("auto-rotation keeps its own button, a rotation glyph", async () => {
        await mountGallery();
        await openViewer();
        const rotate = q<HTMLButtonElement>(".gallery__viewer__btn--rotate")!;
        expect(rotate.textContent).toBe("↻");
        expect(rotate.getAttribute("aria-label")).toBe(t("aria.autorotate_on"));
        rotate.click();
        await settle();
        expect(viewer()!.classList.contains("gallery__viewer--fullscreen")).toBe(false);
        expect(q(".gallery__viewer__btn--rotate")!.getAttribute("aria-label")).toBe(t("aria.autorotate_off"));
    });

    describe("a rotated image follows the viewer's size", () => {
        /** The viewer's size, by whether it covers the window. */
        let sizes = { normal: { w: 400, h: 700 }, full: { w: 400, h: 800 } };
        const sizeOf = (el: HTMLElement) =>
            el.classList.contains("gallery__viewer--fullscreen") ? sizes.full : sizes.normal;

        beforeEach(() => {
            sizes = { normal: { w: 400, h: 700 }, full: { w: 400, h: 800 } };
            localStorage.removeItem("gallery.autoRotate");
            vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (this: HTMLElement) {
                return sizeOf(this).w;
            });
            vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
                return sizeOf(this).h;
            });
            // A landscape photo, turned a quarter on a portrait viewer.
            vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(1600);
            vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(900);
        });

        const image = () => q<HTMLImageElement>(".gallery__viewer__img")!;
        async function openLoaded(): Promise<void> {
            await openViewer();
            image().dispatchEvent(new Event("load"));
            await settle();
        }

        it("the full screen gives the rotated image the whole window, and back", async () => {
            await mountGallery();
            await openLoaded();
            expect(image().getAttribute("style")).toContain("width: 636px; height: 400px;");
            fullscreenButton()!.click();
            await settle();
            expect(image().getAttribute("style")).toContain("width: 736px; height: 400px;");
            fullscreenButton()!.click();
            await settle();
            expect(image().getAttribute("style")).toContain("width: 636px; height: 400px;");
        });

        it("the system bars hiding resize the window: the image follows", async () => {
            await mountGallery();
            await openLoaded();
            fullscreenButton()!.click();
            await settle();
            sizes.full = { w: 400, h: 860 };
            window.dispatchEvent(new Event("resize"));
            await settle();
            expect(image().getAttribute("style")).toContain("width: 796px; height: 400px;");
        });
    });

    it("the full screen viewer covers the whole window", () => {
        const d = declsOf(sheet("components/applications/gallery/applications_gallery_component.scss"), ".gallery__viewer--fullscreen");
        expect(d.position).toBe("fixed");
        expect(d.inset).toBe("0");
    });
});
