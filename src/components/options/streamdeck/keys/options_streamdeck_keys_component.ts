import { onMounted, onWillUnmount, useState, xml } from "@odoo/owl";
import { Capacitor, type PluginListenerHandle } from "@capacitor/core";

import { EnhancedComponent } from "../../../../js/enhancedComponent";
import { ActionSheetComponent, type SheetGroup } from "../../../action_sheet/action_sheet_component";
import { HeadingComponent } from "../../../heading/heading_component";
import { StreamDeckPlugin, type DeckInfo, type DeckModel } from "../../../../plugins/streamDeckPlugin";
import type { MediaAlbum, MediaLibraryStore, MediaRoot } from "../../../../services/media/mediaLibraryStore";
import type { StreamDeckController } from "../../../../services/streamDeckController";
import type { DeckAlbumState } from "../../../../services/streamdeck/deckActions";
import { resolveDeckAlbum } from "../../../../services/streamdeck/deckAlbum";
import { keyFace, type KeyFace } from "../../../../services/streamdeck/deckKeyFaces";
import { type DeckAlbumRef, type DeckKey, type DeckLayout, MAX_PAGE_NAME, MAX_PAGES } from "../../../../services/streamdeck/deckLayout";
import {
    addPage,
    applyProfile,
    type EditError,
    type EditResult,
    movePage,
    removePage,
    renamePage,
} from "../../../../services/streamdeck/deckLayoutEdit";
import { LayoutRefused, type DeckLayoutStore } from "../../../../services/streamdeck/deckLayoutStore";
import { DECK_GRIDS, DECK_MODEL_NAMES, DECK_MODELS, EDITOR_MODEL_ORDER, isDeckModel } from "../../../../services/streamdeck/deckModels";
import { PROFILE_IDS, type ProfileId } from "../../../../services/streamdeck/deckProfiles";

/** What the page reads and writes of the stored layouts. */
type EditorLayouts = Pick<DeckLayoutStore, "ready" | "layoutFor" | "stored" | "invalid" | "save" | "reset">;
/** What the page asks of the deck controller: show a page on the plugged decks of a model. */
type EditorDecks = Pick<StreamDeckController, "showPage">;
/** What the key previews read of the media library. */
type EditorLibrary = Pick<MediaLibraryStore, "listRoots" | "listAlbums">;

type SheetId = "profile" | "reset" | "removePage";

/** An edit refusal, or a refusal of the layout validation, with where it applies. */
interface Refusal {
    error: EditError;
    page?: number;
    key?: number;
}

interface KeysState {
    /** True until the stored layouts are read: every control is disabled. */
    loading: boolean;
    model: DeckModel;
    /** The layout of model as stored, null while loading. */
    layout: DeckLayout | null;
    pageIndex: number;
    /** The number of plugged decks of each model. */
    plugged: Record<DeckModel, number>;
    /** Some known Stream Deck is attached without USB permission. */
    noPermission: boolean;
    asking: boolean;
    /** The last confirmation, e.g. « Disposition enregistrée. ». */
    status: string;
    /** Why the last action did nothing, for the alert line. */
    error: string;
    sheet: SheetId | null;
    pendingProfile: ProfileId | null;
    /** The library the album keys resolve against, null until read or when it cannot be. */
    library: { roots: MediaRoot[]; albums: MediaAlbum[] } | null;
}

interface KeyView {
    index: number;
    face: KeyFace;
    aria: string;
    style: string;
}

interface SheetView {
    title: string;
    text: string;
    groups: SheetGroup[];
}

function noDecks(): Record<DeckModel, number> {
    const out = {} as Record<DeckModel, number>;
    for (const m of DECK_MODELS) out[m] = 0;
    return out;
}

/**
 * The key editor, /options/streamdeck/keys: the layout of one Stream Deck
 * model at a time, as a grid of its keys, page by page.
 *
 * Top to bottom: the model picker (plugged models first, then
 * EDITOR_MODEL_ORDER); the status lines (the deck line says whether a deck
 * of the model is plugged in, the layout line whether the model has no
 * stored layout or an unreadable one, and a third line, with a button
 * that asks for it, says a Stream Deck is attached without USB
 * permission); the ready profiles and the way back to the Notes profile,
 * each confirmed in an action sheet; the pages as tabs, with add, move,
 * delete and the page name; the grid of the page, each key drawn with the
 * face keyFace gives it; and the alert line, which says why an edit was
 * refused.
 *
 * Every change goes through deckLayoutEdit, so it is checked before it is
 * kept, and is saved at once: there is no draft. The page then calls
 * showPage, so the plugged decks of the model show the edited page as it
 * changes. Edits run one after the other, each from the layout the one
 * before left, so two quick taps never save a layout that lost the first.
 *
 * Nothing is editable before the stored layouts are read: until then
 * layoutFor answers the Notes profile, and an edit started from it would
 * replace the stored row. The page waits for ready() and shows only the
 * loading line, every control disabled, meanwhile.
 *
 * The permission line reads listAllUsbDevices rather than listDecks: a
 * deck without USB permission is never opened, so listDecks does not list
 * it. Both are read again on deckConnected, deckDisconnected and
 * permissionDenied, and after a permission request.
 *
 * The grid keeps every key at 48 px or more, and scrolls sideways (the
 * XL's 8 columns on a narrow phone) rather than shrinking them.
 */
export class OptionsStreamDeckKeysComponent extends EnhancedComponent {
    static template = xml`
    <div id="options-streamdeck-keys-component" class="deck-keys">
      <HeadingComponent title="t('streamdeck.keys.title')" breadcrumbs="breadcrumbs"/>
      <div class="deck-keys__body">
        <label class="deck-keys__field" for="deck-keys-model">
          <span class="deck-keys__field-label" t-esc="t('streamdeck.keys.model')"/>
          <select id="deck-keys-model" class="deck-keys__select" t-att-disabled="state.loading"
                  t-on-change="(ev) => this.chooseModel(ev.target.value)">
            <option t-foreach="modelOptions()" t-as="opt" t-key="opt.model" t-att-value="opt.model"
                    t-att-selected="opt.model === state.model" t-esc="opt.label"/>
          </select>
        </label>

        <div class="deck-keys__status">
          <p t-if="state.loading" role="status" t-esc="t('streamdeck.keys.loading')"/>
          <t t-else="">
            <p role="status" t-esc="deckLine()"/>
            <p t-if="layoutLine()" role="status" t-esc="layoutLine()"/>
            <t t-if="state.noPermission">
              <p role="status" t-esc="t('streamdeck.keys.status_no_permission')"/>
              <button type="button" class="deck-keys__action" t-att-disabled="state.asking"
                      t-on-click="() => this.askPermission()" t-esc="t('streamdeck.keys.ask_permission')"/>
            </t>
          </t>
        </div>

        <section class="deck-keys__section" aria-labelledby="deck-keys-profiles">
          <h2 id="deck-keys-profiles" class="deck-keys__heading" t-esc="t('streamdeck.keys.profiles')"/>
          <div class="deck-keys__profiles">
            <button t-foreach="profiles()" t-as="p" t-key="p.id" type="button" class="deck-keys__profile"
                    t-att-disabled="state.loading" t-on-click="() => this.askProfile(p.id)">
              <span class="deck-keys__profile-name" t-esc="p.label"/>
              <span class="deck-keys__hint" t-esc="p.hint"/>
            </button>
          </div>
          <button type="button" class="deck-keys__action" t-att-disabled="state.loading"
                  t-on-click="() => this.askReset()" t-esc="t('streamdeck.keys.reset')"/>
        </section>

        <section class="deck-keys__section" aria-labelledby="deck-keys-pages">
          <h2 id="deck-keys-pages" class="deck-keys__heading" t-esc="t('streamdeck.keys.pages')"/>
          <div class="deck-keys__tabs" role="tablist" aria-labelledby="deck-keys-pages">
            <button t-foreach="pageTabs()" t-as="tab" t-key="tab.index" type="button" role="tab" class="deck-keys__tab"
                    t-att-id="'deck-keys-tab-' + tab.index" aria-controls="deck-keys-grid"
                    t-att-aria-selected="tab.index === state.pageIndex ? 'true' : 'false'"
                    t-att-disabled="state.loading" t-on-click="() => this.selectPage(tab.index)" t-esc="tab.label"/>
          </div>
          <div class="deck-keys__page-actions">
            <button type="button" class="deck-keys__action" t-att-disabled="state.loading or atMaxPages()"
                    t-on-click="() => this.addPage()" t-esc="t('streamdeck.keys.page_add')"/>
            <button type="button" class="deck-keys__action" t-att-disabled="state.loading or state.pageIndex === 0"
                    t-on-click="() => this.movePage(-1)" t-esc="t('streamdeck.keys.page_before')"/>
            <button type="button" class="deck-keys__action" t-att-disabled="state.loading or state.pageIndex >= pageCount() - 1"
                    t-on-click="() => this.movePage(1)" t-esc="t('streamdeck.keys.page_after')"/>
            <button type="button" class="deck-keys__action deck-keys__action--danger" t-att-disabled="state.loading or pageCount() === 1"
                    t-on-click="() => this.askRemovePage()" t-esc="t('streamdeck.keys.page_remove')"/>
          </div>
          <p t-if="!state.loading and atMaxPages()" class="deck-keys__hint" t-esc="t('streamdeck.keys.page_max', { max: maxPages })"/>
          <label class="deck-keys__field" for="deck-keys-page-name">
            <span class="deck-keys__field-label" t-esc="t('streamdeck.keys.page_name')"/>
            <input id="deck-keys-page-name" class="deck-keys__name" type="text" t-att-maxlength="maxPageName"
                   t-att-value="pageName()" t-att-disabled="state.loading"
                   t-on-change="(ev) => this.renamePage(ev.target.value)"/>
          </label>
        </section>

        <div class="deck-keys__grid-scroll">
          <div t-if="!state.loading" id="deck-keys-grid" class="deck-keys__grid" role="tabpanel"
               t-att-aria-labelledby="'deck-keys-tab-' + state.pageIndex" t-att-aria-label="gridLabel()"
               t-att-style="gridStyle()">
            <button t-foreach="keyViews()" t-as="view" t-key="view.index" type="button" class="deck-keys__key"
                    t-att-class="{ 'deck-keys__key--blank': view.face.blank, 'deck-keys__key--playing': view.face.mark === 'playing' }"
                    t-att-aria-label="view.aria" t-att-style="view.style">
              <img t-if="view.face.cover" class="deck-keys__cover" t-att-src="view.face.cover" alt=""/>
              <span t-elif="view.face.icon" class="deck-keys__glyph" aria-hidden="true" t-esc="view.face.icon"/>
              <span t-if="view.face.label" class="deck-keys__label" aria-hidden="true" t-esc="view.face.label"/>
              <span t-if="view.face.missing" class="deck-keys__badge" aria-hidden="true">?</span>
            </button>
          </div>
        </div>

        <p class="deck-keys__saved" role="status" t-esc="state.status"/>
        <p class="deck-keys__error" role="alert" t-esc="state.error"/>
      </div>
      <ActionSheetComponent t-if="state.sheet" t-key="state.sheet" title="sheetView().title" text="sheetView().text"
                            groups="sheetView().groups" onChoose.bind="onSheetChoose" onClose.bind="onSheetClose"/>
    </div>
  `;

    static components = { HeadingComponent, ActionSheetComponent };

    declare state: KeysState;

    readonly maxPages = MAX_PAGES;
    readonly maxPageName = MAX_PAGE_NAME;

    private listeners: PluginListenerHandle[] = [];
    private unmounted = false;
    /** The edit running now; the next one starts when it ends. */
    private queue: Promise<void> = Promise.resolve();

    setup(): void {
        this.state = useState<KeysState>({
            loading: true,
            model: "mk2",
            layout: null,
            pageIndex: 0,
            plugged: noDecks(),
            noPermission: false,
            asking: false,
            status: "",
            error: "",
            sheet: null,
            pendingProfile: null,
            library: null,
        });
        onMounted(() => {
            void this.wireListeners();
            void this.start();
        });
        onWillUnmount(() => {
            this.unmounted = true;
            for (const h of this.listeners) void h.remove().catch(() => {});
            this.listeners = [];
        });
    }

    private get layouts(): EditorLayouts {
        return this.env.deckLayouts;
    }

    private get decks(): EditorDecks | undefined {
        return this.env.streamDeckController;
    }

    private get library(): EditorLibrary | undefined {
        return this.env.mediaLibraryStore;
    }

    get breadcrumbs(): Array<{ label: string; url: string }> {
        return [
            { label: this.t("options.title"), url: "/options" },
            { label: this.t("options.streamdeck"), url: "/options#streamdeck" },
        ];
    }

    /** Reads the decks, the USB devices and the stored layouts, then opens the first model to show. */
    private async start(): Promise<void> {
        const [decks] = await Promise.all([this.listDecks(), this.readUsb(), this.layouts.ready()]);
        if (this.unmounted) return;
        this.state.plugged = this.countPlugged(decks);
        const firstPlugged = decks.map((d) => d.model).find((m) => isDeckModel(m));
        const model = firstPlugged ?? EDITOR_MODEL_ORDER.find((m) => this.layouts.stored(m)) ?? "mk2";
        this.state.model = model;
        this.state.layout = this.layouts.layoutFor(model);
        this.state.pageIndex = 0;
        this.state.loading = false;
        void this.readLibrary();
    }

    private async wireListeners(): Promise<void> {
        const reread = () => void this.readDevices();
        await this.keep(() => StreamDeckPlugin.addListener("deckConnected", reread));
        await this.keep(() => StreamDeckPlugin.addListener("deckDisconnected", reread));
        await this.keep(() => StreamDeckPlugin.addListener("permissionDenied", reread));
    }

    /** Keeps the handle add gives for removal on unmount, or removes it at once when the page is gone. */
    private async keep(add: () => Promise<PluginListenerHandle>): Promise<void> {
        try {
            const handle = await add();
            if (this.unmounted) void handle.remove().catch(() => {});
            else this.listeners.push(handle);
        } catch {
            // No plugin off Android: the lines keep what the first read gave.
        }
    }

    private async listDecks(): Promise<DeckInfo[]> {
        try {
            return (await StreamDeckPlugin.listDecks()).decks;
        } catch {
            return [];
        }
    }

    private countPlugged(decks: readonly DeckInfo[]): Record<DeckModel, number> {
        const out = noDecks();
        for (const d of decks) if (isDeckModel(d.model)) out[d.model]++;
        return out;
    }

    private async readUsb(): Promise<void> {
        try {
            const { devices } = await StreamDeckPlugin.listAllUsbDevices();
            if (!this.unmounted) this.state.noPermission = devices.some((d) => d.knownStreamDeck && !d.hasPermission);
        } catch {
            if (!this.unmounted) this.state.noPermission = false;
        }
    }

    /** The plugged decks and the USB permission line, read again. */
    private async readDevices(): Promise<void> {
        const [decks] = await Promise.all([this.listDecks(), this.readUsb()]);
        if (!this.unmounted) this.state.plugged = this.countPlugged(decks);
    }

    /** The library the album keys resolve against; a failed read leaves them « unknown ». */
    private async readLibrary(): Promise<void> {
        const lib = this.library;
        if (!lib) return;
        try {
            const [roots, albums] = await Promise.all([lib.listRoots(), lib.listAlbums()]);
            if (!this.unmounted) this.state.library = { roots, albums };
        } catch {
            if (!this.unmounted) this.state.library = null;
        }
    }

    /** Asks Android for the USB permission of the attached decks, then reads the devices again. */
    async askPermission(): Promise<void> {
        if (this.state.asking) return;
        this.state.asking = true;
        this.state.error = "";
        try {
            await StreamDeckPlugin.requestPermission();
        } catch {
            this.state.error = this.t("streamdeck.keys.permission_failed");
        }
        await this.readDevices();
        if (!this.unmounted) this.state.asking = false;
    }

    modelOptions(): Array<{ model: DeckModel; label: string }> {
        const plugged = EDITOR_MODEL_ORDER.filter((m) => this.state.plugged[m] > 0);
        const rest = EDITOR_MODEL_ORDER.filter((m) => this.state.plugged[m] === 0);
        return [
            ...plugged.map((model) => ({ model, label: this.t("streamdeck.keys.model_plugged", { name: DECK_MODEL_NAMES[model] }) })),
            ...rest.map((model) => ({ model, label: DECK_MODEL_NAMES[model] })),
        ];
    }

    chooseModel(value: string): void {
        if (this.state.loading || !isDeckModel(value)) return;
        this.state.model = value;
        this.state.layout = this.layouts.layoutFor(value);
        this.state.pageIndex = 0;
        this.state.status = "";
        this.state.error = "";
    }

    deckLine(): string {
        const model = this.state.model;
        return this.state.plugged[model] > 0
            ? this.t("streamdeck.keys.status_plugged")
            : this.t("streamdeck.keys.status_unplugged", { name: DECK_MODEL_NAMES[model] });
    }

    /** Says the model has no stored layout, or an unreadable one; "" for a stored layout. */
    layoutLine(): string {
        const model = this.state.model;
        if (this.layouts.invalid(model) !== null) return this.t("streamdeck.keys.status_invalid");
        if (!this.layouts.stored(model)) return this.t("streamdeck.keys.status_default");
        return "";
    }

    profiles(): Array<{ id: ProfileId; label: string; hint: string }> {
        return PROFILE_IDS.map((id) => ({ id, label: this.profileName(id), hint: this.profileHint(id) }));
    }

    private profileName(id: ProfileId): string {
        switch (id) {
            case "notes": return this.t("streamdeck.keys.profile.notes");
            case "music": return this.t("streamdeck.keys.profile.music");
            case "mixed": return this.t("streamdeck.keys.profile.mixed");
        }
    }

    private profileHint(id: ProfileId): string {
        switch (id) {
            case "notes": return this.t("streamdeck.keys.profile_hint.notes");
            case "music": return this.t("streamdeck.keys.profile_hint.music");
            case "mixed": return this.t("streamdeck.keys.profile_hint.mixed");
        }
    }

    askProfile(id: ProfileId): void {
        if (this.state.loading) return;
        this.state.pendingProfile = id;
        this.state.sheet = "profile";
    }

    askReset(): void {
        if (this.state.loading) return;
        this.state.sheet = "reset";
    }

    askRemovePage(): void {
        if (this.state.loading || this.pageCount() === 1) return;
        this.state.sheet = "removePage";
    }

    sheetView(): SheetView {
        const name = DECK_MODEL_NAMES[this.state.model];
        switch (this.state.sheet) {
            case "profile": {
                const profile = this.profileName(this.state.pendingProfile ?? "notes");
                return {
                    title: this.t("streamdeck.keys.apply_title", { profile }),
                    text: this.t("streamdeck.keys.apply_text", { name }),
                    groups: [{ title: null, actions: [{ id: "apply", label: this.t("streamdeck.keys.apply"), icon: "", primary: true }] }],
                };
            }
            case "reset":
                return {
                    title: this.t("streamdeck.keys.reset_title", { name }),
                    text: "",
                    groups: [{ title: null, actions: [{ id: "reset", label: this.t("streamdeck.keys.reset_apply"), icon: "🗑️", danger: true }] }],
                };
            default:
                return {
                    title: this.t("streamdeck.keys.page_remove_title", { page: this.state.pageIndex + 1 }),
                    text: this.t("streamdeck.keys.page_remove_text"),
                    groups: [{ title: null, actions: [{ id: "remove", label: this.t("streamdeck.keys.page_remove"), icon: "🗑️", danger: true }] }],
                };
        }
    }

    /** The confirmed action of the open sheet; it runs inside the tap, before the sheet closes. */
    onSheetChoose(id: string): void {
        if (id === "apply") void this.applyProfile();
        else if (id === "reset") void this.reset();
        else if (id === "remove") void this.removePage();
    }

    onSheetClose(): void {
        this.state.sheet = null;
        this.state.pendingProfile = null;
    }

    /**
     * Runs step after the edit before it ends. The model is read when the
     * tap comes: a step whose model is no longer the one shown does
     * nothing.
     */
    private enqueue(step: (model: DeckModel) => Promise<void>): Promise<void> {
        const model = this.state.model;
        const run = async () => {
            if (this.unmounted || this.state.loading || this.state.model !== model) return;
            await step(model);
        };
        this.queue = this.queue.then(run, run);
        return this.queue;
    }

    /**
     * Applies edit to the layout shown, after the edits queued before it:
     * see commit.
     */
    private edit(edit: (layout: DeckLayout) => EditResult, pageAfter?: (layout: DeckLayout) => number): Promise<void> {
        return this.enqueue((model) => this.commit(edit(this.state.layout ?? this.layouts.layoutFor(model)), pageAfter));
    }

    /**
     * Keeps result: a refusal is said in the alert line and changes
     * nothing; an accepted layout is saved, shown, and painted on the
     * plugged decks of its model at page pageAfter (the page shown when
     * absent), clamped to its pages.
     */
    private async commit(result: EditResult, pageAfter?: (layout: DeckLayout) => number): Promise<void> {
        if (!result.ok) {
            this.refused(result);
            return;
        }
        try {
            await this.layouts.save(result.layout);
        } catch (e) {
            if (e instanceof LayoutRefused) this.refused(e.check);
            else {
                this.state.status = "";
                this.state.error = this.t("streamdeck.keys.save_failed");
            }
            return;
        }
        const count = result.layout.pages.length;
        const page = pageAfter ? pageAfter(result.layout) : this.state.pageIndex;
        this.shown(result.layout, Math.min(Math.max(0, page), count - 1));
    }

    private refused(r: Refusal): void {
        this.state.status = "";
        this.state.error = this.errorText(r);
    }

    /** layout becomes the one shown, at page, and the plugged decks of its model show that page. */
    private shown(layout: DeckLayout, page: number): void {
        this.state.layout = layout;
        this.state.pageIndex = page;
        this.state.error = "";
        this.state.status = this.t("streamdeck.keys.saved");
        this.decks?.showPage(layout.model, page);
    }

    /** Applies the profile the sheet confirmed, its album slots taken from the library in its order. */
    applyProfile(): Promise<void> {
        const id = this.state.pendingProfile;
        if (id === null) return Promise.resolve();
        return this.enqueue(async (model) => {
            let albums: MediaAlbum[] = [];
            try {
                albums = (await this.library?.listAlbums()) ?? [];
            } catch {
                // An unreadable library leaves the album slots empty.
            }
            await this.commit(applyProfile(id, model, albums), () => 0);
        });
    }

    /** Erases the model's stored row, readable or not: the model goes back to the Notes profile. */
    reset(): Promise<void> {
        return this.enqueue(async (model) => {
            try {
                await this.layouts.reset(model);
            } catch {
                this.state.status = "";
                this.state.error = this.t("streamdeck.keys.save_failed");
                return;
            }
            this.shown(this.layouts.layoutFor(model), 0);
        });
    }

    pageCount(): number {
        return this.state.layout?.pages.length ?? 1;
    }

    atMaxPages(): boolean {
        return this.pageCount() >= MAX_PAGES;
    }

    pageTabs(): Array<{ index: number; label: string }> {
        const pages = this.state.layout?.pages ?? [];
        return pages.map((page, index) => ({ index, label: page.name ?? this.t("streamdeck.keys.page_tab", { page: index + 1 }) }));
    }

    pageName(): string {
        return this.state.layout?.pages[this.state.pageIndex]?.name ?? "";
    }

    selectPage(i: number): void {
        if (this.state.loading || !this.state.layout || i < 0 || i >= this.state.layout.pages.length) return;
        this.state.pageIndex = i;
        this.decks?.showPage(this.state.model, i);
    }

    addPage(): Promise<void> {
        if (this.state.loading) return Promise.resolve();
        return this.edit(addPage, (l) => l.pages.length - 1);
    }

    movePage(delta: number): Promise<void> {
        if (this.state.loading) return Promise.resolve();
        const from = this.state.pageIndex;
        const to = from + delta;
        if (to < 0 || to >= this.pageCount()) return Promise.resolve();
        return this.edit((l) => movePage(l, from, to), () => to);
    }

    removePage(): Promise<void> {
        if (this.state.loading) return Promise.resolve();
        const p = this.state.pageIndex;
        return this.edit((l) => removePage(l, p), (l) => Math.min(p, l.pages.length - 1));
    }

    renamePage(name: string): Promise<void> {
        if (this.state.loading) return Promise.resolve();
        const p = this.state.pageIndex;
        if (name.trim() === (this.state.layout?.pages[p]?.name ?? "")) return Promise.resolve();
        return this.edit((l) => renamePage(l, p, name));
    }

    gridLabel(): string {
        const grid = DECK_GRIDS[this.state.model];
        return this.t("streamdeck.keys.grid_label", { page: this.state.pageIndex + 1, rows: grid.rows, cols: grid.cols });
    }

    /** The columns of the model's grid, none narrower than 48 px: the grid scrolls rather than shrink them. */
    gridStyle(): string {
        return `grid-template-columns: repeat(${DECK_GRIDS[this.state.model].cols}, minmax(3rem, 1fr))`;
    }

    private keyAt(i: number): DeckKey | null {
        return this.state.layout?.pages[this.state.pageIndex]?.keys[i] ?? null;
    }

    private albumState(ref: DeckAlbumRef): DeckAlbumState {
        const lib = this.state.library;
        if (!lib) return { kind: "unknown" };
        return resolveDeckAlbum(ref, lib.roots, lib.albums, (uri) => Capacitor.convertFileSrc(uri));
    }

    /**
     * The face key i shows on the deck. The note-page keys are drawn as
     * inside a note, since the deck shows them there, and the media keys
     * as with the player at rest.
     */
    faceOf(i: number): KeyFace {
        const layout = this.state.layout;
        const grid = DECK_GRIDS[this.state.model];
        return keyFace(this.keyAt(i), {
            noteActive: true,
            page: this.state.pageIndex,
            pageCount: layout?.pages.length ?? 1,
            pageNames: layout?.pages.map((p) => p.name) ?? [],
            keyPx: grid.keyPx,
            t: this.t,
            player: null,
            album: (ref) => this.albumState(ref),
        });
    }

    /** What key does, as a screen reader says it. */
    actionName(key: DeckKey | null): string {
        if (key === null) return this.t("streamdeck.keys.key_empty");
        switch (key.action) {
            case "note_new": return this.t("streamdeck.keys.action.note_new");
            case "note_add_video": return this.t("streamdeck.keys.action.note_add_video");
            case "note_add_audio": return this.t("streamdeck.keys.action.note_add_audio");
            case "note_add_location": return this.t("streamdeck.keys.action.note_add_location");
            case "open_gallery": return this.t("streamdeck.keys.action.open_gallery");
            case "open_media": return this.t("streamdeck.keys.action.open_media");
            case "media_toggle": return this.t("streamdeck.keys.action.media_toggle");
            case "media_next": return this.t("streamdeck.keys.action.media_next");
            case "media_previous": return this.t("streamdeck.keys.action.media_previous");
            case "media_volume_down": return this.t("streamdeck.keys.action.media_volume_down");
            case "media_volume_up": return this.t("streamdeck.keys.action.media_volume_up");
            case "media_shuffle": return this.t("streamdeck.keys.action.media_shuffle");
            case "media_repeat": return this.t("streamdeck.keys.action.media_repeat");
            case "media_album": return this.t("streamdeck.keys.action_album_named", { name: key.album.name });
            case "page_next": return this.t("streamdeck.keys.action.page_next");
            case "page_previous": return this.t("streamdeck.keys.action.page_previous");
            case "page_go": return this.t("streamdeck.keys.action_page_named", { page: key.page + 1 });
        }
    }

    /** The accessible name of key i: its number, row, column (1-based) and action. */
    keyAria(i: number, face: KeyFace = this.faceOf(i)): string {
        const cols = DECK_GRIDS[this.state.model].cols;
        const name = this.actionName(this.keyAt(i));
        const action = face.missing ? this.t("streamdeck.keys.key_missing", { action: name }) : name;
        return this.t("streamdeck.keys.key_label", { key: i + 1, row: Math.floor(i / cols) + 1, col: (i % cols) + 1, action });
    }

    keyViews(): KeyView[] {
        const keys = this.state.layout?.pages[this.state.pageIndex]?.keys ?? [];
        return keys.map((_, index) => {
            const face = this.faceOf(index);
            return { index, face, aria: this.keyAria(index, face), style: `background: ${face.bg}` };
        });
    }

    /** The reason of a refusal, with its page and key (1-based) when it names them. */
    errorText(check: Refusal): string {
        const reason = this.reasonOf(check.error);
        if (check.page !== undefined && check.key !== undefined) {
            return this.t("streamdeck.keys.error_at", { page: check.page + 1, key: check.key + 1, reason });
        }
        if (check.page !== undefined) return this.t("streamdeck.keys.error_at_page", { page: check.page + 1, reason });
        return reason;
    }

    private reasonOf(error: EditError): string {
        switch (error) {
            case "json": return this.t("streamdeck.keys.error.json");
            case "too_large": return this.t("streamdeck.keys.error.too_large");
            case "shape": return this.t("streamdeck.keys.error.shape");
            case "version": return this.t("streamdeck.keys.error.version");
            case "model": return this.t("streamdeck.keys.error.model");
            case "pages": return this.t("streamdeck.keys.error.pages");
            case "page_name": return this.t("streamdeck.keys.error.page_name");
            case "key_count": return this.t("streamdeck.keys.error.key_count");
            case "action": return this.t("streamdeck.keys.error.action");
            case "album": return this.t("streamdeck.keys.error.album");
            case "page": return this.t("streamdeck.keys.error.page");
            case "icon": return this.t("streamdeck.keys.error.icon");
            case "label": return this.t("streamdeck.keys.error.label");
            case "page_exit": return this.t("streamdeck.keys.error.page_exit");
            case "max_pages": return this.t("streamdeck.keys.error.max_pages");
            case "last_page": return this.t("streamdeck.keys.error.last_page");
            case "no_free_key": return this.t("streamdeck.keys.error.no_free_key");
        }
    }
}

