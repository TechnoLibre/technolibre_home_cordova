import { onMounted, onPatched, onWillDestroy, useRef, useState, xml } from "@odoo/owl";
import type { Note } from "../../../models/note";
import { Capacitor } from "@capacitor/core";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { Events } from "../../../constants/events";
import { HardwarePlugin } from "../../../plugins/hardwarePlugin";
import { GalleryService, GalleryImage } from "../../../services/galleryService";
import { NoteFile, noteFileAvailable } from "../../../plugins/noteFilePlugin";
import { photoExists } from "../../../services/note/noteFileEntry";
import { mediaDropAvailable } from "../../../plugins/mediaDropPlugin";
import { ReceivedPhotos, receivedPhotosAvailable } from "../../../plugins/receivedPhotosPlugin";
import type { ReceivedPhoto } from "../../../plugins/receivedPhotosPlugin";
import {
    THUMB_EDGE,
    VIEW_EDGE,
    ThumbQueue,
    addPhotosToNote,
    thumbPath,
    webShowable,
} from "../../../services/gallery/receivedPhotos";
import type { NoteTarget } from "../../../services/gallery/receivedPhotos";
import { formatDateTime } from "../../../services/note/noteFileEntry";
import { DROP_PHOTOS_ROUTE } from "../../../services/media/mediaDrop";
import {
    autoRotation,
    imageBox,
    nextQuarterTurn,
    totalRotation,
    turnPan,
} from "../../../services/gallery/viewerRotation";
import type { QuarterTurn } from "../../../services/gallery/viewerRotation";

import { BackEntry } from "../../chat/chatBackEntry";
import { HeadingComponent } from "../../heading/heading_component";
import type { HeadingAction } from "../../heading/heading_actions";

/** A received photo as the mosaic shows it: thumb is its thumbnail's URL, "" until made. */
interface ReceivedItem {
    photo: ReceivedPhoto;
    thumb: string;
}

/** A note « Ajouter à une note » offers. */
interface NoteChoice {
    id: string;
    title: string;
    date: string;
    /** Folded title, for the search. */
    search: string;
}

interface PickerState {
    open:  boolean;
    /** The received photos' ids being added. */
    ids:   string[];
    notes: NoteChoice[];
    term:  string;
    busy:  boolean;
    error: string;
}

/** Thumbnail URLs made this session, by thumbPath: the mosaic shows them at once when it comes back. */
const THUMBS = new Map<string, string>();

/** At most this many notes are listed by the note picker at once; the search narrows them. */
const PICKER_MAX = 50;

/** s lower-cased and without accents, for the note picker's search. */
function fold(s: string): string {
    return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

interface State {
    /** The photos received by the drop page, newest first; shown before the notes' photos. */
    received:      ReceivedItem[];
    /** Received photo ids chosen in the mosaic for « Ajouter à une note ». */
    selected:      string[];
    selecting:     boolean;
    picker:        PickerState;
    /** The viewer's JPEG of a received photo the WebView cannot show, by id. */
    viewSrc:       Record<string, string>;
    images:        GalleryImage[];
    loading:       boolean;
    /** -1 = mosaic view; otherwise index into the viewer's items (received photos, then the notes'). */
    fullscreenIdx: number;
    error:         string;
    /** CSS transform driving the fullscreen image — scale from 1 (fit
     *  screen) up to MAX_SCALE; tx/ty are pixels of pan applied on top
     *  of the scale. Reactive so the inline style updates as the user
     *  pinches / pans. */
    scale:         number;
    tx:            number;
    ty:            number;
    /** Chrome-on means the close / prev / next buttons and the caption
     *  strip are visible. A clean tap on the image toggles it so the
     *  user can see the picture without the controls obstructing it. */
    chrome:        boolean;
    /** When true, the viewer auto-rotates landscape photos in a
     *  portrait viewport (and vice versa) so the image fills the
     *  screen without being letterboxed. The ⋮ menu's « Rotation
     *  automatique » toggles it, persisted in localStorage. */
    autoRotate:    boolean;
    /** The current image's automatic rotation (autoRotation), 0 while
     *  auto-rotation is off; recomputed when an image loads, the
     *  viewer is measured again or the setting flips. */
    autoTurn:      QuarterTurn;
    /** The quarter turns ↻ added to the current image, on screen only;
     *  0 again for each image shown and when the viewer closes. */
    manualTurn:    QuarterTurn;
    /** Pixel size of the viewer area minus the caption strip — used
     *  to size the rotated image's box so its rotated bounding box
     *  fills the available area. Updated on each image load. */
    viewerW:       number;
    viewerH:       number;
    /** The viewer covers the whole window, heading and system bars
     *  hidden. Only while the viewer is open. */
    fullscreen:    boolean;
}

/**
 * Applications › Galerie (`/applications/gallery`): the photos received by
 * the drop page (« Photos reçues », the phone album's own photos listed by
 * ReceivedPhotos, newest first), then the photos of the notes.
 *
 * A received tile's thumbnail is made natively (NoteFile.thumbnail, long
 * edge THUMB_EDGE) once the tile comes near the screen, two at a time; the
 * viewer shows a JPEG, PNG, WebP or GIF from the album's file and an
 * HEIC/HEIF through a JPEG of VIEW_EDGE. The viewer pages through the
 * received photos then the notes', and the Stream Deck's gallery remote
 * gets the same list in the same order.
 *
 * « Ajouter à une note », on a received photo in the viewer or on the
 * photos chosen after « Sélectionner », opens a dialog: « Nouvelle note »
 * or an existing note (not archived, newest first, searched by title).
 * The photos are copied into the note as photo entries (addPhotosToNote),
 * then the note opens; a failure is said in the dialog and changes no
 * note. Escape or « Annuler » closes it and gives the focus back.
 *
 * The viewer's ↻ turns the shown image a quarter clockwise, on screen
 * only: the file is never changed, and each image shown starts again from
 * its own orientation. Auto-rotation turns a landscape image in a portrait
 * viewer, and the reverse, so it fills the screen; ↻'s turns add to it.
 *
 * The ⋮ menu offers « Recevoir des photos par le réseau » on Android (the
 * drop page on the photo album), then « Rotation automatique », a setting
 * on by default and kept in localStorage. The album's files are never
 * deleted from here.
 */
export class ApplicationsGalleryComponent extends EnhancedComponent {
    static template = xml`
        <div id="applications-gallery-component">
            <HeadingComponent t-if="!state.fullscreen" title="t('heading.gallery')" backUrl="'/applications'"
                              actions="headingActions"/>

            <div t-if="state.loading" class="gallery__status" t-esc="t('gallery.loading')"/>

            <div t-elif="state.error" class="gallery__status gallery__status--error">
                <t t-esc="state.error"/>
            </div>

            <div t-elif="state.images.length === 0 and state.received.length === 0" class="gallery__status"
                 t-esc="t('gallery.empty')"/>

            <!-- ── Mosaic ───────────────────────────────────────────── -->
            <div t-elif="state.fullscreenIdx === -1" class="gallery__scroll" t-ref="scroll">
                <section t-if="state.received.length" id="gallery-received" class="gallery__section"
                         aria-labelledby="gallery-received-title">
                    <div class="gallery__section-head">
                        <h2 id="gallery-received-title" class="gallery__section-title"
                            t-esc="t('gallery.received.title')"/>
                        <button type="button" id="gallery-received-select" class="gallery__section-btn"
                                t-att-aria-pressed="state.selecting ? 'true' : 'false'"
                                t-on-click="toggleSelecting"
                                t-esc="state.selecting ? t('gallery.received.select_done') : t('gallery.received.select')"/>
                    </div>
                    <div t-if="state.selecting" class="gallery__selection">
                        <span id="gallery-received-count" class="gallery__selection-count" role="status"
                              t-esc="t('gallery.received.selected', { count: state.selected.length })"/>
                        <button type="button" id="gallery-received-add"
                                class="gallery__section-btn gallery__section-btn--primary"
                                t-att-disabled="state.selected.length === 0"
                                t-on-click="onAddSelected" t-esc="t('gallery.received.add_to_note')"/>
                    </div>
                    <div class="gallery__mosaic" t-ref="receivedGrid">
                        <button t-foreach="state.received" t-as="item" t-key="item.photo.id"
                                type="button" class="gallery__tile"
                                t-att-class="{ 'gallery__tile--selected': isSelected(item.photo.id) }"
                                t-att-data-received-id="item.photo.id"
                                t-att-aria-pressed="state.selecting ? (isSelected(item.photo.id) ? 'true' : 'false') : undefined"
                                t-att-aria-label="state.selecting ? item.photo.name : t('aria.open_image', { title: item.photo.name })"
                                t-on-click="() => this.onReceivedTile(item_index)">
                            <img t-if="item.thumb" t-att-src="item.thumb" alt=""/>
                            <span t-else="" class="gallery__tile-wait" aria-hidden="true"/>
                            <span t-if="isSelected(item.photo.id)" class="gallery__tile-check" aria-hidden="true">✓</span>
                        </button>
                    </div>
                </section>

                <h2 t-if="state.received.length and state.images.length" class="gallery__section-title gallery__section-title--notes"
                    t-esc="t('gallery.notes.title')"/>
                <div t-if="state.images.length" class="gallery__mosaic"
                     t-att-aria-label="t('aria.image_grid')">
                    <button t-foreach="state.images" t-as="img" t-key="img.entryId"
                            class="gallery__tile"
                            t-att-aria-label="t('aria.open_image', { title: img.noteTitle || t('aria.untitled_note') })"
                            t-on-click="() => this.openFullscreen(state.received.length + img_index)">
                        <img t-att-src="webPath(img.path)" alt=""/>
                    </button>
                </div>
            </div>

            <!-- ── Fullscreen carousel ─────────────────────────────── -->
            <div t-else=""
                 class="gallery__viewer"
                 t-att-class="{ 'gallery__viewer--fullscreen': state.fullscreen }"
                 t-ref="viewer"
                 t-on-touchstart="onTouchStart"
                 t-on-touchmove="onTouchMove"
                 t-on-touchend="onTouchEnd"
                 t-on-touchcancel="onTouchEnd"
                 t-att-aria-label="t('aria.fullscreen_viewer')">
                <button t-if="state.chrome"
                        class="gallery__viewer__btn gallery__viewer__btn--fullscreen"
                        t-att-aria-label="state.fullscreen ? t('aria.gallery_fullscreen_off') : t('aria.gallery_fullscreen_on')"
                        t-on-click="toggleFullscreen"
                        t-esc="state.fullscreen ? '⤡' : '⤢'"/>
                <button t-if="state.chrome"
                        class="gallery__viewer__btn gallery__viewer__btn--rotate"
                        t-att-aria-label="t('aria.gallery_rotate')"
                        t-on-click="rotateQuarter">↻</button>
                <button t-if="state.chrome"
                        class="gallery__viewer__btn gallery__viewer__btn--close"
                        t-att-aria-label="t('aria.back_to_grid')"
                        t-on-click="closeFullscreen">×</button>
                <button t-if="state.chrome"
                        class="gallery__viewer__btn gallery__viewer__btn--prev"
                        t-att-disabled="state.fullscreenIdx === 0 ? 'true' : null"
                        t-att-aria-label="t('aria.previous_image')"
                        t-on-click="prev">‹</button>
                <button t-if="state.chrome"
                        class="gallery__viewer__btn gallery__viewer__btn--next"
                        t-att-disabled="state.fullscreenIdx >= itemCount - 1 ? 'true' : null"
                        t-att-aria-label="t('aria.next_image')"
                        t-on-click="next">›</button>
                <img class="gallery__viewer__img"
                     t-att-src="currentSrc"
                     t-att-alt="currentTitle"
                     t-att-style="imageTransform"
                     t-on-load="onImageLoad"/>
                <div t-if="state.chrome" class="gallery__viewer__caption">
                    <span class="gallery__viewer__title" t-esc="currentTitle"/>
                    <button t-if="currentReceived" type="button" id="gallery-viewer-add"
                            class="gallery__viewer__add" t-on-click="onAddCurrent"
                            t-esc="t('gallery.received.add_to_note')"/>
                    <span class="gallery__viewer__counter"
                          t-esc="(state.fullscreenIdx + 1) + ' / ' + itemCount"/>
                </div>
            </div>

            <!-- ── « Ajouter à une note » ───────────────────────────── -->
            <div t-if="state.picker.open" class="gallery__picker-overlay" role="presentation"
                 t-on-click.self="closePicker">
                <div id="gallery-note-picker" class="gallery__picker" role="dialog" aria-modal="true"
                     aria-labelledby="gallery-note-picker-title" t-on-keydown="onPickerKey">
                    <h2 id="gallery-note-picker-title" class="gallery__picker-title"
                        t-esc="t('gallery.received.picker_title', { count: state.picker.ids.length })"/>
                    <button type="button" id="gallery-note-new" t-ref="pickerFirst"
                            class="gallery__section-btn gallery__section-btn--primary"
                            t-att-disabled="state.picker.busy" t-on-click="() => this.onPickNote(null)"
                            t-esc="t('gallery.received.new_note')"/>
                    <label for="gallery-note-search" class="gallery__picker-label"
                           t-esc="t('gallery.received.existing_note')"/>
                    <input type="search" id="gallery-note-search" class="gallery__picker-search"
                           t-att-placeholder="t('gallery.received.search')" t-att-value="state.picker.term"
                           t-on-input="onPickerSearch"/>
                    <ul t-if="pickerNotes.length" class="gallery__picker-list">
                        <li t-foreach="pickerNotes" t-as="n" t-key="n.id">
                            <button type="button" class="gallery__picker-note" t-att-data-note-id="n.id"
                                    t-att-disabled="state.picker.busy" t-on-click="() => this.onPickNote(n.id)">
                                <span class="gallery__picker-note-title" t-esc="n.title"/>
                                <span class="gallery__picker-note-date" t-esc="n.date"/>
                            </button>
                        </li>
                    </ul>
                    <p t-else="" class="gallery__picker-empty" t-esc="t('gallery.received.no_notes')"/>
                    <p t-if="state.picker.busy" class="gallery__picker-status" role="status"
                       t-esc="t('gallery.received.adding')"/>
                    <p t-if="state.picker.error" id="gallery-note-error" class="gallery__picker-error" role="alert"
                       t-esc="state.picker.error"/>
                    <button type="button" id="gallery-note-cancel" class="gallery__section-btn"
                            t-att-disabled="state.picker.busy" t-on-click="closePicker" t-esc="t('button.cancel')"/>
                </div>
            </div>
        </div>
    `;

    static components = { HeadingComponent };

    declare state: State;
    private _gallery!: GalleryService;
    /** Ref to the .gallery__viewer element so we can read its
     *  client dimensions when computing rotated-image box size. */
    private _viewerRef = useRef("viewer");
    private _receivedRef = useRef("receivedGrid");
    /** The mosaic's scroller, the root of _observer: re-rendered each time the viewer closes. */
    private _scrollRef = useRef("scroll");
    private _pickerFirstRef = useRef("pickerFirst");
    /** Set when the picker opens: the next patch focuses « Nouvelle note ». */
    private _focusPicker = false;
    /** The element focused before the picker opened, given the focus back once it closes. */
    private _beforePicker: HTMLElement | null = null;
    private _thumbs = new ThumbQueue(2);
    private _observer: IntersectionObserver | null = null;
    /** The scroller _observer was made for. */
    private _observerRoot: Element | null = null;
    private _observed = new WeakSet<Element>();
    private _mounted = false;
    /** The history entry the full screen takes, so Android's back
     *  leaves the full screen before the viewer. */
    private _fullscreenEntry = new BackEntry("galleryFullscreen", () => this._leaveFullscreen());
    /** The full screen state the viewer was last measured in: a patch
     *  that changes it measures the viewer again (_remeasure). */
    private _measuredFullscreen = false;
    /** A window resize (system bars hidden or shown, a turned phone)
     *  measures the viewer again. */
    private _onResize = () => this._remeasure();
    /** Storage key for the autoRotate preference. */
    private static readonly AUTO_ROTATE_KEY = "gallery.autoRotate";
    /** Caption strip height in px (4rem ≈ 64px on default root size). */
    private static readonly CAPTION_PX = 64;
    /** Gesture-machine state. Refs (not reactive) so a 60 fps stream of
     *  touchmove deltas doesn't trigger Owl re-renders — only the
     *  derived scale/tx/ty in `state` do. */
    private _gesture: "idle" | "swipe" | "pinch" | "pan" = "idle";
    private _swipeStartX = 0;
    private _swipeStartY = 0;
    private _pinchStartDist = 0;
    private _pinchStartScale = 1;
    private _panStartX = 0;
    private _panStartY = 0;
    private _panStartTx = 0;
    private _panStartTy = 0;
    private _lastTapAt = 0;
    private static readonly MAX_SCALE = 4;
    private static readonly DOUBLE_TAP_MS = 300;
    private static readonly DOUBLE_TAP_PX = 30;
    private static readonly SWIPE_THRESHOLD_PX = 50;
    /** A touch that ends with less than this much total movement is
     *  treated as a clean tap. Above this, it's a swipe / drag. */
    private static readonly TAP_MAX_DRIFT_PX = 10;

    setup() {
        // autoRotate defaults to true; localStorage may override it
        // with a previous opt-out. Reading once at setup is enough —
        // the toggle handler is the only writer in this component.
        let autoRotate = true;
        try {
            const stored = localStorage.getItem(
                ApplicationsGalleryComponent.AUTO_ROTATE_KEY,
            );
            if (stored === "false") autoRotate = false;
        } catch { /* private mode — ignore */ }
        this.state = useState<State>({
            received: [],
            selected: [],
            selecting: false,
            picker: { open: false, ids: [], notes: [], term: "", busy: false, error: "" },
            viewSrc: {},
            images: [],
            loading: true,
            fullscreenIdx: -1,
            error: "",
            scale: 1,
            tx: 0,
            ty: 0,
            chrome: true,
            autoRotate,
            autoTurn: 0,
            manualTurn: 0,
            viewerW: 0,
            viewerH: 0,
            fullscreen: false,
        });
        this._gallery = new GalleryService(this.databaseService);

        onMounted(async () => {
            this._mounted = true;
            const received = this._loadReceived();
            try {
                this.state.images = await this._gallery.getAllImages(
                    noteFileAvailable()
                        ? photoExists((path) => NoteFile.probe({ path, light: true }))
                        : undefined,
                );
            } catch (e: unknown) {
                this.state.error = this.t("gallery.error", {
                    message: e instanceof Error ? e.message : String(e),
                });
            }
            this.state.received = (await received).map((photo) => ({
                photo,
                thumb: THUMBS.get(thumbPath(photo, "thumb")) ?? "",
            }));
            this.state.loading = false;
            // Hand the deck the current image list so it can flip into
            // remote mode and paint thumbnails. We pass the WebView URL
            // (Capacitor.convertFileSrc) rather than the raw file://
            // path so the controller's <img> can load it without
            // tainting the canvas. Re-emitted on every successful load
            // so the deck doesn't get stuck on a stale list if the
            // user re-navigates here after adding photos elsewhere.
            this._emitDeckPageActive(true);
            this.eventBus.addEventListener(
                Events.STREAMDECK_GALLERY_OPEN, this._onDeckOpen,
            );
            this.eventBus.addEventListener(
                Events.STREAMDECK_GALLERY_BACK, this._onDeckBack,
            );
        });

        // The full screen changes the viewer's size (heading gone, the
        // whole window), and the system bars hiding resize the window:
        // a rotated image's box is in pixels, so it is measured again.
        onPatched(() => {
            this._observeTiles();
            if (this._focusPicker) {
                this._focusPicker = false;
                (this._pickerFirstRef.el as HTMLElement | null)?.focus();
            }
        });
        onPatched(() => {
            if (this._measuredFullscreen === this.state.fullscreen) return;
            this._measuredFullscreen = this.state.fullscreen;
            this._remeasure();
        });
        onMounted(() => window.addEventListener("resize", this._onResize));

        onWillDestroy(() => {
            this._mounted = false;
            this._thumbs.clear();
            this._observer?.disconnect();
            this._observer = null;
            window.removeEventListener("resize", this._onResize);
            if (this.state.fullscreen) {
                this._immersive(false);
                this._fullscreenEntry.dispose();
            }
            this._emitDeckPageActive(false);
            this.eventBus.removeEventListener(
                Events.STREAMDECK_GALLERY_OPEN, this._onDeckOpen,
            );
            this.eventBus.removeEventListener(
                Events.STREAMDECK_GALLERY_BACK, this._onDeckBack,
            );
        });
    }

    /**
     * The ⋮ menu's page actions: receiving photos from a computer, on
     * Android, then the « Rotation automatique » setting, checked while on.
     */
    get headingActions(): HeadingAction[] {
        const actions: HeadingAction[] = [];
        if (mediaDropAvailable()) {
            actions.push({
                id: "gallery-receive",
                label: this.t("media.drop.photos_title"),
                icon: "receive",
                onSelect: () => this.navigate(DROP_PHOTOS_ROUTE),
            });
        }
        actions.push({
            id: "gallery-auto-rotate",
            label: this.t("gallery.auto_rotate"),
            icon: "autoRotate",
            checked: this.state.autoRotate,
            onSelect: () => this.toggleAutoRotate(),
        });
        return actions;
    }

    private _emitDeckPageActive(active: boolean) {
        // The deck's index is the viewer's: the received photos first, then the notes'
        const urls = [
            ...this.state.received.map((r) => r.thumb || this.webPath(r.photo.uri)),
            ...this.state.images.map((im) => this.webPath(im.path)),
        ];
        const images = active ? urls.map((url, index) => ({ url, index })) : [];
        this.eventBus.trigger(Events.STREAMDECK_GALLERY_PAGE_ACTIVE, {
            active, images,
        });
    }

    private _onDeckOpen = (e: any) => {
        const idx = e?.detail?.index;
        if (typeof idx === "number") this.openFullscreen(idx);
    };

    private _onDeckBack = () => {
        // Mobile-side mirror of the deck's back key: in fullscreen we
        // first close the viewer (one tap = back to mosaic), and only
        // route away from the page on a second press. Matches the
        // expectations of someone using the deck as a remote.
        if (this.state.fullscreenIdx !== -1) {
            this.closeFullscreen();
            return;
        }
        this.navigate("/applications");
    };

    /** The photo album's received photos (ReceivedPhotos.list), [] off Android or when the list fails. */
    private async _loadReceived(): Promise<ReceivedPhoto[]> {
        if (!receivedPhotosAvailable()) return [];
        try {
            return (await ReceivedPhotos.list()).photos ?? [];
        } catch (e: unknown) {
            console.warn("[gallery] received photos:", e instanceof Error ? e.name : typeof e);
            return [];
        }
    }

    /**
     * Asks a thumbnail for each received tile once it comes within 300 px
     * of the visible part of the mosaic's scroller (IntersectionObserver
     * rooted on .gallery__scroll: the viewport as root would see a tile
     * only once on screen, the scroller clipping it first); without the
     * observer, for every tile. The queue makes at most two at a time.
     * The mosaic is rendered anew when the viewer closes, so a new
     * scroller gets a new observer; the viewer disconnects it.
     */
    private _observeTiles(): void {
        const grid = this._receivedRef.el as HTMLElement | null;
        const scroller = this._scrollRef.el as HTMLElement | null;
        if (this._observer && this._observerRoot !== scroller) {
            this._observer.disconnect();
            this._observer = null;
            this._observerRoot = null;
            this._observed = new WeakSet<Element>();
        }
        if (!grid || !scroller) return;
        const tiles = Array.from(grid.querySelectorAll<HTMLElement>("[data-received-id]"));
        if (typeof IntersectionObserver === "undefined") {
            for (const tile of tiles) this._wantThumb(tile.dataset.receivedId ?? "");
            return;
        }
        if (!this._observer) {
            this._observerRoot = scroller;
            this._observer = new IntersectionObserver((entries) => {
                for (const e of entries) {
                    if (!e.isIntersecting) continue;
                    this._observer?.unobserve(e.target);
                    this._wantThumb((e.target as HTMLElement).dataset.receivedId ?? "");
                }
            }, { root: scroller, rootMargin: "300px" });
        }
        for (const tile of tiles) {
            if (this._observed.has(tile)) continue;
            this._observed.add(tile);
            this._observer.observe(tile);
        }
    }

    /** Makes the thumbnail of the received photo id natively, unless it has one. */
    private _wantThumb(id: string): void {
        const item = this.state.received.find((r) => r.photo.id === id);
        if (!item || item.thumb || !noteFileAvailable()) return;
        const photo = item.photo;
        const key = thumbPath(photo, "thumb");
        this._thumbs.request(key, async () => {
            const { uri } = await NoteFile.thumbnail({ path: photo.uri, out: key, maxEdge: THUMB_EDGE });
            // A photo Android cannot shrink still shows, from the album's file, when the WebView reads its format
            const url = uri ? Capacitor.convertFileSrc(uri) : webShowable(photo.mimeType) ? this.webPath(photo.uri) : "";
            if (!url) return;
            if (uri) THUMBS.set(key, url);
            const held = this.state.received.find((r) => r.photo.id === id);
            if (this._mounted && held) held.thumb = url;
        });
    }

    /** The JPEG the viewer shows for a received photo the WebView cannot read (HEIC/HEIF), made once. */
    private async _wantViewSrc(photo: ReceivedPhoto): Promise<void> {
        if (webShowable(photo.mimeType) || this.state.viewSrc[photo.id] || !noteFileAvailable()) return;
        const key = thumbPath(photo, "view");
        const cached = THUMBS.get(key);
        if (cached) {
            this.state.viewSrc[photo.id] = cached;
            return;
        }
        try {
            const { uri } = await NoteFile.thumbnail({ path: photo.uri, out: key, maxEdge: VIEW_EDGE });
            if (!uri) return;
            const url = Capacitor.convertFileSrc(uri);
            THUMBS.set(key, url);
            if (this._mounted) this.state.viewSrc[photo.id] = url;
        } catch (e: unknown) {
            console.warn("[gallery] view copy:", e instanceof Error ? e.name : typeof e);
        }
    }

    /** Every photo the viewer pages through: the received ones, then the notes'. */
    get itemCount(): number {
        return this.state.received.length + this.state.images.length;
    }

    /** The received photo the viewer shows, null for a note's photo or in the mosaic. */
    get currentReceived(): ReceivedItem | null {
        const i = this.state.fullscreenIdx;
        return i >= 0 && i < this.state.received.length ? this.state.received[i] : null;
    }

    /** The URL of the photo the viewer shows. */
    get currentSrc(): string {
        const r = this.currentReceived;
        if (r) {
            if (webShowable(r.photo.mimeType)) return this.webPath(r.photo.uri);
            return this.state.viewSrc[r.photo.id] || r.thumb;
        }
        const img = this.state.images[this.state.fullscreenIdx - this.state.received.length];
        return img ? this.webPath(img.path) : "";
    }

    /** The viewer's caption: the received photo's name, or the note's title. */
    get currentTitle(): string {
        const r = this.currentReceived;
        if (r) return r.photo.name;
        const img = this.state.images[this.state.fullscreenIdx - this.state.received.length];
        return img?.noteTitle || this.t("gallery.untitled");
    }

    isSelected(id: string): boolean {
        return this.state.selected.includes(id);
    }

    /** « Sélectionner » / « Terminer »: the received tiles toggle a choice instead of opening the viewer. */
    toggleSelecting(): void {
        this.state.selecting = !this.state.selecting;
        if (!this.state.selecting) this.state.selected = [];
    }

    onReceivedTile(index: number): void {
        const item = this.state.received[index];
        if (!item) return;
        if (!this.state.selecting) {
            this.openFullscreen(index);
            return;
        }
        const id = item.photo.id;
        this.state.selected = this.isSelected(id)
            ? this.state.selected.filter((s) => s !== id)
            : [...this.state.selected, id];
    }

    onAddSelected(): void {
        if (this.state.selected.length) void this.openPicker([...this.state.selected]);
    }

    onAddCurrent(): void {
        const r = this.currentReceived;
        if (r) void this.openPicker([r.photo.id]);
    }

    /** Opens « Ajouter à une note » for the received photos ids, its notes newest first. */
    async openPicker(ids: string[]): Promise<void> {
        let notes: Note[] = [];
        try {
            notes = await this.databaseService.getAllNotes();
        } catch (e: unknown) {
            console.warn("[gallery] notes:", e instanceof Error ? e.name : typeof e);
        }
        const choices: NoteChoice[] = notes
            .filter((n) => !n.archived)
            .sort((a, b) => (b.date || "").localeCompare(a.date || ""))
            .map((n) => {
                const title = n.title || this.t("gallery.untitled");
                return { id: n.id, title, date: n.date ? formatDateTime(n.date) : "", search: fold(title) };
            });
        this._beforePicker = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        this.state.picker = { open: true, ids, notes: choices, term: "", busy: false, error: "" };
        this._focusPicker = true;
    }

    /** The notes the picker lists: those whose title holds every word of the search, at most PICKER_MAX. */
    get pickerNotes(): NoteChoice[] {
        const words = fold(this.state.picker.term).split(/\s+/).filter(Boolean);
        const shown = words.length
            ? this.state.picker.notes.filter((n) => words.every((w) => n.search.includes(w)))
            : this.state.picker.notes;
        return shown.slice(0, PICKER_MAX);
    }

    onPickerSearch(ev: Event): void {
        if (ev.target instanceof HTMLInputElement) this.state.picker.term = ev.target.value;
    }

    onPickerKey(ev: KeyboardEvent): void {
        if (ev.key !== "Escape") return;
        ev.preventDefault();
        ev.stopPropagation();
        this.closePicker();
    }

    closePicker(): void {
        if (this.state.picker.busy) return;
        this.state.picker.open = false;
        this._beforePicker?.focus();
        this._beforePicker = null;
    }

    /**
     * Adds the picker's photos to the note noteId, or to a new note for
     * null, then opens that note; a failure is said in the picker and
     * changes no note.
     */
    async onPickNote(noteId: string | null): Promise<void> {
        const picker = this.state.picker;
        if (picker.busy) return;
        const photos = picker.ids
            .map((id) => this.state.received.find((r) => r.photo.id === id)?.photo)
            .filter((p): p is ReceivedPhoto => !!p);
        if (!photos.length) return;
        const target: NoteTarget = noteId
            ? { kind: "existing", noteId }
            : {
                  kind: "new",
                  title: photos.length === 1
                      ? this.t("gallery.received.note_title", { name: photos[0].name })
                      : this.t("gallery.received.note_title_many", { count: photos.length }),
              };
        picker.busy = true;
        picker.error = "";
        let id: string;
        try {
            id = await addPhotosToNote(photos, target, {
                newNote: (nid) => this.noteService.getNewNote(nid),
                newId: () => this.noteService.getNewId(),
                newLinkedEntry: (kind, picked, now) => this.noteService.entry.getNewLinkedEntry(kind, picked, now),
                copyIn: (o) => NoteFile.copyIn(o),
                getNote: (nid) => this.databaseService.getNoteById(nid),
                addNote: async (note) => {
                    await this.noteService.crud.add(note);
                },
                editNote: async (nid, note) => {
                    await this.noteService.crud.edit(nid, note);
                },
            });
        } catch (e: unknown) {
            console.warn("[gallery] add to note:", e instanceof Error ? e.name : typeof e);
            if (!this._mounted) return;
            picker.busy = false;
            picker.error = this.t("gallery.received.add_failed");
            return;
        }
        if (!this._mounted) return;
        picker.busy = false;
        picker.open = false;
        this.state.selecting = false;
        this.state.selected = [];
        this.eventBus.trigger(Events.RELOAD_NOTES);
        this.navigate(`/note/${encodeURIComponent(id)}`);
    }

    /** Convert a stored entry path to a WebView-loadable URL. */
    webPath(p: string): string {
        if (!p) return "";
        if (p.startsWith("data:") || p.startsWith("http")) return p;
        return Capacitor.convertFileSrc(p);
    }

    openFullscreen(idx: number) {
        if (idx < 0 || idx >= this.itemCount) return;
        this.state.fullscreenIdx = idx;
        this._viewing();
        this._resetView();
        // Each new viewing session starts with the chrome visible —
        // the user opted in to fullscreen by tapping a tile, they
        // need the close button at hand. Within a session, prev/next
        // preserves whatever chrome state the user picked.
        this.state.chrome = true;
    }

    closeFullscreen() {
        if (this.state.fullscreen) {
            this._leaveFullscreen();
            this._fullscreenEntry.dispose({ goBack: true });
        }
        this.state.fullscreenIdx = -1;
        this._resetView();
    }

    /** The ⤢ button: the viewer covers the whole window and the system
     *  bars hide, behind a history entry of its own; ⤡ or Android's back
     *  gives the heading and the bars back, on the same image. */
    toggleFullscreen(): void {
        if (this.state.fullscreen) {
            this._fullscreenEntry.close();
            return;
        }
        this.state.fullscreen = true;
        this._fullscreenEntry.open();
        this._immersive(true);
    }

    /** Ends the full screen: heading and system bars back. */
    private _leaveFullscreen(): void {
        if (!this.state.fullscreen) return;
        this.state.fullscreen = false;
        this._immersive(false);
    }

    private _immersive(on: boolean): void {
        HardwarePlugin.setImmersive({ on }).catch((e: unknown) =>
            console.warn("[gallery] immersive failed:", e),
        );
    }

    prev() {
        if (this.state.fullscreenIdx > 0) {
            this.state.fullscreenIdx--;
            this._resetView();
            this._viewing();
        }
    }

    next() {
        if (this.state.fullscreenIdx < this.itemCount - 1) {
            this.state.fullscreenIdx++;
            this._resetView();
            this._viewing();
        }
    }

    /** The viewer moved to an item: a received photo the WebView cannot read gets its JPEG. */
    private _viewing(): void {
        const r = this.currentReceived;
        if (r) {
            if (!r.thumb) this._wantThumb(r.photo.id);
            void this._wantViewSrc(r.photo);
        }
    }

    /** The rotation the viewer shows: the automatic one plus ↻'s. */
    get shownRotation(): QuarterTurn {
        return totalRotation(this.state.autoTurn, this.state.manualTurn);
    }

    /** Inline style for the fullscreen <img>. Drives both the box
     *  dimensions (imageBox: swapped at 90 and 270 so the turned box
     *  fits the viewer area, no overflow) and the transform stack
     *  (translate first → rotation → scale, applied right-to-left so
     *  pan stays in screen pixels and zoom centres on the rotated
     *  content, whatever the rotation). */
    get imageTransform(): string {
        const rot = this.shownRotation;
        const tf = `translate(${this.state.tx}px, ${this.state.ty}px) `
                 + `rotate(${rot}deg) `
                 + `scale(${this.state.scale})`;
        const box = imageBox(
            rot, this.state.viewerW, this.state.viewerH, ApplicationsGalleryComponent.CAPTION_PX,
        );
        return `width: ${box.width}; height: ${box.height}; `
             + `transform: ${tf}; `
             + `transition: transform 0ms;`;
    }

    /** The ↻ button: the shown image turns a quarter clockwise, on
     *  screen only. The zoom stays and the pan turns with the image. */
    rotateQuarter(): void {
        this.state.manualTurn = nextQuarterTurn(this.state.manualTurn);
        const pan = turnPan(this.state.tx, this.state.ty);
        this.state.tx = pan.tx;
        this.state.ty = pan.ty;
    }

    /** Fired by the <img> on every successful load (each navigation
     *  re-mounts the underlying network/file fetch). Measures the
     *  viewer area and recomputes whether this particular image
     *  should be auto-rotated to fill the screen. */
    onImageLoad(ev: Event): void {
        const img = ev.target as HTMLImageElement;
        this._measureViewer();
        this._updateRotationFor(img);
    }

    /** The ⋮ menu's « Rotation automatique »: flips and persists the
     *  setting, then re-evaluates the open image; ↻'s turns stay. */
    toggleAutoRotate(): void {
        this.state.autoRotate = !this.state.autoRotate;
        try {
            localStorage.setItem(
                ApplicationsGalleryComponent.AUTO_ROTATE_KEY,
                this.state.autoRotate ? "true" : "false",
            );
        } catch { /* ignore */ }
        this._remeasure();
    }

    /** Measures the open viewer again and re-evaluates the rotation of
     *  the image it shows, read from the <img> element itself (its
     *  natural size); nothing while the viewer is closed. */
    private _remeasure(): void {
        const img = this._viewerRef.el?.querySelector(
            "img.gallery__viewer__img",
        ) as HTMLImageElement | null;
        if (!img) return;
        this._measureViewer();
        this._updateRotationFor(img);
    }

    private _measureViewer(): void {
        const el = this._viewerRef.el as HTMLElement | null;
        if (!el) return;
        this.state.viewerW = el.clientWidth;
        this.state.viewerH = el.clientHeight;
    }

    /** Sets the automatic rotation of img from its natural size and the
     *  measured viewer; 0 while auto-rotation is off. */
    private _updateRotationFor(img: HTMLImageElement): void {
        this.state.autoTurn = this.state.autoRotate
            ? autoRotation(img.naturalWidth, img.naturalHeight, this.state.viewerW, this.state.viewerH)
            : 0;
    }

    onTouchStart(ev: TouchEvent) {
        if (ev.touches.length >= 2) {
            // Two fingers down — pinch. Cancels any pan/swipe in flight
            // so the user can switch gestures mid-stream without
            // lifting all fingers.
            this._gesture = "pinch";
            this._pinchStartDist = this._fingerDistance(ev);
            this._pinchStartScale = this.state.scale;
            return;
        }
        const t = ev.touches[0];
        if (!t) return;
        // A finger on one of the viewer's buttons (↻, ‹, ›, ×, ⤢) leaves
        // the gestures to its click: ↻ pressed several times in a row
        // neither zooms as a double tap nor counts as a first tap.
        if ((ev.target as Element | null)?.closest?.("button")) {
            this._lastTapAt = 0;
            this._gesture = "idle";
            return;
        }
        // Double-tap → toggle 1× ↔ 2×. Detected on the *second*
        // touchstart whose timestamp + position fall inside the
        // double-tap window. We bail early so the swipe machine
        // doesn't also fire.
        const now = Date.now();
        if (now - this._lastTapAt < ApplicationsGalleryComponent.DOUBLE_TAP_MS) {
            this._toggleZoom();
            this._lastTapAt = 0;
            this._gesture = "idle";
            return;
        }
        this._lastTapAt = now;
        if (this.state.scale > 1) {
            // Already zoomed: one-finger drag pans the image.
            this._gesture = "pan";
            this._panStartX = t.clientX;
            this._panStartY = t.clientY;
            this._panStartTx = this.state.tx;
            this._panStartTy = this.state.ty;
        } else {
            // Not zoomed: one-finger gesture is either a swipe (prev /
            // next) or a tap-on-image (toggle chrome). Track both axes
            // so onTouchEnd can tell them apart with a movement
            // threshold; horizontal-only tracking would let a small
            // vertical drift register as a tap.
            this._gesture = "swipe";
            this._swipeStartX = t.clientX;
            this._swipeStartY = t.clientY;
        }
    }

    onTouchMove(ev: TouchEvent) {
        if (this._gesture === "pinch" && ev.touches.length >= 2) {
            const dist = this._fingerDistance(ev);
            if (this._pinchStartDist <= 0) return;
            const ratio = dist / this._pinchStartDist;
            const next = this._pinchStartScale * ratio;
            this.state.scale = Math.max(
                1, Math.min(ApplicationsGalleryComponent.MAX_SCALE, next),
            );
            // Keep the picture centred when pinching down to 1× —
            // otherwise the residual pan from a previous zoom would
            // leave the image stuck off-screen.
            if (this.state.scale === 1) {
                this.state.tx = 0;
                this.state.ty = 0;
            }
            return;
        }
        if (this._gesture === "pan" && ev.touches.length === 1) {
            const t = ev.touches[0];
            this.state.tx = this._panStartTx + (t.clientX - this._panStartX);
            this.state.ty = this._panStartTy + (t.clientY - this._panStartY);
        }
    }

    onTouchEnd(ev: TouchEvent) {
        if (this._gesture === "pinch") {
            // Snap back to 1× if the user pinched well below it — small
            // numerical drift from float math (e.g. 0.998) shouldn't
            // leave the viewer in a "barely zoomed" weird state.
            if (this.state.scale < 1.05) {
                this.state.scale = 1;
                this.state.tx = 0;
                this.state.ty = 0;
            }
            this._gesture = "idle";
            return;
        }
        if (this._gesture === "swipe") {
            const t = ev.changedTouches[0];
            const dx = (t?.clientX ?? 0) - this._swipeStartX;
            const dy = (t?.clientY ?? 0) - this._swipeStartY;
            const drift = Math.hypot(dx, dy);
            this._gesture = "idle";
            if (drift < ApplicationsGalleryComponent.TAP_MAX_DRIFT_PX) {
                // Clean tap. Only toggle chrome if the touch landed on
                // the image itself — taps that hit the close / prev /
                // next buttons or the caption already do their own
                // thing and the user did not ask for a chrome toggle.
                const tgt = ev.target as HTMLElement | null;
                if (tgt?.tagName === "IMG") {
                    this.state.chrome = !this.state.chrome;
                }
                return;
            }
            if (Math.abs(dx) < ApplicationsGalleryComponent.SWIPE_THRESHOLD_PX) return;
            // Reject diagonal drags as swipes — preserves the tap-vs-
            // swipe distinction for users who scroll a bit vertically.
            if (Math.abs(dy) > Math.abs(dx)) return;
            if (dx < 0) this.next(); else this.prev();
            return;
        }
        this._gesture = "idle";
    }

    private _fingerDistance(ev: TouchEvent): number {
        const a = ev.touches[0];
        const b = ev.touches[1];
        if (!a || !b) return 0;
        return Math.hypot(b.clientX - a.clientX, b.clientY - a.clientY);
    }

    private _toggleZoom() {
        if (this.state.scale > 1) {
            this._resetZoom();
        } else {
            this.state.scale = 2;
        }
    }

    /** Back to 1×, centred; the rotation stays (a double tap). */
    private _resetZoom() {
        this.state.scale = 1;
        this.state.tx = 0;
        this.state.ty = 0;
    }

    /** A new image, or the viewer closed: 1×, centred and unrotated.
     *  onImageLoad sets the automatic rotation once the natural size
     *  lands; clearing it here keeps a portrait image from showing
     *  a moment with the rotation of a landscape one before it. */
    private _resetView() {
        this._resetZoom();
        this.state.autoTurn = 0;
        this.state.manualTurn = 0;
    }

}
