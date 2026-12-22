import type { ShellPackage, ShellPackages } from "../../../plugins/shizukuPlugin";
import { SHELL_SECTION, SYSTEM_SECTION, groupLabels } from "./audit_check";
import { PERMISSIONS_OPTIONS_ROUTE } from "./device_check";
import type { Finding } from "./findings";
import type { Translate } from "./ports_check";
import type { ShizukuView } from "./shizuku_check";

/**
 * The findings of the app audit's section « Vu par Shizuku »: what the
 * package visibility gate hides from the audit, read by the shell
 * (ShizukuPlugin.readPackages), and the permissions the system granted by
 * default. Every app listed is « To review »: nothing here meets a risk
 * rule of its own. An app the audit already lists gets no line here: its
 * default grants join its own line (withShellFindings), so that no app is
 * shown or counted twice.
 */

/**
 * The state of Shizuku as the page read it, and its reading: the
 * packages, `failed` when readPackages rejected, `option_off` when it
 * refused for « See every installed app » off, null when not read.
 */
export type ShellAuditInput = { state: ShizukuView; read: ShellPackages | "failed" | "option_off" | null };

/** The finding id of an app: `<prefix>_<packageName with dots as _>`. */
function appId(prefix: string, p: ShellPackage): string {
    return `${prefix}_${p.packageName.replace(/\./g, "_")}`;
}

/**
 * The text of an app's line, by priority: hidden on the phone (Android
 * then lists it to no app, whatever the gate), hidden by the gate,
 * granted by default.
 */
function appKey(p: ShellPackage, system: boolean): string {
    if (p.hiddenOnPhone) return "security.audit.shell.hidden_phone";
    if (p.hiddenByGate && !system) return "security.audit.shell.hidden_gate";
    return "security.audit.shell.default";
}

/**
 * The labels of an app's default grants; « — » when none, or « not read »
 * for an app with a shared user id, whose permissions the dump does not
 * detail.
 */
function defaultLabels(p: ShellPackage, t: Translate): string {
    if (p.defaultGranted.length) return groupLabels(p.defaultGranted, t);
    return p.sharedUser ? t("security.audit.shell.groups_shared") : "—";
}

function appFinding(prefix: string, p: ShellPackage, t: Translate): Finding {
    return {
        id: appId(prefix, p),
        status: "review",
        textKey: appKey(p, prefix !== SHELL_SECTION),
        textParams: {
            app: p.label ?? p.packageName,
            groups: defaultLabels(p, t),
            source: t(`security.audit.shell.source.${p.source}`),
        },
        fix: { screen: "app_details", packageName: p.packageName },
    };
}

function byApp(fs: Finding[]): Finding[] {
    return fs.sort((a, b) => String(a.textParams?.app).localeCompare(String(b.textParams?.app)));
}

/** True when the reading is a complete one of a granted Shizuku: only then does it list apps. */
function complete(i: ShellAuditInput): i is { state: ShizukuView; read: ShellPackages } {
    return i.state?.status === "granted" && typeof i.read === "object" && i.read !== null && i.read.read;
}

/**
 * The findings of the section, in display order:
 *
 * - none at all in a build without Shizuku (`removed`): the version
 *   cannot read it, so it stays outside the score and the section shows
 *   the Shizuku card's removed line;
 * - `shell_unavailable` (unknown) when the state is unreadable or another
 *   than `granted`;
 * - `shell_option_off` (unknown) when « See every installed app » is off,
 *   with a link to it;
 * - `shell_unread` (unknown) when the reading failed or is not whole;
 * - else `shell_shizuku` (to review: Shizuku lends the shell's rights
 *   while it runs), then one `shell_<package>` per app that is not a
 *   system app, by name. A system app hidden on the phone or granted by
 *   default is a `system_shell_<package>` line of the system fold; one
 *   hidden by the gate only gives no finding, as the gate hides many
 *   system packages by design: gateOnlySystem names those for the
 *   section's folded line, outside the score. `shell_none` (OK) when
 *   neither an app's line nor a fold line comes.
 *
 * The apps of `carried`, by package name, give no line: their default
 * grants are on a line of the audit already (withShellFindings).
 */
export function buildShellAuditFindings(
    i: ShellAuditInput,
    t: Translate,
    carried: ReadonlySet<string> = new Set(),
): Finding[] {
    if (i.state?.status === "removed") return [];
    if (i.state === null || i.state.status !== "granted") {
        return [{ id: "shell_unavailable", status: "unknown", textKey: "security.audit.shell.unavailable" }];
    }
    if (i.read === "option_off") {
        return [{
            id: "shell_option_off",
            status: "unknown",
            textKey: "security.audit.shell.option_off",
            link: { url: PERMISSIONS_OPTIONS_ROUTE, labelKey: "security.audit.visibility.open" },
        }];
    }
    if (!complete(i)) return [{ id: "shell_unread", status: "unknown", textKey: "security.audit.shell.unread" }];
    const apps = i.read.apps.filter((p) => !carried.has(p.packageName));
    const cards = byApp(apps.filter((p) => !p.system).map((p) => appFinding(SHELL_SECTION, p, t)));
    const fold = byApp(apps
        .filter((p) => p.system && (p.hiddenOnPhone || p.defaultGranted.length > 0))
        .map((p) => appFinding(`${SYSTEM_SECTION}_${SHELL_SECTION}`, p, t)));
    const out: Finding[] = [
        { id: "shell_shizuku", status: "review", textKey: "security.audit.shell.shizuku" },
        ...cards,
        ...fold,
    ];
    if (!cards.length && !fold.length) out.push({ id: "shell_none", status: "ok", textKey: "security.audit.shell.none" });
    return out;
}

/**
 * True for a system app that the gate hides and that nothing else flags:
 * not hidden on the phone, nothing granted by default that the dump
 * details. Such a package gives no finding (buildShellAuditFindings) and
 * no key of the security log (shellAuditKeys).
 */
export function isGateOnlySystem(p: ShellPackage): boolean {
    return p.system && p.hiddenByGate && !p.hiddenOnPhone && !p.defaultGranted.length;
}

/** A package of the section's folded line; `sharedUser` when the dump leaves its permissions unread. */
export type GateOnlyPackage = { packageName: string; sharedUser: boolean };

/**
 * The packages of isGateOnlySystem, sorted by name, for the section's
 * folded line, outside the score. A package with a shared user id stays
 * in the line with `sharedUser` true: the dump does not detail its
 * permissions, so the line marks them unread rather than none. Empty
 * without a complete reading of a granted Shizuku.
 */
export function gateOnlySystem(i: ShellAuditInput): GateOnlyPackage[] {
    if (!complete(i)) return [];
    return i.read.apps
        .filter(isGateOnlySystem)
        .map((p) => ({ packageName: p.packageName, sharedUser: p.sharedUser }))
        .sort((a, b) => (a.packageName < b.packageName ? -1 : a.packageName > b.packageName ? 1 : 0));
}

/**
 * The findings of the audit page: `audit` (audit_check.ts, its sections
 * then its system fold), then the lines of « Vu par Shizuku ». An app the
 * gate shows and the phone does not hide is a line of the audit already,
 * and Shizuku only adds its default grants: they join its
 * `permissions_<package>` line, else its `system_<package>` line, as
 * `security.audit.shell.with_default` around that line's own text, and
 * the app gets no line of its own. Without such a line in the audit, the
 * app keeps its Shizuku line.
 */
export function withShellFindings(audit: readonly Finding[], i: ShellAuditInput, t: Translate): Finding[] {
    const listed = new Set(audit.map((f) => f.id));
    const carriers = new Map<string, ShellPackage>();
    if (complete(i)) {
        for (const p of i.read.apps) {
            if (p.hiddenByGate || p.hiddenOnPhone || !p.defaultGranted.length) continue;
            const id = [appId("permissions", p), appId(SYSTEM_SECTION, p)].find((c) => listed.has(c));
            if (id) carriers.set(id, p);
        }
    }
    const merged = audit.map((f): Finding => {
        const p = carriers.get(f.id);
        if (!p) return f;
        return {
            ...f,
            textKey: "security.audit.shell.with_default",
            textParams: { ...f.textParams, text: t(f.textKey, f.textParams), defaults: groupLabels(p.defaultGranted, t) },
        };
    });
    const carried = new Set([...carriers.values()].map((p) => p.packageName));
    return [...merged, ...buildShellAuditFindings(i, t, carried)];
}

/** The title of a line: its app's name, else the kind of the line. */
export function shellAuditTitle(f: Finding, t: Translate): string {
    const app = f.textParams?.app;
    if (app !== undefined) return String(app);
    return t(`security.audit.shell.heading.${f.id.slice(`${SHELL_SECTION}_`.length)}`);
}
