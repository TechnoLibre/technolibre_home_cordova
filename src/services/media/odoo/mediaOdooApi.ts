import { t } from "../../../i18n";
import { isKeyMode, OdooRpcError, type SyncCredentials } from "../../odoo/odooRpcClient";

/**
 * The control plane of the media library with Odoo (module
 * erplibre_mobile_media): albums, their sharing, their state and the
 * caller's space, through callKw with positional arguments as the contract
 * (contracts/odoo-api.json › media.methods) orders them. The bytes move
 * natively (MediaSyncPlugin), never here.
 *
 * Every call needs a paired record (key mode): a password-mode one throws
 * PairingRequiredError before any request, so the app never uses a session
 * cookie for the media. A refusal of the module throws MediaOdooError with
 * the contract's code, read from error.data.context. Odoo answers false
 * for an empty field: the parsers read it as null, and round the sizes,
 * which Odoo sends as floats.
 */

export const MEDIA_ALBUM_MODEL = "erplibre.media.album";

export type ShareScope = "devices" | "users" | "company";
export type RecipientRight = "read" | "add";
export type SyncMode = "on_demand" | "followed";

/** Who an album is shared with (scope, the chosen users), what they may do, and how phones keep it. */
export interface Sharing {
    scope: ShareScope;
    userIds: number[];
    right: RecipientRight;
    mode: SyncMode;
}

export const DEFAULT_SHARING: Sharing = { scope: "devices", userIds: [], right: "read", mode: "on_demand" };

export interface Person {
    id: number;
    name: string;
}

/** An album of mobile_albums; writeDate is Odoo's UTC "YYYY-MM-DD HH:MM:SS"; follow null without a device row. */
export interface RemoteAlbum {
    id: number;
    uuid: string;
    name: string;
    owner: Person;
    isOwner: boolean;
    sharing: Sharing;
    trackCount: number;
    totalSize: number;
    hasCover: boolean;
    writeDate: string;
    deleted: boolean;
    follow: boolean | null;
}

export interface RemoteTrack {
    id: number;
    name: string;
    size: number;
    sha256: string;
    kind: "audio" | "video";
    mimetype: string | null;
    duration: number | null;
    title: string | null;
    artist: string | null;
    addedBy: Person | null;
    originDevice: string | null;
    writeDate: string;
}

/** A tombstone: a track removed from the album, by its name and its hash. */
export interface RemoteRemoval {
    id: number;
    name: string;
    sha256: string;
    removedBy: Person | null;
    removedAt: string;
    propagate: boolean;
}

/** Bytes used and the quota, 0 for no limit. */
export interface Space {
    used: number;
    quota: number;
}

export interface AlbumStateAnswer {
    album: RemoteAlbum;
    tracks: RemoteTrack[];
    removals: RemoteRemoval[];
    removalsTruncated: boolean;
    space: Space;
}

/** The refusal codes of the media methods (contract media.errors). */
export const MEDIA_CODES = [
    "bad_request",
    "not_allowed",
    "not_found",
    "bad_name",
    "not_media",
    "too_large",
    "name_taken",
    "quota_exceeded",
    "server_full",
    "incomplete",
    "bad_image",
    "busy",
] as const;

export type MediaCode = (typeof MEDIA_CODES)[number];

/** A media method refused with a contract code; extra holds the fields beside it (used, quota, field, ids, received). */
export class MediaOdooError extends Error {
    constructor(
        readonly code: MediaCode,
        readonly extra: Record<string, unknown>
    ) {
        super(`media: ${code}`);
        this.name = "MediaOdooError";
    }
}

/** A media action asked for a server signed in with a password: the device must be paired first. */
export class PairingRequiredError extends Error {
    constructor() {
        super(t("media.odoo.pair_required"));
        this.name = "PairingRequiredError";
    }
}

/** The fields of error.data.context the app reads: never the debug text or the arguments. */
const EXTRA_FIELDS = ["used", "quota", "field", "ids", "received", "state"] as const;

/** e as a MediaOdooError when it carries a contract code, else null. */
export function mediaErrorOf(e: unknown): MediaOdooError | null {
    if (e instanceof MediaOdooError) return e;
    if (!(e instanceof OdooRpcError) || !e.context) return null;
    const code = e.context.code;
    if (typeof code !== "string" || !(MEDIA_CODES as readonly string[]).includes(code)) return null;
    const extra: Record<string, unknown> = {};
    for (const f of EXTRA_FIELDS) if (f in e.context) extra[f] = e.context[f];
    return new MediaOdooError(code as MediaCode, extra);
}

type Raw = Record<string, unknown>;

function num(v: unknown): number {
    return typeof v === "number" && Number.isFinite(v) ? Math.round(v) : 0;
}

function str(v: unknown): string {
    return typeof v === "string" ? v : "";
}

function strOrNull(v: unknown): string | null {
    return typeof v === "string" && v !== "" ? v : null;
}

/** An Odoo many2one [id, name], or null for false. */
function personOf(v: unknown): Person | null {
    if (!Array.isArray(v) || v.length < 2 || typeof v[0] !== "number") return null;
    return { id: v[0], name: typeof v[1] === "string" ? v[1] : "" };
}

function scopeOf(v: unknown): ShareScope {
    return v === "users" || v === "company" ? v : "devices";
}

export function albumOf(r: Raw): RemoteAlbum {
    const ids = Array.isArray(r.share_user_ids) ? r.share_user_ids.filter((x): x is number => typeof x === "number") : [];
    return {
        id: num(r.id),
        uuid: str(r.uuid),
        name: str(r.name),
        owner: personOf(r.owner) ?? { id: 0, name: "" },
        isOwner: r.is_owner === true,
        sharing: {
            scope: scopeOf(r.share_scope),
            userIds: ids,
            right: r.recipient_right === "add" ? "add" : "read",
            mode: r.sync_mode === "followed" ? "followed" : "on_demand",
        },
        trackCount: num(r.track_count),
        totalSize: num(r.total_size),
        hasCover: r.has_cover === true,
        writeDate: str(r.write_date),
        deleted: r.deleted === true,
        follow: typeof r.follow === "boolean" ? r.follow : null,
    };
}

export function trackOf(r: Raw): RemoteTrack {
    const duration = typeof r.duration === "number" && r.duration > 0 ? r.duration : null;
    return {
        id: num(r.id),
        name: str(r.name),
        size: num(r.size),
        sha256: str(r.sha256),
        kind: r.kind === "video" ? "video" : "audio",
        mimetype: strOrNull(r.mimetype),
        duration,
        title: strOrNull(r.title),
        artist: strOrNull(r.artist),
        addedBy: personOf(r.added_by),
        originDevice: strOrNull(r.origin_device),
        writeDate: str(r.write_date),
    };
}

export function removalOf(r: Raw): RemoteRemoval {
    return {
        id: num(r.id),
        name: str(r.name),
        sha256: str(r.sha256),
        removedBy: personOf(r.removed_by),
        removedAt: str(r.removed_at),
        propagate: r.propagate === true,
    };
}

function spaceOf(r: unknown): Space {
    const o = (r && typeof r === "object" ? r : {}) as Raw;
    return { used: num(o.used), quota: num(o.quota) };
}

function rows(v: unknown): Raw[] {
    return Array.isArray(v) ? v.filter((x): x is Raw => !!x && typeof x === "object") : [];
}

const BUSY_RETRY_MS = 2000;

/** What MediaOdooApi needs of OdooRpcClient. */
export interface MediaRpc {
    callKw(creds: SyncCredentials, model: string, method: string, args: unknown[]): Promise<unknown>;
    nameSearch(creds: SyncCredentials, model: string, name: string, options: { domain?: unknown[]; limit?: number }): Promise<Person[]>;
}

export class MediaOdooApi {
    constructor(private rpc: MediaRpc) {}

    /** model.method(*args) in key mode, its refusal as a MediaOdooError when it carries a code. */
    private async call(creds: SyncCredentials, method: string, args: unknown[]): Promise<unknown> {
        if (!isKeyMode(creds) || !creds.key) throw new PairingRequiredError();
        try {
            return await this.rpc.callKw(creds, MEDIA_ALBUM_MODEL, method, args);
        } catch (e: unknown) {
            throw mediaErrorOf(e) ?? e;
        }
    }

    private device(creds: SyncCredentials): string {
        return creds.key?.deviceUuid ?? "";
    }

    /** The albums the caller owns or receives, deleted ones included. */
    async albums(creds: SyncCredentials): Promise<RemoteAlbum[]> {
        return rows(await this.call(creds, "mobile_albums", [this.device(creds)])).map(albumOf);
    }

    /**
     * Creates an album; clientUuid makes a retry answer the same album. A
     * busy answer (two retries at once) is asked again once after 2 s.
     */
    async createAlbum(creds: SyncCredentials, name: string, sharing: Sharing, clientUuid: string): Promise<{ id: number; uuid: string }> {
        const args = [name, sharing.scope, sharing.userIds, sharing.right, sharing.mode, this.device(creds), clientUuid];
        let r: unknown;
        try {
            r = await this.call(creds, "mobile_album_create", args);
        } catch (e: unknown) {
            if (!(e instanceof MediaOdooError) || e.code !== "busy") throw e;
            await new Promise((ok) => setTimeout(ok, BUSY_RETRY_MS));
            r = await this.call(creds, "mobile_album_create", args);
        }
        const o = (r && typeof r === "object" ? r : {}) as Raw;
        return { id: num(o.id), uuid: str(o.uuid) };
    }

    /** Changes the sharing of the caller's album; answers its new state. */
    async share(creds: SyncCredentials, albumId: number, sharing: Sharing): Promise<RemoteAlbum> {
        const r = await this.call(creds, "mobile_share", [albumId, sharing.scope, sharing.userIds, sharing.right, sharing.mode]);
        return albumOf((r && typeof r === "object" ? r : {}) as Raw);
    }

    /** An album with its tracks, every tombstone (removals_after 0) and the caller's space. */
    async albumState(creds: SyncCredentials, albumId: number): Promise<AlbumStateAnswer> {
        const r = (await this.call(creds, "mobile_album_state", [albumId, 0, this.device(creds)])) as Raw | null;
        const o = r && typeof r === "object" ? r : {};
        return {
            album: albumOf((o.album && typeof o.album === "object" ? o.album : {}) as Raw),
            tracks: rows(o.tracks).map(trackOf),
            removals: rows(o.removals).map(removalOf),
            removalsTruncated: o.removals_truncated === true,
            space: spaceOf(o.space),
        };
    }

    async space(creds: SyncCredentials): Promise<Space> {
        return spaceOf(await this.call(creds, "mobile_space", []));
    }

    /** Internal users whose name matches term, to share an album with. */
    async searchUsers(creds: SyncCredentials, term: string): Promise<Person[]> {
        if (!isKeyMode(creds) || !creds.key) throw new PairingRequiredError();
        return this.rpc.nameSearch(creds, "res.users", term, { domain: [["share", "=", false]], limit: 20 });
    }
}
