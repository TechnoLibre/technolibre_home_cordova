import { onMounted, onPatched, onWillUnmount, useState, xml } from "@odoo/owl";

import { EnhancedComponent } from "../../js/enhancedComponent";
import { Events } from "../../constants/events";
import type { CallSnapshot } from "../../services/chat/call/callMachine";
import {
    CALL_PATH, callClock, callDuration, callsOf, followCall, noCall, phaseKey, snapshotOf, type CallBarNotice,
} from "./chatCallView";

/** How long a message of the call stays under the bar. */
export const CALL_NOTICE_MS = 6000;

/** The class the bar puts on <body> while it shows: #main and the messages then start below it (chat_call_bar_component.scss). */
export const CALL_BAR_SHOWN = "chat-call-bar-shown";

/**
 * The text key of each message the bar shows; an invitation during a call
 * shows in the ringing overlay instead. A missed call without a name
 * reads chat.call_missed_unnamed instead (showNotice).
 */
const NOTICE_KEYS: Partial<Record<CallBarNotice["what"], string>> = {
    missed: "chat.call_missed",
    kicked: "chat.call_kicked",
    sfu: "chat.call_sfu_unsupported",
    mic_denied: "chat.call_mic_denied",
    error: "chat.call_error",
    already_in_call: "chat.call_already_running",
};

/**
 * The call bar, in the root after `<main>`: during a call, outside the call
 * screen and while the call does not ring (the ringing overlay is shown
 * then), it names the call with its status or its duration, and offers
 * mute and hang up; a tap on the name opens the call screen. While it
 * shows, <body> carries CALL_BAR_SHOWN, so #main starts below the bar
 * rather than behind it. The current path is read at each navigation and
 * each back. Under it, in a live region, each message of the call
 * (missed, continued elsewhere, SFU, microphone refused, failure, another
 * call already running) shows for CALL_NOTICE_MS, or until ✕. A missed
 * call names the call the message carries, or no one when it carries no
 * name. Shows nothing in a build without calls.
 */
export class ChatCallBarComponent extends EnhancedComponent {
    static template = xml`
    <div class="chat-call-region">
      <div t-if="shown()" class="chat-call-bar" role="region" t-att-aria-label="t('chat.call_bar')">
        <button type="button" class="chat-call-bar__open" t-att-title="t('chat.call_open')" t-on-click="onOpen">
          <span class="chat-call-bar__icon" aria-hidden="true">📞</span>
          <span class="chat-call-bar__name" t-esc="call().name"/>
          <span class="chat-call-bar__status" t-esc="status()"/>
        </button>
        <button type="button" class="chat-call-bar__mute"
                t-att-aria-label="call().muted ? t('chat.call_unmute') : t('chat.call_mute')"
                t-att-title="call().muted ? t('chat.call_unmute') : t('chat.call_mute')"
                t-on-click="onMute" t-esc="call().muted ? '🔇' : '🎤'"/>
        <button type="button" class="chat-call-bar__hangup" t-att-aria-label="t('chat.call_hangup')"
                t-att-title="t('chat.call_hangup')" t-on-click="onHangup">✆</button>
      </div>
      <div class="chat-call-notice-region" role="status" aria-live="polite">
        <div t-if="state.notice" class="chat-call-notice">
          <span class="chat-call-notice__text" t-esc="state.notice"/>
          <button type="button" class="chat-call-notice__close" t-att-aria-label="t('aria.close_notification')"
                  t-on-click="closeNotice">✕</button>
        </div>
      </div>
    </div>`;

    private noticeTimer: ReturnType<typeof setTimeout> | null = null;
    private ticker: ReturnType<typeof setInterval> | null = null;
    private readonly onPath = () => {
        this.state.path = window.location.pathname;
    };

    setup() {
        this.state = useState({ path: window.location.pathname, notice: "", tick: 0 });
        followCall(this, () => this.changed(), (n) => this.showNotice(n as CallBarNotice));
        onPatched(() => this.markBody());
        onMounted(() => {
            this.markBody();
            this.eventBus.addEventListener(Events.ROUTER_NAVIGATION, this.onPath);
            window.addEventListener("popstate", this.onPath);
            // The duration moves on each second while the bar shows it
            this.ticker = setInterval(() => {
                if (this.shown() && this.call().everActive) this.state.tick++;
            }, 1000);
        });
        onWillUnmount(() => {
            this.eventBus.removeEventListener(Events.ROUTER_NAVIGATION, this.onPath);
            window.removeEventListener("popstate", this.onPath);
            if (this.ticker !== null) clearInterval(this.ticker);
            this.closeNotice();
            document.body.classList.remove(CALL_BAR_SHOWN);
        });
    }

    /** The call as the service last left it; idle in a build without calls. */
    call(): CallSnapshot {
        return snapshotOf(this.env);
    }

    shown(): boolean {
        const s = this.call();
        return !noCall(s) && s.phase !== "ringing" && this.state.path !== CALL_PATH;
    }

    /** The call's status, or its duration once a peer was up. */
    status(): string {
        void this.state.tick;
        const s = this.call();
        const key = phaseKey(s);
        if (key) return this.t(key);
        const since = callClock.since(s, Date.now());
        return since === null ? "" : callDuration(Date.now() - since);
    }

    onOpen(): void {
        this.navigate(CALL_PATH);
    }

    onMute(): void {
        callsOf(this.env)?.setMuted(!this.call().muted);
    }

    onHangup(): void {
        void callsOf(this.env)?.hangup();
    }

    closeNotice(): void {
        if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
        this.noticeTimer = null;
        this.state.notice = "";
    }

    /** Puts CALL_BAR_SHOWN on <body> while the bar shows, and takes it off once it does not. */
    private markBody(): void {
        document.body.classList.toggle(CALL_BAR_SHOWN, this.shown());
    }

    private changed(): void {
        callClock.since(this.call(), Date.now());
        this.render();
    }

    private showNotice(n: CallBarNotice | null | undefined): void {
        const key = n ? NOTICE_KEYS[n.what] : undefined;
        if (!n || !key) return;
        this.closeNotice();
        this.state.notice = n.what === "missed" && !n.name
            ? this.t("chat.call_missed_unnamed")
            : this.t(key, { name: n.name ?? "" });
        this.noticeTimer = setTimeout(() => this.closeNotice(), CALL_NOTICE_MS);
    }
}
