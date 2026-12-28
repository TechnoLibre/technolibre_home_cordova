/**
 * The native mirror of what an invitation needs to ring while no page
 * listens (ErplibreCall.watch, CallWatchConfig): the voice accounts, their
 * sessions, their conversations and the page's silent rules, read from the
 * chat's cache. Native code keeps it in memory only; it watches the bus of
 * these accounts once the page's sockets are gone.
 *
 * CallWatchMirror sends the config when it differs from the last one sent
 * (the session id included, so a fresh session reaches native code):
 * changed() debounces WATCH_DEBOUNCE_MS, flush() sends at once. Sends run
 * one after the other, in call order; a refused send is sent again at the
 * next change. Its log lines carry counts only, never a session, a server
 * or a name.
 */
import type { ChatRepository } from "../chatRepository";
import { displayNameOf } from "../chatNames";
import type { CallLabels, CallWatchAccount, CallWatchChannel, CallWatchConfig } from "../../../plugins/callPlugin";
import type { Timers } from "./callProtocol";

/** How long changed() waits for more changes before it sends. */
export const WATCH_DEBOUNCE_MS = 1000;

/** What the config is read from. */
export interface CallWatchSource {
    /** The voice accounts to watch. */
    accounts(): string[];
    /** The account's session as stored, null when none is stored: the mirror never logs in. */
    session(configId: string): Promise<{ odooUrl: string; database: string; sessionId: string } | null>;
    repo: Pick<ChatRepository, "channels" | "members" | "partners" | "sourceState" | "pushRow">;
    /** The « Autoriser http » option. */
    allowHttp(): boolean;
    /** The chat setting alwaysRingCalls. */
    alwaysRing(): boolean;
    labels(): CallLabels;
    /** The language names are formatted in (displayNameOf). */
    locale(): string;
}

/**
 * The config of the source's accounts, sorted by id, an account without a
 * stored session left out. A chat or a group carries its name as the list
 * shows it and the own member; a public channel carries its type only,
 * since it never rings.
 */
export async function buildCallWatchConfig(s: CallWatchSource): Promise<CallWatchConfig> {
    const accounts: CallWatchAccount[] = [];
    for (const configId of [...s.accounts()].sort()) {
        const session = await s.session(configId).catch(() => null);
        if (!session) continue;
        const [state, row, channels, partners] = await Promise.all([
            s.repo.sourceState(configId),
            s.repo.pushRow(configId),
            s.repo.channels(configId),
            s.repo.partners(configId),
        ]);
        const byId = new Map(partners.map((p) => [p.partnerId, p]));
        const self = state.selfPartnerId;
        const list: CallWatchChannel[] = [];
        for (const ch of [...channels].sort((a, b) => a.channelId - b.channelId)) {
            if (ch.channelType === "channel") {
                list.push({ id: ch.channelId, type: "channel", name: "", muteUntilDt: null, memberId: null });
                continue;
            }
            const members = await s.repo.members(configId, ch.channelId);
            const own = self === null ? undefined : members.find((m) => m.partnerId === self && m.memberId > 0);
            list.push({
                id: ch.channelId,
                type: ch.channelType,
                name: displayNameOf(ch, members, byId, self, s.locale()),
                muteUntilDt: ch.muteUntilDt,
                memberId: own?.memberId ?? null,
            });
        }
        const seenAt = state.busSeenAt === null ? NaN : Date.parse(state.busSeenAt);
        accounts.push({
            configId,
            odooUrl: session.odooUrl,
            database: session.database,
            sessionId: session.sessionId,
            wsVersion: state.wsVersion,
            selfPartnerId: self,
            globalMuteUntil: state.globalMuteUntil,
            quiet: { on: row.quietOn, from: row.quietFrom, to: row.quietTo },
            alwaysRing: s.alwaysRing(),
            lastBusId: state.lastBusId,
            busSeenAt: Number.isFinite(seenAt) ? seenAt : 0,
            allowHttp: s.allowHttp(),
            channels: list,
        });
    }
    return { accounts, labels: s.labels() };
}

export interface CallWatchMirrorDeps {
    build(): Promise<CallWatchConfig>;
    send(config: CallWatchConfig): Promise<void>;
    timers: Pick<Timers, "setTimeout" | "clearTimeout">;
    log(kind: string, data?: Record<string, unknown>): void;
}

export class CallWatchMirror {
    private timer: unknown = null;
    /** The config last sent, as JSON; null before the first send and after a refused one. */
    private sent: string | null = null;
    private chain: Promise<void> = Promise.resolve();
    private stops: (() => void)[] = [];

    constructor(private d: CallWatchMirrorDeps) {}

    /** Runs stop at dispose(): the unsubscribe of what calls changed() or flush(). */
    onDispose(stop: () => void): void {
        this.stops.push(stop);
    }

    /** Stops following its sources and drops a pending debounce; a send in progress ends. */
    dispose(): void {
        if (this.timer !== null) {
            this.d.timers.clearTimeout(this.timer);
            this.timer = null;
        }
        for (const stop of this.stops.splice(0)) stop();
    }

    /** Something the config is read from changed: sends WATCH_DEBOUNCE_MS after the last change. */
    changed(): void {
        if (this.timer !== null) this.d.timers.clearTimeout(this.timer);
        this.timer = this.d.timers.setTimeout(() => {
            this.timer = null;
            void this.flush();
        }, WATCH_DEBOUNCE_MS);
    }

    /** Reads and sends the config now, after the sends already queued; drops a pending debounce. */
    flush(): Promise<void> {
        if (this.timer !== null) {
            this.d.timers.clearTimeout(this.timer);
            this.timer = null;
        }
        this.chain = this.chain.then(() => this.sendNow());
        return this.chain;
    }

    private async sendNow(): Promise<void> {
        let config: CallWatchConfig;
        try {
            config = await this.d.build();
        } catch {
            this.d.log("watch_failed", { step: "read" });
            return;
        }
        const digest = JSON.stringify(config);
        if (digest === this.sent) return;
        try {
            await this.d.send(config);
            this.sent = digest;
            this.d.log("watch_sent", { accounts: config.accounts.length });
        } catch {
            this.sent = null;
            this.d.log("watch_failed", { step: "send" });
        }
    }
}
