/**
 * The media library's Odoo choices kept on the phone (localStorage): per
 * server whether its transfers may use mobile data (off unless stored
 * "true"), and the server last chosen on an album's Odoo page.
 */

type Reader = Pick<Storage, "getItem">;
type Writer = Pick<Storage, "setItem" | "removeItem">;

const METERED = "media.odoo.allowMetered.";
const LAST = "media.odoo.lastServer";

function store(): Storage | null {
    try {
        return typeof localStorage === "undefined" ? null : localStorage;
    } catch {
        return null;
    }
}

export function allowMetered(server: string, storage: Reader | null = store()): boolean {
    return storage?.getItem(METERED + server) === "true";
}

export function setAllowMetered(server: string, on: boolean, storage: Writer | null = store()): void {
    if (on) storage?.setItem(METERED + server, "true");
    else storage?.removeItem(METERED + server);
}

export function lastServer(storage: Reader | null = store()): string | null {
    return storage?.getItem(LAST) ?? null;
}

export function setLastServer(server: string, storage: Writer | null = store()): void {
    storage?.setItem(LAST, server);
}
