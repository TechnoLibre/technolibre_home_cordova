import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isSilenced } from "../services/chat/call/callService";

/** One row of the table CallSilenceTest (JUnit) runs through the native CallSilence. */
interface SilenceCase {
    name: string;
    muteUntilDt: string | null;
    globalMuteUntil: string | null;
    nowMs: number;
    minuteOfDay: number;
    quiet: { on: boolean; from: number; to: number };
    alwaysRing: boolean;
    silent: boolean;
}

const TABLE = resolve(dirname(fileURLToPath(import.meta.url)), "fixtures", "call", "silence_cases.json");
const cases = JSON.parse(readFileSync(TABLE, "utf-8")) as SilenceCase[];

/** The instant nowMs whose local hour and minute are minuteOfDay, whatever the test machine's zone. */
function at(nowMs: number, minuteOfDay: number): Date {
    const d = new Date(nowMs);
    d.getHours = () => Math.floor(minuteOfDay / 60);
    d.getMinutes = () => minuteOfDay % 60;
    return d;
}

describe("isSilenced over the shared silence table", () => {
    it("holds more than twenty cases", () => {
        expect(cases.length).toBeGreaterThan(20);
    });

    it.each(cases.map((c) => [c.name, c] as const))("%s", (_name, c) => {
        expect(isSilenced({
            muteUntilDt: c.muteUntilDt,
            globalMuteUntil: c.globalMuteUntil,
            now: at(c.nowMs, c.minuteOfDay),
            quiet: c.quiet,
            alwaysRing: c.alwaysRing,
        })).toBe(c.silent);
    });
});
