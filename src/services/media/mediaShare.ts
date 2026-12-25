/**
 * Where an audio or video share from another app goes in the web layer.
 *
 * MediaImportPlugin's mediaShare event says a share is ready on the
 * native side; receiveMediaShare opens the import screen in share mode
 * (SHARE_ROUTE), which takes the share's files with takePendingShare().
 * When that screen is already shown, it is not opened a second time: the
 * screen's watcher (watchMediaShares) reloads its files instead. The
 * router keys a screen by its path, so a navigation to the path already
 * shown would mount nothing new.
 */

import { t } from "../../i18n";
import type { MediaShareEvent } from "../../plugins/mediaImportPlugin";

/** The import screen in share mode. */
export const SHARE_ROUTE = "/media/import/share";

let watcher: (() => void) | null = null;

/** Whether path, trailing slashes aside, is SHARE_ROUTE. */
export function isShareRoute(path: string): boolean {
    return path.replace(/\/+$/, "") === SHARE_ROUTE;
}

/** Sends every later share to `listener` while SHARE_ROUTE is shown, until the returned function is called. One watcher at a time. */
export function watchMediaShares(listener: () => void): () => void {
    watcher = listener;
    return () => {
        if (watcher === listener) watcher = null;
    };
}

/**
 * Handles a mediaShare event: the share screen reloads when it is shown
 * and watching, else the app navigates to it. An event without a file is
 * ignored.
 */
export function receiveMediaShare(
    ev: MediaShareEvent,
    deps: { navigate(url: string): void; currentPath(): string },
): void {
    if (ev.count <= 0) return;
    if (watcher && isShareRoute(deps.currentPath())) {
        watcher();
        return;
    }
    deps.navigate(SHARE_ROUTE);
}

/** What the share screen says of the files left out past 500; "" when none was. */
export function droppedText(dropped: number): string {
    return dropped > 0 ? t("media.share.dropped", { count: dropped }) : "";
}
