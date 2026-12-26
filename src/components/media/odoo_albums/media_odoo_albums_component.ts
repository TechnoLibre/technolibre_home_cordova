import { onMounted, onWillUnmount, useState, xml } from "@odoo/owl";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { getCurrentLocale, t } from "../../../i18n";
import { Events } from "../../../constants/events";
import { HeadingComponent } from "../../heading/heading_component";
import { mediaSyncAvailable } from "../../../plugins/mediaSyncPlugin";
import { lastServer, setLastServer } from "../../../services/media/odoo/mediaOdooPrefs";
import type { DownloadTarget, ServerAlbum } from "../../../services/media/odoo/mediaOdooService";
import type { MediaServer } from "../../../services/media/odoo/mediaOdooServers";
import type { AlbumSummary } from "../../../services/media/odoo/albumSyncState";
import { gib, labelText, mediaErrorText } from "../../../services/media/odoo/mediaOdooText";

/** The bytes a download always leaves free on the target volume, as the native side keeps them. */
export const RESERVE_BYTES = 536_870_912;

interface Row {
    remote: ServerAlbum;
    label: string;
    size: string;
}

interface AlbumsState {
    phase: "loading" | "android_only" | "removed" | "no_server" | "server";
    servers: MediaServer[];
    serverKey: string;
    rows: Row[];
    open: ServerAlbum | null;
    targets: DownloadTarget[];
    chosen: number;
    free: number | null;
    status: string;
    busy: boolean;
}

function warn(what: string, e: unknown): void {
    console.warn(`[media odoo] ${what} failed:`, e instanceof Error ? e.name : typeof e);
}

function targetText(tg: DownloadTarget): string {
    if (tg.kind === "new") return t("media.odoo.download.new", { root: tg.rootName, folder: tg.folder });
    if (tg.kind === "linked") return t("media.odoo.download.linked", { root: tg.rootName, name: tg.name });
    return t("media.odoo.download.same_name", { root: tg.rootName, name: tg.name });
}

/**
 * « Albums sur Odoo » (`/media/odoo`): the albums a paired server keeps
 * for me, mine and those shared with me (a deleted one is not listed),
 * each with its owner, tracks, size and its state as last seen here. One
 * opens to choose where it goes (its linked album, a local album of the
 * same name, or a new folder per writable root), with the free space of
 * that root against the bytes to fetch plus the 512 MiB always kept free;
 * « Télécharger » queues the download. Without a writable root the page
 * says how to add one.
 *
 * Each list, album opened and download belongs to the server it was read
 * on: an answer that arrives after another load or another album opened
 * is dropped, a switch closes the album opened, a download of an album
 * listed by a server no longer chosen is refused, and one answering after
 * a switch writes nothing.
 */
export class MediaOdooAlbumsComponent extends EnhancedComponent {
    static components = { HeadingComponent };

    static template = xml`
      <div class="media-odoo" id="media-odoo-albums">
        <HeadingComponent title="t('media.odoo.albums.title')" breadcrumbs="breadcrumbs"/>

        <p t-if="state.phase === 'android_only'" class="media-odoo__note" t-esc="t('media.android_only')"/>
        <p t-elif="state.phase === 'removed'" id="media-odoo-removed" class="media-odoo__note" t-esc="t('media.odoo.removed')"/>
        <p t-elif="state.phase === 'no_server'" class="media-odoo__note" t-esc="t('media.odoo.no_server')"/>
        <t t-elif="state.phase === 'server'">
          <label t-if="state.servers.length > 1" class="media-odoo__server-pick" for="media-odoo-server">
            <span t-esc="t('media.odoo.server')"/>
            <select id="media-odoo-server" class="media-odoo__select" t-on-change="onServer">
              <option t-foreach="state.servers" t-as="s" t-key="s.key" t-att-value="s.key"
                      t-att-selected="s.key === state.serverKey" t-esc="s.label"/>
            </select>
          </label>
          <p t-else="" id="media-odoo-server" class="media-odoo__where" t-esc="server.label"/>

          <p t-if="server.state === 'needs_pairing'" id="media-odoo-pair" class="media-odoo__note" t-esc="t('media.odoo.pair_required')"/>
          <p t-elif="server.state === 'key_unusable'" class="media-odoo__note" t-esc="t('media.odoo.key_unusable')"/>
          <p t-elif="server.state === 'no_module'" class="media-odoo__note" t-esc="t('media.odoo.no_module')"/>
          <p t-elif="server.state === 'no_access'" class="media-odoo__note" t-esc="t('media.odoo.no_access')"/>
          <p t-elif="server.state === 'unknown'" class="media-odoo__note" t-esc="t('media.odoo.unknown')"/>
          <t t-else="">
            <p id="media-odoo-status" class="media-odoo__status" role="status" t-esc="state.status"/>
            <p t-if="!state.rows.length" class="media-odoo__note" t-esc="t('media.odoo.albums.none')"/>
            <ul class="media-odoo__list media-odoo__albums">
              <li t-foreach="state.rows" t-as="row" t-key="row.remote.id" t-att-id="'media-odoo-album-' + row.remote.id"
                  class="media-odoo__row">
                <span class="media-odoo__name">
                  <strong t-esc="row.remote.name"/>
                  <br/>
                  <span class="media-odoo__where"
                        t-esc="t('media.odoo.albums.meta', { owner: row.remote.owner.name, n: row.remote.trackCount, size: row.size })"/>
                  <br/>
                  <span class="media-odoo__where" t-esc="row.label"/>
                </span>
                <button type="button" class="media-odoo__btn" t-att-id="'media-odoo-album-open-' + row.remote.id"
                        t-att-aria-label="t('media.odoo.albums.open_named', { name: row.remote.name })"
                        t-on-click="() => this.onOpen(row.remote)" t-esc="t('media.odoo.albums.open')"/>
              </li>
            </ul>

            <section t-if="state.open" class="media-odoo__confirm" aria-labelledby="media-odoo-download-title">
              <h2 id="media-odoo-download-title" class="media-odoo__heading"
                  t-esc="t('media.odoo.download.title', { name: state.open.name })"/>
              <p t-if="!state.targets.length" class="media-odoo__note" t-esc="t('media.import.no_target')"/>
              <t t-else="">
                <fieldset class="media-odoo__targets">
                  <legend t-esc="t('media.odoo.download.where')"/>
                  <label t-foreach="state.targets" t-as="tg" t-key="tg_index" class="media-odoo__row"
                         t-att-for="'media-odoo-target-' + tg_index">
                    <input type="radio" name="media-odoo-target" t-att-id="'media-odoo-target-' + tg_index"
                           t-att-checked="state.chosen === tg_index" t-on-change="() => this.onTarget(tg_index)"/>
                    <span t-esc="targetLabel(tg)"/>
                  </label>
                </fieldset>
                <p t-if="state.free !== null" id="media-odoo-free" class="media-odoo__where" t-esc="freeText"/>
                <p t-if="tooFull" class="media-odoo__warn" t-esc="t('media.odoo.download.no_space')"/>
                <div class="media-odoo__actions">
                  <button type="button" id="media-odoo-download-go" class="media-odoo__btn media-odoo__btn--primary"
                          t-att-disabled="state.busy" t-on-click="onDownload" t-esc="t('media.odoo.download.go')"/>
                  <button type="button" class="media-odoo__btn" id="media-odoo-download-close" t-on-click="onClose"
                          t-esc="t('media.odoo.share.cancel')"/>
                </div>
              </t>
            </section>

            <div class="media-odoo__actions">
              <button type="button" id="media-odoo-transfers" class="media-odoo__btn" t-on-click="onTransfers"
                      t-esc="t('media.odoo.see_transfers')"/>
            </div>
          </t>
        </t>
      </div>
    `;

    declare state: AlbumsState;
    readonly t = t;
    private mounted = false;
    /** Counts the loads, so that only the last one's answer is shown. */
    private loadSeq = 0;
    /** Counts the albums opened and the targets chosen, so that only the last one's targets and free space are shown. */
    private openSeq = 0;

    get breadcrumbs(): Array<{ label: string; url: string }> {
        return [
            { label: t("nav.home"), url: "/" },
            { label: t("media.title"), url: "/media" },
        ];
    }

    get server(): MediaServer {
        return this.state.servers.find((s) => s.key === this.state.serverKey) ?? this.state.servers[0];
    }

    targetLabel(tg: DownloadTarget): string {
        return targetText(tg);
    }

    get freeText(): string {
        return this.state.free === null ? "" : t("media.odoo.download.free", { free: gib(this.state.free, getCurrentLocale()) });
    }

    /** Whether the chosen root lacks the album's bytes plus the reserve the phone keeps. */
    get tooFull(): boolean {
        const open = this.state.open;
        return !!open && this.state.free !== null && this.state.free < open.totalSize + RESERVE_BYTES;
    }

    setup() {
        this.state = useState<AlbumsState>({
            phase: "loading", servers: [], serverKey: "", rows: [], open: null, targets: [], chosen: 0, free: null, status: "", busy: false,
        });
        onMounted(() => {
            this.mounted = true;
            void this.start();
        });
        onWillUnmount(() => {
            this.mounted = false;
        });
    }

    private async start(): Promise<void> {
        if (!mediaSyncAvailable()) {
            this.state.phase = "android_only";
            return;
        }
        try {
            if (!(await this.mediaOdoo.nativeAvailable())) {
                this.state.phase = "removed";
                return;
            }
            const servers = await this.mediaOdoo.servers();
            if (!this.mounted) return;
            if (!servers.length) {
                this.state.phase = "no_server";
                return;
            }
            const last = lastServer();
            this.state.servers = servers;
            this.state.serverKey = (servers.find((s) => s.key === last) ?? servers.find((s) => s.state === "ready") ?? servers[0]).key;
            this.state.phase = "server";
            await this.load();
        } catch (e) {
            warn("open", e);
            this.state.status = t("media.odoo.failed");
        }
    }

    /** Whether a load is still the last one, for the server still chosen. */
    private current(seq: number, serverKey: string): boolean {
        return this.mounted && seq === this.loadSeq && serverKey === this.state.serverKey;
    }

    /** Whether an album opened (or a target chosen) is still the last one, on the server still chosen. */
    private stillOpen(seq: number, serverKey: string): boolean {
        return this.mounted && seq === this.openSeq && serverKey === this.state.serverKey;
    }

    /** The server chosen, when it is the one remote was listed by; null otherwise. */
    private serverOf(remote: ServerAlbum): MediaServer | null {
        const server = this.server;
        return server && server.key === remote.server ? server : null;
    }

    /** Lists the albums of the chosen server; an answer that arrives after another load began, or for another server, is dropped. */
    private async load(): Promise<void> {
        const seq = ++this.loadSeq;
        ++this.openSeq;
        this.state.rows = [];
        this.state.open = null;
        const server = this.server;
        if (!server || server.state !== "ready") return;
        try {
            const list = await this.mediaOdoo.remoteAlbums(server);
            if (!this.current(seq, server.key)) return;
            this.state.rows = list.map(({ remote, summary }) => ({
                remote,
                label: labelText(summary ?? onlyOnOdoo()),
                size: gib(remote.totalSize, getCurrentLocale()),
            }));
        } catch (e) {
            if (!this.current(seq, server.key)) return;
            warn("list", e);
            this.state.status = mediaErrorText(e);
        }
    }

    /** Another server: the list and the album opened for the previous one are closed. */
    async onServer(ev: Event): Promise<void> {
        this.state.serverKey = (ev.target as HTMLSelectElement).value;
        setLastServer(this.state.serverKey);
        this.state.status = "";
        await this.load();
    }

    async onOpen(remote: ServerAlbum): Promise<void> {
        const server = this.serverOf(remote);
        if (!server) return;
        const seq = ++this.openSeq;
        this.state.open = remote;
        this.state.targets = [];
        this.state.chosen = 0;
        this.state.free = null;
        try {
            const targets = await this.mediaOdoo.downloadTargets(server, remote);
            if (!this.stillOpen(seq, server.key)) return;
            this.state.targets = targets;
            await this.readFree(seq, server.key);
        } catch (e) {
            warn("targets", e);
        }
    }

    async onTarget(index: number): Promise<void> {
        const seq = ++this.openSeq;
        this.state.chosen = index;
        await this.readFree(seq, this.state.serverKey);
    }

    /** The free space of the chosen target's root, null when unknown; dropped when another album or target was chosen meanwhile. */
    private async readFree(seq: number, serverKey: string): Promise<void> {
        const tg = this.state.targets[this.state.chosen];
        if (!tg) return;
        let free: number | null = null;
        try {
            const rootId = tg.kind === "new" ? tg.rootId : (await this.mediaLibraryStore.getAlbum(tg.albumId))?.rootId;
            const root = rootId ? await this.mediaLibraryStore.getRoot(rootId) : null;
            free = root ? await this.mediaImport.freeSpace(root) : null;
        } catch {
            free = null;
        }
        if (this.stillOpen(seq, serverKey)) this.state.free = free;
    }

    onClose(): void {
        ++this.openSeq;
        this.state.open = null;
    }

    /**
     * Downloads the album opened through the server that listed it; refused
     * when that server is no longer the one chosen. Its answer writes
     * nothing once another server is chosen, and closes the album only
     * while it is still the one opened.
     */
    async onDownload(): Promise<void> {
        const open = this.state.open;
        const tg = this.state.targets[this.state.chosen];
        if (!open || !tg || this.state.busy) return;
        const server = this.serverOf(open);
        if (!server) {
            this.state.open = null;
            this.state.status = t("media.odoo.server_changed");
            return;
        }
        const seq = this.openSeq;
        this.state.busy = true;
        try {
            const out = await this.mediaOdoo.download(server, open, tg);
            if (!this.mounted || server.key !== this.state.serverKey) return;
            this.state.status = out.files ? t("media.odoo.download.queued", { n: out.files }) : t("media.odoo.download.nothing");
            if (this.stillOpen(seq, server.key)) this.state.open = null;
        } catch (e) {
            warn("download", e);
            if (this.mounted && server.key === this.state.serverKey) this.state.status = mediaErrorText(e);
        } finally {
            this.state.busy = false;
        }
    }

    onTransfers(): void {
        this.eventBus.trigger(Events.ROUTER_NAVIGATION, { url: "/media/transfers" });
    }
}

function onlyOnOdoo(): AlbumSummary {
    return { label: "only_on_odoo", synced: 0, toSend: 0, toDownload: 0, conflicts: 0, removedInOdoo: 0, unchecked: 0, refused: 0, sendBytes: 0, downloadBytes: 0 };
}
