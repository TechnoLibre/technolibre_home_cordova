/**
 * The album a Stream Deck key names, resolved against the library's index
 * by the rules of TagAlbumResolver.java, which the player applies to the
 * media tag the key sends. The key's face therefore says « missing »
 * exactly when the player would answer not_found or ambiguous.
 *
 * 1. Among the albums of listed roots, the one of the reference's root
 *    whose relPath is the reference's path.
 * 2. Otherwise the albums whose name, cut by cutMediaName and folded by
 *    foldAlbumName, equals the reference's folded name: one is the album;
 *    of several, those whose relPath is the reference's path, or ends
 *    with « / » and that path when the path is not "", are kept, and one
 *    left is the album. Several left are ambiguous, none missing.
 *
 * The cases deckAlbum.test.ts shares with TagAlbumResolverTest: the exact
 * root and path, a changed root with a unique name, two albums of a name
 * told apart by the path or not, nothing found, a cut name, names
 * compared in NFC.
 */
import type { MediaAlbum, MediaRoot } from "../media/mediaLibraryStore";
import { cutMediaName } from "../media/mediaTag";
import type { DeckAlbumState } from "./deckActions";
import type { DeckAlbumRef } from "./deckLayout";

type ResolvableAlbum = Pick<MediaAlbum, "id" | "rootId" | "relPath" | "name" | "coverUri">;

/** s trimmed, in Unicode NFC, lower-cased without regard to the locale, as TagAlbumResolver.fold. */
export function foldAlbumName(s: string): string {
    return s.trim().normalize("NFC").toLowerCase();
}

/** Whether relPath is path, or ends with « / » and path when path is not "". */
function pathTells(relPath: string, path: string): boolean {
    return relPath === path || (path !== "" && relPath.endsWith("/" + path));
}

function found(album: ResolvableAlbum, coverSrc: (uri: string) => string): DeckAlbumState {
    return {
        kind: "found",
        albumId: album.id,
        name: album.name,
        coverSrc: album.coverUri ? coverSrc(album.coverUri) : null,
    };
}

/**
 * The state of ref among albums whose root is in roots. coverSrc turns a
 * cover's file URI into a URL the WebView loads; it is called only for
 * the album found, when it has a cover.
 */
export function resolveDeckAlbum(
    ref: DeckAlbumRef,
    roots: readonly Pick<MediaRoot, "id">[],
    albums: readonly ResolvableAlbum[],
    coverSrc: (uri: string) => string,
): DeckAlbumState {
    const listed = new Set(roots.map((r) => r.id));
    const name = foldAlbumName(ref.name);
    const named: ResolvableAlbum[] = [];
    for (const a of albums) {
        if (!listed.has(a.rootId)) continue;
        if (a.rootId === ref.rootId && a.relPath === ref.relPath) return found(a, coverSrc);
        if (foldAlbumName(cutMediaName(a.name)) === name) named.push(a);
    }
    if (named.length === 0) return { kind: "missing" };
    if (named.length === 1) return found(named[0], coverSrc);
    const told = named.filter((a) => pathTells(a.relPath, ref.relPath));
    return told.length === 1 ? found(told[0], coverSrc) : { kind: "ambiguous" };
}
