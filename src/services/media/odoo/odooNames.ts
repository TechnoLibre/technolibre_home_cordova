/**
 * The file names and kinds Odoo's media module takes (contract media.kinds,
 * server media_names.py), so that the app never sends a file Odoo would
 * refuse and says why instead. Odoo decides a kind by the EXTENSION only,
 * and keeps a name only when its cleaning leaves it unchanged: NFC, at
 * most 240 UTF-8 bytes, none of « / \ " * : < > ? | », no control
 * character, no lone surrogate, no leading or trailing space or dot.
 * Names compare by nameKey (NFC, then lower case), as the server's
 * name_key does.
 */

export const ODOO_AUDIO_EXTENSIONS: readonly string[] = ["aac", "amr", "flac", "m4a", "m4b", "mka", "mp3", "oga", "ogg", "opus", "wav"];
export const ODOO_VIDEO_EXTENSIONS: readonly string[] = ["3gp", "m4v", "mkv", "mov", "mp4", "ts", "webm"];
export const ODOO_MAX_FILE_BYTES = 4_294_967_295;
export const ODOO_NAME_MAX_BYTES = 240;

const FORBIDDEN = new Set(['"', "*", "/", ":", "<", ">", "?", "\\", "|"]);
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

/** name as the server compares names: NFC, then lower case. */
export function nameKey(name: string): string {
    return name.normalize("NFC").toLowerCase();
}

function utf8Length(s: string): number {
    return new TextEncoder().encode(s).length;
}

/** Whether Odoo stores name as it is (its cleaning would leave it unchanged). */
export function odooAcceptsName(name: string): boolean {
    if (!name || name !== name.normalize("NFC")) return false;
    if (LONE_SURROGATE.test(name)) return false;
    for (const ch of name) {
        const cp = ch.codePointAt(0) ?? 0;
        if (cp <= 0x1f || cp === 0x7f || FORBIDDEN.has(ch)) return false;
    }
    if (/^[ .]|[ .]$/.test(name)) return false;
    return utf8Length(name) <= ODOO_NAME_MAX_BYTES;
}

/** The kind Odoo gives name, by its extension only; null for any other (a playlist included). */
export function odooKindOf(name: string): "audio" | "video" | null {
    const dot = name.lastIndexOf(".");
    if (dot < 0) return null;
    const ext = name.slice(dot + 1).toLowerCase();
    if (ODOO_AUDIO_EXTENSIONS.includes(ext)) return "audio";
    if (ODOO_VIDEO_EXTENSIONS.includes(ext)) return "video";
    return null;
}

export type SendRefusal = "bad_name" | "not_media" | "too_large";

/** Why Odoo would refuse a file of that name and size (null size: unknown), checked in that order; null when it takes it. */
export function sendRefusal(name: string, size: number | null): SendRefusal | null {
    if (!odooAcceptsName(name)) return "bad_name";
    if (odooKindOf(name) === null) return "not_media";
    if (size !== null && size > ODOO_MAX_FILE_BYTES) return "too_large";
    return null;
}
