/**
 * The call entry of a launch: when the app's activity was created by the
 * Answer of a call notification, the boot joins that call before anything
 * else it does after unlocking the database. The biometric unlock, the
 * database and its migrations come first (startApp); the call service is
 * then made alone, the screen set to the call, and its account's realtime
 * started ahead of the other accounts' (the offers wait for its bus, see
 * CallService.busReady). The rest of the boot — recoveries, services,
 * code style, reminders, tracks, the other accounts' realtime, the mount —
 * runs once the join is done, failed, or slower than
 * LAUNCH_ANSWER_WAIT_MS. A notice the call gives meanwhile has no screen
 * to show on yet; noticesAfterMount holds it until the root is mounted.
 */
import { parseCallId } from "../../../plugins/callPlugin";
import type { CallService } from "./callService";
import type { Timers } from "./callProtocol";

/** The longest the rest of the boot waits for a launch answer's join; the join goes on after it. */
export const LAUNCH_ANSWER_WAIT_MS = 10_000;

/** How a launch's answer came out: joined, none to take, ended without a call, or still joining. */
export type LaunchAnswerOutcome = "joined" | "none" | "failed" | "late";

export interface CallEntryDeps {
    /** The call id of the Answer that created the activity, given once (CallNative.takeLaunchAnswer). */
    takeLaunchAnswer(): Promise<string | null>;
    /** The app's call service, made and attached to the chat at its first use; the boot reuses it. */
    calls(): Pick<CallService, "answerChannel" | "snapshot">;
    /** Shows on the boot screen that the call is being joined. */
    showJoining(): void;
    /** Starts the account's realtime (its load, then its bus) alone. */
    startAccount(configId: string): void;
    navigate(url: string): void;
    /** The `[call]` timing lines; a no-op in production builds. */
    log(kind: string, data?: Record<string, unknown>): void;
    timers: Pick<Timers, "setTimeout" | "clearTimeout">;
}

/**
 * Takes the launch's answer and joins its call: "none" without one (the
 * boot goes on as it was), else "joined" once the call service holds the
 * call, "failed" once it ended without one (its notice says why), "late"
 * once LAUNCH_ANSWER_WAIT_MS passed. A native side that cannot give the
 * answer counts as none. The join's microphone check comes first, so the
 * account's realtime starts once the join is asked.
 */
export async function launchAnswer(deps: CallEntryDeps): Promise<LaunchAnswerOutcome> {
    let id: string | null;
    try {
        id = await deps.takeLaunchAnswer();
    } catch {
        return "none";
    }
    const target = id === null ? null : parseCallId(id);
    if (!target) return "none";
    deps.log("boot_join", { channelId: target.channelId });
    deps.showJoining();
    const calls = deps.calls();
    deps.navigate("/chat/call");
    const joined = calls.answerChannel(target.configId, target.channelId).then(() => "done" as const);
    deps.startAccount(target.configId);
    let timer: unknown = null;
    const late = new Promise<"late">((resolve) => {
        timer = deps.timers.setTimeout(() => resolve("late"), LAUNCH_ANSWER_WAIT_MS);
    });
    const first = await Promise.race([joined, late]);
    deps.timers.clearTimeout(timer);
    if (first === "late") return "late";
    const phase = calls.snapshot.phase;
    return phase === "idle" || phase === "ended" ? "failed" : "joined";
}

/** The gate of the call's notices: notice() shows or holds one, mounted() opens the gate. */
export interface NoticeGate<N> {
    notice(n: N): void;
    mounted(): void;
}

/**
 * The call's notices for `show`, held until mounted() is called: the
 * screens that show them (the call bar) subscribe as the root mounts, so a
 * notice given before, such as the microphone refused or the call over of
 * a launch answer, would reach no one. The last notice held is shown at
 * mounted(); each notice after it passes straight through.
 */
export function noticesAfterMount<N>(show: (n: N) => void): NoticeGate<N> {
    let open = false;
    let held: { n: N } | null = null;
    return {
        notice(n) {
            if (open) show(n);
            else held = { n };
        },
        mounted() {
            open = true;
            const last = held;
            held = null;
            if (last) show(last.n);
        },
    };
}
