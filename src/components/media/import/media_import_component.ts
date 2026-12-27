import { onMounted, onPatched, onWillUnmount, useRef, useState, xml } from "@odoo/owl";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { Events } from "../../../constants/events";
import { getCurrentLocale, t } from "../../../i18n";
import { HeadingComponent } from "../../heading/heading_component";
import { MediaTargetComponent } from "../target/media_target_component";
import { scanStatusText } from "../roots/media_roots_component";
import { mediaImportAvailable } from "../../../plugins/mediaImportPlugin";
import type {
    ImportFile,
    ImportProgress,
    ImportResult,
    ImportSource,
    PendingShare,
} from "../../../plugins/mediaImportPlugin";
import { formatBytes } from "../../../utils/formatBytes";
import {
    MediaImportError,
    progressPercent,
    progressText,
    skipText,
} from "../../../services/media/mediaImportService";
import type { TargetChoice, TargetRoot } from "../../../services/media/mediaImportService";
import { droppedText, isShareRoute, watchMediaShares } from "../../../services/media/mediaShare";
import type { ScanState } from "../../../services/media/mediaLibraryService";

type ImportPhase = "choose" | "copying" | "done";

interface ImportState {
    loaded: boolean;
    roots: TargetRoot[];
    choice: TargetChoice | null;
    /** The album the route names, when it is one of a writable root: chosen and locked. */
    lockedAlbumId: string | null;
    source: ImportSource | null;
    picking: boolean;
    phase: ImportPhase;
    progress: ImportProgress | null;
    cancelling: boolean;
    scan: ScanState;
    result: ImportResult | null;
    albumId: string | null;
    /** Why the last pick or copy did not happen, "" otherwise. */
    error: string;
    /** Share mode: why there are no files to import (the share expired or held none), "" otherwise. */
    shareNotice: string;
    /** Share mode: the files the share left out past 500. */
    dropped: number;
}

const IDLE: ScanState = { phase: "idle", rootName: null, folders: 0, files: 0, tagsDone: 0, tagsTotal: 0 };

/** The kind icon of a chosen file, from the MIME type its provider announced. */
function fileIcon(f: ImportFile): string {
    if (f.mime?.startsWith("video/")) return "🎬";
    if (f.mime?.startsWith("audio/")) return "🎵";
    return "📄";
}

/** What the screen says for a rejection of the picker or of the copy. */
export function rejectText(code: string): string {
    switch (code) {
        case "uri_not_allowed":
        case "denied":
            return t("media.roots.error.denied");
        case "gone":
            return t("media.roots.error.gone");
        case "folder_invalid":
            return t("media.target.new_invalid");
        case "busy":
            return t("media.import.busy");
        case "no_picker":
            return t("media.import.no_picker");
        default:
            return t("media.import.failed");
    }
}

/** Logs a failure by its kind only: a message can carry a URI. */
function warn(what: string, e: unknown): void {
    console.warn(`[media] ${what} failed:`, e instanceof Error ? e.name : typeof e);
}

/**
 * Media › Copie interne (`/media/import`, and `/media/import/album/:id`
 * from an album's « Copie interne »): files already on the phone copied
 * into an album. Under the heading, media.import.explain says so.
 *
 * At mount the screen reads the import targets (the writable folder
 * roots and their albums). Without one, it says so and offers the roots
 * page. Otherwise: « Choisir des fichiers » opens Android's picker; the
 * chosen files are listed with their size and kind, under their count and
 * total; MediaTargetComponent chooses the album and shows the free space;
 * « Copier dans l'album » is enabled once files and an album are chosen.
 * On the album route, that album is chosen and locked when it belongs to a
 * writable root.
 *
 * During the copy, a progress bar (by bytes when every size is known,
 * else by files) and its text follow the import's events; « Annuler »
 * stops it at the next buffer. The library's rescan, which follows a copy
 * that saved a file, shows its state on the line below. The result says
 * how many files were copied and left out (or that the copy was
 * cancelled), lists each file left out with its reason, offers « Ouvrir
 * l'album » when the album is indexed, and takes the focus. A rejection
 * returns to the choice and says why; the source stays chosen.
 *
 * Share mode (`/media/import/share`, opened by receiveMediaShare): the
 * files are those of the share another app sent, taken once with
 * takePendingShare(), and there is neither « Choisir des fichiers » nor
 * media.import.explain. A share no longer there says media.share.expired,
 * one without a file media.share.refused, and the files left out past 500
 * are said. A new share while the screen is shown reloads its files
 * (watchMediaShares), the previous source forgotten; during a copy, once
 * the copy ends.
 *
 * Leaving the screen asks nothing: a copy under way is cancelled and the
 * source forgotten; a copy that ends afterwards changes nothing here. Off
 * Android the screen says the library exists only in the Android app.
 */
export class MediaImportComponent extends EnhancedComponent {
    static components = { HeadingComponent, MediaTargetComponent };

    static template = xml`
      <div class="media-import" id="media-import-screen">
        <HeadingComponent title="title" breadcrumbs="breadcrumbs"/>
        <p t-if="available and !shareMode" id="media-import-intro" class="media-import__note" t-esc="t('media.import.explain')"/>

        <p t-if="!available" class="media-import__note" t-esc="t('media.android_only')"/>
        <t t-elif="state.loaded and !state.roots.length">
          <p id="media-import-no-target" class="media-import__note" t-esc="t('media.import.no_target')"/>
          <div class="media-import__actions">
            <button type="button" id="media-import-open-roots" class="media-import__btn media-import__btn--primary"
                    t-on-click="onOpenRoots" t-esc="t('media.albums.open_roots')"/>
          </div>
        </t>
        <t t-elif="state.loaded">
          <p t-if="state.shareNotice" id="media-share-notice" class="media-import__note" role="status"
             t-esc="state.shareNotice"/>
          <p t-if="state.dropped and state.phase !== 'done'" id="media-share-dropped" class="media-import__note"
             role="status" t-esc="droppedLine"/>
          <div t-if="state.phase !== 'copying' and !shareMode" class="media-import__actions">
            <button type="button" id="media-import-pick" class="media-import__btn"
                    t-att-class="{ 'media-import__btn--primary': !state.source }"
                    t-att-disabled="state.picking" t-on-click="onPick" t-esc="t('media.import.pick')"/>
          </div>

          <t t-if="state.source and state.phase !== 'done'">
            <p id="media-import-total" class="media-import__total" t-esc="totalText"/>
            <ul id="media-import-files" class="media-import__files">
              <li t-foreach="state.source.files" t-as="f" t-key="f.index" class="media-import__file">
                <span class="media-import__icon" aria-hidden="true" t-esc="icon(f)"/>
                <span class="media-import__name" t-esc="f.name"/>
                <span class="media-import__size" t-esc="sizeText(f)"/>
              </li>
            </ul>
          </t>

          <t t-if="state.phase === 'choose' and (state.source or !shareMode)">
            <MediaTargetComponent roots="state.roots" value="state.choice" onChange.bind="onChoice"
                                  lockedAlbumId="state.lockedAlbumId ?? undefined"/>
            <div class="media-import__actions">
              <button type="button" id="media-import-start" class="media-import__btn media-import__btn--primary"
                      t-att-disabled="!canStart" t-on-click="onStart" t-esc="t('media.import.start')"/>
            </div>
          </t>

          <div t-if="state.phase === 'copying'" class="media-import__copy">
            <progress id="media-import-progress" class="media-import__progress" max="100"
                      t-att-value="percent" aria-valuemin="0" aria-valuemax="100"
                      t-att-aria-valuenow="percent" aria-labelledby="media-import-progress-text"/>
            <p id="media-import-progress-text" class="media-import__status" role="status" aria-live="polite"
               t-esc="progressLine"/>
            <p t-if="scanLine" class="media-import__status" t-esc="scanLine"/>
            <div class="media-import__actions">
              <button type="button" id="media-import-cancel" class="media-import__btn"
                      t-att-disabled="state.cancelling" t-on-click="onCancel" t-esc="t('media.import.cancel')"/>
            </div>
          </div>

          <section t-if="state.phase === 'done' and state.result" id="media-import-result" class="media-import__result">
            <h2 class="media-import__result-title" tabindex="-1" t-ref="result" t-esc="resultTitle"/>
            <ul t-if="state.result.skipped.length" class="media-import__skipped">
              <li t-foreach="state.result.skipped" t-as="s" t-key="s.index" t-esc="s.name + ' — ' + skip(s.reason)"/>
            </ul>
            <div t-if="state.albumId" class="media-import__actions">
              <button type="button" id="media-import-open-album" class="media-import__btn media-import__btn--primary"
                      t-on-click="onOpenAlbum" t-esc="t('media.import.open_album')"/>
            </div>
          </section>

          <p t-if="state.error" id="media-import-error" class="media-import__error" role="alert" t-esc="state.error"/>
        </t>
      </div>
    `;

    declare state: ImportState;
    readonly available = mediaImportAvailable();
    /** True on the share route: the files come from a share, not from the picker. */
    readonly shareMode = isShareRoute(window.location.pathname);
    private mounted = false;
    private unsubscribe: (() => void) | null = null;
    private unwatchShares: (() => void) | null = null;
    /** True when a share arrived during a copy: it is loaded once the copy ends. */
    private shareWaiting = false;
    /** True when the next patch moves the focus to the result's heading. */
    private focusResult = false;
    private resultRef = useRef("result");

    get breadcrumbs(): Array<{ label: string; url: string }> {
        return [
            { label: t("nav.home"), url: "/" },
            { label: t("media.title"), url: "/media" },
        ];
    }

    get title(): string {
        return this.shareMode ? t("media.share.title") : t("media.import.title");
    }

    get droppedLine(): string {
        return droppedText(this.state.dropped);
    }

    get totalText(): string {
        const files = this.state.source?.files ?? [];
        const total = files.reduce((sum, f) => sum + (f.size ?? 0), 0);
        const size = formatBytes(total, getCurrentLocale());
        return files.length === 1
            ? t("media.import.files_one", { count: 1, size })
            : t("media.import.files_other", { count: files.length, size });
    }

    get canStart(): boolean {
        return this.state.phase === "choose" && this.state.source !== null && this.state.choice !== null
            && !this.state.picking;
    }

    get percent(): number {
        return this.state.progress ? progressPercent(this.state.progress) : 0;
    }

    get progressLine(): string {
        return this.state.progress ? progressText(this.state.progress, getCurrentLocale()) : "";
    }

    get scanLine(): string {
        return this.state.scan.phase === "idle" ? "" : scanStatusText(this.state.scan);
    }

    get resultTitle(): string {
        const r = this.state.result;
        if (!r) return "";
        if (r.cancelled) return t("media.import.cancelled");
        return t("media.import.done", { saved: r.saved.length, skipped: r.skipped.length });
    }

    icon(f: ImportFile): string {
        return fileIcon(f);
    }

    sizeText(f: ImportFile): string {
        return f.size === null ? "—" : formatBytes(f.size, getCurrentLocale());
    }

    skip(reason: ImportResult["skipped"][number]["reason"]): string {
        return skipText(reason);
    }

    setup() {
        this.state = useState<ImportState>({
            loaded: false,
            roots: [],
            choice: null,
            lockedAlbumId: null,
            source: null,
            picking: false,
            phase: "choose",
            progress: null,
            cancelling: false,
            scan: IDLE,
            result: null,
            albumId: null,
            error: "",
            shareNotice: "",
            dropped: 0,
        });
        onMounted(() => {
            this.mounted = true;
            if (!this.available) return;
            this.unsubscribe = this.mediaLibrary.subscribe((s) => {
                this.state.scan = s;
            });
            if (this.shareMode) this.unwatchShares = watchMediaShares(() => this.onShareAgain());
            void this.load();
        });
        onPatched(() => {
            if (!this.focusResult) return;
            this.focusResult = false;
            this.resultRef.el?.focus();
        });
        onWillUnmount(() => {
            this.mounted = false;
            this.unsubscribe?.();
            this.unsubscribe = null;
            this.unwatchShares?.();
            this.unwatchShares = null;
            if (!this.available) return;
            const sourceId = this.state.source?.sourceId ?? null;
            const copying = this.state.phase === "copying";
            void (async () => {
                if (copying) await this.mediaImport.cancel().catch((e: unknown) => warn("cancel import", e));
                if (sourceId) await this.mediaImport.forget(sourceId).catch((e: unknown) => warn("forget source", e));
            })();
        });
    }

    private async load(): Promise<void> {
        const id = this.router.getRouteParams(window.location.pathname).get("id") ?? "";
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
            this.state.loaded = true;
        }
        if (this.shareMode && this.mounted) await this.loadShare();
    }

    /**
     * Takes the pending share as the screen's source, forgetting the one it
     * replaces. No share: media.share.expired when the screen holds none
     * (a reload without a new share keeps what it shows); a share without
     * a file: media.share.refused, that source forgotten.
     */
    private async loadShare(): Promise<void> {
        let share: PendingShare | null = null;
        try {
            share = await this.mediaImport.takeShare();
        } catch (e) {
            warn("take share", e);
        }
        if (!this.mounted) {
            if (share) void this.mediaImport.forget(share.sourceId).catch((e: unknown) => warn("forget source", e));
            return;
        }
        const previous = this.state.source;
        if (share === null) {
            if (!previous) this.state.shareNotice = t("media.share.expired");
            return;
        }
        if (previous) void this.mediaImport.forget(previous.sourceId).catch((e: unknown) => warn("forget source", e));
        this.state.result = null;
        this.state.albumId = null;
        this.state.phase = "choose";
        this.state.error = "";
        if (share.files.length === 0) {
            void this.mediaImport.forget(share.sourceId).catch((e: unknown) => warn("forget source", e));
            this.state.source = null;
            this.state.dropped = 0;
            this.state.shareNotice = t("media.share.refused");
            return;
        }
        this.state.source = { sourceId: share.sourceId, files: share.files };
        this.state.dropped = share.dropped;
        this.state.shareNotice = "";
    }

    /** A new share while the screen is shown: loaded now, or once the copy under way ends. */
    private onShareAgain(): void {
        if (this.state.phase === "copying") {
            this.shareWaiting = true;
            return;
        }
        void this.loadShare();
    }

    /** Loads the share that arrived during the copy that just ended. */
    private afterCopy(): void {
        if (!this.shareWaiting || !this.mounted) return;
        this.shareWaiting = false;
        void this.loadShare();
    }

    onChoice(c: TargetChoice | null): void {
        this.state.choice = c;
    }

    async onPick(): Promise<void> {
        if (this.state.picking) return;
        this.state.picking = true;
        this.state.error = "";
        try {
            const source = await this.mediaImport.pick();
            if (!this.mounted) {
                if (source) void this.mediaImport.forget(source.sourceId).catch((e: unknown) => warn("forget source", e));
                return;
            }
            if (!source) return;
            const previous = this.state.source;
            if (previous) void this.mediaImport.forget(previous.sourceId).catch((e: unknown) => warn("forget source", e));
            this.state.source = source;
            this.state.result = null;
            this.state.albumId = null;
            this.state.phase = "choose";
        } catch (e) {
            if (this.mounted) this.state.error = rejectText(e instanceof MediaImportError ? e.code : "failed");
        } finally {
            if (this.mounted) this.state.picking = false;
        }
    }

    async onStart(): Promise<void> {
        const source = this.state.source;
        const choice = this.state.choice;
        if (!this.canStart || !source || !choice) return;
        this.state.phase = "copying";
        this.state.progress = null;
        this.state.cancelling = false;
        this.state.error = "";
        try {
            const out = await this.mediaImport.run(source.sourceId, choice, (p) => {
                if (this.mounted) this.state.progress = p;
            });
            if (!this.mounted) return;
            this.state.result = out.result;
            this.state.albumId = out.albumId;
            this.state.source = null;
            this.state.dropped = 0;
            this.state.phase = "done";
            this.focusResult = true;
        } catch (e) {
            if (!this.mounted) return;
            this.state.phase = "choose";
            this.state.error = rejectText(e instanceof MediaImportError ? e.code : "failed");
        }
        this.afterCopy();
    }

    onCancel(): void {
        if (this.state.cancelling) return;
        this.state.cancelling = true;
        this.mediaImport.cancel().catch((e: unknown) => warn("cancel import", e));
    }

    onOpenAlbum(): void {
        if (this.state.albumId) {
            this.eventBus.trigger(Events.ROUTER_NAVIGATION, { url: `/media/album/${this.state.albumId}` });
        }
    }

    onOpenRoots(): void {
        this.eventBus.trigger(Events.ROUTER_NAVIGATION, { url: "/options/media" });
    }
}
