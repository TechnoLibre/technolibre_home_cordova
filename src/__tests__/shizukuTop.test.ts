// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";

import { fmtCpuShare, rankLabel } from "../components/options/resources/resources_top_view";
import type { ShellRank } from "../plugins/shizukuPlugin";
import { FEATURE_TREE, type FeatureNode } from "../data/featureCatalog";
import { translations as fr } from "../i18n/fr";
import { translations as en } from "../i18n/en";
import { t } from "../i18n";

const tr = (key: string, params?: Record<string, string | number>) => t(key, params);
const rank = (over: Partial<ShellRank> = {}): ShellRank => ({
    name: "com.exemple.notes", label: null, value: 30, processes: 2, ...over,
});

afterEach(() => {
    localStorage.removeItem("app_lang");
});

describe("Shizuku rankings helpers", () => {
    it("writes a processor share with one decimal in each language", () => {
        expect(fmtCpuShare(12.5)).toBe("12,5 %");
        expect(fmtCpuShare(212)).toBe("212,0 %");
        localStorage.setItem("app_lang", "en");
        expect(fmtCpuShare(12.5)).toBe("12.5%");
        expect(fmtCpuShare(0.04)).toBe("0.0%");
    });

    it("names a rank by its label, then its name, the hidden apps in words", () => {
        expect(rankLabel(rank({ label: "Notes" }), tr)).toBe("Notes");
        expect(rankLabel(rank(), tr)).toBe("com.exemple.notes");
        expect(rankLabel(rank({ name: "surfaceflinger" }), tr)).toBe("surfaceflinger");
        expect(rankLabel(rank({ name: "" }), tr)).toBe(t("resources.top.shell.hidden"));
    });
});

describe("Shizuku rankings texts and wiring", () => {
    it("has every key in French and in English, with the same parameters", () => {
        const keys = ["resources.top.section.shell", "resources.top.third_party_hidden"];
        for (const k of ["cpu_title", "ram_title", "capacity", "ram_kind.PSS", "ram_kind.RSS", "ram_total", "processes",
            "hidden", "cpu_none", "ram_none", "unread", "source.top", "source.cpuinfo"]) keys.push(`resources.top.shell.${k}`);
        for (const k of keys) {
            expect(fr[k], `fr ${k}`).toBeTruthy();
            expect(en[k], `en ${k}`).toBeTruthy();
            const params = (fr[k].match(/\{\w+\}/g) ?? []).sort();
            expect((en[k].match(/\{\w+\}/g) ?? []).sort(), k).toEqual(params);
        }
    });

    it("the hidden-processes note names the Shizuku section and TODO [18]", () => {
        for (const dict of [fr, en]) {
            expect(dict["resources.top.third_party_hidden"]).toContain("Shizuku");
            expect(dict["resources.top.third_party_hidden"]).toContain("TODO › Mobile [18]");
            expect(dict["resources.top.third_party_hidden"])
                .toContain(`« ${dict["resources.top.section.shell"].replace(" (Shizuku)", "")} »`);
        }
    });

    it("lists the new files in the catalog", () => {
        const walk = (ns: FeatureNode[], id: string): FeatureNode | undefined =>
            ns.map((n) => (n.id === id ? n : walk(n.children ?? [], id))).find(Boolean);
        const top = walk(FEATURE_TREE, "system.device-resources-top")!;
        expect(top.files).toContain("android/app/src/main/java/ca/erplibre/home/TopMath.java");
        expect(top.files).toContain("src/plugins/shizukuPlugin.ts");
        expect(top.tests).toContain("src/__tests__/shizukuTop.test.ts");
        expect(top.tests).toContain("android/app/src/test/java/ca/erplibre/home/TopMathTest.java");
        expect(top.howItWorks?.en).toContain("Shizuku");
        expect(top.howItWorks?.fr).toContain("Shizuku");
    });
});
