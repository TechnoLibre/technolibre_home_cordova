import { registerPlugin } from "@capacitor/core";
import type { PluginListenerHandle } from "@capacitor/core";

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

export interface ShizukuPluginInterface {
    getShizuku(): Promise<ShizukuState>;
    requestShizuku(): Promise<ShizukuState>;
    openShizuku(): Promise<void>;
    addListener(event: "shizukuState", fn: (s: ShizukuState) => void): Promise<PluginListenerHandle>;
}

export const ShizukuPlugin = registerPlugin<ShizukuPluginInterface>("ShizukuPlugin");
