import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MANIFEST = resolve(ROOT, "android/app/src/main/AndroidManifest.xml");
const NO_MEDIA_ODOO = resolve(ROOT, "android/app/src/nomediaodoo/AndroidManifest.xml");

/** The permissions of the main manifest before the media transfers with Odoo: the lot adds none. */
const PERMISSIONS_BEFORE = [
    "android.permission.ACCESS_COARSE_LOCATION", "android.permission.ACCESS_FINE_LOCATION",
    "android.permission.ACCESS_NETWORK_STATE", "android.permission.ACCESS_NOTIFICATION_POLICY",
    "android.permission.ACCESS_WIFI_STATE", "android.permission.BLUETOOTH", "android.permission.BLUETOOTH_CONNECT",
    "android.permission.CALL_PHONE", "android.permission.CAMERA", "android.permission.CHANGE_WIFI_STATE",
    "android.permission.FOREGROUND_SERVICE", "android.permission.FOREGROUND_SERVICE_DATA_SYNC",
    "android.permission.FOREGROUND_SERVICE_LOCATION", "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
    "android.permission.FOREGROUND_SERVICE_MICROPHONE", "android.permission.FOREGROUND_SERVICE_PHONE_CALL",
    "android.permission.FOREGROUND_SERVICE_SPECIAL_USE", "android.permission.INTERNET",
    "android.permission.MANAGE_OWN_CALLS", "android.permission.MODIFY_AUDIO_SETTINGS",
    "android.permission.NEARBY_WIFI_DEVICES", "android.permission.NFC", "android.permission.PACKAGE_USAGE_STATS",
    "android.permission.POST_NOTIFICATIONS", "android.permission.QUERY_ALL_PACKAGES",
    "android.permission.READ_CALL_LOG", "android.permission.READ_CONTACTS",
    "android.permission.READ_EXTERNAL_STORAGE", "android.permission.READ_MEDIA_AUDIO",
    "android.permission.READ_MEDIA_VIDEO", "android.permission.READ_PHONE_STATE",
    "android.permission.RECEIVE_BOOT_COMPLETED", "android.permission.RECEIVE_SMS",
    "android.permission.RECORD_AUDIO", "android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS",
    "android.permission.SCHEDULE_EXACT_ALARM", "android.permission.SEND_SMS", "android.permission.VIBRATE",
    "android.permission.WAKE_LOCK", "android.permission.WRITE_EXTERNAL_STORAGE",
    "android.permission.WRITE_SETTINGS", "moe.shizuku.manager.permission.API_V23",
];

function serviceEntry(xml: string): string {
    const m = xml.match(/<service\s+android:name="\.media\.MediaTransferService"[^>]*\/>/);
    return m ? m[0] : "";
}

describe("media transfer service manifest", () => {
    it("the transfer service is dataSync, not exported", () => {
        const entry = serviceEntry(readFileSync(MANIFEST, "utf8"));
        expect(entry).toContain('android:foregroundServiceType="dataSync"');
        expect(entry).toContain('android:exported="false"');
    });

    it("-PnoMediaOdoo removes it", () => {
        const xml = readFileSync(NO_MEDIA_ODOO, "utf8");
        expect(xml).toMatch(/android:name="\.media\.MediaTransferService"\s+tools:node="remove"/);
        expect(xml).not.toContain("<uses-permission");
    });

    it("no permission is added", () => {
        const xml = readFileSync(MANIFEST, "utf8");
        const perms = Array.from(xml.matchAll(/<uses-permission\s+android:name="([^"]+)"/g), (m) => m[1]).sort();
        expect(perms).toEqual(PERMISSIONS_BEFORE);
    });
});
