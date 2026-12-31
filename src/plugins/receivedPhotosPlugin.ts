import { Capacitor, registerPlugin } from "@capacitor/core";

/**
 * Bridge of ReceivedPhotosPlugin.java (android/app/src/main/java/ca/erplibre/home/media/).
 *
 * The photos of the phone's photo album « Pictures/ERPLibre », the drop
 * page's photo target: the gallery's « Photos reçues ». From Android 10,
 * the ones the app wrote itself, with no permission asked, MediaStore
 * showing an app its own rows. Below, MediaStore records no owner: every
 * image in the folder is listed, whoever put it there, through the storage
 * grant the album was written with; without it the list is empty.
 */

/**
 * One received photo. id is its MediaStore id, uri its content:// URI;
 * addedAt and modifiedAt in ms; size, width and height null when
 * MediaStore gives none.
 */
export interface ReceivedPhoto {
    id: string;
    uri: string;
    name: string;
    mimeType: string;
    size: number | null;
    addedAt: number;
    modifiedAt: number;
    width: number | null;
    height: number | null;
}

export interface ReceivedPhotosPluginApi {
    /** The album's own photos, newest first, at most 2000. */
    list(): Promise<{ photos: ReceivedPhoto[] }>;
}

export const ReceivedPhotos = registerPlugin<ReceivedPhotosPluginApi>("ReceivedPhotos");

/** Whether the native plugin exists: Android only. */
export function receivedPhotosAvailable(): boolean {
    return Capacitor.getPlatform() === "android";
}
