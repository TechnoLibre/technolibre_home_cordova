import { App } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";

import { nativeTransport } from "../../plugins/chatSocketPlugin";
import type { AppService, ApplicationsChange } from "../appService";
import { CALL_BUILD, chatCallKinds, type CallKinds } from "./call/callKinds";
import type { ChatService } from "./chatService";

/**
 * Ties the chat's realtime to the app state and to the application list:
 * the buses run while the app is in the foreground; going to the
 * background stops every bus but those callKeep() names, which stay open
 * while Android keeps the process, so a call rings and a live call goes on,
 * and sends native code the call settings of now (ChatService.callWatch,
 * flushed: no debounce), with which it rings once the page is gone. A
 * change of the application list flushes them too, so that a removed
 * account or a changed session leaves native code at once.
 * A call that ends in the background stops its account's bus unless that
 * account is still kept. Coming to the foreground starts the buses not
 * running, or stopped for good, and leaves the running ones as they are
 * (ChatService.startRealtime). Each foreground, the launch included, also
 * lets the attachment cache run its due purge and starts a new session of
 * the closed-app notifications: each account registers again at its next
 * load, or at the refresh of an account whose bus kept running; the start
 * begins them (ChatPush.start). Once the accounts are loaded or refreshed
 * at that foreground, started or not, the notification actions
 * native code ended or hands over are drained (ChatPushActions.drain), and
 * from the start every `actions` event of the plugin drains too. The bus
 * of an application that is added, edited or deleted stops and starts
 * again on its own, the others left running. Realtime is native only; off
 * a native platform start() does nothing, while a deleted application's
 * chat data is still erased. The listener lives here, not in ChatService,
 * so that service builds in node without @capacitor/app.
 */
export class ChatLifecycle {
  /** Whether the app is in the foreground, as last known; false until start() reads it. */
  private active = false;
  private native = false;

  /**
   * `callBuild`: the kinds of call the build ships (CALL_BUILD). The call
   * service, when one is attached (ChatService.attachCalls) before this
   * constructor runs, reports each call's end here
   * (CallService.addEndedListener). The chat reads isActive() and
   * callKeep() through its appState, which this constructor sets.
   */
  constructor(
    private chat: ChatService,
    private callBuild: Readonly<CallKinds> = CALL_BUILD,
  ) {
    chat.calls?.addEndedListener((configId) => this.callEnded(configId));
    chat.appState = this;
  }

  /** Whether the app is in the foreground, as last known. */
  isActive(): boolean {
    return this.active;
  }

  /**
   * The accounts whose bus stays open in the background: the live call's
   * (CallService.liveConfigId), and every account with a running bus that
   * can take a voice call (chatCallKinds: the build ships voice, the
   * WebView has RTCPeerConnection, the server reported major 18). While the
   * build ships no voice, only a live call's account.
   */
  callKeep(): Set<string> {
    const keep = new Set<string>();
    const live = this.chat.calls?.liveConfigId() ?? null;
    if (live !== null) keep.add(live);
    if (!this.callBuild.voice) return keep;
    const peerConnection = typeof globalThis.RTCPeerConnection === "function";
    for (const configId of this.chat.realtimeSources()) {
      const kinds = chatCallKinds({ peerConnection, serverMajor: this.chat.serverMajor(configId) }, this.callBuild);
      if (kinds.voice) keep.add(configId);
    }
    return keep;
  }

  /** A call ended: in the background, its account's bus stops unless callKeep() still holds it. */
  private callEnded(configId: string): void {
    if (!this.active && !this.callKeep().has(configId)) this.chat.stopSourceRealtime(configId);
  }

  /**
   * Follows appStateChange, then reads the present state: realtime starts
   * only when the app is active, so a cold start in the background opens
   * no socket. A state change reported before the read answers wins over
   * the read. A state that cannot be read counts as active. Call once.
   */
  async start(): Promise<void> {
    if (!Capacitor.isNativePlatform()) return;
    this.native = true;
    this.chat.push.start().catch((e) => console.warn("[chat] push start failed:", e instanceof Error ? e.message : e));
    this.chat.pushActions.start();
    let reported = false;
    void App.addListener("appStateChange", ({ isActive }) => {
      reported = true;
      this.follow(isActive);
    });
    let isActive = true;
    try {
      isActive = (await App.getState()).isActive;
    } catch {
      // Unknown: the app is taken as active, as at a launch from the launcher
    }
    if (!reported) this.follow(isActive);
  }

  /** Each transition is first written in the history of every bus (ChatService.noteAppState), then acted on. */
  private follow(isActive: boolean): void {
    this.active = isActive;
    this.chat.noteAppState(isActive);
    if (isActive) {
      this.chat.push.newSession();
      this.startRealtime().finally(() => this.drainActions());
      this.chat.attachments?.maybePurge().catch((e) => console.warn("[chat] cache purge failed:", e));
    } else {
      this.chat.stopRealtime({ keep: this.callKeep() });
      // Native code may own the buses from here: it gets the settings of now, without the debounce
      this.flushWatch();
    }
  }

  private flushWatch(): void {
    this.chat.callWatch?.flush().catch((e) => console.warn("[chat] call watch not sent:", e instanceof Error ? e.name : e));
  }

  /**
   * Hooks the chat to the application list: each change reaches
   * applicationsChanged; an edit that renames the account stops the bus
   * of the old id and holds its uploads while the rows move, so no bus
   * event writes under an id its rows are leaving, then the closed-app
   * notifications move to the new id (ChatPush.rekey, queued, not
   * awaited, also when resuming fails); a delete, or an edit to another
   * login, database or server, lets them go (ChatPush.forget) while the
   * application still holds its credentials.
   */
  followApplications(apps: AppService): void {
    apps.onChanged = (change) => this.applicationsChanged(change);
    apps.beforeRename = (oldConfigId, newConfigId) => {
      this.chat.stopSourceRealtime(oldConfigId);
      return this.chat.pauseUploads(oldConfigId, newConfigId);
    };
    apps.afterRename = async (oldConfigId, newConfigId) => {
      try {
        await this.chat.resumeUploads(oldConfigId, newConfigId);
      } finally {
        this.chat.push.rekey(oldConfigId, newConfigId).catch((e) => console.warn("[chat] push rekey failed:", e instanceof Error ? e.message : e));
      }
    };
    apps.beforeDelete = (configId) => this.chat.push.forget(configId);
  }

  /**
   * After a change of the application list: a change that leaves the
   * connection and its id as they were (realtimeRelevant false) does
   * nothing; a url only respelled counts, since it renames the id.
   * Otherwise the bus of the account stops (the one it had before an edit
   * that renamed it, already stopped by beforeRename), the chat data of a deleted application, or of the id an
   * edit left behind (previousLeft: another login, database or server),
   * is erased (ChatService.forgetSource), and the bus of the account
   * starts again when the app is active. An edit that leaves a paired
   * account without a password (ChatService.needsPassword) also drops its
   * native session copy (ChatPush.dropSession), so the closed-app
   * notifications stop using the web session too.
   */
  async applicationsChanged(change: ApplicationsChange): Promise<void> {
    if (!change.realtimeRelevant) return;
    const { kind, configId, previousConfigId } = change;
    if (kind === "delete") {
      if (configId) await this.chat.forgetSource(configId);
      this.flushWatch();
      return;
    }
    const before = previousConfigId ?? configId;
    if (previousConfigId && change.previousLeft) await this.chat.forgetSource(previousConfigId);
    else if (before && kind === "edit") this.chat.stopSourceRealtime(before);
    if (configId && kind === "edit" && (await this.chat.needsPassword(configId))) {
      await this.chat.push.dropSession(configId).catch((e) => console.warn("[chat] push session not dropped:", e instanceof Error ? e.message : e));
    }
    if (configId && this.native && this.active) this.startSource(configId);
    this.flushWatch();
  }

  private startSource(configId: string): void {
    this.chat.startSourceRealtime(configId).catch((e) => console.warn("[chat] realtime start failed:", e));
  }

  private startRealtime(): Promise<void> {
    return this.chat.startRealtime(nativeTransport).catch((e) => console.warn("[chat] realtime start failed:", e));
  }

  private drainActions(): void {
    this.chat.pushActions.drain().catch((e) => console.warn("[chat] notification actions not drained:", e instanceof Error ? e.name : e));
  }
}
