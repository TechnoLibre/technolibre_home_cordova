// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));

import { mount } from "@odoo/owl";
import { Capacitor } from "@capacitor/core";
import { t } from "../i18n";
import { MediaOdooServersComponent } from "../components/media/odoo/media_odoo_servers_component";
import type { MediaServer } from "../services/media/odoo/mediaOdooServers";
import type { Application } from "../models/application";

const GIB = 1_073_741_824;

function server(state: MediaServer["state"], key: string): MediaServer {
    const app = { url: "https://odoo.example.test", username: "alice" } as Application;
    return { key, app, creds: { odooUrl: "", username: "", password: "", database: "" }, state, renewSoon: false, label: key };
}

let host: HTMLElement;
let destroy: (() => void) | null;
let store: Map<string, string>;
const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => {
    for (let i = 0; i < 6; i++) await flush();
};
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

function fakeOdoo() {
    return {
        nativeAvailable: vi.fn(async () => true),
        servers: vi.fn(async () => [server("ready", "s1"), server("needs_pairing", "s2")]),
        space: vi.fn(async () => ({ used: GIB, quota: 0 })),
        setMetered: vi.fn(async (s: MediaServer, on: boolean) => {
            if (on) store.set("media.odoo.allowMetered." + s.key, "true");
            else store.delete("media.odoo.allowMetered." + s.key);
        }),
    };
}

async function mountSection(odoo = fakeOdoo()) {
    const c = await mount(MediaOdooServersComponent, host, { env: { mediaOdoo: odoo }, props: {} });
    destroy = () => c.__owl__.app.destroy();
    await settle();
    return odoo;
}

beforeEach(() => {
    store = new Map([["app_lang", "fr"]]);
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
    });
    vi.spyOn(Capacitor, "getPlatform").mockReturnValue("android");
    host = document.createElement("div");
    document.body.appendChild(host);
    destroy = null;
});

afterEach(() => {
    destroy?.();
    host.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("Odoo section of Options › Media library", () => {
    it("is part of the roots page", () => {
        const roots = readFileSync(resolve(__dirname, "../components/media/roots/media_roots_component.ts"), "utf8");
        expect(roots).toContain("<MediaOdooServersComponent");
    });

    it("a ready server shows its space and the mobile-data switch off by default", async () => {
        await mountSection();
        expect($("#media-roots-odoo-0")!.textContent).toContain("1,0 Gio utilisés, sans limite");
        expect($<HTMLInputElement>("#media-roots-odoo-metered-0")!.checked).toBe(false);
    });

    it("turning it on stores it per server and hands the key again", async () => {
        const odoo = await mountSection();
        const box = $<HTMLInputElement>("#media-roots-odoo-metered-0")!;
        box.checked = true;
        box.dispatchEvent(new Event("change", { bubbles: true }));
        await settle();
        expect(odoo.setMetered).toHaveBeenCalledWith(expect.objectContaining({ key: "s1" }), true);
        expect(store.get("media.odoo.allowMetered.s1")).toBe("true");
        expect($<HTMLInputElement>("#media-roots-odoo-metered-0")!.checked).toBe(true);
    });

    it("a password server shows the pairing message", async () => {
        await mountSection();
        expect($("#media-roots-odoo-1")!.textContent).toContain(t("media.odoo.pair_required"));
        expect($("#media-roots-odoo-metered-1")).toBeNull();
    });
});
