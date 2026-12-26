import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SecureStoragePlugin } from "../__mocks__/capacitor-secure-storage-plugin";
import { DatabaseService } from "../services/databaseService";
import { SecurityLogService } from "../services/security/securityLogService";
import type { NewSecurityLogEntry, SecurityLogEntry } from "../services/security/securityLog";
import {
    AUDIT_REPEAT_MS,
    ScanJournal,
    shellAuditEntry,
    shellAuditKeys,
    shellOwnerKey,
    shellPortKeys,
    shellPortsEntry,
} from "../services/security/scanJournal";
import { entryDetailLines } from "../components/options/security/log_view";
import { exportJson, exportText } from "../services/security/securityLogExport";
import type { SecurityPluginInterface } from "../plugins/securityPlugin";
import type { ShellPackage, ShellPackages, ShellPorts, ShellSocket } from "../plugins/shizukuPlugin";
import { FEATURE_TREE, type FeatureNode } from "../data/featureCatalog";
import { translations as fr } from "../i18n/fr";
import { translations as en } from "../i18n/en";
import { t } from "../i18n";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 0, 10);
/** Hours after T0, in epoch milliseconds. */
const h = (n: number) => T0 + n * HOUR;

const tr = (key: string, params?: Record<string, string | number>) => t(key, params);

const sock = (over: Partial<ShellSocket> = {}): ShellSocket => ({
    proto: "tcp", address: "127.0.0.1", port: 8080, portText: "8080", state: "LISTEN", uid: 10123, owner: "package",
    name: "com.exemple.notes", label: "Notes", program: "notesd", exposure: "loopback", exposed: false, rule: null,
    service: null, ...over,
});
const port = (p: number, over: Partial<ShellSocket> = {}) => sock({ port: p, portText: String(p), ...over });
/** The adb port of the shell, open to the network. */
const ADB = sock({
    address: "0.0.0.0", port: 5555, portText: "5555", uid: 2000, owner: "system", name: "shell", label: null,
    program: "adbd", exposure: "all", exposed: true, rule: "adb", service: "adb tcpip",
});

const reading = (readAt: number, sockets: ShellSocket[], over: Partial<ShellPorts> = {}): ShellPorts => ({
    source: "ss", error: null, names: "read", sockets, apps: [], unnamed: 0, truncated: false, incomplete: false,
    readAt, ...over,
});

const pkg = (over: Partial<ShellPackage> = {}): ShellPackage => ({
    packageName: "com.exemple.cache", label: null, uid: 10124, system: false, source: "unknown", installer: null,
    hiddenByGate: true, hiddenOnPhone: false, sharedUser: false, defaultGranted: [], ...over,
});
const packages = (readAt: number, apps: ShellPackage[], over: Partial<ShellPackages> = {}): ShellPackages => ({
    read: true, error: null, apps, readAt, ...over,
});

/** An entry to write as the log would read it back. */
const asEntry = (e: NewSecurityLogEntry, id: string): SecurityLogEntry => ({
    id, at: e.at ?? "", kind: e.kind, type: e.type, severity: e.severity, dedupeKey: e.dedupeKey ?? null,
    account: null, subnet: null, fixCount: e.fixCount ?? null, detail: e.detail ?? {},
});

let db: DatabaseService;
let now: number;
let log: SecurityLogService;
let journal: ScanJournal;

beforeEach(async () => {
    SecureStoragePlugin._store.clear();
    db = new DatabaseService();
    await db.initialize();
    await db.createSecurityLogTable();
    now = h(1_000);
    log = new SecurityLogService(db, () => new Date(now));
    const plugin = {
        getScan: vi.fn(async () => ({ scan: null, running: null })),
        addListener: vi.fn(async () => ({ remove: async () => undefined })),
    } as unknown as Pick<SecurityPluginInterface, "getScan" | "addListener">;
    journal = new ScanJournal(log, plugin, tr);
});

afterEach(() => {
    vi.restoreAllMocks();
});

/** Records a ports reading as the page does at its own time. */
const recordPorts = (r: ShellPorts) => journal.recordShellPorts(r, new Date(r.readAt));
const recordAudit = (p: ShellPackages) => journal.recordShellAudit(p, new Date(p.readAt));

/** The newest entry of a type. */
async function newest(type: string): Promise<SecurityLogEntry> {
    const [e] = await log.byType(type);
    return e;
}

describe("Shizuku keys", () => {
    it("names the owner by package, system name or app id, else uid", () => {
        expect(shellOwnerKey(sock())).toBe("com.exemple.notes");
        expect(shellOwnerKey(sock({ name: "com.exemple.a, com.exemple.b" }))).toBe("com.exemple.a, com.exemple.b");
        expect(shellOwnerKey(ADB)).toBe("system:shell");
        expect(shellOwnerKey(sock({ owner: "system", name: "", uid: 1_001_041 }))).toBe("system:1041");
        expect(shellOwnerKey(sock({ owner: "unknown", name: "", uid: 10123 }))).toBe("uid:10123");
        expect(shellOwnerKey(sock({ owner: "removed", name: "", uid: -4 }))).toBe("uid:-4");
        expect(shellOwnerKey(sock({ owner: "unknown", name: "", uid: null }))).toBe("uid:?");
    });

    it("one key per listening port, sorted, without address", () => {
        const keys = shellPortKeys(reading(h(0), [
            port(9000, { address: "192.0.2.5", exposure: "address", exposed: true }),
            port(8080),
            port(8080, { address: "::1" }),
            ADB,
            port(5353, { proto: "udp", owner: "system", name: "", uid: 1020, address: "fe80::1", exposure: "link-local" }),
            port(7000, { address: "fe80::2", exposure: "link-local", exposed: null }),
        ]));
        expect(keys).toEqual([
            "com.exemple.notes|tcp/7000/unknown",
            "com.exemple.notes|tcp/8080/phone",
            "com.exemple.notes|tcp/9000/network",
            "system:1020|udp/5353/phone",
            "system:shell|tcp/5555/network",
        ]);
    });

    it("the audit keys: hidden by the gate, hidden on the phone, each default grant", () => {
        expect(shellAuditKeys(packages(h(0), [
            pkg({ packageName: "com.exemple.outil", hiddenByGate: false, hiddenOnPhone: true, defaultGranted: ["microphone", "location"] }),
            pkg(),
        ]))).toEqual([
            "com.exemple.cache:hidden",
            "com.exemple.outil:default:location",
            "com.exemple.outil:default:microphone",
            "com.exemple.outil:hidden_phone",
        ]);
    });

    it("the audit keys leave out the system packages only the gate hides, as the audit does", () => {
        const sys = { system: true, source: "system" as const };
        expect(shellAuditKeys(packages(h(0), [
            pkg({ packageName: "com.exemple.outil", ...sys }),
            pkg({ packageName: "com.exemple.agenda", ...sys, sharedUser: true }),
            pkg({ packageName: "com.exemple.systeme", ...sys, defaultGranted: ["microphone"] }),
            pkg({ packageName: "com.exemple.veille", ...sys, hiddenByGate: false, hiddenOnPhone: true }),
        ]))).toEqual([
            "com.exemple.systeme:default:microphone",
            "com.exemple.systeme:hidden",
            "com.exemple.veille:hidden_phone",
        ]);
    });
});

describe("shellPortsEntry", () => {
    const A = reading(h(0), [port(8080)]);

    it("takes the newest entry for the repeat rule and the reference for the comparison", () => {
        const ref = shellPortsEntry(A, null, null, new Date(h(0)), tr)!;
        expect(ref).toMatchObject({
            kind: "scan", type: "scan_shizuku_ports", severity: "info", fixCount: 0,
            at: new Date(h(0)).toISOString(), dedupeKey: `shizuku:ports:${h(0)}`,
        });
        expect(ref.detail).toEqual({
            status: "done", source: "ss", names: "read", keys: ["com.exemple.notes|tcp/8080/phone"],
            compared: false, added: [], removed: [], apps: 0, unnamed: 0,
        });
        const reference = asEntry(ref, "a");
        const partial: SecurityLogEntry = {
            ...reference, id: "p", at: new Date(h(1)).toISOString(),
            detail: { ...reference.detail, status: "partial", keys: ["com.exemple.notes|tcp/9000/phone"] },
        };
        const same = reading(h(2), [port(8080)]);
        const entry = shellPortsEntry(same, partial, reference, new Date(h(2)), tr)!;
        expect(entry).not.toBeNull();
        expect(entry.detail).toMatchObject({ compared: true, added: [], removed: [] });
        expect(entry.severity).toBe("info");
        // The same keys, status and names as the newest entry, within a day: nothing
        expect(shellPortsEntry(same, reference, reference, new Date(h(2)), tr)).toBeNull();
    });

    it("counts the findings to fix", () => {
        const entry = shellPortsEntry(reading(h(0), [ADB]), null, null, new Date(h(0)), tr)!;
        expect(entry).toMatchObject({ fixCount: 1, severity: "risk" });
    });

    it("a reading without source fails, a truncated or incomplete one is partial", () => {
        const failed = shellPortsEntry(reading(h(0), [], { source: null, error: "x" }), null, null, new Date(h(0)), tr)!;
        expect(failed.detail).toMatchObject({ status: "failed", source: null, compared: false });
        expect(failed.severity).toBe("review");
        for (const over of [{ truncated: true }, { incomplete: true }]) {
            const e = shellPortsEntry(reading(h(0), [port(8080)], over), null, null, new Date(h(0)), tr)!;
            expect(e.detail).toMatchObject({ status: "partial" });
            expect(e.severity).toBe("review");
        }
    });
});

describe("ScanJournal, Shizuku ports", () => {
    it("a new app port since the last reading is flagged", async () => {
        expect(await recordPorts(reading(h(0), [port(8080)]))).toBe(true);
        expect(await newest("scan_shizuku_ports")).toMatchObject({ severity: "info", detail: { compared: false } });

        expect(await recordPorts(reading(h(1), [port(8080), port(9000)]))).toBe(true);
        const b = await newest("scan_shizuku_ports");
        expect(b.severity).toBe("review");
        expect(b.detail).toMatchObject({ compared: true, added: ["com.exemple.notes|tcp/9000/phone"], removed: [] });

        // A port open to the network is a risk even without a rule
        const shell = { ...ADB, rule: null, service: null };
        expect(await recordPorts(reading(h(2), [port(8080), port(9000), shell]))).toBe(true);
        const c = await newest("scan_shizuku_ports");
        expect(c.fixCount).toBe(0);
        expect(c.severity).toBe("risk");
        expect(c.detail.added).toEqual(["system:shell|tcp/5555/network"]);

        // So is a port of unknown exposure: it never counts as reachable from the phone only
        const unknown = port(7000, { address: "fe80::2", exposure: "link-local", exposed: null });
        expect(await recordPorts(reading(h(3), [port(8080), port(9000), shell, unknown]))).toBe(true);
        const d = await newest("scan_shizuku_ports");
        expect(d.fixCount).toBe(0);
        expect(d.severity).toBe("risk");
        expect(d.detail.added).toEqual(["com.exemple.notes|tcp/7000/unknown"]);
    });

    it("a partial or failed reading is logged, never compared, never a reference", async () => {
        await recordPorts(reading(h(0), [port(8080)]));
        expect(await recordPorts(reading(h(1), [port(8080), port(9000)], { truncated: true }))).toBe(true);
        const partial = await newest("scan_shizuku_ports");
        expect(partial.severity).toBe("review");
        expect(partial.detail).toMatchObject({ status: "partial", compared: false, added: [], removed: [] });

        // Equal to the first one, an hour after the partial one: written, compared with the first
        expect(await recordPorts(reading(h(2), [port(8080)]))).toBe(true);
        const done = await newest("scan_shizuku_ports");
        expect(done.detail).toMatchObject({ status: "done", compared: true, added: [], removed: [] });
        expect(done.severity).toBe("info");

        expect(await recordPorts(reading(h(3), [], { source: null, error: "error: closed" }))).toBe(true);
        expect(await newest("scan_shizuku_ports")).toMatchObject({ severity: "review", detail: { status: "failed", compared: false } });
        expect(await recordPorts(reading(h(4), [port(8080), port(9000)]))).toBe(true);
        expect((await newest("scan_shizuku_ports")).detail).toMatchObject({ compared: true, added: ["com.exemple.notes|tcp/9000/phone"] });
    });

    it("readings in different naming modes are not compared", async () => {
        await recordPorts(reading(h(0), [port(8080)]));
        const hidden = port(8080, { owner: "unknown", name: "", label: null, program: "" });
        expect(await recordPorts(reading(h(1), [hidden], { names: "option_off" }))).toBe(true);
        expect((await newest("scan_shizuku_ports")).detail).toMatchObject({ names: "option_off", compared: false });
        // Back to names, compared with the first one, not with the unnamed one
        expect(await recordPorts(reading(h(2), [port(8080)]))).toBe(true);
        expect((await newest("scan_shizuku_ports")).detail).toMatchObject({ compared: true, added: [], removed: [] });
    });

    it("the same reading within a day writes once", async () => {
        expect(await recordPorts(reading(h(0), [port(8080)]))).toBe(true);
        expect(await recordPorts(reading(h(1), [port(8080)]))).toBe(false);
        expect(await log.byType("scan_shizuku_ports")).toHaveLength(1);
        expect(await recordPorts(reading(h(25), [port(8080)]))).toBe(true);
        expect(await log.byType("scan_shizuku_ports")).toHaveLength(2);
        expect(h(25) - h(0)).toBeGreaterThan(AUDIT_REPEAT_MS);
    });

    it("stores no address, remote host nor process name", async () => {
        const sockets = [
            port(9000, { address: "192.0.2.5", exposure: "address", exposed: true, program: "notes-server" }),
            port(5353, { proto: "udp", address: "fe80::1%wlan0", exposure: "link-local", program: "mdnsd" }),
            { ...ADB, address: "198.51.100.7" },
        ];
        await recordPorts(reading(h(0), sockets, {
            apps: [{
                owner: "package", name: "com.exemple.notes", label: "Notes", uids: [10123], listening: 2, exposed: 1, unknown: 0,
                established: 1, remotes: 1, internet: 1, unnamed: 0, ports: ["tcp/9000"],
            }],
        }));
        await recordPorts(reading(h(1), [], { source: null, error: "connect 198.51.100.7 refused" }));
        const entries = await log.byType("scan_shizuku_ports");
        expect(entries).toHaveLength(2);
        const exportedAt = new Date(now);
        for (const text of [JSON.stringify(entries), exportJson(entries, exportedAt), exportText(entries, tr, "fr", exportedAt)]) {
            for (const needle of ["192.0.2.", "198.51.100.", "fe80::", "notes-server", "mdnsd", "adbd", "wlan0"]) {
                expect(text, needle).not.toContain(needle);
            }
        }
    });

    it("a cleared log does not take back an older reading", async () => {
        now = h(10);
        await log.clear();
        expect(await recordPorts(reading(h(9), [port(8080)]))).toBe(false);
        expect(await recordAudit(packages(h(9), [pkg()]))).toBe(false);
        now = h(12);
        expect(await recordPorts(reading(h(11), [port(8080)]))).toBe(true);
        expect(await recordAudit(packages(h(11.5), [pkg()]))).toBe(true);
        expect((await log.list()).map((e) => e.type)).toEqual(["scan_shizuku_audit", "scan_shizuku_ports", "log_cleared"]);
    });

    it("a log that fails to write never throws, and warns the error's name only", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        vi.spyOn(log, "add").mockRejectedValue(new TypeError("boom 192.0.2.5"));
        expect(await recordPorts(reading(h(0), [port(8080)]))).toBe(false);
        expect(await recordAudit(packages(h(0), [pkg()]))).toBe(false);
        expect(warn).toHaveBeenCalledTimes(2);
        for (const call of warn.mock.calls) expect(call.join(" ")).not.toContain("boom");
    });
});

describe("ScanJournal, Shizuku audit", () => {
    it("the audit: new hidden app or default grant is review, nothing new is info", async () => {
        expect(await recordAudit(packages(h(0), [pkg()]))).toBe(true);
        const first = await newest("scan_shizuku_audit");
        expect(first).toMatchObject({
            kind: "scan", type: "scan_shizuku_audit", severity: "info", fixCount: 0, dedupeKey: `shizuku:audit:${h(0)}`,
        });
        expect(first.detail).toEqual({
            status: "done", keys: ["com.exemple.cache:hidden"], compared: false, added: [], removed: [], apps: 1,
        });

        expect(await recordAudit(packages(h(1), [pkg({ defaultGranted: ["location"] })]))).toBe(true);
        const granted = await newest("scan_shizuku_audit");
        expect(granted.severity).toBe("review");
        expect(granted.detail).toMatchObject({ compared: true, added: ["com.exemple.cache:default:location"], removed: [] });

        // The same within a day: nothing; a day later: written, nothing new
        expect(await recordAudit(packages(h(2), [pkg({ defaultGranted: ["location"] })]))).toBe(false);
        expect(await recordAudit(packages(h(26), [pkg({ defaultGranted: ["location"] })]))).toBe(true);
        expect(await newest("scan_shizuku_audit")).toMatchObject({ severity: "info", detail: { compared: true, added: [], removed: [] } });

        // Gone is info
        expect(await recordAudit(packages(h(27), []))).toBe(true);
        expect(await newest("scan_shizuku_audit")).toMatchObject({
            severity: "info", detail: { removed: ["com.exemple.cache:default:location", "com.exemple.cache:hidden"] },
        });
    });

    it("a failed dump is logged for review, never compared, never a reference", async () => {
        await recordAudit(packages(h(0), [pkg()]));
        expect(await recordAudit(packages(h(1), [], { read: false, error: "incomplete" }))).toBe(true);
        const failed = await newest("scan_shizuku_audit");
        expect(failed.severity).toBe("review");
        expect(failed.detail).toMatchObject({ status: "failed", compared: false });
        expect(JSON.stringify(failed)).not.toContain("incomplete");
        expect(await recordAudit(packages(h(2), [pkg(), pkg({ packageName: "com.exemple.outil", hiddenByGate: false, hiddenOnPhone: true })]))).toBe(true);
        expect((await newest("scan_shizuku_audit")).detail).toMatchObject({ compared: true, added: ["com.exemple.outil:hidden_phone"] });
    });

    it("a new system package that only the gate hides is info, as it is outside the audit's review", () => {
        const sys = { system: true, source: "system" as const };
        const reference = asEntry(shellAuditEntry(packages(h(0), [pkg()]), null, null, new Date(h(0)))!, "a");
        // No newest entry: the repeat rule stays out, the comparison alone decides
        const entry = shellAuditEntry(packages(h(1), [pkg(), pkg({ packageName: "com.exemple.outil", ...sys })]),
            null, reference, new Date(h(1)))!;
        expect(entry.severity).toBe("info");
        expect(entry.detail).toMatchObject({ compared: true, keys: ["com.exemple.cache:hidden"], added: [], removed: [], apps: 2 });
        // The same package granted by default is a line of the audit: review
        const granted = shellAuditEntry(packages(h(2), [pkg(), pkg({ packageName: "com.exemple.outil", ...sys, defaultGranted: ["camera"] })]),
            null, reference, new Date(h(2)))!;
        expect(granted.severity).toBe("review");
        expect(granted.detail).toMatchObject({ added: ["com.exemple.outil:default:camera", "com.exemple.outil:hidden"] });
    });

    it("shellAuditEntry reads the repeat rule on the newest entry only", () => {
        const p = packages(h(0), [pkg()]);
        const done = shellAuditEntry(p, null, null, new Date(h(0)))!;
        const reference = asEntry(done, "a");
        const failed = asEntry(shellAuditEntry(packages(h(1), [], { read: false }), reference, reference, new Date(h(1)))!, "f");
        expect(failed.detail.status).toBe("failed");
        const again = shellAuditEntry(packages(h(2), [pkg()]), failed, reference, new Date(h(2)));
        expect(again).not.toBeNull();
        expect(again!.detail).toMatchObject({ compared: true, added: [], removed: [] });
        expect(shellAuditEntry(packages(h(2), [pkg()]), reference, reference, new Date(h(2)))).toBeNull();
    });
});

describe("Shizuku entries on the log page and in the catalog", () => {
    it("names its source, its naming mode and its counts", async () => {
        await recordPorts(reading(h(0), [port(8080)], {
            source: "proc", names: "option_off", unnamed: 2,
            apps: [{
                owner: "unknown", name: "", label: null, uids: [10123], listening: 1, exposed: 0, unknown: 0, established: 0,
                remotes: 0, internet: 0, unnamed: 2, ports: ["tcp/8080"],
            }],
        }));
        const lines = entryDetailLines(await newest("scan_shizuku_ports"), tr, "fr");
        expect(lines).toContain(t("security.log.detail.shell_source", { source: "/proc/net" }));
        expect(lines).toContain(t("security.log.detail.names_off"));
        expect(lines).toContain(t("security.log.detail.shell_apps", { apps: 1, unnamed: 2 }));
        expect(lines).toContain(t("security.log.detail.not_compared_shell"));
    });

    it("has every text in both languages, with the same parameters", () => {
        const keys = [
            "security.log.type.scan_shizuku_ports", "security.log.type.scan_shizuku_audit",
            "security.log.detail.shell_source", "security.log.detail.names_off", "security.log.detail.shell_apps",
            "security.log.detail.shell_audit_apps", "security.log.detail.not_compared_shell",
            "security.log.detail.not_compared_shell_partial", "security.log.status.partial",
        ];
        for (const k of keys) {
            expect(fr[k], `fr ${k}`).toBeTruthy();
            expect(en[k], `en ${k}`).toBeTruthy();
            expect((en[k].match(/\{\w+\}/g) ?? []).sort(), k).toEqual((fr[k].match(/\{\w+\}/g) ?? []).sort());
        }
        expect(fr["security.log.type.scan_shizuku_ports"]).toBe("Ports lus par Shizuku");
        expect(en["security.log.type.scan_shizuku_audit"]).toBe("Audit through Shizuku");
    });

    it("lists the test and describes both types in the catalog", () => {
        const walk = (ns: FeatureNode[], id: string): FeatureNode | undefined =>
            ns.map((n) => (n.id === id ? n : walk(n.children ?? [], id))).find(Boolean);
        const node = walk(FEATURE_TREE, "security.log")!;
        expect(node.tests).toContain("src/__tests__/shizukuJournal.test.ts");
        for (const lang of ["en", "fr"] as const) {
            expect(node.howItWorks?.[lang]).toContain("scan_shizuku_ports");
            expect(node.howItWorks?.[lang]).toContain("scan_shizuku_audit");
        }
    });
});
