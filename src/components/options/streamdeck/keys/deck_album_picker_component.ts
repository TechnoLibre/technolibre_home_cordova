import { onMounted, onWillStart, onWillUnmount, useRef, useState, xml } from "@odoo/owl";
import { Capacitor } from "@capacitor/core";

import { EnhancedComponent } from "../../../../js/enhancedComponent";
import { BackEntry } from "../../../chat/chatBackEntry";
import { SheetFocus } from "../../../chat/chatSheetFocus";
import { albumMatches } from "../../../../services/media/mediaIndex";
import type { MediaAlbum, MediaLibraryStore } from "../../../../services/media/mediaLibraryStore";
import type { DeckAlbumRef } from "../../../../services/streamdeck/deckLayout";
import { albumRefOf } from "../../../../services/streamdeck/deckProfiles";

/** What the picker reads of the media library. */
type PickerLibrary = Pick<MediaLibraryStore, "listRoots" | "listAlbums">;

/** An album as the picker lists it. */
interface PickerRow {
    album: MediaAlbum;
    rootName: string;
    /** The cover as the WebView loads it, null when the album has none. */
    coverSrc: string | null;
    /** The reference a key stores, null when a key cannot hold it. */
    ref: DeckAlbumRef | null;
}

/** Gives each picker ids of its own, for aria-labelledby. */
let nextPickerId = 0;

/**
 * The album picker of the Stream Deck key editor: a bottom sheet drawn
 * like ActionSheetComponent (same shade, panel and rows), with a search
 * field, then one row per album of the library's roots, in the order
 * listAlbums gives (name, then relative path): its cover or 💿, its name,
 * its root's name.
 *
 * The roots and albums are read once, before the first render; a failed
 * read lists nothing. The search filters the rows on each input with
 * albumMatches, as the albums page does. An album whose reference
 * albumRefOf refuses (the media tag rules, or a tag text over 512 bytes)
 * stays listed, disabled, with the reason under its name, so the person
 * sees why it cannot be chosen.
 *
 * A choice travels inside the tap: the first enabled row tapped calls
 * onChoose with its album's reference, a second tap chooses nothing more.
 * The sheet then closes over its own history entry (BackEntry
 * "deckAlbumPicker"): Android's back, Escape, « Annuler » and a tap on the
 * shade (when the press started there) all end in onClose, called once
 * from the popstate. The focus moves to the panel and comes back on close.
 */
export class DeckAlbumPickerComponent extends EnhancedComponent {
    static props = {
        title: String,
        /** (ref: DeckAlbumRef) => void */
        onChoose: Function,
        onClose: Function,
    };

    static template = xml`
    <div class="chat-sheet chat-sheet--fixed action-sheet deck-album-picker" t-on-pointerdown.self="onShadeDown" t-on-click.self="onShade">
      <div class="chat-sheet__panel action-sheet__panel" role="dialog" aria-modal="true" tabindex="-1" t-ref="panel"
           t-att-aria-labelledby="ids.title">
        <h2 t-att-id="ids.title" class="action-sheet__title" t-esc="props.title"/>
        <input type="search" class="deck-album-picker__search" t-att-value="state.term"
               t-att-placeholder="t('streamdeck.keys.album_search')" t-att-aria-label="t('streamdeck.keys.album_search')"
               t-on-input="onInput"/>
        <div class="action-sheet__menu deck-album-picker__list" role="menu" t-att-aria-labelledby="ids.title">
          <button t-foreach="shown" t-as="row" t-key="row.album.id" type="button" role="menuitem"
                  class="action-sheet__item deck-album-picker__row"
                  t-att-class="{ 'action-sheet__item--disabled': !row.ref }"
                  t-att-data-album-id="row.album.id"
                  t-att-aria-disabled="row.ref ? undefined : 'true'"
                  t-on-click="() => this.choose(row)">
            <img t-if="row.coverSrc" class="deck-album-picker__cover" t-att-src="row.coverSrc" alt=""/>
            <span t-else="" class="deck-album-picker__icon" aria-hidden="true">💿</span>
            <span class="action-sheet__body">
              <span class="action-sheet__label" t-esc="row.album.name"/>
              <span class="action-sheet__hint" t-esc="row.rootName"/>
              <span t-if="!row.ref" class="action-sheet__hint" t-esc="t('streamdeck.keys.album_too_long')"/>
            </span>
          </button>
        </div>
        <p t-if="!shown.length" class="deck-album-picker__none" t-esc="t('streamdeck.keys.album_none')"/>
        <button type="button" class="action-sheet__cancel" t-on-click="() => this.close()" t-esc="t('button.cancel')"/>
      </div>
    </div>`;

    declare state: { term: string };
    private rows: PickerRow[] = [];
    private panel = useRef("panel");
    private entry!: BackEntry;
    private focus = new SheetFocus();
    readonly ids = { title: "" };
    /** The press on the shade started there (not a tap that began on the panel). */
    shadeDown = false;
    /** An album was chosen: the sheet is closing. */
    private chosen = false;
    private onKey = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") this.close();
    };

    setup() {
        this.state = useState({ term: "" });
        this.ids.title = `deck-album-picker-${++nextPickerId}-title`;
        this.entry = new BackEntry("deckAlbumPicker", () => this.props.onClose());
        onWillStart(async () => {
            this.rows = await this.readRows();
        });
        onMounted(() => {
            this.entry.open();
            document.addEventListener("keydown", this.onKey);
            this.focus.take(this.panel.el);
        });
        onWillUnmount(() => {
            document.removeEventListener("keydown", this.onKey);
            this.entry.dispose();
            this.focus.give(this.panel.el);
        });
    }

    /** The albums of the listed roots, in the library's order; [] when the library cannot be read. */
    private async readRows(): Promise<PickerRow[]> {
        const lib: PickerLibrary | undefined = this.env.mediaLibraryStore;
        if (!lib) return [];
        try {
            const [roots, albums] = await Promise.all([lib.listRoots(), lib.listAlbums()]);
            const rootNames = new Map(roots.map((r) => [r.id, r.name]));
            return albums.flatMap((album) => {
                const rootName = rootNames.get(album.rootId);
                if (rootName === undefined) return [];
                return [{
                    album,
                    rootName,
                    coverSrc: album.coverUri ? Capacitor.convertFileSrc(album.coverUri) : null,
                    ref: albumRefOf(album),
                }];
            });
        } catch (e) {
            console.warn("[streamdeck] albums not read for the key picker:", e instanceof Error ? e.name : typeof e);
            return [];
        }
    }

    /** The rows whose album matches the search. */
    get shown(): PickerRow[] {
        const term = this.state.term;
        return term.trim() === "" ? this.rows : this.rows.filter((r) => albumMatches(r.album, term));
    }

    onInput(ev: Event): void {
        if (ev.target instanceof HTMLInputElement) this.state.term = ev.target.value;
    }

    /** The first enabled choice only: onChoose runs inside the tap, then the sheet goes back over its entry. */
    choose(row: PickerRow): void {
        if (this.chosen || row.ref === null) return;
        this.chosen = true;
        this.props.onChoose({ ...row.ref });
        this.close();
    }

    onShadeDown(): void {
        this.shadeDown = true;
    }

    onShade(): void {
        if (this.shadeDown) this.close();
        this.shadeDown = false;
    }

    close(): void {
        this.entry.close();
    }
}
