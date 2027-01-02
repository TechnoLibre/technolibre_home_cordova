/**
 * The music playing, on the screens of the decks that have one: the
 * Neo's info strip (infoBars, 248×58, mounted upside down like its keys,
 * so its frame is drawn rotated 180°) and the Plus's touch strip LCD
 * (lcd, 800×100). Each shows the title, the track number, the album and
 * the time left, counted down each second; the Plus shows the album
 * cover too. Only a live queue, playing or paused, is shown: with
 * nothing playing no screen is written, and when the queue ends the
 * Neo's strip is cleared and the Plus's LCD goes back to its own text
 * (lcdText.hold). On the Plus, a short touch on the LCD plays or pauses
 * a live queue, and a dial turned steps the volume, one step per tick,
 * at most MAX_STEPS per event; a touch or a turn delivered late
 * (deckPressAge), as the page resumes from a suspension, runs nothing.
 * The key editor's live view sends its strip touches and dial turns to
 * the same two handlers (listenDeckInput).
 *
 * A frame is written only while the deck is lit (deps.lit) and only when
 * it differs from the last one written there; a deck not lit when its
 * frame changed gets it at the next tick once lit. The tick runs each
 * second while a queue is live. While the plugin draws the Neo's strip
 * itself (deps.nativeStrip: the screen off, the deck kept lit, when the
 * WebView suspends this page), the strip is neither written nor cleared
 * here; the Plus's LCD still is, while the page runs.
 */
import type { PluginListenerHandle } from "@capacitor/core";
import type { DeckInfo, StreamDeckPlugin } from "../../plugins/streamDeckPlugin";
import { codeOf, positionAt, type MediaPlayerService, type PlayerSnapshot } from "../media/mediaPlayerService";
import type { Translate } from "./deckKeyFaces";
import { staleBy } from "./deckPressAge";
import { deckMirror, recordWrite, type DeckMirror } from "./deckMirror";
import { encodeCanvas } from "./deckTileRenderer";
import { listenDeckInput, type DeckScreenInput } from "./deckScreenInput";

/** At most this many volume steps for one dialRotated event. */
export const MAX_STEPS = 5;

const TICK_MS = 1_000;

/** What a screen shows of the queue playing. */
export interface NowPlayingView {
    title: string;
    /** « Track 3 of 12 », "" for an empty queue. */
    track: string;
    album: string;
    /** The time left (« -2:31 »), or the time played when the length is unknown. */
    time: string;
    playing: boolean;
    albumId: string | null;
}

export interface NowPlayingDeps {
    plugin: Pick<typeof StreamDeckPlugin, "listDecks" | "addListener" | "setLcdImage" | "setInfoBar">;
    player: Pick<MediaPlayerService, "snapshot" | "subscribe" | "toggle" | "volume">;
    /** The cover of an album, null without one; asked once per album. */
    coverOf(albumId: string): Promise<HTMLImageElement | null>;
    /** Whether the decks are lit (StreamDeckController.isLit). */
    lit(): boolean;
    /** Whether the plugin draws the Neo's strip itself now
     *  (StreamDeckController.nativeOwnsStrip); absent is never. */
    nativeStrip?: () => boolean;
    /** The Plus's own LCD text: held while the music shows there. */
    lcdText?: { hold(deckId: string, held: boolean): void };
    t: Translate;
    /** Unix ms; default Date.now. */
    now?: () => number;
    /** One line of the Stream Deck journal. */
    log?: (text: string) => void;
    /** Where each frame written is recorded; default: deckMirror. */
    mirror?: Pick<DeckMirror, "lcdWritten" | "infoBarWritten">;
    /** Where the key editor's live view sends its strip touches and dial
     *  turns, taken by the same handlers as the plugin's; default: deckScreenInput. */
    screenInput?: Pick<DeckScreenInput, "addListener">;
}

/** ms as m:ss, or h:mm:ss from an hour; a negative time reads 0:00. */
export function formatClock(ms: number): string {
    const total = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** What the screens show of s at nowMs; null unless a live queue has a file. */
export function nowPlayingView(s: PlayerSnapshot, nowMs: number, t: Translate): NowPlayingView | null {
    if (s.phase !== "live" || !s.item) return null;
    const played = positionAt(s, nowMs);
    const length = s.item.durationMs;
    return {
        title: s.item.title || s.item.fileName,
        track: s.count > 0 ? t("media.player.track_of", { index: s.index + 1, count: s.count }) : "",
        album: s.album?.albumName ?? "",
        time: length !== null && length > 0 ? `-${formatClock(length - played)}` : formatClock(played),
        playing: s.playing,
        albumId: s.album?.albumId ?? null,
    };
}

type Ctx = CanvasRenderingContext2D;

function canvasOf(w: number, h: number): { canvas: HTMLCanvasElement; ctx: Ctx } {
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas 2d context unavailable");
    return { canvas, ctx };
}

/** text cut with « … » to fit maxW pixels in ctx's font. */
function fit(ctx: Ctx, text: string, maxW: number): string {
    if (ctx.measureText(text).width <= maxW) return text;
    const points = Array.from(text);
    while (points.length > 0 && ctx.measureText(points.join("") + "…").width > maxW) points.pop();
    return points.length > 0 ? points.join("") + "…" : "";
}

/** The time drawn, ⏸ before it while paused. */
function timeText(v: NowPlayingView): string {
    return v.playing ? v.time : `⏸ ${v.time}`;
}

/** The Neo's info strip: title, then album and time; black for null. Rotated 180°. */
export function renderInfoBar(size: { w: number; h: number }, v: NowPlayingView | null): string {
    const { w, h } = size;
    const { canvas, ctx } = canvasOf(w, h);
    ctx.translate(w, h);
    ctx.rotate(Math.PI);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, w, h);
    if (v) {
        const pad = 6;
        ctx.fillStyle = "#ffffff";
        ctx.textBaseline = "middle";
        ctx.textAlign = "left";
        ctx.font = `bold ${Math.floor(h * 0.32)}px sans-serif`;
        ctx.fillText(fit(ctx, v.title, w - 2 * pad), pad, h * 0.28);
        ctx.font = `${Math.floor(h * 0.26)}px sans-serif`;
        const time = timeText(v);
        const timeW = ctx.measureText(time).width;
        ctx.textAlign = "right";
        ctx.fillText(time, w - pad, h * 0.72);
        ctx.textAlign = "left";
        ctx.fillStyle = "#cbd5e1";
        const line = [v.album, v.track].filter((s) => s !== "").join(" · ");
        ctx.fillText(fit(ctx, line, w - 3 * pad - timeW), pad, h * 0.72);
    }
    return encodeCanvas(canvas, "jpeg", 0.85);
}

/** Draws img over the square at x, cropped to a square around its centre. */
function drawSquare(ctx: Ctx, img: HTMLImageElement, x: number, side: number): void {
    const s = Math.min(img.naturalWidth, img.naturalHeight);
    const sx = (img.naturalWidth - s) / 2;
    const sy = (img.naturalHeight - s) / 2;
    ctx.drawImage(img, sx, sy, s, s, x, 0, side, side);
}

/** The Plus's LCD: the cover (or 💿), the title, album and track, the time on the right. */
export function renderLcd(size: { w: number; h: number }, v: NowPlayingView, cover: HTMLImageElement | null): string {
    const { w, h } = size;
    const { canvas, ctx } = canvasOf(w, h);
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, w, h);
    if (cover) {
        drawSquare(ctx, cover, 0, h);
    } else {
        ctx.fillStyle = "#1f2937";
        ctx.fillRect(0, 0, h, h);
        ctx.fillStyle = "#ffffff";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.font = `${Math.floor(h * 0.5)}px sans-serif`;
        ctx.fillText("💿", h / 2, h / 2);
    }
    const pad = Math.round(h * 0.16);
    const x0 = h + pad;
    ctx.fillStyle = "#ffffff";
    ctx.textBaseline = "middle";
    ctx.textAlign = "right";
    ctx.font = `bold ${Math.floor(h * 0.4)}px sans-serif`;
    const time = timeText(v);
    const timeW = ctx.measureText(time).width;
    ctx.fillText(time, w - pad, h / 2);
    const textW = w - x0 - timeW - 2 * pad;
    ctx.textAlign = "left";
    ctx.font = `bold ${Math.floor(h * 0.3)}px sans-serif`;
    ctx.fillText(fit(ctx, v.title, textW), x0, h * 0.33);
    ctx.fillStyle = "#cbd5e1";
    ctx.font = `${Math.floor(h * 0.22)}px sans-serif`;
    const line = [v.album, v.track].filter((s) => s !== "").join(" · ");
    ctx.fillText(fit(ctx, line, textW), x0, h * 0.72);
    return encodeCanvas(canvas, "jpeg", 0.85);
}

type Screen = "lcd" | "infobar";

/** The screen a deck shows the music on, null for a deck without one. */
function screenOf(d: DeckInfo): Screen | null {
    if (d.lcd) return "lcd";
    if (d.infoBars && d.infoBars.count > 0) return "infobar";
    return null;
}

export class DeckNowPlaying {
    private readonly decks = new Map<string, DeckInfo>();
    /** deckId → the frame last written there. */
    private readonly written = new Map<string, string>();
    /** A view showed at the last update: the screens hold the music. */
    private showing = false;
    private timer: ReturnType<typeof setInterval> | null = null;
    /** albumId → its cover, null without one, undefined while it loads. */
    private readonly covers = new Map<string, HTMLImageElement | null | undefined>();
    private listeners: PluginListenerHandle[] = [];
    private unsubscribe: (() => void) | null = null;
    private readonly now: () => number;
    private readonly log: (text: string) => void;

    constructor(private readonly deps: NowPlayingDeps) {
        this.now = deps.now ?? (() => Date.now());
        this.log = deps.log ?? (() => {});
    }

    async start(): Promise<void> {
        const p = this.deps.plugin;
        try {
            for (const d of (await p.listDecks()).decks) this.add(d);
        } catch (e) {
            console.warn("[now-playing] listDecks:", e);
        }
        this.listeners.push(await p.addListener("deckConnected", (ev) => {
            if (ev.info) this.add(ev.info);
            // A deck re-enumerated under a new device name connects again
            // without a disconnect: its fresh session has shown nothing yet.
            this.written.delete(ev.deckId);
            this.update();
        }));
        this.listeners.push(await p.addListener("deckDisconnected", (ev) => {
            const d = this.decks.get(ev.deckId);
            // The LCD's own text is given back: the deck may come back with nothing playing.
            if (d && screenOf(d) === "lcd") this.deps.lcdText?.hold(ev.deckId, false);
            this.decks.delete(ev.deckId);
            this.written.delete(ev.deckId);
        }));
        this.listeners.push(await listenDeckInput(p, "lcdTouched", (ev) => {
            if (this.stale(ev, "lcd touch", "touch")) return;
            if (ev.type === "short") this.touch();
        }, this.deps.screenInput));
        this.listeners.push(await listenDeckInput(p, "dialRotated", (ev) => {
            if (this.stale(ev, `dial ${ev.dial}`, "turn")) return;
            void this.dial(ev.delta);
        }, this.deps.screenInput));
        this.unsubscribe = this.deps.player.subscribe(() => this.update());
        this.update();
    }

    async stop(): Promise<void> {
        this.unsubscribe?.();
        this.unsubscribe = null;
        this.stopTimer();
        for (const h of this.listeners) {
            try { await h.remove(); } catch { /* ignore */ }
        }
        this.listeners = [];
    }

    /** Whether ev reaches the page too late to run (staleBy): the
     *  touches and turns of a suspended page's sleep are dropped, logged
     *  as « streamdeck <what>: stale <kind> dropped, n s late ». */
    private stale(ev: { atMs?: number }, what: string, kind: string): boolean {
        const late = staleBy(ev, this.now());
        if (late === null) return false;
        this.log(`streamdeck ${what}: stale ${kind} dropped, ${(late / 1000).toFixed(1)} s late`);
        return true;
    }

    private add(d: DeckInfo): void {
        if (screenOf(d) !== null) this.decks.set(d.deckId, d);
    }

    /** Reads the player and writes each screen whose frame changed. */
    private update(): void {
        const view = nowPlayingView(this.deps.player.snapshot(), this.now(), this.deps.t);
        if (view === null) {
            this.stopTimer();
            if (this.showing) {
                this.showing = false;
                for (const d of this.decks.values()) this.release(d);
            }
            return;
        }
        this.showing = true;
        if (this.timer === null) this.timer = setInterval(() => this.update(), TICK_MS);
        const cover = this.coverFor(view.albumId);
        for (const d of this.decks.values()) this.paint(d, view, cover);
    }

    /** The cover of albumId at hand, null otherwise; starts its load once. */
    private coverFor(albumId: string | null): HTMLImageElement | null {
        if (albumId === null) return null;
        if (this.covers.has(albumId)) return this.covers.get(albumId) ?? null;
        if (![...this.decks.values()].some((d) => screenOf(d) === "lcd")) return null;
        this.covers.set(albumId, undefined);
        this.deps.coverOf(albumId).then(
            (img) => { this.covers.set(albumId, img); if (img) this.update(); },
            () => this.covers.set(albumId, null),
        );
        return null;
    }

    /** Whether the plugin draws the strip of d itself now. */
    private nativeOwns(d: DeckInfo): boolean {
        return screenOf(d) === "infobar" && (this.deps.nativeStrip?.() ?? false);
    }

    private paint(d: DeckInfo, v: NowPlayingView, cover: HTMLImageElement | null): void {
        const screen = screenOf(d);
        if (screen === "lcd") this.deps.lcdText?.hold(d.deckId, true);
        if (!this.deps.lit() || this.nativeOwns(d)) return;
        const frame = JSON.stringify([v.title, v.track, v.album, timeText(v), screen === "lcd" && cover !== null]);
        if (this.written.get(d.deckId) === frame) return;
        this.written.set(d.deckId, frame);
        try {
            if (screen === "lcd" && d.lcd) {
                const bytes = renderLcd(d.lcd, v, cover);
                this.writeLcd(d, bytes);
            } else if (screen === "infobar" && d.infoBars) {
                this.writeInfoBar(d, renderInfoBar(d.infoBars, v));
            }
        } catch (e) {
            this.failed(d, e);
        }
    }

    /** The queue ended: the Neo's strip is cleared, the Plus's LCD goes back to its text. */
    private release(d: DeckInfo): void {
        this.written.delete(d.deckId);
        if (screenOf(d) === "lcd") {
            this.deps.lcdText?.hold(d.deckId, false);
            return;
        }
        if (!d.infoBars || this.nativeOwns(d)) return;
        try {
            this.writeInfoBar(d, renderInfoBar(d.infoBars, null));
        } catch (e) {
            this.failed(d, e);
        }
    }

    private get mirror(): Pick<DeckMirror, "lcdWritten" | "infoBarWritten"> {
        return this.deps.mirror ?? deckMirror;
    }

    /** Writes the LCD's frame, recorded in the mirror once it went through. */
    private writeLcd(d: DeckInfo, bytes: string): void {
        recordWrite(this.deps.plugin.setLcdImage({ deckId: d.deckId, bytes }), () => this.mirror.lcdWritten(d.deckId, bytes))
            .catch((e) => this.failed(d, e));
    }

    /** Writes the info strip's frame, recorded in the mirror once it went through. */
    private writeInfoBar(d: DeckInfo, bytes: string): void {
        recordWrite(this.deps.plugin.setInfoBar({ deckId: d.deckId, index: 0, bytes }), () => this.mirror.infoBarWritten(d.deckId, 0, bytes))
            .catch((e) => this.failed(d, e));
    }

    /** A failed write is written again at the next tick. */
    private failed(d: DeckInfo, e: unknown): void {
        this.written.delete(d.deckId);
        console.warn(`[now-playing] write deck=${d.deckId}:`, e);
    }

    private stopTimer(): void {
        if (this.timer !== null) clearInterval(this.timer);
        this.timer = null;
    }

    /** A short touch on the Plus's LCD: play or pause a live queue. */
    private touch(): void {
        if (this.deps.player.snapshot().phase !== "live") return;
        this.deps.player.toggle().catch((e) => this.log(`streamdeck lcd media_toggle: ${codeOf(e)}`));
    }

    /** A dial turned delta ticks: as many volume steps, MAX_STEPS at most. */
    private async dial(delta: number): Promise<void> {
        if (!Number.isFinite(delta) || delta === 0) return;
        const direction = delta > 0 ? "up" : "down";
        const steps = Math.min(Math.abs(Math.trunc(delta)) || 1, MAX_STEPS);
        for (let i = 0; i < steps; i++) {
            try {
                await this.deps.player.volume(direction);
            } catch (e) {
                this.log(`streamdeck dial media_volume_${direction}: ${codeOf(e)}`);
                return;
            }
        }
    }
}
