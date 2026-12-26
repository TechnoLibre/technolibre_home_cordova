import type { Application } from "../../../models/application";
import { syncConfigIdFor } from "../../../models/syncConfig";
import { unusableReason, type CapabilityService } from "../../odoo/capabilityService";
import { credentialsOf, type SyncCredentials } from "../../odoo/odooRpcClient";
import { expiryTime } from "../../pairing/keyStatus";
import { MEDIA_ALBUM_MODEL } from "./mediaOdooApi";

/**
 * Which servers can take an album of the media library:
 * - needs_pairing: the record signs in with a password; the library says
 *   to pair this device, and probes nothing;
 * - key_unusable: the key is revoked or past its expiry;
 * - no_module: the server lacks erplibre.media.album;
 * - no_access: the user may not read or create albums;
 * - unknown: never probed, and offline (or the probe failed);
 * - ready: albums can be sent and downloaded.
 * A key whose renewal needs the person (needs_code, needs_login) still
 * serves while unexpired: such a server is ready, with renewSoon.
 */
export type MediaServerState = "ready" | "needs_pairing" | "key_unusable" | "no_module" | "no_access" | "unknown";

export interface MediaServer {
    /** syncConfigIdFor(app.url, app.username, app.database): the server id of links and jobs. */
    key: string;
    app: Application;
    creds: SyncCredentials;
    state: MediaServerState;
    renewSoon: boolean;
    /** The host of app.url and the user, as a list shows them. */
    label: string;
}

function hostOf(url: string): string {
    try {
        return new URL(/^https?:\/\//i.test(url.trim()) ? url.trim() : `https://${url.trim()}`).host;
    } catch {
        return url;
    }
}

async function stateOf(
    app: Application,
    creds: SyncCredentials,
    capabilities: Pick<CapabilityService, "ensure">,
    online: boolean,
    now: Date
): Promise<MediaServerState> {
    if (app.authMode !== "apikey") return "needs_pairing";
    if (app.keyState === "revoked" || !(expiryTime(app) - now.getTime() > 0)) return "key_unusable";
    let cap;
    try {
        cap = await capabilities.ensure(creds, MEDIA_ALBUM_MODEL, { online });
    } catch {
        return "unknown";
    }
    const why = unusableReason(cap, ["read", "create"]);
    if (why === null) return "ready";
    if (why === "missing_model") return "no_module";
    if (why === "no_access") return "no_access";
    return "unknown";
}

/** One entry per app, in the order given, each probed for the media model (cached for a day). */
export async function mediaServers(
    apps: Application[],
    capabilities: Pick<CapabilityService, "ensure">,
    online: boolean,
    now: Date = new Date()
): Promise<MediaServer[]> {
    const out: MediaServer[] = [];
    for (const app of apps) {
        const creds = credentialsOf(app, app.database);
        out.push({
            key: syncConfigIdFor(app.url, app.username, app.database),
            app,
            creds,
            state: await stateOf(app, creds, capabilities, online, now),
            renewSoon: app.authMode === "apikey" && (app.keyState === "needs_code" || app.keyState === "needs_login"),
            label: `${hostOf(app.url)} · ${app.username}`,
        });
    }
    return out;
}
