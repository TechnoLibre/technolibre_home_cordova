import { onMounted, onPatched, onWillUnmount, useRef, xml } from "@odoo/owl";

import { blockBack } from "../../js/backGuard";
import { EnhancedComponent } from "../../js/enhancedComponent";
import { CALL_PATH, callsOf, followCall, initialsOf, snapshotOf } from "./chatCallView";
import { SheetFocus } from "./chatSheetFocus";

/** What the overlay shows: who calls, and whether the invitation rings silently. */
interface RingingView {
    avatar: string;
    text: string;
    silent: boolean;
}

/**
 * The ringing overlay, in the root: over every screen while a call rings
 * (« {name} vous appelle », « Sans sonnerie » when the invitation is
 * silenced), and while an invitation that arrived during another call
 * waits (« {name} appelle dans {channel} »). Android's notification shows
 * as well. Answer answers (for a waiting invitation, the running call is
 * hung up first, by the call service) and opens the call screen; Decline
 * declines. Shows nothing in a build without calls.
 *
 * The overlay lives in the root and stays mounted: after each render,
 * hold compares whether the panel shows with the last render. Once it
 * shows, the focus moves to the panel, even from the composer, so a
 * screen reader reads the dialog, and Android's back is blocked
 * (blockBack): it would navigate the screen under the overlay, which
 * stays up, and back is no answer to a call. Once it goes (release), the
 * focus returns where it was and back acts again.
 */
export class ChatCallRingingComponent extends EnhancedComponent {
    static template = xml`
    <t t-set="v" t-value="view()"/>
    <div t-if="v" class="chat-call-ringing" role="alertdialog" aria-modal="true" t-att-aria-label="v.text">
      <div class="chat-call-ringing__panel" tabindex="-1" t-ref="panel">
        <span class="chat-call-ringing__avatar" aria-hidden="true" t-esc="v.avatar"/>
        <p class="chat-call-ringing__text" t-esc="v.text"/>
        <p t-if="v.silent" class="chat-call-ringing__silent" t-esc="t('chat.call_silent')"/>
        <div class="chat-call-ringing__actions">
          <button type="button" class="chat-call-ringing__decline" t-on-click="onDecline" t-esc="t('chat.call_decline')"/>
          <button type="button" class="chat-call-ringing__answer" t-on-click="onAnswer" t-esc="t('chat.call_answer')"/>
        </div>
      </div>
    </div>`;

    private panel = useRef("panel");
    private focus = new SheetFocus();
    /** The release of Android's back while the panel shows; null while it does not. */
    private releaseBack: (() => void) | null = null;

    setup() {
        followCall(this, () => this.render());
        onMounted(() => this.hold());
        onPatched(() => this.hold());
        onWillUnmount(() => this.release());
    }

    /** Takes the focus and blocks back when the panel has just shown; gives both back when it has just gone. */
    private hold(): void {
        const panel = this.panel.el;
        if (panel && this.releaseBack === null) {
            this.releaseBack = blockBack();
            this.focus.take(panel, { always: true });
        } else if (!panel) {
            this.release();
        }
    }

    private release(): void {
        if (this.releaseBack === null) return;
        this.releaseBack();
        this.releaseBack = null;
        this.focus.give(this.panel.el);
    }

    /** The ringing call, else the invitation waiting during another call; null when neither. */
    view(): RingingView | null {
        const s = snapshotOf(this.env);
        if (s.phase === "ringing") {
            return { avatar: initialsOf(s.name), text: this.t("chat.call_incoming", { name: s.name }), silent: s.silent };
        }
        const busy = callsOf(this.env)?.busyInvite() ?? null;
        if (!busy) return null;
        return {
            avatar: initialsOf(busy.name),
            text: this.t("chat.call_busy_invite", { name: busy.name, channel: busy.channelName }),
            silent: false,
        };
    }

    onAnswer(): void {
        const calls = callsOf(this.env);
        if (!calls) return;
        void calls.answer();
        this.navigate(CALL_PATH);
    }

    onDecline(): void {
        void callsOf(this.env)?.decline();
    }
}
