/**
 * The texts and the screen hold of the drop page's screen: the code and
 * the fingerprint laid out for reading aloud or comparing, the countdown,
 * why the page stopped or refused an upload, and the phone's screen kept
 * on while the page is open.
 */

import { t } from "../../i18n";
import type { DropRefusedReason, DropStopReason } from "../../plugins/mediaDropPlugin";
import type { ImportSkipReason } from "../../plugins/mediaImportPlugin";
import { skipText } from "./mediaImportService";

/** The route that opens the drop screen on the phone's photo album, chosen and locked (the gallery's ⋮). */
export const DROP_PHOTOS_ROUTE = "/media/drop/photos";

/** "123456" → "123 456": two groups of three, read and typed without losing one's place. */
export function codeText(code: string): string {
    return code.length === 6 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

/**
 * The fingerprint's 32 hex pairs as 4 lines of 8, each line joined by ":"
 * as the browser shows it, so the two are compared line by line.
 */
export function fingerprintLines(fp: string): string[] {
    const groups = fp.split(":");
    const lines: string[] = [];
    for (let i = 0; i < groups.length; i += 8) lines.push(groups.slice(i, i + 8).join(":"));
    return lines;
}

/** The time left before closesAt as m:ss, rounded up to the second; 0:00 once it has passed. */
export function remainingText(closesAt: number, now: number): string {
    const seconds = Math.max(0, Math.ceil((closesAt - now) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const STOP_TEXTS: Record<DropStopReason, () => string> = {
    closed_by_phone: () => t("media.drop.stopped.closed_by_phone"),
    closed_by_page: () => t("media.drop.stopped.closed_by_page"),
    left_app: () => t("media.drop.stopped.left_app"),
    idle: () => t("media.drop.stopped.idle"),
    too_many_codes: () => t("media.drop.stopped.too_many_codes"),
    wifi_lost: () => t("media.drop.stopped.wifi_lost"),
    failed: () => t("media.drop.stopped.failed"),
};

/** Why the page closed, as the screen says it. */
export function stopText(reason: DropStopReason): string {
    return STOP_TEXTS[reason]();
}

/** Why an upload was refused: the import's text for its skip reasons, the page's own for the other three. */
export function refusedText(reason: DropRefusedReason): string {
    if (reason === "name_invalid") return t("media.drop.refused.name_invalid");
    if (reason === "cut") return t("media.drop.refused.cut");
    if (reason === "not_image") return t("media.drop.refused.not_image");
    return skipText(reason satisfies ImportSkipReason);
}

/** The keep-awake calls holdScreen drives (KeepAwakePlugin's API). */
export interface ScreenFlag {
    isEnabled(): Promise<{ enabled: boolean }>;
    setEnabled(o: { enabled: boolean }): Promise<unknown>;
}

/**
 * Keeps the phone's screen on and answers the release. The flag is turned
 * on only when it was off, and the release turns off only what this hold
 * turned on, once: a screen kept on by the person's own setting (the
 * Stream Deck's) stays on.
 */
export async function holdScreen(plugin: ScreenFlag): Promise<() => Promise<void>> {
    const { enabled } = await plugin.isEnabled();
    if (enabled) return async () => {};
    await plugin.setEnabled({ enabled: true });
    let released = false;
    return async () => {
        if (released) return;
        released = true;
        await plugin.setEnabled({ enabled: false });
    };
}
