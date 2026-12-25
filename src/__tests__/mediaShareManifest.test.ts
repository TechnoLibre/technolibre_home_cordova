// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The share entries of the app's manifest: audio and video shared by
 * another app reach MediaShareActivity, under a label of its own, and
 * never MainActivity; the note share keeps its own activity and types.
 */
const ANDROID = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "android/app/src/main");
const manifest = new DOMParser().parseFromString(
    readFileSync(resolve(ANDROID, "AndroidManifest.xml"), "utf-8"),
    "application/xml",
);

function activity(name: string): Element {
    const found = [...manifest.getElementsByTagName("activity")].find((a) => a.getAttribute("android:name") === name);
    expect(found, name).toBeDefined();
    return found!;
}

function names(parent: Element, tag: string, attr = "android:name"): string[] {
    return [...parent.getElementsByTagName(tag)].map((e) => e.getAttribute(attr) ?? "");
}

function filters(parent: Element): Element[] {
    return [...parent.getElementsByTagName("intent-filter")];
}

describe("media share manifest", () => {
    it("the media share goes to its own activity and notes keep theirs", () => {
        const share = activity(".media.MediaShareActivity");
        expect(share.getAttribute("android:exported")).toBe("true");
        expect(share.getAttribute("android:noHistory")).toBe("true");
        expect(share.getAttribute("android:excludeFromRecents")).toBe("true");
        expect(share.getAttribute("android:taskAffinity")).toBe("");
        expect(share.getAttribute("android:theme")).toBe("@style/AppTheme.MediaTag");
        expect(share.getAttribute("android:label")).toBe("@string/media_share_label");
        const [filter, ...others] = filters(share);
        expect(others).toEqual([]);
        expect(names(filter, "action").sort()).toEqual(["android.intent.action.SEND", "android.intent.action.SEND_MULTIPLE"]);
        expect(names(filter, "category")).toEqual(["android.intent.category.DEFAULT"]);
        expect(names(filter, "data", "android:mimeType").sort()).toEqual(["audio/*", "video/*"]);

        const main = activity(".MainActivity");
        const mainTypes = filters(main).flatMap((f) => names(f, "data", "android:mimeType"));
        expect(mainTypes.some((t) => t.startsWith("audio/"))).toBe(false);
        expect(mainTypes).not.toContain("video/*");
        expect(filters(main).flatMap((f) => names(f, "action"))).not.toContain("android.intent.action.SEND_MULTIPLE");

        const notes = activity(".CustomSendIntentActivity");
        const noteFilters = filters(notes);
        const noteTypes = noteFilters.flatMap((f) => names(f, "data", "android:mimeType"));
        for (const type of ["text/plain", "image/*", "video/*"]) expect(noteTypes).toContain(type);
        expect(noteTypes.some((t) => t.startsWith("audio/"))).toBe(false);
        expect(noteFilters.flatMap((f) => names(f, "action"))).not.toContain("android.intent.action.SEND_MULTIPLE");
    });

    it("the share label exists in French and in English", () => {
        for (const values of ["values", "values-en"]) {
            const strings = readFileSync(resolve(ANDROID, "res", values, "strings.xml"), "utf-8");
            expect(strings, values).toMatch(/<string name="media_share_label">ERPLibre — [^<]+<\/string>/);
            expect(strings, values).toMatch(/<string name="media_share_refused">[^<]+<\/string>/);
        }
    });

    it("the media share comes right after the media tag activity", () => {
        const all = names(manifest.documentElement, "activity");
        expect(all.indexOf(".media.MediaShareActivity")).toBe(all.indexOf(".media.MediaTagActivity") + 1);
    });
});
