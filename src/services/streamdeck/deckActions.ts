/**
 * Runs the action of a Stream Deck key. runDeckAction is synchronous up
 * to its first call, so a navigation is triggered inside the key handler
 * that received the press, and the answer says what happened: done, a
 * page to switch to, a press ignored and why, or a media command under
 * way.
 *
 * The note-page keys act only while a note page is mounted. The audio
 * and video keys add an entry that starts recording at once; while that
 * recording runs, the same key stops it and the other key waits. With
 * the app's page hidden or the phone locked they start nothing, logged,
 * since nobody sees what they would record (Android refuses the
 * microphone and the camera to an app in the background anyway); their
 * stop always works. Page
 * keys change nothing themselves: the caller sets the page they answer.
 *
 * Asleep (the screen off, the deck lit for the music only), the keys that
 * need the screen (needsScreen: notes, gallery, media library) do
 * nothing, logged; the stop of a recording under way, the media keys and
 * the page keys work.
 *
 * Media keys call the player, and only they do. Play/pause needs
 * something to play (a live or a restored queue, which toggle resumes);
 * next, previous, shuffle and repeat need a live queue; the volume steps
 * work with the player stopped. An album key sends the album's media tag
 * (continue, no file) through the same native path as a tag, so it keeps
 * a tag's rules: it replaces what plays, the interrupted album keeps its
 * position, and the album already playing goes on. An album the library
 * reports missing or ambiguous sends nothing; one not read yet is sent,
 * and the native side resolves it. Pressed while the page is hidden and
 * the player does not play, the album goes through the transparent
 * activity a tag uses (tagActionInActivity): the player's foreground
 * start needs a visible activity, which the app then lacks. A media call that rejects or fails is
 * logged with its code, a resume of a restored queue that toggle refuses
 * into the snapshot's lastError included, so a press is never lost
 * silently.
 */
import { Events } from "../../constants/events";
import type { MediaLibraryStore } from "../media/mediaLibraryStore";
import { codeOf, type MediaPlayerService, type PlayOutcome } from "../media/mediaPlayerService";
import { encodeMediaTag } from "../media/mediaTag";
import { albumTagOf, type DeckActionId, type DeckAlbumRef, type DeckKey } from "./deckLayout";

/**
 * An album reference resolved against the library's index: found (with
 * its id, name and cover), missing, ambiguous (several albums answer the
 * name and the path does not tell them apart), or unknown while the
 * library has not been read.
 */
export type DeckAlbumState =
    | { kind: "found"; albumId: string; name: string; coverSrc: string | null }
    | { kind: "missing" }
    | { kind: "ambiguous" }
    | { kind: "unknown" };

export type DeckActionResult =
    | { kind: "done" }
    | { kind: "page"; page: number }
    | { kind: "ignored"; why: "empty" | "inactive" | "recording" | "hidden" | "locked" | "asleep" | "nothing_playing" | "album_missing" | "no_player" }
    | { kind: "started"; done: Promise<void> };

/** What media keys use of the player and of the library. */
export interface DeckMediaDeps {
    player: Pick<MediaPlayerService, "snapshot" | "subscribe" | "toggle" | "next" | "previous" | "volume" | "setShuffle" | "cycleRepeat" | "tagAction" | "tagActionInActivity">;
    library: Pick<MediaLibraryStore, "listRoots" | "listAlbums">;
}

export interface DeckActionDeps {
    trigger(name: string, payload: Record<string, unknown>): void;
    newNoteId(): string;
    /** Null where there is no media player. */
    media: DeckMediaDeps | null;
    album(ref: DeckAlbumRef): DeckAlbumState;
    log(text: string): void;
}

/** Where the press happened: the deck, the key and the page it was on. */
export interface DeckActionContext {
    deckId: string;
    keyIndex: number;
    /** The deck's current page, 0-based. */
    page: number;
    pageCount: number;
    noteActive: boolean;
    /** The app's page is hidden (phone locked, app in the background): no activity of the app is visible. */
    hidden: boolean;
    /** The phone is locked, the app possibly shown over the lock screen; absent is unlocked. */
    locked?: boolean;
    /** The note recording under way, absent or null when none runs. */
    recording?: RecordingKind | null;
    /** The screen is off and the deck lit for the music only: the keys
     *  that need the screen do nothing (needsScreen). Absent is awake. */
    asleep?: boolean;
}

/** What a note records from the deck: an audio entry or a video. */
export type RecordingKind = "audio" | "video";

/** The recording each note-page key starts and stops. */
const RECORDING_OF: Readonly<Partial<Record<DeckActionId, RecordingKind>>> = {
    note_add_video: "video",
    note_add_audio: "audio",
};

const NOTE_PAGE_EVENTS = {
    note_add_video: Events.STREAMDECK_ADD_VIDEO,
    note_add_audio: Events.STREAMDECK_ADD_AUDIO,
    note_add_location: Events.STREAMDECK_ADD_LOCATION,
} as const;

function navigate(deps: DeckActionDeps, url: string): DeckActionResult {
    deps.trigger(Events.ROUTER_NAVIGATION, { url });
    return { kind: "done" };
}

/** Whether a command's answer is a failed PlayOutcome (tagAction answers one rather than rejecting). */
function isFailedOutcome(outcome: unknown): outcome is Extract<PlayOutcome, { kind: "failed" }> {
    return typeof outcome === "object" && outcome !== null
        && "kind" in outcome && outcome.kind === "failed"
        && "code" in outcome && typeof outcome.code === "string";
}

const NOTHING_PLAYING: DeckActionResult = { kind: "ignored", why: "nothing_playing" };

/**
 * A media command started by call, called before this returns. done
 * settles once it ends and never rejects: a rejection, or a failed
 * outcome, goes to the log as « streamdeck key <n> <action>: <code> ».
 */
function started(
    action: DeckActionId, ctx: DeckActionContext, deps: DeckActionDeps,
    call: () => Promise<unknown>,
): DeckActionResult {
    const failed = (code: string) => deps.log(`streamdeck key ${ctx.keyIndex} ${action}: ${code}`);
    let running: Promise<unknown>;
    try {
        running = call();
    } catch (e) {
        running = Promise.reject(e);
    }
    const done = running.then(
        (outcome) => {
            if (isFailedOutcome(outcome)) failed(outcome.code);
        },
        (e: unknown) => failed(codeOf(e)),
    );
    return { kind: "started", done };
}

/** Runs a media key on media; key.action is a media action. */
function runMediaAction(key: DeckKey, ctx: DeckActionContext, deps: DeckActionDeps, media: DeckMediaDeps): DeckActionResult {
    const player = media.player;
    const phase = player.snapshot().phase;
    switch (key.action) {
        case "media_toggle":
            if (phase === "empty") return NOTHING_PLAYING;
            if (phase === "restored") {
                // toggle keeps a refused resume in the snapshot's lastError
                // rather than rejecting: it is read back as the outcome.
                return started(key.action, ctx, deps, async () => {
                    await player.toggle();
                    const code = player.snapshot().lastError;
                    return code === null ? undefined : { kind: "failed", code };
                });
            }
            return started(key.action, ctx, deps, () => player.toggle());
        case "media_next":
            if (phase !== "live") return NOTHING_PLAYING;
            return started(key.action, ctx, deps, () => player.next());
        case "media_previous":
            if (phase !== "live") return NOTHING_PLAYING;
            return started(key.action, ctx, deps, () => player.previous());
        case "media_shuffle":
            if (phase !== "live") return NOTHING_PLAYING;
            return started(key.action, ctx, deps, () => player.setShuffle(!player.snapshot().shuffle));
        case "media_repeat":
            if (phase !== "live") return NOTHING_PLAYING;
            return started(key.action, ctx, deps, () => player.cycleRepeat());
        case "media_volume_down":
            return started(key.action, ctx, deps, () => player.volume("down"));
        case "media_volume_up":
            return started(key.action, ctx, deps, () => player.volume("up"));
        case "media_album": {
            const state = deps.album(key.album).kind;
            if (state === "missing" || state === "ambiguous") return { kind: "ignored", why: "album_missing" };
            // The stored name is already cut as the tag writer cuts it.
            const text = encodeMediaTag(albumTagOf(key.album));
            const snapshot = player.snapshot();
            // A player that plays already holds the foreground, and a
            // visible page lets it start: the bound call plays there.
            if (ctx.hidden && !(snapshot.phase === "live" && snapshot.playing)) {
                return started(key.action, ctx, deps, () => player.tagActionInActivity(text));
            }
            return started(key.action, ctx, deps, () => player.tagAction(text));
        }
        default:
            return { kind: "ignored", why: "empty" };
    }
}

/** The actions whose press shows something on the phone's screen. */
const SCREEN_ACTIONS: ReadonlySet<DeckActionId> = new Set<DeckActionId>([
    "note_new", "note_add_video", "note_add_audio", "note_add_location", "open_gallery", "open_media",
]);

/** Whether key needs the phone's screen: a note, gallery or media
 *  library key, except the audio or video key while its own recording
 *  runs, whose press stops it. null is an empty key, which needs none. */
export function needsScreen(
    key: DeckKey | null, ctx: Pick<DeckActionContext, "noteActive" | "recording">,
): boolean {
    if (key === null || !SCREEN_ACTIONS.has(key.action)) return false;
    const running = ctx.recording ?? null;
    return !(ctx.noteActive && running !== null && RECORDING_OF[key.action] === running);
}

/** Whether a press of key in ctx starts a recording: an audio or video
 *  key on a note page, no recording under way. The caller reads the
 *  lock before such a press. */
export function startsRecording(
    key: DeckKey | null, ctx: Pick<DeckActionContext, "noteActive" | "recording">,
): boolean {
    if (key === null || !ctx.noteActive) return false;
    return RECORDING_OF[key.action] !== undefined && (ctx.recording ?? null) === null;
}

/** Runs key's action for a press described by ctx; null is an empty key. */
export function runDeckAction(key: DeckKey | null, ctx: DeckActionContext, deps: DeckActionDeps): DeckActionResult {
    if (key === null) return { kind: "ignored", why: "empty" };
    if (ctx.asleep && needsScreen(key, ctx)) {
        deps.log(`streamdeck key ${ctx.keyIndex} ${key.action}: screen off, music only`);
        return { kind: "ignored", why: "asleep" };
    }
    const count = Math.max(1, ctx.pageCount);
    switch (key.action) {
        case "note_new":
            return navigate(deps, `/note/${deps.newNoteId()}`);
        case "note_add_video":
        case "note_add_audio":
        case "note_add_location": {
            if (!ctx.noteActive) return { kind: "ignored", why: "inactive" };
            const kind = RECORDING_OF[key.action];
            const running = ctx.recording ?? null;
            if (kind !== undefined && running !== null) {
                // The key of the recording under way stops it; the other
                // waits, since the microphone is taken.
                if (running !== kind) return { kind: "ignored", why: "recording" };
                deps.trigger(Events.STREAMDECK_STOP_RECORDING, { kind, deckId: ctx.deckId });
                return { kind: "done" };
            }
            if (kind !== undefined && ctx.locked) {
                deps.log(`streamdeck key ${ctx.keyIndex} ${key.action}: not started, phone locked`);
                return { kind: "ignored", why: "locked" };
            }
            if (kind !== undefined && ctx.hidden) {
                deps.log(`streamdeck key ${ctx.keyIndex} ${key.action}: not started, app hidden`);
                return { kind: "ignored", why: "hidden" };
            }
            deps.trigger(NOTE_PAGE_EVENTS[key.action], { deckId: ctx.deckId });
            return { kind: "done" };
        }
        case "open_gallery":
            return navigate(deps, "/applications/gallery");
        case "open_media":
            return navigate(deps, "/media");
        case "page_next":
            return { kind: "page", page: (ctx.page + 1) % count };
        case "page_previous":
            return { kind: "page", page: (ctx.page - 1 + count) % count };
        case "page_go":
            return { kind: "page", page: key.page };
        case "media_toggle":
        case "media_next":
        case "media_previous":
        case "media_volume_down":
        case "media_volume_up":
        case "media_shuffle":
        case "media_repeat":
        case "media_album":
            if (!deps.media) return { kind: "ignored", why: "no_player" };
            return runMediaAction(key, ctx, deps, deps.media);
    }
}
