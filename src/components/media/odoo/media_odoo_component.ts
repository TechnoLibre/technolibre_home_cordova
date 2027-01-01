import { onMounted, onWillUnmount, useState, xml } from "@odoo/owl";
import { LocalNotifications } from "@capacitor/local-notifications";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { getCurrentLocale, t } from "../../../i18n";
import { Events } from "../../../constants/events";
import { HeadingComponent } from "../../heading/heading_component";
import { MediaShareSheetComponent } from "./media_share_sheet_component";
import { mediaSyncAvailable } from "../../../plugins/mediaSyncPlugin";
import { writableRoots } from "../../../services/media/mediaImportService";
import { DEFAULT_SHARING, mediaErrorOf, type Sharing } from "../../../services/media/odoo/mediaOdooApi";
import { lastServer, setLastServer } from "../../../services/media/odoo/mediaOdooPrefs";
import type { AlbumOdooView, MediaOdooEvent, SendChoice } from "../../../services/media/odoo/mediaOdooService";
import type { MediaServer } from "../../../services/media/odoo/mediaOdooServers";
import { gib, jobReasonText, labelText, mediaErrorText, spaceText } from "../../../services/media/odoo/mediaOdooText";

/** Under this many bytes of files not hashed yet, the page checks them on open; above, by its button. */
export const AUTO_CHECK_BYTES = 1_073_741_824;

const NOTIFY_ASKED_KEY = "media.odoo.notifyAsked";

interface Row {
    name: string;
    uri: string;
    index: number;
}

/**
 * The share sheet open: create (a first send), change (a linked album's
 * sharing) or same (an album of the same name shared beyond my devices,
 * or a linked album whose sharing was never confirmed, shown before it
 * takes files); serverKey is the server it opened on, resend the files
 * removed in Odoo the send takes again.
 */
interface Sheet {
    mode: "create" | "change" | "same";
    sharing: Sharing;
    serverKey: string;
    linkTo?: number;
    resend?: string[];
}

interface OdooPageState {
    phase: "loading" | "android_only" | "removed" | "no_server" | "server";
    servers: MediaServer[];
    serverKey: string;
    view: AlbumOdooView | null;
    writable: boolean;
    status: string;
    sheet: Sheet | null;
    refusedIds: number[];
    confirm: Row | null;
    hashing: { done: number; total: number } | null;
    progress: { done: number; total: number } | null;
    busy: boolean;
    notifyNote: boolean;
}

/** Whether e is the error of that name (the service's classes, matched as mediaErrorText does). */
function isError(e: unknown, name: string): boolean {
    return e instanceof Error && e.name === name;
}

function warn(what: string, e: unknown): void {
    console.warn(`[media odoo] ${what} failed:`, e instanceof Error ? e.name : typeof e);
}

/**
 * The Odoo page of an album (`/media/album/:id/odoo`): its state on a
 * paired server, the server's space, sending it with the sharing chosen
 * at that moment, and changing that sharing.
 *
 * The page shows nothing but why when there is no way to act: off
 * Android, a -PnoMediaOdoo build (« Retiré de cette version »), no server,
 * or a server that cannot take albums (to pair, its key unusable, no
 * media module, no right, out of reach). With several ready servers the
 * person chooses one, remembered for the next visit.
 *
 * On a ready server it shows the album's label and counts, the space used
 * and the quota (with what is missing for this send, the send still
 * allowed: the server decides), then the actions. Files not hashed yet are
 * checked on open when they total under AUTO_CHECK_BYTES, otherwise by
 * « Vérifier les fichiers ». The first send of an album opens the sharing
 * sheet; a linked album sends at once, unless it is mine, shared beyond
 * my devices, and its sharing was never confirmed (a download linked it,
 * or the server holds another sharing than the one confirmed; a send the
 * service stops for that reads the album again); an album of mine with the
 * same name already on Odoo is offered instead of a twin. When either is
 * shared beyond my devices its sharing opens first, to confirm or change
 * before a file goes. A sharing change the server keeps otherwise is said
 * as such (no file goes with a change), and the page shows what it kept. Each answer, sheet and action
 * belongs to the server it was made for: an answer of a server left (a
 * view, a send, a download) writes nothing, a switch closes the sheet and
 * the confirmation, and a send or a share goes to the server of the view
 * shown. A recipient sees who shares and may send only with the
 * right to add. Conflicts are listed (nothing is overwritten), so are the
 * files Odoo never takes or skipped on a send, with their reason (they
 * leave the album « à jour »), and a file removed in Odoo can be sent
 * again or, in a folder held with write, deleted here after a
 * confirmation. The first send asks the notification right once: without
 * it the service's notices show only in the app, and the page says so.
 * « Télécharger les nouveautés », on a linked album in a folder held with
 * write, fetches the files Odoo has and the phone lacks.
 */
export class MediaOdooComponent extends EnhancedComponent {
    static components = { HeadingComponent, MediaShareSheetComponent };

    static template = xml`
      <div class="media-odoo" id="media-odoo">
        <HeadingComponent title="t('media.odoo.title')" breadcrumbs="breadcrumbs"/>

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
          <p t-elif="server.state === 'key_unusable'" id="media-odoo-key" class="media-odoo__note" t-esc="t('media.odoo.key_unusable')"/>
          <p t-elif="server.state === 'no_module'" class="media-odoo__note" t-esc="t('media.odoo.no_module')"/>
          <p t-elif="server.state === 'no_access'" class="media-odoo__note" t-esc="t('media.odoo.no_access')"/>
          <p t-elif="server.state === 'unknown'" class="media-odoo__note" t-esc="t('media.odoo.unknown')"/>
          <t t-elif="state.view">
            <p t-if="server.renewSoon" class="media-odoo__warn" t-esc="t('media.odoo.renew_soon')"/>
            <p id="media-odoo-label" class="media-odoo__label" t-esc="label"/>
            <p id="media-odoo-counts" class="media-odoo__counts" t-esc="counts"/>
            <p t-if="state.view.space" id="media-odoo-space" class="media-odoo__space" t-esc="space"/>
            <p t-if="missing" class="media-odoo__warn" t-esc="missing"/>

            <p t-if="recipient" class="media-odoo__where" t-esc="sharedBy"/>
            <p t-if="recipient and !canSend" class="media-odoo__note" t-esc="t('media.odoo.recipient_read')"/>

            <div class="media-odoo__actions">
              <button t-if="canSend and plan.files.length" type="button" id="media-odoo-send"
                      class="media-odoo__btn media-odoo__btn--primary" t-att-disabled="state.busy"
                      t-on-click="onSend" t-esc="sendLabel"/>
              <button t-if="canSend and state.view.sameName and plan.files.length" type="button" id="media-odoo-send-same"
                      class="media-odoo__btn" t-att-disabled="state.busy" t-on-click="onSendSame"
                      t-esc="t('media.odoo.send_same', { name: state.view.sameName.name })"/>
              <button t-if="linked and state.writable and state.view.summary.toDownload" type="button" id="media-odoo-download"
                      class="media-odoo__btn" t-att-disabled="state.busy" t-on-click="onDownloadNew"
                      t-esc="downloadLabel"/>
              <button t-if="unhashed.length" type="button" id="media-odoo-check" class="media-odoo__btn"
                      t-att-disabled="state.hashing !== null" t-on-click="onCheck" t-esc="t('media.odoo.check')"/>
            </div>
            <p t-if="state.hashing" class="media-odoo__note" role="status"
               t-esc="t('media.odoo.checking', { done: state.hashing.done, total: state.hashing.total })"/>
            <p id="media-odoo-status" class="media-odoo__status" role="status" t-esc="state.status"/>
            <p t-if="state.notifyNote" class="media-odoo__note" t-esc="t('media.odoo.notify_refused')"/>

            <div t-if="state.progress" id="media-odoo-progress" class="media-odoo__progress" role="status">
              <span t-esc="t('media.odoo.progress', { done: state.progress.done, total: state.progress.total })"/>
              <progress t-att-max="state.progress.total || 1" t-att-value="state.progress.done"/>
              <button type="button" id="media-odoo-transfers" class="media-odoo__btn" t-on-click="onTransfers"
                      t-esc="t('media.odoo.see_transfers')"/>
            </div>

            <section t-if="conflicts.length" class="media-odoo__list">
              <h2 class="media-odoo__heading" t-esc="t('media.odoo.conflicts')"/>
              <ul><li t-foreach="conflicts" t-as="r" t-key="r.index" t-esc="r.name"/></ul>
            </section>

            <section t-if="refusedRows.length" id="media-odoo-refused" class="media-odoo__list">
              <h2 class="media-odoo__heading" t-esc="t('media.odoo.refused_list')"/>
              <ul><li t-foreach="refusedRows" t-as="r" t-key="r.index" t-esc="r.text"/></ul>
            </section>

            <section t-if="removedRows.length" class="media-odoo__list">
              <h2 class="media-odoo__heading" t-esc="t('media.odoo.removed_list')"/>
              <ul>
                <li t-foreach="removedRows" t-as="r" t-key="r.index" class="media-odoo__row">
                  <span class="media-odoo__name" t-esc="r.name"/>
                  <button t-if="canSend" type="button" class="media-odoo__btn" t-att-id="'media-odoo-resend-' + r.index"
                          t-att-aria-label="t('media.odoo.resend_named', { name: r.name })"
                          t-on-click="() => this.onResend(r)" t-esc="t('media.odoo.resend')"/>
                  <button t-if="state.writable" type="button" class="media-odoo__btn" t-att-id="'media-odoo-delete-' + r.index"
                          t-att-aria-label="t('media.odoo.delete_named', { name: r.name })"
                          t-on-click="() => this.onAskDelete(r)" t-esc="t('media.odoo.delete_here')"/>
                </li>
              </ul>
            </section>

            <div t-if="state.confirm" class="media-odoo__confirm" role="alertdialog" aria-labelledby="media-odoo-confirm-text">
              <p id="media-odoo-confirm-text" t-esc="t('media.odoo.delete_confirm', { name: state.confirm.name })"/>
              <div class="media-odoo__actions">
                <button type="button" id="media-odoo-delete-cancel" class="media-odoo__btn" t-on-click="onCancelDelete"
                        t-esc="t('media.odoo.share.cancel')"/>
                <button type="button" id="media-odoo-delete-confirm" class="media-odoo__btn media-odoo__btn--primary"
                        t-on-click="onDelete" t-esc="t('media.odoo.delete_do')"/>
              </div>
            </div>

            <section t-if="linked and !recipient" class="media-odoo__list">
              <p class="media-odoo__where" t-esc="sharingText"/>
              <button type="button" id="media-odoo-share" class="media-odoo__btn" t-on-click="onChangeSharing"
                      t-esc="t('media.odoo.share.title_change')"/>
            </section>

            <MediaShareSheetComponent t-if="state.sheet" t-key="state.sheet.serverKey" sharing="state.sheet.sharing" mode="state.sheet.mode"
                                      refusedIds="state.refusedIds" searchUsers.bind="searchUsers"
                                      onConfirm.bind="onSheetConfirm" onCancel.bind="onSheetCancel"/>
          </t>
        </t>
      </div>
    `;

    declare state: OdooPageState;
    readonly t = t;
    private albumId = "";
    private mounted = false;
    /** Counts the loads, so that only the last one's answer is shown. */
    private loadSeq = 0;
    private readonly onEvent = (e: MediaOdooEvent) => this.event(e);

    get breadcrumbs(): Array<{ label: string; url: string }> {
        const album = this.state.view?.album;
        return [
            { label: t("nav.home"), url: "/" },
            { label: t("media.title"), url: "/media" },
            { label: album?.name ?? t("media.title"), url: `/media/album/${this.albumId}` },
        ];
    }

    get server(): MediaServer {
        return this.state.servers.find((s) => s.key === this.state.serverKey) ?? this.state.servers[0];
    }

    get label(): string {
        return this.state.view ? labelText(this.state.view.summary) : "";
    }

    get counts(): string {
        const s = this.state.view?.summary;
        return s ? t("media.odoo.counts", { synced: s.synced, send: s.toSend, download: s.toDownload }) : "";
    }

    get space(): string {
        const sp = this.state.view?.space;
        return sp ? spaceText(sp, getCurrentLocale()) : "";
    }

    get plan() {
        return this.state.view ? this.mediaOdoo.planSend(this.state.view) : { files: [], skipped: [], bytes: 0 };
    }

    /** What the quota lacks for this send, "" when it fits or has no limit. */
    get missing(): string {
        const sp = this.state.view?.space;
        if (!sp || sp.quota === 0) return "";
        const short = sp.used + this.plan.bytes - sp.quota;
        return short > 0 ? t("media.odoo.space_short", { missing: gib(short, getCurrentLocale()) }) : "";
    }

    get sendLabel(): string {
        const p = this.plan;
        return t("media.odoo.send", { n: p.files.length, size: gib(p.bytes, getCurrentLocale()) });
    }

    get downloadLabel(): string {
        const s = this.state.view?.summary;
        return s ? t("media.odoo.download_new", { n: s.toDownload, size: gib(s.downloadBytes, getCurrentLocale()) }) : "";
    }

    get linked(): boolean {
        const l = this.state.view?.link;
        return !!l && l.remoteId !== null && !l.gone && !!this.state.view?.state;
    }

    get recipient(): boolean {
        return this.linked && this.state.view?.state?.album.isOwner === false;
    }

    /** The owner sends; a recipient only with the right to add. */
    get canSend(): boolean {
        if (!this.recipient) return true;
        return this.state.view?.state?.album.sharing.right === "add";
    }

    get sharedBy(): string {
        const a = this.state.view?.state?.album;
        if (!a) return "";
        return t("media.odoo.shared_by", { owner: a.owner.name, right: t(`media.odoo.share.right_${a.sharing.right}`) });
    }

    get sharingText(): string {
        const s = this.state.view?.state?.album.sharing ?? this.state.view?.link?.sharing;
        if (!s) return "";
        return t("media.odoo.sharing_now", {
            scope: t(`media.odoo.share.scope_${s.scope}`),
            right: t(`media.odoo.share.right_${s.right}`),
            mode: t(`media.odoo.share.mode_${s.mode}`),
        });
    }

    private rows(status: string): Row[] {
        const files = this.state.view?.files ?? [];
        const out: Row[] = [];
        files.forEach((f) => {
            if (f.status === status && f.local) out.push({ name: f.local.name, uri: f.local.uri, index: out.length });
        });
        return out;
    }

    get conflicts(): Row[] {
        return this.rows("conflict");
    }

    get removedRows(): Row[] {
        return this.rows("removed_in_odoo");
    }

    /** The files here that Odoo never takes, each with its reason: « b:c.mp3 — Odoo refuses this file name ». */
    get refusedRows(): Array<{ index: number; text: string }> {
        const out: Array<{ index: number; text: string }> = [];
        for (const f of this.state.view?.files ?? []) {
            if (f.status !== "refused" || !f.local || !f.refusal) continue;
            out.push({ index: out.length, text: `${f.local.name} — ${jobReasonText(f.refusal)}` });
        }
        return out;
    }

    /** Local files whose hash is not known yet, with their sizes. */
    get unhashed(): Array<{ size: number }> {
        return (this.state.view?.files ?? [])
            .filter((f) => f.local && f.local.sha256 === null && f.local.size !== null)
            .map((f) => ({ size: f.local?.size ?? 0 }));
    }

    setup() {
        this.state = useState<OdooPageState>({
            phase: "loading", servers: [], serverKey: "", view: null, writable: false, status: "", sheet: null,
            refusedIds: [], confirm: null, hashing: null, progress: null, busy: false, notifyNote: false,
        });
        onMounted(() => {
            this.mounted = true;
            this.albumId = this.router.getRouteParams(window.location.pathname).get("id") ?? "";
            void this.start();
        });
        onWillUnmount(() => {
            this.mounted = false;
            this.mediaOdoo?.listeners.delete(this.onEvent);
            this.mediaOdoo?.cancelHashing();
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
            this.mediaOdoo.listeners.add(this.onEvent);
            const album = await this.mediaLibraryStore.getAlbum(this.albumId);
            const root = album ? await this.mediaLibraryStore.getRoot(album.rootId) : null;
            this.state.writable = root !== null && writableRoots([root]).length === 1;
            const servers = await this.mediaOdoo.servers();
            if (!this.mounted) return;
            if (!servers.length) {
                this.state.phase = "no_server";
                return;
            }
            const last = lastServer();
            const pick = servers.find((s) => s.key === last) ?? servers.find((s) => s.state === "ready") ?? servers[0];
            this.state.servers = servers;
            this.state.serverKey = pick.key;
            this.state.phase = "server";
            await this.load(true);
        } catch (e) {
            warn("open", e);
            this.state.status = t("media.odoo.failed");
        }
    }

    /** Whether a load is still the last one, for the server still chosen. */
    private current(seq: number, serverKey: string): boolean {
        return this.mounted && seq === this.loadSeq && serverKey === this.state.serverKey;
    }

    /**
     * Reads the view of the chosen server; on open, checks small unhashed
     * albums. An answer that arrives after another load began, or for a
     * server no longer chosen, is dropped.
     */
    private async load(open = false): Promise<void> {
        const seq = ++this.loadSeq;
        const server = this.server;
        this.state.view = null;
        if (!server || server.state !== "ready") return;
        try {
            const v = await this.mediaOdoo.view(this.albumId, server);
            if (!this.current(seq, server.key)) return;
            this.state.view = v;
            const bytes = this.unhashed.reduce((n, f) => n + f.size, 0);
            if (open && this.unhashed.length && bytes < AUTO_CHECK_BYTES) await this.check();
        } catch (e) {
            if (!this.current(seq, server.key)) return;
            warn("read state", e);
            this.state.status = mediaErrorText(e);
        }
    }

    /** Another server: what was open for the previous one (sheet, refused users, confirmation, status) is closed. */
    async onServer(ev: Event): Promise<void> {
        this.state.serverKey = (ev.target as HTMLSelectElement).value;
        setLastServer(this.state.serverKey);
        this.state.sheet = null;
        this.state.refusedIds = [];
        this.state.confirm = null;
        this.state.status = "";
        this.state.progress = null;
        await this.load(true);
    }

    /** The server of the view shown, when it is still the one chosen; null otherwise. */
    private get viewServer(): MediaServer | null {
        const v = this.state.view;
        return v && v.server.key === this.state.serverKey ? v.server : null;
    }

    onCheck(): void {
        void this.check();
    }

    private async check(): Promise<void> {
        if (this.state.hashing) return;
        this.state.hashing = { done: 0, total: this.unhashed.length };
        try {
            await this.mediaOdoo.hashAlbum(this.albumId, (done, total) => {
                if (this.mounted) this.state.hashing = { done, total };
            });
        } catch (e) {
            warn("hash", e);
        } finally {
            this.state.hashing = null;
        }
        if (this.mounted) await this.load();
    }

    onSend(): void {
        const server = this.viewServer;
        if (!server) return;
        if (this.linked && this.state.view?.link) {
            this.sendLinked(server);
            return;
        }
        this.state.refusedIds = [];
        this.state.sheet = { mode: "create", sharing: { ...DEFAULT_SHARING }, serverKey: server.key };
    }

    /** Sends through the link shown: at once, or after its unconfirmed sharing is shown and confirmed. */
    private sendLinked(server: MediaServer, resend?: string[]): void {
        const link = this.state.view?.link;
        if (!link) return;
        if (!link.sharingUnconfirmed || link.remoteId === null) {
            void this.send({ link }, resend);
            return;
        }
        const s = this.state.view?.state?.album.sharing ?? link.sharing;
        this.state.refusedIds = [];
        this.state.sheet = {
            mode: "same", sharing: { ...s, userIds: [...s.userIds] }, serverKey: server.key, linkTo: link.remoteId, resend,
        };
    }

    /** Sends into my album of the same name: at once when it stays on my devices, else after its sharing is shown and confirmed. */
    onSendSame(): void {
        const server = this.viewServer;
        const same = this.state.view?.sameName;
        if (!server || !same) return;
        if (same.sharing.scope === "devices") {
            void this.send({ linkTo: same.id });
            return;
        }
        this.state.refusedIds = [];
        this.state.sheet = {
            mode: "same", sharing: { ...same.sharing, userIds: [...same.sharing.userIds] }, serverKey: server.key, linkTo: same.id,
        };
    }

    onResend(r: Row): void {
        const server = this.viewServer;
        if (server) this.sendLinked(server, [r.name]);
    }

    onChangeSharing(): void {
        const server = this.viewServer;
        if (!server) return;
        const s = this.state.view?.state?.album.sharing ?? this.state.view?.link?.sharing ?? DEFAULT_SHARING;
        this.state.refusedIds = [];
        this.state.sheet = { mode: "change", sharing: { ...s, userIds: [...s.userIds] }, serverKey: server.key };
    }

    /** Users of the server the sheet opened on. */
    async searchUsers(term: string): Promise<Array<{ id: number; name: string }>> {
        const server = this.viewServer;
        if (!server || server.key !== this.state.sheet?.serverKey) return [];
        return this.mediaOdoo.searchUsers(server, term);
    }

    onSheetCancel(): void {
        this.state.sheet = null;
    }

    /** Confirms the sheet, only on the server it opened on: a sheet of another server does nothing, nor does an answer after a switch. */
    async onSheetConfirm(sharing: Sharing): Promise<void> {
        const sheet = this.state.sheet;
        if (!sheet) return;
        this.state.sheet = null;
        const server = this.viewServer;
        if (!server || server.key !== sheet.serverKey) {
            this.state.status = t("media.odoo.server_changed");
            return;
        }
        if (sheet.mode === "create") {
            await this.send({ sharing }, undefined, sheet);
            return;
        }
        if (sheet.mode === "same" && sheet.linkTo !== undefined) {
            await this.send({ linkTo: sheet.linkTo, sharing }, sheet.resend, sheet);
            return;
        }
        const link = this.state.view?.link;
        if (!link) return;
        try {
            await this.mediaOdoo.share(server, link, sharing);
            if (this.still(sheet.serverKey)) await this.load();
        } catch (e) {
            if (!this.still(sheet.serverKey)) {
                warn("share", e);
                return;
            }
            if (isError(e, "SharingNotAppliedError")) {
                // The server kept another sharing, now stored: the view read again shows it
                warn("share", e);
                this.state.status = t("media.odoo.share_change_not_applied");
                await this.load();
                return;
            }
            this.refused(e, sheet, sharing);
        }
    }

    /** A refusal of chosen users reopens the sheet with them marked; any other is said in the status line. */
    private refused(e: unknown, sheet: Sheet, sharing: Sharing): void {
        warn("share", e);
        const m = mediaErrorOf(e);
        const ids = m?.extra.ids;
        if (m?.code === "bad_request" && m.extra.field === "share_user_ids" && Array.isArray(ids)
            && sheet.serverKey === this.state.serverKey) {
            this.state.refusedIds = ids.filter((x): x is number => typeof x === "number");
            this.state.sheet = { ...sheet, sharing };
            return;
        }
        this.state.status = mediaErrorText(e);
    }

    /** Asks the notification right once, before the first send; a refusal does not block. */
    private async askNotifications(): Promise<void> {
        try {
            if (localStorage.getItem(NOTIFY_ASKED_KEY)) return;
            localStorage.setItem(NOTIFY_ASKED_KEY, "1");
            const { display } = await LocalNotifications.checkPermissions();
            if (display === "granted") return;
            const asked = display === "prompt" || display === "prompt-with-rationale"
                ? (await LocalNotifications.requestPermissions()).display : display;
            if (asked !== "granted" && this.mounted) this.state.notifyNote = true;
        } catch {
            // Not asked: the transfers page shows every state anyway
        }
    }

    /** Whether serverKey is still the server chosen on the page still shown: what answers for another writes nothing. */
    private still(serverKey: string): boolean {
        return this.mounted && serverKey === this.state.serverKey;
    }

    /** Sends through the server of the view shown, the one choice was made on; an answer after a switch writes nothing. */
    private async send(choice: SendChoice, resend?: string[], sheet?: Sheet): Promise<void> {
        const server = this.viewServer;
        if (this.state.busy || !server) return;
        this.state.busy = true;
        this.state.status = "";
        try {
            await this.askNotifications();
            const { plan } = await this.mediaOdoo.send(this.albumId, server, choice, resend);
            if (!this.still(server.key)) return;
            this.state.status = plan.files.length ? t("media.odoo.sent", { n: plan.files.length }) : t("media.odoo.nothing_to_send");
            if (plan.files.length) this.state.progress = { done: 0, total: plan.files.length };
            await this.load();
        } catch (e) {
            if (this.still(server.key) && sheet && "sharing" in choice && choice.sharing) this.refused(e, sheet, choice.sharing);
            else {
                warn("send", e);
                if (this.still(server.key)) this.state.status = mediaErrorText(e);
            }
            // The service stored the sharing as unconfirmed: with the view read again, the next send opens it first
            if (this.still(server.key) && isError(e, "SharingNotConfirmedError")) await this.load();
        } finally {
            this.state.busy = false;
        }
    }

    /** Downloads into this album the files Odoo has and the phone lacks; an answer after a switch writes nothing. */
    async onDownloadNew(): Promise<void> {
        const v = this.state.view;
        const remote = v?.state?.album;
        const server = this.viewServer;
        if (!v || !remote || !server || this.state.busy) return;
        this.state.busy = true;
        this.state.status = "";
        try {
            const out = await this.mediaOdoo.download(server, { ...remote, server: v.server.key }, { kind: "linked", albumId: v.album.id, rootName: "", name: v.album.name });
            if (!this.still(server.key)) return;
            this.state.status = out.files ? t("media.odoo.download.queued", { n: out.files }) : t("media.odoo.download.nothing");
            if (out.files) this.state.progress = { done: 0, total: out.files };
        } catch (e) {
            warn("download", e);
            if (this.still(server.key)) this.state.status = mediaErrorText(e);
        } finally {
            this.state.busy = false;
        }
    }

    onAskDelete(r: Row): void {
        this.state.confirm = r;
    }

    onCancelDelete(): void {
        this.state.confirm = null;
    }

    async onDelete(): Promise<void> {
        const r = this.state.confirm;
        const album = this.state.view?.album;
        this.state.confirm = null;
        if (!r || !album) return;
        try {
            await this.mediaOdoo.deleteLocal(r.uri);
            await this.mediaLibrary.rescanRoot(album.rootId);
            await this.load();
        } catch (e) {
            warn("delete", e);
            this.state.status = t("media.odoo.delete_failed");
        }
    }

    onTransfers(): void {
        this.eventBus.trigger(Events.ROUTER_NAVIGATION, { url: "/media/transfers" });
    }

    /** A progress or a batch's end of the album shown: its remote id on the server of the view, never the same id on another one. */
    private event(e: MediaOdooEvent): void {
        const link = this.state.view?.link;
        const remoteId = link?.remoteId;
        if (!this.mounted || !link || remoteId === null || remoteId === undefined) return;
        if (e.kind === "progress" && e.data.server === link.server && e.data.albumId === remoteId) {
            this.state.progress = { done: e.data.done, total: e.data.total };
        } else if (e.kind === "batch" && "albumId" in e.data && e.data.server === link.server && e.data.albumId === remoteId) {
            this.state.progress = null;
            void this.load();
        }
    }
}
