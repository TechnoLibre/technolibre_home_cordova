import { onMounted, onWillUnmount, useState, xml } from "@odoo/owl";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { callNative, type CallWatchStatus } from "../../../plugins/callPlugin";
import { chatPushNative, type PushHealth } from "../../../plugins/chatPushPlugin";
import { nativeSocketState, type NativeSocketState } from "../../../plugins/chatSocketPlugin";
import { type BusEvent, type BusState, KEEPALIVE_MS } from "../../../services/chat/chatBus";
import { busReportText, durationParts } from "../../../services/chat/chatBusReport";
import type { BusDiagnosticsRow } from "../../../services/chat/chatService";
import { HeadingComponent } from "../../heading/heading_component";
import { copyText } from "../reader/readerText";

/** How often the page reads the buses while it is shown. */
export const BUSES_REFRESH_MS = 1000;
/** Every how many refreshes the native sockets and the push service are read again. */
const NATIVE_EVERY = 5;

const NONE = "—";

const STATE_KEYS: Record<BusState, string> = {
	stopped: "chat_buses.state_stopped",
	connecting: "chat_buses.state_connecting",
	open: "chat_buses.state_open",
	backoff: "chat_buses.state_backoff",
	refused: "chat_buses.state_refused",
};

const EVENT_KEYS: Record<BusEvent["kind"], string> = {
	connect: "chat_buses.event_connect",
	open: "chat_buses.event_open",
	close: "chat_buses.event_close",
	frame_gap: "chat_buses.event_frame_gap",
	reauth: "chat_buses.event_reauth",
	stop: "chat_buses.event_stop",
	foreground: "chat_buses.event_foreground",
	background: "chat_buses.event_background",
};

const WATCH_STATE_KEYS: Record<CallWatchStatus["accounts"][number]["state"], string> = {
	page: "chat_buses.watch_state_page",
	native: "chat_buses.watch_state_native",
	stopped: "chat_buses.watch_state_stopped",
	waiting: "chat_buses.watch_state_waiting",
};

const WATCH_SOCKET_KEYS: Record<CallWatchStatus["accounts"][number]["socket"], string> = {
	open: "chat_buses.watch_socket_open",
	opening: "chat_buses.watch_socket_opening",
	none: "chat_buses.watch_socket_none",
};

const LISTENER_KEYS: Record<NativeSocketState["listeners"], string> = {
	none: "chat_buses.listeners_none",
	pending: "chat_buses.listeners_pending",
	ready: "chat_buses.listeners_ready",
};

interface Fact {
	key: string;
	label: string;
	value: string;
}

/**
 * Developer page « Bus temps réel », route `/options/chat-buses`, behind
 * developer mode (its row in the registry is debugOnly; gateDeveloperRoutes).
 *
 * It shows whether the app is in the foreground, then one block per chat
 * account (ChatService.busDiagnostics): its state, the websocket url,
 * open since, last frame (age and id), frames, reconnects, last close,
 * next attempt, stop reason, and whether its bus stays open in the
 * background (live call, call-capable account, or not); then its events,
 * newest first. Below, the native transport (nativeSocketState: listener
 * registration, routed ids, the plugin's own sockets), the native call
 * watch (CallNative.watchStatus: each voice account's owner, socket, bus
 * id and native rings) and the health of the chat's push service
 * (ChatPushNative.status: level, service, each ntfy server's last
 * contact, each account's last check).
 *
 * The buses are read every BUSES_REFRESH_MS while the page is mounted,
 * the source list and the native parts every NATIVE_EVERY reads, the
 * first one included; a read still running skips the next one.
 * « Copier le diagnostic » copies busReportText, server addresses
 * masked, and says whether the clipboard took it. Nothing is written to
 * the logs.
 */
export class OptionsChatBusesComponent extends EnhancedComponent {
	static template = xml`
    <div id="options-chat-buses-component" class="chat-buses">
      <HeadingComponent title="t('options.chat_buses')" breadcrumbs="breadcrumbs"/>
      <div class="chat-buses__body">
        <p class="chat-buses__intro" t-esc="t('chat_buses.intro')"/>
        <p class="chat-buses__app" role="status" t-esc="appLine()"/>
        <div class="chat-buses__copy-row">
          <button type="button" class="chat-buses__copy" aria-describedby="chat-buses-copy-hint" t-on-click="onCopy" t-esc="t('chat_buses.copy')"/>
          <span id="chat-buses-copy-hint" class="chat-buses__hint" t-esc="t('chat_buses.copy_hint')"/>
          <span t-if="state.copy" class="chat-buses__copied" role="status" t-esc="copyLine()"/>
        </div>
        <p t-if="state.loaded and !state.rows.length" class="chat-buses__empty" t-esc="t('chat_buses.none')"/>
        <section t-foreach="state.rows" t-as="row" t-key="row.configId" class="chat-buses__account" t-att-data-config-id="row.configId">
          <h2 class="chat-buses__label" t-esc="row.label"/>
          <dl class="chat-buses__facts">
            <t t-foreach="facts(row)" t-as="f" t-key="f.key">
              <dt t-esc="f.label"/>
              <dd t-att-data-fact="f.key" t-esc="f.value"/>
            </t>
          </dl>
          <h3 class="chat-buses__events-title" t-esc="t('chat_buses.events')"/>
          <ol class="chat-buses__events">
            <li t-if="!row.diag.events.length" class="chat-buses__empty" t-esc="t('chat_buses.no_events')"/>
            <li t-foreach="newestFirst(row)" t-as="e" t-key="e_index" t-att-data-event="e.kind" t-esc="eventLine(e)"/>
          </ol>
        </section>
        <section class="chat-buses__native">
          <h2 class="chat-buses__label" t-esc="t('chat_buses.native_title')"/>
          <ul class="chat-buses__lines">
            <li t-foreach="nativeLines()" t-as="line" t-key="line_index" t-esc="line"/>
          </ul>
        </section>
        <section class="chat-buses__call-watch">
          <h2 class="chat-buses__label" t-esc="t('chat_buses.watch_title')"/>
          <ul class="chat-buses__lines">
            <li t-foreach="watchLines()" t-as="line" t-key="line_index" t-esc="line"/>
          </ul>
        </section>
        <section class="chat-buses__push">
          <h2 class="chat-buses__label" t-esc="t('chat_buses.push_title')"/>
          <ul class="chat-buses__lines">
            <li t-foreach="pushLines()" t-as="line" t-key="line_index" t-esc="line"/>
          </ul>
        </section>
      </div>
    </div>
  `;

	static components = { HeadingComponent };

	declare state: {
		rows: BusDiagnosticsRow[];
		loaded: boolean;
		active: boolean | null;
		sockets: NativeSocketState | null;
		push: PushHealth | null;
		watch: CallWatchStatus | null;
		now: number;
		copy: "copied" | "failed" | null;
	};

	private timer: ReturnType<typeof setInterval> | null = null;
	private reading = false;
	private ticks = 0;
	private destroyed = false;

	setup() {
		this.state = useState({ rows: [], loaded: false, active: null, sockets: null, push: null, watch: null, now: Date.now(), copy: null });
		onMounted(() => {
			void this.refresh();
			this.timer = setInterval(() => void this.refresh(), BUSES_REFRESH_MS);
		});
		onWillUnmount(() => {
			this.destroyed = true;
			if (this.timer) clearInterval(this.timer);
			this.timer = null;
		});
	}

	get breadcrumbs(): Array<{ label: string; url: string }> {
		return [
			{ label: this.t("options.title"), url: "/options" },
			{ label: this.t("heading.developer"), url: "/options/developer" },
		];
	}

	/**
	 * Reads the buses, and every NATIVE_EVERY reads the source list (which
	 * decrypts the credentials) and the native parts too; skipped while a
	 * read runs.
	 */
	async refresh(): Promise<void> {
		if (this.reading || this.destroyed) return;
		this.reading = true;
		const withNative = this.ticks++ % NATIVE_EVERY === 0;
		try {
			const chat = this.chatService;
			const rows = await chat.busDiagnostics({ relist: withNative });
			const sockets = withNative ? await nativeSocketState() : this.state.sockets;
			const push = withNative ? await this.readPush() : this.state.push;
			const watch = withNative ? await this.readWatch() : this.state.watch;
			if (this.destroyed) return;
			Object.assign(this.state, { rows, loaded: true, active: chat.appState?.isActive() ?? null, sockets, push, watch, now: Date.now() });
		} catch (e) {
			console.warn("chat buses: diagnostics unreadable", e instanceof Error ? e.message : String(e));
		} finally {
			this.reading = false;
		}
	}

	private async readPush(): Promise<PushHealth | null> {
		if (!chatPushNative) return null;
		try {
			return await chatPushNative.status();
		} catch {
			return null;
		}
	}

	/** The native call watch; null off a device or when the plugin cannot say. */
	private async readWatch(): Promise<CallWatchStatus | null> {
		if (!callNative) return null;
		try {
			return await callNative.watchStatus();
		} catch {
			return null;
		}
	}

	async onCopy(): Promise<void> {
		const { rows, active, sockets, push, watch } = this.state;
		const text = busReportText({ now: Date.now(), appActive: active, rows, sockets, push, watch });
		this.state.copy = await copyText(text);
	}

	copyLine(): string {
		return this.t(this.state.copy === "copied" ? "chat_buses.copied" : "chat_buses.copy_failed");
	}

	appLine(): string {
		const active = this.state.active;
		if (active === null) return this.t("chat_buses.app_unknown");
		return this.t(active ? "chat_buses.app_foreground" : "chat_buses.app_background");
	}

	private ago(at: number | null): string {
		if (at === null || at <= 0) return NONE;
		const { n, unit } = durationParts(this.state.now - at);
		return this.t("chat_buses.ago", { n: String(n), unit });
	}

	facts(row: BusDiagnosticsRow): Fact[] {
		const d = row.diag;
		const kept = row.kept === "call" ? "chat_buses.kept_call" : row.kept === "call_capable" ? "chat_buses.kept_capable" : "chat_buses.kept_no";
		const next = d.nextAttemptAt === null ? NONE : (() => {
			const { n, unit } = durationParts(d.nextAttemptAt - this.state.now);
			return this.t("chat_buses.in", { n: String(n), unit });
		})();
		const fact = (key: string, labelKey: string, value: string): Fact => ({ key, label: this.t(labelKey), value });
		return [
			fact("state", "chat_buses.state", this.t(STATE_KEYS[d.state])),
			fact("kept", "chat_buses.kept", this.t(kept)),
			fact("url", "chat_buses.url", d.url || NONE),
			fact("open_since", "chat_buses.open_since", this.ago(d.openedAt)),
			fact("last_frame", "chat_buses.last_frame", d.lastFrameAt === null ? NONE : this.t("chat_buses.frame_value", { age: this.ago(d.lastFrameAt), id: String(d.lastFrameId) })),
			fact("frames", "chat_buses.frames", String(d.frames)),
			fact("reconnects", "chat_buses.reconnects", String(d.reconnects)),
			fact("last_close", "chat_buses.last_close", d.lastClose
				? this.t("chat_buses.close_value", { close: `${d.lastClose.code} ${d.lastClose.reason}`.trim(), age: this.ago(d.lastClose.at) })
				: NONE),
			fact("next_attempt", "chat_buses.next_attempt", next),
			fact("stopped_reason", "chat_buses.stopped_reason", d.stoppedReason ?? NONE),
		];
	}

	newestFirst(row: BusDiagnosticsRow): BusEvent[] {
		return [...row.diag.events].reverse();
	}

	eventLine(e: BusEvent): string {
		const what = e.kind === "frame_gap"
			? this.t(EVENT_KEYS.frame_gap, { s: String(KEEPALIVE_MS / 1000) })
			: this.t(EVENT_KEYS[e.kind]);
		return `${this.ago(e.at)} · ${what}${e.detail ? " · " + e.detail : ""}`;
	}

	private labelOf(configId: string): string {
		return this.state.rows.find((r) => r.configId === configId)?.label ?? configId;
	}

	nativeLines(): string[] {
		const s = this.state.sockets;
		if (!s) return [this.t("chat_buses.native_unreadable")];
		const lines = [
			this.t("chat_buses.listeners", { state: this.t(LISTENER_KEYS[s.listeners]) }),
			this.t("chat_buses.routed", { n: String(s.routed.length) }),
		];
		if (s.native === null) lines.push(this.t("chat_buses.native_unreadable"));
		else if (!s.native.length) lines.push(this.t("chat_buses.no_socket"));
		else {
			for (const socket of s.native) {
				lines.push(this.t("chat_buses.socket_line", {
					label: this.labelOf(socket.id),
					state: this.t(socket.open ? "chat_buses.socket_open" : "chat_buses.socket_opening"),
					bytes: String(socket.queueSize),
				}));
			}
		}
		return lines;
	}

	watchLines(): string[] {
		const w = this.state.watch;
		if (!w) return [this.t("chat_buses.watch_unreadable")];
		if (!w.accounts.length) return [this.t("chat_buses.watch_none")];
		return w.accounts.map((a) => this.t("chat_buses.watch_line", {
			label: this.labelOf(a.configId),
			state: this.t(WATCH_STATE_KEYS[a.state] ?? WATCH_STATE_KEYS.waiting),
			socket: this.t(WATCH_SOCKET_KEYS[a.socket] ?? WATCH_SOCKET_KEYS.none),
			floor: String(a.floor),
			ringing: String(a.ringing),
		}));
	}

	pushLines(): string[] {
		const h = this.state.push;
		if (!h) return [this.t("chat_buses.push_unreadable")];
		const lines = [
			this.t("chat_buses.push_level", { level: String(h.level), effective: String(h.effectiveLevel), mode: h.mode }),
			this.t(h.serviceAlive ? "chat_buses.push_service_alive" : "chat_buses.push_service_stopped"),
		];
		for (const n of h.ntfys) {
			lines.push(this.t("chat_buses.push_ntfy", { url: n.url, state: n.reason ? `${n.state} (${n.reason})` : n.state, age: this.ago(n.lastContactAt) }));
		}
		for (const a of h.accounts) {
			lines.push(this.t("chat_buses.push_account", { label: this.labelOf(a.configId), via: a.via, state: a.reason ? `${a.state} (${a.reason})` : a.state, age: this.ago(a.lastCheckAt) }));
		}
		return lines;
	}
}
