// The m5 bench build switch: CALL_VOICE=1 at build time turns voice calls
// and the `[call]` timing lines on (the define __CALL_VOICE__,
// vite.config.ts); any other build, the suite's included (vitest.config.ts),
// keeps them off.
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CALL_BUILD, callVoiceBench } from "../services/chat/call/callKinds";
import { callDev, callLog } from "../services/chat/call/callWiring";
import { callVoiceBuild } from "../../vite.config";

const ROOT = resolve(__dirname, "../..");

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.resetModules();
});

describe("CALL_VOICE bench switch", () => {
    it("is on only for CALL_VOICE=1", () => {
        expect(callVoiceBuild({ CALL_VOICE: "1" })).toBe(true);
        expect(callVoiceBuild({})).toBe(false);
        expect(callVoiceBuild({ CALL_VOICE: "0" })).toBe(false);
        expect(callVoiceBuild({ CALL_VOICE: "true" })).toBe(false);
        expect(callVoiceBuild({ CALL_VOICE: "" })).toBe(false);
    });

    it("a normal build ships no voice call", () => {
        expect(callVoiceBench()).toBe(false);
        expect(CALL_BUILD).toEqual({ voice: false, video: false });
    });

    it("the bench build ships voice calls, never video", async () => {
        vi.stubGlobal("__CALL_VOICE__", true);
        vi.resetModules();
        const kinds = await import("../services/chat/call/callKinds");
        expect(kinds.callVoiceBench()).toBe(true);
        expect(kinds.CALL_BUILD).toEqual({ voice: true, video: false });
        expect(kinds.chatCallKinds({ peerConnection: true, serverMajor: 18 })).toEqual({ voice: true, video: false });
        expect(kinds.chatCallKinds({ peerConnection: true, serverMajor: 17 })).toEqual({ voice: false, video: false });
    });

    it("the call service's dev form follows the mode and the bench switch", () => {
        expect(callDev("production", false)).toBe(false);
        expect(callDev("development", false)).toBe(true);
        expect(callDev("production", true)).toBe(true);
        expect(callDev("production")).toBe(false);
    });

    it("a production-mode build logs no [call] line", () => {
        const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
        callLog(callDev("production"))("first_audio", { channelId: 7 });
        expect(log).not.toHaveBeenCalled();
        log.mockRestore();
    });

    it("the bench build logs the [call] timing lines in production mode", () => {
        vi.stubGlobal("__CALL_VOICE__", true);
        const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
        expect(callDev("production")).toBe(true);
        callLog(callDev("production"))("first_audio", { channelId: 7 });
        expect(log).toHaveBeenCalledTimes(1);
        const line = String(log.mock.calls[0][0]);
        expect(line).toMatch(/^\[call\] /);
        expect(JSON.parse(line.slice("[call] ".length))).toMatchObject({ kind: "first_audio", channelId: 7 });
        log.mockRestore();
    });

    it.each([
        ["without CALL_VOICE", undefined, "false"],
        ["with CALL_VOICE=1", "1", "true"],
    ])("Vite's config defines __CALL_VOICE__ %s", async (_name, value, expected) => {
        vi.stubEnv("CALL_VOICE", value);
        const { resolveConfig } = await import("vite");
        const config = await resolveConfig(
            { configFile: resolve(ROOT, "vite.config.ts"), mode: "production", logLevel: "silent" },
            "build",
            "production",
        );
        expect(config.define?.["__CALL_VOICE__"]).toBe(expected);
    }, 60_000);
});
