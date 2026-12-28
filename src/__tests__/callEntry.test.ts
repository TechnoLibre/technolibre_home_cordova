import { describe, expect, it } from "vitest";
import {
    LAUNCH_ANSWER_WAIT_MS, launchAnswer, noticesAfterMount, type CallEntryDeps,
} from "../services/chat/call/callEntry";
import type { CallSnapshot } from "../services/chat/call/callMachine";
import type { Timers } from "../services/chat/call/callProtocol";

const CALL = "acct-1/5";

/** Timers driven by hand: `tick()` runs what is due. */
function manualTimers() {
    let now = 0;
    const due = new Map<number, { at: number; fn: () => void }>();
    let next = 1;
    const timers: Timers = {
        setTimeout: (fn, ms) => {
            const h = next++;
            due.set(h, { at: now + ms, fn });
            return h;
        },
        clearTimeout: (h) => {
            due.delete(h as number);
        },
        now: () => now,
    };
    const tick = (ms: number) => {
        now += ms;
        for (const [h, t] of [...due.entries()]) {
            if (t.at <= now) {
                due.delete(h);
                t.fn();
            }
        }
    };
    return { timers, tick, pending: () => due.size };
}

const settle = async (): Promise<void> => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
};

/**
 * The deps of a launch: `order` records each step as it starts; the call
 * service's answerChannel resolves when `finish(phase)` runs, leaving the
 * call in `phase`.
 */
function launch(answer: string | null) {
    const order: string[] = [];
    const clock = manualTimers();
    let finish!: (phase: CallSnapshot["phase"]) => void;
    const snapshot = { phase: "idle" } as CallSnapshot;
    const calls = {
        snapshot,
        answerChannel(configId: string, channelId: number): Promise<void> {
            order.push(`answer ${configId}/${channelId}`);
            return new Promise<void>((resolve) => {
                finish = (phase) => {
                    snapshot.phase = phase;
                    resolve();
                };
            });
        },
    };
    let built = 0;
    const deps: CallEntryDeps = {
        takeLaunchAnswer: async () => {
            order.push("take");
            return answer;
        },
        calls: () => {
            built++;
            order.push("calls");
            return calls;
        },
        showJoining: () => order.push("step joining"),
        startAccount: (configId) => order.push(`realtime ${configId}`),
        navigate: (url) => order.push(`navigate ${url}`),
        log: (kind) => order.push(`log ${kind}`),
        timers: clock.timers,
    };
    return { deps, order, finish: (phase: CallSnapshot["phase"]) => finish(phase), clock, built: () => built };
}

describe("launchAnswer", () => {
    it("a launch answer joins before the rest of the boot", async () => {
        const l = launch(CALL);
        const boot = launchAnswer(l.deps).then((outcome) => {
            l.order.push(`rest (${outcome})`);
        });
        await settle();
        expect(l.order).toEqual([
            "take",
            "log boot_join",
            "step joining",
            "calls",
            "navigate /chat/call",
            "answer acct-1/5",
            "realtime acct-1",
        ]);
        // The join holds the boot
        l.finish("connecting");
        await boot;
        expect(l.order.at(-1)).toBe("rest (joined)");
        expect(l.built()).toBe(1);
        expect(l.clock.pending()).toBe(0);
    });

    it("no launch answer leaves the boot as it was", async () => {
        const l = launch(null);
        await expect(launchAnswer(l.deps)).resolves.toBe("none");
        expect(l.order).toEqual(["take"]);
        expect(l.built()).toBe(0);
    });

    it("an answer that is not a call id is ignored", async () => {
        const l = launch("not-a-call");
        await expect(launchAnswer(l.deps)).resolves.toBe("none");
        expect(l.order).toEqual(["take"]);
    });

    it("a native side that cannot give the answer leaves the boot as it was", async () => {
        const l = launch(CALL);
        l.deps.takeLaunchAnswer = async () => {
            throw new Error("ErplibreCall.takeLaunchAnswer: not implemented");
        };
        await expect(launchAnswer(l.deps)).resolves.toBe("none");
        expect(l.built()).toBe(0);
    });

    it("an answer that did not join lets the boot go on", async () => {
        const l = launch(CALL);
        const outcome = launchAnswer(l.deps);
        await settle();
        l.finish("idle");
        await expect(outcome).resolves.toBe("failed");
    });

    it("a join slower than LAUNCH_ANSWER_WAIT_MS lets the boot go on", async () => {
        const l = launch(CALL);
        const outcome = launchAnswer(l.deps);
        await settle();
        l.clock.tick(LAUNCH_ANSWER_WAIT_MS - 1);
        await settle();
        let done = false;
        void outcome.then(() => (done = true));
        await settle();
        expect(done).toBe(false);
        l.clock.tick(1);
        await expect(outcome).resolves.toBe("late");
    });

    it("a failed launch answer's notice reaches the screen after mount", async () => {
        const l = launch(CALL);
        const shown: string[] = [];
        const gate = noticesAfterMount<string>((n) => shown.push(n));
        const outcome = launchAnswer(l.deps);
        await settle();
        // The join ends without a call, its notice given before any screen listens
        gate.notice("mic_denied");
        l.finish("idle");
        await expect(outcome).resolves.toBe("failed");
        expect(shown).toEqual([]);
        gate.mounted();
        expect(shown).toEqual(["mic_denied"]);
        // Mounted: each notice shows at once, and none is shown twice
        gate.notice("missed");
        gate.mounted();
        expect(shown).toEqual(["mic_denied", "missed"]);
    });

    it("the boot screen names the join only when there is a call to join", async () => {
        const none = launch(null);
        await launchAnswer(none.deps);
        expect(none.order).not.toContain("step joining");
    });
});

describe("noticesAfterMount", () => {
    it("holds the last notice given before mount", () => {
        const shown: string[] = [];
        const gate = noticesAfterMount<string>((n) => shown.push(n));
        gate.notice("error");
        gate.notice("missed");
        gate.mounted();
        expect(shown).toEqual(["missed"]);
    });

    it("shows nothing at mount without a notice", () => {
        const shown: string[] = [];
        noticesAfterMount<string>((n) => shown.push(n)).mounted();
        expect(shown).toEqual([]);
    });
});
