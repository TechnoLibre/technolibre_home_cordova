import { onMounted, onWillUnmount, useState, xml } from "@odoo/owl";
import { Capacitor } from "@capacitor/core";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { Events } from "../../../constants/events";
import { t } from "../../../i18n";
import { HeadingComponent } from "../../heading/heading_component";
import type { HeadingAction } from "../../heading/heading_actions";
import { scanDoneText, scanPhaseText, scanStatusText } from "../roots/media_roots_component";
import { mediaSyncAvailable } from "../../../plugins/mediaSyncPlugin";
import { mediaLibraryAvailable } from "../../../plugins/mediaLibraryPlugin";
import { albumMatches } from "../../../services/media/mediaIndex";
import { albumMeta } from "../../../services/media/mediaFormat";
import { writableRoots } from "../../../services/media/mediaImportService";
import type { ScanState } from "../../../services/media/mediaLibraryService";
import type { MediaAlbum } from "../../../services/media/mediaLibraryStore";

/** An album as the list shows it. */
interface AlbumRow {
    album: MediaAlbum;
    /** The cover as the WebView loads it, null when the album has none. */
    coverSrc: string | null;
    /** The kind icon shown without a cover: audio only, video only, or both. */
    icon: string;
    meta: string;
}

interface AlbumsState {
    rows: AlbumRow[];
    /** Whether the library holds at least one root. */
    hasRoots: boolean;
    /** Whether a root takes imports: a chosen folder held with write. */
    canImport: boolean;
    loaded: boolean;
    term: string;
    scan: ScanState;
    /** The album count said once a run has ended, "" until then and while a run goes on. */
    done: string;
}

const IDLE: ScanState = { phase: "idle", rootName: null, folders: 0, files: 0, tagsDone: 0, tagsTotal: 0 };

function kindIcon(album: MediaAlbum): string {
    if (album.videoCount === 0) return "🎵";
    if (album.audioCount === 0) return "🎬";
    return "🎞️";
}

function rowOf(album: MediaAlbum): AlbumRow {
    return {
        album,
        coverSrc: album.coverUri ? Capacitor.convertFileSrc(album.coverUri) : null,
        icon: kindIcon(album),
        meta: albumMeta(album),
    };
}

/** Logs a failure by its kind only: a message can carry a URI. */
function warn(what: string, e: unknown): void {
    console.warn(`[media] ${what} failed:`, e instanceof Error ? e.name : typeof e);
}

/**
 * The albums of the media library (`/media`), opened from the home
 * shortcut « Médias ».
 *
 * At mount the page reads the roots and the albums from the store, in the
 * store's order (name, then relative path), subscribes to the library's
 * scan state and calls rescanIfStale. The state drives the live region and
 * disables « Rebalayer » while a run goes; when the phase turns idle the
 * albums are read again. Unmounting unsubscribes.
 *
 * The search filters the albums held in memory on each input event with
 * albumMatches: every word of the folded term must be in the album's
 * search text (folder, root, artists, album tags), in any order.
 *
 * A touch on an album opens `/media/album/<id>`; « Choisir des dossiers »
 * opens the roots page; « Copie interne » and « Par serveur web interne »,
 * shown when a chosen folder is held with write, open the import screen
 * and the drop page's screen. Under them, `#media-import-help` names each
 * way of adding files with its explanation: those two, Android's share
 * menu and the adb push of ERPLibre's TODO › Mobile. Off Android the page
 * says the library exists only in the Android app and calls nothing.
 */
export class MediaAlbumsComponent extends EnhancedComponent {
    static components = { HeadingComponent };

    static template = xml`
      <div class="media-albums" id="media-albums">
        <HeadingComponent title="t('media.title')" breadcrumbs="breadcrumbs" actions="headingActions"/>

        <p t-if="!available" class="media-albums__note" t-esc="t('media.android_only')"/>
        <t t-else="">
          <input t-if="state.rows.length" type="search" id="media-search" class="media-albums__search"
                 t-att-placeholder="t('media.search')" t-att-aria-label="t('media.search')"
                 t-att-value="state.term" t-on-input="onSearch"/>

          <div class="media-albums__actions">
            <button type="button" id="media-open-roots" class="media-albums__btn"
                    t-att-class="{ 'media-albums__btn--primary': state.loaded and !state.hasRoots }"
                    t-on-click="onOpenRoots" t-esc="t('media.albums.open_roots')"/>
            <button t-if="state.hasRoots" type="button" id="media-rescan" class="media-albums__btn"
                    t-att-disabled="state.scan.phase !== 'idle'"
                    t-on-click="onRescan" t-esc="t('media.rescan')"/>
            <button t-if="state.canImport" type="button" id="media-import" class="media-albums__btn"
                    t-on-click="onImport" t-esc="t('media.import.title')"/>
            <button t-if="state.canImport" type="button" id="media-drop" class="media-albums__btn"
                    t-on-click="onDrop" t-esc="t('media.drop.title')"/>
            <button t-if="odoo" type="button" id="media-albums-odoo" data-testid="media-albums-odoo" class="media-albums__btn"
                    t-on-click="onOdoo" t-esc="t('media.albums.odoo')"/>
          </div>
          <p class="sr-only" role="status" t-esc="liveText"/>
          <p class="media-albums__status" t-esc="scanText"/>
          <dl t-if="state.canImport" id="media-import-help" class="media-albums__help">
            <dt t-esc="t('media.import.title')"/>
            <dd t-esc="t('media.import.explain')"/>
            <dt t-esc="t('media.drop.title')"/>
            <dd t-esc="t('media.drop.explain')"/>
            <dt t-esc="t('media.share.help_title')"/>
            <dd t-esc="t('media.share.explain')"/>
            <dt t-esc="t('media.import.adb_title')"/>
            <dd t-esc="t('media.import.adb_explain')"/>
          </dl>

          <ul t-if="shown.length" class="media-albums__list">
            <li t-foreach="shown" t-as="row" t-key="row.album.id">
              <button type="button" class="media-albums__item" t-att-data-album-id="row.album.id"
                      t-on-click="() => this.onOpen(row.album.id)">
                <img t-if="row.coverSrc" class="media-albums__cover" t-att-src="row.coverSrc" alt=""/>
                <span t-else="" class="media-albums__icon" aria-hidden="true" t-esc="row.icon"/>
                <span class="media-albums__text">
                  <span class="media-albums__name" t-esc="row.album.name"/>
                  <span class="media-albums__meta" t-esc="row.meta"/>
                  <span t-if="row.album.artist" class="media-albums__artist" t-esc="row.album.artist"/>
                </span>
                <span t-if="row.album.videoCount > 0" class="media-albums__badge" t-esc="t('media.albums.video')"/>
              </button>
            </li>
          </ul>
          <t t-elif="state.loaded">
            <p t-if="!state.hasRoots" class="media-albums__note" t-esc="t('media.albums.empty_roots')"/>
            <p t-elif="!state.rows.length" class="media-albums__note" t-esc="t('media.albums.empty')"/>
            <p t-else="" class="media-albums__note" t-esc="t('media.albums.no_match', { term: state.term })"/>
          </t>
        </t>
      </div>
    `;

    declare state: AlbumsState;
    readonly available = mediaLibraryAvailable();
    /** Whether « Albums sur Odoo » exists here: Android, where the transfers run. */
    readonly odoo = mediaSyncAvailable();
    private unsubscribe: (() => void) | null = null;

    get breadcrumbs(): Array<{ label: string; url: string }> {
        return [{ label: t("nav.home"), url: "/" }];
    }

    /** The ⋮ menu's page actions: the drop page, whose photo album needs no root. */
    get headingActions(): HeadingAction[] {
        if (!this.available) return [];
        return [{ id: "media-drop", label: t("media.drop.receive_action"), onSelect: () => this.onDrop() }];
    }

    get scanText(): string {
        return scanStatusText(this.state.scan);
    }

    /** The live region's text: the run's phase while it goes on, then the album count. */
    get liveText(): string {
        return this.state.scan.phase === "idle" ? this.state.done : scanPhaseText(this.state.scan);
    }

    /** The rows whose album matches the search term, in the store's order. */
    get shown(): AlbumRow[] {
        const term = this.state.term;
        return term.trim() === "" ? this.state.rows : this.state.rows.filter((r) => albumMatches(r.album, term));
    }

    setup() {
        this.state = useState<AlbumsState>({
            rows: [],
            hasRoots: false,
            canImport: false,
            loaded: false,
            term: "",
            scan: this.available ? this.mediaLibrary.state() : IDLE,
            done: "",
        });
        onMounted(() => {
            if (!this.available) return;
            this.unsubscribe = this.mediaLibrary.subscribe((s) => this.onScanState(s));
            void this.load();
            this.mediaLibrary.rescanIfStale().catch((e: unknown) => warn("rescan", e));
        });
        onWillUnmount(() => {
            this.unsubscribe?.();
            this.unsubscribe = null;
        });
    }

    private onScanState(s: ScanState): void {
        const ended = s.phase === "idle" && this.state.scan.phase !== "idle";
        if (s.phase !== "idle") this.state.done = "";
        this.state.scan = s;
        if (ended) void this.load(true);
    }

    /** Reads the roots and the albums; ended: a run has just ended, so the live region says the album count. */
    private async load(ended = false): Promise<void> {
        try {
            const [roots, albums] = await Promise.all([
                this.mediaLibraryStore.listRoots(),
                this.mediaLibraryStore.listAlbums(),
            ]);
            this.state.hasRoots = roots.length > 0;
            this.state.canImport = writableRoots(roots).length > 0;
            this.state.rows = albums.map(rowOf);
            if (ended && this.state.scan.phase === "idle") this.state.done = scanDoneText(albums.length);
        } catch (e) {
            warn("list albums", e);
        } finally {
            this.state.loaded = true;
        }
    }

    onSearch(ev: Event): void {
        if (ev.target instanceof HTMLInputElement) this.state.term = ev.target.value;
    }

    onOpen(id: string): void {
        this.eventBus.trigger(Events.ROUTER_NAVIGATION, { url: `/media/album/${id}` });
    }

    onOpenRoots(): void {
        this.eventBus.trigger(Events.ROUTER_NAVIGATION, { url: "/options/media" });
    }

    onImport(): void {
        this.eventBus.trigger(Events.ROUTER_NAVIGATION, { url: "/media/import" });
    }

    onDrop(): void {
        this.eventBus.trigger(Events.ROUTER_NAVIGATION, { url: "/media/drop" });
    }

    /** Opens « Albums sur Odoo »: the albums a paired server keeps, to download one. */
    onOdoo(): void {
        this.eventBus.trigger(Events.ROUTER_NAVIGATION, { url: "/media/odoo" });
    }

    onRescan(): void {
        this.mediaLibrary.rescanAll().catch((e: unknown) => warn("rescan", e));
    }
}
