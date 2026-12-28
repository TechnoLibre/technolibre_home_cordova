import { onMounted, onWillUnmount, useRef, xml } from "@odoo/owl";

import { EnhancedComponent } from "../../js/enhancedComponent";
import type { CallEndpoint } from "../../plugins/callPlugin";
import { chatSettings, setChatSettings } from "../../services/chat/chatSettings";
import { BackEntry } from "./chatBackEntry";
import { callsOf, followCall, noCall, snapshotOf } from "./chatCallView";
import { SheetFocus } from "./chatSheetFocus";

/** The label key of each kind of audio output; a Bluetooth one is named by its device. */
const ROUTE_KEYS: Record<CallEndpoint["kind"], string> = {
    earpiece: "chat.call_route_earpiece",
    speaker: "chat.call_route_speaker",
    wired: "chat.call_route_wired",
    bluetooth: "chat.call_route_bluetooth",
};

/**
 * « Paramètres de l'appel », a sheet over the window (the thread's header
 * action, the call screen's « Sortie audio »). During a call: the audio
 * outputs Telecom lists, the current one marked, a tap asking Telecom for
 * another; the ICE servers of the call, the server's rows or, without any
 * once joined, Odoo's default Google STUN. Always: « Toujours sonner pour
 * les appels », kept in the chat settings (alwaysRingCalls), which the call
 * service reads at each invitation. The sheet has its own history entry
 * (BackEntry): Android's back closes it, then onClose comes.
 */
export class ChatCallSettingsComponent extends EnhancedComponent {
    static props = { onClose: Function };

    static template = xml`
    <div class="chat-sheet chat-sheet--fixed" t-on-pointerdown.self="onShadeDown" t-on-click.self="onShade">
      <div class="chat-sheet__panel chat-call-settings" role="dialog" aria-modal="true" tabindex="-1" t-ref="panel"
           t-att-aria-label="t('chat.header_call_settings')">
        <h3 class="chat-call-settings__title" t-esc="t('chat.header_call_settings')"/>
        <section class="chat-call-settings__section">
          <h4 class="chat-call-settings__heading" t-esc="t('chat.call_route')"/>
          <div t-if="inCall() and routes().length" class="chat-call-settings__routes" role="radiogroup"
               t-att-aria-label="t('chat.call_route')">
            <button t-foreach="routes()" t-as="r" t-key="r.id" type="button" role="radio" class="chat-call-settings__route"
                    t-att-class="{'chat-call-settings__route--on': r.id === current()}"
                    t-att-aria-checked="r.id === current() ? 'true' : 'false'"
                    t-on-click="() => this.onRoute(r.id)" t-esc="routeLabel(r)"/>
          </div>
          <p t-else="" class="chat-call-settings__routes-idle" t-esc="t('chat.call_routes_idle')"/>
        </section>
        <section class="chat-call-settings__section">
          <label class="chat-call-settings__always-ring">
            <input type="checkbox" t-att-checked="alwaysRing()" t-on-change="onAlwaysRing"/>
            <span t-esc="t('chat.call_always_ring')"/>
          </label>
          <p class="chat-call-settings__hint" t-esc="t('chat.call_always_ring_hint')"/>
        </section>
        <section t-if="joined()" class="chat-call-settings__section chat-call-settings__ice">
          <h4 class="chat-call-settings__heading" t-esc="t('chat.call_ice')"/>
          <ul t-if="iceUrls().length" class="chat-call-settings__ice-list">
            <li t-foreach="iceUrls()" t-as="u" t-key="u_index" t-esc="u"/>
          </ul>
          <p t-else="" class="chat-call-settings__ice-default" t-esc="t('chat.call_ice_default')"/>
        </section>
        <button type="button" class="chat-menu__item chat-menu__close" t-on-click="() => this.close()" t-esc="t('chat.menu_close')"/>
      </div>
    </div>`;

    private panel = useRef("panel");
    private entry!: BackEntry;
    private focus = new SheetFocus();
    /** The press on the shade started there (not the tap that opened the sheet). */
    shadeDown = false;
    private _onKey = (ev: KeyboardEvent) => {
        if (ev.key === "Escape") this.close();
    };

    setup() {
        this.entry = new BackEntry("chatCallSettings", () => this.props.onClose());
        followCall(this, () => this.render());
        onMounted(() => {
            this.entry.open();
            document.addEventListener("keydown", this._onKey);
            this.focus.take(this.panel.el);
        });
        onWillUnmount(() => {
            document.removeEventListener("keydown", this._onKey);
            this.entry.dispose();
            this.focus.give(this.panel.el);
        });
    }

    inCall(): boolean {
        return !noCall(snapshotOf(this.env));
    }

    /** Joined: the call has its own session on the server, and its ICE servers are known. */
    joined(): boolean {
        const s = snapshotOf(this.env);
        return !noCall(s) && s.selfSessionId !== null;
    }

    routes(): CallEndpoint[] {
        return callsOf(this.env)?.endpoints ?? [];
    }

    current(): string | null {
        return callsOf(this.env)?.endpoint ?? null;
    }

    routeLabel(r: CallEndpoint): string {
        if (r.kind === "bluetooth" && r.name) return r.name;
        return this.t(ROUTE_KEYS[r.kind]);
    }

    onRoute(id: string): void {
        callsOf(this.env)?.requestEndpoint(id);
    }

    alwaysRing(): boolean {
        return chatSettings().alwaysRingCalls;
    }

    onAlwaysRing(ev: Event): void {
        const on = (ev.target as HTMLInputElement).checked;
        setChatSettings({ ...chatSettings(), alwaysRingCalls: on });
        this.render();
    }

    /** Every url of the server's ICE rows of the call, in order; none when Odoo's default is used. */
    iceUrls(): string[] {
        const rows = callsOf(this.env)?.iceServersInUse() ?? [];
        return rows.flatMap((r) => (Array.isArray(r.urls) ? r.urls : [r.urls]));
    }

    onShadeDown(): void {
        this.shadeDown = true;
    }

    /** A tap on the shade closes, when the press started there. */
    onShade(): void {
        if (this.shadeDown) this.close();
        this.shadeDown = false;
    }

    close(): void {
        this.entry.close();
    }
}
