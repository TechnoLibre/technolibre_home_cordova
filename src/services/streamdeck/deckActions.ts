/**
 * Runs the action of a Stream Deck key. runDeckAction is synchronous up
 * to its first call, so a navigation is triggered inside the key handler
 * that received the press, and the answer says what happened: done, a
 * page to switch to, a press ignored and why, or a media command under
 * way.
 *
 * The note-page keys act only while a note page is mounted. Page keys
 * change nothing themselves: the caller sets the page they answer.
 * Media keys answer no_player: no media command runs from a key, so a
 * press never starts playback.
 */
import { Events } from "../../constants/events";
import type { MediaLibraryStore } from "../media/mediaLibraryStore";
import type { MediaPlayerService } from "../media/mediaPlayerService";
import type { DeckAlbumRef, DeckKey } from "./deckLayout";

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
    | { kind: "ignored"; why: "empty" | "inactive" | "nothing_playing" | "album_missing" | "no_player" }
    | { kind: "started"; done: Promise<void> };

/** What media keys use of the player and of the library. */
export interface DeckMediaDeps {
    player: Pick<MediaPlayerService, "snapshot" | "subscribe" | "toggle" | "next" | "previous" | "volume" | "setShuffle" | "cycleRepeat" | "tagAction">;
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
}

const NOTE_PAGE_EVENTS = {
    note_add_video: Events.STREAMDECK_ADD_VIDEO,
    note_add_audio: Events.STREAMDECK_ADD_AUDIO,
    note_add_location: Events.STREAMDECK_ADD_LOCATION,
} as const;

function navigate(deps: DeckActionDeps, url: string): DeckActionResult {
    deps.trigger(Events.ROUTER_NAVIGATION, { url });
    return { kind: "done" };
}

/** Runs key's action for a press described by ctx; null is an empty key. */
export function runDeckAction(key: DeckKey | null, ctx: DeckActionContext, deps: DeckActionDeps): DeckActionResult {
    if (key === null) return { kind: "ignored", why: "empty" };
    const count = Math.max(1, ctx.pageCount);
    switch (key.action) {
        case "note_new":
            return navigate(deps, `/note/${deps.newNoteId()}`);
        case "note_add_video":
        case "note_add_audio":
        case "note_add_location":
            if (!ctx.noteActive) return { kind: "ignored", why: "inactive" };
            deps.trigger(NOTE_PAGE_EVENTS[key.action], { deckId: ctx.deckId });
            return { kind: "done" };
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
            return { kind: "ignored", why: "no_player" };
    }
}
