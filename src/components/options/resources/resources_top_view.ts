/**
 * Pure helpers of Options › Ressources › Classements: the period labels, the
 * duration formats, the reading of a failed native call, the name of a
 * network row and of a Shizuku rank.
 */
import { getCurrentLocale, t } from "../../../i18n";
import type { AppNetworkUsage, TopPeriod } from "../../../plugins/deviceStatsPlugin";
import type { ShellRank } from "../../../plugins/shizukuPlugin";

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Period selected when the page opens. */
export const DEFAULT_TOP_PERIOD: TopPeriod = "24h";

/** Route of the rankings page, opened from the Système section of Ressources. */
export const TOP_ROUTE = "/options/resources/top";

/** The id of the section « Mémoire et processeur par appli (Shizuku) », a hash the page follows at mount. */
export const TOP_SHIZUKU_ID = "top-shizuku";

/** The rankings opened on their Shizuku section, from the Shizuku guide. */
export const TOP_SHIZUKU_URL = `${TOP_ROUTE}#${TOP_SHIZUKU_ID}`;

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;

/** Text of a period button. */
export function periodLabel(p: TopPeriod): string {
    switch (p) {
        case "1h": return t("resources.top.period_1h");
        case "7d": return t("resources.top.period_7d");
        default:   return t("resources.top.period_24h");
    }
}

/** A screen time: « < 1 min » under a minute, whole minutes under an hour, then « 2 h 05 min ». */
export function fmtDuration(ms: number): string {
    if (ms < MINUTE_MS) return "< 1 min";
    const minutes = Math.floor(ms / MINUTE_MS);
    if (ms < HOUR_MS) return `${minutes} min`;
    const hours = Math.floor(minutes / 60);
    return `${hours} h ${String(minutes % 60).padStart(2, "0")} min`;
}

/** A CPU time: tenths of seconds under a minute, minutes and seconds under an hour, then as fmtDuration. */
export function fmtCpuTime(ms: number): string {
    if (ms < MINUTE_MS) return `${(ms / 1_000).toFixed(1)} s`;
    if (ms < HOUR_MS) {
        const seconds = Math.floor(ms / 1_000);
        return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
    }
    return fmtDuration(ms);
}

/** What a ranking shows after its native call rejected. */
export type TopFailure = "usage_access" | "error";

/** "usage_access" when the rejection's code or message carries `no_usage_access`. */
export function topFailure(error: unknown): TopFailure {
    if (error && typeof error === "object") {
        const { code } = error as { code?: unknown };
        if (code === "no_usage_access") return "usage_access";
    }
    return errorText(error).includes("no_usage_access") ? "usage_access" : "error";
}

/** The message of an Error or of an object carrying one, else the value as text. */
export function errorText(error: unknown): string {
    if (error && typeof error === "object" && "message" in error) {
        return String((error as { message: unknown }).message);
    }
    return String(error);
}

/**
 * Name of a network row: the app's label, then the name of a UID that is
 * not one app (system, uninstalled apps, tethering), then the package, and
 * last the bare UID.
 */
export function networkLabel(app: AppNetworkUsage): string {
    if (app.label) return app.label;
    switch (app.kind) {
        case "system":    return t("resources.top.label.system");
        case "removed":   return t("resources.top.label.removed");
        case "tethering": return t("resources.top.label.tethering");
    }
    return app.packageName ?? t("resources.top.label.uid", { uid: app.uid });
}

/** `value` as a 0-100 share of `max`; 0 when `max` is not positive. */
export function sharePct(value: number, max: number): number {
    if (max <= 0) return 0;
    return Math.min(100, Math.max(0, (value / max) * 100));
}

/** A processor share in percent of one core, one decimal: « 12,5 % » in French, « 12.5% » in English. */
export function fmtCpuShare(value: number): string {
    const text = value.toFixed(1);
    return getCurrentLocale() === "fr" ? `${text.replace(".", ",")} %` : `${text}%`;
}

/** Name of a Shizuku rank: its label, else its package or process, the merged rank of hidden apps in words. */
export function rankLabel(r: ShellRank, tr: Translate): string {
    if (r.label) return r.label;
    return r.name === "" ? tr("resources.top.shell.hidden") : r.name;
}
