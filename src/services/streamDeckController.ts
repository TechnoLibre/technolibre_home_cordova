import { Capacitor, type PluginListenerHandle } from "@capacitor/core";
import { StreamDeckPlugin, type DeckInfo, type DeckModel, type ImageWriteResult, type NativeKeysEvent } from "../plugins/streamDeckPlugin";
import { Events } from "../constants/events";
import { t } from "../i18n";
import { planSickRestart, shouldCheckHealth } from "./streamDeckHealth";
import { phoneLockSource, setPhoneLockSource } from "./phoneLock";
import { isDeckSleepMode, isMusicSleep, storedDeckSleep, type DeckSleepMode } from "./deckSleepCoupling";
import { streamDeckEventLog } from "./streamDeckEventLog";
import type { MediaAlbum, MediaRoot } from "./media/mediaLibraryStore";
import type { PlayerSnapshot } from "./media/mediaPlayerService";
import { resolveDeckAlbum } from "./streamdeck/deckAlbum";
import { runDeckAction, startsRecording, type DeckActionDeps, type DeckActionResult, type DeckAlbumState, type DeckMediaDeps, type RecordingKind } from "./streamdeck/deckActions";
import { faceKey, keyFace, playerFaceState, type KeyFace, type PlayerFaceState } from "./streamdeck/deckKeyFaces";
import { albumTagOf, MAX_PAGES, type DeckAlbumRef, type DeckKey, type DeckPage } from "./streamdeck/deckLayout";
import { encodeMediaTag } from "./media/mediaTag";
import { staticLayoutSource, type DeckLayoutSource } from "./streamdeck/deckLayoutStore";
import { DECK_GRIDS, DECK_MODELS, isDeckModel } from "./streamdeck/deckModels";
import { nativeKeyEntries } from "./streamdeck/deckNativeKeys";
import { staleBy } from "./streamdeck/deckPressAge";
import { notesPages } from "./streamdeck/deckProfiles";
import { neoLedUsable, neoLedsConfig, storedNeoLedSettings, type NeoLedSettings } from "./streamdeck/neoLeds";
import { loadImage, renderCoverTile, renderFaceTile, renderTextTile, tileFormat } from "./streamdeck/deckTileRenderer";
import { deckMirror, recordWrite, type DeckMirror } from "./streamdeck/deckMirror";
import { deckScreenInput, listenDeckInput, type DeckScreenInput } from "./streamdeck/deckScreenInput";

export { galleryKeyFor } from "./streamdeck/deckProfiles";

interface EventBusLike {
    trigger(name: string, payload: Record<string, unknown>): void;
    addEventListener?(name: string, fn: (e: any) => void): void;
    removeEventListener?(name: string, fn: (e: any) => void): void;
}

interface NoteServiceLike {
    getNewId(): string;
}

/** What the controller takes beside the bus and the note service; each has a default. */
export interface DeckKeyDeps {
    /** The key layout of each model; default: the Notes profile everywhere. */
    layouts?: DeckLayoutSource;
    /** The media player and library; default: none. */
    media?: DeckMediaDeps | null;
    /** One line of the Stream Deck event log; default: streamDeckEventLog. */
    log?: (text: string) => void;
    /** Where each key image written is recorded; default: deckMirror. */
    mirror?: Pick<DeckMirror, "keyWritten" | "forget">;
    /** Where the key editor's live view sends its presses and taps; default: deckScreenInput. */
    screenInput?: Pick<DeckScreenInput, "addListener">;
}

/** The note keys a press can run before its deck is known: they need no grid. */
type GridFreeAction = "note_new" | "note_add_video" | "note_add_audio" | "note_add_location";
const GRID_FREE_ACTIONS: ReadonlySet<string> = new Set<GridFreeAction>([
    "note_new", "note_add_video", "note_add_audio", "note_add_location",
]);

/** How long a press from a deck not known yet waits for its DeckInfo: the plugin's own bound for held presses. */
const HELD_PRESS_MS = 10_000;

/** How long a press lights a deck dark with the screen off: the deck
 *  goes dark again once this long passes without a press, the screen
 *  still off. */
export const PRESS_LIT_MS = 30_000;

/** The action of each Neo touch point, by index: the left one plays
 *  the previous track, the right one the next. */
export const NEO_TOUCH_ACTIONS = ["media_previous", "media_next"] as const;

/** At most this many characters of a reported model reach the log. */
const LOGGED_MODEL_MAX = 32;

/** A state refresh under way on a deck. */
interface RefreshRun {
    /** Settles when the refresh ends, its extra passes included. */
    done: Promise<void>;
    /** The deck a refresh was asked for while this one ran: this one
     *  passes over its keys again before it ends. */
    again: DeckInfo | undefined;
}

/** The library as album keys resolve against it: its roots and albums, read once. */
interface LibraryView {
    roots: MediaRoot[];
    albums: MediaAlbum[];
    /** Cover file URI → the URL its keys load (coverSrcOf). */
    coverSrcs: Map<string, string>;
}

/**
 * The URL a key loads the cover of album from, null without a cover. A
 * cover is rewritten in place, under the same file name, when its album
 * changes, and a changed album has a new signature: the signature in the
 * query makes the URL change with the cover, so the WebView's image cache
 * never serves the former image, and an unchanged cover keeps its URL.
 * The query is not part of the file's path for the WebView's file server.
 */
export function coverSrcOf(album: Pick<MediaAlbum, "coverUri" | "signature">): string | null {
    if (!album.coverUri) return null;
    const src = Capacitor.convertFileSrc(album.coverUri);
    if (album.signature === "") return src;
    return `${src}${src.includes("?") ? "&" : "?"}v=${encodeURIComponent(album.signature)}`;
}

/** An album cover for the keys that show it, loaded once per URL. */
interface CoverEntry {
    state: "loading" | "loaded" | "failed";
    /** The loaded image; null while it loads or after its load failed. */
    img: HTMLImageElement | null;
    /** The decks drawn without this cover, refreshed when it loads. */
    waiting: Set<string>;
}

/** A face as the controller draws it: cover is null unless its image is at hand. */
interface DrawnFace {
    face: KeyFace;
    cover: HTMLImageElement | null;
}

interface HeldPress {
    key: number;
    at: number;
    timer: ReturnType<typeof setTimeout> | undefined;
}

/** While the gallery page is mounted on the mobile, the deck switches
 *  to a remote-control layout: thumbnail tiles fill the top of the
 *  deck, with the last three keys reserved for prev / next / back. */
interface GalleryImageRef {
    /** Remote URL the WebView (and the controller's <img>) can load. */
    url: string;
    /** Index in the full image list — sent to the mobile on press so
     *  it knows which image to open in fullscreen. */
    index: number;
}

/**
 * The Stream Deck controller. Each connected deck shows its home
 * surface: the keys of its current page in the layout of its model
 * (streamdeck.keys). A model with no stored layout has the Notes profile:
 * key 0 a new note, key 1 the gallery shortcut, keys 2 to 4 the
 * note-page keys, painted only while a note page is mounted. A deck
 * whose model or grid is not in the table gets the Notes page of its own
 * grid.
 *
 * The note-page video and audio keys add an entry that records at
 * once. While a note records (NOTE_RECORDING, from the audio entry or
 * the video camera), the key of that recording is a stop key whose
 * press fires STREAMDECK_STOP_RECORDING, and the other one waits.
 *
 * Takeovers keep priority over the home surface: while the camera
 * streams, the camera streamer owns every key and its presses; while the
 * gallery page is mounted, the deck is a remote of thumbnails. Leaving
 * either repaints the whole home surface.
 *
 * Painting. A full paint (attach, page switch, layout change of the
 * deck's model, end of a takeover, a stale deck on visible) writes every
 * key of the page; a later full paint of the same deck stops an earlier
 * one between two keys, so a page switch never leaves keys of two pages.
 * A state refresh (note page mounted or not, a player change, a library
 * change, a cover loaded) writes only the keys whose face changed, read
 * from a face cache that records a face once its write went through.
 * One refresh runs per deck at a time: a refresh asked for meanwhile
 * makes the running one pass over the keys again, so a key never keeps
 * the face of a state already left. A deck is lit while the screen is
 * on, the app in front or behind another app, or off with keep-awake
 * on: presses still arrive then, and the deck serves as a remote with
 * the phone locked, so it is painted. The screen's state comes from the
 * plugin (screenState, screenChanged); without it, the page's
 * visibility stands for the screen. A dimmed deck (screen off without
 * keep-awake, brightness 0) is not written: a full paint it misses marks
 * it stale, and the screen back on paints it whole, while every other
 * deck only gets a state refresh, since a dimmed deck keeps its images.
 * A press on a dimmed deck runs no key: it lights the decks, which
 * then take presses as with keep-awake, until PRESS_LIT_MS pass without
 * a press, the screen still off, or the screen comes back on. A press
 * delivered more than STALE_PRESS_MS after it happened runs nothing,
 * logged (deckPressAge): the WebView suspends the page with the screen
 * off and delivers the presses of that time at once when it resumes.
 *
 * Keep-awake has three modes (deckSleep): "lit" keeps every key working
 * with the screen off, "media" keeps the deck for the music only, "neo"
 * as "media" with the Neo's lights kept on. Asleep in "media" or "neo"
 * (the screen off, _asleep), the keys that need the screen
 * (needsScreen: notes, gallery, media library) show 🌙 and do nothing,
 * the music and page keys work and their faces follow the player, and
 * the gallery remote gives the deck back to the home surface until the
 * screen is on again. About a minute after the screen goes off the
 * WebView suspends this page; kept lit, the deck's media, album and
 * page keys are run by the plugin itself then (_syncNative hands it every page of
 * the layout with its faces), whose presses arrive marked
 * handledNatively and are never run here. While the plugin runs them
 * (its nativeKeys event, and the screen off or the phone locked as read
 * here), it writes the home surface of a deck it holds a layout of, and
 * this page writes none of it (_nativeOwns); a page the plugin turns to
 * is adopted (_adoptNativePages). When either word ends it, the page
 * reads the plugin's pages again, adopts them, and paints the deck whole
 * (_takeBackNative).
 *
 * Locked phone. The gallery remote's thumbnails are private: while the
 * phone is locked (_locked: the plugin's KeyguardManager.isDeviceLocked,
 * the screen off counting as locked, and a lock not read yet too), a lit
 * deck shows the remote with neutral faces (🔒, blank keys, « Retour »),
 * its thumbnail and page keys do nothing, and the user unlocking
 * (lockChanged) paints it whole again. No broadcast tells a lock with the
 * screen on, so while the remote is shown the plugin polls the lock
 * (watchLock) and sends each change as lockChanged; the remote's opening,
 * each of its thumbnail and page presses and the page back to visible
 * read the lock first (screenState), a failed read at a press counting
 * as locked. A lockChanged or screenChanged that comes during such a read
 * is newer than its reading, which is dropped then (_freshLock).
 * The home surface shows no private content, so its keys, the media keys
 * among them, keep working locked; the audio and video keys start no
 * recording then (runDeckAction), their stop still works. A press that
 * would start one reads the lock first, as no poll watches the lock
 * outside the gallery, a failed read counting as locked. The lock is
 * published as phoneLocked for the recording starts that follow a press.
 *
 * Neo touch points. The left touch point plays the previous track, the
 * right one the next (NEO_TOUCH_ACTIONS), on every page of the home
 * surface, as a media key would, in every sleep mode where the media
 * keys work; they run nothing while the camera streamer or the gallery
 * remote owns the deck, and a tap on a dimmed deck lights it as a key
 * press does. They change neither the page nor a face. Handed to the
 * plugin with the media keys (_syncNative), they are run by it while the
 * page is suspended: such a tap arrives marked handledNatively and runs
 * nothing here, and a tap delivered late is dropped, as a key press is.
 *
 * Neo LEDs. Each touch point has a LED, driven by the plugin from the
 * config the controller sends (neoLedsConfig): the LED settings
 * (STREAMDECK_NEO_LEDS, read from storage at boot), which side's action
 * is usable now (neoLedUsable; neither while the camera streamer or the
 * gallery remote owns the deck) and whether they show: while the decks
 * are lit, except asleep in "media". The config goes only to a plugin
 * with a Neo connected, and only when it changed, or when a Neo connects. A
 * previous or next track that a touch point or a media key started
 * flashes the LED of its side (flashNeoLed), with the flash setting on.
 * While the plugin runs the media keys and the touch points itself, the
 * page suspended, it flashes the LED of a track change it runs and reads
 * the usable sides from the queue (the config's glow and glowWhenUsable).
 * None of it reads the page the deck shows: a page turned here or by the
 * plugin leaves the LEDs as they are.
 *
 * Media keys. The player's snapshot and the library feed the faces; the
 * controller calls no player method other than snapshot and subscribe
 * except from the press of a media key, so no paint, page switch or
 * library change starts playback. The library is read when a face first
 * needs an album, then once per libraryChanged, the faces keeping the
 * former read until the new one lands. A cover is never awaited by a
 * paint: an album key is drawn with its text face (or the cover it
 * shows already) and the cover's load ends with a state refresh of the
 * keys waiting for it.
 *
 * On-screen input. The key editor's live view sends presses and
 * touch-point taps through deckScreenInput; the keyChanged and neoTouched
 * handlers take them as they take the plugin's (listenDeckInput), so a
 * press on the screen meets every rule above: the debounce, the camera
 * streamer and the gallery remote, the deck's current page, the lock read
 * before a recording. While the plugin runs the keys (_nativeRuns), an
 * on-screen press runs nothing, logged: the plugin turns the pages then.
 *
 * Multi-deck: every connected deck is driven in parallel. The image
 * renderer uses the deck's keyImage.{w,h,format,rotation}, so it works
 * on every model (72/80/96/120 px keys, JPEG or PNG-for-BMP).
 */
export class StreamDeckController {
    private decks = new Map<string, DeckInfo>();
    private listeners: PluginListenerHandle[] = [];
    /** When true, the home surface and its presses are suspended so the
     * camera streamer (or any future taker-over) owns the deck surface. */
    private cameraStreaming = false;
    /** Last user-set brightness per deck. Stream Deck firmware doesn't
     *  expose getBrightness, so we cache the value at the moment we
     *  send setBrightness — used to restore the deck's pre-sleep
     *  brightness once the deck is lit again after a dim to 0. */
    private lastBrightness = new Map<string, number>();
    private static readonly DEFAULT_BRIGHTNESS = 50;
    /** When the page became hidden. A hide longer than
     *  HEALTH_CHECK_AFTER_HIDDEN_MS makes the return to visible ask the
     *  plugin for each deck's health and restart only the sick ones, a
     *  deck silent over the whole hide included (see
     *  _resumeAfterLongHide); a brief hide only restores brightness
     *  and catches the faces up. */
    private hiddenAt = 0;
    /** Per-key timestamp of the last accepted press. The debounce
     *  budget is per key, not shared: the 150 ms rule protects against
     *  the IME-storm WebView crash that mashing the Note key causes
     *  (a note opens a textarea, the keyboard shows and hides), and a
     *  shared budget would drop a legitimate press of another key right
     *  after it, such as Audio just after Note. */
    private lastPressAt = new Map<number, number>();
    private static readonly NOTE_DEBOUNCE_MS = 150;
    /** Per-touch-point timestamp of the last accepted tap, debounced as
     *  the keys are (NOTE_DEBOUNCE_MS). */
    private lastTouchAt = new Map<number, number>();
    /** The Neo LED settings, from storage at boot, then STREAMDECK_NEO_LEDS. */
    private neoLeds: NeoLedSettings = storedNeoLedSettings();
    private neoLedsListener?: (e: Event) => void;
    /** The last Neo LED config sent, as JSON; null before the first. */
    private neoLedsSent: string | null = null;
    /** True while a NoteComponent is mounted. Drives the faces of the
     *  note-page keys (video/audio/location) and whether their presses
     *  fire the STREAMDECK_ADD_* events. */
    private noteActive = false;
    private noteActiveListener?: (e: any) => void;
    /** The note recording under way (NOTE_RECORDING), null when none:
     *  its key is a stop key, whose press fires STREAMDECK_STOP_RECORDING. */
    private recording: RecordingKind | null = null;
    private recordingListener?: (e: Event) => void;
    /** True while the gallery page is mounted on the mobile. The
     *  deck's layout flips to a thumb-grid + nav when this is on. */
    private galleryActive = false;
    private galleryImages: GalleryImageRef[] = [];
    private galleryPage = 0;
    private galleryActiveListener?: (e: any) => void;
    /** What the deck does while the phone sleeps, from Options › Mise en
     *  veille via STREAMDECK_KEEP_AWAKE ({ mode }). "off" dims it with the
     *  screen; "lit", "media" and "neo" (keep-awake) keep it lit with the
     *  screen off, the LCDs keeping their image, "media" and "neo" for
     *  the music only (_asleep), "neo" with the Neo's lights on. A kept-lit deck works reliably only with the keepAwake
     *  power option, which keeps the USB bus up and which
     *  deckSleepCoupling turns on with it, and lets the deck go dark
     *  with. Read from localStorage at boot, so it holds from the first
     *  event without waiting for the Options section's mount. */
    private deckSleep: DeckSleepMode = "off";
    private keepAwakeListener?: (e: any) => void;
    /** Whether the phone's screen is on, from the plugin's screenState
     *  and screenChanged; null until the plugin tells, and where it
     *  cannot: the page's visibility stands for it then. */
    private screenOn: boolean | null = null;
    /** Whether the phone is locked, from the plugin's screenState,
     *  screenChanged and lockChanged; null until the plugin tells, which
     *  counts as locked (_locked). */
    private deviceLocked: boolean | null = null;
    /** Grows at each lockChanged and screenChanged: a lock read that
     *  sees it grow meanwhile is older than the event (_freshLock). */
    private lockEvents = 0;
    /** Whether the plugin was asked to poll the lock (watchLock): while
     *  the gallery remote is shown. */
    private lockWatched = false;
    /** The reader of the lock this controller published (phoneLock). */
    private readonly lockReader = () => this._locked();
    /** Whether the decks were dimmed for the sleep and not lit since. */
    private dimmed = false;
    /** Whether a press on a dimmed deck lit the decks, the screen off;
     *  pressLitTimer dims them again (PRESS_LIT_MS). */
    private pressLit = false;
    private pressLitTimer: ReturnType<typeof setTimeout> | undefined;
    /** When the screen went off, 0 while it is on. */
    private screenOffAt = 0;
    /** When the last stretch off that no health check covered yet
     *  began, 0 when none: a deck that sent no input report since then
     *  may have a pipe gone quiet over that sleep. A stretch over before
     *  the page was hidden does not count for the hide. */
    private lastOffAt = 0;
    private readonly layouts: DeckLayoutSource;
    private readonly media: DeckMediaDeps | null;
    private readonly log: (text: string) => void;
    private readonly mirror: Pick<DeckMirror, "keyWritten" | "forget">;
    private readonly screenInput: Pick<DeckScreenInput, "addListener">;
    private readonly actionDeps: DeckActionDeps;
    private layoutUnsubscribe?: () => void;
    /** The current page of each deck, by deckId, for the app's run: a
     *  deck that reconnects after a sleep comes back on its page. It is
     *  clamped to the page count of the deck's layout at each use. */
    private pages = new Map<string, number>();
    /** deckId → key → faceKey of the face the key shows, recorded once
     *  its write went through; a key without an entry is written by the
     *  next refresh. */
    private faces = new Map<string, Map<number, string>>();
    /** deckId → number of the last full paint started; a paint whose
     *  number is no longer the last one stops. */
    private paintGen = new Map<string, number>();
    /** deckId → number of the full paint under way, absent once it ended. */
    private painting = new Map<string, number>();
    /** deckId → the state refresh under way, absent once it ended. */
    private refreshing = new Map<string, RefreshRun>();
    /** Decks whose last full paint was skipped while dimmed. */
    private stale = new Set<string>();
    /** Presses from decks not known yet, by deckId, in arrival order. */
    private held = new Map<string, HeldPress[]>();
    /** Decks already logged for a model or grid outside the table. */
    private offTableLogged = new Set<string>();
    /** The player fields the faces read; null without a player. */
    private playerFace: PlayerFaceState | null = null;
    private playerUnsubscribe?: () => void;
    /** Bumped by libraryChanged: a library read of an older generation is dropped. */
    private libraryGen = 0;
    /** The generation of the last library read started, -1 before any. */
    private libraryReadGen = -1;
    /** The last library read that landed; null before it, or after a failed read. */
    private library: LibraryView | null = null;
    /** Album states of the current library, by reference. */
    private albumStates = new Map<string, DeckAlbumState>();
    /** Covers by URL; a landing library read keeps only those of its albums. */
    private covers = new Map<string, CoverEntry>();
    /** deckId → what was last handed to the plugin as the deck's layout
     *  (_syncNative), so the same faces are rendered and sent once. */
    private nativeSigs = new Map<string, string>();
    /** The decks the plugin was handed a layout of, not forgotten since. */
    private nativeHeld = new Set<string>();
    /** deckId → the page the plugin was last told or told of (_syncNative,
     *  _adoptNativePages), so a page is sent once. */
    private nativePageSent = new Map<string, number>();
    /** Whether the plugin runs the keys, as its nativeKeys event and
     *  nativeKeysState last said. */
    private nativeRoute = false;
    /** Whether the plugin ran the keys at the last _nativeCheck. */
    private nativeRan = false;
    /** The take back under way (_takeBackNative), null when none: the
     *  deck stays the plugin's until it ends. */
    private takingBack: Promise<void> | null = null;

    constructor(
        private readonly eventBus: EventBusLike,
        private readonly noteService: NoteServiceLike,
        deps: DeckKeyDeps = {},
    ) {
        this.layouts = deps.layouts ?? staticLayoutSource();
        this.media = deps.media ?? null;
        this.log = deps.log ?? ((text) => streamDeckEventLog.add(text));
        this.mirror = deps.mirror ?? deckMirror;
        this.screenInput = deps.screenInput ?? deckScreenInput;
        this.actionDeps = {
            trigger: (name, payload) => this.eventBus.trigger(name, payload),
            newNoteId: () => this.noteService.getNewId(),
            media: this.media,
            album: (ref) => this._albumState(ref),
            log: (text) => this.log(text),
        };
        if (this.media) {
            this.playerFace = playerFaceState(this.media.player.snapshot());
            this.playerUnsubscribe = this.media.player.subscribe((snap) => this._playerChanged(snap));
        }
        // Register the note-page bus listener IMMEDIATELY, not after
        // the awaits in start(), which on first boot can take 100+ ms
        // (listDecks and three plugin addListener calls). A note page
        // mounted meanwhile fires STREAMDECK_NOTE_PAGE_ACTIVE into the
        // bus; without a listener, noteActive would stay false and the
        // note-page keys blank until the page mounts again.
        if (this.eventBus.addEventListener) {
            this.noteActiveListener = (e: any) => {
                this.setNoteActive(!!e?.detail?.active).catch((err) =>
                    console.warn("[streamdeck] setNoteActive:", err),
                );
            };
            this.eventBus.addEventListener(
                Events.STREAMDECK_NOTE_PAGE_ACTIVE,
                this.noteActiveListener,
            );
            this.recordingListener = (e: Event) => {
                const detail = (e as CustomEvent<{ kind?: unknown; active?: unknown } | undefined>).detail;
                const kind = detail?.kind;
                if (kind !== "audio" && kind !== "video") return;
                this.setRecording(kind, !!detail?.active).catch((err) =>
                    console.warn("[streamdeck] setRecording:", err),
                );
            };
            this.eventBus.addEventListener(Events.NOTE_RECORDING, this.recordingListener);
            this.galleryActiveListener = (e: any) => {
                const active = !!e?.detail?.active;
                const images: GalleryImageRef[] = active
                    ? (e?.detail?.images ?? [])
                    : [];
                this.setGalleryActive(active, images).catch((err) =>
                    console.warn("[streamdeck] setGalleryActive:", err),
                );
            };
            this.eventBus.addEventListener(
                Events.STREAMDECK_GALLERY_PAGE_ACTIVE,
                this.galleryActiveListener,
            );
            this.keepAwakeListener = (e: any) => {
                const next = e?.detail?.mode;
                if (!isDeckSleepMode(next) || next === this.deckSleep) return;
                const wasLit = this._deckLit();
                const wasAsleep = this._asleep();
                this.deckSleep = next;
                this._nativeCheck();
                // Applied at once while the screen is off: keeping the
                // deck lit lights the decks back up (~50 ms of USB
                // traffic) and catches up the faces they missed while
                // dimmed; letting it go dark dims them, so the deck does
                // not drain power needlessly. A deck a press lit stays
                // lit. Between "lit" and the music modes, the surface
                // follows; the Neo's lights follow every change.
                if (this._deckLit() !== wasLit) this._applyLit(this._deckLit());
                else if (this._asleep() !== wasAsleep) this._asleepChanged();
                this._syncNativeAll();
                this._pushNeoLeds();
            };
            this.eventBus.addEventListener(
                Events.STREAMDECK_KEEP_AWAKE,
                this.keepAwakeListener,
            );
            this.neoLedsListener = (e: Event) => {
                const settings = (e as CustomEvent<{ settings?: NeoLedSettings } | undefined>).detail?.settings;
                if (!settings) return;
                this.neoLeds = settings;
                this._pushNeoLeds();
            };
            this.eventBus.addEventListener(Events.STREAMDECK_NEO_LEDS, this.neoLedsListener);
        }
        this.layoutUnsubscribe = this.layouts.subscribe((model) => this._layoutChanged(model));
        // The stored deckSleep, read now rather than awaited from the
        // Options section: the controller may handle a visibilitychange
        // (a brief sleep during the cold-start hardware probe) before
        // that section mounts, or before app boot applies the setting.
        if (typeof localStorage !== "undefined") this.deckSleep = storedDeckSleep();
    }

    setCameraStreaming(active: boolean): void {
        this.cameraStreaming = active;
        this._syncNativeAll();
        this._pushNeoLeds();
    }

    /** Mount or unmount the note page: the note-page keys show or
     *  blank on every lit deck, through a state refresh that writes
     *  only the keys whose face changed. The camera streamer and the
     *  gallery remote take precedence: no key is written while either
     *  owns the deck. */
    async setNoteActive(active: boolean): Promise<void> {
        if (this.noteActive === active) return;
        this.noteActive = active;
        for (const info of this.decks.values()) await this._refreshFaces(info);
    }

    /** A recording of kind started (active) or ended: the key that
     *  stops it shows or goes, through a state refresh. The end of a
     *  kind not under way changes nothing. */
    async setRecording(kind: RecordingKind, active: boolean): Promise<void> {
        const next = active ? kind : (this.recording === kind ? null : this.recording);
        if (next === this.recording) return;
        this.recording = next;
        for (const info of this.decks.values()) await this._refreshFaces(info);
    }

    /** Switch the deck into / out of gallery-remote mode. When `active`
     *  is true and `images` is non-empty, the entire deck flips to a
     *  thumbnail-grid layout: keys 0..N-4 paint the current page of
     *  thumbs, the last three keys are reserved for prev / next /
     *  back navigation. When deactivated, the deck repaints its
     *  home surface. */
    async setGalleryActive(active: boolean, images: GalleryImageRef[] = []): Promise<void> {
        const wasActive = this.galleryActive;
        this.galleryActive = active;
        this.galleryImages = active ? images.slice() : [];
        this.galleryPage = 0;
        this._watchLock(active);
        this._syncNativeAll();
        this._pushNeoLeds();
        // The thumbnails' first paint follows the lock read now; a
        // gallery left meanwhile leaves the surface to that call.
        if (active) {
            const fresh = await this._freshLock();
            if (fresh !== null) this.deviceLocked = fresh;
            this._nativeCheck();
            if (!this.galleryActive) return;
        }
        if (this.cameraStreaming) return;
        for (const info of this.decks.values()) {
            if (active) {
                await this._galleryPaintOrMark(info);
            } else if (wasActive) {
                await this._paintHome(info);
            }
        }
    }

    /** Set deck brightness, remembering the value so we can restore it
     *  after sleep. Callers that adjust brightness should use this
     *  wrapper rather than StreamDeckPlugin.setBrightness directly,
     *  otherwise their value is lost across the next sleep cycle. */
    async setBrightness(deckId: string, percent: number): Promise<void> {
        const clamped = Math.max(0, Math.min(100, Math.round(percent)));
        this.lastBrightness.set(deckId, clamped);
        await StreamDeckPlugin.setBrightness({ deckId, percent: clamped });
    }

    getBrightness(deckId: string): number {
        return this.lastBrightness.get(deckId)
            ?? StreamDeckController.DEFAULT_BRIGHTNESS;
    }

    /** The library's index changed (a scan, a root added or removed):
     *  album keys are resolved again, and a cover loads again only when
     *  its URL changed with its album (coverSrcOf), so a key whose face
     *  is the same is not written. The library is read again only when a
     *  key shows an album; until then the faces keep the former read. */
    libraryChanged(): void {
        this.libraryGen++;
        this._refreshAll();
    }

    /** The page of thumbnails the gallery remote shows, 0-based. */
    currentGalleryPage(): number {
        return this.galleryPage;
    }

    /** The current page of deckId, 0-based; 0 for a deck never seen. */
    currentPage(deckId: string): number {
        const deck = this.decks.get(deckId);
        if (!deck) return this.pages.get(deckId) ?? 0;
        return this._pageOf(deckId, this._pagesOf(deck).length);
    }

    /** Show page on every connected deck of model, as the key editor's
     *  page tab does: the page is set and painted on a lit deck. */
    showPage(model: DeckModel, page: number): void {
        const target = Number.isInteger(page) ? page : 0;
        for (const deck of this.decks.values()) {
            if (deck.model !== model || !this._followsModel(deck)) continue;
            this.pages.set(deck.deckId, target);
            this._paintOrMark(deck);
        }
    }

    /** Repaint the surface the current page owns on every known deck:
     *  the gallery remote, or the whole home surface. Used by the
     *  camera streamer when it stops, so the deck shows its keys again. */
    async repaintAll(): Promise<void> {
        if (this.cameraStreaming) return;
        for (const info of this.decks.values()) {
            if (this._galleryShown()) {
                await this._galleryPaintOrMark(info);
                continue;
            }
            await this._paintHome(info);
        }
    }

    async start(): Promise<void> {
        // Pick up decks already connected at boot time. They are painted
        // once the key handler listens (below): the plugin drops a held
        // press after 10 s, and painting takes USB writes per key.
        const bootDecks: DeckInfo[] = [];
        try {
            const r = await StreamDeckPlugin.listDecks();
            for (const d of r.decks) {
                this.decks.set(d.deckId, d);
                bootDecks.push(d);
            }
        } catch (e) {
            console.warn("[streamdeck] listDecks at boot failed:", e);
        }

        this.listeners.push(
            await StreamDeckPlugin.addListener("deckConnected", async (ev) => {
                const info = ev.info ?? (await StreamDeckPlugin.getDeckInfo({
                    deckId: ev.deckId,
                }));
                this.decks.set(info.deckId, info);
                this._replayHeld(info.deckId);
                if (info.touchPoints > 0) this._pushNeoLeds(true);
                await this._attach(info);
            }),
        );

        this.listeners.push(
            await StreamDeckPlugin.addListener("deckDisconnected", (ev) => {
                this.decks.delete(ev.deckId);
                this.faces.delete(ev.deckId);
                this.nativeSigs.delete(ev.deckId);
                this.nativeHeld.delete(ev.deckId);
                this.nativePageSent.delete(ev.deckId);
                this.stale.delete(ev.deckId);
                this.painting.delete(ev.deckId);
                this.refreshing.delete(ev.deckId);
                this.mirror.forget(ev.deckId);
                // A paint still under way for the deck stops at its next key.
                this.paintGen.set(ev.deckId, (this.paintGen.get(ev.deckId) ?? 0) + 1);
            }),
        );

        // The key and touch-point handlers take the plugin's events and
        // the live view's (listenDeckInput): a key pressed on the screen
        // runs the very path a key pressed on the deck runs.
        this.listeners.push(
            await listenDeckInput(StreamDeckPlugin, "keyChanged", (ev) => {
                if (!ev.pressed) return;
                if (ev.onScreen && this._screenPressRefused(`key ${ev.key}`)) return;
                // The plugin ran this media key itself: the page only
                // notes the press, the player's change arriving as usual.
                if (ev.handledNatively) {
                    this.lastPressAt.set(ev.key, Date.now());
                    if (this.pressLit) this._armPressLit();
                    return;
                }
                // A press the suspended page receives late runs nothing:
                // the presses of a sleep replayed at once are not wanted.
                const late = staleBy(ev, Date.now());
                if (late !== null) {
                    const s = (late / 1000).toFixed(1);
                    this.log(`streamdeck key ${ev.key}: stale press dropped, ${s} s late`);
                    console.info(`[streamdeck] stale press dropped: deck=${ev.deckId} key=${ev.key} ${late} ms late`);
                    return;
                }
                // While the camera streamer owns the deck, the streamer
                // itself listens to keyChanged to stop. Suppress every
                // surface key so the press doesn't double-trigger.
                if (this.cameraStreaming) return;
                // Per-key throttle ~6.6 presses/s — protects key 0
                // against the IME-storm WebView crash without blocking
                // legit cross-key sequences. See lastPressAt comment.
                const now = Date.now();
                const lastPress = this.lastPressAt.get(ev.key) ?? 0;
                if (now - lastPress < StreamDeckController.NOTE_DEBOUNCE_MS) return;
                if (this.dimmed && !this._deckLit() && this.decks.has(ev.deckId)) {
                    // A press on a dimmed deck lights it; its key does not
                    // run. A deck not known yet keeps its press (_press).
                    this.lastPressAt.set(ev.key, now);
                    this.log(`streamdeck key ${ev.key}: deck lit, key not run`);
                    this._lightByPress();
                    return;
                }
                if (this.pressLit) this._armPressLit();
                if (this._galleryShown()) {
                    this._handleGalleryKey(ev.deckId, ev.key, now);
                    return;
                }
                if (!this.layouts.isReady()) {
                    // The key under the finger follows the stored
                    // layout: the press runs once it is read, in order.
                    this.lastPressAt.set(ev.key, now);
                    void this.layouts.ready().then(() => {
                        if (this.cameraStreaming || this._galleryShown()) return;
                        this._press(ev.deckId, ev.key, now);
                    });
                    return;
                }
                this._press(ev.deckId, ev.key, now);
            }, this.screenInput),
        );

        this.listeners.push(
            await listenDeckInput(StreamDeckPlugin, "neoTouched", (ev) => {
                if (!ev.pressed) return;
                if (ev.onScreen && this._screenPressRefused(`touch ${ev.index}`)) return;
                // The plugin ran this tap itself: the page only notes it.
                if (ev.handledNatively) {
                    this.lastTouchAt.set(ev.index, Date.now());
                    if (this.pressLit) this._armPressLit();
                    return;
                }
                // A tap the suspended page receives late runs nothing.
                const late = staleBy(ev, Date.now());
                if (late !== null) {
                    const s = (late / 1000).toFixed(1);
                    this.log(`streamdeck touch ${ev.index}: stale touch dropped, ${s} s late`);
                    console.info(`[streamdeck] stale touch dropped: deck=${ev.deckId} index=${ev.index} ${late} ms late`);
                    return;
                }
                this._touch(ev.deckId, ev.index);
            }, this.screenInput),
        );

        // The handler above is subscribed: the plugin delivers the
        // presses it held since launch (a launch by USB attach can see
        // one before this point), through that handler, then every
        // later one directly.
        StreamDeckPlugin.keyListenerReady().then((r) => {
            if (r.delivered > 0 || r.dropped > 0) {
                console.info(
                    `[streamdeck] held key events: delivered ${r.delivered}, dropped ${r.dropped}`,
                );
            }
        }).catch((e) => console.warn("[streamdeck] keyListenerReady:", e));

        // The boot decks wait for the stored layouts before their paint;
        // start() does not wait with them.
        const bootPaint = async () => {
            for (const d of bootDecks) await this._attach(d);
        };
        if (this.layouts.isReady()) await bootPaint();
        else bootPaint().catch((e) => console.warn("[streamdeck] boot paint:", e));

        // The PAGE_ACTIVE bus listener is registered eagerly in the
        // constructor — see the comment there.

        // The deck dims with the screen, not with the page: behind
        // another app, screen on, it stays lit and its keys keep working.
        setPhoneLockSource(this.lockReader);
        this.listeners.push(
            await StreamDeckPlugin.addListener("screenChanged", (ev) =>
                this._screenChanged(!!ev?.on, typeof ev?.locked === "boolean" ? ev.locked : undefined)),
        );
        this.listeners.push(
            await StreamDeckPlugin.addListener("lockChanged", (ev) => {
                this.lockEvents++;
                this._lockChanged(!!ev?.locked);
            }),
        );
        this.listeners.push(
            await StreamDeckPlugin.addListener("nativeKeys", (ev) => this._nativeKeysEvent(ev)),
        );
        try {
            const r = await StreamDeckPlugin.screenState();
            const wasLocked = this._locked();
            if (typeof r?.on === "boolean" && this.screenOn === null) {
                this.screenOn = r.on;
                if (!r.on) this.screenOffAt = this.lastOffAt = Date.now();
            }
            if (typeof r?.locked === "boolean" && this.deviceLocked === null) this.deviceLocked = r.locked;
            this._lockedSince(wasLocked);
        } catch (e) {
            console.warn("[streamdeck] screenState:", e);
        }
        // A page started while the plugin runs the keys leaves it the
        // decks, on the pages it shows.
        try {
            const r = await StreamDeckPlugin.nativeKeysState();
            if (r?.active === true) this._nativeKeysEvent(r);
        } catch (e) {
            console.warn("[streamdeck] nativeKeysState:", e);
        }
        this._pushNeoLeds();

        // The page hidden: the decks dim here only when the screen's
        // state is unknown (no screenState), the page standing for the
        // screen; otherwise screenChanged dims them with the screen.
        // setBrightness(0) is a feature-report write on EP0, safe beside
        // the reader, and leaves the key images and the interrupt-IN
        // pipe alone; reset() would not: after it, post-wake presses can
        // stop reaching the reader. On the way back a brief hide restores
        // brightness and catches the faces up, a long one checks the
        // decks' health first (_resumeAfterLongHide).
        document.addEventListener("visibilitychange", () => {
            if (this._isHidden()) {
                this.hiddenAt = Date.now();
                if (this.screenOffAt === 0) this.lastOffAt = 0;
                if (this.screenOn !== null) return;
                if (this.deckSleep !== "off") {
                    // The page hidden stands for the screen off: locked,
                    // and asleep in "media" or "neo".
                    this._lockedSince(false);
                    if (isMusicSleep(this.deckSleep)) this._asleepChanged();
                    // The deck kept lit during sleep skips the dim, so
                    // the LCDs keep their last frame. USB stays
                    // enumerated only with the plugin's keepAwake power
                    // option (wake lock and heartbeat), which keeping
                    // the deck lit also turns on (deckSleepCoupling);
                    // without it the deck may flicker or go dark, and a
                    // press reaches neither the reader nor the
                    // wake-on-keypress path.
                    return;
                }
                this._applyLit(false);
                return;
            }
            const hiddenFor = this.hiddenAt > 0 ? Date.now() - this.hiddenAt : 0;
            this.hiddenAt = 0;
            // A pipe goes quiet over a sleep, not behind another app: with
            // the screen's state known, a deck is quiet when it sent
            // nothing since the screen last went off, and a hide with the
            // screen on throughout asks for no quiet deck.
            const quietFor = this.screenOn === null ? hiddenFor : this._takeQuietSpan();
            // The lock may have changed unseen during the hide: the
            // surfaces restored follow the lock read now. Hidden again
            // meanwhile, a deck lit behind another app gets the lock's
            // change (_lockChanged); visible, the restore paints it.
            void this._freshLock().then((fresh) => {
                if (this._isHidden()) {
                    if (fresh !== null) this._lockChanged(fresh);
                    return;
                }
                if (fresh !== null) this.deviceLocked = fresh;
                this._nativeCheck();
                if (shouldCheckHealth(hiddenFor)) {
                    this._resumeAfterLongHide(hiddenFor, quietFor).catch((e) =>
                        console.warn("[streamdeck] resume after long hide:", e),
                    );
                    return;
                }
                for (const info of this.decks.values()) this._restoreOnVisible(info);
            });
        });
    }

    /**
     * Return to visible after a hide of {@code hiddenForMs}. The plugin
     * reports each deck's health (getSessionHealth, no USB transfer) and
     * only the decks it finds sick are restarted, through
     * restartSessions({deviceNames}). {@code quietForMs}, the time since
     * the screen last went off (the whole hide when the screen's state is
     * unknown), goes as quietForMs: an interrupt-IN pipe can go quiet
     * over a sleep and look like an idle deck, so a deck that sent no
     * input report since then is sick (quiet), while one that did, as the
     * press that woke the phone, has proved its pipe and keeps its
     * session. A hide behind another app, screen on, gives 0: an idle
     * deck there is no sick one. It runs on the return to visible and on
     * the screen back on after a long stretch off, the app in front or
     * not, since a lit deck behind another app takes presses too.
     * deckConnected restores and repaints a restarted deck; every other
     * deck is restored here, while the decks are lit. A failed health
     * query restarts nothing.
     */
    private async _resumeAfterLongHide(hiddenForMs: number, quietForMs = hiddenForMs): Promise<void> {
        let plan = planSickRestart(undefined);
        try {
            const r = await StreamDeckPlugin.getSessionHealth({ quietForMs });
            plan = planSickRestart(r?.decks);
        } catch (e) {
            console.warn("[streamdeck] getSessionHealth on visible:", e);
        }
        if (plan.deviceNames.length > 0) {
            console.info(`[streamdeck] restarting sick deck(s): ${plan.reasons.join(", ")}`);
            StreamDeckPlugin.restartSessions({ deviceNames: plan.deviceNames }).catch((e) =>
                console.warn("[streamdeck] restartSessions on visible:", e),
            );
        }
        // Dimmed again while the query ran: the screen back on restores.
        if (!this._deckLit()) return;
        for (const info of this.decks.values()) {
            if (plan.deckIds.includes(info.deckId)) continue;
            this._restoreOnVisible(info);
        }
    }

    /** Back to visible, or the screen back on: the deck's cached brightness, then the surface
     *  the current page owns, unless the camera streamer holds it. A
     *  dimmed deck kept its images (setBrightness(0) leaves them), so
     *  the home surface gets a state refresh, and a full paint only
     *  when one was missed while dimmed. */
    private _restoreOnVisible(info: DeckInfo): void {
        this.dimmed = false;
        if (this._lockedGalleryFirst(info, "visible")) return;
        StreamDeckPlugin.setBrightness({
            deckId: info.deckId,
            percent: this.getBrightness(info.deckId),
        }).catch((e) =>
            console.warn("[streamdeck] restore brightness:", e),
        );
        if (this.cameraStreaming) return;
        if (this._galleryShown()) {
            this._paintGallery(info).catch((e) =>
                console.warn("[streamdeck] gallery repaint on visible:", e),
            );
            return;
        }
        this._catchUp(info);
    }

    /**
     * The gallery remote on a deck about to light while the phone is
     * locked: its neutral faces are written first and its brightness
     * comes back after, since a dimmed or reopened deck may still hold
     * thumbnails. False, and nothing done, otherwise.
     */
    private _lockedGalleryFirst(info: DeckInfo, why: string): boolean {
        if (this.cameraStreaming || !this._galleryShown() || !this._locked()) return false;
        this._paintGallery(info)
            .catch((e) => console.warn(`[streamdeck] gallery paint on ${why} deckId=${info.deckId}:`, e))
            .then(() => StreamDeckPlugin.setBrightness({ deckId: info.deckId, percent: this.getBrightness(info.deckId) }))
            .catch((e) => console.warn(`[streamdeck] brightness on ${why} deckId=${info.deckId}:`, e));
        return true;
    }

    /** A deck lit again: a full paint when it is stale, else a refresh. */
    private _catchUp(info: DeckInfo): void {
        if (this.stale.has(info.deckId)) {
            this._paintSurface(info).catch((e) =>
                console.warn(`[streamdeck] paint deckId=${info.deckId}:`, e),
            );
        } else {
            this._refreshFaces(info).catch((e) =>
                console.warn(`[streamdeck] refresh deckId=${info.deckId}:`, e),
            );
        }
    }

    /** Whether the decks are lit (_deckLit): the screens of the music playing follow it. */
    isLit(): boolean {
        return this._deckLit();
    }

    /** Whether the plugin draws the Neo's strip itself now: the screen
     *  off or the phone locked (_locked), when the page cannot run, and
     *  the deck kept lit, as its NativeMediaRoute.active reads. */
    nativeOwnsStrip(): boolean {
        return this.deckSleep !== "off" && this._locked();
    }

    private _isHidden(): boolean {
        // Treat both 'hidden' and 'prerender' as "skip paint".
        return typeof document !== "undefined"
            && document.visibilityState !== undefined
            && document.visibilityState !== "visible";
    }

    /** The quietForMs of a health check: the time since the last
     *  stretch off no check covered began, 0 when there is none. The
     *  stretch is covered from then on. */
    private _takeQuietSpan(): number {
        const at = this.lastOffAt;
        this.lastOffAt = 0;
        return at > 0 ? Math.max(0, Date.now() - at) : 0;
    }

    /** Whether the screen is on: screenChanged's last word, else the page's visibility. */
    private _screenLit(): boolean {
        return this.screenOn ?? !this._isHidden();
    }

    /** Whether the phone counts as locked: the screen off (the keyguard
     *  may lock any time after), or the plugin's last word on the lock,
     *  a lock not read yet counting as locked. */
    private _locked(): boolean {
        return !this._screenLit() || this.deviceLocked !== false;
    }

    /** The lock as the plugin reads it now (screenState), null when the
     *  read fails or does not tell it. Changes nothing. */
    private async _readLock(): Promise<boolean | null> {
        try {
            const r = await StreamDeckPlugin.screenState();
            return typeof r?.locked === "boolean" ? r.locked : null;
        } catch (e) {
            console.warn("[streamdeck] screenState:", e);
            return null;
        }
    }

    /** The newest word on the lock: the plugin's reading now
     *  (_readLock), or, when a lockChanged or screenChanged came during
     *  the read, the word that event left (deviceLocked), newer than the
     *  reading. Null when the read fails or does not tell the lock, or
     *  the event left none. Changes nothing. */
    private async _freshLock(): Promise<boolean | null> {
        const seen = this.lockEvents;
        const fresh = await this._readLock();
        if (fresh === null) return null;
        return this.lockEvents === seen ? fresh : this.deviceLocked;
    }

    /** Asks the plugin to poll the lock, or to stop (watchLock), when
     *  that changes; the poll's changes come as lockChanged. */
    private _watchLock(on: boolean): void {
        if (this.lockWatched === on) return;
        this.lockWatched = on;
        Promise.resolve()
            .then(() => StreamDeckPlugin.watchLock({ on }))
            .catch((e) => console.warn("[streamdeck] watchLock:", e));
    }

    /** The lock may have changed from wasLocked: a lit deck showing the
     *  gallery remote gets it again, neutral while locked (_paintGallery),
     *  whole once unlocked. */
    private _lockedSince(wasLocked: boolean): void {
        if (this._locked() === wasLocked) return;
        if (this.cameraStreaming || !this._galleryShown()) return;
        for (const info of this.decks.values()) {
            this._galleryPaintOrMark(info).catch((e) =>
                console.warn(`[streamdeck] gallery repaint on lock deckId=${info.deckId}:`, e),
            );
        }
    }

    /** lockChanged: the user unlocked the phone (USER_PRESENT), or the
     *  lock the plugin polls changed (watchLock). */
    private _lockChanged(locked: boolean): void {
        const wasLocked = this._locked();
        this.deviceLocked = locked;
        this._nativeCheck();
        this._lockedSince(wasLocked);
    }

    /** The plugin's nativeKeys event, or its nativeKeysState: the pages
     *  it shows are adopted, then whether it runs the keys. */
    private _nativeKeysEvent(ev: Partial<NativeKeysEvent> | undefined): void {
        if (ev?.pages && typeof ev.pages === "object") this._adoptNativePages(ev.pages);
        if (typeof ev?.active === "boolean") this.nativeRoute = ev.active;
        this._nativeCheck();
    }

    /** Takes the page each deck shows as the plugin tells it; a deck
     *  whose page changed is painted whole once it is this page's again. */
    private _adoptNativePages(pages: Record<string, unknown>): void {
        for (const [deckId, page] of Object.entries(pages)) {
            if (typeof page !== "number" || !Number.isInteger(page) || page < 0) continue;
            this.nativePageSent.set(deckId, page);
            if ((this.pages.get(deckId) ?? 0) === page) continue;
            this.pages.set(deckId, page);
            this.stale.add(deckId);
        }
    }

    /** Whether the plugin runs the keys now: it says so (nativeRoute),
     *  and the screen is off or the phone locked, the deck kept lit
     *  (nativeOwnsStrip), as read here; either word alone ends it. */
    private _nativeRuns(): boolean {
        return this.nativeRoute && this.nativeOwnsStrip();
    }

    /** Whether the handlers refuse a key or touch-point press sent from
     *  the screen now (_screenPressRefused): the live view asks before it
     *  sends, so a refused press neither sinks nor ticks there. */
    screenPressesRefused(): boolean {
        return this._nativeRuns();
    }

    /** Whether a press sent from the live view is refused: the plugin
     *  runs the keys now (_nativeRuns), and the pages it turns are not
     *  this page's to turn, so the press runs nothing, logged. */
    private _screenPressRefused(what: string): boolean {
        if (!this._nativeRuns()) return false;
        this.log(`streamdeck ${what}: on-screen press dropped, the plugin runs the keys`);
        return true;
    }

    /** Whether the plugin writes the home surface of deckId now: it holds
     *  its layout, and runs the keys or the page takes them back. */
    private _nativeOwns(deckId: string): boolean {
        return this.nativeHeld.has(deckId) && (this.takingBack !== null || this._nativeRuns());
    }

    /** After a change of the plugin's word, the screen, the lock or the
     *  sleep mode: the plugin no longer running the keys, the page takes
     *  the decks back (_takeBackNative). */
    private _nativeCheck(): void {
        const runs = this._nativeRuns();
        if (this.nativeRan && !runs) this._takeBackNative();
        this.nativeRan = runs;
    }

    /**
     * The page takes back the decks the plugin wrote: it reads the pages
     * the plugin shows (nativeKeysState) and adopts them, the decks held
     * staying the plugin's meanwhile, then paints them whole on those
     * pages, as the plugin may have written any key. A failed read keeps
     * the pages known here.
     */
    private _takeBackNative(): void {
        const held = [...this.nativeHeld];
        const run = (async () => {
            try {
                const r = await StreamDeckPlugin.nativeKeysState();
                if (r?.pages && typeof r.pages === "object") this._adoptNativePages(r.pages);
            } catch (e) {
                console.warn("[streamdeck] nativeKeysState:", e);
            }
        })();
        this.takingBack = run;
        void run.then(() => {
            if (this.takingBack === run) this.takingBack = null;
            for (const id of held) this.stale.add(id);
            if (this.cameraStreaming || this._galleryShown() || !this._deckLit()) return;
            for (const id of held) {
                const deck = this.decks.get(id);
                if (deck && !this._nativeOwns(id)) this._catchUp(deck);
            }
        });
    }

    /** A lit deck is shown, so it is painted: the screen is on, the app
     *  in front or behind another app, or off with keep-awake on, where
     *  the deck keeps its brightness and its presses, and serves as a
     *  remote with the phone locked, or off and lit by a press
     *  (PRESS_LIT_MS). */
    private _deckLit(): boolean {
        return this._screenLit() || this.deckSleep !== "off" || this.pressLit;
    }

    /** Whether the deck serves the music only: kept lit in "media" or
     *  "neo", the screen off. */
    private _asleep(): boolean {
        return isMusicSleep(this.deckSleep) && !this._screenLit();
    }

    /** Whether the gallery remote owns the deck: the gallery page is
     *  mounted, and the deck is not asleep (_asleep), when the home
     *  surface's music keys take the deck. */
    private _galleryShown(): boolean {
        return this.galleryActive && !this._asleep();
    }

    /** The deck went asleep or woke (_asleep) while it stays lit: the
     *  gallery remote and the home surface trade places, a full paint;
     *  on the home surface the keys that need the screen change face, a
     *  state refresh. */
    private _asleepChanged(): void {
        this._pushNeoLeds();
        if (this.cameraStreaming) return;
        for (const info of this.decks.values()) {
            if (!this.galleryActive) {
                this._refreshFaces(info).catch((e) =>
                    console.warn(`[streamdeck] refresh deckId=${info.deckId}:`, e),
                );
            } else if (this._galleryShown()) {
                void this._galleryPaintOrMark(info);
            } else {
                void this._paintHome(info);
            }
        }
    }

    /** Lights every deck (lit) with its brightness and the surface the
     *  current page owns, the faces it missed included, or dims it to 0. */
    private _applyLit(lit: boolean): void {
        if (!lit) this.dimmed = true;
        this._pushNeoLeds();
        for (const info of this.decks.values()) {
            if (lit) {
                this._restoreOnVisible(info);
                continue;
            }
            StreamDeckPlugin.setBrightness({ deckId: info.deckId, percent: 0 }).catch((e) =>
                console.warn("[streamdeck] dim:", e),
            );
        }
    }

    /** A press on a dimmed deck: the decks light, for PRESS_LIT_MS. */
    private _lightByPress(): void {
        this.pressLit = true;
        this._armPressLit();
        this._applyLit(true);
    }

    /** Starts PRESS_LIT_MS again; at its end the decks dim, unless
     *  something else keeps them lit. */
    private _armPressLit(): void {
        clearTimeout(this.pressLitTimer);
        this.pressLitTimer = setTimeout(() => {
            this.pressLitTimer = undefined;
            this._endPressLit();
            if (!this._deckLit()) this._applyLit(false);
        }, PRESS_LIT_MS);
    }

    /** The decks no longer lit by a press. */
    private _endPressLit(): void {
        clearTimeout(this.pressLitTimer);
        this.pressLitTimer = undefined;
        this.pressLit = false;
    }

    /** The screen went on or off, locked or not as the plugin read it
     *  then. Off without keep-awake, every deck dims to 0; on, the decks
     *  no longer wait for PRESS_LIT_MS to dim, and a dimmed
     *  deck gets its brightness back and the surface the current page
     *  owns, the faces it missed included. Back on after a stretch off
     *  longer than HEALTH_CHECK_AFTER_HIDDEN_MS, the decks' health is
     *  checked first (_resumeAfterLongHide), the app in front or behind
     *  another one. A deck that stays lit gets the gallery remote again
     *  when the lock changed (_lockedSince). */
    private _screenChanged(on: boolean, locked?: boolean): void {
        this.lockEvents++;
        const wasLit = this._deckLit();
        const wasLocked = this._locked();
        const wasAsleep = this._asleep();
        const offFor = on && this.screenOffAt > 0 ? Date.now() - this.screenOffAt : 0;
        if (!on && this.screenOffAt === 0) this.screenOffAt = this.lastOffAt = Date.now();
        if (on) this.screenOffAt = 0;
        this.screenOn = on;
        // The screen back on keeps the decks lit from now on.
        if (on) this._endPressLit();
        if (locked !== undefined) this.deviceLocked = locked;
        this._nativeCheck();
        this._pushNeoLeds();
        if (on && this.lastOffAt > 0 && shouldCheckHealth(offFor)) {
            this._resumeAfterLongHide(offFor, this._takeQuietSpan()).catch((e) =>
                console.warn("[streamdeck] resume after the screen off:", e),
            );
            return;
        }
        if (this._deckLit() === wasLit) {
            // Asleep or awake, the surface follows; it reads the lock.
            if (this._asleep() !== wasAsleep) this._asleepChanged();
            else this._lockedSince(wasLocked);
            return;
        }
        this._applyLit(on);
    }

    async stop(): Promise<void> {
        this._endPressLit();
        if (phoneLockSource() === this.lockReader) setPhoneLockSource(null);
        this._watchLock(false);
        for (const h of this.listeners) {
            try { await h.remove(); } catch { /* ignore */ }
        }
        this.listeners = [];
        this.layoutUnsubscribe?.();
        this.layoutUnsubscribe = undefined;
        this.playerUnsubscribe?.();
        this.playerUnsubscribe = undefined;
        for (const list of this.held.values()) {
            for (const h of list) clearTimeout(h.timer);
        }
        this.held.clear();
        if (this.noteActiveListener && this.eventBus.removeEventListener) {
            this.eventBus.removeEventListener(
                Events.STREAMDECK_NOTE_PAGE_ACTIVE,
                this.noteActiveListener,
            );
            this.noteActiveListener = undefined;
        }
        if (this.recordingListener && this.eventBus.removeEventListener) {
            this.eventBus.removeEventListener(Events.NOTE_RECORDING, this.recordingListener);
            this.recordingListener = undefined;
        }
        if (this.galleryActiveListener && this.eventBus.removeEventListener) {
            this.eventBus.removeEventListener(
                Events.STREAMDECK_GALLERY_PAGE_ACTIVE,
                this.galleryActiveListener,
            );
            this.galleryActiveListener = undefined;
        }
        if (this.neoLedsListener && this.eventBus.removeEventListener) {
            this.eventBus.removeEventListener(Events.STREAMDECK_NEO_LEDS, this.neoLedsListener);
            this.neoLedsListener = undefined;
        }
        if (this.keepAwakeListener && this.eventBus.removeEventListener) {
            this.eventBus.removeEventListener(
                Events.STREAMDECK_KEEP_AWAKE,
                this.keepAwakeListener,
            );
            this.keepAwakeListener = undefined;
        }
    }

    /** Whether deck follows its model's layout: a model of the table,
     *  with the grid the table gives it. */
    private _followsModel(deck: DeckInfo): boolean {
        if (!isDeckModel(deck.model)) return false;
        const grid = DECK_GRIDS[deck.model];
        return grid.rows === deck.rows && grid.cols === deck.cols;
    }

    /** The pages deck shows: its model's layout, or the Notes page of
     *  its own grid for a model or grid outside the table, logged once. */
    private _pagesOf(deck: DeckInfo): DeckPage[] {
        if (this._followsModel(deck)) return this.layouts.layoutFor(deck.model).pages;
        if (!this.offTableLogged.has(deck.deckId)) {
            this.offTableLogged.add(deck.deckId);
            const model = String(deck.model).slice(0, LOGGED_MODEL_MAX);
            this.log(`streamdeck deck ${deck.deckId}: model ${model} ${deck.rows}x${deck.cols} not in the table, Notes surface used`);
        }
        return notesPages(deck.rows, deck.cols);
    }

    /** The current page of deckId clamped to count pages, stored back. */
    private _pageOf(deckId: string, count: number): number {
        const page = this.pages.get(deckId) ?? 0;
        const clamped = Math.min(Math.max(0, page), Math.max(0, count - 1));
        if (clamped !== page) this.pages.set(deckId, clamped);
        return clamped;
    }

    /** Runs a press of keyIndex on deckId that arrived at `at`. */
    private _press(deckId: string, keyIndex: number, at: number): void {
        const deck = this.decks.get(deckId);
        if (deck) {
            const pages = this._pagesOf(deck);
            const page = this._pageOf(deckId, pages.length);
            this._run(deckId, keyIndex, pages[page]?.keys[keyIndex] ?? null, page, pages.length, at);
            return;
        }
        // No DeckInfo yet: a press during an attach whose deckConnected
        // has not come. The key under the finger may show something else
        // than a note key, so a note key runs at once only when every
        // model's layout has it there; any other press waits for the
        // deck's description.
        const page = this.pages.get(deckId) ?? 0;
        const key = this._gridFreeKey(keyIndex, page);
        if (key) this._run(deckId, keyIndex, key, page, 1, at);
        else this._hold(deckId, keyIndex, at);
    }

    /** The note key keyIndex holds on page of every model's layout, or null. */
    private _gridFreeKey(keyIndex: number, page: number): DeckKey | null {
        const first = this.layouts.layoutFor(DECK_MODELS[0]).pages;
        const found = first[Math.min(Math.max(0, page), first.length - 1)]?.keys[keyIndex]?.action;
        if (found === undefined || !GRID_FREE_ACTIONS.has(found)) return null;
        const action = found as GridFreeAction;
        for (const model of DECK_MODELS) {
            const pages = this.layouts.layoutFor(model).pages;
            const p = Math.min(Math.max(0, page), pages.length - 1);
            if (pages[p]?.keys[keyIndex]?.action !== action) return null;
        }
        return { action };
    }

    /** Runs key's action for a press of keyIndex on deckId that arrived
     *  at `at`. A press that would start a recording (startsRecording)
     *  runs once the lock is read (_freshLock), a failed read counting
     *  as locked; it runs on the home surface only, so a camera stream
     *  or a gallery shown meanwhile drops it. The cached lock misses a
     *  lock with the screen on, polled only while the gallery shows. */
    private _run(
        deckId: string, keyIndex: number, key: DeckKey | null,
        page: number, pageCount: number, at: number,
    ): void {
        if (!startsRecording(key, { noteActive: this.noteActive, recording: this.recording })) {
            this._runAction(deckId, keyIndex, key, page, pageCount, at, this._locked());
            return;
        }
        this.lastPressAt.set(keyIndex, at);
        void this._freshLock().then((fresh) => {
            if (fresh !== null) this._lockChanged(fresh);
            if (this.cameraStreaming || this._galleryShown()) return;
            this._runAction(deckId, keyIndex, key, page, pageCount, at, fresh === null || this._locked());
        });
    }

    /** runDeckAction for the press, the phone counting as locked or not. */
    private _runAction(
        deckId: string, keyIndex: number, key: DeckKey | null,
        page: number, pageCount: number, at: number, locked: boolean,
    ): void {
        const result = runDeckAction(
            key,
            {
                deckId, keyIndex, page, pageCount,
                noteActive: this.noteActive, hidden: this._isHidden(), locked,
                recording: this.recording, asleep: this._asleep(),
            },
            this.actionDeps,
        );
        if (result.kind === "ignored") return;
        this.lastPressAt.set(keyIndex, at);
        if (result.kind === "page") this._setPage(deckId, result.page);
        else if (result.kind === "started") {
            result.done.catch((e) => console.warn(`[streamdeck] key ${keyIndex}:`, e));
            const side = key ? NEO_TOUCH_ACTIONS.indexOf(key.action as typeof NEO_TOUCH_ACTIONS[number]) : -1;
            if (side >= 0) this._flashNeoLed(side);
        }
    }

    /**
     * A tap on Neo touch point index of deckId: its media action
     * (NEO_TOUCH_ACTIONS) on the home surface, logged as key keyCount +
     * index. Returns what the action did, null when no action ran (a
     * touch point without action, a debounced tap, a deck taken over or
     * dimmed, which the tap lights).
     */
    private _touch(deckId: string, index: number): DeckActionResult | null {
        const action = NEO_TOUCH_ACTIONS[index];
        if (action === undefined || this.cameraStreaming) return null;
        const now = Date.now();
        if (now - (this.lastTouchAt.get(index) ?? 0) < StreamDeckController.NOTE_DEBOUNCE_MS) return null;
        this.lastTouchAt.set(index, now);
        const deck = this.decks.get(deckId);
        const keyIndex = (deck?.keyCount ?? 0) + index;
        if (this.dimmed && !this._deckLit() && deck) {
            this.log(`streamdeck key ${keyIndex}: deck lit, key not run`);
            this._lightByPress();
            return null;
        }
        if (this.pressLit) this._armPressLit();
        if (this._galleryShown()) return null;
        const pageCount = deck ? this._pagesOf(deck).length : 1;
        const result = runDeckAction(
            { action },
            {
                deckId, keyIndex, page: this._pageOf(deckId, pageCount), pageCount,
                noteActive: this.noteActive, hidden: this._isHidden(), locked: this._locked(),
                recording: this.recording, asleep: this._asleep(),
            },
            this.actionDeps,
        );
        if (result.kind === "started") {
            result.done.catch((e) => console.warn(`[streamdeck] touch ${index}:`, e));
            this._flashNeoLed(index);
        }
        return result;
    }

    /** Keeps a press of a deck not known yet until its deckConnected,
     *  for HELD_PRESS_MS at most. */
    private _hold(deckId: string, keyIndex: number, at: number): void {
        this.lastPressAt.set(keyIndex, at);
        const press: HeldPress = { key: keyIndex, at, timer: undefined };
        press.timer = setTimeout(() => {
            const list = this.held.get(deckId);
            const i = list ? list.indexOf(press) : -1;
            if (!list || i < 0) return;
            list.splice(i, 1);
            if (list.length === 0) this.held.delete(deckId);
            this.log(`streamdeck key ${keyIndex}: dropped, deck ${deckId} unknown`);
        }, HELD_PRESS_MS);
        const list = this.held.get(deckId) ?? [];
        list.push(press);
        this.held.set(deckId, list);
    }

    /** Runs the presses held for deckId, now known, in arrival order;
     *  while the camera streamer or the gallery remote owns the deck,
     *  they are dropped, as the home surface they aimed at is not shown. */
    private _replayHeld(deckId: string): void {
        const list = this.held.get(deckId);
        if (!list) return;
        this.held.delete(deckId);
        const takenOver = this.cameraStreaming || this._galleryShown();
        for (const press of list) {
            clearTimeout(press.timer);
            if (takenOver) {
                this.log(`streamdeck key ${press.key}: dropped, deck ${deckId} taken over`);
                continue;
            }
            this._press(deckId, press.key, press.at);
        }
    }

    private _setPage(deckId: string, page: number): void {
        this.pages.set(deckId, page);
        const deck = this.decks.get(deckId);
        if (deck) this._paintOrMark(deck);
    }

    /** The layout of model changed: its decks get a full paint. */
    private _layoutChanged(model: DeckModel): void {
        for (const deck of this.decks.values()) {
            if (deck.model === model && this._followsModel(deck)) this._paintOrMark(deck);
        }
    }

    /** A full paint now on a lit deck, else the deck is marked stale. */
    private _paintOrMark(deck: DeckInfo): void {
        if (!this._deckLit()) {
            this.stale.add(deck.deckId);
            return;
        }
        this._paintSurface(deck).catch((e) =>
            console.warn(`[streamdeck] paint deckId=${deck.deckId}:`, e),
        );
    }

    /** The home surface after a takeover or on demand: a full paint on
     *  a lit deck, else the deck is marked stale. */
    private async _paintHome(deck: DeckInfo): Promise<void> {
        if (!this._deckLit()) {
            this.stale.add(deck.deckId);
            return;
        }
        await this._paintSurface(deck).catch((e) =>
            console.warn(`[streamdeck] paint deckId=${deck.deckId}:`, e),
        );
    }

    /** The gallery remote on a lit deck, else the deck is marked
     *  stale; the screen back on paints the gallery whole
     *  (_restoreOnVisible). Behind another app, screen on, the deck is
     *  lit, so its keys show the page its presses act on. Neutral faces
     *  while locked (_paintGallery). */
    private async _galleryPaintOrMark(deck: DeckInfo): Promise<void> {
        if (!this._galleryShown()) return;
        if (!this._deckLit()) {
            this.stale.add(deck.deckId);
            return;
        }
        await this._paintGallery(deck).catch((e) =>
            console.warn(`[streamdeck] gallery paint deckId=${deck.deckId}:`, e),
        );
    }

    /** A deck (re)connected. It is painted only when lit: during the
     *  phone's sleep without keep-awake, USB OTG re-enumerates the deck
     *  at each micro-wakeup and fires deckConnected, and a paint would
     *  flash the keys before USB suspends again; such a deck is marked
     *  stale and painted once it is lit again. */
    private async _attach(info: DeckInfo): Promise<void> {
        if (!this._deckLit()) {
            this.stale.add(info.deckId);
            return;
        }
        if (this._lockedGalleryFirst(info, "attach")) return;
        // Re-applied on every (re)connect so a deck reopened by
        // restartSessions picks up the user's pre-sleep brightness — the
        // firmware resets to its default on session reopen.
        StreamDeckPlugin.setBrightness({
            deckId: info.deckId,
            percent: this.getBrightness(info.deckId),
        }).catch((e) =>
            console.warn(`[streamdeck] brightness on attach deckId=${info.deckId}:`, e),
        );
        if (this.cameraStreaming) return;
        if (this._galleryShown()) {
            await this._paintGallery(info).catch((e) =>
                console.warn(`[streamdeck] gallery paint on attach deckId=${info.deckId}:`, e),
            );
            return;
        }
        await this._paintSurface(info).catch((e) =>
            console.warn(`[streamdeck] paint on attach deckId=${info.deckId}:`, e),
        );
    }

    /** Whether the home surface of deck may be written now. */
    private _homeWritable(deck: DeckInfo): boolean {
        return !this.cameraStreaming && !this._galleryShown() && this._deckLit()
            && this.decks.get(deck.deckId) === deck && !this._nativeOwns(deck.deckId);
    }

    /** The face of key k of deck's current page, in the current state,
     *  as drawn now: an album cover whose image is not at hand is left
     *  out, so the faceKey changes when it arrives. */
    private _faceAt(deck: DeckInfo, k: number): DrawnFace {
        const pages = this._pagesOf(deck);
        const page = this._pageOf(deck.deckId, pages.length);
        return this._faceOn(deck, pages, page, pages[page]?.keys[k] ?? null, this.playerFace, this._asleep());
    }

    /** The face of key on page of pages for player, asleep or not, as
     *  drawn now (see _faceAt). */
    private _faceOn(
        deck: DeckInfo, pages: DeckPage[], page: number, key: DeckKey | null,
        player: PlayerFaceState | null, asleep: boolean,
    ): DrawnFace {
        const face = keyFace(key, {
            noteActive: this.noteActive,
            page,
            pageCount: pages.length,
            pageNames: pages.map((p) => p.name),
            keyPx: Math.min(deck.keyImage.w, deck.keyImage.h),
            t,
            player,
            album: (ref) => this._albumState(ref),
            recording: this.recording,
            asleep,
        });
        if (face.cover === null) return { face, cover: null };
        const cover = this._coverFor(deck.deckId, face.cover);
        return cover ? { face, cover } : { face: { ...face, cover: null }, cover: null };
    }

    /** The state of ref in the library; unknown without a player, and
     *  until the first read lands, which this starts when needed. */
    private _albumState(ref: DeckAlbumRef): DeckAlbumState {
        if (!this.media) return { kind: "unknown" };
        this._readLibrary(this.media);
        const lib = this.library;
        if (!lib) return { kind: "unknown" };
        const id = JSON.stringify([ref.rootId, ref.relPath, ref.name]);
        let state = this.albumStates.get(id);
        if (!state) {
            state = resolveDeckAlbum(ref, lib.roots, lib.albums, (uri) => lib.coverSrcs.get(uri) ?? Capacitor.convertFileSrc(uri));
            this.albumStates.set(id, state);
        }
        return state;
    }

    /** Reads the library once per generation; the landing read refreshes
     *  the decks and drops the covers that none of its albums shows, and
     *  those that failed, which load again if a key still shows them. A
     *  failed read leaves every album unknown, logged. */
    private _readLibrary(media: DeckMediaDeps): void {
        if (this.libraryReadGen === this.libraryGen) return;
        const gen = this.libraryGen;
        this.libraryReadGen = gen;
        void (async () => {
            let view: LibraryView | null = null;
            try {
                const roots = await media.library.listRoots();
                const albums = await media.library.listAlbums();
                const coverSrcs = new Map<string, string>();
                for (const a of albums) {
                    const src = coverSrcOf(a);
                    if (a.coverUri && src) coverSrcs.set(a.coverUri, src);
                }
                view = { roots, albums, coverSrcs };
            } catch (e) {
                if (gen === this.libraryGen) this.log(`streamdeck library unreadable (${e instanceof Error ? e.name : typeof e}): albums unknown`);
            }
            if (gen !== this.libraryGen) return;
            this.library = view;
            this.albumStates.clear();
            const shown = new Set(view?.coverSrcs.values());
            for (const [src, entry] of this.covers) {
                if (!shown.has(src) || entry.state === "failed") this.covers.delete(src);
            }
            this._refreshAll();
        })();
    }

    /** The image of the cover at src for a key of deckId, or null while it
     *  loads or after its load failed. A load starts once per URL; a deck
     *  drawn without the image is refreshed when it loads. */
    private _coverFor(deckId: string, src: string): HTMLImageElement | null {
        let entry = this.covers.get(src);
        if (!entry) {
            const fresh: CoverEntry = { state: "loading", img: null, waiting: new Set() };
            this.covers.set(src, fresh);
            entry = fresh;
            loadImage(src).then(
                (img) => this._coverLoaded(src, fresh, img),
                () => this._coverLoaded(src, fresh, null),
            );
        }
        if (entry.state === "loading") entry.waiting.add(deckId);
        return entry.img;
    }

    /** The load of entry ended with img, null when it failed: the decks
     *  waiting for it are refreshed. A loaded cover changes the faceKey of
     *  its keys, which are written; a failed one leaves their text face,
     *  so nothing is. An entry dropped meanwhile by a library read is left
     *  alone. */
    private _coverLoaded(src: string, entry: CoverEntry, img: HTMLImageElement | null): void {
        if (this.covers.get(src) !== entry) return;
        entry.state = img ? "loaded" : "failed";
        entry.img = img;
        for (const deckId of entry.waiting) {
            const deck = this.decks.get(deckId);
            if (!deck) continue;
            this._refreshFaces(deck).catch((e) =>
                console.warn(`[streamdeck] refresh deckId=${deckId}:`, e),
            );
        }
        entry.waiting.clear();
    }

    /** A new player snapshot: the faces refresh when a field they read changed. */
    private _playerChanged(snap: PlayerSnapshot): void {
        this._pushNeoLeds();
        const next = playerFaceState(snap);
        const prev = this.playerFace;
        if (prev && prev.phase === next.phase && prev.playing === next.playing && prev.shuffle === next.shuffle
            && prev.repeat === next.repeat && prev.albumId === next.albumId) return;
        this.playerFace = next;
        this._refreshAll();
    }

    /** Whether a Neo, or any deck with touch points, is connected. */
    private _hasNeo(): boolean {
        for (const d of this.decks.values()) if (d.touchPoints > 0) return true;
        return false;
    }

    /** Whether the Neo LEDs show: the decks lit, and not asleep in
     *  "media", the choice that keeps them dark. */
    private _neoLedsShown(): boolean {
        return this._deckLit() && !(this._asleep() && this.deckSleep === "media");
    }

    /** Sends the Neo LED config when a Neo is connected and the config
     *  changed since the last one sent, or always with force. */
    private _pushNeoLeds(force = false): void {
        if (!this._hasNeo()) return;
        const takenOver = this.cameraStreaming || this._galleryShown();
        const usable = takenOver ? [false, false] as const : neoLedUsable(this.media?.player.snapshot() ?? null);
        const cfg = neoLedsConfig(this.neoLeds, usable, this._neoLedsShown());
        const sent = JSON.stringify(cfg);
        if (!force && sent === this.neoLedsSent) return;
        this.neoLedsSent = sent;
        StreamDeckPlugin.setNeoLeds(cfg).catch((e) => console.warn("[streamdeck] setNeoLeds:", e));
    }

    /** Flashes the Neo LED of side (0 previous, 1 next), with the flash
     *  setting on and the LEDs shown. */
    private _flashNeoLed(side: number): void {
        if (!this._hasNeo() || !this.neoLeds.enabled || !this.neoLeds.flash || !this._neoLedsShown()) return;
        StreamDeckPlugin.flashNeoLed({ index: side }).catch((e) => console.warn("[streamdeck] flashNeoLed:", e));
    }

    /** A state refresh of every deck; each skips itself while dimmed or taken over. */
    private _refreshAll(): void {
        for (const deck of this.decks.values()) {
            this._refreshFaces(deck).catch((e) =>
                console.warn(`[streamdeck] refresh deckId=${deck.deckId}:`, e),
            );
        }
    }

    /** Writes the drawn face on key k; records it in cache once the write
     *  went through, so a rejected or dropped write is retried by the
     *  next refresh. Never throws. */
    private async _writeFace(deck: DeckInfo, k: number, drawn: DrawnFace, cache: Map<number, string>): Promise<void> {
        const face = drawn.face;
        try {
            const bytes = renderFaceTile(deck.keyImage, face, drawn.cover);
            const r = await this._setKeyImage(deck, k, bytes);
            if (r?.dropped) return;
            cache.set(k, faceKey(face));
        } catch (e) {
            console.warn(`[streamdeck] key ${k} paint deckId=${deck.deckId}:`, e);
        }
    }

    /**
     * Full paint of deck's home surface: every key of its current page,
     * after the stored layouts are read, so a deck is never painted from
     * the default while its stored layout loads. A later full paint of
     * the same deck stops this one between two keys. Run to its end, it
     * clears the stale mark and runs one state refresh, which writes
     * what changed while it painted.
     */
    private async _paintSurface(deck: DeckInfo): Promise<void> {
        const id = deck.deckId;
        const gen = (this.paintGen.get(id) ?? 0) + 1;
        this.paintGen.set(id, gen);
        this.painting.set(id, gen);
        let ended = false;
        try {
            if (!this.layouts.isReady()) await this.layouts.ready();
            this._syncNative(deck);
            const cache = new Map<number, string>();
            for (let k = 0; k < deck.keyCount; k++) {
                if (this.paintGen.get(id) !== gen) return;
                if (!this._homeWritable(deck)) {
                    if (this.decks.get(id) === deck) this.stale.add(id);
                    return;
                }
                if (k === 0) this.faces.set(id, cache);
                await this._writeFace(deck, k, this._faceAt(deck, k), cache);
            }
            if (this.paintGen.get(id) !== gen) return;
            this.stale.delete(id);
            ended = true;
        } finally {
            if (this.painting.get(id) === gen) this.painting.delete(id);
        }
        if (ended) await this._refreshFaces(deck);
    }

    /** State refresh of deck: writes only the keys whose face differs
     *  from the face cache. Skipped while a full paint of the deck
     *  runs (its closing refresh covers it), while dimmed, while a
     *  takeover owns the deck, and before the stored layouts are read.
     *  At most one runs per deck: the cache records a face only once its
     *  write went through, so a second refresh would skip a key whose
     *  write is still under way. Asked for while one runs, it makes that
     *  one pass over the keys again, and resolves when that one ends. */
    private _refreshFaces(deck: DeckInfo): Promise<void> {
        const id = deck.deckId;
        if (this.layouts.isReady() && this.decks.get(id) === deck) this._syncNative(deck);
        if (this.painting.has(id) || !this.layouts.isReady()) return Promise.resolve();
        const running = this.refreshing.get(id);
        if (running) {
            running.again = deck;
            return running.done;
        }
        const run: RefreshRun = { done: Promise.resolve(), again: deck };
        this.refreshing.set(id, run);
        run.done = (async () => {
            try {
                // A disconnect drops the run from the map: it then stops.
                while (run.again && this.refreshing.get(id) === run) {
                    const next: DeckInfo = run.again;
                    run.again = undefined;
                    await this._refreshPass(next);
                }
            } finally {
                if (this.refreshing.get(id) === run) this.refreshing.delete(id);
            }
        })();
        return run.done;
    }

    /** One pass of a state refresh over the keys of deck; it stops at
     *  a takeover, a dimmed deck, a full paint or a new face cache. */
    private async _refreshPass(deck: DeckInfo): Promise<void> {
        const id = deck.deckId;
        if (this.painting.has(id)) return;
        const gen = this.paintGen.get(id) ?? 0;
        let cache = this.faces.get(id);
        if (!cache) {
            cache = new Map<number, string>();
            this.faces.set(id, cache);
        }
        for (let k = 0; k < deck.keyCount; k++) {
            if (!this._homeWritable(deck) || this.painting.has(id)
                || (this.paintGen.get(id) ?? 0) !== gen || this.faces.get(id) !== cache) return;
            const drawn = this._faceAt(deck, k);
            if (cache.get(k) === faceKey(drawn.face)) continue;
            await this._writeFace(deck, k, drawn, cache);
        }
    }

    /** _syncNative on every known deck. */
    private _syncNativeAll(): void {
        for (const deck of this.decks.values()) this._syncNative(deck);
    }

    /**
     * Hands the plugin every page of deck's layout (setNativeMediaKeys),
     * MAX_PAGES at most, each key with its faces (deckNativeKeys: a media
     * key one per state, an album key with its media tag, _albumTag),
     * drawn for the screen off (asleep in « media » or « neo »,
     * the keys that need the screen then showing 🌙), with the black of an
     * empty key, the page shown, the « Track n of N » its Neo strip
     * shows and, on a Neo, its touch points (touch), when a face or the
     * touch points differ from those last handed; else, the page
     * shown alone when it changed (setNativePage). The plugin runs the
     * media and page keys itself with the screen off and the deck kept
     * lit, since the WebView suspends this page then. None with the deck
     * going dark (« off »), without a player, while the camera streamer
     * owns the deck, or while the gallery remote stays on it with the
     * screen off (gallery mounted, deck lit with every key); in « media »
     * and « neo » (isMusicSleep), the home page takes the deck from the
     * gallery with the screen off, so its layout is handed. A refused hand-over is tried again at the
     * next change. Renders only when a face changed; a deck never handed a
     * layout is not told it has none.
     */
    private _syncNative(deck: DeckInfo): void {
        const id = deck.deckId;
        const wanted = this.media !== null && this.deckSleep !== "off" && !this.cameraStreaming
            && !(this.galleryActive && !isMusicSleep(this.deckSleep));
        const pages = wanted && this.layouts.isReady() ? this._pagesOf(deck).slice(0, MAX_PAGES) : [];
        const page = pages.length > 0 ? this._pageOf(id, pages.length) : 0;
        const trackOf = t("media.player.track_of");
        const asleep = isMusicSleep(this.deckSleep);
        const drawn = (p: number) => (key: DeckKey, player: PlayerFaceState) =>
            this._faceOn(deck, pages, p, key, player, asleep);
        const tagOf = (key: DeckKey) => this._albumTag(key);
        // A Neo's touch points go with its keys: the previous and next track.
        const touch = deck.touchPoints > 0 ? { touch: wanted } : {};
        const sig = JSON.stringify([
            deck.keyImage, trackOf, touch,
            pages.map((p, i) => nativeKeyEntries(p.keys, this.playerFace, (k, pl) => faceKey(drawn(i)(k, pl).face), tagOf)),
        ]);
        const known = this.nativeSigs.has(id);
        if (this.nativeSigs.get(id) === sig) {
            this._syncNativePage(deck, page);
            return;
        }
        this.nativeSigs.set(id, sig);
        // A deck never handed any layout holds none: nothing to forget.
        if (!wanted && !known) return;
        const rendered = pages.map((p, i) => ({
            keys: nativeKeyEntries(p.keys, this.playerFace, (k, pl) => {
                const d = drawn(i)(k, pl);
                return renderFaceTile(deck.keyImage, d.face, d.cover);
            }, tagOf),
        }));
        const push = rendered.length > 0
            ? { deckId: id, pages: rendered, page, blank: renderTextTile(deck.keyImage, "", "", "#000000"), strings: { trackOf }, ...touch }
            : { deckId: id, pages: rendered, page, strings: { trackOf }, ...touch };
        if (rendered.length > 0) this.nativeHeld.add(id);
        else this.nativeHeld.delete(id);
        this.nativePageSent.set(id, page);
        Promise.resolve()
            .then(() => StreamDeckPlugin.setNativeMediaKeys(push))
            .catch((e) => {
                // Refused: the plugin holds no layout of the deck, which this page keeps writing.
                if (this.nativeSigs.get(id) === sig) {
                    this.nativeSigs.delete(id);
                    this.nativeHeld.delete(id);
                }
                console.warn(`[streamdeck] native keys deckId=${id}:`, e);
            });
    }

    /** The media tag text an album key sends, as runDeckAction sends it;
     *  null for another key, and for an album the library reports missing
     *  or ambiguous, which sends nothing. */
    private _albumTag(key: DeckKey): string | null {
        if (key.action !== "media_album") return null;
        const kind = this._albumState(key.album).kind;
        if (kind === "missing" || kind === "ambiguous") return null;
        return encodeMediaTag(albumTagOf(key.album));
    }

    /** Tells the plugin the page deck shows when it changed since it was
     *  last told or told of; a refused one is told again at the next change. */
    private _syncNativePage(deck: DeckInfo, page: number): void {
        const id = deck.deckId;
        if (!this.nativeHeld.has(id) || this.nativePageSent.get(id) === page) return;
        this.nativePageSent.set(id, page);
        Promise.resolve()
            .then(() => StreamDeckPlugin.setNativePage({ deckId: id, page }))
            .catch((e) => {
                if (this.nativePageSent.get(id) === page) this.nativePageSent.delete(id);
                console.warn(`[streamdeck] native page deckId=${id}:`, e);
            });
    }

    /** Writes bytes on key of deck in its tile format, and records them in
     *  the mirror once the write went through. */
    private _setKeyImage(deck: DeckInfo, key: number, bytes: string): Promise<ImageWriteResult> {
        const format = tileFormat(deck.keyImage);
        return recordWrite(
            StreamDeckPlugin.setKeyImage({ deckId: deck.deckId, key, bytes, format }),
            () => this.mirror.keyWritten(deck.deckId, key, format, bytes),
        );
    }

    private async _blankKey(deck: DeckInfo, key: number): Promise<void> {
        await this._setKeyImage(deck, key, renderTextTile(deck.keyImage, "", "", "#000000"));
    }

    /** Paint the gallery-remote layout on `deck`: thumbs for the
     *  current page on the first N-3 keys, then prev / next / back
     *  on the last three. Prev and next turn the pages of thumbs, and
     *  each is blank when no page lies on its side. The thumb count
     *  per page adapts to the deck's geometry (Mk.2 = 12, XL = 29,
     *  Original v2 = 12, etc.). While the phone is locked, read at each
     *  key, the faces are neutral: 🔒 on the first thumb key, the other
     *  thumb keys and prev / next blank, back as always. */
    private async _paintGallery(deck: DeckInfo): Promise<void> {
        const total = deck.keyCount;
        const thumbCount = Math.max(0, total - 3);
        if (thumbCount === 0) {
            // Tiny decks (Mini = 6 keys, Pedal = 3). Reserve last 2
            // keys for back / page-flip rather than crashing.
            return;
        }
        const start = this.galleryPage * thumbCount;
        const end = Math.min(start + thumbCount, this.galleryImages.length);
        for (let slot = 0; slot < thumbCount; slot++) {
            const key = slot;
            if (this._locked()) {
                if (slot === 0) await this._paintTile(deck, key, "🔒", "", "#000000").catch(() => { /* ignore */ });
                else await this._blankKey(deck, key).catch(() => { /* ignore */ });
                continue;
            }
            const img = this.galleryImages[start + slot];
            if (img) {
                await this._renderThumbnailKey(deck, key, img.url, start + slot)
                    .catch((e) =>
                        console.warn(`[streamdeck] thumb deckId=${deck.deckId} key=${key}:`, e),
                    );
            } else {
                await this._blankKey(deck, key).catch(() => { /* ignore */ });
            }
        }
        const prevKey = total - 3;
        const nextKey = total - 2;
        const backKey = total - 1;
        const pageMax = Math.max(0, Math.ceil(this.galleryImages.length / thumbCount) - 1);
        // A page key shows only when a page of thumbs lies on its side,
        // and the phone is unlocked; otherwise it is blank, and its press
        // does nothing.
        if (this.galleryPage > 0 && !this._locked()) await this._paintTile(deck, prevKey, "‹", "Préc.", "#0e7490");
        else await this._blankKey(deck, prevKey);
        if (this.galleryPage < pageMax && !this._locked()) await this._paintTile(deck, nextKey, "›", "Suiv.", "#0e7490");
        else await this._blankKey(deck, nextKey);
        await this._paintTile(deck, backKey, "←", "Retour", "#475569");
    }

    private async _paintTile(
        deck: DeckInfo,
        key: number,
        icon: string,
        label: string,
        bg: string,
    ): Promise<void> {
        await this._setKeyImage(deck, key, renderTextTile(deck.keyImage, icon, label, bg));
    }

    /** Paint a single thumbnail key. Loads the image via <img>, draws
     *  a "cover" crop onto a deck-sized canvas, and ships it to the
     *  deck in its tile format. Fallback on load failure: a placeholder
     *  tile with the image's gallery index. Errors during paint never
     *  bubble — one bad path should not freeze the whole grid. The
     *  phone locked while the image loaded, the key is written blank. */
    private async _renderThumbnailKey(
        deck: DeckInfo,
        key: number,
        url: string,
        index: number,
    ): Promise<void> {
        let bytes: string;
        try {
            bytes = renderCoverTile(deck.keyImage, await loadImage(url));
        } catch {
            bytes = renderTextTile(deck.keyImage, "🖼️", `#${index + 1}`, "#1f2937");
        }
        if (this._locked()) {
            await this._blankKey(deck, key);
            return;
        }
        await this._setKeyImage(deck, key, bytes);
    }

    /** Handle a key press while the gallery remote is active. Thumb
     *  keys fire STREAMDECK_GALLERY_OPEN with the absolute index;
     *  the trailing prev / next / back keys flip pages locally or
     *  fire STREAMDECK_GALLERY_BACK to let the mobile decide whether
     *  to exit fullscreen or navigate back to /options. While the
     *  phone is locked only back acts: the thumbnail and page keys,
     *  neutral then, would open or show a photo. They act only once the
     *  lock read at the press (_freshLock) says unlocked: a lock the poll
     *  did not report yet turns the faces neutral instead, and a failed
     *  read does nothing. */
    private _handleGalleryKey(deckId: string, key: number, now: number): void {
        const deck = this.decks.get(deckId);
        if (!deck) return;
        if (key === deck.keyCount - 1) {
            this.lastPressAt.set(key, now);
            this.eventBus.trigger(Events.STREAMDECK_GALLERY_BACK, {});
            return;
        }
        if (this._locked()) return;
        void this._freshLock().then((fresh) => {
            if (fresh !== null) this._lockChanged(fresh);
            if (fresh === null || this._locked()) return;
            if (!this._galleryShown() || this.cameraStreaming) return;
            const current = this.decks.get(deckId);
            if (current) this._galleryPress(current, key, now);
        });
    }

    /** A thumbnail or page press of the gallery remote, the phone unlocked. */
    private _galleryPress(deck: DeckInfo, key: number, now: number): void {
        const total = deck.keyCount;
        const thumbCount = Math.max(0, total - 3);
        const prevKey = total - 3;
        const nextKey = total - 2;
        if (key === prevKey) {
            if (this.galleryPage > 0) {
                this.lastPressAt.set(key, now);
                this.galleryPage--;
                void this._galleryPaintOrMark(deck);
            }
            return;
        }
        if (key === nextKey) {
            const pageMax = Math.max(
                0,
                Math.ceil(this.galleryImages.length / Math.max(1, thumbCount)) - 1,
            );
            if (this.galleryPage < pageMax) {
                this.lastPressAt.set(key, now);
                this.galleryPage++;
                void this._galleryPaintOrMark(deck);
            }
            return;
        }
        if (key < thumbCount) {
            const absoluteIdx = this.galleryPage * thumbCount + key;
            const img = this.galleryImages[absoluteIdx];
            if (!img) return;
            this.lastPressAt.set(key, now);
            this.eventBus.trigger(Events.STREAMDECK_GALLERY_OPEN, {
                index: img.index,
            });
        }
    }
}
