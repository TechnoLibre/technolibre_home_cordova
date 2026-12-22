import type { AppAudit, ScanKind, ScanState, SecurityPluginInterface } from "../../plugins/securityPlugin";
import type { ShellPackages, ShellPorts, ShellSocket } from "../../plugins/shizukuPlugin";
import { countFindings } from "../../components/options/security/findings";
import { buildLanFindings } from "../../components/options/security/lan_check";
import { buildPortFindings } from "../../components/options/security/ports_check";
import { addressScope } from "../../components/options/security/server_check";
import { isGateOnlySystem } from "../../components/options/security/shell_audit_check";
import { buildShellFindings } from "../../components/options/security/shell_ports_check";
import { detailList } from "./securityLog";
import type { NewSecurityLogEntry, SecurityLogEntry, SecurityLogSeverity, Translate } from "./securityLog";
import type { SecurityLogService } from "./securityLogService";

/**
 * The scans of Options › Sécurité (phone ports, local network) and the app
 * audit as entries of the security log, each compared with the last one
 * of its kind made in the same conditions.
 *
 * A scan entry keeps addresses, ports and counts only: never a name a
 * host announced over mDNS, the network's name or its gateway, and no
 * address at all when the subnet is public (journalSubnet). A Shizuku
 * reading keeps the owner, protocol and port of each listening socket,
 * and the package names of the audit: never an address, a remote host,
 * a process name or the shell's output.
 */

/**
 * An audit read again within this delay, with the same accesses and fix
 * count, writes nothing; nor does a Shizuku reading with the same keys,
 * status and naming mode.
 */
export const AUDIT_REPEAT_MS = 24 * 60 * 60 * 1000;

/** The scans getScan keeps, one per kind. */
const SCAN_KINDS: readonly ScanKind[] = ["phone", "lan_risky", "lan_all"];

/** A dotted IPv4 address as a 32-bit unsigned number; null for anything else. */
function ipv4(text: string): number | null {
    const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
    if (!m) return null;
    const parts = m.slice(1).map(Number);
    if (parts.some((n) => n > 255)) return null;
    return parts.reduce((n, p) => n * 256 + p, 0);
}

function dotted(n: number): string {
    return [24, 16, 8, 0].map((shift) => Math.floor(n / 2 ** shift) % 256).join(".");
}

/**
 * The CIDR as given when its whole range lies in one private or
 * link-local block (10/8, 172.16/12, 192.168/16, 100.64/10, 169.254/16):
 * both its network and its broadcast address are checked, so a short
 * prefix that reaches public addresses is refused. Null otherwise, and
 * for what is not an IPv4 CIDR.
 */
export function journalSubnet(cidr: string | null): string | null {
    if (!cidr) return null;
    const m = /^([\d.]+)\/(\d{1,2})$/.exec(cidr);
    if (!m) return null;
    const address = ipv4(m[1]);
    const prefix = Number(m[2]);
    if (address === null || prefix > 32) return null;
    const size = 2 ** (32 - prefix);
    const network = Math.floor(address / size) * size;
    const first = addressScope(dotted(network));
    const last = addressScope(dotted(network + size - 1));
    if (first !== last || (first !== "private" && first !== "link_local")) return null;
    return cidr;
}

const byNatural = (a: string, b: string) => a.localeCompare(b, "en", { numeric: true });

/** The confirmed subnet of a local network scan. */
function lanCidr(s: ScanState): string | null {
    return s.cidr ?? s.lan?.cidr ?? null;
}

/**
 * What a scan found, as keys to compare: `<port>/<exposure>` per open
 * port of the phone; `<address>:<port>` per open port of a host of the
 * local network, `<address>` for a host without one; sorted. [] for a
 * local network scan whose subnet is public. Reads `address` and `ports`
 * only.
 */
export function scanKeys(s: ScanState): string[] {
    if (s.kind === "phone") return (s.phone?.ports ?? []).map((p) => `${p.port}/${p.exposure}`).sort(byNatural);
    if (journalSubnet(lanCidr(s)) === null) return [];
    return (s.lan?.hosts ?? [])
        .flatMap((h) => (h.ports.length ? h.ports.map((p) => `${h.address}:${p.port}`) : [h.address]))
        .sort(byNatural);
}

/** The powerful accesses of the audit as `<packageName>:<access>`, sorted. */
export function auditKeys(a: AppAudit): string[] {
    return a.apps.flatMap((app) => app.accesses.map((x) => `${app.packageName}:${x}`)).sort(byNatural);
}

/** The keys of `a` missing from `b`. */
function minus(a: readonly string[], b: readonly string[]): string[] {
    const other = new Set(b);
    return a.filter((k) => !other.has(k));
}

/** A phone port key (`22/network`), as opposed to a host key of the local network. */
const PHONE_KEY = /^\d+\/(phone|network)$/;

/** The port of a phone port key: `22` for `22/network`. */
function phonePort(key: string): string {
    return key.slice(0, key.indexOf("/"));
}

/**
 * The severity of a scan entry: risk when it holds a finding to fix, a
 * phone port absent from `before`, or a phone port now reachable from
 * the network; review for a scan that did not end done, or a new open
 * port of the local network, which a lease moving a host also adds; info
 * otherwise, a phone port now reachable from the phone only and a new
 * host without open port included.
 */
function scanSeverity(done: boolean, fixCount: number, added: readonly string[], before: readonly string[]): SecurityLogSeverity {
    if (fixCount > 0) return "risk";
    if (!done) return "review";
    const known = new Set(before.filter((k) => PHONE_KEY.test(k)).map(phonePort));
    if (added.some((k) => PHONE_KEY.test(k) && (k.endsWith("/network") || !known.has(phonePort(k))))) return "risk";
    if (added.some((k) => k.includes(":"))) return "review";
    return "info";
}

/** The phone scan's Wi-Fi state: its Wi-Fi part ran on one network from start to end. */
function phoneWifi(s: ScanState): boolean {
    return !!s.phone && s.phone.wifi && !s.phone.wifiLost;
}

/**
 * The entry of a scan that has ended, compared with `previous` when the
 * scan is done and `previous` is a done entry of the same type; null
 * while it runs or stops (`endedAt` null). Dated by the scan's end; its
 * dedupe key names the kind and the start, so the same scan is written
 * once whoever reports it.
 */
export function scanEntry(s: ScanState, previous: SecurityLogEntry | null, t: Translate): NewSecurityLogEntry | null {
    if (s.endedAt === null) return null;
    const type = `scan_${s.kind}`;
    const done = s.status === "done";
    const keys = scanKeys(s);
    const compared = done && previous !== null && previous.type === type && previous.detail.status === "done";
    const before = compared && previous ? detailList(previous, "keys") : [];
    const added = compared ? minus(keys, before) : [];
    const removed = compared ? minus(before, keys) : [];
    const phone = s.kind === "phone";
    const subnet = phone ? null : journalSubnet(lanCidr(s));
    const subnetPublic = !phone && subnet === null;
    const fixCount = countFindings(phone ? buildPortFindings(s, t) : buildLanFindings(s, t)).fix;
    const detail: Record<string, unknown> = {
        status: s.status, failure: s.failure, startedAt: s.startedAt, endedAt: s.endedAt,
        keys, compared, added, removed, subnetPublic,
    };
    if (phone) {
        detail.wifi = phoneWifi(s);
    } else {
        const hosts = s.lan?.hosts ?? [];
        detail.hosts = hosts.length;
        detail.open = subnetPublic ? 0 : hosts.reduce((n, h) => n + h.ports.length, 0);
    }
    return {
        kind: "scan",
        type,
        severity: scanSeverity(done, fixCount, added, before),
        at: new Date(s.endedAt).toISOString(),
        dedupeKey: `scan:${s.kind}:${s.startedAt}`,
        subnet,
        fixCount,
        detail,
    };
}

/**
 * The entry of an audit read at `now`, compared with `previous` (the
 * newest audit entry) when both saw the apps with the same visibility.
 * Null when `previous` is younger than AUDIT_REPEAT_MS and has the same
 * keys and fix count: a page read at each return to the app writes once
 * a day unless something changed.
 */
export function auditEntry(a: AppAudit, fixCount: number, previous: SecurityLogEntry | null, now: Date): NewSecurityLogEntry | null {
    const keys = auditKeys(a);
    const before = previous ? detailList(previous, "keys") : [];
    if (
        previous
        && now.getTime() - Date.parse(previous.at) < AUDIT_REPEAT_MS
        && previous.fixCount === fixCount
        && before.join("\n") === keys.join("\n")
    ) {
        return null;
    }
    const compared = previous !== null && previous.detail.visibility === a.visibility;
    const added = compared ? minus(keys, before) : [];
    const removed = compared ? minus(before, keys) : [];
    const severity: SecurityLogSeverity = fixCount > 0 ? "risk" : added.length ? "review" : "info";
    return {
        kind: "scan",
        type: "scan_audit",
        severity,
        at: now.toISOString(),
        dedupeKey: null,
        fixCount,
        detail: { visibility: a.visibility, apps: a.apps.length, keys, compared, added, removed },
    };
}

/** App ids per Android user: a uid is `user * PER_USER_RANGE + appId`. */
const PER_USER_RANGE = 100_000;

/**
 * Who holds a socket, in a log key: the package name(s) for a package;
 * `system:<name>` for a system uid, `system:<app id>` when it is unnamed;
 * `uid:<uid>` for any other owner, `uid:?` without uid.
 */
export function shellOwnerKey(s: ShellSocket): string {
    if (s.owner === "package" && s.name) return s.name;
    if (s.owner === "system") return `system:${s.name || (s.uid === null ? "?" : String(s.uid % PER_USER_RANGE))}`;
    return s.uid === null ? "uid:?" : `uid:${s.uid}`;
}

/** Where a socket is reachable from, in a log key: `unknown` when its exposure is, never `phone`. */
function shellReach(s: ShellSocket): "network" | "phone" | "unknown" {
    if (s.exposed === null) return "unknown";
    return s.exposed ? "network" : "phone";
}

/**
 * The listening sockets of a Shizuku reading as keys to compare:
 * `<owner>|<proto>/<port>/<network|phone|unknown>` (shellOwnerKey;
 * `network` when another machine reaches it, `unknown` when its exposure
 * is unknown), each once, sorted. The address the socket listens on is
 * not part of it: the same port on IPv4 and IPv6 is one key.
 */
export function shellPortKeys(r: ShellPorts): string[] {
    const keys = new Set(r.sockets.map((s) => `${shellOwnerKey(s)}|${s.proto}/${s.portText}/${shellReach(s)}`));
    return [...keys].sort(byNatural);
}

/**
 * What the shell sees that the audit cannot, as keys to compare:
 * `<package>:hidden` (hidden by the package visibility gate),
 * `<package>:hidden_phone` (hidden on the phone) and
 * `<package>:default:<group>` per group granted by default; sorted. A
 * system package that only the gate hides (isGateOnlySystem) gives no
 * key: the audit leaves it out of the score and of « To review », so a
 * system update that changes those packages writes no review.
 */
export function shellAuditKeys(p: ShellPackages): string[] {
    const keys = new Set(p.apps.filter((a) => !isGateOnlySystem(a)).flatMap((a) => [
        ...(a.hiddenByGate ? [`${a.packageName}:hidden`] : []),
        ...(a.hiddenOnPhone ? [`${a.packageName}:hidden_phone`] : []),
        ...a.defaultGranted.map((g) => `${a.packageName}:default:${g}`),
    ]));
    return [...keys].sort(byNatural);
}

/**
 * True when `newest`, the newest entry of the type whatever its status,
 * is younger than AUDIT_REPEAT_MS at `now` and holds the same keys,
 * status and, when `names` is given, the same naming mode: a page read
 * at each return to the app writes once a day unless something changed.
 */
function repeats(newest: SecurityLogEntry | null, keys: readonly string[], status: string, names: string | null, now: Date): boolean {
    return newest !== null
        && now.getTime() - Date.parse(newest.at) < AUDIT_REPEAT_MS
        && newest.detail.status === status
        && (names === null || newest.detail.names === names)
        && detailList(newest, "keys").join("\n") === keys.join("\n");
}

/** The dedupe key of a Shizuku reading: one entry per reading, whoever reports it. */
function shellDedupeKey(what: "ports" | "audit", readAt: number): string {
    return `shizuku:${what}:${readAt}`;
}

/** `done` for a complete reading, `partial` when truncated or a file of /proc/net went unread, `failed` without source. */
function shellPortsStatus(r: ShellPorts): "done" | "partial" | "failed" {
    if (r.source === null) return "failed";
    return r.truncated || r.incomplete ? "partial" : "done";
}

/**
 * The entry of a Shizuku reading of the ports, dated by the reading.
 * Null under the repeat rule, read on `newest`. Compared with
 * `reference`, the earlier done entry of the same naming mode the caller
 * found, when this reading is done too: a partial or failed reading is
 * written but compares with nothing, and the caller never takes it as a
 * reference. Risk when a finding is to fix or a key open to the network,
 * or of unknown exposure, is new; review when any key is new or the
 * reading is not done; info otherwise.
 */
export function shellPortsEntry(
    r: ShellPorts,
    newest: SecurityLogEntry | null,
    reference: SecurityLogEntry | null,
    now: Date,
    t: Translate,
): NewSecurityLogEntry | null {
    const status = shellPortsStatus(r);
    const keys = shellPortKeys(r);
    if (repeats(newest, keys, status, r.names, now)) return null;
    const compared = status === "done" && reference !== null;
    const before = compared && reference ? detailList(reference, "keys") : [];
    const added = compared ? minus(keys, before) : [];
    const removed = compared ? minus(before, keys) : [];
    const fixCount = countFindings(buildShellFindings(r, t)).fix;
    const severity: SecurityLogSeverity = fixCount > 0 || added.some((k) => k.endsWith("/network") || k.endsWith("/unknown"))
        ? "risk"
        : added.length || status !== "done" ? "review" : "info";
    return {
        kind: "scan",
        type: "scan_shizuku_ports",
        severity,
        at: new Date(r.readAt).toISOString(),
        dedupeKey: shellDedupeKey("ports", r.readAt),
        fixCount,
        detail: {
            status, source: r.source, names: r.names, keys, compared, added, removed,
            apps: r.apps.length, unnamed: r.unnamed,
        },
    };
}

/**
 * The entry of a Shizuku reading of the packages, dated by the reading:
 * the repeat rule on `newest` and the comparison with `reference` as
 * shellPortsEntry. Done when the dump came whole, failed otherwise;
 * review when a key is new or the dump failed, info otherwise. It counts
 * nothing to fix.
 */
export function shellAuditEntry(
    p: ShellPackages,
    newest: SecurityLogEntry | null,
    reference: SecurityLogEntry | null,
    now: Date,
): NewSecurityLogEntry | null {
    const status = p.read ? "done" : "failed";
    const keys = shellAuditKeys(p);
    if (repeats(newest, keys, status, null, now)) return null;
    const compared = status === "done" && reference !== null;
    const before = compared && reference ? detailList(reference, "keys") : [];
    const added = compared ? minus(keys, before) : [];
    const removed = compared ? minus(before, keys) : [];
    return {
        kind: "scan",
        type: "scan_shizuku_audit",
        severity: added.length || status !== "done" ? "review" : "info",
        at: new Date(p.readAt).toISOString(),
        dedupeKey: shellDedupeKey("audit", p.readAt),
        fixCount: 0,
        detail: { status, keys, compared, added, removed, apps: p.apps.length },
    };
}

/** The error's name for the console: never its message, which may quote what failed. */
function errorName(e: unknown): string {
    return e instanceof Error ? e.name : typeof e;
}

/**
 * Writes the scans, the audits and the Shizuku readings into the log;
 * the pages of the Shizuku readings call recordShellPorts and
 * recordShellAudit once a reading resolves. A scan comes from the
 * `scanProgress` event (watch) and from getScan at boot and at each return
 * to the app (reconcile), so a scan that ended while the app was closed
 * is written too; its dedupe key writes it once. Calls run one at a time,
 * so the previous entry a scan is compared with is always written.
 *
 * Nothing here throws: a failure is warned with the error's name only.
 */
export class ScanJournal {
    private chain: Promise<unknown> = Promise.resolve();

    constructor(
        private readonly log: SecurityLogService,
        private readonly plugin: Pick<SecurityPluginInterface, "getScan" | "addListener">,
        private readonly t: Translate,
    ) {}

    private serial<T>(fn: () => Promise<T>): Promise<T> {
        const run = this.chain.then(fn, fn);
        this.chain = run.catch(() => undefined);
        return run;
    }

    /**
     * Writes the entry of a scan that has ended; resolves whether one was
     * written. A scan that ended before the newest « Vider le journal »
     * is skipped, so the plugin's last scans do not come back after a
     * clear. The entry is compared with the newest earlier done entry of
     * the same type: on the same subnet for the local network, at the same
     * Wi-Fi state for the phone.
     */
    record(s: ScanState): Promise<boolean> {
        return this.serial(async () => {
            try {
                if (s.endedAt === null) return false;
                const [cleared] = await this.log.byType("log_cleared");
                if (cleared && s.endedAt < Date.parse(cleared.at)) return false;
                const dedupeKey = `scan:${s.kind}:${s.startedAt}`;
                const endedAt = new Date(s.endedAt).toISOString();
                const subnet = s.kind === "phone" ? null : journalSubnet(lanCidr(s));
                const previous = (await this.log.byType(`scan_${s.kind}`)).find((e) =>
                    e.dedupeKey !== dedupeKey
                    && e.at < endedAt
                    && e.detail.status === "done"
                    && (s.kind === "phone" ? e.detail.wifi === phoneWifi(s) : subnet !== null && e.subnet === subnet)) ?? null;
                const entry = scanEntry(s, previous, this.t);
                return entry !== null && (await this.log.add(entry)) !== null;
            } catch (e) {
                console.warn("[security] scan not logged:", errorName(e));
                return false;
            }
        });
    }

    /** Reads the last scan of each kind from the plugin and records those that ended. */
    async reconcile(): Promise<void> {
        for (const kind of SCAN_KINDS) {
            try {
                const { scan } = await this.plugin.getScan({ kind });
                if (scan) await this.record(scan);
            } catch (e) {
                console.warn("[security] scan not read for the log:", errorName(e));
            }
        }
    }

    /** Records each scan the `scanProgress` event reports ended; resolves the listener's remover. */
    async watch(): Promise<() => void> {
        try {
            const handle = await this.plugin.addListener("scanProgress", (s) => {
                if (s.endedAt !== null) void this.record(s);
            });
            return () => {
                handle.remove().catch((e: unknown) => console.warn("[security] scan listener not removed:", errorName(e)));
            };
        } catch (e) {
            console.warn("[security] scans not followed for the log:", errorName(e));
            return () => undefined;
        }
    }

    /** True when a reading made at `readAt` is older than the newest « Vider le journal ». */
    private async beforeClear(readAt: number): Promise<boolean> {
        const [cleared] = await this.log.byType("log_cleared");
        return !!cleared && readAt < Date.parse(cleared.at);
    }

    /**
     * Reads the entries of `scan_shizuku_<what>` once and writes the
     * entry `build` makes from the newest one (repeat rule) and the
     * reference: the newest earlier done entry of another dedupe key that
     * `same` accepts. A reading older than the newest clear is skipped.
     */
    private recordShell(
        what: "ports" | "audit",
        readAt: number,
        same: (e: SecurityLogEntry) => boolean,
        build: (newest: SecurityLogEntry | null, reference: SecurityLogEntry | null) => NewSecurityLogEntry | null,
    ): Promise<boolean> {
        return this.serial(async () => {
            try {
                if (await this.beforeClear(readAt)) return false;
                const at = new Date(readAt).toISOString();
                const dedupeKey = shellDedupeKey(what, readAt);
                const list = await this.log.byType(`scan_shizuku_${what}`);
                const reference = list.find((e) =>
                    e.detail.status === "done" && e.dedupeKey !== dedupeKey && e.at < at && same(e)) ?? null;
                const entry = build(list[0] ?? null, reference);
                return entry !== null && (await this.log.add(entry)) !== null;
            } catch (e) {
                console.warn(`[security] Shizuku ${what} not logged:`, errorName(e));
                return false;
            }
        });
    }

    /**
     * Writes the entry of a Shizuku reading of the ports (see
     * shellPortsEntry), compared with the last done one of the same
     * naming mode; resolves whether one was written.
     */
    recordShellPorts(r: ShellPorts, now: Date = new Date()): Promise<boolean> {
        return this.recordShell("ports", r.readAt, (e) => e.detail.names === r.names,
            (newest, reference) => shellPortsEntry(r, newest, reference, now, this.t));
    }

    /**
     * Writes the entry of a Shizuku reading of the packages (see
     * shellAuditEntry), compared with the last done one; resolves
     * whether one was written.
     */
    recordShellAudit(p: ShellPackages, now: Date = new Date()): Promise<boolean> {
        return this.recordShell("audit", p.readAt, () => true,
            (newest, reference) => shellAuditEntry(p, newest, reference, now));
    }

    /** Writes the entry of an audit read at `now` (see auditEntry); resolves whether one was written. */
    recordAudit(a: AppAudit, fixCount: number, now: Date = new Date()): Promise<boolean> {
        return this.serial(async () => {
            try {
                const [previous] = await this.log.byType("scan_audit");
                const entry = auditEntry(a, fixCount, previous ?? null, now);
                return entry !== null && (await this.log.add(entry)) !== null;
            } catch (e) {
                console.warn("[security] audit not logged:", errorName(e));
                return false;
            }
        });
    }
}
