import { describe, it, expect } from "vitest";

import { allowMetered, lastServer, setAllowMetered, setLastServer } from "../services/media/odoo/mediaOdooPrefs";

function memory() {
    const m = new Map<string, string>();
    return {
        getItem: (k: string) => m.get(k) ?? null,
        setItem: (k: string, v: string) => void m.set(k, v),
        removeItem: (k: string) => void m.delete(k),
        m,
    };
}

describe("mediaOdooPrefs", () => {
    it("mobile data is off unless stored true, per server", () => {
        const s = memory();
        expect(allowMetered("s1", s)).toBe(false);
        setAllowMetered("s1", true, s);
        expect(allowMetered("s1", s)).toBe(true);
        expect(allowMetered("s2", s)).toBe(false);
        expect(s.m.get("media.odoo.allowMetered.s1")).toBe("true");
        s.setItem("media.odoo.allowMetered.s2", "yes");
        expect(allowMetered("s2", s)).toBe(false);
        setAllowMetered("s1", false, s);
        expect(s.m.has("media.odoo.allowMetered.s1")).toBe(false);
    });

    it("remembers the last server chosen", () => {
        const s = memory();
        expect(lastServer(s)).toBeNull();
        setLastServer("s1", s);
        expect(lastServer(s)).toBe("s1");
    });
});
