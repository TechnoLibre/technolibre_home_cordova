// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));

const recorder = vi.hoisted(() => ({
    initialize: vi.fn(async () => {}),
    startRecording: vi.fn(async () => {}),
    stopRecording: vi.fn(async () => ({ videoUrl: "file:///v.mp4" })),
    destroy: vi.fn(async () => {}),
    flipCamera: vi.fn(async () => {}),
}));

vi.mock("@capacitor/core", () => ({
    Capacitor: { getPlatform: () => "android", isNativePlatform: () => true },
    registerPlugin: () => ({
        isEnabled: async () => ({ enabled: false }),
        setEnabled: async ({ enabled }: { enabled: boolean }) => ({ enabled }),
        startScan: async () => {},
        stopScan: async () => {},
        addListener: async () => ({ remove: async () => {} }),
    }),
}));
const camera = vi.hoisted(() => ({
    requestPermissions: vi.fn(async () => ({ camera: "granted" })),
}));
vi.mock("@capacitor/camera", () => ({ Camera: camera }));
vi.mock("@capacitor/screen-orientation", () => ({
    ScreenOrientation: { orientation: async () => ({ type: "portrait-primary" }) },
}));
vi.mock("capacitor-plugin-safe-area", () => ({
    SafeArea: { getSafeAreaInsets: async () => ({ insets: { top: 0, bottom: 0, left: 0, right: 0 } }) },
}));
vi.mock("@capacitor-community/video-recorder", () => ({
    VideoRecorder: recorder,
    VideoRecorderCamera: { BACK: 1, FRONT: 0 },
    VideoRecorderQuality: { HIGHEST: 0 },
}));

// jsdom has no canvas: the OCR overlay draws nothing
HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement["getContext"];

import { mount } from "@odoo/owl";
import { Events } from "../constants/events";
import { VideoCameraComponent } from "../components/video_camera/video_camera_component";
import { setPhoneLockSource } from "../services/phoneLock";

describe("VideoCameraComponent and the Stream Deck", () => {
    const apps: Array<{ destroy: () => void }> = [];

    afterEach(() => {
        apps.splice(0).forEach((a) => a.destroy());
        vi.clearAllMocks();
        Reflect.deleteProperty(document, "visibilityState");
        setPhoneLockSource(null);
    });

    async function mounted(props: Record<string, unknown>, opened = true) {
        const host = document.createElement("div");
        document.body.appendChild(host);
        type Handler = (e: { detail: unknown }) => void;
        const handlers = new Map<string, Set<Handler>>();
        const eventBus = {
            trigger: vi.fn(),
            addEventListener: (name: string, fn: Handler) => {
                handlers.set(name, (handlers.get(name) ?? new Set()).add(fn));
            },
            removeEventListener: (name: string, fn: Handler) => handlers.get(name)?.delete(fn),
        };
        const emit = (name: string, detail: unknown) => {
            for (const fn of handlers.get(name) ?? []) fn({ detail });
        };
        const options = {
            props: { entryId: "v1", ...props },
            env: { eventBus },
            translateFn: (key: string) => key,
        } as unknown as Parameters<typeof mount>[2];
        const mountedCamera = (await mount(VideoCameraComponent, host, options)) as unknown as {
            __owl__: { app: { destroy: () => void } };
        };
        apps.push(mountedCamera.__owl__.app);
        if (opened) await vi.waitFor(() => expect(recorder.initialize).toHaveBeenCalledTimes(1));
        return { eventBus, emit, handlers };
    }

    it("autoRecord starts recording once the camera is open, and says so", async () => {
        const { eventBus } = await mounted({ autoRecord: true });
        await vi.waitFor(() => expect(recorder.startRecording).toHaveBeenCalledTimes(1));
        await vi.waitFor(() =>
            expect(eventBus.trigger).toHaveBeenCalledWith(Events.NOTE_RECORDING, { kind: "video", active: true }),
        );
    });

    it("without autoRecord the camera waits for its button", async () => {
        const { eventBus } = await mounted({});
        await new Promise((r) => setTimeout(r, 20));
        expect(recorder.startRecording).not.toHaveBeenCalled();
        expect(eventBus.trigger).not.toHaveBeenCalled();
    });

    it("the deck's video stop ends the recording and gives the file to the note", async () => {
        const { eventBus, emit } = await mounted({ autoRecord: true });
        await vi.waitFor(() => expect(recorder.startRecording).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(eventBus.trigger).toHaveBeenCalledTimes(1));
        emit(Events.STREAMDECK_STOP_RECORDING, { kind: "audio" });
        await new Promise((r) => setTimeout(r, 20));
        expect(recorder.stopRecording).not.toHaveBeenCalled();
        emit(Events.STREAMDECK_STOP_RECORDING, { kind: "video" });
        await vi.waitFor(() => expect(recorder.stopRecording).toHaveBeenCalledTimes(1));
        await vi.waitFor(() =>
            expect(eventBus.trigger).toHaveBeenCalledWith(Events.CLOSE_CAMERA, { entryId: "v1" }),
        );
        expect(eventBus.trigger.mock.calls).toEqual([
            [Events.NOTE_RECORDING, { kind: "video", active: true }],
            [Events.NOTE_RECORDING, { kind: "video", active: false }],
            [Events.SET_VIDEO_RECORDING, { entryId: "v1", path: "file:///v.mp4" }],
            [Events.CLOSE_CAMERA, { entryId: "v1" }],
        ]);
    });

    /** recorder.initialize held until the returned function is called, as the camera's opening holds it. */
    function heldOpen() {
        let release: () => void = () => {};
        const held = new Promise<void>((r) => { release = r; });
        recorder.initialize.mockImplementationOnce(() => held);
        return () => release();
    }

    it("with autoRecord the deck's key is a stop key while the camera opens", async () => {
        const release = heldOpen();
        const { eventBus } = await mounted({ autoRecord: true });
        expect(eventBus.trigger.mock.calls).toEqual([[Events.NOTE_RECORDING, { kind: "video", active: true }]]);
        release();
        await vi.waitFor(() => expect(recorder.startRecording).toHaveBeenCalledTimes(1));
        expect(eventBus.trigger).toHaveBeenCalledTimes(1);
    });

    it("a deck stop while the camera opens records nothing and gives the key back", async () => {
        const release = heldOpen();
        const { eventBus, emit } = await mounted({ autoRecord: true });
        emit(Events.STREAMDECK_STOP_RECORDING, { kind: "video" });
        expect(eventBus.trigger).toHaveBeenLastCalledWith(Events.NOTE_RECORDING, { kind: "video", active: false });
        release();
        await new Promise((r) => setTimeout(r, 20));
        expect(recorder.startRecording).not.toHaveBeenCalled();
    });

    it("a recording that fails to start gives the deck's key back", async () => {
        recorder.startRecording.mockRejectedValueOnce(new Error("busy"));
        const { eventBus } = await mounted({ autoRecord: true });
        await vi.waitFor(() =>
            expect(eventBus.trigger).toHaveBeenLastCalledWith(Events.NOTE_RECORDING, { kind: "video", active: false }),
        );
    });

    it("the camera open without recording records the entry a deck key adds", async () => {
        const { Component, xml, useState } = await import("@odoo/owl");
        let parentState: { entryId: string; autoRecord: boolean } = { entryId: "v1", autoRecord: false };
        class Host extends Component {
            static components = { VideoCameraComponent };
            static template = xml`<VideoCameraComponent entryId="state.entryId" autoRecord="state.autoRecord"/>`;
            state = useState({ entryId: "v1", autoRecord: false });
            setup() { parentState = this.state; }
        }
        const host = document.createElement("div");
        document.body.appendChild(host);
        const handlers = new Map<string, Set<(e: { detail: unknown }) => void>>();
        const eventBus = {
            trigger: vi.fn(),
            addEventListener: (name: string, fn: (e: { detail: unknown }) => void) => {
                handlers.set(name, (handlers.get(name) ?? new Set()).add(fn));
            },
            removeEventListener: (name: string, fn: (e: { detail: unknown }) => void) => handlers.get(name)?.delete(fn),
        };
        const app = (await mount(Host, host, {
            env: { eventBus },
            translateFn: (key: string) => key,
        } as unknown as Parameters<typeof mount>[2])) as unknown as { __owl__: { app: { destroy: () => void } } };
        apps.push(app.__owl__.app);
        await vi.waitFor(() => expect(recorder.initialize).toHaveBeenCalledTimes(1));
        await new Promise((r) => setTimeout(r, 20));
        expect(recorder.startRecording).not.toHaveBeenCalled();
        parentState.entryId = "v2";
        parentState.autoRecord = true;
        await vi.waitFor(() => expect(recorder.startRecording).toHaveBeenCalledTimes(1));
        expect(eventBus.trigger).toHaveBeenCalledWith(Events.NOTE_RECORDING, { kind: "video", active: true });
        for (const fn of handlers.get(Events.STREAMDECK_STOP_RECORDING) ?? []) fn({ detail: { kind: "video" } });
        await vi.waitFor(() =>
            expect(eventBus.trigger).toHaveBeenCalledWith(Events.SET_VIDEO_RECORDING, { entryId: "v2", path: "file:///v.mp4" }),
        );
    });

    it("closed while the camera permission is asked, the camera never opens", async () => {
        let grant: (v: { camera: string }) => void = () => {};
        camera.requestPermissions.mockImplementationOnce(
            () => new Promise<{ camera: string }>((r) => { grant = r; }),
        );
        const { eventBus } = await mounted({ autoRecord: true }, false);
        await vi.waitFor(() => expect(camera.requestPermissions).toHaveBeenCalledTimes(1));
        apps.splice(0).forEach((a) => a.destroy());
        grant({ camera: "granted" });
        await new Promise((r) => setTimeout(r, 20));
        expect(recorder.initialize).not.toHaveBeenCalled();
        expect(recorder.startRecording).not.toHaveBeenCalled();
        expect(eventBus.trigger).toHaveBeenLastCalledWith(Events.NOTE_RECORDING, { kind: "video", active: false });
    });

    it("closed while the camera opens, the camera is released and nothing records", async () => {
        const release = heldOpen();
        const { eventBus } = await mounted({ autoRecord: true });
        apps.splice(0).forEach((a) => a.destroy());
        release();
        await vi.waitFor(() => expect(recorder.destroy).toHaveBeenCalledTimes(1));
        await new Promise((r) => setTimeout(r, 20));
        expect(recorder.startRecording).not.toHaveBeenCalled();
        expect(eventBus.trigger).toHaveBeenLastCalledWith(Events.NOTE_RECORDING, { kind: "video", active: false });
    });

    it("the page hidden once the camera opened, the deck's recording does not start", async () => {
        const release = heldOpen();
        const { eventBus } = await mounted({ autoRecord: true });
        Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "hidden" });
        release();
        await vi.waitFor(() =>
            expect(eventBus.trigger).toHaveBeenLastCalledWith(Events.NOTE_RECORDING, { kind: "video", active: false }),
        );
        expect(recorder.startRecording).not.toHaveBeenCalled();
    });

    it("the phone locked once the camera opened, the deck's recording does not start", async () => {
        const release = heldOpen();
        const { eventBus } = await mounted({ autoRecord: true });
        setPhoneLockSource(() => true);
        release();
        await vi.waitFor(() =>
            expect(eventBus.trigger).toHaveBeenLastCalledWith(Events.NOTE_RECORDING, { kind: "video", active: false }),
        );
        expect(recorder.startRecording).not.toHaveBeenCalled();
    });

    it("closing the camera while it records ends the deck's stop key", async () => {
        const { eventBus, handlers } = await mounted({ autoRecord: true });
        await vi.waitFor(() => expect(eventBus.trigger).toHaveBeenCalledTimes(1));
        apps.splice(0).forEach((a) => a.destroy());
        await vi.waitFor(() =>
            expect(eventBus.trigger).toHaveBeenLastCalledWith(Events.NOTE_RECORDING, { kind: "video", active: false }),
        );
        expect(handlers.get(Events.STREAMDECK_STOP_RECORDING)?.size ?? 0).toBe(0);
    });
});
