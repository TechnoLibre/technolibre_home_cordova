import { onMounted, onPatched, onWillUnmount, useRef, useState, xml } from "@odoo/owl";
import type { PluginListenerHandle } from "@capacitor/core";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { Events } from "../../../constants/events";
import { getCurrentLocale, t } from "../../../i18n";
import { HeadingComponent } from "../../heading/heading_component";
import { MediaTargetComponent } from "../target/media_target_component";
import { KeepAwakePlugin } from "../../../plugins/keepAwakePlugin";
import { DROP_STOP_REASONS, MediaDrop, mediaDropAvailable } from "../../../plugins/mediaDropPlugin";
import type {
    DropOpened,
    DropRefusedReason,
    DropState,
    DropStopReason,
    DropTarget,
} from "../../../plugins/mediaDropPlugin";
import { renderQr } from "../../../services/card/qrImage";
import {
    DROP_PHOTOS_ROUTE,
    codeText,
    fingerprintLines,
    holdScreen,
    refusedText,
    remainingText,
    stopText,
} from "../../../services/media/mediaDrop";
import { targetOf } from "../../../services/media/mediaImportService";
import type { TargetChoice, TargetRoot } from "../../../services/media/mediaImportService";
import { formatBytes } from "../../../utils/formatBytes";

type DropScreenPhase = "choose" | "opening" | "open" | "stopped";

/** Where the page writes: the phone's photo album, or a music or video album. */
export type DropDest = "photos" | "album";

interface DropScreenState {
    loaded: boolean;
    /** The build carries no drop page server (-PnoMediaDrop). */
    removed: boolean;
    roots: TargetRoot[];
    choice: TargetChoice | null;
    /** The album the route names, when it is one of a writable root: chosen and locked. */
    lockedAlbumId: string | null;
    /** Where the page writes; the route DROP_PHOTOS_ROUTE or an album's route lock it. */
    dest: DropDest;
    /** The route DROP_PHOTOS_ROUTE opened the screen: the photo album, no choice shown. */
    lockedPhotos: boolean;
    phase: DropScreenPhase;
    opened: DropOpened | null;
    qr: string;
    /** The status line: what the page last did. */
    status: string;
    received: number;
    closesAt: number;
    now: number;
    stopReason: DropStopReason | null;
    albumId: string | null;
    notWifi: boolean;
    /** Why the last opening failed, "" otherwise. */
    error: string;
}

const STOP_REASONS: ReadonlySet<string> = new Set(DROP_STOP_REASONS);

/** What the screen says for a rejection of start(), not_wifi and removed aside. */
function rejectText(code: string): string {
    switch (code) {
        case "uri_not_allowed":
        case "denied":
            return t("media.roots.error.denied");
        case "gone":
            return t("media.roots.error.gone");
        case "folder_invalid":
            return t("media.target.new_invalid");
        case "busy":
            return t("media.drop.busy");
        case "storage_denied":
            return t("media.drop.storage_denied");
        default:
            return t("media.drop.failed");
    }
}

function codeOf(e: unknown): string {
    if (typeof e === "object" && e !== null && "code" in e && typeof e.code === "string" && e.code !== "") {
        return e.code;
    }
    return "failed";
}

/** Logs a failure by its kind only: a message can carry an address or a URI. */
function warn(what: string, e: unknown): void {
    console.warn(`[media] ${what} failed:`, e instanceof Error ? e.name : typeof e);
}

/**
 * Media › Par serveur web interne (`/media/drop`; `/media/drop/album/:id`
 * from an album's page, that album chosen and locked; DROP_PHOTOS_ROUTE from
 * the gallery, the photo album chosen and locked): the phone serves a
 * temporary page that a computer's browser uploads to. Until the page
 * opens, media.drop.explain says so and media.drop.intro asks to compare
 * the fingerprint before the code.
 *
 * At mount the screen asks whether the build carries the page (« Retiré de
 * cette version » otherwise, and nothing more), then reads the import
 * targets. Unless the route locks it, a radio group « Où recevoir »
 * chooses the destination: the phone's photo album « Pictures/ERPLibre »
 * (photos only, no folder to choose), or a music or video album, chosen
 * by MediaTargetComponent; it starts on a music or video album when a
 * writable root exists, else on the photo album. A music or video album
 * without a writable root says so and offers the roots page. « Ouvrir la
 * page de dépôt » opens the page, only on that tap. No Wi-Fi is said under
 * the button; a VPN opens the page with a warning; Android 9 or older
 * refusing the storage grant of the photo album is said too.
 *
 * Once open, the screen shows the address (selectable as a whole), its QR
 * code (the address only: a photo of the QR opens nothing without the
 * code), the code in two groups of three, the certificate fingerprint in
 * 4 lines of 8 under the warning about the browser's alert, the network's
 * name when Android gives it, the album it writes into and what it
 * accepts, the countdown to the closing (refreshed each
 * second from closesAt, which each upload moves), a status line (polite
 * live region) and the count of files received, and « Arrêter ». The
 * phone's screen stays on meanwhile (holdScreen).
 *
 * The page's stopped event says why it closed and gives the screen back;
 * when files were received into a music or video album the library is
 * rescanned and « Ouvrir l'album » offered once the album is indexed, and
 * photos received offer « Ouvrir la galerie ». The chooser stays, to open
 * the page again. Leaving the screen stops the page, then gives the screen
 * back. Off Android the screen says the library exists only there.
 */
export class MediaDropComponent extends EnhancedComponent {
    static components = { HeadingComponent, MediaTargetComponent };

    static template = xml`
      <div class="media-drop" id="media-drop-screen">
        <HeadingComponent title="title" breadcrumbs="breadcrumbs"/>

        <p t-if="!platform" class="media-drop__note" t-esc="t('media.android_only')"/>
        <p t-elif="state.removed" id="media-drop-removed" class="media-drop__note" t-esc="t('media.drop.removed')"/>
        <t t-elif="state.loaded">
          <section t-if="state.phase === 'open' and state.opened" id="media-drop-page" class="media-drop__page">
            <p t-if="state.opened.vpn" id="media-drop-vpn" class="media-drop__warning" role="note"
               t-esc="t('media.drop.vpn_warning')"/>
            <h2 class="media-drop__label" t-esc="t('media.drop.address')"/>
            <p id="media-drop-url" class="media-drop__url" t-esc="state.opened.url"/>
            <img t-if="state.qr" id="media-drop-qr" class="media-drop__qr" t-att-src="state.qr"
                 t-att-alt="state.opened.url"/>
            <h2 class="media-drop__label" t-esc="t('media.drop.code')"/>
            <p id="media-drop-code" class="media-drop__code" t-esc="code"/>
            <h2 class="media-drop__label" t-esc="t('media.drop.fingerprint')"/>
            <p class="media-drop__hint" t-esc="t('media.drop.warning')"/>
            <p id="media-drop-fingerprint" class="media-drop__fingerprint">
              <span t-foreach="fingerprint" t-as="line" t-key="line_index" class="media-drop__fp-line" t-esc="line"/>
            </p>
            <p t-if="state.opened.ssid" id="media-drop-ssid" class="media-drop__line" t-esc="ssidText"/>
            <p id="media-drop-receives" class="media-drop__line" t-esc="receivesText"/>
            <p id="media-drop-accepts" class="media-drop__line" t-esc="acceptsText"/>
            <p id="media-drop-remaining" class="media-drop__line" t-esc="remaining"/>
            <p id="media-drop-status" class="media-drop__status" role="status" aria-live="polite"
               t-esc="state.status"/>
            <p id="media-drop-received" class="media-drop__line" t-esc="receivedText"/>
            <div class="media-drop__actions">
              <button type="button" id="media-drop-stop" class="media-drop__btn media-drop__btn--primary"
                      t-on-click="onStop" t-esc="t('media.drop.stop')"/>
            </div>
          </section>

          <t t-else="">
            <p id="media-drop-explain" class="media-drop__intro" t-esc="t('media.drop.explain')"/>
            <p id="media-drop-intro" class="media-drop__intro" t-esc="t('media.drop.intro')"/>
            <section t-if="state.phase === 'stopped' and state.stopReason" class="media-drop__stopped">
              <p id="media-drop-stopped" class="media-drop__status" role="status" tabindex="-1" t-ref="stopped"
                 t-esc="stoppedText"/>
              <p t-if="state.received" class="media-drop__line" t-esc="receivedText"/>
              <div t-if="state.albumId" class="media-drop__actions">
                <button type="button" id="media-drop-open-album" class="media-drop__btn"
                        t-on-click="onOpenAlbum" t-esc="t('media.import.open_album')"/>
              </div>
              <div t-if="photosReceived" class="media-drop__actions">
                <button type="button" id="media-drop-open-gallery" class="media-drop__btn"
                        t-on-click="onOpenGallery" t-esc="t('media.drop.open_gallery')"/>
              </div>
            </section>
            <fieldset t-if="showDest" id="media-drop-dest" class="media-drop__dest">
              <legend class="media-drop__label" t-esc="t('media.drop.dest.title')"/>
              <label class="media-drop__dest-choice">
                <input type="radio" name="media-drop-dest" id="media-drop-dest-photos" value="photos"
                       aria-describedby="media-drop-dest-photos-hint"
                       t-att-checked="state.dest === 'photos'" t-on-change="() => this.onDest('photos')"/>
                <span t-esc="t('media.drop.dest.photos')"/>
              </label>
              <p id="media-drop-dest-photos-hint" class="media-drop__hint" t-esc="t('media.drop.dest.photos_hint')"/>
              <label class="media-drop__dest-choice">
                <input type="radio" name="media-drop-dest" id="media-drop-dest-album" value="album"
                       aria-describedby="media-drop-dest-album-hint"
                       t-att-checked="state.dest === 'album'" t-on-change="() => this.onDest('album')"/>
                <span t-esc="t('media.drop.dest.album')"/>
              </label>
              <p id="media-drop-dest-album-hint" class="media-drop__hint" t-esc="t('media.drop.dest.album_hint')"/>
            </fieldset>
            <p t-if="state.dest === 'photos' and !showDest" id="media-drop-photos-note" class="media-drop__intro"
               t-esc="t('media.drop.dest.photos_hint')"/>
            <t t-if="state.dest === 'album'">
              <t t-if="!state.roots.length">
                <p id="media-drop-no-target" class="media-drop__note" t-esc="t('media.import.no_target')"/>
                <div class="media-drop__actions">
                  <button type="button" id="media-drop-open-roots" class="media-drop__btn"
                          t-on-click="onOpenRoots" t-esc="t('media.albums.open_roots')"/>
                </div>
              </t>
              <MediaTargetComponent t-else="" roots="state.roots" value="state.choice" onChange.bind="onChoice"
                                    lockedAlbumId="state.lockedAlbumId ?? undefined"/>
            </t>
            <div t-if="state.dest === 'photos' or state.roots.length" class="media-drop__actions">
              <button type="button" id="media-drop-open" class="media-drop__btn media-drop__btn--primary"
                      t-att-disabled="!canOpen" t-on-click="onOpen" t-esc="t('media.drop.open')"/>
            </div>
            <p t-if="state.notWifi" id="media-drop-not-wifi" class="media-drop__error" role="alert"
               t-esc="t('media.drop.not_wifi')"/>
            <p t-if="state.error" id="media-drop-error" class="media-drop__error" role="alert" t-esc="state.error"/>
          </t>
        </t>
      </div>
    `;

    declare state: DropScreenState;
    readonly platform = mediaDropAvailable();
    private mounted = false;
    private listener: PluginListenerHandle | null = null;
    private timer: ReturnType<typeof setInterval> | null = null;
    /** Gives the phone's screen back; null while the screen is not held. */
    private release: (() => Promise<void>) | null = null;
    /**
     * The album of the page opening or open, for the rescan at its end: a
     * new album's relPath is known once start() answers it.
     */
    private target: { rootId: string; relPath: string | null } | null = null;
    private focusStopped = false;
    /** The destination of the page opening, open or last stopped. */
    private openedDest: DropDest | null = null;
    private stoppedRef = useRef("stopped");

    get title(): string {
        return this.state.lockedPhotos ? t("media.drop.photos_title") : t("media.drop.title");
    }

    get breadcrumbs(): Array<{ label: string; url: string }> {
        if (this.state.lockedPhotos) {
            return [
                { label: t("nav.home"), url: "/" },
                { label: t("media.drop.gallery_crumb"), url: "/applications/gallery" },
            ];
        }
        return [
            { label: t("nav.home"), url: "/" },
            { label: t("media.title"), url: "/media" },
        ];
    }

    /** The destination is chosen on the screen: no route locks it. */
    get showDest(): boolean {
        return !this.state.lockedPhotos && this.state.lockedAlbumId === null;
    }

    get canOpen(): boolean {
        if (this.state.phase === "opening") return false;
        return this.state.dest === "photos" || this.state.choice !== null;
    }

    /** Photos were received by the page that stopped: the gallery shows them. */
    get photosReceived(): boolean {
        return this.state.phase === "stopped" && this.state.received > 0 && this.openedDest === "photos";
    }

    get receivesText(): string {
        return t("media.drop.receives", { album: this.state.opened?.album ?? "" });
    }

    get acceptsText(): string {
        return this.state.opened?.kind === "photos" ? t("media.drop.accepts.photos") : t("media.drop.accepts.media");
    }

    get code(): string {
        return this.state.opened ? codeText(this.state.opened.code) : "";
    }

    get fingerprint(): string[] {
        return this.state.opened ? fingerprintLines(this.state.opened.fingerprint) : [];
    }

    get ssidText(): string {
        return t("media.drop.network", { ssid: this.state.opened?.ssid ?? "" });
    }

    get remaining(): string {
        return t("media.drop.remaining", { time: remainingText(this.state.closesAt, this.state.now) });
    }

    get receivedText(): string {
        return t("media.drop.received", { count: this.state.received });
    }

    get stoppedText(): string {
        return this.state.stopReason ? stopText(this.state.stopReason) : "";
    }

    setup() {
        this.state = useState<DropScreenState>({
            loaded: false,
            removed: false,
            roots: [],
            choice: null,
            lockedAlbumId: null,
            dest: "album",
            lockedPhotos: window.location.pathname === DROP_PHOTOS_ROUTE,
            phase: "choose",
            opened: null,
            qr: "",
            status: "",
            received: 0,
            closesAt: 0,
            now: Date.now(),
            stopReason: null,
            albumId: null,
            notWifi: false,
            error: "",
        });
        onMounted(() => {
            this.mounted = true;
            if (this.platform) void this.load();
        });
        onPatched(() => {
            if (!this.focusStopped) return;
            this.focusStopped = false;
            this.stoppedRef.el?.focus();
        });
        onWillUnmount(() => {
            this.mounted = false;
            this.stopTimer();
            const listener = this.listener;
            this.listener = null;
            const live = this.state.phase === "opening" || this.state.phase === "open";
            const release = this.takeRelease();
            void (async () => {
                if (live) await MediaDrop.stop().catch((e: unknown) => warn("stop drop page", e));
                if (release) await release().catch((e: unknown) => warn("release screen", e));
                if (listener) await listener.remove().catch((e: unknown) => warn("remove listener", e));
            })();
        });
    }

    private async load(): Promise<void> {
        try {
            const { available } = await MediaDrop.available();
            if (!this.mounted) return;
            if (!available) {
                this.state.removed = true;
                this.state.loaded = true;
                return;
            }
            const listener = await MediaDrop.addListener("dropState", (s) => this.onState(s));
            if (!this.mounted) {
                void listener.remove().catch((e: unknown) => warn("remove listener", e));
                return;
            }
            this.listener = listener;
        } catch (e) {
            warn("drop page", e);
        }
        const id = this.state.lockedPhotos ? "" : (this.router.getRouteParams(window.location.pathname).get("id") ?? "");
        try {
            const roots = await this.mediaImport.targets();
            if (!this.mounted) return;
            this.state.roots = roots;
            for (const r of roots) {
                const album = r.albums.find((a) => a.id === id);
                if (album) {
                    this.state.choice = { kind: "album", root: r.root, album };
                    this.state.lockedAlbumId = album.id;
                    break;
                }
            }
        } catch (e) {
            warn("read targets", e);
        } finally {
            if (this.mounted) {
                this.state.dest = this.state.lockedPhotos || !this.state.roots.length ? "photos" : "album";
                this.state.loaded = true;
            }
        }
    }

    onChoice(c: TargetChoice | null): void {
        this.state.choice = c;
    }

    onDest(dest: DropDest): void {
        if (!this.showDest || this.state.phase === "opening") return;
        this.state.dest = dest;
    }

    async onOpen(): Promise<void> {
        const choice = this.state.choice;
        const dest = this.state.dest;
        if (!this.canOpen || (dest === "album" && !choice)) return;
        this.state.phase = "opening";
        this.state.error = "";
        this.state.notWifi = false;
        this.state.stopReason = null;
        this.state.albumId = null;
        this.state.received = 0;
        this.state.status = "";
        this.openedDest = dest;
        let target: DropTarget;
        if (dest === "album" && choice) {
            this.target = { rootId: choice.root.id, relPath: choice.kind === "album" ? choice.album.relPath : null };
            target = targetOf(choice);
        } else {
            this.target = null;
            target = { photos: true };
        }
        let opened: DropOpened;
        try {
            opened = await MediaDrop.start({ target, lang: getCurrentLocale() });
        } catch (e) {
            if (!this.mounted || this.state.phase !== "opening") return;
            const code = codeOf(e);
            this.state.phase = "choose";
            if (code === "not_wifi") this.state.notWifi = true;
            else if (code === "removed") this.state.removed = true;
            else this.state.error = rejectText(code);
            return;
        }
        // A stopped event that came first, or an unmount, ended this opening
        if (!this.mounted || this.state.phase !== "opening") return;
        if (this.target) this.target = { rootId: this.target.rootId, relPath: opened.relPath };
        this.state.opened = opened;
        this.state.closesAt = opened.closesAt;
        this.state.now = Date.now();
        if (this.state.status === "") this.state.status = t("media.drop.waiting");
        this.state.phase = "open";
        this.startTimer();
        void this.drawQr(opened.url);
        void this.holdScreen();
    }

    private async drawQr(url: string): Promise<void> {
        const out = await renderQr(url);
        if (this.mounted && this.state.opened?.url === url) this.state.qr = out.ok ? out.dataUrl : "";
    }

    /** Keeps the screen on while the page is open; a hold that arrives once it closed is given back at once. */
    private async holdScreen(): Promise<void> {
        let release: () => Promise<void>;
        try {
            release = await holdScreen(KeepAwakePlugin);
        } catch (e) {
            warn("hold screen", e);
            return;
        }
        if (this.mounted && this.state.phase === "open") {
            this.release = release;
        } else {
            await release().catch((e: unknown) => warn("release screen", e));
        }
    }

    private takeRelease(): (() => Promise<void>) | null {
        const release = this.release;
        this.release = null;
        return release;
    }

    private onState(s: DropState): void {
        if (!this.mounted || (this.state.phase !== "opening" && this.state.phase !== "open")) return;
        this.state.received = s.received;
        this.state.closesAt = s.closesAt;
        this.state.now = Date.now();
        const name = s.name ?? "";
        switch (s.state) {
            case "waiting":
                this.state.status = t("media.drop.waiting");
                break;
            case "connected":
            case "saved":
                this.state.status = t("media.drop.connected");
                break;
            case "receiving": {
                const lang = getCurrentLocale();
                this.state.status = t("media.drop.receiving", {
                    name,
                    done: formatBytes(s.bytes ?? 0, lang),
                    size: formatBytes(s.size ?? 0, lang),
                });
                break;
            }
            case "refused":
                this.state.status = `${name} — ${refusedText(s.reason as DropRefusedReason)}`;
                break;
            case "stopped":
                this.onStopped(STOP_REASONS.has(s.reason ?? "") ? (s.reason as DropStopReason) : "failed");
                break;
        }
    }

    private onStopped(reason: DropStopReason): void {
        this.stopTimer();
        this.state.phase = "stopped";
        this.state.stopReason = reason;
        this.state.opened = null;
        this.state.qr = "";
        this.focusStopped = true;
        const release = this.takeRelease();
        if (release) void release().catch((e: unknown) => warn("release screen", e));
        const target = this.target;
        if (this.state.received > 0 && target?.relPath != null) void this.findAlbum(target.rootId, target.relPath);
    }

    /** Rescans after files were received, then offers the album once it is indexed. */
    private async findAlbum(rootId: string, relPath: string): Promise<void> {
        const id = await this.mediaImport.albumAfterRescan(rootId, relPath).catch((e: unknown) => {
            warn("rescan", e);
            return null;
        });
        if (this.mounted && this.state.phase === "stopped") this.state.albumId = id;
    }

    private startTimer(): void {
        this.stopTimer();
        this.timer = setInterval(() => {
            this.state.now = Date.now();
        }, 1000);
    }

    private stopTimer(): void {
        if (this.timer !== null) clearInterval(this.timer);
        this.timer = null;
    }

    onStop(): void {
        MediaDrop.stop().catch((e: unknown) => warn("stop drop page", e));
    }

    onOpenAlbum(): void {
        if (this.state.albumId) {
            this.eventBus.trigger(Events.ROUTER_NAVIGATION, { url: `/media/album/${this.state.albumId}` });
        }
    }

    onOpenGallery(): void {
        this.eventBus.trigger(Events.ROUTER_NAVIGATION, { url: "/applications/gallery" });
    }

    onOpenRoots(): void {
        this.eventBus.trigger(Events.ROUTER_NAVIGATION, { url: "/options/media" });
    }
}
