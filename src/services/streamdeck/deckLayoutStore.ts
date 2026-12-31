/**
 * The stored key layout of each Stream Deck model, kept in the SQLite
 * table streamdeck_layouts (one row per model) with an in-memory cache.
 * load() reads every row once; layoutFor() answers from the cache, and a
 * model with no readable row gets defaultLayout, the Notes profile.
 *
 * A row is read through parseLayoutText, so it passes the same checks as
 * a pasted layout, and its model column must equal the layout's model. A
 * row that fails is kept in the table, untouched, rather than deleted: a
 * later version of the app may read it, and the editor says it is
 * unreadable until the next save or reset of that model replaces it.
 * Until then the model has the Notes profile, invalid() names the error,
 * and the event log gets one line. A row whose model is not a DeckModel
 * is ignored and logged the same way.
 *
 * save() and reset() write at once, update the cache and notify the
 * subscribers with the model, which repaint its decks.
 */
import type { DeckModel } from "../../plugins/streamDeckPlugin";
import type { DatabaseService } from "../databaseService";
import { streamDeckEventLog } from "../streamDeckEventLog";
import { encodeLayout, parseLayoutText, validateLayout, type DeckLayout, type LayoutCheck, type LayoutError } from "./deckLayout";
import { isDeckModel } from "./deckModels";
import { defaultLayout } from "./deckProfiles";

/** What the deck controller reads of the layouts. */
export interface DeckLayoutSource {
    /** The layout of model; the returned object is shared, never changed in place. */
    layoutFor(model: DeckModel): DeckLayout;
    /** True once the stored layouts are read (or failed to be). */
    isReady(): boolean;
    /** Resolves once the stored layouts are read; never rejects. */
    ready(): Promise<void>;
    /** fn is called with the model whose layout changed; returns the unsubscribe. */
    subscribe(fn: (model: DeckModel) => void): () => void;
}

/** A source with no storage: every model has the Notes profile, ready at once, never notifies. */
export function staticLayoutSource(): DeckLayoutSource {
    return {
        layoutFor: defaultLayout,
        isReady: () => true,
        ready: () => Promise.resolve(),
        subscribe: () => () => {},
    };
}

/** Thrown by DeckLayoutStore.save for a layout validateLayout refuses; check says why. */
export class LayoutRefused extends Error {
    readonly check: Extract<LayoutCheck, { ok: false }>;

    constructor(check: Extract<LayoutCheck, { ok: false }>) {
        super(`layout refused: ${check.error}`);
        this.name = "LayoutRefused";
        this.check = check;
    }
}

/** At most this many characters of a row's model column reach the log. */
const LOGGED_MODEL_MAX = 32;

function errorText(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

export class DeckLayoutStore implements DeckLayoutSource {
    private readonly layouts = new Map<DeckModel, DeckLayout>();
    private readonly errors = new Map<DeckModel, LayoutError>();
    private readonly listeners = new Set<(model: DeckModel) => void>();
    /** Models saved or reset while load() runs: the row load() read for them is older. */
    private readonly touched = new Set<DeckModel>();
    private loading: Promise<void> | null = null;
    private loaded = false;
    private readonly readyPromise: Promise<void>;
    private markReady: () => void = () => {};

    constructor(
        private readonly db: Pick<DatabaseService, "rawQuery" | "rawRun">,
        private readonly now: () => string = () => new Date().toISOString(),
        private readonly log: (line: string) => void = (line) => streamDeckEventLog.add(line),
    ) {
        this.readyPromise = new Promise<void>((resolve) => { this.markReady = resolve; });
    }

    /**
     * Reads every row once; a second call returns the first call's promise.
     * Never rejects: a failed read leaves every model on its Notes profile
     * and logs one line.
     */
    load(): Promise<void> {
        this.loading ??= this.readRows();
        return this.loading;
    }

    private async readRows(): Promise<void> {
        try {
            const rows: unknown[] = await this.db.rawQuery("SELECT model, layout FROM streamdeck_layouts");
            for (const row of rows) this.readRow(row);
        } catch (e) {
            this.log(`streamdeck layouts not read (${errorText(e)}): Notes profile used`);
        } finally {
            this.touched.clear();
            this.loaded = true;
            this.markReady();
        }
    }

    private readRow(row: unknown): void {
        const fields = typeof row === "object" && row !== null ? (row as Record<string, unknown>) : {};
        const model = String(fields.model ?? "");
        if (!isDeckModel(model)) {
            this.log(`streamdeck layout ${model.slice(0, LOGGED_MODEL_MAX)} unreadable (model): Notes profile used`);
            return;
        }
        if (this.touched.has(model)) return;
        const check: LayoutCheck = typeof fields.layout === "string" ? parseLayoutText(fields.layout) : { ok: false, error: "json" };
        const error: LayoutError | null = !check.ok ? check.error : check.layout.model !== model ? "model" : null;
        if (error !== null) {
            this.errors.set(model, error);
            this.log(`streamdeck layout ${model} unreadable (${error}): Notes profile used`);
            return;
        }
        if (check.ok) this.layouts.set(model, check.layout);
    }

    layoutFor(model: DeckModel): DeckLayout {
        return this.layouts.get(model) ?? defaultLayout(model);
    }

    isReady(): boolean {
        return this.loaded;
    }

    ready(): Promise<void> {
        return this.readyPromise;
    }

    /** True when model has a readable stored layout. */
    stored(model: DeckModel): boolean {
        return this.layouts.has(model);
    }

    /** Why model's stored row is unreadable, or null when it has none or it reads. */
    invalid(model: DeckModel): LayoutError | null {
        return this.errors.get(model) ?? null;
    }

    /**
     * Stores layout as the layout of its model, replacing the row before.
     * A layout validateLayout refuses, or whose text parseLayoutText would
     * refuse at the next load, throws LayoutRefused and writes nothing.
     */
    async save(layout: DeckLayout): Promise<void> {
        const checked = validateLayout(layout);
        if (!checked.ok) throw new LayoutRefused(checked);
        const text = encodeLayout(checked.layout);
        const reread = parseLayoutText(text);
        if (!reread.ok) throw new LayoutRefused(reread);
        const model = reread.layout.model;
        if (!this.loaded) this.touched.add(model);
        await this.db.rawRun(
            "INSERT OR REPLACE INTO streamdeck_layouts (model, layout, updated_at) VALUES (?, ?, ?)",
            [model, text, this.now()],
        );
        this.layouts.set(model, reread.layout);
        this.errors.delete(model);
        this.notify(model);
    }

    /** Deletes model's row, readable or not: the model goes back to the Notes profile. */
    async reset(model: DeckModel): Promise<void> {
        if (!this.loaded) this.touched.add(model);
        await this.db.rawRun("DELETE FROM streamdeck_layouts WHERE model = ?", [model]);
        this.layouts.delete(model);
        this.errors.delete(model);
        this.notify(model);
    }

    subscribe(fn: (model: DeckModel) => void): () => void {
        this.listeners.add(fn);
        return () => { this.listeners.delete(fn); };
    }

    private notify(model: DeckModel): void {
        for (const fn of this.listeners) {
            try { fn(model); } catch { /* a listener that throws does not stop the others */ }
        }
    }
}
