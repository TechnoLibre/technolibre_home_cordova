// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the heading on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));

import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { EventBus, mount } from "@odoo/owl";
import { t } from "../i18n";
import { HeadingComponent } from "../components/heading/heading_component";
import { HEADING_ICONS, menuIndex } from "../components/heading/heading_actions";
import type { HeadingAction } from "../components/heading/heading_actions";

let host: HTMLElement;
let app: { destroy(): void } | null;

const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
const settle = async () => {
    for (let i = 0; i < 3; i++) await flush();
};
const $ = <T extends Element = HTMLElement>(sel: string) => host.querySelector<T>(sel);
const items = () => Array.from(host.querySelectorAll<HTMLElement>("[role='menuitem'], [role='menuitemcheckbox']"));

async function mountHeading(actions?: HeadingAction[]): Promise<void> {
    const env = { eventBus: new EventBus() };
    const props: Record<string, unknown> = { title: "Page" };
    if (actions) props.actions = actions;
    const c = await mount(HeadingComponent, host, { env, props });
    app = { destroy: () => c.__owl__.app.destroy() };
    await settle();
}

async function openMenu(): Promise<void> {
    $<HTMLButtonElement>(".breadcrumb__options-btn")!.click();
    await settle();
}

function key(el: Element, k: string): void {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
}

beforeEach(() => {
    vi.stubGlobal("localStorage", {
        getItem: (k: string) => (k === "app_lang" ? "fr" : null),
        setItem: () => {},
        removeItem: () => {},
    });
    host = document.createElement("div");
    document.body.appendChild(host);
    app = null;
});

afterEach(() => {
    app?.destroy();
    host.remove();
    vi.unstubAllGlobals();
});

describe("menuIndex", () => {
    it("wraps around and goes to the ends", () => {
        expect(menuIndex(-1, "ArrowDown", 3)).toBe(0);
        expect(menuIndex(-1, "ArrowUp", 3)).toBe(2);
        expect(menuIndex(2, "ArrowDown", 3)).toBe(0);
        expect(menuIndex(0, "ArrowUp", 3)).toBe(2);
        expect(menuIndex(1, "Home", 3)).toBe(0);
        expect(menuIndex(1, "End", 3)).toBe(2);
        expect(menuIndex(0, "ArrowDown", 0)).toBe(-1);
    });
});

describe("heading ⋮ menu", () => {
    it("without page actions holds Debug only", async () => {
        await mountHeading();
        await openMenu();
        expect(items().map((i) => i.textContent)).toEqual([t("button.debug")]);
    });

    it("lists the page actions in order above Debug, which stays last", async () => {
        await mountHeading([
            { id: "first", label: "First", onSelect: () => {} },
            { id: "second", label: "Second", onSelect: () => {} },
        ]);
        expect($("[role='menu']")).toBeNull();
        await openMenu();
        expect(items().map((i) => i.textContent)).toEqual(["First", "Second", t("button.debug")]);
        expect($("#heading-action-first")).not.toBeNull();
        expect($(".breadcrumb__options-btn")!.getAttribute("aria-expanded")).toBe("true");
        expect($("[role='menu']")!.getAttribute("aria-label")).toBe(t("aria.options"));
    });

    it("an action runs once chosen and closes the menu", async () => {
        const onSelect = vi.fn();
        await mountHeading([{ id: "go", label: "Go", onSelect }]);
        await openMenu();
        $<HTMLButtonElement>("#heading-action-go")!.click();
        await settle();
        expect(onSelect).toHaveBeenCalledTimes(1);
        expect($("[role='menu']")).toBeNull();
    });

    it("a disabled action stays listed and does nothing", async () => {
        const onSelect = vi.fn();
        await mountHeading([{ id: "off", label: "Off", onSelect, disabled: true }]);
        await openMenu();
        const item = $<HTMLButtonElement>("#heading-action-off")!;
        expect(item.getAttribute("aria-disabled")).toBe("true");
        item.click();
        await settle();
        expect(onSelect).not.toHaveBeenCalled();
        expect($("[role='menu']")).not.toBeNull();
    });

    it("opening focuses the first item; arrows move, Escape closes and gives the focus back", async () => {
        await mountHeading([{ id: "a", label: "A", onSelect: () => {} }]);
        await openMenu();
        expect(document.activeElement).toBe($("#heading-action-a"));
        key(document.activeElement!, "ArrowDown");
        await settle();
        expect(document.activeElement?.textContent).toBe(t("button.debug"));
        key(document.activeElement!, "ArrowDown");
        await settle();
        expect(document.activeElement).toBe($("#heading-action-a"));
        key(document.activeElement!, "End");
        await settle();
        expect(document.activeElement?.textContent).toBe(t("button.debug"));
        key(document.activeElement!, "Escape");
        await settle();
        expect($("[role='menu']")).toBeNull();
        expect(document.activeElement).toBe($(".breadcrumb__options-btn"));
    });

    it("a touch outside the menu closes it", async () => {
        await mountHeading([{ id: "a", label: "A", onSelect: () => {} }]);
        await openMenu();
        document.body.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await settle();
        expect($("[role='menu']")).toBeNull();
    });

    it("Debug still opens the view's dialog", async () => {
        await mountHeading([{ id: "a", label: "A", onSelect: () => {} }]);
        await openMenu();
        items()[1].click();
        await settle();
        expect($(".debug-dialog__message")!.textContent).toContain("Page");
    });

    it("an action with an icon draws it before its label, hidden from screen readers", async () => {
        await mountHeading([{ id: "pic", label: "Pic", icon: "receive", onSelect: () => {} }]);
        await openMenu();
        const item = $("#heading-action-pic")!;
        const svg = item.querySelector("svg.breadcrumb__options-icon")!;
        expect(svg.getAttribute("aria-hidden")).toBe("true");
        expect(svg.querySelector("path")!.getAttribute("d")).toBe(HEADING_ICONS.receive);
        expect(item.firstElementChild).toBe(svg);
        expect(item.textContent).toBe("Pic");
        expect(item.getAttribute("role")).toBe("menuitem");
        expect(item.hasAttribute("aria-checked")).toBe(false);
    });

    it("Debug keeps its look: no icon, no check", async () => {
        await mountHeading([{ id: "pic", label: "Pic", icon: "receive", onSelect: () => {} }]);
        await openMenu();
        const debug = items()[1];
        expect(debug.textContent).toBe(t("button.debug"));
        expect(debug.querySelector("svg")).toBeNull();
    });

    it("a checked action is a menuitemcheckbox whose check mark follows its state", async () => {
        await mountHeading([
            { id: "on", label: "On", icon: "autoRotate", checked: true, onSelect: () => {} },
            { id: "off", label: "Off", checked: false, onSelect: () => {} },
        ]);
        await openMenu();
        const on = $("#heading-action-on")!;
        const off = $("#heading-action-off")!;
        expect(on.getAttribute("role")).toBe("menuitemcheckbox");
        expect(on.getAttribute("aria-checked")).toBe("true");
        expect(on.querySelector(".breadcrumb__options-check")).not.toBeNull();
        expect(on.querySelector(".breadcrumb__options-check")!.getAttribute("aria-hidden")).toBe("true");
        expect(on.textContent).toBe("On");
        expect(off.getAttribute("role")).toBe("menuitemcheckbox");
        expect(off.getAttribute("aria-checked")).toBe("false");
        expect(off.querySelector(".breadcrumb__options-check")).toBeNull();
        expect(off.querySelector(".breadcrumb__options-icon")).toBeNull();
    });

    it("the arrows go through the checkbox items too", async () => {
        const onSelect = vi.fn();
        await mountHeading([
            { id: "a", label: "A", onSelect: () => {} },
            { id: "c", label: "C", checked: true, onSelect },
        ]);
        await openMenu();
        expect(document.activeElement).toBe($("#heading-action-a"));
        key(document.activeElement!, "ArrowDown");
        await settle();
        expect(document.activeElement).toBe($("#heading-action-c"));
        key(document.activeElement!, "ArrowDown");
        await settle();
        expect(document.activeElement?.textContent).toBe(t("button.debug"));
        $<HTMLButtonElement>("#heading-action-c")!.click();
        await settle();
        expect(onSelect).toHaveBeenCalledTimes(1);
        expect($("[role='menu']")).toBeNull();
    });

    it("every icon is a path on the 24 grid", () => {
        for (const d of Object.values(HEADING_ICONS)) expect(d).toMatch(/^M[\d.]/);
    });

    it("the check mark takes the item's text colour, as the icon does", () => {
        // --accent-color on the menu's grey falls under 3:1 in the light theme
        const sheet = readFileSync(
            resolve(dirname(fileURLToPath(import.meta.url)), "../components/heading/heading_component.scss"),
            "utf8",
        );
        const rules = [...sheet.matchAll(/([^{}]*)\{([^}]*)\}/g)]
            .filter(([, sel]) => /breadcrumb__options-(check|icon)\b/.test(sel));
        expect(rules.length).toBeGreaterThan(0);
        for (const [, , body] of rules) expect(body).not.toMatch(/(^|[;\s])color\s*:/);
    });
});
