/**
 * The album a Stream Deck key names, resolved against the library's index
 * by the rules of TagAlbumResolver.java, so the key's face says « missing »
 * exactly when the player would answer not_found or ambiguous. The cases
 * shared with TagAlbumResolverTest: the exact root and path, a changed
 * root with a unique name, two albums of a name told apart by the path or
 * not, nothing found, a cut name, names compared in NFC.
 */
import { describe, expect, it } from "vitest";
import { foldAlbumName, resolveDeckAlbum } from "../services/streamdeck/deckAlbum";
import { cutMediaName } from "../services/media/mediaTag";

const ROOT = "saf-0123456789abcdef";
const OTHER = "saf-fedcba9876543210";

interface Album {
    id: string;
    rootId: string;
    relPath: string;
    name: string;
    coverUri: string | null;
}

function album(id: string, rootId: string, relPath: string, name: string, coverUri: string | null = null): Album {
    return { id, rootId, relPath, name, coverUri };
}

const src = (uri: string) => `https://localhost/_capacitor_file_${uri}`;

describe("resolveDeckAlbum", () => {
    it("resolves as TagAlbumResolver does", () => {
        const roots = [{ id: ROOT }, { id: OTHER }];
        const ref = { rootId: ROOT, relPath: "Enfants/Comptines", name: "Comptines" };

        // The exact root and path win, even over an album of the same name met first.
        const exact = resolveDeckAlbum(ref, roots, [
            album("a0", OTHER, "Ailleurs/Comptines", "Comptines"),
            album("a1", ROOT, "Enfants/Comptines", "Autre nom"),
        ], src);
        expect(exact).toEqual({ kind: "found", albumId: "a1", name: "Autre nom", coverSrc: null });

        // The root changed: one album of that name is the album.
        const moved = resolveDeckAlbum({ ...ref, rootId: "saf-1111111111111111" }, roots, [
            album("a2", OTHER, "Musique/Comptines", "Comptines"),
            album("a3", OTHER, "Musique/Berceuses", "Berceuses"),
        ], src);
        expect(moved).toMatchObject({ kind: "found", albumId: "a2" });

        // Two of that name: the path suffix tells them apart.
        const two = [
            album("a4", OTHER, "Copie/Enfants/Comptines", "Comptines"),
            album("a5", OTHER, "Adultes/Comptines", "Comptines"),
        ];
        expect(resolveDeckAlbum({ ...ref, rootId: "saf-1111111111111111" }, roots, two, src))
            .toMatchObject({ kind: "found", albumId: "a4" });

        // Two the path does not tell apart.
        expect(resolveDeckAlbum({ ...ref, rootId: "saf-1111111111111111", relPath: "Autre" }, roots, two, src))
            .toEqual({ kind: "ambiguous" });
        // The path "" keeps only a root's own folder: here none, so still ambiguous.
        expect(resolveDeckAlbum({ ...ref, rootId: "saf-1111111111111111", relPath: "" }, roots, two, src))
            .toEqual({ kind: "ambiguous" });

        // None.
        expect(resolveDeckAlbum(ref, roots, [album("a6", ROOT, "Autre", "Autre")], src))
            .toEqual({ kind: "missing" });
        expect(resolveDeckAlbum(ref, roots, [], src)).toEqual({ kind: "missing" });
    });

    it("an album of a root no longer listed does not count", () => {
        const ref = { rootId: ROOT, relPath: "Enfants/Comptines", name: "Comptines" };
        const albums = [album("a1", ROOT, "Enfants/Comptines", "Comptines")];
        expect(resolveDeckAlbum(ref, [{ id: OTHER }], albums, src)).toEqual({ kind: "missing" });
        // Nor in the name fallback, where it would make a second candidate.
        const both = [...albums, album("a2", OTHER, "Musique/Comptines", "Comptines")];
        expect(resolveDeckAlbum({ ...ref, rootId: "saf-1111111111111111" }, [{ id: OTHER }], both, src))
            .toMatchObject({ kind: "found", albumId: "a2" });
    });

    it("names are compared after NFC, trim and lower case", () => {
        expect(foldAlbumName("  Comptines ")).toBe("comptines");
        expect(foldAlbumName("été")).toBe(foldAlbumName("été"));
        const roots = [{ id: OTHER }];
        const ref = { rootId: ROOT, relPath: "x", name: "comptines" };
        expect(resolveDeckAlbum(ref, roots, [album("a1", OTHER, "y", "Comptines ")], src))
            .toMatchObject({ kind: "found", albumId: "a1" });
        const accented = { rootId: ROOT, relPath: "x", name: "été" };
        expect(resolveDeckAlbum(accented, roots, [album("a2", OTHER, "y", "été")], src))
            .toMatchObject({ kind: "found", albumId: "a2" });
    });

    it("the album's name is cut by cutMediaName before comparison", () => {
        const long = "Comptines ".repeat(13) + "fin";
        expect(long.length).toBeGreaterThan(120);
        const ref = { rootId: ROOT, relPath: "x", name: cutMediaName(long) };
        expect(resolveDeckAlbum(ref, [{ id: OTHER }], [album("a1", OTHER, "y", long)], src))
            .toMatchObject({ kind: "found", albumId: "a1" });
    });

    it("coverSrc is given only for a found album with a cover", () => {
        const roots = [{ id: ROOT }];
        const ref = { rootId: ROOT, relPath: "Enfants/Comptines", name: "Comptines" };
        const withCover = resolveDeckAlbum(ref, roots, [album("a1", ROOT, "Enfants/Comptines", "Comptines", "/data/covers/a1.jpg")], src);
        expect(withCover).toEqual({
            kind: "found", albumId: "a1", name: "Comptines", coverSrc: src("/data/covers/a1.jpg"),
        });
        const without = resolveDeckAlbum(ref, roots, [album("a1", ROOT, "Enfants/Comptines", "Comptines")], src);
        expect(without).toMatchObject({ kind: "found", coverSrc: null });
    });
});
