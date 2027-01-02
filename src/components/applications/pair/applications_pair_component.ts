import { onMounted, onPatched, onWillUnmount, useRef, useState, xml } from "@odoo/owl";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import type { Application } from "../../../models/application";
import { t } from "../../../i18n";
import {
	openQrScanSettings,
	QrScanPermissionError,
	QrScanUnavailableError,
	scanQrCode,
} from "../../../plugins/qrScanPlugin";
import { getDeviceFacts } from "../../../services/pairing/deviceFacts";
import { pairingErrorText } from "../../../services/pairing/pairingService";
import {
	cleartextConsented,
	ServerIdentity,
	serverIdentity,
} from "../../../services/pairing/serverIdentity";
import { isHttpAllowed } from "../../../services/odoo/httpPolicy";
import { defaultOfferDeps, offerPwnedCheck } from "../../../services/security/pwnedOffer";

import { HeadingComponent } from "../../heading/heading_component";
import { PasswordFieldComponent } from "../../password_field/password_field_component";
import { BackEntry } from "../../chat/chatBackEntry";

/**
 * `scanning` (or `choices`, see SCAN_OPENED, or `paste`, see PASTE_ENTRY)
 * and `login` are entered from the route; the others follow a scan, a
 * cancel or a choice.
 */
type PairStep = "scanning" | "choices" | "paste" | "claiming" | "chat_password" | "login";

/**
 * Mark of the history entry whose scan screen has already opened the
 * camera: a Back that lands on it again shows the choices instead of
 * opening the camera a second time.
 */
const SCAN_OPENED = "pairScanOpened";

/**
 * Mark of the history entry the paste step pushes, so Back returns to the
 * choices. The entry outlives a page left through the navbar: a Back that
 * lands on it again reopens the paste step over it (BackEntry.resume).
 */
const PASTE_ENTRY = "pairPaste";

/**
 * The text of a failed scan: a refused camera asks to scan again and allow
 * it, or, when Android no longer asks, to allow it in the app settings; a
 * scanner that cannot run offers the pasted link; anything else reads as a
 * pairing failure.
 */
export function scanErrorText(e: unknown): string {
	if (e instanceof QrScanPermissionError) {
		return t(e.blocked ? "pairing.scan.camera_blocked" : "pairing.scan.camera_denied");
	}
	if (e instanceof QrScanUnavailableError) return t("pairing.scan.unavailable");
	return pairingErrorText(e);
}

const LONG_ROUTE = "/applications/pair/:mode/:url/:username";
const SHORT_ROUTE = "/applications/pair/:mode";

/**
 * Pairs the phone with an Odoo server, by QR code (`/applications/pair/scan`)
 * or by login (`/applications/pair/login`, whose long form pre-fills the URL
 * and the username). The QR route opens the scanner as soon as it mounts
 * (`scanning`). A cancelled scan, a refused or missing camera, and a read
 * that the pairing refuses (an invalid QR, an unreachable server) all end on
 * `choices`: the reason, the settings button when Android no longer asks for
 * the camera, then paste a pairing link (`paste`), scan again, or go back to
 * the previous page, as Android's Back does there. Back from `paste`
 * returns to `choices` (a history entry of its own, BackEntry), with the
 * reason and the settings button they showed; a failed pasted link stays
 * on `paste` with its error. The focus moves to the
 * reason on `choices` and to the field on `paste`, where TalkBack reads it.
 * After a scan, the record holds a key but no password:
 * the `chat_password` step offers to store one, checked by Odoo first, or to
 * skip. That step names the server the QR pointed to (parsed host, database,
 * login) before anything is typed. An http:// server refused by the app-wide
 * option (httpPolicy) gets nothing, and the step says so; one it allows gets
 * a password only once the user ticks the cleartext box for that very host,
 * on this step and on the login step alike. Every secret field is emptied when its step is
 * left, and the claimed record is dropped when the screen is. Both password
 * fields are PasswordFieldComponent: masked when their step shows, their
 * eye shows the typed password, and a submit masks it again.
 */
export class ApplicationsPairComponent extends EnhancedComponent {
	static template = xml`
    <div id="applications-pair-component">
      <HeadingComponent title="state.mode === 'login' ? t('pairing.login.title') : t('pairing.scan.title')" />

      <t t-if="state.step === 'scanning'">
        <div id="app-pair__form">
          <p class="app-pair__hint" t-esc="t('pairing.scan.hint')"/>
          <p id="app-pair__scanning" class="app-pair__status" role="status" t-esc="t('pairing.scan.opening')"/>
        </div>
      </t>

      <t t-elif="state.step === 'choices'">
        <div id="app-pair__form">
          <div id="app-pair__choices" role="group" aria-labelledby="app-pair__choices-message">
            <p id="app-pair__choices-message" tabindex="-1" t-ref="choicesMessage"
               t-att-class="state.error ? 'app-pair__error' : 'app-pair__status'"
               t-att-role="state.error ? 'alert' : undefined"
               t-esc="state.error or t('pairing.scan.stopped')"/>
            <div t-if="state.cameraBlocked" class="app-pair__form-group">
              <button type="button" id="app-pair__camera-settings" class="app-pair__choice" t-on-click="onCameraSettingsClick">
                <t t-esc="t('pairing.scan.open_settings')"/>
              </button>
            </div>
            <div class="app-pair__form-group app-pair__choice-list">
              <button type="button" id="app-pair__choice-paste" class="app-pair__choice" t-on-click="onChoosePaste">
                <t t-esc="t('pairing.choice.paste')"/>
              </button>
              <button type="button" id="app-pair__choice-rescan" class="app-pair__choice" t-on-click="startScan">
                <t t-esc="t('pairing.choice.rescan')"/>
              </button>
              <button type="button" id="app-pair__choice-back" class="app-pair__choice" t-on-click="onChoiceBack">
                <t t-esc="t('pairing.choice.back')"/>
              </button>
            </div>
            <p class="app-pair__hint" t-esc="t('pairing.scan.hint')"/>
          </div>
        </div>
      </t>

      <t t-elif="state.step === 'paste'">
        <form id="app-pair__form" t-on-submit.prevent="onPasteSubmit">
          <div class="app-pair__form-group">
            <label for="app-pair__paste"><t t-esc="t('pairing.scan.paste_label')"/></label>
            <input type="text" id="app-pair__paste" autocomplete="off" autocapitalize="off" t-ref="pasteInput"
                   t-model="state.pasted"/>
          </div>
          <p t-if="state.error" class="app-pair__error" role="alert" t-esc="state.error"/>
          <div class="app-pair__form-group app-pair__form-actions">
            <input type="submit" id="app-pair__submit" t-att-value="t('pairing.scan.paste_submit')"
                   t-att-disabled="state.busy || !state.pasted.trim()"/>
            <button type="button" id="app-pair__cancel" t-att-disabled="state.busy" t-on-click="onPasteBack">
              <t t-esc="t('pairing.choice.back')"/>
            </button>
          </div>
        </form>
      </t>

      <t t-elif="state.step === 'claiming'">
        <div id="app-pair__form">
          <p class="app-pair__status" role="status" t-esc="t('pairing.scan.claiming')"/>
        </div>
      </t>

      <t t-elif="state.step === 'chat_password'">
        <form id="app-pair__form" t-on-submit.prevent="onChatPasswordSave">
          <h2 class="app-pair__subtitle" t-esc="t('pairing.chat_password.title')"/>
          <div t-if="state.server" class="app-pair__server">
            <p class="app-pair__server-check" t-esc="t('pairing.server.check')"/>
            <p class="app-pair__host" t-esc="state.server.host"/>
            <p class="app-pair__account"
               t-esc="t('pairing.server.account', { database: state.server.database, login: state.server.login })"/>
          </div>
          <p class="app-pair__hint" t-esc="t('pairing.chat_password.explain')"/>
          <t t-set="server" t-value="state.server"/>
          <t t-if="server and server.cleartext">
            <p t-if="httpBlocked()" class="app-pair__cleartext" role="alert" t-esc="t('pairing.cleartext.blocked')"/>
            <t t-else="">
              <p class="app-pair__cleartext" role="alert" t-esc="t('pairing.cleartext.warning')"/>
              <label class="app-pair__confirm">
                <input type="checkbox" class="app-pair__confirm-input"
                       t-att-checked="state.cleartextHost === server.host"
                       t-on-change="onCleartextChange"/>
                <span t-esc="t('pairing.cleartext.confirm', { host: server.host })"/>
              </label>
            </t>
          </t>
          <div class="app-pair__form-group">
            <label for="app-pair__chat_password"><t t-esc="t('label.password')"/></label>
            <PasswordFieldComponent id="'app-pair__chat_password'" placeholder="t('placeholder.password')"
                                    value="state.password" disabled="state.busy"
                                    onInput.bind="onChatPasswordInput"/>
            <p class="app-pair__warning" t-esc="t('pairing.password_warning')"/>
          </div>
          <p t-if="state.busy" class="app-pair__status" role="status" t-esc="t('pairing.chat_password.checking')"/>
          <p t-if="state.error" class="app-pair__error" role="alert" t-esc="state.error"/>
          <div class="app-pair__form-group app-pair__form-actions">
            <input type="submit" id="app-pair__submit" t-att-value="t('pairing.chat_password.save')"
                   t-att-disabled="state.busy || !state.password || !sendAllowed()"/>
            <button type="button" id="app-pair__cancel" t-att-disabled="state.busy" t-on-click="onChatPasswordSkip">
              <t t-esc="t('pairing.chat_password.skip')"/>
            </button>
          </div>
        </form>
      </t>

      <t t-elif="state.step === 'login'">
        <form id="app-pair__form" t-on-submit.prevent="onLoginSubmit">
          <div class="app-pair__form-group">
            <label for="app-pair__url"><t t-esc="t('label.website_address')"/></label>
            <input type="text" id="app-pair__url" autocomplete="off" autocapitalize="off" required="true"
                   t-att-placeholder="t('placeholder.example_url')" t-model="state.login.url"/>
          </div>
          <div class="app-pair__form-group">
            <label for="app-pair__database"><t t-esc="t('label.odoo_database')"/></label>
            <div class="app-pair__db-row">
              <input type="text" id="app-pair__database" autocomplete="off" autocapitalize="off" required="true"
                     t-att-placeholder="t('placeholder.database')" t-model="state.login.database"/>
              <button type="button" class="app-pair__autocomplete-btn"
                      t-on-click="autocompleteDatabase"
                      t-att-disabled="state.isLoadingDb || !state.login.url">
                <t t-if="state.isLoadingDb">…</t>
                <t t-else=""><t t-esc="t('button.autocomplete')"/></t>
              </button>
            </div>
          </div>
          <div class="app-pair__form-group">
            <label for="app-pair__username"><t t-esc="t('label.username')"/></label>
            <input type="text" id="app-pair__username" autocomplete="off" autocapitalize="off" required="true"
                   t-att-placeholder="t('placeholder.username')" t-model="state.login.username"/>
          </div>
          <div class="app-pair__form-group">
            <label for="app-pair__password"><t t-esc="t('label.password')"/></label>
            <PasswordFieldComponent id="'app-pair__password'" required="true"
                                    placeholder="t('placeholder.password')" value="state.login.password"
                                    onInput.bind="onLoginPasswordInput"/>
            <p class="app-pair__warning" t-esc="t('pairing.password_warning')"/>
          </div>
          <div class="app-pair__form-group">
            <label for="app-pair__device_name"><t t-esc="t('pairing.login.device_name')"/></label>
            <input type="text" id="app-pair__device_name" autocomplete="off" t-model="state.login.deviceName"/>
          </div>
          <t t-set="server" t-value="currentServer()"/>
          <t t-if="server and server.cleartext">
            <p t-if="httpBlocked()" class="app-pair__cleartext" role="alert" t-esc="t('pairing.cleartext.blocked')"/>
            <t t-else="">
              <p class="app-pair__cleartext" role="alert" t-esc="t('pairing.cleartext.warning')"/>
              <label class="app-pair__confirm">
                <input type="checkbox" class="app-pair__confirm-input"
                       t-att-checked="state.cleartextHost === server.host"
                       t-on-change="onCleartextChange"/>
                <span t-esc="t('pairing.cleartext.confirm', { host: server.host })"/>
              </label>
            </t>
          </t>
          <p t-if="state.busy" class="app-pair__status" role="status" t-esc="t('pairing.login.working')"/>
          <p t-if="state.error" class="app-pair__error" role="alert" t-esc="state.error"/>
          <div class="app-pair__form-group app-pair__form-actions">
            <input type="submit" id="app-pair__submit" t-att-value="t('pairing.login.submit')"
                   t-att-disabled="state.busy || !sendAllowed()"/>
          </div>
        </form>
      </t>
    </div>
  `;

	static components = { HeadingComponent, PasswordFieldComponent };

	/** The record the scan created; kept out of the reactive state. */
	private claimed: Application | null = null;

	/** False once the screen is unmounted: a scan that ends later changes nothing. */
	private alive = true;

	/** The paste step's history entry, while that step shows. */
	private pasteEntry: BackEntry | null = null;

	/** What the choices last showed, shown again when the paste step goes back to them. */
	private choicesReason = { error: "", cameraBlocked: false };

	/** The next render moves the focus (applyFocus). */
	private focusPending = false;

	private choicesMessage = useRef("choicesMessage");
	private pasteInput = useRef("pasteInput");

	setup() {
		const path = window.location.pathname;
		const params = this.router.getRouteParams(
			path,
			this.router.doRoutesMatch(path, LONG_ROUTE) ? LONG_ROUTE : SHORT_ROUTE
		);
		const mode = params.get("mode") === "login" ? "login" : "scan";
		const scanOpened = window.history.state?.[SCAN_OPENED] === true;
		if (mode === "scan") {
			const entry = this.newPasteEntry();
			if (entry.resume()) this.pasteEntry = entry;
		}
		const step: PairStep = mode === "login" ? "login"
			: this.pasteEntry ? "paste" : scanOpened ? "choices" : "scanning";
		this.state = useState({
			mode,
			step,
			error: "",
			busy: false,
			/** The camera permission is refused for good: the settings button shows. */
			cameraBlocked: false,
			pasted: "",
			password: "",
			isLoadingDb: false,
			/** The claimed record's server, shown on the `chat_password` step. */
			server: null as ServerIdentity | null,
			/** Host the user accepted to send to in clear; "" when none. */
			cleartextHost: "",
			login: {
				url: params.get("url") ?? "",
				database: "",
				username: params.get("username") ?? "",
				password: "",
				deviceName: "",
			},
		});
		if (mode === "login") this.prefillDeviceName();
		if (step === "choices" || step === "paste") this.focusPending = true;
		onMounted(() => {
			if (this.state.step === "scanning") void this.startScan();
			else this.applyFocus();
		});
		onPatched(() => this.applyFocus());
		onWillUnmount(() => {
			this.alive = false;
			this.closePasteEntry();
			this.clearSecrets();
		});
	}

	/**
	 * Opens the scanner and claims what it reads; a cancel or a failure shows
	 * the choices with its reason. `busy` covers the scanner and the claim,
	 * so a second tap while the scanner opens starts neither a second scanner
	 * nor a second claim of the same one-time code. Marks the history entry
	 * (SCAN_OPENED) before the camera opens.
	 */
	async startScan(): Promise<void> {
		if (this.state.busy) return;
		this.state.busy = true;
		this.state.error = "";
		this.state.cameraBlocked = false;
		this.state.step = "scanning";
		window.history.replaceState({ ...(window.history.state ?? {}), [SCAN_OPENED]: true }, "");
		try {
			let text: string | null;
			try {
				text = await scanQrCode();
			} catch (e: unknown) {
				if (this.alive) {
					this.showChoices(scanErrorText(e), e instanceof QrScanPermissionError && e.blocked);
				}
				return;
			}
			if (!this.alive) return;
			if (text === null) this.showChoices();
			else await this.claim(text, "scan");
		} finally {
			this.state.busy = false;
		}
	}

	/** Leaves for the previous page, as Android's Back does on the choices. */
	onChoiceBack(): void {
		window.history.back();
	}

	/** Shows the pasted-link form, over a history entry that Back closes. */
	onChoosePaste(): void {
		if (this.state.busy) return;
		this.closePasteEntry();
		this.pasteEntry = this.newPasteEntry();
		this.pasteEntry.open();
		this.state.error = "";
		this.state.cameraBlocked = false;
		this.state.step = "paste";
		this.focusPending = true;
	}

	/** The paste step's « Back »: returns to the choices, through the history entry. */
	onPasteBack(): void {
		if (this.state.busy) return;
		if (this.pasteEntry) this.pasteEntry.close();
		else this.backToChoices();
	}

	/** Opens the app's system settings, where a camera refused for good is allowed again. */
	async onCameraSettingsClick(): Promise<void> {
		try {
			await openQrScanSettings();
		} catch {
			this.state.error = this.t("pairing.scan.settings_unavailable");
		}
	}

	async onPasteSubmit(): Promise<void> {
		const text = this.state.pasted.trim();
		if (!text || this.state.busy) return;
		this.state.busy = true;
		try {
			await this.claim(text, "paste");
		} finally {
			this.state.busy = false;
		}
	}

	/**
	 * Has Odoo check the typed password, storing it on `stored` and leaving.
	 * `refused` empties the field; `cancelled` and a failure keep the step.
	 */
	async onChatPasswordSave(): Promise<void> {
		if (!this.claimed || !this.state.password || this.state.busy || !this.sendAllowed()) return;
		this.state.busy = true;
		this.state.error = "";
		const app = this.claimed;
		const password = this.state.password;
		try {
			const outcome = await this.pairingService.checkAndStoreChatPassword(
				app,
				password,
				{ cleartextConfirmed: this.sendAllowed() }
			);
			if (outcome === "stored") {
				await offerPwnedCheck(
					{ password, account: `${app.url}|${app.username}` },
					defaultOfferDeps({ securityLog: this.securityLog }),
				);
				this.leave();
				return;
			}
			if (outcome === "refused") {
				this.state.password = "";
				this.state.error = this.t("pairing.chat_password.refused");
			}
		} catch (e: unknown) {
			this.state.error = pairingErrorText(e);
		} finally {
			this.state.busy = false;
		}
	}

	/** Keeps the typed password of the `chat_password` step. */
	onChatPasswordInput(value: string): void {
		this.state.password = value;
	}

	/** Keeps the typed password of the `login` step. */
	onLoginPasswordInput(value: string): void {
		this.state.login.password = value;
	}

	/** Leaves the record without a password; the chat asks for it later. */
	onChatPasswordSkip(): void {
		if (this.state.busy) return;
		this.leave();
	}

	async onLoginSubmit(): Promise<void> {
		const f = this.state.login;
		if (this.state.busy || !f.url || !f.database || !f.username || !f.password) return;
		if (!this.sendAllowed()) return;
		this.state.busy = true;
		this.state.error = "";
		const password = f.password;
		try {
			const app = await this.pairingService.loginPair({
				url: f.url.trim(),
				db: f.database.trim(),
				login: f.username.trim(),
				password,
				deviceName: f.deviceName.trim() || undefined,
				cleartextConfirmed: this.sendAllowed(),
			});
			await offerPwnedCheck(
				{ password, account: `${app.url}|${app.username}` },
				defaultOfferDeps({ securityLog: this.securityLog }),
			);
			this.leave();
		} catch (e: unknown) {
			this.state.error = pairingErrorText(e);
		} finally {
			this.state.busy = false;
		}
	}

	/**
	 * The server a password of the current step goes to: the claimed record's
	 * on `chat_password`, the typed URL's on `login`; null otherwise.
	 */
	currentServer(): ServerIdentity | null {
		if (this.state.step === "chat_password") return this.state.server;
		if (this.state.step !== "login") return null;
		const f = this.state.login;
		const url = f.url.trim();
		return url ? serverIdentity(url, f.database.trim(), f.username.trim()) : null;
	}

	/**
	 * True when the current step's server is reached over http:// while the
	 * app-wide option refuses http (httpPolicy): nothing can be sent there,
	 * whatever the cleartext box.
	 */
	httpBlocked(): boolean {
		return this.currentServer()?.cleartext === true && !isHttpAllowed();
	}

	/**
	 * False while an http:// server is refused by the app-wide option, or
	 * waits for its cleartext confirmation.
	 */
	sendAllowed(): boolean {
		return !this.httpBlocked() && cleartextConsented(this.currentServer(), this.state.cleartextHost);
	}

	/** Ticking the box accepts cleartext for the host shown, and that host only. */
	onCleartextChange(ev: Event): void {
		const server = this.currentServer();
		const checked = (ev.target as HTMLInputElement).checked;
		this.state.cleartextHost = checked && server ? server.host : "";
	}

	/**
	 * Fills the database from the server's list: the only one directly, one
	 * of several by number or name through a prompt.
	 */
	async autocompleteDatabase(): Promise<void> {
		const url = this.state.login.url;
		if (!url) return;
		this.state.isLoadingDb = true;
		this.state.error = "";
		try {
			const databases = await this.syncService.listDatabases(url);
			if (databases.length === 1) {
				this.state.login.database = databases[0];
			} else if (databases.length > 1) {
				const list = databases.map((db, i) => `${i + 1}. ${db}`).join("\n");
				const choice = window.prompt(`${this.t("label.odoo_database")}\n${list}`);
				const idx = parseInt(choice ?? "", 10);
				if (idx >= 1 && idx <= databases.length) this.state.login.database = databases[idx - 1];
				else if (choice && databases.includes(choice)) this.state.login.database = choice;
			}
		} catch (e: unknown) {
			this.state.error = pairingErrorText(e);
		} finally {
			this.state.isLoadingDb = false;
		}
	}

	/**
	 * Trades a scanned or pasted pairing link for a key. On success the link
	 * is emptied, the paste step's history entry is gone back over, and the
	 * `chat_password` step opens; on failure a scanned link shows the choices
	 * with the error, a pasted one its own step with the error.
	 */
	private async claim(text: string, source: "scan" | "paste"): Promise<void> {
		this.state.step = "claiming";
		this.state.error = "";
		try {
			this.claimed = await this.pairingService.claimQr(text, {
				confirmCleartext: (server) => window.confirm(this.t("pairing.cleartext.claim_confirm", { host: server.host })),
			});
			this.state.pasted = "";
			this.state.server = serverIdentity(this.claimed.url, this.claimed.database, this.claimed.username);
			this.state.cleartextHost = "";
			this.closePasteEntry({ goBack: true });
			this.state.step = "chat_password";
		} catch (e: unknown) {
			if (!this.alive) return;
			if (source === "scan") {
				this.showChoices(pairingErrorText(e));
			} else {
				this.state.error = pairingErrorText(e);
				this.state.step = "paste";
				this.focusPending = true;
			}
		}
	}

	/** The paste step's history entry, whose Back returns to the choices. */
	private newPasteEntry(): BackEntry {
		return new BackEntry(PASTE_ENTRY, () => {
			this.pasteEntry = null;
			if (this.alive && this.state.step === "paste") this.backToChoices();
		});
	}

	/** Shows the choices with `error` as their reason, or the plain « stopped » line. */
	private showChoices(error = "", cameraBlocked = false): void {
		this.choicesReason = { error, cameraBlocked };
		this.state.error = error;
		this.state.cameraBlocked = cameraBlocked;
		this.state.step = "choices";
		this.focusPending = true;
	}

	/** Back from the paste step: the choices as they last showed. */
	private backToChoices(): void {
		this.showChoices(this.choicesReason.error, this.choicesReason.cameraBlocked);
	}

	/** Moves the focus to the reason on `choices`, to the field on `paste`, once per change of step. */
	private applyFocus(): void {
		if (!this.focusPending) return;
		const target = this.state.step === "choices" ? this.choicesMessage.el
			: this.state.step === "paste" ? this.pasteInput.el : null;
		if (!target) return;
		this.focusPending = false;
		(target as HTMLElement).focus();
	}

	/** Drops the paste step's history entry; `goBack` goes back over it when it is still the current one. */
	private closePasteEntry(opts: { goBack?: boolean } = {}): void {
		this.pasteEntry?.dispose(opts);
		this.pasteEntry = null;
	}

	private async prefillDeviceName(): Promise<void> {
		const facts = await getDeviceFacts();
		if (!this.state.login.deviceName) this.state.login.deviceName = facts.phoneModel;
	}

	private leave(): void {
		this.clearSecrets();
		this.navigate("/applications");
	}

	private clearSecrets(): void {
		this.claimed = null;
		this.state.server = null;
		this.state.cleartextHost = "";
		this.state.pasted = "";
		this.state.password = "";
		this.state.login.password = "";
	}
}
