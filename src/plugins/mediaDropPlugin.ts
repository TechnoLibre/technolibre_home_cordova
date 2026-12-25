import { Capacitor, registerPlugin, type PluginListenerHandle } from "@capacitor/core";

import type { ImportSkipReason, ImportTarget } from "./mediaImportPlugin";

/**
 * Bridge of MediaDropPlugin.java (android/app/src/main/java/ca/erplibre/home/media/).
 *
 * The drop page lets a computer on the same Wi-Fi send audio and video
 * files to one album from its browser. start() opens it, by hand only and
 * one at a time, on the phone's Wi-Fi IPv4 address only, in HTTPS with a
 * certificate made for this opening, and answers what the phone shows: the
 * address, the 6-digit code the computer types, and the certificate's
 * SHA-256 fingerprint to compare with the browser's. The target is checked
 * as an import's is (a root held with write, an album's relPath or a new
 * album's name). vpn is true when a VPN runs: the page opens all the same,
 * and the screen warns that the computer may not reach it.
 *
 * start() rejects with code "removed" (a -PnoMediaDrop build), "not_wifi",
 * "uri_not_allowed", "gone", "denied", "folder_invalid", "busy" (a page is
 * already open), "invalid_arguments", "failed". stop() closes the page
 * (closed_by_phone); no page open is no error.
 *
 * The event dropState follows the page; stopped comes once, last, with its
 * DropStopReason, also when the app leaves the foreground (left_app), when
 * the Wi-Fi is lost, after 10 minutes without an upload (idle), on five
 * wrong codes, or from the computer's « Terminer ».
 */

export const DROP_STOP_REASONS = [
    "closed_by_phone",
    "closed_by_page",
    "left_app",
    "idle",
    "too_many_codes",
    "wifi_lost",
    "failed",
] as const;

export type DropStopReason = (typeof DROP_STOP_REASONS)[number];

/** Why an upload was refused: an import's skip reason, a name clean() refuses, or an upload cut short. */
export type DropRefusedReason = ImportSkipReason | "name_invalid" | "cut";

/** The codes start() rejects with. */
export type DropRejection =
    | "removed"
    | "not_wifi"
    | "uri_not_allowed"
    | "gone"
    | "denied"
    | "folder_invalid"
    | "busy"
    | "invalid_arguments"
    | "failed";

/**
 * An opened page. url is https://<Wi-Fi IPv4>:<port>/; code the 6 digits
 * the first login spends; fingerprint 32 upper-case hex pairs joined by
 * ":"; ssid the network's name, null when Android hides it; album the name
 * the page shows and relPath the album folder written into (for a new
 * album, its folder as created or reused); closesAt the wall-clock ms at
 * which the page closes without an upload; freeBytes null when unknown.
 */
export interface DropOpened {
    url: string;
    code: string;
    fingerprint: string;
    ssid: string | null;
    album: string;
    relPath: string;
    closesAt: number;
    maxFileBytes: number;
    maxBatchBytes: number;
    freeBytes: number | null;
    vpn: boolean;
}

export type DropPhase = "waiting" | "connected" | "receiving" | "saved" | "refused" | "stopped";

/**
 * One event of the page. received counts the files saved since the
 * opening; closesAt moves with each login and upload byte. name, bytes and
 * size come with receiving; name, savedAs and size with saved; name and a
 * DropRefusedReason with refused; a DropStopReason with stopped.
 */
export interface DropState {
    state: DropPhase;
    name?: string;
    savedAs?: string;
    bytes?: number;
    size?: number;
    reason?: DropRefusedReason | DropStopReason;
    received: number;
    closesAt: number;
}

export interface MediaDropPluginApi {
    /** Whether this build carries the page's server. */
    available(): Promise<{ available: boolean }>;
    start(o: { target: ImportTarget; lang: string }): Promise<DropOpened>;
    stop(): Promise<void>;
    addListener(event: "dropState", fn: (s: DropState) => void): Promise<PluginListenerHandle>;
}

export const MediaDrop = registerPlugin<MediaDropPluginApi>("MediaDrop");

/** Whether the native plugin exists: Android only. */
export function mediaDropAvailable(): boolean {
    return Capacitor.getPlatform() === "android";
}
