import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@capacitor/dialog", () => ({ Dialog: { alert: vi.fn() } }));
vi.mock("capacitor-voice-recorder", () => ({
    VoiceRecorder: {
        canDeviceVoiceRecord: vi.fn(async () => ({ value: true })),
        hasAudioRecordingPermission: vi.fn(async () => ({ value: true })),
        requestAudioRecordingPermission: vi.fn(async () => ({ value: true })),
        startRecording: vi.fn(async () => ({ value: true })),
        stopRecording: vi.fn(async () => ({ value: { path: "file:///a.m4a" } })),
    },
}));

import { VoiceRecorder as VoiceRecorderModule } from "capacitor-voice-recorder";
import { Events } from "../constants/events";
import { deckRecordingMayStart, requestAutoRecord, takeAutoRecord } from "../services/note/autoRecord";
import { setPhoneLockSource } from "../services/phoneLock";
import { NoteComponent } from "../components/note/note_component";
import { NoteEntryAudioComponent } from "../components/note_entry/audio/note_entry_audio_component";

const VoiceRecorder = vi.mocked(VoiceRecorderModule) as unknown as Record<string, ReturnType<typeof vi.fn>>;

function bus() {
    return { trigger: vi.fn(), addEventListener: vi.fn(), removeEventListener: vi.fn() };
}

afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    setPhoneLockSource(null);
});

describe("auto record requests", () => {
    it("a request is taken once", () => {
        requestAutoRecord("e1");
        expect(takeAutoRecord("e2")).toBe(false);
        expect(takeAutoRecord("e1")).toBe(true);
        expect(takeAutoRecord("e1")).toBe(false);
    });

    it("a deck recording may start only with the page visible and the phone unlocked", () => {
        let locked = false;
        setPhoneLockSource(() => locked);
        vi.stubGlobal("document", { visibilityState: "visible" });
        expect(deckRecordingMayStart()).toBe(true);
        locked = true;
        expect(deckRecordingMayStart()).toBe(false);
        locked = false;
        vi.stubGlobal("document", { visibilityState: "hidden" });
        expect(deckRecordingMayStart()).toBe(false);
    });
});

describe("the note's deck keys add an entry that records", () => {
    function note() {
        // Owl's suite stub: the component is built without a mount
        const c = Reflect.construct(NoteComponent, []) as Record<string, any>;
        const eventBus = bus();
        let n = 0;
        c.env = {
            eventBus,
            noteService: {
                entry: {
                    getNewAudioEntry: () => ({ id: `a${++n}`, type: "audio", params: { path: "" } }),
                    getNewVideoEntry: () => ({ id: `v${++n}`, type: "video", params: { path: "" } }),
                },
            },
        };
        c.state = { note: { entries: [] } };
        c.saveNoteData = vi.fn();
        c.scrollToLastEntry = vi.fn();
        return { c, eventBus };
    }

    it("recordAudio adds an audio entry asked to record; addAudio does not ask", () => {
        const { c } = note();
        c.addAudio();
        c.recordAudio();
        const [plain, recorded] = c.state.note.entries;
        expect(takeAutoRecord(plain.id)).toBe(false);
        expect(takeAutoRecord(recorded.id)).toBe(true);
        expect(c.saveNoteData).toHaveBeenCalledTimes(2);
    });

    it("recordVideo opens the camera asked to record; addVideo does not ask", () => {
        const { c, eventBus } = note();
        c.addVideo();
        c.recordVideo();
        const [plain, recorded] = c.state.note.entries;
        expect(eventBus.trigger.mock.calls).toEqual([
            [Events.OPEN_CAMERA, { entryId: plain.id, record: false }],
            [Events.OPEN_CAMERA, { entryId: recorded.id, record: true }],
        ]);
    });
});

describe("an audio entry says when it records, and stops on the deck's request", () => {
    function entry() {
        const c = Reflect.construct(NoteEntryAudioComponent, []) as Record<string, any>;
        const eventBus = bus();
        c.env = { eventBus };
        c.props = { id: "a1", params: { path: "" } };
        c.state = { isRecording: false };
        return { c, eventBus };
    }

    it("start and stop fire NOTE_RECORDING", async () => {
        const { c, eventBus } = entry();
        await c.startRecording();
        expect(c.state.isRecording).toBe(true);
        expect(eventBus.trigger).toHaveBeenLastCalledWith(Events.NOTE_RECORDING, { kind: "audio", active: true });
        await c.stopRecording();
        expect(eventBus.trigger.mock.calls).toEqual([
            [Events.NOTE_RECORDING, { kind: "audio", active: true }],
            [Events.NOTE_RECORDING, { kind: "audio", active: false }],
            [Events.SET_AUDIO_RECORDING, { entryId: "a1", path: "file:///a.m4a" }],
        ]);
    });

    it("the deck's audio stop ends the recording; a video stop or no recording does nothing", async () => {
        const { c, eventBus } = entry();
        await c.onDeckStop({ detail: { kind: "audio" } });
        expect(eventBus.trigger).not.toHaveBeenCalled();
        await c.startRecording();
        await c.onDeckStop({ detail: { kind: "video" } });
        expect(c.state.isRecording).toBe(true);
        await c.onDeckStop({ detail: { kind: "audio" } });
        expect(c.state.isRecording).toBe(false);
        expect(eventBus.trigger).toHaveBeenCalledWith(Events.SET_AUDIO_RECORDING, { entryId: "a1", path: "file:///a.m4a" });
    });

    it("a mount asked to record starts recording", async () => {
        const { c, eventBus } = entry();
        requestAutoRecord("a1");
        await c.startIfAsked();
        expect(c.state.isRecording).toBe(true);
        expect(eventBus.trigger).toHaveBeenCalledWith(Events.NOTE_RECORDING, { kind: "audio", active: true });
        const other = entry();
        await other.c.startIfAsked();
        expect(other.c.state.isRecording).toBe(false);
    });

    /** startRecording held until release() is called, as a permission dialog holds it. */
    function heldStart() {
        let release: (v: { value: boolean }) => void = () => {};
        const held = new Promise<{ value: boolean }>((r) => { release = r; });
        VoiceRecorder.startRecording.mockImplementationOnce(() => held);
        return () => release({ value: true });
    }

    it("the deck's key turns into a stop key before the recording starts", async () => {
        const { c, eventBus } = entry();
        const release = heldStart();
        requestAutoRecord("a1");
        const started = c.startIfAsked();
        expect(eventBus.trigger).toHaveBeenCalledWith(Events.NOTE_RECORDING, { kind: "audio", active: true });
        release();
        await started;
        expect(c.state.isRecording).toBe(true);
    });

    it("a deck stop while the recording starts ends it as soon as it runs", async () => {
        const { c, eventBus } = entry();
        const release = heldStart();
        requestAutoRecord("a1");
        const started = c.startIfAsked();
        await c.onDeckStop({ detail: { kind: "audio" } });
        release();
        await started;
        expect(c.state.isRecording).toBe(false);
        expect(VoiceRecorder.stopRecording).toHaveBeenCalledTimes(1);
        expect(eventBus.trigger).toHaveBeenLastCalledWith(Events.SET_AUDIO_RECORDING, { entryId: "a1", path: "file:///a.m4a" });
    });

    it("a request taken while the page is hidden records nothing and leaves the key alone", async () => {
        vi.stubGlobal("document", { visibilityState: "hidden" });
        const { c, eventBus } = entry();
        requestAutoRecord("a1");
        await c.startIfAsked();
        expect(VoiceRecorder.startRecording).not.toHaveBeenCalled();
        expect(c.state.isRecording).toBe(false);
        expect(eventBus.trigger).not.toHaveBeenCalled();
        expect(takeAutoRecord("a1")).toBe(false);
    });

    it("a request taken with the phone locked records nothing", async () => {
        setPhoneLockSource(() => true);
        const { c, eventBus } = entry();
        requestAutoRecord("a1");
        await c.startIfAsked();
        expect(VoiceRecorder.startRecording).not.toHaveBeenCalled();
        expect(eventBus.trigger).not.toHaveBeenCalled();
    });

    it("the page hidden during the permission checks starts no recorder and gives the key back", async () => {
        let visibility = "visible";
        vi.stubGlobal("document", { get visibilityState() { return visibility; } });
        let release: (v: { value: boolean }) => void = () => {};
        VoiceRecorder.hasAudioRecordingPermission.mockImplementationOnce(
            () => new Promise<{ value: boolean }>((r) => { release = r; }),
        );
        const { c, eventBus } = entry();
        requestAutoRecord("a1");
        const started = c.startIfAsked();
        await vi.waitFor(() => expect(VoiceRecorder.hasAudioRecordingPermission).toHaveBeenCalled());
        visibility = "hidden";
        release({ value: true });
        await started;
        expect(VoiceRecorder.startRecording).not.toHaveBeenCalled();
        expect(eventBus.trigger).toHaveBeenLastCalledWith(Events.NOTE_RECORDING, { kind: "audio", active: false });
    });

    it("the entry left while it records stops the recorder before giving the key back", async () => {
        const { c, eventBus } = entry();
        await c.startRecording();
        const order: string[] = [];
        VoiceRecorder.stopRecording.mockImplementationOnce(async () => {
            order.push("stop");
            return { value: { path: "file:///a.m4a" } };
        });
        eventBus.trigger.mockImplementation((name: string, p: { active?: boolean }) => {
            if (name === Events.NOTE_RECORDING) order.push(`active:${p.active}`);
        });
        await c.teardownRecording();
        expect(VoiceRecorder.stopRecording).toHaveBeenCalledTimes(1);
        expect(order).toEqual(["stop", "active:false"]);
        expect(c.state.isRecording).toBe(false);
    });

    it("the entry left during the permission checks starts no recorder", async () => {
        let release: (v: { value: boolean }) => void = () => {};
        VoiceRecorder.hasAudioRecordingPermission.mockImplementationOnce(
            () => new Promise<{ value: boolean }>((r) => { release = r; }),
        );
        const { c, eventBus } = entry();
        requestAutoRecord("a1");
        const started = c.startIfAsked();
        await vi.waitFor(() => expect(VoiceRecorder.hasAudioRecordingPermission).toHaveBeenCalled());
        await c.teardownRecording();
        release({ value: true });
        await started;
        expect(VoiceRecorder.startRecording).not.toHaveBeenCalled();
        expect(c.state.isRecording).toBe(false);
        expect(eventBus.trigger).toHaveBeenLastCalledWith(Events.NOTE_RECORDING, { kind: "audio", active: false });
    });

    it("the entry left while the recorder starts stops it as soon as it runs", async () => {
        const { c, eventBus } = entry();
        const release = heldStart();
        const started = c.startRecording();
        await vi.waitFor(() => expect(VoiceRecorder.startRecording).toHaveBeenCalled());
        await c.teardownRecording();
        release();
        await started;
        expect(VoiceRecorder.stopRecording).toHaveBeenCalledTimes(1);
        expect(c.state.isRecording).toBe(false);
        expect(eventBus.trigger).not.toHaveBeenCalledWith(Events.NOTE_RECORDING, { kind: "audio", active: true });
    });

    it("a start that fails or throws gives the deck's key back", async () => {
        const { c, eventBus } = entry();
        VoiceRecorder.startRecording.mockResolvedValueOnce({ value: false });
        requestAutoRecord("a1");
        await c.startIfAsked();
        expect(eventBus.trigger).toHaveBeenLastCalledWith(Events.NOTE_RECORDING, { kind: "audio", active: false });

        const other = entry();
        VoiceRecorder.startRecording.mockRejectedValueOnce(new Error("ALREADY_RECORDING"));
        requestAutoRecord("a1");
        await expect(other.c.startIfAsked()).resolves.toBeUndefined();
        expect(other.c.state.isRecording).toBe(false);
        expect(other.eventBus.trigger).toHaveBeenLastCalledWith(Events.NOTE_RECORDING, { kind: "audio", active: false });
    });
});
