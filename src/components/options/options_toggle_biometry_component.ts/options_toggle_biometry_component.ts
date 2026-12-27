import { useState, xml } from "@odoo/owl";

import { ConfirmResult, Dialog } from "@capacitor/dialog";

import { BiometryUtils } from "../../../utils/biometryUtils";
import { EnhancedComponent } from "../../../js/enhancedComponent";
import { Events } from "../../../constants/events";
import { StorageConstants } from "../../../constants/storage";
import { StorageUtils } from "../../../utils/storageUtils";

export class OptionsToggleBiometryComponent extends EnhancedComponent {
	static template = xml`
    <li id="biometry" class="options-list__item" t-att-hidden="props.hidden">
      <a data-options-primary="" href="#" role="button" t-att-aria-label="t('options.biometry')" t-on-click.stop.prevent="onBiometryClick">
        <t t-slot="icon"/>
        <span t-esc="t('options.biometry')"/>
      </a>
      <t t-slot="aside"/>
    </li>
  `;

	/** The stored choice, read once at setup; onBiometryClick waits for it. */
	enabledRead!: Promise<boolean>;

	/** Whether the device can use biometry is the Options registry's `available`: the page hides the row otherwise. */
	setup() {
		this.state = useState({ hasUserEnabledBiometry: undefined });
		this.enabledRead = this.checkHasUserEnabledBiometry().then((enabled) => {
			this.state.hasUserEnabledBiometry = enabled;
			return enabled;
		});
	}

	/**
	 * Offers to enable biometry when it is off, to disable it when it is on.
	 * A touch that comes before the stored choice is read waits for it, so
	 * the dialog never offers to enable a biometry already on.
	 */
	async onBiometryClick() {
		const enabled = this.state.hasUserEnabledBiometry ?? (await this.enabledRead);
		return enabled ? this.onDisableBiometryClick() : this.onEnableBiometryClick();
	}

	async onEnableBiometryClick() {
		return this.toggleBiometry(
			this.t("dialog.title.enable_biometry"),
			this.t("dialog.biometry_info"),
			this.t("label.success"),
			this.t("message.biometry_enabled"),
			this.t("label.error"),
			this.t("message.biometry_failed"),
			true
		);
	}

	async onDisableBiometryClick() {
		return this.toggleBiometry(
			this.t("dialog.title.disable_biometry"),
			this.t("dialog.biometry_info"),
			this.t("label.success"),
			this.t("message.biometry_disabled"),
			this.t("label.error"),
			this.t("message.biometry_failed"),
			false
		);
	}

	private async toggleBiometry(
		confirmTitle: string,
		confirmMessage: string,
		successTitle: string,
		successMessage: string,
		failureTitle: string,
		failureMessage: string,
		newIsBiometryEnabledValue: boolean
	) {
		const confirmResult: ConfirmResult = await Dialog.confirm({
			okButtonTitle: this.t("button.confirm"),
			cancelButtonTitle: this.t("button.cancel"),
			message: confirmMessage,
			title: confirmTitle
		});

		if (!confirmResult.value) {
			return;
		}

		const isBiometricAuthSuccessful: boolean = await BiometryUtils.authenticate({
			message: failureMessage,
			title: failureTitle
		});

		if (!isBiometricAuthSuccessful) {
			return;
		}

		const stored = await this.storeChoice(newIsBiometryEnabledValue);
		// A choice that did not read back leaves the row on its previous side
		this.state.hasUserEnabledBiometry = stored ? newIsBiometryEnabledValue : !newIsBiometryEnabledValue;
		this.eventBus.trigger(Events.OPTIONS_STATUS_CHANGED, {});

		await Dialog.alert(
			stored
				? { message: successMessage, title: successTitle }
				: { message: this.t("message.biometry_not_stored"), title: failureTitle }
		);
	}

	/**
	 * Writes the flag, then reads it back through BiometryUtils.lockState:
	 * the secure storage's set can resolve {value: true} without storing
	 * anything when its Keystore helper fails. Resolves true only when the
	 * flag reads back as written ("enabled" for true, "disabled" for false);
	 * a set that rejects resolves false. Never rejects.
	 */
	private async storeChoice(enabled: boolean): Promise<boolean> {
		try {
			await StorageUtils.setKeyValuePair(StorageConstants.BIOMETRY_ENABLED_STORAGE_KEY, enabled);
		} catch {
			return false;
		}
		return (await BiometryUtils.lockState()) === (enabled ? "enabled" : "disabled");
	}

	/** Whether the lock is on, as the app applies it: a flag that cannot be read reads on (BiometryUtils.isEnabledByUser). */
	private checkHasUserEnabledBiometry(): Promise<boolean> {
		return BiometryUtils.isEnabledByUser();
	}
}
