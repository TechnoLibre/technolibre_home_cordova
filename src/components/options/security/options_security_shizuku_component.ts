import { onMounted, onWillUnmount, useState, xml } from "@odoo/owl";
import { Capacitor } from "@capacitor/core";
import type { PluginListenerHandle } from "@capacitor/core";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { HeadingComponent } from "../../heading/heading_component";
import { ShizukuPlugin } from "../../../plugins/shizukuPlugin";
import type { ShizukuState } from "../../../plugins/shizukuPlugin";
import { SECURITY_ROUTE } from "./options_security_component";
import { readShizuku, shizukuLine } from "./shizuku_check";
import type { ShizukuAction, ShizukuView } from "./shizuku_check";

/** The steps of « Activer Shizuku », in order: security.shizuku.steps.step.<id>. */
export const SHIZUKU_STEPS: readonly string[] = ["install", "developer", "debugging", "pair", "start", "grant"];

interface ShizukuPageState {
    /** undefined while read, null when unreadable. */
    shizuku: ShizukuView | undefined;
    busy: boolean;
    /** The dictionary key of the line under a button that failed, or null. */
    failed: string | null;
}

/**
 * Options › Sécurité › Accès étendu par Shizuku: what Shizuku lends the
 * app, its status, the button that moves it on, the six steps that
 * enable it, and why the device check flags the wireless debugging that
 * starts it. The state is read at mount and follows each `shizukuState`
 * event while the page is open; the listener is removed at unmount.
 *
 * « Autoriser ERPLibre dans Shizuku » shows when Shizuku runs and only
 * waits for its permission; it calls requestShizuku and shows the state
 * it answers. « Ouvrir Shizuku » shows when the next step is in the
 * Shizuku app. A rejection leaves a line under the button. Removed from
 * the build, the page says so and points to TODO › Mobile [18] and [19];
 * off Android it reads nothing.
 */
export class OptionsSecurityShizukuComponent extends EnhancedComponent {
    static template = xml`
    <div id="options-security-shizuku-component" class="guide security">
      <HeadingComponent title="t('security.shizuku.title')" breadcrumbs="breadcrumbs"/>
      <div class="guide__body">
        <p class="guide__lead" t-esc="t('security.shizuku.intro')"/>
        <p t-if="!native" class="guide__muted security__native-only" t-esc="t('security.shizuku.native_only')"/>
        <t t-else="">
          <section class="guide__section" aria-labelledby="security-shizuku-status">
            <h2 id="security-shizuku-status" t-esc="t('security.shizuku.status_title')"/>
            <p t-if="state.shizuku === undefined" class="guide__muted" t-esc="t('security.shizuku.reading')"/>
            <t t-else="">
              <p class="security__shizuku-status" data-shizuku-status="" aria-live="polite" t-esc="t(line.key)"/>
              <p t-if="uidKey" class="guide__muted" data-shizuku-uid="" t-esc="t(uidKey, { uid: uid })"/>
              <button t-if="action === 'request'" type="button" class="guide__action guide__go" data-shizuku-request=""
                      t-att-disabled="state.busy" t-att-aria-busy="state.busy ? 'true' : 'false'"
                      t-on-click="() => this.request()">
                <t t-esc="t('security.shizuku.request')"/>
              </button>
              <button t-if="action === 'open'" type="button" class="guide__action guide__go" data-shizuku-open=""
                      t-on-click="() => this.open()">
                <t t-esc="t('security.shizuku.open')"/> <span aria-hidden="true">›</span>
              </button>
              <p t-if="state.failed" class="guide__error" t-esc="t(state.failed)"/>
            </t>
          </section>
          <t t-if="!removed">
            <section class="guide__section" aria-labelledby="security-shizuku-steps">
              <h2 id="security-shizuku-steps" t-esc="t('security.shizuku.steps.title')"/>
              <ol class="guide__steps">
                <li t-foreach="steps" t-as="step" t-key="step" class="guide__step" t-att-data-shizuku-step="step"
                    t-esc="t('security.shizuku.steps.step.' + step)"/>
              </ol>
            </section>
            <p class="guide__note" data-shizuku-debugging="" t-esc="t('security.shizuku.debugging_note')"/>
            <p class="guide__note" data-shizuku-android17="" t-esc="t('security.shizuku.android17')"/>
          </t>
          <p class="guide__muted" data-shizuku-todo="" t-esc="t('security.shizuku.todo')"/>
        </t>
      </div>
    </div>
  `;

    static components = { HeadingComponent };

    declare state: ShizukuPageState;

    private unmounted = false;
    private listener: Promise<PluginListenerHandle | null> | null = null;

    setup(): void {
        this.state = useState<ShizukuPageState>({ shizuku: undefined, busy: false, failed: null });
        onMounted(() => {
            if (!this.native) return;
            this.listener = ShizukuPlugin.addListener("shizukuState", (s) => this.show(s)).catch((e: unknown) => {
                console.warn("[security] Shizuku state not followed:", e instanceof Error ? e.name : typeof e);
                return null;
            });
            void this.read();
        });
        onWillUnmount(() => {
            this.unmounted = true;
            void this.listener?.then((handle) => handle?.remove());
        });
    }

    get native(): boolean {
        return Capacitor.isNativePlatform();
    }

    get breadcrumbs(): Array<{ label: string; url: string }> {
        return [
            { label: this.t("options.title"), url: "/options" },
            { label: this.t("security.title"), url: SECURITY_ROUTE },
        ];
    }

    get steps(): readonly string[] {
        return SHIZUKU_STEPS;
    }

    get line(): { key: string; action: ShizukuAction } {
        return shizukuLine(this.state.shizuku ?? null);
    }

    get action(): ShizukuAction {
        return this.line.action;
    }

    get removed(): boolean {
        return this.state.shizuku?.status === "removed";
    }

    get uid(): number | null {
        return this.state.shizuku?.uid ?? null;
    }

    /** security.shizuku.uid.<shell|root|other> when Shizuku gives its uid, else null. */
    get uidKey(): string | null {
        const uid = this.uid;
        if (uid === null) return null;
        const kind = uid === 2000 ? "shell" : uid === 0 ? "root" : "other";
        return `security.shizuku.uid.${kind}`;
    }

    async read(): Promise<void> {
        const s = await readShizuku();
        if (!this.unmounted) this.state.shizuku = s;
    }

    private show(s: ShizukuState): void {
        if (this.unmounted) return;
        this.state.shizuku = s;
        this.state.failed = null;
    }

    async request(): Promise<void> {
        if (this.state.busy) return;
        this.state.busy = true;
        this.state.failed = null;
        try {
            const s = await ShizukuPlugin.requestShizuku();
            if (!this.unmounted) this.state.shizuku = s;
        } catch (e) {
            console.warn("[security] Shizuku permission not asked:", e instanceof Error ? e.name : typeof e);
            if (!this.unmounted) this.state.failed = "security.shizuku.request_failed";
        } finally {
            if (!this.unmounted) this.state.busy = false;
        }
    }

    async open(): Promise<void> {
        this.state.failed = null;
        try {
            await ShizukuPlugin.openShizuku();
        } catch (e) {
            console.warn("[security] Shizuku not opened:", e instanceof Error ? e.name : typeof e);
            if (!this.unmounted) this.state.failed = "security.shizuku.open_failed";
        }
    }
}
