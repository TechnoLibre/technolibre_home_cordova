import { onMounted, onWillUnmount, useRef, useState, xml } from "@odoo/owl";
import { Capacitor } from "@capacitor/core";
import type { PluginListenerHandle } from "@capacitor/core";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { getCurrentLocale } from "../../../i18n";
import { HeadingComponent } from "../../heading/heading_component";
import { SecurityPlugin } from "../../../plugins/securityPlugin";
import type { ScanState } from "../../../plugins/securityPlugin";
import { ShizukuPlugin } from "../../../plugins/shizukuPlugin";
import type { AppSockets, ShellPorts } from "../../../plugins/shizukuPlugin";
import { useAnchorScroll } from "../../../utils/anchorScroll";
import { countFindings, countReview } from "./findings";
import type { Finding } from "./findings";
import { askScanNoticePermission, endedLine } from "./lan_check";
import { SECURITY_PORTS_ROUTE, SECURITY_ROUTE } from "./options_security_component";
import { buildPortFindings, portTitle, progressPercent } from "./ports_check";
import { SecurityFindingCard } from "./security_finding_card";
import { buildShellFindings, connectionLine, connectionRows, ownerLabel, shellTitle, sourceLabel } from "./shell_ports_check";
import { ShizukuCard } from "./shizuku_card";
import { readShizuku } from "./shizuku_check";
import type { ShizukuView } from "./shizuku_check";

/** The id of the section « Qui écoute sur le téléphone (Shizuku) », a hash the page follows at mount. */
export const PORTS_SHIZUKU_ID = "ports-shizuku";

/** The page opened on its Shizuku section, from the Shizuku guide. */
export const SECURITY_PORTS_SHIZUKU_URL = `${SECURITY_PORTS_ROUTE}#${PORTS_SHIZUKU_ID}`;

/**
 * The live region's step, in percent: a screen reader hears the progress
 * ten times over a scan at most, while the bar and its text follow every
 * event.
 */
const LIVE_STEP = 10;

interface PortsState {
    /** The last phone scan shown; null when none ran in this process. */
    scan: ScanState | null;
    /** getScan answered, or failed: the start button may enable. */
    loaded: boolean;
    /** A scan of another kind holds the scanner. */
    otherRunning: boolean;
    /** A start was asked and has not answered yet. */
    starting: boolean;
    /** The line under the start button when the start was refused. */
    error: string | null;
    /** The build runs scans in a foreground service; false: only while the page is open. */
    scanService: boolean;
}

interface ShellState {
    /** The state of Shizuku: undefined while read, null when unreadable. */
    shizuku: ShizukuView | undefined;
    /** The last Shizuku reading of this page, null before the first. */
    ports: ShellPorts | null;
    reading: boolean;
    /** The last reading was rejected. */
    failed: boolean;
}

/** The code of a plugin rejection, or null. */
function errorCode(e: unknown): string | null {
    return typeof e === "object" && e !== null && "code" in e && typeof e.code === "string" ? e.code : null;
}

/**
 * Options › Sécurité › Ports du téléphone: the TCP ports open on the phone
 * itself, scanned on demand, 1 to 65535 on the loopback and on the phone's
 * Wi-Fi address (SecurityPlugin.startPhoneScan). The scan contacts nothing
 * outside the phone, and goes on in its foreground service when the page
 * closes: the page reads the last phone scan at mount (getScan) and
 * follows the `scanProgress` events while mounted, ignoring the scans of
 * another kind, whose run only disables the start and says the scanner is
 * busy. Before the first scan it asks once for the notification right.
 *
 * While a scan runs the page shows its progress and « Arrêter »; once it
 * ended, its status line, when it ended, the score, the count « To
 * review », and one card per finding (ports_check.ts). The start stays
 * disabled while a stopped scan has not ended. With the scan service,
 * leaving the page never stops a scan; a build without it says so, and
 * leaving the page stops the scan. A live region says the progress by
 * steps of LIVE_STEP percent, then the status line.
 *
 * Under the scan, « Qui écoute sur le téléphone (Shizuku) » names the app
 * or system service behind each listening socket of the phone and the
 * connections of each app, read through Shizuku (ShizukuPlugin.readPorts)
 * on demand only. The state of Shizuku is read at mount and follows the
 * `shizukuState` events; until it is `granted` the section shows the
 * Shizuku card, which points to TODO › Mobile [19]. A reading shows its
 * source, its score and one card per finding (shell_ports_check.ts), then
 * the connections per app; a rejected reading says so. The section's own
 * live region says « Lecture… », then the score or the failure; the read
 * button stays focusable while reading (aria-disabled), so that keyboard
 * and TalkBack focus stays on it.
 *
 * Opened at #ports-shizuku (PORTS_SHIZUKU_ID), the page brings that
 * section up and gives it the focus (useAnchorScroll).
 *
 * Off Android the page says that the scan runs on the phone and reads
 * nothing.
 */
export class OptionsSecurityPortsComponent extends EnhancedComponent {
    static template = xml`
    <div id="options-security-ports-component" class="guide security" t-ref="root">
      <HeadingComponent title="t('security.ports.title')" breadcrumbs="breadcrumbs"/>
      <div class="guide__body">
        <p class="guide__lead" t-esc="t('security.ports.intro')"/>
        <p class="security__app-none" t-esc="t('security.ports.app_none')"/>
        <p class="guide__muted security__attribution" t-esc="t('security.ports.attribution')"/>
        <p t-if="!native" class="guide__muted security__native-only" t-esc="t('security.ports.native_only')"/>
        <t t-else="">
          <button type="button" class="guide__action guide__go security__scan" data-scan="phone"
                  t-att-disabled="startDisabled" t-att-aria-busy="scanning ? 'true' : 'false'"
                  t-on-click="() => this.start()">
            <t t-esc="startLabel"/>
            <span t-if="!scanning" aria-hidden="true"> ›</span>
          </button>
          <p t-if="!state.scanService" class="guide__muted security__page-open" t-esc="t('security.scan.page_open')"/>
          <p t-if="state.otherRunning" class="guide__muted security__busy" t-esc="t('security.ports.busy')"/>
          <p t-if="state.error" class="guide__error" t-esc="state.error"/>
          <t t-if="running">
            <progress class="security__progress" max="100" t-att-value="percent" t-att-aria-label="progressText"/>
            <p class="security__progress-text" t-esc="progressText"/>
            <button type="button" class="guide__action security__stop" data-stop="phone" t-on-click="() => this.stop()">
              <t t-esc="t('security.ports.stop')"/>
            </button>
          </t>
          <t t-elif="state.scan">
            <p class="security__scan-status" t-esc="statusLine"/>
            <p t-if="ended" class="guide__muted security__ended" t-esc="ended"/>
            <p class="security__score" t-esc="t('security.score', counts)"/>
            <p t-if="review" class="security__review-count" t-esc="t('security.review_count', { review })"/>
            <ul class="guide__checks security__findings">
              <SecurityFindingCard t-foreach="findings" t-as="f" t-key="f.id" finding="f" title="title(f)"/>
            </ul>
          </t>
          <section t-att-id="shizukuId" class="guide__section security__shell" data-section="shell"
                   aria-labelledby="security-ports-shell">
            <h2 id="security-ports-shell" t-esc="t('security.ports.shell.title')"/>
            <t t-if="shell.shizuku !== undefined">
              <ShizukuCard t-if="!granted" state="shell.shizuku" todo="'19'"/>
              <t t-else="">
                <button type="button" class="guide__action guide__go" data-shell-read=""
                        t-att-aria-disabled="shell.reading ? 'true' : undefined"
                        t-att-aria-busy="shell.reading ? 'true' : 'false'"
                        t-on-click="() => this.readShell()">
                  <t t-esc="t(shell.reading ? 'security.ports.shell.reading' : 'security.ports.shell.read')"/>
                </button>
                <p t-if="shell.failed" class="guide__error" data-shell-failed="" t-esc="t('security.ports.shell.read_failed')"/>
                <t t-if="shell.ports">
                  <p t-if="shell.ports.source" class="guide__muted" data-shell-source=""
                     t-esc="t('security.ports.shell.source', { source: shellSource })"/>
                  <p class="security__score" data-shell-score="" t-esc="t('security.score', shellCounts)"/>
                  <p t-if="shellReview" class="security__review-count" data-shell-review=""
                     t-esc="t('security.review_count', { review: shellReview })"/>
                  <ul class="guide__checks security__findings">
                    <SecurityFindingCard t-foreach="shellFindings" t-as="f" t-key="f.id" finding="f"
                                         title="shellCardTitle(f)" level="3" scope="'shell'"/>
                  </ul>
                  <h3 t-esc="t('security.ports.shell.connections.title')"/>
                  <ul t-if="connections.length" class="guide__checks security__connections">
                    <li t-foreach="connections" t-as="a" t-key="a_index" class="guide__check" data-shell-app="">
                      <strong t-esc="appLabel(a)"/>
                      <span class="guide__muted" t-esc="' · ' + connectionLine(a)"/>
                    </li>
                  </ul>
                  <p t-else="" class="guide__muted" data-shell-connections-none=""
                     t-esc="t('security.ports.shell.connections.none')"/>
                </t>
                <p class="sr-only" role="status" data-shell-live="" t-esc="shellLive"/>
              </t>
            </t>
          </section>
          <p class="sr-only" role="status" t-esc="live"/>
        </t>
      </div>
    </div>
  `;

    static components = { HeadingComponent, SecurityFindingCard, ShizukuCard };

    declare state: PortsState;
    declare shell: ShellState;

    private unmounted = false;
    private listener: Promise<PluginListenerHandle | null> | null = null;
    private shizukuListener: Promise<PluginListenerHandle | null> | null = null;

    setup(): void {
        this.state = useState<PortsState>({
            scan: null, loaded: false, otherRunning: false, starting: false, error: null, scanService: true,
        });
        this.shell = useState<ShellState>({ shizuku: undefined, ports: null, reading: false, failed: false });
        const root = useRef("root");
        useAnchorScroll([PORTS_SHIZUKU_ID], () => root.el, { flashClass: "security__anchor--flash" });
        onMounted(() => {
            if (!this.native) return;
            this.listener = SecurityPlugin.addListener("scanProgress", (s) => this.onProgress(s)).catch((e: unknown) => {
                console.warn("[security] scan progress not followed:", e);
                return null;
            });
            this.shizukuListener = ShizukuPlugin.addListener("shizukuState", (s) => {
                if (!this.unmounted) this.shell.shizuku = s;
            }).catch((e: unknown) => {
                console.warn("[security] Shizuku state not followed:", e instanceof Error ? e.name : typeof e);
                return null;
            });
            void this.readCapabilities();
            void this.load();
            void this.loadShizuku();
        });
        onWillUnmount(() => {
            this.unmounted = true;
            void this.listener?.then((handle) => handle?.remove());
            void this.shizukuListener?.then((handle) => handle?.remove());
            // Without the scan service a scan lives only while its page is open: it ends interrupted
            if (!this.state.scanService && this.scanning) {
                SecurityPlugin.leaveScan().catch((e: unknown) => console.warn("[security] scan not stopped:", e));
            }
        });
    }

    get native(): boolean {
        return Capacitor.isNativePlatform();
    }

    get shizukuId(): string {
        return PORTS_SHIZUKU_ID;
    }

    get breadcrumbs(): Array<{ label: string; url: string }> {
        return [
            { label: this.t("options.title"), url: "/options" },
            { label: this.t("security.title"), url: SECURITY_ROUTE },
        ];
    }

    /** The shown scan is running. */
    get running(): boolean {
        return this.state.scan?.status === "running";
    }

    /** The shown scan has not ended: running, or stopping after a cancel. */
    get scanning(): boolean {
        return !!this.state.scan && this.state.scan.endedAt === null;
    }

    get startDisabled(): boolean {
        return !this.state.loaded || this.state.starting || this.state.otherRunning || this.scanning;
    }

    get startLabel(): string {
        if (this.scanning || this.state.starting) return this.t("security.ports.running");
        return this.t(this.state.scan ? "security.ports.again" : "security.ports.start");
    }

    get percent(): number {
        return this.state.scan ? progressPercent(this.state.scan) : 0;
    }

    get progressText(): string {
        return this.t("security.ports.progress", { percent: this.percent });
    }

    get statusLine(): string {
        const scan = this.state.scan;
        if (!scan || scan.status === "running") return "";
        return this.t(`security.ports.status.${scan.status}`, { open: scan.phone?.ports.length ?? 0 });
    }

    get ended(): string | null {
        if (!this.state.scan) return null;
        return endedLine(this.state.scan, (key, params) => this.t(key, params), getCurrentLocale() === "en" ? "en-CA" : "fr-CA");
    }

    get findings(): Finding[] {
        return this.state.scan ? buildPortFindings(this.state.scan, (key, params) => this.t(key, params)) : [];
    }

    get counts(): Record<string, number> {
        return { ...countFindings(this.findings) };
    }

    get review(): number {
        return countReview(this.findings);
    }

    /**
     * What the live region says: the progress rounded down to LIVE_STEP
     * while running, then the status line. Its text changes only at each
     * step, and an unchanged text is not announced again.
     */
    get live(): string {
        if (this.running) {
            return this.t("security.ports.progress", { percent: Math.floor(this.percent / LIVE_STEP) * LIVE_STEP });
        }
        return this.statusLine;
    }

    title(f: Finding): string {
        return portTitle(f, (key, params) => this.t(key, params));
    }

    get granted(): boolean {
        return this.shell.shizuku?.status === "granted";
    }

    get shellFindings(): Finding[] {
        return this.shell.ports ? buildShellFindings(this.shell.ports, (key, params) => this.t(key, params)) : [];
    }

    get shellCounts(): Record<string, number> {
        return { ...countFindings(this.shellFindings) };
    }

    get shellReview(): number {
        return countReview(this.shellFindings);
    }

    get connections(): AppSockets[] {
        return this.shell.ports ? connectionRows(this.shell.ports) : [];
    }

    shellCardTitle(f: Finding): string {
        return shellTitle(f, (key, params) => this.t(key, params));
    }

    appLabel(a: AppSockets): string {
        return ownerLabel(a, (key, params) => this.t(key, params));
    }

    connectionLine(a: AppSockets): string {
        return connectionLine(a, (key, params) => this.t(key, params));
    }

    get shellSource(): string {
        return sourceLabel(this.shell.ports?.source ?? null) ?? "";
    }

    /** What the section's live region says: the reading under way, then its score or its failure. */
    get shellLive(): string {
        if (this.shell.reading) return this.t("security.ports.shell.reading");
        if (this.shell.failed) return this.t("security.ports.shell.read_failed");
        return this.shell.ports ? this.t("security.score", this.shellCounts) : "";
    }

    /** Reads the state of Shizuku; null when unreadable. */
    async loadShizuku(): Promise<void> {
        const s = await readShizuku();
        if (!this.unmounted) this.shell.shizuku = s;
    }

    /**
     * Reads the ports through Shizuku and writes the reading to the
     * security log; a rejection keeps the last reading, says the read
     * failed and logs nothing.
     */
    async readShell(): Promise<void> {
        if (this.shell.reading) return;
        this.shell.reading = true;
        this.shell.failed = false;
        try {
            const ports = await ShizukuPlugin.readPorts();
            // Logged even when the page has closed meanwhile: the reading was made
            void this.scanJournal?.recordShellPorts(ports);
            if (!this.unmounted) this.shell.ports = ports;
        } catch (e) {
            console.warn("[security] Shizuku ports not read:", e instanceof Error ? e.name : typeof e);
            if (!this.unmounted) this.shell.failed = true;
        } finally {
            if (!this.unmounted) this.shell.reading = false;
        }
    }

    /** Whether the build has the scan service; an unreadable answer keeps the default, with the service. */
    async readCapabilities(): Promise<void> {
        try {
            const { scanService } = await SecurityPlugin.getScanCapabilities();
            if (!this.unmounted) this.state.scanService = scanService;
        } catch (e) {
            console.warn("[security] scan capabilities unreadable:", e);
        }
    }

    /** Reads the last phone scan and whether a scan of another kind runs. */
    async load(): Promise<void> {
        try {
            const { scan, running } = await SecurityPlugin.getScan({ kind: "phone" });
            if (this.unmounted) return;
            this.adopt(scan);
            this.state.otherRunning = running !== null && running !== "phone";
        } catch (e) {
            console.warn("[security] last scan unreadable:", e);
        }
        if (!this.unmounted) this.state.loaded = true;
    }

    /**
     * Shows a state read in one shot (getScan, startPhoneScan) unless the
     * page already shows the same scan or a later one: the events that may
     * have arrived in between are fresher.
     */
    private adopt(scan: ScanState | null): void {
        if (!scan) return;
        const shown = this.state.scan;
        if (!shown || scan.startedAt > shown.startedAt) this.state.scan = scan;
    }

    /** A phone scan's event replaces the shown state; another kind's only says whether it holds the scanner. */
    onProgress(s: ScanState): void {
        if (this.unmounted) return;
        if (s.kind !== "phone") {
            this.state.otherRunning = s.endedAt === null;
            return;
        }
        this.state.otherRunning = false;
        this.state.scan = s;
    }

    async start(): Promise<void> {
        if (this.startDisabled) return;
        this.state.starting = true;
        this.state.error = null;
        try {
            if (this.state.scanService) await askScanNoticePermission();
            if (this.unmounted) return;
            const { scan } = await SecurityPlugin.startPhoneScan();
            if (!this.unmounted) this.adopt(scan);
        } catch (e) {
            if (this.unmounted) return;
            if (errorCode(e) === "busy") {
                this.state.error = this.t("security.ports.busy");
            } else {
                console.warn("[security] phone scan not started:", e);
                this.state.error = this.t("security.ports.failed_start");
            }
        } finally {
            if (!this.unmounted) this.state.starting = false;
        }
    }

    stop(): void {
        SecurityPlugin.cancelScan().catch((e: unknown) => console.warn("[security] scan not stopped:", e));
    }
}
