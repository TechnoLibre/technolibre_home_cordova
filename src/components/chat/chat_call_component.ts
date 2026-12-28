import { onMounted, onWillUnmount, useState, xml } from "@odoo/owl";

import { EnhancedComponent } from "../../js/enhancedComponent";
import type { CallSnapshot } from "../../services/chat/call/callMachine";
import type { PeerStats } from "../../services/chat/call/callMesh";
import type { RtcSession } from "../../services/chat/call/callProtocol";
import { HeadingComponent } from "../heading/heading_component";
import { ChatCallSettingsComponent } from "./chat_call_settings_component";
import { callClock, callDuration, callsOf, followCall, initialsOf, noCall, phaseKey, snapshotOf } from "./chatCallView";

/** How often the screen reads each peer's audio counters to rate its link. */
export const QUALITY_MS = 2000;
/**
 * The audio packets a peer sends in QUALITY_MS on a good link: Opus sends 50
 * per second, so 80 in 2 s allows for a fifth lost or late.
 */
export const QUALITY_GOOD_PACKETS = 80;

export type LinkQuality = "good" | "poor";

/** A peer's link between two reads of its counters: good from QUALITY_GOOD_PACKETS received; null without a first read. */
export function qualityOf(prev: PeerStats | undefined, next: PeerStats): LinkQuality | null {
    if (!prev) return null;
    return next.inPackets - prev.inPackets >= QUALITY_GOOD_PACKETS ? "good" : "poor";
}

/** One other participant as the screen lists them. */
interface PersonView {
    id: number;
    name: string;
    initials: string;
    muted: boolean;
    deaf: boolean;
    quality: LinkQuality | null;
}

/**
 * The call screen (/chat/call): the call's name, its status (« Appel… »,
 * « Connexion… », on hold) or its duration once a peer was up, a banner
 * while it reconnects (its live region stays in the page, so a screen
 * reader announces the banner as it appears), the other participants with
 * their mute, their sound off, and their link's quality, read every
 * QUALITY_MS from the peers' audio counters; then mute, named by what a
 * tap does (« Couper le micro », « Activer le micro »), « Sortie audio »
 * (the call settings) and hang up. Once the call is over the screen says
 * so and leads back to the call's conversation. In a build without calls
 * it shows « Aucun appel ».
 */
export class ChatCallComponent extends EnhancedComponent {
    static components = { HeadingComponent, ChatCallSettingsComponent };

    static template = xml`
    <div id="chat-call" class="chat-call">
      <HeadingComponent title="t('chat.call_title')"/>
      <t t-set="s" t-value="call()"/>
      <div t-if="noCall(s)" class="chat-call__over">
        <p class="chat-call__none" t-esc="state.last ? t('chat.call_ended') : t('chat.call_none')"/>
        <button t-if="state.last" type="button" class="chat-call__back" t-on-click="onBack" t-esc="t('chat.call_back')"/>
      </div>
      <t t-else="">
        <div class="chat-call__banner-region" role="status" aria-live="polite">
          <div t-if="s.phase === 'reconnecting'" class="chat-call__banner" t-esc="t('chat.call_reconnecting')"/>
        </div>
        <div class="chat-call__head">
          <span class="chat-call__avatar" aria-hidden="true" t-esc="initials(s.name)"/>
          <h2 class="chat-call__name" t-esc="s.name"/>
          <p class="chat-call__status" t-esc="status(s)"/>
        </div>
        <ul t-if="people().length" class="chat-call__people" t-att-aria-label="t('chat.call_people')">
          <li t-foreach="people()" t-as="p" t-key="p.id" class="chat-call__person">
            <span class="chat-call__person-avatar" aria-hidden="true" t-esc="p.initials"/>
            <span class="chat-call__person-name" t-esc="p.name"/>
            <span t-if="p.muted" class="chat-call__person-muted" role="img" t-att-aria-label="t('chat.call_person_muted')">🔇</span>
            <span t-if="p.deaf" class="chat-call__person-deaf" role="img" t-att-aria-label="t('chat.call_person_deaf')">🔈</span>
            <span t-if="p.quality" class="chat-call__person-quality" t-att-class="'chat-call__person-quality--' + p.quality"
                  t-esc="t('chat.call_quality_' + p.quality)"/>
          </li>
        </ul>
        <div class="chat-call__controls">
          <button type="button" class="chat-call__mute" t-att-class="{'chat-call__mute--on': s.muted}" t-on-click="onMute">
            <span class="chat-call__control-icon" aria-hidden="true" t-esc="s.muted ? '🔇' : '🎤'"/>
            <span t-esc="s.muted ? t('chat.call_unmute') : t('chat.call_mute')"/>
          </button>
          <button type="button" class="chat-call__route" t-on-click="onRoute">
            <span class="chat-call__control-icon" aria-hidden="true">🔊</span>
            <span t-esc="t('chat.call_route')"/>
          </button>
          <button type="button" class="chat-call__hangup" t-on-click="onHangup">
            <span class="chat-call__control-icon" aria-hidden="true">✆</span>
            <span t-esc="t('chat.call_hangup')"/>
          </button>
        </div>
      </t>
      <ChatCallSettingsComponent t-if="state.settings" onClose.bind="closeSettings"/>
    </div>`;

    readonly noCall = noCall;
    /** Each peer's counters at the last read, then its rating. */
    private lastStats = new Map<number, PeerStats>();
    private qualityTimer: ReturnType<typeof setInterval> | null = null;
    private ticker: ReturnType<typeof setInterval> | null = null;

    setup() {
        this.state = useState({
            settings: false,
            tick: 0,
            quality: {} as Record<number, LinkQuality>,
            /** The call shown before it ended: its account and channel, for « Retour à la conversation ». */
            last: null as { configId: string; channelId: number } | null,
        });
        this.remember(this.call());
        followCall(this, () => {
            this.remember(this.call());
            this.render();
        });
        onMounted(() => {
            this.qualityTimer = setInterval(() => void this.pollQuality(), QUALITY_MS);
            this.ticker = setInterval(() => {
                if (this.call().everActive) this.state.tick++;
            }, 1000);
        });
        onWillUnmount(() => {
            if (this.qualityTimer !== null) clearInterval(this.qualityTimer);
            if (this.ticker !== null) clearInterval(this.ticker);
        });
    }

    call(): CallSnapshot {
        return snapshotOf(this.env);
    }

    initials(name: string): string {
        return initialsOf(name);
    }

    /** The call's status, or its duration once a peer was up. */
    status(s: CallSnapshot): string {
        void this.state.tick;
        const key = phaseKey(s);
        if (key) return this.t(key);
        const since = callClock.since(s, Date.now());
        return since === null ? "" : callDuration(Date.now() - since);
    }

    /** The other sessions of the call's channel, in arrival order; the own one left out. */
    people(): PersonView[] {
        const s = this.call();
        const calls = callsOf(this.env);
        if (!calls || noCall(s)) return [];
        return calls.sessions(s.configId!, s.channelId!)
            .filter((r: RtcSession) => r.sessionId !== s.selfSessionId)
            .map((r: RtcSession) => ({
                id: r.sessionId,
                name: r.name,
                initials: initialsOf(r.name),
                muted: r.isSelfMuted === true,
                deaf: r.isDeaf === true,
                quality: this.state.quality[r.sessionId] ?? null,
            }));
    }

    /** Reads each peer's audio counters and rates its link against the previous read (qualityOf). */
    async pollQuality(): Promise<void> {
        const calls = callsOf(this.env);
        if (!calls || noCall(this.call())) {
            this.lastStats.clear();
            this.state.quality = {};
            return;
        }
        const stats = await calls.peerStats().catch(() => new Map<number, PeerStats>());
        const quality: Record<number, LinkQuality> = {};
        for (const [id, next] of stats) {
            const q = qualityOf(this.lastStats.get(id), next);
            if (q) quality[id] = q;
        }
        this.lastStats = new Map(stats);
        this.state.quality = quality;
    }

    onMute(): void {
        callsOf(this.env)?.setMuted(!this.call().muted);
    }

    onRoute(): void {
        this.state.settings = true;
    }

    closeSettings(): void {
        this.state.settings = false;
    }

    onHangup(): void {
        void callsOf(this.env)?.hangup();
    }

    /** « Retour à la conversation »: the conversation of the call that ended. */
    onBack(): void {
        const last = this.state.last;
        if (last) this.navigate("/chat/" + encodeURIComponent(last.configId) + "/" + last.channelId);
    }

    private remember(s: CallSnapshot): void {
        if (noCall(s)) return;
        const last = this.state.last;
        if (last?.configId !== s.configId || last?.channelId !== s.channelId) {
            this.state.last = { configId: s.configId!, channelId: s.channelId! };
        }
    }
}
