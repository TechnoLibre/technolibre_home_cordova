/**
 * The deck's input sent from the screen: listenDeckInput hands the same
 * function to the plugin and to the screen, so an event sent from the
 * screen runs the handler a hardware event runs.
 */
import { describe, expect, it, vi } from "vitest";
import type { PluginListenerHandle } from "@capacitor/core";
import { DeckScreenInput, listenDeckInput, type DeckInputPlugin } from "../services/streamdeck/deckScreenInput";

function fakePlugin(fail = false) {
    const removed: string[] = [];
    const addListener = vi.fn(async (name: string, _fn: (ev: unknown) => void): Promise<PluginListenerHandle> => {
        if (fail) throw new Error("no plugin");
        return { remove: async () => { removed.push(name); } };
    });
    return { plugin: { addListener } as unknown as DeckInputPlugin, addListener, removed };
}

describe("DeckScreenInput", () => {
    it("sends each event, marked onScreen, to the listeners of its name, in their order", () => {
        const screen = new DeckScreenInput();
        const seen: string[] = [];
        screen.addListener("keyChanged", (ev) => seen.push(`a ${ev.key} ${ev.onScreen}`));
        screen.addListener("keyChanged", (ev) => seen.push(`b ${ev.key} ${ev.onScreen}`));
        screen.addListener("neoTouched", () => seen.push("touch"));
        expect(screen.emit("keyChanged", { deckId: "D", key: 3, pressed: true })).toBe(2);
        expect(seen).toEqual(["a 3 true", "b 3 true"]);
    });

    it("a listener removed gets nothing more; one that throws leaves the next one its event", async () => {
        const screen = new DeckScreenInput();
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const kept = vi.fn();
        const gone = vi.fn();
        screen.addListener("dialRotated", () => { throw new Error("boom"); });
        const handle = screen.addListener("dialRotated", gone);
        screen.addListener("dialRotated", kept);
        await handle.remove();
        screen.emit("dialRotated", { deckId: "D", dial: 0, delta: 1 });
        expect(gone).not.toHaveBeenCalled();
        expect(kept).toHaveBeenCalledWith({ deckId: "D", dial: 0, delta: 1, onScreen: true });
        expect(warn).toHaveBeenCalled();
        warn.mockRestore();
    });
});

describe("listenDeckInput", () => {
    it("gives the plugin and the screen the very same handler", async () => {
        const screen = new DeckScreenInput();
        const { plugin, addListener } = fakePlugin();
        const fn = vi.fn();
        await listenDeckInput(plugin, "lcdTouched", fn, screen);
        expect(addListener).toHaveBeenCalledWith("lcdTouched", fn);
        screen.emit("lcdTouched", { deckId: "D", type: "short", x: 1, y: 2 });
        expect(fn).toHaveBeenCalledWith({ deckId: "D", type: "short", x: 1, y: 2, onScreen: true });
    });

    it("its handle removes both subscriptions", async () => {
        const screen = new DeckScreenInput();
        const { plugin, removed } = fakePlugin();
        const fn = vi.fn();
        const handle = await listenDeckInput(plugin, "dialPressed", fn, screen);
        await handle.remove();
        expect(removed).toEqual(["dialPressed"]);
        expect(screen.emit("dialPressed", { deckId: "D", dial: 0, pressed: true })).toBe(0);
        expect(fn).not.toHaveBeenCalled();
    });

    it("a plugin that refuses rejects as before, the screen's subscription removed", async () => {
        const screen = new DeckScreenInput();
        const { plugin } = fakePlugin(true);
        const fn = vi.fn();
        await expect(listenDeckInput(plugin, "keyChanged", fn, screen)).rejects.toThrow("no plugin");
        expect(screen.emit("keyChanged", { deckId: "D", key: 0, pressed: true })).toBe(0);
    });
});
