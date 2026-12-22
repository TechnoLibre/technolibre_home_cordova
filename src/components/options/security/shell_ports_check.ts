import type { AppSockets, OwnerKind, ShellPorts, ShellSocket } from "../../../plugins/shizukuPlugin";
import { PERMISSIONS_OPTIONS_ROUTE } from "./device_check";
import type { Finding } from "./findings";
import type { Translate } from "./ports_check";

/** What names an owner: its kind and name, its label, and its uid or uids. */
interface Owner {
    owner: OwnerKind;
    name: string;
    label: string | null;
    uid?: number | null;
    uids?: number[];
}

/**
 * The name of an owner as the page shows it: a package by its label, else
 * its package names; a system service by its name, else its uid; an
 * uninstalled app, tethering, or an unknown uid.
 */
export function ownerLabel(o: Owner, t: Translate): string {
    const uids = o.uids ?? (o.uid === undefined || o.uid === null ? [] : [o.uid]);
    const uid = uids.join(", ");
    switch (o.owner) {
        case "package":
            return o.label ?? o.name;
        case "system":
            return o.name
                ? t("security.ports.shell.owner.system", { name: o.name })
                : t("security.ports.shell.owner.system_unnamed", { uid: uid || "?" });
        case "removed":
            return t("security.ports.shell.owner.removed");
        case "tethering":
            return t("security.ports.shell.owner.tethering");
        case "unknown":
            return uid ? t("security.ports.shell.owner.unknown", { uid }) : t("security.ports.shell.owner.unknown_none");
    }
}

/** The name of the tool that gave a reading, as the phone's shell names it. */
const SOURCE_LABELS: Record<NonNullable<ShellPorts["source"]>, string> = {
    ss: "ss",
    netstat: "netstat",
    proc: "/proc/net",
};

/** The tool behind a reading, or null without source. */
export function sourceLabel(source: ShellPorts["source"]): string | null {
    return source === null ? null : SOURCE_LABELS[source];
}

/** `{count} connection(s) to {hosts} host(s), {internet} of them on the internet`, each count with its own plural. */
export function connectionLine(a: AppSockets, t: Translate): string {
    return t("security.ports.shell.connections.line", {
        connections: t(`security.ports.shell.connections.count_${a.established === 1 ? "one" : "other"}`, { count: a.established }),
        hosts: t(`security.ports.shell.connections.hosts_${a.remotes === 1 ? "one" : "other"}`, { count: a.remotes }),
        internet: a.internet,
    });
}

function socketFinding(s: ShellSocket, i: number, t: Translate): Finding {
    const textParams: Record<string, string | number> = {
        app: ownerLabel(s, t),
        proto: s.proto.toUpperCase(),
        port: s.portText,
        // A wildcard address (`*`, `0.0.0.0`, `::`) reads as every address of the phone
        address: s.exposure === "all" ? t("security.ports.shell.address_all") : s.address,
    };
    if (s.rule) textParams.rule = t(`security.scan.rule.${s.rule}`);
    const reach = s.exposed === null ? "unknown" : s.exposed ? "exposed" : "local";
    return {
        id: `shell_${i}`,
        status: s.rule ? "fix" : s.exposed === null ? "unknown" : "review",
        textKey: `security.ports.shell.socket.${reach}${s.rule ? "_risk" : ""}`,
        textParams,
    };
}

/**
 * The findings of a Shizuku reading of the ports, in display order:
 *
 * - `shell_failed` (unknown) when no source answered, and nothing else;
 * - `shell_truncated` (unknown) when the output went over the cap;
 * - `shell_incomplete` (unknown) when a file of /proc/net was neither
 *   read nor absent;
 * - `shell_names` (unknown) when the apps stay unnamed: the option off,
 *   with a link to it, or the package list unread;
 * - one `shell_<i>` per listening socket, in the order native sends them
 *   (exposed first), to fix when a risk rule applies (native reads a
 *   socket of unknown exposure as exposed for its rule), unknown for a
 *   socket of unknown exposure without a rule, to review otherwise;
 * - `shell_unnamed` (unknown) for the sockets of a state the phone does
 *   not name;
 * - `shell_none` (OK) when a complete reading finds no listening socket.
 *
 * A reading without source, truncated, incomplete, or with unnamed
 * sockets never gives `shell_none`: a partial reading never says that no
 * app listens. A socket of unknown exposure never reads as local.
 */
export function buildShellFindings(r: ShellPorts, t: Translate): Finding[] {
    const out: Finding[] = [];
    if (r.source === null) {
        out.push({
            id: "shell_failed", status: "unknown", textKey: "security.ports.shell.failed",
            textParams: { error: r.error || "?" },
        });
        return out;
    }
    if (r.truncated) out.push({ id: "shell_truncated", status: "unknown", textKey: "security.ports.shell.truncated" });
    if (r.incomplete) out.push({ id: "shell_incomplete", status: "unknown", textKey: "security.ports.shell.incomplete" });
    if (r.names !== "read") {
        out.push({
            id: "shell_names",
            status: "unknown",
            textKey: `security.ports.shell.names.${r.names}`,
            ...(r.names === "option_off"
                ? { link: { url: PERMISSIONS_OPTIONS_ROUTE, labelKey: "security.audit.visibility.open" } }
                : {}),
        });
    }
    r.sockets.forEach((s, i) => out.push(socketFinding(s, i, t)));
    if (r.unnamed > 0) {
        out.push({
            id: "shell_unnamed",
            status: "unknown",
            textKey: `security.ports.shell.unnamed_${r.unnamed === 1 ? "one" : "other"}`,
            textParams: { count: r.unnamed },
        });
    }
    if (!r.truncated && !r.incomplete && r.unnamed === 0 && r.sockets.length === 0) {
        out.push({ id: "shell_none", status: "ok", textKey: "security.ports.shell.none" });
    }
    return out;
}

/** A socket's card title, the app that holds it; every other line's title from its id. */
export function shellTitle(f: Finding, t: Translate): string {
    if (/^shell_\d+$/.test(f.id) && f.textParams) return String(f.textParams.app);
    return t(`security.ports.heading.${f.id}`);
}

/** The owners with an established connection, the most connections first. */
export function connectionRows(r: ShellPorts): AppSockets[] {
    return r.apps.filter((a) => a.established > 0).sort((a, b) => b.established - a.established);
}
