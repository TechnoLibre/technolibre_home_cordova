import { describe, it, expect, vi } from "vitest";

import type { Application } from "../models/application";
import type { ServerCapability } from "../services/databaseService";
import { mediaServers } from "../services/media/odoo/mediaOdooServers";
import { MEDIA_ALBUM_MODEL } from "../services/media/odoo/mediaOdooApi";

const NOW = new Date("2027-01-01T12:00:00Z");

function app(over: Partial<Application> = {}): Application {
    return {
        url: "https://odoo.example.test", username: "alice", password: "", database: "db1", odooVersion: "18.0",
        autoSync: false, pollIntervalMinutes: 5, ntfyUrl: "", ntfyTopic: "", ntfyToken: "",
        authMode: "apikey", uid: 7, apiKey: "k-invented", keyExpiry: "2027-02-01T12:00:00Z",
        reconfirmDeadline: "2027-03-04T12:00:00Z", deviceUuid: "dev-1", deviceName: "Phone", keyState: "",
        ...over,
    };
}

function cap(over: Partial<ServerCapability> = {}): ServerCapability {
    return {
        configId: "x", model: MEDIA_ALBUM_MODEL, exists: true, canRead: true, canCreate: true, canWrite: true,
        hasActivities: false, hasChatter: false, fields: {}, odooVersion: 18, probedAt: NOW.toISOString(), error: null,
        ...over,
    };
}

function caps(answer: ServerCapability | null) {
    return { ensure: vi.fn(async () => answer) };
}

describe("mediaServers", () => {
    it("a password app needs pairing", async () => {
        const c = caps(cap());
        const [s] = await mediaServers([app({ authMode: "password", password: "p", apiKey: "" })], c, true, NOW);
        expect(s.state).toBe("needs_pairing");
        expect(c.ensure).not.toHaveBeenCalled();
    });

    it("a revoked or expired key is unusable", async () => {
        const c = caps(cap());
        const out = await mediaServers([
            app({ keyState: "revoked" }),
            app({ keyExpiry: "2026-12-31T12:00:00Z" }),
            app({ keyExpiry: "" }),
        ], c, true, NOW);
        expect(out.map((s) => s.state)).toEqual(["key_unusable", "key_unusable", "key_unusable"]);
        expect(c.ensure).not.toHaveBeenCalled();
    });

    it("needs_code with an unexpired key stays ready, with a warning", async () => {
        const out = await mediaServers([app({ keyState: "needs_code" }), app({ keyState: "needs_login" }), app()],
            caps(cap()), true, NOW);
        expect(out.map((s) => [s.state, s.renewSoon])).toEqual([["ready", true], ["ready", true], ["ready", false]]);
    });

    it("the model is probed with read and create", async () => {
        const c = caps(cap());
        await mediaServers([app()], c, true, NOW);
        expect(c.ensure).toHaveBeenCalledWith(expect.objectContaining({ authMode: "apikey", database: "db1" }),
            "erplibre.media.album", { online: true });
    });

    it("a missing model is no_module", async () => {
        const [s] = await mediaServers([app()], caps(cap({ exists: false })), true, NOW);
        expect(s.state).toBe("no_module");
    });

    it("no create right is no_access", async () => {
        const [s] = await mediaServers([app()], caps(cap({ canCreate: false })), true, NOW);
        expect(s.state).toBe("no_access");
    });

    it("never probed offline is unknown", async () => {
        const c = caps(null);
        const [s] = await mediaServers([app()], c, false, NOW);
        expect(s.state).toBe("unknown");
        expect(c.ensure).toHaveBeenCalledWith(expect.anything(), MEDIA_ALBUM_MODEL, { online: false });
    });

    it("a probe that throws is unknown", async () => {
        const c = { ensure: vi.fn(async () => { throw new Error("refused"); }) };
        const [s] = await mediaServers([app()], c, true, NOW);
        expect(s.state).toBe("unknown");
    });

    it("ready otherwise, one entry per app", async () => {
        const out = await mediaServers([app(), app({ url: "https://other.example.test/", username: "bob" })],
            caps(cap()), true, NOW);
        expect(out.map((s) => s.state)).toEqual(["ready", "ready"]);
        expect(out[0].key).toBe("https://odoo.example.test|alice|db1");
        expect(out[1].key).toBe("https://other.example.test/|bob|db1");
        expect(out[1].label).toBe("other.example.test · bob");
        expect(out[0].creds.key).toEqual({ uid: 7, key: "k-invented", deviceUuid: "dev-1" });
    });
});
