import { BiometricAuth, CheckBiometryResult } from "@aparajita/capacitor-biometric-auth";
import { SecureStoragePlugin } from "capacitor-secure-storage-plugin";
import { StorageConstants } from "../constants/storage";
import { StorageUtils } from "./storageUtils";
import { AlertOptions, Dialog } from "@capacitor/dialog";
import { noteBiometryFailure } from "../services/security/appEvents";
import type { BiometryWhere } from "../services/security/appEvents";

/** The BiometryError code of a refused prompt; "unknown" when it carries none. */
function failureCode(e: unknown): string {
	const code = typeof e === "object" && e !== null ? (e as { code?: unknown }).code : undefined;
	return typeof code === "string" && code ? code : "unknown";
}

/**
 * What the stored biometry flag says: "enabled" (stored true), "disabled"
 * (stored false, or no flag stored) or "unknown" (a flag that cannot be
 * read or is not a boolean).
 */
export type BiometryLockState = "enabled" | "disabled" | "unknown";

export class BiometryUtils {
	/**
	 * The stored biometry flag, read without failing open: get rejects alike
	 * for an absent key and for one the secure storage cannot decrypt, so a
	 * rejected get asks keys() whether the key exists. A key that is listed,
	 * a keys() that rejects or a value that is not a JSON boolean answer
	 * "unknown". Never rejects.
	 */
	public static async lockState(): Promise<BiometryLockState> {
		const key = StorageConstants.BIOMETRY_ENABLED_STORAGE_KEY;
		let raw: string;
		try {
			raw = (await SecureStoragePlugin.get({ key })).value;
		} catch {
			try {
				const keys: unknown = (await SecureStoragePlugin.keys()).value;
				return Array.isArray(keys) && !keys.includes(key) ? "disabled" : "unknown";
			} catch {
				return "unknown";
			}
		}
		try {
			const value: unknown = JSON.parse(raw);
			if (value === true) return "enabled";
			if (value === false) return "disabled";
		} catch {
			// Not JSON: unknown, as a value of another type
		}
		return "unknown";
	}

	/**
	 * Stores the default flag (false) only when no flag is stored: get
	 * rejects and keys() answers a list without the key. A flag that is
	 * stored, readable or not, and a keys() that rejects or answers no list
	 * write nothing, so a storage error never turns the lock off. Resolves
	 * true once the default is written; rejects only when that write does.
	 */
	public static async storeDefaultIfAbsent(): Promise<boolean> {
		const key = StorageConstants.BIOMETRY_ENABLED_STORAGE_KEY;
		try {
			await SecureStoragePlugin.get({ key });
			return false;
		} catch {
			// Absent or unreadable: keys() tells which
		}
		let keys: unknown;
		try {
			keys = (await SecureStoragePlugin.keys()).value;
		} catch {
			return false;
		}
		if (!Array.isArray(keys) || keys.includes(key)) return false;
		await StorageUtils.setKeyValuePair(key, false);
		return true;
	}

	/**
	 * Whether the biometric lock is on: true unless lockState reads
	 * "disabled". A flag that cannot be read counts as on.
	 */
	public static async isEnabledByUser(): Promise<boolean> {
		return (await this.lockState()) !== "disabled";
	}

	/**
	 * The boot door, which gates the SQLite encryption key at startup.
	 * Resolves true without a prompt when the lock is off (lockState
	 * "disabled") or the device offers no biometry, else whether the prompt
	 * passes: an unreadable flag ("unknown") prompts.
	 */
	public static async authenticateForDatabase(): Promise<boolean> {
		if ((await this.lockState()) === "disabled") {
			return true;
		}

		const available = await this.isBiometryAvailable();
		if (!available) {
			return true;
		}

		return await this.authenticate({
			title: "Authentification requise",
			message: "Veuillez vous authentifier pour accéder à vos données.",
		}, "startup");
	}


	public static async isBiometryAvailable(): Promise<boolean> {
		const checkBiometryResult: CheckBiometryResult = await BiometricAuth.checkBiometry();
		return checkBiometryResult.isAvailable;
	}

	/**
	 * The lock check before a protected action. Resolves true without a
	 * prompt when the device offers no biometry or the lock is off
	 * (lockState "disabled"), else whether the prompt passes: an unreadable
	 * flag ("unknown") prompts.
	 */
	public static async authenticateIfAvailable(): Promise<boolean> {
		const bIsBiometryAvailable: boolean = await this.isBiometryAvailable();

		if (!bIsBiometryAvailable) {
			return true;
		}

		if ((await this.lockState()) === "disabled") {
			return true;
		}

		return await this.authenticate();
	}

	/**
	 * Asks for the phone's lock (biometry, PIN, pattern or password) before
	 * a secret is used. Returns "no_lock" without prompting when the device
	 * has no lock set, "ok" once the user unlocks, "failed" when the prompt
	 * is cancelled or refused. Unlike authenticateIfAvailable, a device
	 * without a lock never yields "ok". A refused prompt is noted for the
	 * security log as `reveal` (noteBiometryFailure).
	 */
	public static async unlockWithDeviceCredential(reason: string): Promise<"ok" | "no_lock" | "failed"> {
		const check: CheckBiometryResult = await BiometricAuth.checkBiometry();
		if (check.deviceIsSecure === false) {
			return "no_lock";
		}
		try {
			await BiometricAuth.authenticate({ reason, allowDeviceCredential: true, androidTitle: reason });
			return "ok";
		} catch (e: unknown) {
			noteBiometryFailure(failureCode(e), "reveal");
			return "failed";
		}
	}

	/**
	 * Shows the biometric prompt; resolves true once it is passed. A refused
	 * or cancelled prompt is noted for the security log under `where`
	 * (noteBiometryFailure), then shows errorAlertOptions when given, and
	 * resolves false.
	 */
	public static async authenticate(errorAlertOptions?: AlertOptions, where: BiometryWhere = "action"): Promise<boolean> {
		let isAuthSuccessful: boolean = false;

		try {
			await BiometricAuth.authenticate();
			isAuthSuccessful = true;
		} catch (error: unknown) {
			isAuthSuccessful = false;
			noteBiometryFailure(failureCode(error), where);
			if (errorAlertOptions) {
				await Dialog.alert(errorAlertOptions);
			}
		} finally {
			return isAuthSuccessful;
		}
	}
}
