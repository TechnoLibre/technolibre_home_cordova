// @vitest-environment jsdom
import { describe, expect, it } from "vitest";

import { SHELL_SECTION, SYSTEM_SECTION, sectionOf } from "../components/options/security/audit_check";
import { PERMISSIONS_OPTIONS_ROUTE } from "../components/options/security/device_check";
import {
    buildShellAuditFindings,
    gateOnlySystem,
    isGateOnlySystem,
    shellAuditTitle,
    withShellFindings,
} from "../components/options/security/shell_audit_check";
import type { ShellAuditInput } from "../components/options/security/shell_audit_check";
import { countFindings, countReview } from "../components/options/security/findings";
import type { Finding } from "../components/options/security/findings";
import type { ShellPackage, ShellPackages, ShizukuState, ShizukuStatus } from "../plugins/shizukuPlugin";
import { FEATURE_TREE, type FeatureNode } from "../data/featureCatalog";
import { translations as fr } from "../i18n/fr";
import { translations as en } from "../i18n/en";
import { t } from "../i18n";

const tr = (key: string, params?: Record<string, string | number>) => t(key, params);

const state = (status: ShizukuStatus): ShizukuState => ({
    inBuild: status !== "removed", status, uid: status === "granted" ? 2000 : null, version: status === "granted" ? 13 : null,
});
const pkg = (over: Partial<ShellPackage> = {}): ShellPackage => ({
    packageName: "com.exemple.cache", label: null, uid: 10124, system: false, source: "unknown", installer: null,
    hiddenByGate: false, hiddenOnPhone: false, sharedUser: false, defaultGranted: [], ...over,
});
const packages = (apps: ShellPackage[], over: Partial<ShellPackages> = {}): ShellPackages => ({
    read: true, error: null, apps, readAt: 1_000, ...over,
});
const build = (i: ShellAuditInput) => buildShellAuditFindings(i, tr);
const ids = (i: ShellAuditInput) => build(i).map((f) => f.id);

describe("buildShellAuditFindings", () => {
    it("a build without Shizuku gives no finding at all", () => {
        expect(build({ state: state("removed"), read: null })).toEqual([]);
    });

    it("without a complete reading every case is unknown, never OK", () => {
        for (const status of ["not_installed", "not_running", "unsupported", "not_granted", "denied"] as const) {
            expect(build({ state: state(status), read: null }), status).toEqual([
                { id: "shell_unavailable", status: "unknown", textKey: "security.audit.shell.unavailable" },
            ]);
        }
        // An unreadable state is unavailable too
        expect(ids({ state: null, read: null })).toEqual(["shell_unavailable"]);
        const off = build({ state: state("granted"), read: "option_off" });
        expect(off).toEqual([{
            id: "shell_option_off", status: "unknown", textKey: "security.audit.shell.option_off",
            link: { url: PERMISSIONS_OPTIONS_ROUTE, labelKey: "security.audit.visibility.open" },
        }]);
        for (const read of ["failed", null, packages([pkg({ hiddenByGate: true })], { read: false, error: "timeout" })] as const) {
            const fs = build({ state: state("granted"), read });
            expect(fs.map((f) => [f.id, f.status])).toEqual([["shell_unread", "unknown"]]);
            expect(fs[0].textKey).toBe("security.audit.shell.unread");
        }
    });

    it("lists each app by priority: hidden on the phone, hidden by the gate, granted by default", () => {
        const fs = build({
            state: state("granted"),
            read: packages([
                pkg({ packageName: "com.exemple.cache", hiddenByGate: true, defaultGranted: ["camera"] }),
                pkg({ packageName: "com.exemple.masque", label: "Masquée", source: "store", hiddenOnPhone: true }),
                pkg({ packageName: "com.exemple.carte", source: "store", defaultGranted: ["microphone", "location"] }),
            ]),
        });
        expect(fs.map((f) => [f.id, f.status, f.textKey])).toEqual([
            ["shell_shizuku", "review", "security.audit.shell.shizuku"],
            ["shell_com_exemple_cache", "review", "security.audit.shell.hidden_gate"],
            ["shell_com_exemple_carte", "review", "security.audit.shell.default"],
            ["shell_com_exemple_masque", "review", "security.audit.shell.hidden_phone"],
        ]);
        expect(fs[1]).toMatchObject({
            textParams: {
                app: "com.exemple.cache",
                groups: t("security.audit.permissions.group.camera"),
                source: t("security.audit.shell.source.unknown"),
            },
            fix: { screen: "app_details", packageName: "com.exemple.cache" },
        });
        expect(fs[2].textParams?.groups).toBe(
            `${t("security.audit.permissions.group.microphone")}, ${t("security.audit.permissions.group.location")}`,
        );
        // No default grant reads « — », and an app is named by its label first
        expect(fs[3].textParams).toMatchObject({ app: "Masquée", groups: "—" });
        expect(fs.every((f) => sectionOf(f.id) === SHELL_SECTION)).toBe(true);
    });

    it("an app hidden on the phone says so, whatever the gate", () => {
        // In a partial mode the gate does not show a pm-hidden app either: the phone is still the cause
        const fs = build({
            state: state("granted"),
            read: packages([pkg({ packageName: "com.exemple.cache", hiddenByGate: true, hiddenOnPhone: true })]),
        });
        expect(fs[1]).toMatchObject({ id: "shell_com_exemple_cache", textKey: "security.audit.shell.hidden_phone" });
    });

    it("an app with a shared user id reads its default grants as not read", () => {
        const fs = build({
            state: state("granted"),
            read: packages([pkg({ packageName: "com.exemple.agenda", hiddenByGate: true, sharedUser: true })]),
        });
        expect(fs[1].textParams?.groups).toBe(t("security.audit.shell.groups_shared"));
    });

    it("a complete reading with nothing to list is OK, with the Shizuku reminder", () => {
        const fs = build({ state: state("granted"), read: packages([]) });
        expect(fs.map((f) => [f.id, f.status])).toEqual([["shell_shizuku", "review"], ["shell_none", "ok"]]);
        expect(fs[1].textKey).toBe("security.audit.shell.none");
    });

    it("a system app goes to the fold, never to a card", () => {
        // Hidden by the gate only: the gate hides many system packages by design
        const gateOnly = build({
            state: state("granted"),
            read: packages([pkg({ packageName: "com.exemple.outil", system: true, source: "system", hiddenByGate: true })]),
        });
        expect(gateOnly.map((f) => f.id)).toEqual(["shell_shizuku", "shell_none"]);

        const fs = build({
            state: state("granted"),
            read: packages([
                pkg({ packageName: "com.exemple.systeme", system: true, source: "system", hiddenByGate: true,
                    defaultGranted: ["microphone"] }),
                pkg({ packageName: "com.exemple.veille", system: true, source: "system", hiddenOnPhone: true }),
            ]),
        });
        expect(fs.map((f) => [f.id, f.textKey])).toEqual([
            ["shell_shizuku", "security.audit.shell.shizuku"],
            ["system_shell_com_exemple_systeme", "security.audit.shell.default"],
            ["system_shell_com_exemple_veille", "security.audit.shell.hidden_phone"],
        ]);
        expect(fs.map((f) => f.id)).not.toContain("shell_com_exemple_systeme");
        expect(sectionOf(fs[1].id)).toBe(SYSTEM_SECTION);
        expect(fs[1]).toMatchObject({
            status: "review",
            fix: { screen: "app_details", packageName: "com.exemple.systeme" },
            textParams: { app: "com.exemple.systeme", groups: t("security.audit.permissions.group.microphone") },
        });
    });

    it("system packages hidden by the gate only are no finding, and stay outside the score", () => {
        const only = pkg({ packageName: "com.exemple.outil", system: true, source: "system", hiddenByGate: true });
        const without = build({ state: state("granted"), read: packages([]) });
        const fs = build({ state: state("granted"), read: packages([only]) });
        expect(fs).toEqual(without);
        expect(countFindings(fs)).toEqual(countFindings(without));
        expect(countReview(fs)).toBe(countReview(without));
    });
});

describe("gateOnlySystem", () => {
    it("names the system packages the gate hides and nothing else flags, sorted", () => {
        const sys = { system: true, source: "system" as const };
        const read = packages([
            pkg({ packageName: "com.exemple.outil", ...sys, hiddenByGate: true }),
            pkg({ packageName: "com.exemple.agenda", ...sys, hiddenByGate: true, sharedUser: true }),
            // A fold line already: granted by default, or hidden on the phone
            pkg({ packageName: "com.exemple.systeme", ...sys, hiddenByGate: true, defaultGranted: ["microphone"] }),
            pkg({ packageName: "com.exemple.veille", ...sys, hiddenOnPhone: true }),
            // Not a system app: a card of its own
            pkg({ packageName: "com.exemple.cache", hiddenByGate: true }),
        ]);
        // A shared user id stays in the line, its permissions not read rather than « none »
        expect(gateOnlySystem({ state: state("granted"), read })).toEqual([
            { packageName: "com.exemple.agenda", sharedUser: true },
            { packageName: "com.exemple.outil", sharedUser: false },
        ]);
    });

    it("isGateOnlySystem holds for those packages only", () => {
        const sys = { system: true, source: "system" as const };
        expect(isGateOnlySystem(pkg({ ...sys, hiddenByGate: true }))).toBe(true);
        expect(isGateOnlySystem(pkg({ ...sys, hiddenByGate: true, sharedUser: true }))).toBe(true);
        expect(isGateOnlySystem(pkg({ ...sys, hiddenByGate: true, defaultGranted: ["microphone"] }))).toBe(false);
        expect(isGateOnlySystem(pkg({ ...sys, hiddenByGate: false, hiddenOnPhone: true }))).toBe(false);
        expect(isGateOnlySystem(pkg({ ...sys, hiddenByGate: false }))).toBe(false);
        expect(isGateOnlySystem(pkg({ hiddenByGate: true }))).toBe(false);
    });

    it("names nothing without a complete reading of a granted Shizuku", () => {
        const read = packages([pkg({ packageName: "com.exemple.outil", system: true, hiddenByGate: true })]);
        expect(gateOnlySystem({ state: state("removed"), read: null })).toEqual([]);
        expect(gateOnlySystem({ state: state("not_granted"), read })).toEqual([]);
        expect(gateOnlySystem({ state: null, read })).toEqual([]);
        for (const r of ["failed", "option_off", null, { ...read, read: false }] as const) {
            expect(gateOnlySystem({ state: state("granted"), read: r })).toEqual([]);
        }
    });
});

describe("withShellFindings", () => {
    it("an app the audit lists shows once: its default grants join its line", () => {
        const audit: Finding[] = [
            { id: "permissions_com_exemple_carte", status: "review", textKey: "security.audit.permissions.line",
                textParams: { app: "Carte", groups: "x" }, fix: { screen: "app_details", packageName: "com.exemple.carte" } },
            { id: "system_com_exemple_systeme", status: "review", textKey: "security.audit.system.line",
                textParams: { app: "com.exemple.systeme", what: "y" } },
        ];
        const read = packages([
            pkg({ packageName: "com.exemple.carte", defaultGranted: ["location"] }),
            pkg({ packageName: "com.exemple.systeme", system: true, source: "system", defaultGranted: ["microphone"] }),
            // Shown by the gate, granted by default, but no line of the audit carries it: it keeps its own
            pkg({ packageName: "com.exemple.seule", defaultGranted: ["camera"] }),
        ]);
        const fs = withShellFindings(audit, { state: state("granted"), read }, tr);
        expect(fs.map((f) => f.id)).toEqual([
            "permissions_com_exemple_carte",
            "system_com_exemple_systeme",
            "shell_shizuku",
            "shell_com_exemple_seule",
        ]);
        expect(fs[0]).toMatchObject({
            status: "review",
            textKey: "security.audit.shell.with_default",
            textParams: {
                app: "Carte",
                text: t("security.audit.permissions.line", { app: "Carte", groups: "x" }),
                defaults: t("security.audit.permissions.group.location"),
            },
            fix: { screen: "app_details", packageName: "com.exemple.carte" },
        });
        expect(fs[1].textParams?.defaults).toBe(t("security.audit.permissions.group.microphone"));
        // Without a complete reading, the audit's lines stay as they are
        expect(withShellFindings(audit, { state: state("granted"), read: "failed" }, tr).slice(0, 2)).toEqual(audit);
        expect(withShellFindings(audit, { state: state("removed"), read: null }, tr)).toEqual(audit);
    });

    it("an app hidden by the gate or on the phone keeps its own line", () => {
        const audit: Finding[] = [
            { id: "permissions_com_exemple_cache", status: "review", textKey: "security.audit.permissions.line" },
        ];
        for (const over of [{ hiddenByGate: true }, { hiddenOnPhone: true }]) {
            const read = packages([pkg({ defaultGranted: ["camera"], ...over })]);
            const fs = withShellFindings(audit, { state: state("granted"), read }, tr);
            expect(fs[0]).toEqual(audit[0]);
            expect(fs.map((f) => f.id)).toContain("shell_com_exemple_cache");
        }
    });

    it("titles a line by its app, else by its kind", () => {
        const fs = build({ state: state("granted"), read: packages([pkg({ hiddenByGate: true, label: "Cache" })]) });
        expect(shellAuditTitle(fs[1], tr)).toBe("Cache");
        for (const id of ["unavailable", "option_off", "unread", "shizuku", "none"]) {
            expect(shellAuditTitle({ id: `shell_${id}`, status: "unknown", textKey: "x" }, tr))
                .toBe(t(`security.audit.shell.heading.${id}`));
        }
    });
});

describe("Shizuku audit texts and wiring", () => {
    it("has every key in French and in English, with the same parameters", () => {
        const keys = ["title", "unavailable", "option_off", "unread", "shizuku", "hidden_gate", "hidden_phone", "default", "none",
            "reading", "with_default", "groups_shared", "system_only_one", "system_only_other", "system_only_note",
            "system_only_shared"]
            .map((k) => `security.audit.shell.${k}`);
        for (const k of ["unavailable", "option_off", "unread", "shizuku", "none"]) keys.push(`security.audit.shell.heading.${k}`);
        for (const k of ["store", "sideload", "system", "unknown", "hidden"]) keys.push(`security.audit.shell.source.${k}`);
        for (const k of keys) {
            expect(fr[k]?.trim(), `fr ${k}`).toBeTruthy();
            expect(en[k]?.trim(), `en ${k}`).toBeTruthy();
            const params = (fr[k].match(/\{\w+\}/g) ?? []).sort();
            expect((en[k].match(/\{\w+\}/g) ?? []).sort(), k).toEqual(params);
        }
        expect(fr["security.audit.shell.title"]).toBe("Vu par Shizuku");
        expect(en["security.audit.shell.title"]).toBe("Seen through Shizuku");
        for (const k of ["hidden_gate", "hidden_phone", "default"]) {
            expect(fr[`security.audit.shell.${k}`]).toContain("{groups}");
        }
        expect(fr["security.audit.shell.hidden_gate"]).toContain("{source}");
        expect(fr["security.audit.shell.with_default"]).toContain("{text}");
        expect(fr["security.audit.shell.with_default"]).toContain("{defaults}");
        expect(fr["security.audit.shell.system_only_one"]).toBe("1 paquet système visible seulement par Shizuku");
        expect(fr["security.audit.shell.system_only_other"]).toBe("{count} paquets système visibles seulement par Shizuku");
        expect(en["security.audit.shell.system_only_other"]).toBe("{count} system packages visible only through Shizuku");
        // The note claims no « none » for what a shared user id leaves unread
        expect(fr["security.audit.shell.system_only_shared"]).toBe("identifiant partagé : permissions non lues");
        expect(en["security.audit.shell.system_only_shared"]).toBe("shared user id: permissions not read");
        expect(fr["security.audit.shell.system_only_note"]).toContain("identifiant d'utilisateur partagé");
        expect(en["security.audit.shell.system_only_note"]).toContain("shared user id");
        // « Nothing hidden » would deny the folded line beside it: the OK line excepts the system packages
        expect(fr["security.audit.shell.none"]).toContain("système");
        expect(en["security.audit.shell.none"]).toContain("system");
    });

    it("lists the new files in the catalog", () => {
        const walk = (ns: FeatureNode[], id: string): FeatureNode | undefined =>
            ns.map((n) => (n.id === id ? n : walk(n.children ?? [], id))).find(Boolean);
        const node = walk(FEATURE_TREE, "security.audit")!;
        expect(node.files).toContain("src/components/options/security/shell_audit_check.ts");
        expect(node.files).toContain("src/plugins/shizukuPlugin.ts");
        expect(node.files).toContain("android/app/src/main/java/ca/erplibre/home/PackageDumpMath.java");
        expect(node.files).toContain("android/app/src/main/java/ca/erplibre/home/ShizukuPlugin.java");
        expect(node.tests).toContain("src/__tests__/shizukuAudit.test.ts");
        expect(node.tests).toContain("android/app/src/test/java/ca/erplibre/home/PackageDumpMathTest.java");
        for (const lang of ["en", "fr"] as const) {
            expect(node.howItWorks?.[lang]).toContain("dumpsys package");
            expect(node.howItWorks?.[lang]).toContain("GRANTED_BY_DEFAULT");
        }
    });
});
