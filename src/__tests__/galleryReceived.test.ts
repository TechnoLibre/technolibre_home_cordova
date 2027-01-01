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
import { Capacitor } from "@capacitor/core";
import { __clearPluginMocks, __setPluginMock } from "../__mocks__/@capacitor/core";
import { ApplicationsGalleryComponent } from "../components/applications/gallery/applications_gallery_component";
import { Events } from "../constants/events";
import { t } from "../i18n";
import type { Note, NoteEntry } from "../models/note";
import type { PickKind, PickedFile } from "../plugins/noteFilePlugin";
import type { ReceivedPhoto } from "../plugins/receivedPhotosPlugin";
import { fileRefFromPicked } from "../services/note/noteFileEntry";
import { declsOf, sheet } from "./themeSheets";

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => { for (let i = 0; i < 5; i++) await flush(); };

const PIXEL = "data:image/png;base64,iVBORw0KGgo=";

function photo(id: string, over: Partial<ReceivedPhoto> = {}): ReceivedPhoto {
    return {
        id,
        uri: `content://media/external_primary/images/media/${id}`,
        name: `IMG_${id}.jpg`,
        mimeType: "image/jpeg",
        size: 1000,
        addedAt: 1_700_000_000_000 + Number(id),
        modifiedAt: 1_700_000_000_000 + Number(id),
        width: 10,
        height: 10,
        ...over,
    };
}

let root: HTMLElement;
let owlApp: { destroy(): void } | null = null;
let urls: string[];
let triggered: Array<[string, unknown]>;
let list: ReturnType<typeof vi.fn>;
let thumbnail: ReturnType<typeof vi.fn>;
let copyIn: ReturnType<typeof vi.fn>;
let added: Note[];
let edited: Array<[string, Note]>;

const NOTES: Note[] = [
    {
        id: "n1", title: "Chantier", date: "2026-01-02T00:00:00Z", archived: false,
        entries: [{ id: "e1", type: "photo", params: { path: PIXEL } }],
    } as unknown as Note,
    { id: "n2", title: "Réunion", date: "2026-01-01T00:00:00Z", archived: false, entries: [] } as unknown as Note,
];

async function mountGallery(photos: ReceivedPhoto[]): Promise<void> {
    list = vi.fn(async () => ({ photos }));
    __setPluginMock("ReceivedPhotos", { list });
    const bus = Object.assign(new EventTarget(), {
        trigger: vi.fn((name: string, detail: unknown) => triggered.push([name, detail])),
    });
    bus.addEventListener(Events.ROUTER_NAVIGATION, (e: Event) => urls.push(String((e as CustomEvent).detail.url)));
    let n = 0;
    const ids = () => `new${++n}`;
    const env = {
        eventBus: bus,
        databaseService: {
            getAllNotes: vi.fn(async () => JSON.parse(JSON.stringify(NOTES)) as Note[]),
            getNoteById: vi.fn(async (id: string) => {
                const found = NOTES.find((x) => x.id === id);
                return found ? (JSON.parse(JSON.stringify(found)) as Note) : null;
            }),
        },
        noteService: {
            getNewId: ids,
            getNewNote: (id: string) => ({ id, title: "", date: "", entries: [], archived: false }) as unknown as Note,
            entry: {
                getNewLinkedEntry: (kind: PickKind, picked: PickedFile, now: Date): NoteEntry =>
                    ({ id: ids(), type: kind === "image" ? "photo" : "file", params: { ...fileRefFromPicked(picked, now), source: "gallery" } }),
            },
            crud: {
                add: vi.fn(async (note: Note) => { added.push(note); return true; }),
                edit: vi.fn(async (id: string, note: Note) => { edited.push([id, note]); return true; }),
            },
        },
    };
    const app = new App(ApplicationsGalleryComponent, { env, props: {} });
    await app.mount(root);
    owlApp = app;
    await settle();
}

const q = <T extends HTMLElement = HTMLElement>(sel: string) => root.querySelector<T>(sel);
const qa = (sel: string) => Array.from(root.querySelectorAll<HTMLElement>(sel));

beforeEach(() => {
    urls = [];
    triggered = [];
    added = [];
    edited = [];
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => (k === "app_lang" ? "fr" : null),
        setItem: () => {},
        removeItem: () => {},
    });
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    thumbnail = vi.fn(async (o: { out: string }) => ({ uri: `file:///ext/${o.out}` }));
    copyIn = vi.fn(async (o: { to: string }) => ({ uri: `file:///ext/${o.to}`, bytes: 1000 }));
    __setPluginMock("NoteFile", {
        probe: vi.fn(async () => ({ exists: true, readable: true })),
        thumbnail,
        copyIn,
    });
    __setPluginMock("HardwarePlugin", { setImmersive: vi.fn(async () => undefined) });
    root = document.createElement("div");
    document.body.appendChild(root);
});

afterEach(() => {
    owlApp?.destroy();
    owlApp = null;
    root.remove();
    __clearPluginMocks();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("Gallery › Photos reçues", () => {
    it("lists the received photos in their own section before the notes' photos, thumbnails made natively", async () => {
        await mountGallery([photo("2"), photo("1")]);
        expect(list).toHaveBeenCalledTimes(1);
        expect(q("#gallery-received-title")!.textContent).toBe(t("gallery.received.title"));
        const tiles = qa("#gallery-received [data-received-id]");
        expect(tiles.map((x) => x.dataset.receivedId)).toEqual(["2", "1"]);
        expect(q(".gallery__section-title--notes")!.textContent).toBe(t("gallery.notes.title"));
        expect(thumbnail.mock.calls.map((c) => c[0])).toEqual([
            { path: photo("2").uri, out: "gallery/received/2-1700000000002.jpg", maxEdge: 384 },
            { path: photo("1").uri, out: "gallery/received/1-1700000000001.jpg", maxEdge: 384 },
        ]);
        expect(tiles[0].querySelector("img")!.getAttribute("src")).toBe("file:///ext/gallery/received/2-1700000000002.jpg");
    });

    it("hands the deck the received photos first, then the notes', in the viewer's order", async () => {
        await mountGallery([photo("2")]);
        const active = triggered.filter(([name]) => name === Events.STREAMDECK_GALLERY_PAGE_ACTIVE);
        const images = (active[0][1] as { images: Array<{ index: number }> }).images;
        expect(images.map((i) => i.index)).toEqual([0, 1]);
    });

    it("the viewer pages through the received photos then the notes', offering « Ajouter à une note » on a received one", async () => {
        await mountGallery([photo("2"), photo("1")]);
        qa("#gallery-received [data-received-id]")[0].click();
        await settle();
        expect(q<HTMLImageElement>(".gallery__viewer__img")!.getAttribute("src")).toBe(photo("2").uri);
        expect(q(".gallery__viewer__title")!.textContent).toBe("IMG_2.jpg");
        expect(q(".gallery__viewer__counter")!.textContent).toBe("1 / 3");
        expect(q("#gallery-viewer-add")!.textContent).toBe(t("gallery.received.add_to_note"));
        q<HTMLButtonElement>(".gallery__viewer__btn--next")!.click();
        q<HTMLButtonElement>(".gallery__viewer__btn--next")!.click();
        await settle();
        expect(q(".gallery__viewer__title")!.textContent).toBe("Chantier");
        expect(q("#gallery-viewer-add")).toBeNull();
        expect(q<HTMLButtonElement>(".gallery__viewer__btn--next")!.disabled).toBe(true);
    });

    it("an HEIC photo is shown through a JPEG made natively", async () => {
        await mountGallery([photo("5", { mimeType: "image/heic", name: "IMG_5.HEIC" })]);
        qa("#gallery-received [data-received-id]")[0].click();
        await settle();
        expect(thumbnail.mock.calls.map((c) => c[0])).toContainEqual(
            { path: photo("5").uri, out: "gallery/received/5-1700000000005-view.jpg", maxEdge: 2048 });
        expect(q<HTMLImageElement>(".gallery__viewer__img")!.getAttribute("src"))
            .toBe("file:///ext/gallery/received/5-1700000000005-view.jpg");
    });

    it("multi-select adds the chosen photos to a new note, then opens it", async () => {
        await mountGallery([photo("3"), photo("2"), photo("1")]);
        q<HTMLButtonElement>("#gallery-received-select")!.click();
        await settle();
        expect(q("#gallery-received-select")!.getAttribute("aria-pressed")).toBe("true");
        expect(q<HTMLButtonElement>("#gallery-received-add")!.disabled).toBe(true);
        const tiles = qa("#gallery-received [data-received-id]");
        tiles[0].click();
        tiles[2].click();
        await settle();
        expect(tiles[0].getAttribute("aria-pressed")).toBe("true");
        expect(tiles[1].getAttribute("aria-pressed")).toBe("false");
        expect(q(".gallery__viewer")).toBeNull();
        expect(q("#gallery-received-count")!.textContent).toBe(t("gallery.received.selected", { count: 2 }));
        q<HTMLButtonElement>("#gallery-received-add")!.click();
        await settle();
        expect(q("#gallery-note-picker")!.getAttribute("role")).toBe("dialog");
        expect(document.activeElement).toBe(q("#gallery-note-new"));
        expect(qa(".gallery__picker-note").map((b) => b.dataset.noteId)).toEqual(["n1", "n2"]);
        q<HTMLButtonElement>("#gallery-note-new")!.click();
        await settle();
        expect(copyIn).toHaveBeenCalledTimes(2);
        expect(added).toHaveLength(1);
        expect(added[0].title).toBe(t("gallery.received.note_title_many", { count: 2 }));
        expect(added[0].entries.map((e) => (e.params as { originalUri?: string }).originalUri))
            .toEqual([photo("3").uri, photo("1").uri]);
        expect(added[0].entries.every((e) => e.type === "photo" && (e.params as { linked?: boolean }).linked === false)).toBe(true);
        expect(triggered.some(([name]) => name === Events.RELOAD_NOTES)).toBe(true);
        expect(urls).toEqual([`/note/${added[0].id}`]);
    });

    it("from the viewer, one photo goes to an existing note found by the search", async () => {
        await mountGallery([photo("2")]);
        qa("#gallery-received [data-received-id]")[0].click();
        await settle();
        q<HTMLButtonElement>("#gallery-viewer-add")!.click();
        await settle();
        expect(q("#gallery-note-picker-title")!.textContent).toBe(t("gallery.received.picker_title", { count: 1 }));
        const search = q<HTMLInputElement>("#gallery-note-search")!;
        search.value = "reunion";
        search.dispatchEvent(new Event("input", { bubbles: true }));
        await settle();
        const notes = qa(".gallery__picker-note");
        expect(notes.map((b) => b.dataset.noteId)).toEqual(["n2"]);
        notes[0].click();
        await settle();
        expect(edited).toHaveLength(1);
        expect(edited[0][0]).toBe("n2");
        expect(edited[0][1].entries).toHaveLength(1);
        expect(added).toEqual([]);
        expect(urls).toEqual(["/note/n2"]);
    });

    it("a copy that fails is said in the picker and changes no note; Escape closes it", async () => {
        copyIn.mockRejectedValue(new Error("ENOSPC"));
        await mountGallery([photo("2")]);
        q<HTMLButtonElement>("#gallery-received-select")!.click();
        await settle();
        qa("#gallery-received [data-received-id]")[0].click();
        await settle();
        q<HTMLButtonElement>("#gallery-received-add")!.click();
        await settle();
        q<HTMLButtonElement>("#gallery-note-new")!.click();
        await settle();
        expect(q("#gallery-note-error")!.textContent).toBe(t("gallery.received.add_failed"));
        expect(added).toEqual([]);
        expect(urls).toEqual([]);
        q("#gallery-note-picker")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
        await settle();
        expect(q("#gallery-note-picker")).toBeNull();
    });

    it("from the full screen viewer, « Ajouter à une note » opens its dialog above the viewer", async () => {
        await mountGallery([photo("2")]);
        qa("#gallery-received [data-received-id]")[0].click();
        await settle();
        q<HTMLButtonElement>(".gallery__viewer__btn--fullscreen")!.click();
        await settle();
        expect(q(".gallery__viewer--fullscreen")).not.toBeNull();
        q<HTMLButtonElement>("#gallery-viewer-add")!.click();
        await settle();
        expect(document.activeElement).toBe(q("#gallery-note-new"));
        const css = sheet("components/applications/gallery/applications_gallery_component.scss");
        const viewer = declsOf(css, ".gallery__viewer--fullscreen");
        const overlay = declsOf(css, ".gallery__picker-overlay");
        expect(overlay.position).toBe("fixed");
        expect(Number(overlay["z-index"])).toBeGreaterThan(Number(viewer["z-index"]));
    });

    it("thumbnails are asked 300 px before a tile shows in the gallery's own scroller, again after the viewer", async () => {
        const observers: Array<{ root: Element | null; rootMargin: string; targets: Element[]; disconnected: boolean }> = [];
        vi.stubGlobal("IntersectionObserver", class {
            o: { root: Element | null; rootMargin: string; targets: Element[]; disconnected: boolean };
            constructor(_cb: unknown, init: { root?: Element | null; rootMargin?: string } = {}) {
                this.o = { root: init.root ?? null, rootMargin: init.rootMargin ?? "", targets: [], disconnected: false };
                observers.push(this.o);
            }
            observe(el: Element) { this.o.targets.push(el); }
            unobserve() {}
            disconnect() { this.o.disconnected = true; }
        });
        await mountGallery([photo("2"), photo("1")]);
        expect(observers).toHaveLength(1);
        expect(observers[0].root).toBe(q(".gallery__scroll"));
        expect(observers[0].rootMargin).toBe("300px");
        expect(observers[0].targets).toHaveLength(2);
        qa("#gallery-received [data-received-id]")[0].click();
        await settle();
        q<HTMLButtonElement>(".gallery__viewer__btn--close")!.click();
        await settle();
        expect(observers[0].disconnected).toBe(true);
        const last = observers[observers.length - 1];
        expect(last.root).toBe(q(".gallery__scroll"));
        expect(last.targets).toEqual(qa("#gallery-received [data-received-id]"));
    });

    it("off Android there is no received section, and the empty gallery says so in the app's language", async () => {
        vi.spyOn(Capacitor, "getPlatform").mockReturnValue("web");
        const saved = NOTES.splice(0, NOTES.length);
        try {
            await mountGallery([photo("1")]);
            expect(list).not.toHaveBeenCalled();
            expect(q("#gallery-received")).toBeNull();
            expect(q(".gallery__status")!.textContent).toBe(t("gallery.empty"));
        } finally {
            NOTES.push(...saved);
        }
    });
});
