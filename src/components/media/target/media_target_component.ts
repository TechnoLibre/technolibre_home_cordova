import { onMounted, onWillUnmount, useState, xml } from "@odoo/owl";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { getCurrentLocale, t } from "../../../i18n";
import { formatBytes } from "../../../utils/formatBytes";
import { validFolderName } from "../../../services/media/mediaImportService";
import type { TargetChoice, TargetRoot } from "../../../services/media/mediaImportService";
import type { MediaRoot } from "../../../services/media/mediaLibraryStore";

/** The select's value for « Nouvel album »; an album id is 24 hex, so it never collides. */
const NEW = "new";

export interface MediaTargetProps {
    roots: TargetRoot[];
    value: TargetChoice | null;
    onChange: (c: TargetChoice | null) => void;
    lockedAlbumId?: string;
}

interface TargetOption {
    value: string;
    label: string;
    /** The DOM id of the option, "" for none. */
    id: string;
}

interface TargetState {
    /** The chosen root's index in props.roots, -1 for none. */
    rootIndex: number;
    /** The chosen album's id, NEW, or "" for none. */
    selection: string;
    newName: string;
    /** The root whose free space `free` holds, null while none was read. */
    freeFor: string | null;
    free: number | null;
}

/** An album's label: « The folder itself » for the root's own, else its path with « › » between folders. */
function albumLabel(relPath: string): string {
    return relPath === "" ? t("media.target.root_album") : relPath.split("/").join(" › ");
}

/** Logs a failure by its kind only: a message can carry a URI. */
function warn(what: string, e: unknown): void {
    console.warn(`[media] ${what} failed:`, e instanceof Error ? e.name : typeof e);
}

/**
 * The choice of where an import goes: a radio per writable root
 * (`media-target-root-<n>`), then a select of the chosen root's albums
 * (`media-target-album`): its albums in the order of props.roots (the
 * root's own, relPath "", sorts first and reads « Le dossier lui-même »),
 * then « Nouvel album » (`media-target-new`), which shows the name field
 * (`media-target-new-name`). A select holds any number of albums in one
 * 48 px control, where a radio per album would make a library of hundreds
 * of albums a page of its own.
 *
 * onChange receives the album chosen, a new album once its name passes
 * validFolderName (the rule the native side applies, so a refused name is
 * said under the field before any copy starts), or null while the choice
 * is incomplete. With a single root, that root is chosen at mount; a root
 * without albums offers « Nouvel album » at once.
 *
 * The line `media-target-free` gives the chosen root's free space, read
 * through the import service each time the root changes; an answer for a
 * root no longer chosen is dropped. With lockedAlbumId (an album's own
 * « Copie interne »), that album is chosen and every control is
 * disabled. The initial choice is read from props.value at mount.
 */
export class MediaTargetComponent extends EnhancedComponent {
    static props = ["roots", "value", "onChange", "lockedAlbumId?"];

    static template = xml`
      <fieldset class="media-target" id="media-target">
        <legend class="media-target__title" t-esc="t('media.target.title')"/>
        <div class="media-target__roots">
          <label t-foreach="props.roots" t-as="r" t-key="r.root.id" class="media-target__root">
            <input type="radio" name="media-target-root" class="media-target__radio"
                   t-att-id="'media-target-root-' + r_index"
                   t-att-checked="state.rootIndex === r_index" t-att-disabled="locked"
                   t-on-change="() => this.onRoot(r_index)"/>
            <span class="media-target__root-name" t-esc="r.root.name"/>
          </label>
        </div>
        <t t-if="state.rootIndex >= 0">
          <select id="media-target-album" class="media-target__select"
                  t-att-aria-label="t('media.target.title')" t-att-disabled="locked"
                  t-on-change="onAlbum">
            <option value="" disabled="" t-att-selected="state.selection === ''">—</option>
            <option t-foreach="options" t-as="o" t-key="o.value" t-att-value="o.value"
                    t-att-id="o.id || false" t-att-selected="state.selection === o.value" t-esc="o.label"/>
          </select>
          <t t-if="state.selection === NEW">
            <label for="media-target-new-name" class="media-target__label" t-esc="t('media.target.new_name')"/>
            <input id="media-target-new-name" type="text" class="media-target__name" autocomplete="off"
                   t-att-value="state.newName" t-att-aria-invalid="nameRefused ? 'true' : 'false'"
                   t-att-aria-describedby="nameRefused ? 'media-target-new-invalid' : false"
                   t-on-input="onName"/>
            <p t-if="nameRefused" id="media-target-new-invalid" class="media-target__invalid" role="alert"
               t-esc="t('media.target.new_invalid')"/>
          </t>
          <p id="media-target-free" class="media-target__free" t-esc="freeText"/>
        </t>
      </fieldset>
    `;

    declare state: TargetState;
    readonly NEW = NEW;
    private mounted = false;

    get root(): TargetRoot | null {
        return this.props.roots[this.state.rootIndex] ?? null;
    }

    get locked(): boolean {
        return this.props.lockedAlbumId !== undefined;
    }

    get options(): TargetOption[] {
        const root = this.root;
        if (!root) return [];
        const albums: TargetOption[] = root.albums.map((a) => ({ value: a.id, label: albumLabel(a.relPath), id: "" }));
        if (this.locked) return albums.filter((o) => o.value === this.props.lockedAlbumId);
        return [...albums, { value: NEW, label: t("media.target.new"), id: "media-target-new" }];
    }

    /** True once a typed name is not empty and the native side would refuse it. */
    get nameRefused(): boolean {
        return this.state.newName.trim() !== "" && validFolderName(this.state.newName) === null;
    }

    get freeText(): string {
        const root = this.root;
        if (!root || this.state.freeFor !== root.root.id) return "";
        if (this.state.free === null) return t("media.target.free_unknown");
        return t("media.target.free", { size: formatBytes(this.state.free, getCurrentLocale()) });
    }

    setup() {
        const props = this.props as MediaTargetProps;
        const value = props.value;
        let rootIndex = value ? props.roots.findIndex((r) => r.root.id === value.root.id) : -1;
        if (rootIndex < 0 && props.roots.length === 1) rootIndex = 0;
        let selection = "";
        let newName = "";
        if (value && rootIndex >= 0) {
            selection = value.kind === "album" ? value.album.id : NEW;
            newName = value.kind === "new" ? value.name : "";
        } else if (rootIndex >= 0 && props.roots[rootIndex].albums.length === 0) {
            selection = NEW;
        }
        this.state = useState<TargetState>({ rootIndex, selection, newName, freeFor: null, free: null });
        onMounted(() => {
            this.mounted = true;
            const root = this.root;
            if (root) void this.readFree(root.root);
        });
        onWillUnmount(() => {
            this.mounted = false;
        });
    }

    private async readFree(root: MediaRoot): Promise<void> {
        let bytes: number | null = null;
        try {
            bytes = await this.mediaImport.freeSpace(root);
        } catch (e) {
            warn("free space", e);
        }
        if (!this.mounted || this.root?.root.id !== root.id) return;
        this.state.freeFor = root.id;
        this.state.free = bytes;
    }

    onRoot(index: number): void {
        if (this.locked || index === this.state.rootIndex) return;
        this.state.rootIndex = index;
        const root = this.root;
        this.state.selection = root && root.albums.length === 0 ? NEW : "";
        this.state.freeFor = null;
        this.emit();
        if (root) void this.readFree(root.root);
    }

    onAlbum(ev: Event): void {
        if (this.locked || !(ev.target instanceof HTMLSelectElement)) return;
        this.state.selection = ev.target.value;
        this.emit();
    }

    onName(ev: Event): void {
        if (!(ev.target instanceof HTMLInputElement)) return;
        this.state.newName = ev.target.value;
        this.emit();
    }

    private emit(): void {
        const root = this.root;
        const onChange = (this.props as MediaTargetProps).onChange;
        if (!root || this.state.selection === "") {
            onChange(null);
        } else if (this.state.selection === NEW) {
            const name = validFolderName(this.state.newName);
            onChange(name === null ? null : { kind: "new", root: root.root, name });
        } else {
            const album = root.albums.find((a) => a.id === this.state.selection);
            onChange(album ? { kind: "album", root: root.root, album } : null);
        }
    }
}
