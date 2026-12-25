import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const { mockGetPlatform } = vi.hoisted(() => ({ mockGetPlatform: vi.fn() }));

vi.mock("@capacitor/core", () => ({
    Capacitor: { getPlatform: mockGetPlatform },
    registerPlugin: () => ({}),
}));

import { IMPORT_SKIP_REASONS, mediaImportAvailable } from "../plugins/mediaImportPlugin";

const MEDIA = resolve(__dirname, "../../android/app/src/main/java/ca/erplibre/home/media");

function java(name: string): string {
    return readFileSync(resolve(MEDIA, name), "utf8");
}

/** The values of the SKIP_* constants a Java source declares. */
function skipConstants(src: string): string[] {
    return [...src.matchAll(/static final String SKIP_[A-Z_]+ = "([a-z_]+)";/g)].map((m) => m[1]);
}

/** The codes ImportLimits.refuse answers, which the copy also stops with. */
function limitCodes(src: string): string[] {
    return [...src.matchAll(/static final String (?:TOO_LARGE|BATCH_FULL|NO_SPACE) = "([a-z_]+)";/g)].map(
        (m) => m[1],
    );
}

describe("mediaImportPlugin bridge", () => {
    it("is available on Android only", () => {
        mockGetPlatform.mockReturnValue("web");
        expect(mediaImportAvailable()).toBe(false);
        mockGetPlatform.mockReturnValue("ios");
        expect(mediaImportAvailable()).toBe(false);
        mockGetPlatform.mockReturnValue("android");
        expect(mediaImportAvailable()).toBe(true);
    });

    it("lists exactly the skip reasons the Java side produces", () => {
        const writer = java("AlbumWriter.java");
        const copy = java("ImportCopy.java");
        const plugin = java("MediaImportPlugin.java");
        const produced = new Set([
            ...skipConstants(writer),
            ...skipConstants(copy),
            ...skipConstants(plugin),
            ...limitCodes(java("ImportLimits.java")),
        ]);
        expect([...IMPORT_SKIP_REASONS].sort()).toEqual([...produced].sort());
        expect(new Set(IMPORT_SKIP_REASONS).size).toBe(IMPORT_SKIP_REASONS.length);
    });

    it("each reason comes from its producer", () => {
        const writer = skipConstants(java("AlbumWriter.java"));
        expect(writer.sort()).toEqual(["name_taken", "not_media", "type_mismatch", "write_failed"]);
        expect(java("AlbumWriter.java")).toContain("ImportLimits.NO_SPACE");
        expect(skipConstants(java("ImportCopy.java"))).toEqual(["cancelled"]);
        expect(java("ImportCopy.java")).toContain("ImportLimits.refuse(");
        expect(skipConstants(java("MediaImportPlugin.java")).sort()).toEqual(["gone", "unreadable"]);
        const plugin = java("MediaImportPlugin.java");
        expect(plugin).toContain("ImportLimits.refuse(");
        expect(plugin).toContain("ImportCopy.SKIP_CANCELLED");
        expect(IMPORT_SKIP_REASONS).not.toContain("name_invalid");
    });
});
