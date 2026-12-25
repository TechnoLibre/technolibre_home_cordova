import { describe, it, expect } from "vitest";
import { SecureStoragePlugin } from "../__mocks__/capacitor-secure-storage-plugin";
import { DatabaseService } from "../services/databaseService";
import { addStreamDeckLayoutsTable } from "../services/migrations/addStreamDeckLayoutsTable";
import type { DeckModel } from "../plugins/streamDeckPlugin";
import { encodeLayout, type DeckLayout } from "../services/streamdeck/deckLayout";
import { DECK_MODELS } from "../services/streamdeck/deckModels";
import { buildProfile, defaultLayout } from "../services/streamdeck/deckProfiles";
import {
    DeckLayoutStore,
    LayoutRefused,
    staticLayoutSource,
} from "../services/streamdeck/deckLayoutStore";

// ── Helpers ──────────────────────────────────────────────────────────────────

const AT = "2026-01-02T03:04:05.000Z";

async function freshDb(): Promise<DatabaseService> {
    SecureStoragePlugin._store.clear();
    const db = new DatabaseService();
    await db.initialize();
    await addStreamDeckLayoutsTable(db);
    return db;
}

function storeOn(db: Pick<DatabaseService, "rawQuery" | "rawRun">): { store: DeckLayoutStore; lines: string[] } {
    const lines: string[] = [];
    const store = new DeckLayoutStore(db, () => AT, (s) => lines.push(s));
    return { store, lines };
}

const ALBUMS = [{ rootId: "saf-0123456789abcdef", relPath: "Enfants/Comptines", name: "Comptines" }];

function music(model: DeckModel = "mk2"): DeckLayout {
    return buildProfile("music", model, ALBUMS);
}

async function insertRow(db: DatabaseService, model: string, layout: string): Promise<void> {
    await db.rawRun(
        "INSERT INTO streamdeck_layouts (model, layout, updated_at) VALUES (?, ?, ?)",
        [model, layout, AT]);
}

async function rowsOf(db: DatabaseService): Promise<Array<{ model: string; layout: string; updated_at: string }>> {
    return db.rawQuery("SELECT model, layout, updated_at FROM streamdeck_layouts ORDER BY model");
}

// ── Tests ────────────────────────────────────────────────────────────────────

describe("DeckLayoutStore", () => {
    it("without rows every model gets the Notes profile", async () => {
        const { store, lines } = storeOn(await freshDb());
        await store.load();
        for (const model of DECK_MODELS) {
            expect(store.layoutFor(model)).toEqual(defaultLayout(model));
            expect(store.stored(model)).toBe(false);
            expect(store.invalid(model)).toBeNull();
        }
        expect(lines).toEqual([]);
    });

    it("save then load gives the layout back", async () => {
        const db = await freshDb();
        const { store } = storeOn(db);
        await store.load();
        await store.save(music());
        expect(store.layoutFor("mk2")).toEqual(music());
        expect(store.stored("mk2")).toBe(true);
        expect(await rowsOf(db)).toEqual([{ model: "mk2", layout: encodeLayout(music()), updated_at: AT }]);

        const again = storeOn(db).store;
        await again.load();
        expect(again.layoutFor("mk2")).toEqual(music());
        expect(again.stored("mk2")).toBe(true);
        expect(again.layoutFor("original_v2")).toEqual(defaultLayout("original_v2"));
    });

    it("save refuses an invalid layout and writes nothing", async () => {
        const db = await freshDb();
        const { store } = storeOn(db);
        await store.load();
        const heard: DeckModel[] = [];
        store.subscribe((m) => heard.push(m));
        const wrongCount: DeckLayout = { v: 1, model: "mk2", pages: [{ keys: [null, null] }] };
        const refused = await store.save(wrongCount).then(() => null, (e: unknown) => e);
        expect(refused).toBeInstanceOf(LayoutRefused);
        expect(refused instanceof LayoutRefused && refused.check).toEqual({ ok: false, error: "key_count", page: 0 });
        expect(await rowsOf(db)).toEqual([]);
        expect(store.layoutFor("mk2")).toEqual(defaultLayout("mk2"));
        expect(store.stored("mk2")).toBe(false);
        expect(heard).toEqual([]);
    });

    it("reset falls back to the Notes profile", async () => {
        const db = await freshDb();
        const { store } = storeOn(db);
        await store.load();
        await store.save(music("xl"));
        await store.save(music("mini"));
        await store.reset("xl");
        expect(store.layoutFor("xl")).toEqual(defaultLayout("xl"));
        expect(store.stored("xl")).toBe(false);
        expect((await rowsOf(db)).map((r) => r.model)).toEqual(["mini"]);
        expect(store.layoutFor("mini")).toEqual(music("mini"));
    });

    it("subscribers hear the model saved or reset", async () => {
        const { store } = storeOn(await freshDb());
        await store.load();
        const heard: DeckModel[] = [];
        const off = store.subscribe((m) => heard.push(m));
        store.subscribe(() => { throw new Error("listener"); });
        await store.save(music("neo"));
        await store.reset("neo");
        off();
        await store.save(music("plus"));
        expect(heard).toEqual(["neo", "neo"]);
    });

    it("an unreadable row falls back to the Notes profile, is reported and kept", async () => {
        const db = await freshDb();
        const newer = encodeLayout(music()).replace('{"v":1', '{"v":2');
        const notJson = "not json {";
        const otherModel = encodeLayout(music("mk2"));
        await insertRow(db, "mk2", newer);
        await insertRow(db, "xl", notJson);
        await insertRow(db, "original_v1", otherModel);
        const before = await rowsOf(db);
        const { store, lines } = storeOn(db);
        await store.load();

        expect(store.invalid("mk2")).toBe("version");
        expect(store.invalid("xl")).toBe("json");
        expect(store.invalid("original_v1")).toBe("model");
        for (const model of ["mk2", "xl", "original_v1"] as const) {
            expect(store.layoutFor(model)).toEqual(defaultLayout(model));
            expect(store.stored(model)).toBe(false);
        }
        expect([...lines].sort()).toEqual([
            "streamdeck layout mk2 unreadable (version): Notes profile used",
            "streamdeck layout original_v1 unreadable (model): Notes profile used",
            "streamdeck layout xl unreadable (json): Notes profile used",
        ]);
        expect(await rowsOf(db)).toEqual(before);

        await store.save(music());
        expect(store.invalid("mk2")).toBeNull();
        expect(store.stored("mk2")).toBe(true);
    });

    it("a row for an unknown model is ignored", async () => {
        const db = await freshDb();
        await insertRow(db, "pedal", encodeLayout(music()));
        const { store, lines } = storeOn(db);
        await store.load();
        for (const model of DECK_MODELS) {
            expect(store.layoutFor(model)).toEqual(defaultLayout(model));
            expect(store.invalid(model)).toBeNull();
            expect(store.stored(model)).toBe(false);
        }
        expect(lines).toEqual(["streamdeck layout pedal unreadable (model): Notes profile used"]);
        expect((await rowsOf(db)).map((r) => r.model)).toEqual(["pedal"]);
    });

    it("load never rejects", async () => {
        const { store, lines } = storeOn({
            rawQuery: async () => { throw new Error("no such table: streamdeck_layouts"); },
            rawRun: async () => 0,
        });
        await expect(store.load()).resolves.toBeUndefined();
        expect(store.isReady()).toBe(true);
        for (const model of DECK_MODELS) expect(store.layoutFor(model)).toEqual(defaultLayout(model));
        expect(lines).toEqual(["streamdeck layouts not read (no such table: streamdeck_layouts): Notes profile used"]);
    });

    it("ready resolves after load and isReady follows", async () => {
        const db = await freshDb();
        await insertRow(db, "mk2", encodeLayout(music()));
        const { store } = storeOn(db);
        let resolved = false;
        void store.ready().then(() => { resolved = true; });
        await Promise.resolve();
        expect(store.isReady()).toBe(false);
        expect(resolved).toBe(false);
        const loading = store.load();
        expect(store.load()).toBe(loading);
        await loading;
        await Promise.resolve();
        expect(store.isReady()).toBe(true);
        expect(resolved).toBe(true);
        expect(store.layoutFor("mk2")).toEqual(music());
    });

    it("a save made while the rows load is kept over the row read", async () => {
        const db = await freshDb();
        await insertRow(db, "mk2", encodeLayout(music()));
        let release: () => void = () => {};
        const gate = new Promise<void>((resolve) => { release = resolve; });
        let read = false;
        const { store } = storeOn({
            rawQuery: async (sql: string, values?: unknown[]) => {
                const rows = await db.rawQuery(sql, values);
                read = true;
                await gate;
                return rows;
            },
            rawRun: (sql: string, values?: unknown[]) => db.rawRun(sql, values),
        });
        const loading = store.load();
        await expect.poll(() => read).toBe(true);
        const notes = defaultLayout("mk2");
        await store.save(notes);
        release();
        await loading;
        expect(store.layoutFor("mk2")).toEqual(notes);
        expect(await rowsOf(db)).toEqual([{ model: "mk2", layout: encodeLayout(notes), updated_at: AT }]);
    });
});

describe("staticLayoutSource", () => {
    it("staticLayoutSource is ready at once", async () => {
        const source = staticLayoutSource();
        expect(source.isReady()).toBe(true);
        await expect(source.ready()).resolves.toBeUndefined();
        for (const model of DECK_MODELS) expect(source.layoutFor(model)).toEqual(defaultLayout(model));
        const off = source.subscribe(() => { throw new Error("never called"); });
        expect(typeof off).toBe("function");
        off();
    });
});
