import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BiometricAuth } from "@aparajita/capacitor-biometric-auth";
import { Dialog } from "@capacitor/dialog";
import { SecureStoragePlugin } from "../__mocks__/capacitor-secure-storage-plugin";
import { OptionsToggleBiometryComponent } from "../components/options/options_toggle_biometry_component.ts/options_toggle_biometry_component";
import { StorageConstants } from "../constants/storage";

const KEY = StorageConstants.BIOMETRY_ENABLED_STORAGE_KEY;
const proto = OptionsToggleBiometryComponent.prototype as any;
const auth = BiometricAuth as unknown as { _reset(): void };

/** A stand-in for the row: the component's own methods, a key-echoing t() and a spied event bus. */
function row(enabled: boolean): { state: { hasUserEnabledBiometry: boolean } } {
    return Object.create(proto, {
        t: { value: (key: string) => key },
        state: { value: { hasUserEnabledBiometry: enabled } },
        eventBus: { value: { trigger: vi.fn() } },
    });
}

/** The message of the last alert shown. */
function lastAlert(): string | undefined {
    const calls = vi.mocked(Dialog.alert).mock.calls;
    return calls.length ? calls[calls.length - 1][0].message : undefined;
}

describe("biometry toggle checks that the flag is stored", () => {
    beforeEach(() => {
        SecureStoragePlugin._store.clear();
        auth._reset();
        vi.mocked(Dialog.alert).mockClear();
        vi.spyOn(Dialog, "confirm").mockResolvedValue({ value: true });
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("enabling reports success and shows on once the flag reads back enabled", async () => {
        const r = row(false);
        await proto.onEnableBiometryClick.call(r);
        expect(SecureStoragePlugin._store.get(KEY)).toBe("true");
        expect(r.state.hasUserEnabledBiometry).toBe(true);
        expect(lastAlert()).toBe("message.biometry_enabled");
    });

    it("a set that resolves without storing reports an error and keeps the row off", async () => {
        // The plugin resolves {value:true} even when its Keystore helper dropped the write
        vi.spyOn(SecureStoragePlugin, "set").mockResolvedValue({ value: true });
        const r = row(false);
        await proto.onEnableBiometryClick.call(r);
        expect(SecureStoragePlugin._store.has(KEY)).toBe(false);
        expect(r.state.hasUserEnabledBiometry).toBe(false);
        expect(lastAlert()).toBe("message.biometry_not_stored");
    });

    it("a flag stored but unreadable after the write reports an error and keeps the row off", async () => {
        vi.spyOn(SecureStoragePlugin, "get").mockRejectedValue(new Error("Item with given key does not exist"));
        const r = row(false);
        await proto.onEnableBiometryClick.call(r);
        expect(r.state.hasUserEnabledBiometry).toBe(false);
        expect(lastAlert()).toBe("message.biometry_not_stored");
    });

    it("a set that rejects reports an error and keeps the row off", async () => {
        vi.spyOn(SecureStoragePlugin, "set").mockRejectedValue(new Error("keystore"));
        const r = row(false);
        await proto.onEnableBiometryClick.call(r);
        expect(r.state.hasUserEnabledBiometry).toBe(false);
        expect(lastAlert()).toBe("message.biometry_not_stored");
    });

    it("disabling that does not store false reports an error and keeps the row on", async () => {
        SecureStoragePlugin._store.set(KEY, "true");
        vi.spyOn(SecureStoragePlugin, "set").mockResolvedValue({ value: true });
        const r = row(true);
        await proto.onDisableBiometryClick.call(r);
        expect(SecureStoragePlugin._store.get(KEY)).toBe("true");
        expect(r.state.hasUserEnabledBiometry).toBe(true);
        expect(lastAlert()).toBe("message.biometry_not_stored");
    });

    it("disabling reports success once the flag reads back disabled", async () => {
        SecureStoragePlugin._store.set(KEY, "true");
        const r = row(true);
        await proto.onDisableBiometryClick.call(r);
        expect(r.state.hasUserEnabledBiometry).toBe(false);
        expect(lastAlert()).toBe("message.biometry_disabled");
    });
});
