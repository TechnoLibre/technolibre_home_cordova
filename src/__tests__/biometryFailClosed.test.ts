import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BiometricAuth } from "@aparajita/capacitor-biometric-auth";
import { Dialog } from "@capacitor/dialog";
import { SecureStoragePlugin } from "../__mocks__/capacitor-secure-storage-plugin";
import { StorageConstants } from "../constants/storage";
import { biometryStatus } from "../services/options/optionsStatus";
import { BiometryUtils } from "../utils/biometryUtils";

const KEY = StorageConstants.BIOMETRY_ENABLED_STORAGE_KEY;

/** The test controls of the BiometricAuth mock. */
const auth = BiometricAuth as unknown as { _reset(): void; _setAvailable(v: boolean): void; _setShouldSucceed(v: boolean): void };

/** A stored flag the secure storage lists but cannot decrypt: get rejects as for an absent key. */
function unreadableFlag(): void {
    SecureStoragePlugin._store.set(KEY, "false");
    vi.spyOn(SecureStoragePlugin, "get").mockRejectedValue(new Error("Item with given key does not exist"));
}

describe("biometric lock with an unreadable flag", () => {
    let prompt: ReturnType<typeof vi.spyOn>;
    let write: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        SecureStoragePlugin._store.clear();
        auth._reset();
        vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
        vi.spyOn(Dialog, "alert").mockResolvedValue(undefined);
        prompt = vi.spyOn(BiometricAuth, "authenticate");
        write = vi.spyOn(SecureStoragePlugin, "set");
    });

    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("a rejected get of a listed flag is unknown: no default written, the prompt shows", async () => {
        unreadableFlag();
        expect(await BiometryUtils.lockState()).toBe("unknown");
        expect(await BiometryUtils.storeDefaultIfAbsent()).toBe(false);
        expect(write).not.toHaveBeenCalled();
        expect(await BiometryUtils.isEnabledByUser()).toBe(true);
        expect(await BiometryUtils.authenticateForDatabase()).toBe(true);
        expect(prompt).toHaveBeenCalledTimes(1);
        expect(await BiometryUtils.authenticateIfAvailable()).toBe(true);
        expect(prompt).toHaveBeenCalledTimes(2);
        expect(SecureStoragePlugin._store.get(KEY)).toBe("false");
    });

    it("a refused prompt keeps the app closed while the flag is unknown", async () => {
        unreadableFlag();
        auth._setShouldSucceed(false);
        expect(await BiometryUtils.authenticateForDatabase()).toBe(false);
        expect(await BiometryUtils.authenticateIfAvailable()).toBe(false);
    });

    it("a keys() that fails is unknown: no default written, the prompt shows", async () => {
        vi.spyOn(SecureStoragePlugin, "get").mockRejectedValue(new Error("keystore"));
        vi.spyOn(SecureStoragePlugin, "keys").mockRejectedValue(new Error("keystore"));
        expect(await BiometryUtils.lockState()).toBe("unknown");
        expect(await BiometryUtils.storeDefaultIfAbsent()).toBe(false);
        expect(write).not.toHaveBeenCalled();
        expect(await BiometryUtils.authenticateForDatabase()).toBe(true);
        expect(prompt).toHaveBeenCalledTimes(1);
    });

    it("a keys() that answers no list is unknown: no default written", async () => {
        vi.spyOn(SecureStoragePlugin, "get").mockRejectedValue(new Error("keystore"));
        vi.spyOn(SecureStoragePlugin, "keys").mockResolvedValue({ value: null as unknown as string[] });
        expect(await BiometryUtils.lockState()).toBe("unknown");
        expect(await BiometryUtils.storeDefaultIfAbsent()).toBe(false);
        expect(write).not.toHaveBeenCalled();
    });

    it("a stored value that is not a boolean is unknown and never rewritten", async () => {
        SecureStoragePlugin._store.set(KEY, "null");
        expect(await BiometryUtils.lockState()).toBe("unknown");
        expect(await BiometryUtils.storeDefaultIfAbsent()).toBe(false);
        expect(write).not.toHaveBeenCalled();
        expect(await BiometryUtils.authenticateIfAvailable()).toBe(true);
        expect(prompt).toHaveBeenCalledTimes(1);
    });

    it("an absent flag is disabled: the default is written once, no prompt", async () => {
        expect(await BiometryUtils.lockState()).toBe("disabled");
        expect(await BiometryUtils.storeDefaultIfAbsent()).toBe(true);
        expect(await BiometryUtils.storeDefaultIfAbsent()).toBe(false);
        expect(write).toHaveBeenCalledTimes(1);
        expect(write).toHaveBeenCalledWith({ key: KEY, value: "false" });
        expect(await BiometryUtils.lockState()).toBe("disabled");
        expect(await BiometryUtils.authenticateForDatabase()).toBe(true);
        expect(await BiometryUtils.authenticateIfAvailable()).toBe(true);
        expect(prompt).not.toHaveBeenCalled();
    });

    it("a stored flag, true or false, is never rewritten by the default", async () => {
        for (const raw of ["true", "false"]) {
            SecureStoragePlugin._store.set(KEY, raw);
            expect(await BiometryUtils.storeDefaultIfAbsent()).toBe(false);
        }
        expect(write).not.toHaveBeenCalled();
    });

    it("an unknown flag on a phone without biometry lets the app through, as before", async () => {
        unreadableFlag();
        auth._setAvailable(false);
        auth._setShouldSucceed(false);
        expect(await BiometryUtils.authenticateForDatabase()).toBe(true);
        expect(await BiometryUtils.authenticateIfAvailable()).toBe(true);
        expect(prompt).not.toHaveBeenCalled();
    });

    it("the Options row says on while the flag is unknown", async () => {
        unreadableFlag();
        expect(await biometryStatus()).toBe("Activée");
    });
});

describe("the biometry default at start", () => {
    it("goes through storeDefaultIfAbsent, never a write of its own", () => {
        const here = dirname(fileURLToPath(import.meta.url));
        const root = readFileSync(resolve(here, "..", "components", "root", "root_component.ts"), "utf-8");
        expect(root).toContain("BiometryUtils.storeDefaultIfAbsent()");
        expect(root).not.toContain("setKeyValuePair");
    });
});
