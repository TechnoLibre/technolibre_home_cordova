import { Component, useState, xml } from "@odoo/owl";

import { t } from "../../../i18n";
import type { RecipientRight, ShareScope, Sharing, SyncMode } from "../../../services/media/odoo/mediaOdooApi";

export interface MediaShareSheetProps {
    sharing: Sharing;
    mode: "create" | "change" | "same";
    searchUsers: (term: string) => Promise<Array<{ id: number; name: string }>>;
    /** Users the server refused (bad_request on share_user_ids), marked in the list. */
    refusedIds: number[];
    onConfirm: (s: Sharing) => void;
    onCancel: () => void;
}

interface SheetState {
    scope: ShareScope;
    right: RecipientRight;
    mode: SyncMode;
    userIds: number[];
    names: Record<number, string>;
    term: string;
    found: Array<{ id: number; name: string }>;
}

const SCOPES: ShareScope[] = ["devices", "users", "company"];
const RIGHTS: RecipientRight[] = ["read", "add"];
const MODES: SyncMode[] = ["on_demand", "followed"];

/**
 * The sharing of an album, chosen when it is sent (mode create), changed
 * (mode change), or shown and confirmed before sending into an album of
 * the same name already shared beyond my devices (mode same): who
 * receives it (my devices, chosen users, the whole company), what they may
 * do (offered outside my devices only), and how phones keep it (on
 * demand, or followed: stored and shown, followed automatically in a later
 * version). Chosen users need at least one user, searched among the
 * server's internal users; a user the server refused is marked. Every
 * control has a label and a 48 px target.
 */
export class MediaShareSheetComponent extends Component<MediaShareSheetProps> {
    static template = xml`
      <div class="media-share" role="dialog" aria-modal="true" aria-labelledby="media-share-title">
        <h2 id="media-share-title" class="media-share__title" t-esc="t('media.odoo.share.title_' + props.mode)"/>
        <p t-if="props.mode === 'same'" id="media-share-same-note" class="media-share__note" t-esc="t('media.odoo.share.same_note')"/>

        <fieldset class="media-share__group">
          <legend t-esc="t('media.odoo.share.scope')"/>
          <label t-foreach="scopes" t-as="s" t-key="s" class="media-share__choice" t-att-for="'media-share-scope-' + s">
            <input type="radio" name="media-share-scope" t-att-id="'media-share-scope-' + s" t-att-value="s"
                   t-att-checked="state.scope === s" t-on-change="() => this.setScope(s)"/>
            <span t-esc="t('media.odoo.share.scope_' + s)"/>
          </label>
        </fieldset>

        <div t-if="state.scope === 'users'" class="media-share__users">
          <label for="media-share-user-search" class="media-share__label" t-esc="t('media.odoo.share.search')"/>
          <input id="media-share-user-search" class="media-share__search" type="search" t-att-value="state.term"
                 t-on-input="onSearch"/>
          <ul class="media-share__found">
            <li t-foreach="state.found" t-as="u" t-key="u.id">
              <button type="button" class="media-share__btn" t-att-id="'media-share-user-add-' + u.id"
                      t-att-disabled="state.userIds.includes(u.id)"
                      t-on-click="() => this.addUser(u)" t-esc="t('media.odoo.share.add_user', { name: u.name })"/>
            </li>
          </ul>
          <p t-if="!state.userIds.length" class="media-share__note" t-esc="t('media.odoo.share.need_user')"/>
          <ul class="media-share__chosen">
            <li t-foreach="state.userIds" t-as="id" t-key="id" t-att-id="'media-share-user-' + id"
                t-att-class="{ 'media-share__user': true, 'media-share__user--refused': props.refusedIds.includes(id) }">
              <span t-esc="nameOf(id)"/>
              <span t-if="props.refusedIds.includes(id)" class="media-share__refused" t-esc="' — ' + t('media.odoo.share.refused')"/>
              <button type="button" class="media-share__btn" t-att-id="'media-share-user-remove-' + id"
                      t-att-aria-label="t('media.odoo.share.remove_user', { name: nameOf(id) })"
                      t-on-click="() => this.removeUser(id)" t-esc="'✕'"/>
            </li>
          </ul>
        </div>

        <fieldset t-if="state.scope !== 'devices'" class="media-share__group">
          <legend t-esc="t('media.odoo.share.right')"/>
          <label t-foreach="rights" t-as="r" t-key="r" class="media-share__choice" t-att-for="'media-share-right-' + r">
            <input type="radio" name="media-share-right" t-att-id="'media-share-right-' + r" t-att-value="r"
                   t-att-checked="state.right === r" t-on-change="() => this.setRight(r)"/>
            <span t-esc="t('media.odoo.share.right_' + r)"/>
          </label>
        </fieldset>

        <fieldset class="media-share__group">
          <legend t-esc="t('media.odoo.share.mode')"/>
          <label t-foreach="modes" t-as="m" t-key="m" class="media-share__choice" t-att-for="'media-share-mode-' + m">
            <input type="radio" name="media-share-mode" t-att-id="'media-share-mode-' + m" t-att-value="m"
                   t-att-checked="state.mode === m" t-on-change="() => this.setMode(m)"/>
            <span t-esc="t('media.odoo.share.mode_' + m)"/>
          </label>
          <p t-if="state.mode === 'followed'" class="media-share__note" t-esc="t('media.odoo.share.followed_later')"/>
        </fieldset>

        <div class="media-share__actions">
          <button type="button" id="media-share-cancel" class="media-share__btn" t-on-click="() => this.props.onCancel()"
                  t-esc="t('media.odoo.share.cancel')"/>
          <button type="button" id="media-share-confirm" class="media-share__btn media-share__btn--primary"
                  t-att-disabled="!canConfirm" t-on-click="onConfirm"
                  t-esc="t('media.odoo.share.confirm_' + props.mode)"/>
        </div>
      </div>
    `;

    readonly t = t;
    readonly scopes = SCOPES;
    readonly rights = RIGHTS;
    readonly modes = MODES;
    declare state: SheetState;
    private searchSeq = 0;

    setup() {
        const s = this.props.sharing;
        this.state = useState<SheetState>({
            scope: s.scope, right: s.right, mode: s.mode, userIds: [...s.userIds], names: {}, term: "", found: [],
        });
    }

    get canConfirm(): boolean {
        return this.state.scope !== "users" || this.state.userIds.length > 0;
    }

    nameOf(id: number): string {
        return this.state.names[id] ?? t("media.odoo.share.user_id", { id });
    }

    setScope(s: ShareScope): void {
        this.state.scope = s;
    }

    setRight(r: RecipientRight): void {
        this.state.right = r;
    }

    setMode(m: SyncMode): void {
        this.state.mode = m;
    }

    async onSearch(ev: Event): Promise<void> {
        const term = (ev.target as HTMLInputElement).value;
        this.state.term = term;
        const seq = ++this.searchSeq;
        if (!term.trim()) {
            this.state.found = [];
            return;
        }
        try {
            const found = await this.props.searchUsers(term.trim());
            if (seq === this.searchSeq) this.state.found = found;
        } catch {
            if (seq === this.searchSeq) this.state.found = [];
        }
    }

    addUser(u: { id: number; name: string }): void {
        this.state.names[u.id] = u.name;
        if (!this.state.userIds.includes(u.id)) this.state.userIds.push(u.id);
    }

    removeUser(id: number): void {
        this.state.userIds = this.state.userIds.filter((x) => x !== id);
    }

    onConfirm(): void {
        if (!this.canConfirm) return;
        const { scope, right, mode, userIds } = this.state;
        this.props.onConfirm({
            scope,
            userIds: scope === "users" ? [...userIds] : [],
            right: scope === "devices" ? "read" : right,
            mode,
        });
    }
}
