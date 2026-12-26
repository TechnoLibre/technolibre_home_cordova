import { t } from "../../../i18n";
import type { JobState } from "../../../plugins/mediaSyncPlugin";
import { InsecureHttpError } from "../../odoo/httpPolicy";
import type { AlbumSummary } from "./albumSyncState";
import { mediaErrorOf, type Space } from "./mediaOdooApi";

/**
 * The texts of the media library's Odoo screens. Every size on them goes
 * through gib, in GiB (2^30 bytes) as Odoo counts the quota, so that one
 * screen never mixes « Go » and « Gio ».
 */

/**
 * The reasons a job may carry, and the other codes a media method answers
 * (MEDIA_CODES), each with a text media.odoo.reason.<reason>.
 */
export const JOB_REASONS: readonly string[] = [
    "bad_name", "not_media", "too_large", "name_taken", "not_allowed", "hash_mismatch", "chunk_hash_mismatch", "gone",
    "changed", "proxy_refuses", "protocol", "database_mismatch", "verify_timeout", "unreachable", "no_route",
    "http_refused", "conflict", "denied", "write_failed", "missing", "refused", "no_space", "quota_exceeded",
    "server_full", "bad_request", "not_found", "incomplete", "bad_image", "busy",
];

/** bytes in GiB, one decimal in the language's mark, the number and « Gio » / « GiB » joined by a no-break space. */
export function gib(bytes: number, lang: string): string {
    const french = lang.toLowerCase().startsWith("fr");
    const n = new Intl.NumberFormat(french ? "fr" : "en", {
        minimumFractionDigits: 1, maximumFractionDigits: 1, useGrouping: false,
    }).format(Math.max(0, bytes) / 1_073_741_824);
    return `${n} ${french ? "Gio" : "GiB"}`;
}

/** « {used} sur {quota} », or « {used} utilisés, sans limite » for a quota of 0. */
export function spaceText(space: Space, lang: string): string {
    if (space.quota === 0) return t("media.odoo.space_unlimited", { used: gib(space.used, lang) });
    return t("media.odoo.space", { used: gib(space.used, lang), quota: gib(space.quota, lang) });
}

export function labelText(s: AlbumSummary): string {
    const n: Record<string, number> = {
        added_here: s.toSend, newer_on_odoo: s.toDownload, removed_in_odoo: s.removedInOdoo, conflicts: s.conflicts,
        unchecked: s.unchecked,
    };
    if (s.label === "mixed") return t("media.odoo.label.mixed", { send: s.toSend, download: s.toDownload });
    return t(`media.odoo.label.${s.label}`, s.label in n ? { n: n[s.label] } : undefined);
}

/** A reason's text; an unknown reason is shown as it is. */
export function jobReasonText(reason: string): string {
    return JOB_REASONS.includes(reason) ? t(`media.odoo.reason.${reason}`) : reason;
}

/** A job's state, and its reason when the app knows it: « Échec — Serveur injoignable ». */
export function jobStateText(state: JobState, reason: string | null): string {
    const s = t(`media.odoo.job.${state}`);
    return reason && JOB_REASONS.includes(reason) ? `${s} — ${jobReasonText(reason)}` : s;
}

/**
 * The status line of a failed media action: a contract code's text, the
 * pairing to make, the key to renew (KeyNotHandedError), the http:// the
 * person refused (InsecureHttpError), a sharing Odoo did not keep or that
 * was not confirmed (nothing sent), else « échec ».
 */
export function mediaErrorText(e: unknown): string {
    const m = mediaErrorOf(e);
    if (m) return jobReasonText(m.code);
    if (e instanceof InsecureHttpError) return t("media.odoo.reason.http_refused");
    if (e instanceof Error && e.name === "PairingRequiredError") return t("media.odoo.pair_required");
    if (e instanceof Error && e.name === "KeyNotHandedError") return t("media.odoo.key_unusable");
    if (e instanceof Error && e.name === "SharingNotAppliedError") return t("media.odoo.share_not_applied");
    if (e instanceof Error && e.name === "SharingNotConfirmedError") return t("media.odoo.share_not_confirmed");
    return t("media.odoo.failed");
}
