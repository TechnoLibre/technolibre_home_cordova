import { onPatched, onWillUnmount, useRef, useState, xml } from "@odoo/owl";

import { EnhancedComponent } from "../../js/enhancedComponent";
import { buildViewPath } from "../../utils/debugUtils";
import { HEADING_CHECK, HEADING_ICONS, menuIndex } from "./heading_actions";
import type { HeadingAction, MenuKey } from "./heading_actions";

const MENU_KEYS: ReadonlySet<string> = new Set<MenuKey>(["ArrowDown", "ArrowUp", "Home", "End"]);

/**
 * The page's title, its breadcrumbs and the ⋮ menu.
 *
 * Props: title; breadcrumbs, [{label, url}] shown before the title;
 * actions, the page's HeadingAction list, which the ⋮ menu lists in order
 * above « Debug », always last: an action's icon before its label, a check
 * mark after it for a setting that is on (menuitemcheckbox). « Debug »
 * shows the view's path and route in a dialog that can become a note.
 *
 * The menu follows the menu button pattern: the button has
 * aria-haspopup="menu" and aria-expanded; opening focuses the first item;
 * ArrowDown and ArrowUp move between the items (wrapping), Home and End go
 * to the ends; Escape closes the menu and gives the focus back to the
 * button; a click anywhere outside the menu closes it. A chosen action
 * closes the menu before it runs; a disabled one (aria-disabled) does
 * nothing and leaves the menu open.
 */
export class HeadingComponent extends EnhancedComponent {
	static template = xml`
    <div class="heading-component">
      <div class="heading-component__main">
        <t t-if="props.breadcrumbs and props.breadcrumbs.length">
          <nav class="breadcrumb">
            <t t-foreach="props.breadcrumbs" t-as="crumb" t-key="crumb.url">
              <a href="#"
                 t-att-data-url="crumb.url"
                 t-on-click.stop.prevent="onBreadcrumbClick">
                <t t-esc="crumb.label"/>
              </a>
              <span class="breadcrumb__sep">›</span>
            </t>
            <span class="breadcrumb__current"><t t-esc="props.title"/></span>
          </nav>
        </t>
        <h1 class="page-heading">
          <t t-esc="props.title"/>
        </h1>
      </div>
      <div class="breadcrumb__options-wrap heading-component__options" t-ref="wrap">
        <button
          type="button"
          class="breadcrumb__options-btn"
          t-ref="menuButton"
          t-att-title="t('nav.options')"
          t-att-aria-label="t('aria.options')"
          aria-haspopup="menu"
          t-att-aria-expanded="state.showOptionsMenu ? 'true' : 'false'"
          t-on-click.stop.prevent="toggleOptionsMenu"
        >⋮</button>
        <div
          t-if="state.showOptionsMenu"
          class="breadcrumb__options-menu"
          role="menu"
          t-ref="menu"
          t-att-aria-label="t('aria.options')"
          t-on-keydown="onMenuKey"
        >
          <button
            t-foreach="actions" t-as="action" t-key="action.id"
            type="button"
            class="breadcrumb__options-item"
            t-att-class="{ 'breadcrumb__options-item--disabled': action.disabled }"
            t-att-role="isCheckbox(action) ? 'menuitemcheckbox' : 'menuitem'"
            tabindex="-1"
            t-att-id="'heading-action-' + action.id"
            t-att-aria-disabled="action.disabled ? 'true' : 'false'"
            t-att-aria-checked="isCheckbox(action) ? (action.checked ? 'true' : 'false') : undefined"
            t-on-click.stop.prevent="() => this.onAction(action)"
          ><svg t-if="action.icon" class="breadcrumb__options-icon" viewBox="0 0 24 24" width="20" height="20"
                fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
                aria-hidden="true" focusable="false"><path t-att-d="iconPath(action)"/></svg><span
                class="breadcrumb__options-label" t-esc="action.label"/><svg t-if="action.checked"
                class="breadcrumb__options-check" viewBox="0 0 24 24" width="20" height="20"
                fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"
                aria-hidden="true" focusable="false"><path t-att-d="checkPath"/></svg></button>
          <button
            type="button"
            class="breadcrumb__options-item"
            role="menuitem"
            tabindex="-1"
            t-on-click.stop.prevent="onDebugClick"
          ><t t-esc="t('button.debug')"/></button>
        </div>
      </div>
      <div
        t-if="state.debugDialog.visible"
        class="error-dialog-overlay"
        role="presentation"
        t-on-click.stop.prevent="closeDebugDialog"
      >
        <div class="error-dialog" role="dialog" aria-modal="true" t-on-click.stop="">
          <pre class="debug-dialog__message" t-esc="state.debugDialog.message"/>
          <div class="error-dialog__actions">
            <button type="button" class="error-dialog__btn error-dialog__btn--note" t-on-click.stop.prevent="createDebugNote">📝 <t t-esc="t('button.add_note')"/></button>
            <button type="button" class="error-dialog__btn error-dialog__btn--close" t-on-click.stop.prevent="closeDebugDialog"><t t-esc="t('button.close')"/></button>
          </div>
        </div>
      </div>
    </div>
  `;

	private wrapRef = useRef("wrap");
	private menuRef = useRef("menu");
	private menuButtonRef = useRef("menuButton");
	/** Set when the menu opens: the next patch focuses its first item. */
	private focusFirst = false;
	/** Closes the menu on a click outside it; set while the menu is open. */
	private onOutside = (ev: Event) => {
		const wrap = this.wrapRef.el;
		if (wrap && ev.target instanceof Node && wrap.contains(ev.target)) return;
		this.closeMenu(false);
	};

	setup() {
		this.state = useState({
			showOptionsMenu: false,
			debugDialog: { visible: false, message: "" },
		});
		// The menu exists once Owl has patched: its first item takes the focus then
		onPatched(() => {
			if (!this.focusFirst) return;
			this.focusFirst = false;
			this.focusItem(0);
		});
		onWillUnmount(() => document.removeEventListener("click", this.onOutside, true));
	}

	readonly checkPath = HEADING_CHECK;

	/** Whether action is an on/off setting, shown as a menuitemcheckbox. */
	isCheckbox(action: HeadingAction): boolean {
		return typeof action.checked === "boolean";
	}

	/** The `d` of action's icon, "" for a name HEADING_ICONS does not know. */
	iconPath(action: HeadingAction): string {
		return action.icon ? HEADING_ICONS[action.icon] ?? "" : "";
	}

	/** The page's actions, [] when it gives none. */
	get actions(): HeadingAction[] {
		const given = this.props.actions as HeadingAction[] | undefined;
		return Array.isArray(given) ? given : [];
	}

	toggleOptionsMenu() {
		if (this.state.showOptionsMenu) {
			this.closeMenu(false);
			return;
		}
		this.state.showOptionsMenu = true;
		this.focusFirst = true;
		document.addEventListener("click", this.onOutside, true);
	}

	/** Closes the menu; refocus gives the focus back to the ⋮ button. */
	private closeMenu(refocus: boolean): void {
		document.removeEventListener("click", this.onOutside, true);
		this.state.showOptionsMenu = false;
		if (refocus) (this.menuButtonRef.el as HTMLElement | null)?.focus();
	}

	private menuItems(): HTMLElement[] {
		const menu = this.menuRef.el as HTMLElement | null;
		return menu
			? Array.from(menu.querySelectorAll<HTMLElement>("[role='menuitem'], [role='menuitemcheckbox']"))
			: [];
	}

	private focusItem(index: number): void {
		this.menuItems()[index]?.focus();
	}

	onMenuKey(ev: KeyboardEvent): void {
		if (ev.key === "Escape") {
			ev.preventDefault();
			ev.stopPropagation();
			this.closeMenu(true);
			return;
		}
		if (ev.key === "Tab") {
			this.closeMenu(false);
			return;
		}
		if (!MENU_KEYS.has(ev.key)) return;
		ev.preventDefault();
		const items = this.menuItems();
		const current = items.indexOf(document.activeElement as HTMLElement);
		this.focusItem(menuIndex(current, ev.key as MenuKey, items.length));
	}

	onAction(action: HeadingAction): void {
		if (action.disabled) return;
		this.closeMenu(false);
		action.onSelect();
	}

	onDebugClick() {
		this.closeMenu(false);
		const crumbs = (this.props.breadcrumbs as Array<{ label: string }> | undefined) ?? [];
		const title = this.props.title as string;
		const viewPath = buildViewPath(crumbs, title);
		this.state.debugDialog = {
			visible: true,
			message: [
				`Vue       : ${viewPath}`,
				`Route     : ${window.location.pathname}`,
			].join("\n"),
		};
	}

	closeDebugDialog() {
		this.state.debugDialog.visible = false;
	}

	async createDebugNote() {
		const message = this.state.debugDialog.message;
		this.state.debugDialog.visible = false;
		const note = this.noteService.getNewNote(this.noteService.getNewId());
		note.title = "Debug";
		const entry = this.noteService.entry.getNewTextEntry();
		(entry.params as { text: string }).text = message;
		note.entries = [entry];
		await this.noteService.crud.add(note);
		this.navigate(`/note/${encodeURIComponent(note.id)}`);
	}

	onBreadcrumbClick(event: MouseEvent) {
		const url = (event.currentTarget as HTMLElement).dataset.url;
		if (url) this.navigate(url);
	}

}
