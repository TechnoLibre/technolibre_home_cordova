// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));

import { mount } from "@odoo/owl";
import { t } from "../i18n";
import { MediaShareSheetComponent } from "../components/media/odoo/media_share_sheet_component";
import { DEFAULT_SHARING, type Sharing } from "../services/media/odoo/mediaOdooApi";

let host: HTMLElement;
let destroy: (() => void) | null;
const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => {
    for (let i = 0; i < 4; i++) await flush();
};
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);

async function sheet(props: Partial<{ sharing: Sharing; mode: "create" | "change"; refusedIds: number[] }> = {}) {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const searchUsers = vi.fn(async (term: string) => (term ? [{ id: 8, name: "Bob Example" }, { id: 9, name: "Carol Example" }] : []));
    const c = await mount(MediaShareSheetComponent, host, {
        env: {},
        props: { sharing: DEFAULT_SHARING, mode: "create", refusedIds: [], searchUsers, onConfirm, onCancel, ...props },
    });
    destroy = () => c.__owl__.app.destroy();
    await settle();
    return { onConfirm, onCancel, searchUsers };
}

async function pick(id: string) {
    const input = $<HTMLInputElement>(`#${id}`)!;
    input.checked = true;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await settle();
}

beforeEach(() => {
    vi.stubGlobal("localStorage", { getItem: (k: string) => (k === "app_lang" ? "fr" : null), setItem: () => {}, removeItem: () => {} });
    host = document.createElement("div");
    document.body.appendChild(host);
    destroy = null;
});

afterEach(() => {
    destroy?.();
    host.remove();
    vi.unstubAllGlobals();
});

describe("media share sheet", () => {
    it("defaults to my devices, read, on demand", async () => {
        const { onConfirm } = await sheet();
        expect($<HTMLInputElement>("#media-share-scope-devices")!.checked).toBe(true);
        expect($<HTMLInputElement>("#media-share-mode-on_demand")!.checked).toBe(true);
        expect(host.textContent).toContain("Mes appareils seulement");
        $<HTMLButtonElement>("#media-share-confirm")!.click();
        await settle();
        expect(onConfirm).toHaveBeenCalledWith({ scope: "devices", userIds: [], right: "read", mode: "on_demand" });
    });

    it("the right is offered only outside my devices", async () => {
        await sheet();
        expect($("#media-share-right-read")).toBeNull();
        await pick("media-share-scope-company");
        expect($("#media-share-right-read")).not.toBeNull();
        expect(host.textContent).toContain("Aussi ajouter des fichiers");
    });

    it("chosen users need at least one user", async () => {
        const { onConfirm, searchUsers } = await sheet();
        await pick("media-share-scope-users");
        expect($<HTMLButtonElement>("#media-share-confirm")!.disabled).toBe(true);
        const search = $<HTMLInputElement>("#media-share-user-search")!;
        search.value = "ex";
        search.dispatchEvent(new Event("input", { bubbles: true }));
        await settle();
        $<HTMLButtonElement>("#media-share-user-add-8")!.click();
        await settle();
        await pick("media-share-right-add");
        expect(searchUsers).toHaveBeenCalledWith("ex");
        expect($<HTMLButtonElement>("#media-share-confirm")!.disabled).toBe(false);
        $<HTMLButtonElement>("#media-share-confirm")!.click();
        await settle();
        expect(onConfirm).toHaveBeenCalledWith({ scope: "users", userIds: [8], right: "add", mode: "on_demand" });
    });

    it("refused ids are marked", async () => {
        await sheet({ sharing: { scope: "users", userIds: [8, 9], right: "read", mode: "on_demand" }, mode: "change", refusedIds: [9] });
        expect($("#media-share-user-9")!.textContent).toContain(t("media.odoo.share.refused"));
        expect($("#media-share-user-8")!.textContent).not.toContain(t("media.odoo.share.refused"));
    });

    it("followed says automatic following comes later", async () => {
        await sheet();
        expect(host.textContent).not.toContain("Le suivi automatique arrive");
        await pick("media-share-mode-followed");
        expect(host.textContent).toContain("Le suivi automatique arrive dans une prochaine version : ce choix est gardé");
    });

    it("cancel calls onCancel", async () => {
        const { onCancel, onConfirm } = await sheet();
        $<HTMLButtonElement>("#media-share-cancel")!.click();
        await settle();
        expect(onCancel).toHaveBeenCalled();
        expect(onConfirm).not.toHaveBeenCalled();
    });

    it("every control has a label and a 48 px target", async () => {
        await sheet({ sharing: { scope: "users", userIds: [8], right: "read", mode: "on_demand" } });
        for (const input of Array.from(host.querySelectorAll("input"))) {
            const labelled = input.getAttribute("aria-label") || host.querySelector(`label[for="${input.id}"]`) || input.closest("label");
            expect(labelled, input.id).toBeTruthy();
        }
        for (const b of Array.from(host.querySelectorAll("button"))) expect((b.textContent ?? "").trim() || b.getAttribute("aria-label"), b.id).toBeTruthy();
        const scss = readFileSync(resolve(__dirname, "../components/media/odoo/media_share_sheet_component.scss"), "utf8");
        expect(scss.match(/min-height: 48px/g)?.length ?? 0).toBeGreaterThanOrEqual(3);
    });
});
