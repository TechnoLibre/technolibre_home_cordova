import { ShizukuPlugin } from "../../../plugins/shizukuPlugin";
import type { ShizukuState } from "../../../plugins/shizukuPlugin";

/** The state of Shizuku as a page holds it; null when it could not be read. */
export type ShizukuView = ShizukuState | null;

/** What a page offers under the status line: Shizuku's permission dialog, the Shizuku app, or nothing. */
export type ShizukuAction = "request" | "open" | null;

/**
 * The status line of `s` and the action that moves it on: `request` when
 * Shizuku runs and only waits for its permission; `open` when the next
 * step is in the Shizuku app (start it, update it, allow ERPLibre after a
 * refusal); nothing when there is nothing to do here (granted, removed
 * from the build, not installed, unreadable).
 */
export function shizukuLine(s: ShizukuView): { key: string; action: ShizukuAction } {
    if (s === null) return { key: "security.shizuku.status.unread", action: null };
    const key = `security.shizuku.status.${s.status}`;
    switch (s.status) {
        case "not_granted":
            return { key, action: "request" };
        case "not_running":
        case "unsupported":
        case "denied":
            return { key, action: "open" };
        default:
            return { key, action: null };
    }
}

/** The state, or null when native rejects; only the error's name is logged. */
export async function readShizuku(): Promise<ShizukuView> {
    try {
        return await ShizukuPlugin.getShizuku();
    } catch (e) {
        console.warn("[security] Shizuku state unreadable:", e instanceof Error ? e.name : typeof e);
        return null;
    }
}
