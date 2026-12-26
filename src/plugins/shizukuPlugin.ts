import { registerPlugin } from "@capacitor/core";
import type { PluginListenerHandle } from "@capacitor/core";

import type { AuditSource, ScanRule } from "./securityPlugin";

/**
 * Bridge to the native ShizukuPlugin: the state of Shizuku, a free app
 * that lends other apps the rights of the adb shell, and the request of
 * its permission. Native runs only a fixed list of read commands through
 * it; a -PnoShizuku build leaves the library out and reads `removed`.
 *
 * getShizuku reads the state, waiting a moment for Shizuku's binder when
 * the Shizuku app is installed. requestShizuku answers the state at once
 * when it is `granted`; otherwise it opens Shizuku's permission dialog and
 * answers the state read after the user's answer, after Shizuku stops, or
 * after a minute without answer. It rejects `removed`, `not_running` or
 * `unsupported`. openShizuku starts the Shizuku app; it rejects
 * `not_installed` or `open_failed`. Each change Shizuku reports (started,
 * stopped, an answer to the dialog) comes as the event `shizukuState`.
 *
 * readPorts reads, through the shell service Shizuku runs, which app or
 * system service listens on each open port and each app's connections;
 * it rejects with the status when Shizuku is not `granted`, and
 * `bind_failed` or `read_failed` when the shell service does not answer.
 * With « See every installed app » off, native reads no package list and
 * names no app.
 *
 * readTop reads the memory and processor of every app and system process,
 * the first TOP_N of each list; it rejects as readPorts. With « See every
 * installed app » off, the apps the package visibility gate hides merge
 * into one rank named "".
 *
 * readPackages reads what the package visibility gate hides from the app
 * audit: the packages of this app's Android user that the gate hides,
 * that are hidden on the phone, or that hold a sensitive permission
 * granted by default. It rejects `option_off` when « See every installed
 * app » is off, before Shizuku is called, then as readPorts.
 */

/**
 * `removed` (a -PnoShizuku build), `not_installed`, `not_running` (installed,
 * its service not started), `unsupported` (older than Shizuku 11),
 * `not_granted`, `denied` (Shizuku refuses this app without asking again)
 * or `granted`.
 */
export type ShizukuStatus = "removed" | "not_installed" | "not_running" | "unsupported" | "not_granted" | "denied" | "granted";

export interface ShizukuState {
    /** False in a -PnoShizuku build. */
    inBuild: boolean;
    status: ShizukuStatus;
    /** The uid Shizuku runs as when granted: 2000 started through debugging, 0 as root; else null. */
    uid: number | null;
    /** The version of Shizuku's server when granted, else null. */
    version: number | null;
}

/**
 * Who holds a socket: a package (`name` lists the packages of a shared
 * uid, joined by ", "), a system uid (`name` from ps or the AOSP table, ""
 * when unnamed), an uninstalled app, tethering, or an unknown uid.
 */
export type OwnerKind = "package" | "system" | "removed" | "tethering" | "unknown";

/** Where a listening socket listens: every address, the loopback, a link-local address, another address. */
export type SocketExposure = "all" | "loopback" | "link-local" | "address";

/** `read`: apps are named; `option_off`: « See every installed app » is off; `unread`: the package list did not read. */
export type ShellNames = "read" | "option_off" | "unread";

/** One listening socket of the phone. */
export interface ShellSocket {
    proto: "tcp" | "udp";
    address: string;
    /** -1 when `portText` is not a number. */
    port: number;
    portText: string;
    state: string;
    uid: number | null;
    owner: OwnerKind;
    name: string;
    /** The label Android shows for a single visible package, else null. */
    label: string | null;
    /** The process name ss or netstat give, "" when none or hidden by the option. */
    program: string;
    exposure: SocketExposure;
    /**
     * Another machine reaches it: every address, a precise one, or a
     * link-local one on a shared link. Null when its exposure is unknown: a
     * link-local address on an interface the reading did not identify, or
     * with the interfaces unread; never read as local.
     */
    exposed: boolean | null;
    /** TCP only: the risk rule of the port, as the phone scan gives it. */
    rule: ScanRule | null;
    service: string | null;
}

/** The sockets of one owner. */
export interface AppSockets {
    owner: OwnerKind;
    name: string;
    label: string | null;
    uids: number[];
    listening: number;
    exposed: number;
    /** Its listening sockets of unknown exposure (`exposed` null). */
    unknown: number;
    established: number;
    /** Distinct remote hosts of its established connections. */
    remotes: number;
    /** How many of those hosts are on the internet. */
    internet: number;
    /** Its sockets in a state the phone does not name. */
    unnamed: number;
    /** `<proto>/<port>` of its listening sockets. */
    ports: string[];
}

/** A reading of the phone's ports through Shizuku. */
export interface ShellPorts {
    /** The source that gave the list; null when none answered. */
    source: "ss" | "netstat" | "proc" | null;
    /** The last output of a reading without source, else null. */
    error: string | null;
    names: ShellNames;
    /** The listening sockets, exposed first, then of unknown exposure, then by port. */
    sockets: ShellSocket[];
    /** One row per owner, the most exposed first. */
    apps: AppSockets[];
    /** Sockets in a state the phone does not name. */
    unnamed: number;
    /** The source's output went over the output cap: the list may be incomplete. */
    truncated: boolean;
    /** /proc/net served, but one of its files was neither read nor absent: the list is partial. */
    incomplete: boolean;
    readAt: number;
}

/** One line of a Shizuku ranking: a package or a native process, its value summed over its processes. */
export interface ShellRank {
    /** The package, or the native process; "" for the apps « See every installed app » off hides. */
    name: string;
    /** The label Android shows for a visible package, else null. */
    label: string | null;
    /** kB for the memory, percent of one core for the processor. */
    value: number;
    processes: number;
}

/** A reading of the memory and processor of every app and system process through Shizuku. */
export interface ShellTop {
    /** `top`, `cpuinfo` (top refused its options), or null when neither gave a process. */
    cpuSource: "top" | "cpuinfo" | null;
    /** The whole phone in percent, 100 per core, when top gives it; else null. */
    cpuCapacity: number | null;
    cpu: ShellRank[];
    /** The meminfo section read, PSS before RSS; null when none read. */
    ramKind: "PSS" | "RSS" | null;
    ram: ShellRank[];
    totalRamKb: number | null;
    usedRamKb: number | null;
    /** Every process read, beyond the ranking. */
    ramSumKb: number;
    /** The last output of a command that gave nothing, else null. */
    error: string | null;
    /** `option_off`: « See every installed app » is off, the hidden apps are merged nameless. */
    names: "read" | "option_off";
    readAt: number;
}

/** One package the shell sees and the audit lists: hidden by the gate, hidden on the phone, or granted by default. */
export interface ShellPackage {
    packageName: string;
    /** The label Android shows when the gate shows the package, else null. */
    label: string | null;
    /** The Android uid of the package for this app's user; -1 when the dump gives no app id. */
    uid: number;
    system: boolean;
    /** As the audit reads it, from the installer the shell sees: never `hidden`. */
    source: AuditSource;
    installer: string | null;
    /** The package visibility gate hides it from the app, and the phone does not. */
    hiddenByGate: boolean;
    /** Hidden on the phone itself, by pm hide or an administrator; never hidden by the gate then. */
    hiddenOnPhone: boolean;
    /** It shares its user id with other packages: the dump does not detail its permissions. */
    sharedUser: boolean;
    /** The groups of its sensitive permissions the system granted by default, in the audit's order. */
    defaultGranted: string[];
}

/** A reading of the packages through Shizuku. */
export interface ShellPackages {
    /** False when the dump did not come whole: no list is then complete. */
    read: boolean;
    /** Why the dump did not read, else null. */
    error: string | null;
    /** The packages the audit lists, by name. */
    apps: ShellPackage[];
    readAt: number;
}

export interface ShizukuPluginInterface {
    getShizuku(): Promise<ShizukuState>;
    requestShizuku(): Promise<ShizukuState>;
    openShizuku(): Promise<void>;
    readPorts(): Promise<ShellPorts>;
    readTop(): Promise<ShellTop>;
    readPackages(): Promise<ShellPackages>;
    addListener(event: "shizukuState", fn: (s: ShizukuState) => void): Promise<PluginListenerHandle>;
}

export const ShizukuPlugin = registerPlugin<ShizukuPluginInterface>("ShizukuPlugin");
