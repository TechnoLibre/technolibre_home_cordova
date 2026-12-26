import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const { mockGetPlatform } = vi.hoisted(() => ({ mockGetPlatform: vi.fn() }));

vi.mock("@capacitor/core", () => ({
    Capacitor: { getPlatform: mockGetPlatform },
    registerPlugin: () => ({}),
}));

import { JOB_STATES, MEDIA_SYNC_CODES, mediaSyncAvailable } from "../plugins/mediaSyncPlugin";

const MEDIA = resolve(__dirname, "../../android/app/src/main/java/ca/erplibre/home/media");

function java(name: string): string {
    return readFileSync(resolve(MEDIA, name), "utf8");
}

describe("mediaSyncPlugin bridge", () => {
    it("mediaSyncAvailable is false off Android", () => {
        mockGetPlatform.mockReturnValue("web");
        expect(mediaSyncAvailable()).toBe(false);
        mockGetPlatform.mockReturnValue("ios");
        expect(mediaSyncAvailable()).toBe(false);
        mockGetPlatform.mockReturnValue("android");
        expect(mediaSyncAvailable()).toBe(true);
    });

    it("MEDIA_SYNC_CODES equal the plugin's rejections", () => {
        const src = java("MediaSyncPlugin.java");
        const codes = new Set([...src.matchAll(/reject\("([a-z_]+)"/g)].map((m) => m[1]));
        if (src.includes("reject(MediaUris.NOT_ALLOWED")) {
            const uris = java("MediaUris.java").match(/static final String NOT_ALLOWED = "([a-z_]+)";/);
            expect(uris).not.toBeNull();
            codes.add(uris?.[1] ?? "");
        }
        expect([...codes].sort()).toEqual([...MEDIA_SYNC_CODES].sort());
    });

    it("JOB_STATES equal TransferJob's constants", () => {
        const src = java("TransferJob.java");
        const block = src.slice(src.indexOf('static final String QUEUED'), src.indexOf("private static final Set"));
        const states = [...block.matchAll(/static final String [A-Z_]+ = "([a-z_]+)";/g)].map((m) => m[1]);
        expect(states).toEqual([...JOB_STATES]);
    });
});
