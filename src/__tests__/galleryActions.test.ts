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
import { Capacitor } from "@capacitor/core";
import { ApplicationsGalleryComponent } from "../components/applications/gallery/applications_gallery_component";
import type { HeadingAction } from "../components/heading/heading_actions";
import { Events } from "../constants/events";
import { t } from "../i18n";
import { translations as fr } from "../i18n/fr";
import { DROP_PHOTOS_ROUTE } from "../services/media/mediaDrop";

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => { for (let i = 0; i < 4; i++) await flush(); };

let root: HTMLElement;
let owlApp: { destroy(): void } | null = null;
let urls: string[];

async function mountGallery(): Promise<void> {
    const bus = Object.assign(new EventTarget(), { trigger: vi.fn() });
    bus.addEventListener(Events.ROUTER_NAVIGATION, (e: Event) => urls.push(String((e as CustomEvent).detail.url)));
    const env = { eventBus: bus, databaseService: { getAllNotes: vi.fn(async () => []) } };
    const app = new App(ApplicationsGalleryComponent, { env, props: {} });
    await app.mount(root);
    owlApp = app;
    await settle();
}

beforeEach(() => {
    urls = [];
    heading.last = null;
    root = document.createElement("div");
    document.body.appendChild(root);
});

afterEach(() => {
    owlApp?.destroy();
    owlApp = null;
    root.remove();
    vi.restoreAllMocks();
});

describe("Gallery ⋮ menu", () => {
    it("offers « Recevoir des photos par le réseau », which opens the drop page on the photo album", async () => {
        vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
        await mountGallery();
        const actions = heading.last!.props.actions ?? [];
        expect(actions.map((a) => [a.id, a.label])).toEqual([["gallery-receive", t("media.drop.photos_title")]]);
        actions[0].onSelect();
        expect(urls).toEqual([DROP_PHOTOS_ROUTE]);
        expect(DROP_PHOTOS_ROUTE).toBe("/media/drop/photos");
        expect(fr["media.drop.photos_title"]).toBe("Recevoir des photos par le réseau");
    });

    it("offers nothing off Android, where the drop page does not exist", async () => {
        vi.spyOn(Capacitor, "getPlatform").mockReturnValue("web");
        await mountGallery();
        expect(heading.last!.props.actions ?? []).toEqual([]);
    });
});
