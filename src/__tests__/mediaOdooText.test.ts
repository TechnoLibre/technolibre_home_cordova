// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";

import { gib, jobReasonText, jobStateText, labelText, mediaErrorText, spaceText, JOB_REASONS } from "../services/media/odoo/mediaOdooText";
import { JOB_STATES } from "../plugins/mediaSyncPlugin";
import { MEDIA_CODES, MediaOdooError, PairingRequiredError } from "../services/media/odoo/mediaOdooApi";
import { KeyNotHandedError, SharingNotAppliedError, SharingNotConfirmedError } from "../services/media/odoo/mediaOdooService";
import { InsecureHttpError } from "../services/odoo/httpPolicy";
import type { AlbumLabel, AlbumSummary } from "../services/media/odoo/albumSyncState";
import { translations as en } from "../i18n/en";
import { translations as fr } from "../i18n/fr";

const ENGINES = resolve(__dirname, "../../android/app/src/mediaodoo/java/ca/erplibre/home/media");

const summary = (label: AlbumLabel, over: Partial<AlbumSummary> = {}): AlbumSummary => ({
    label, synced: 0, toSend: 2, toDownload: 3, conflicts: 4, removedInOdoo: 5, unchecked: 6, refused: 0, sendBytes: 0, downloadBytes: 0,
    ...over,
});

afterEach(() => localStorage.removeItem("app_lang"));

describe("mediaOdooText", () => {
    it("gib in each language", () => {
        expect(gib(10_737_418_240, "fr")).toBe("10,0 Gio");
        expect(gib(10_737_418_240, "en")).toBe("10.0 GiB");
        expect(gib(1_610_612_736, "fr-CA")).toBe("1,5 Gio");
    });

    it("space with and without limit", () => {
        localStorage.setItem("app_lang", "en");
        expect(spaceText({ used: 1_073_741_824, quota: 10_737_418_240 }, "en")).toBe("1.0 GiB of 10.0 GiB");
        expect(spaceText({ used: 1_073_741_824, quota: 0 }, "en")).toBe("1.0 GiB used, no limit");
        localStorage.setItem("app_lang", "fr");
        expect(spaceText({ used: 0, quota: 0 }, "fr")).toBe("0,0 Gio utilisés, sans limite");
    });

    it("every job state has a text in both languages", () => {
        for (const s of JOB_STATES) {
            expect(en[`media.odoo.job.${s}`], s).toBeTruthy();
            expect(fr[`media.odoo.job.${s}`], s).toBeTruthy();
        }
        localStorage.setItem("app_lang", "en");
        expect(jobStateText("failed", "no_route")).toBe(
            "Failed — The server does not route transfers to this database: check dbfilter and the proxy");
        expect(jobStateText("done", null)).toBe("Done");
        expect(jobStateText("skipped", "an_unknown_reason")).toBe("Skipped");
    });

    it("every code a media method answers has a text", () => {
        for (const c of MEDIA_CODES) {
            expect(JOB_REASONS, c).toContain(c);
            expect(en[`media.odoo.reason.${c}`], c).toBeTruthy();
            expect(fr[`media.odoo.reason.${c}`], c).toBeTruthy();
        }
    });

    it("a failed media action reads its own text", () => {
        localStorage.setItem("app_lang", "en");
        expect(mediaErrorText(new MediaOdooError("busy", {}))).toBe(en["media.odoo.reason.busy"]);
        expect(mediaErrorText(new MediaOdooError("bad_request", {}))).toBe(en["media.odoo.reason.bad_request"]);
        expect(mediaErrorText(new KeyNotHandedError())).toBe(en["media.odoo.key_unusable"]);
        expect(mediaErrorText(new SharingNotAppliedError())).toBe(en["media.odoo.share_not_applied"]);
        expect(mediaErrorText(new SharingNotConfirmedError())).toBe(en["media.odoo.share_not_confirmed"]);
        expect(mediaErrorText(new InsecureHttpError("refused"))).toBe(en["media.odoo.reason.http_refused"]);
        expect(mediaErrorText(new PairingRequiredError())).toBe(en["media.odoo.pair_required"]);
        expect(mediaErrorText(new Error("x"))).toBe(en["media.odoo.failed"]);
    });

    it("every reason a native Outcome can carry has a text", () => {
        const literals = new Set<string>();
        for (const name of readdirSync(ENGINES).filter((n) => n.endsWith(".java"))) {
            const src = readFileSync(resolve(ENGINES, name), "utf8");
            for (const m of src.matchAll(/Outcome\.of\(TransferJob\.[A-Z_]+, "([a-z_]+)"/g)) literals.add(m[1]);
        }
        for (const code of ["name_taken", "bad_name", "too_large", "not_media", "not_allowed", "verify_timeout",
            "quota_exceeded", "server_full", "no_space"]) literals.add(code);
        expect(literals.size).toBeGreaterThan(15);
        for (const r of literals) {
            expect(JOB_REASONS, r).toContain(r);
            expect(en[`media.odoo.reason.${r}`], r).toBeTruthy();
            expect(fr[`media.odoo.reason.${r}`], r).toBeTruthy();
        }
        for (const r of JOB_REASONS) expect(jobReasonText(r)).not.toContain("media.odoo");
    });

    it("every label has a text", () => {
        localStorage.setItem("app_lang", "en");
        const labels: AlbumLabel[] = ["not_on_odoo", "only_on_odoo", "up_to_date", "added_here", "newer_on_odoo",
            "removed_in_odoo", "conflicts", "unchecked", "mixed", "deleted_in_odoo", "unshared"];
        for (const l of labels) {
            expect(en[`media.odoo.label.${l}`], l).toBeTruthy();
            expect(fr[`media.odoo.label.${l}`], l).toBeTruthy();
            expect(labelText(summary(l))).not.toMatch(/[{}]/);
        }
        expect(labelText(summary("added_here"))).toBe("2 added here");
        expect(labelText(summary("newer_on_odoo"))).toBe("3 new on Odoo");
        expect(labelText(summary("mixed"))).toBe("2 to send, 3 to download");
        localStorage.setItem("app_lang", "fr");
        expect(labelText(summary("conflicts"))).toBe("4 en conflit");
    });
});
