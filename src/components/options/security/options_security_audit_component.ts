import { useRef, useState, xml } from "@odoo/owl";

import { HeadingComponent } from "../../heading/heading_component";
import { SecurityPlugin } from "../../../plugins/securityPlugin";
import type { PackageVisibilityMode } from "../../../plugins/securityPlugin";
import { ShizukuPlugin } from "../../../plugins/shizukuPlugin";
import { useAnchorScroll } from "../../../utils/anchorScroll";
import {
    AUDIT_SECTIONS,
    SHELL_SECTION,
    SYSTEM_SECTION,
    auditTitle,
    buildAuditFindings,
    sectionOf,
    visibilityLine,
} from "./audit_check";
import type { AuditSection } from "./audit_check";
import { countFindings, countReview } from "./findings";
import type { Finding } from "./findings";
import { SECURITY_AUDIT_ROUTE } from "./options_security_component";
import { SecurityFindingCard } from "./security_finding_card";
import { SecurityFindingsPage } from "./security_findings_page";
import { gateOnlySystem, shellAuditTitle, withShellFindings } from "./shell_audit_check";
import type { GateOnlyPackage, ShellAuditInput } from "./shell_audit_check";
import { ShizukuCard } from "./shizuku_card";
import { readShizuku } from "./shizuku_check";
import type { ShizukuView } from "./shizuku_check";

/** The id of the section « Vu par Shizuku », a hash the page follows at mount. */
export const AUDIT_SHIZUKU_ID = "audit-shizuku";

/** The audit opened on its Shizuku section, from the Shizuku guide. */
export const SECURITY_AUDIT_SHIZUKU_URL = `${SECURITY_AUDIT_ROUTE}#${AUDIT_SHIZUKU_ID}`;

/** The code of a plugin rejection, or null. */
function errorCode(e: unknown): string | null {
    return typeof e === "object" && e !== null && "code" in e && typeof e.code === "string" ? e.code : null;
}

/**
 * Options › Sécurité › Audit des applis: the installed apps and their
 * powerful access (audit_check.ts), read from the phone at mount and at
 * each return to the app, as every page of findings.
 *
 * Under the lead come the line that says the list is partial, with a
 * button to the option « See every installed app » when it is the cause,
 * then the score and the count « To review », then the four sections of
 * the installed apps, each with its heading and its cards, then « Vu par
 * Shizuku » (shell_audit_check.ts), then the system apps in a fold whose
 * heading gives their count, opened at once when one of them is to fix.
 * « Corriger › » opens the app's settings page, or the usage access
 * screen. Each audit read goes to the security log
 * (ScanJournal.recordAudit), when the app has one.
 *
 * Each read also reads the state of Shizuku and, only when it is
 * granted, the packages the shell sees (ShizukuPlugin.readPackages),
 * alongside the audit and without holding it back: the audit's cards
 * show as soon as it answers, and the section says it is reading until
 * the shell answers too; a re-read keeps the section of the last reading
 * until then. Its findings join the score, the system apps among them
 * the fold, and the default grants of an app the audit already lists
 * join that app's line (withShellFindings). The system packages that
 * only the gate hides are one folded line of the section, listing their
 * names, outside the score (gateOnlySystem). Until Shizuku is granted,
 * the section shows the Shizuku card, which points to TODO › Mobile
 * [19]; a build without Shizuku shows its removed line and adds nothing
 * to the score. Opened at #audit-shizuku (AUDIT_SHIZUKU_ID), the page
 * brings that section up once the audit renders it, and gives it the
 * focus (useAnchorScroll).
 */
export class OptionsSecurityAuditComponent extends SecurityFindingsPage {
    static template = xml`
    <div t-att-id="pageId" class="guide security" t-ref="root">
      <HeadingComponent title="t(prefix + '.title')" breadcrumbs="breadcrumbs"/>
      <div class="guide__body">
        <p class="guide__lead" t-esc="t(prefix + '.intro')"/>
        <p t-if="!native" class="guide__muted security__native-only" t-esc="t(prefix + '.native_only')"/>
        <p t-elif="state.findings === undefined" class="guide__muted security__reading" t-esc="t(prefix + '.reading')"/>
        <p t-elif="state.findings === null" class="guide__error security__failed" t-esc="t(prefix + '.failed')"/>
        <t t-else="">
          <t t-set="vis" t-value="visibility"/>
          <t t-if="vis">
            <p class="guide__muted security__visibility" t-esc="t(vis.key)"/>
            <button t-if="vis.link" type="button" class="guide__action security__link" data-visibility-open=""
                    t-on-click="() => this.navigate(vis.link)">
              <t t-esc="t('security.audit.visibility.open')"/> <span aria-hidden="true">›</span>
            </button>
          </t>
          <p class="security__score" t-esc="score"/>
          <p t-if="review" class="security__review-count" t-esc="t('security.review_count', { review })"/>
          <section t-foreach="sections" t-as="section" t-key="section" class="guide__section"
                   t-att-data-section="section" t-att-aria-labelledby="'security-audit-' + section">
            <h2 t-att-id="'security-audit-' + section" t-esc="t('security.audit.' + section + '.title')"/>
            <ul class="guide__checks security__findings">
              <SecurityFindingCard t-foreach="inSection(section)" t-as="f" t-key="f.id" finding="f" title="title(f)"
                                   level="3" scope="section" fixFailed="state.fixFailed === f.id" onFix.bind="fix"/>
            </ul>
          </section>
          <section t-att-id="shizukuId" class="guide__section security__shell" t-att-data-section="shellSection"
                   aria-labelledby="security-audit-shell">
            <h2 id="security-audit-shell" t-esc="t('security.audit.shell.title')"/>
            <p t-if="shellReading" class="guide__muted security__reading" data-shell-reading=""
               t-esc="t('security.audit.shell.reading')"/>
            <ul t-if="inSection(shellSection).length" class="guide__checks security__findings">
              <SecurityFindingCard t-foreach="inSection(shellSection)" t-as="f" t-key="f.id" finding="f" title="title(f)"
                                   level="3" scope="shellSection" fixFailed="state.fixFailed === f.id" onFix.bind="fix"/>
            </ul>
            <t t-set="gateOnly" t-value="shellSystemOnly"/>
            <details t-if="gateOnly.length" class="security__shell-system" data-shell-system="">
              <summary t-esc="gateOnly.length === 1 ? t('security.audit.shell.system_only_one')
                              : t('security.audit.shell.system_only_other', { count: gateOnly.length })"/>
              <p class="guide__muted security__shell-system-note" t-esc="t('security.audit.shell.system_only_note')"/>
              <ul class="security__shell-system-list">
                <li t-foreach="gateOnly" t-as="pkg" t-key="pkg.packageName"><code t-esc="pkg.packageName"/><t t-if="pkg.sharedUser"> — <span
                    class="security__shell-system-shared" t-esc="t('security.audit.shell.system_only_shared')"/></t></li>
              </ul>
            </details>
            <ShizukuCard t-if="shizuku !== undefined" state="shizuku" todo="'19'"/>
          </section>
          <details class="guide__section security__system" t-att-data-section="systemSection" t-att-open="systemFix">
            <summary>
              <h2 id="security-audit-system" t-esc="t('security.audit.system.title', { count: systemCount })"/>
            </summary>
            <ul class="guide__checks security__findings">
              <SecurityFindingCard t-foreach="inSection(systemSection)" t-as="f" t-key="f.id" finding="f" title="title(f)"
                                   level="3" scope="systemSection" fixFailed="state.fixFailed === f.id" onFix.bind="fix"/>
            </ul>
          </details>
        </t>
        <p class="sr-only" role="status" t-esc="live"/>
      </div>
    </div>
  `;

    static components = { HeadingComponent, SecurityFindingCard, ShizukuCard };

    /**
     * The visibility of the last audit read, null until one is; the state
     * of Shizuku and the shell's last reading, undefined until the first
     * one answers.
     */
    private audit!: {
        visibility: PackageVisibilityMode | null;
        shizuku: ShizukuView | undefined;
        shell: ShellAuditInput | undefined;
    };

    /** The findings of the last audit read, without the Shizuku lines; null until one is. */
    private auditFindings: Finding[] | null = null;

    /** The number of the latest read: an older read's shell answer is dropped. */
    private readSeq = 0;

    setup(): void {
        super.setup();
        this.audit = useState({
            visibility: null as PackageVisibilityMode | null,
            shizuku: undefined as ShizukuView | undefined,
            shell: undefined as ShellAuditInput | undefined,
        });
        const root = useRef("root");
        useAnchorScroll([AUDIT_SHIZUKU_ID], () => root.el, { flashClass: "security__anchor--flash" });
    }

    get prefix(): string {
        return "security.audit";
    }

    get pageId(): string {
        return "options-security-audit-component";
    }

    get sections(): readonly AuditSection[] {
        return AUDIT_SECTIONS;
    }

    get systemSection(): string {
        return SYSTEM_SECTION;
    }

    get shellSection(): string {
        return SHELL_SECTION;
    }

    get shizukuId(): string {
        return AUDIT_SHIZUKU_ID;
    }

    get shizuku(): ShizukuView | undefined {
        return this.audit.shizuku;
    }

    /**
     * The system packages that only the shell sees (gateOnlySystem), for
     * the section's folded line: no card each, outside the score; one
     * with a shared user id carries the « permissions not read » mark.
     */
    get shellSystemOnly(): GateOnlyPackage[] {
        return this.audit.shell ? gateOnlySystem(this.audit.shell) : [];
    }

    /** True until the first reading of the shell answers. */
    get shellReading(): boolean {
        return this.audit.shell === undefined;
    }

    get visibility(): { key: string; link?: string } | null {
        return this.audit.visibility ? visibilityLine(this.audit.visibility) : null;
    }

    get review(): number {
        return countReview(this.state.findings ?? []);
    }

    /** The findings of one section, in the order audit_check.ts gives them. */
    inSection(section: string): Finding[] {
        return (this.state.findings ?? []).filter((f: Finding) => sectionOf(f.id) === section);
    }

    /** The system apps listed; the line that says there is none, or that the list is partial, is not one. */
    get systemCount(): number {
        return this.inSection(SYSTEM_SECTION).filter((f) => f.textParams?.app !== undefined).length;
    }

    /** A system app to fix opens the fold. */
    get systemFix(): boolean {
        return this.inSection(SYSTEM_SECTION).some((f) => f.status === "fix");
    }

    title(f: Finding): string {
        const t = (key: string, params?: Record<string, string | number>) => this.t(key, params);
        return sectionOf(f.id) === SHELL_SECTION ? shellAuditTitle(f, t) : auditTitle(f, t);
    }

    /**
     * The state of Shizuku and, when it is granted, its reading of the
     * packages, which goes to the security log (at most once a day when
     * nothing changed, shellAuditEntry); a rejection reads `option_off`
     * or `failed`, logs nothing and never throws.
     */
    private async readShell(): Promise<ShellAuditInput> {
        const state = await readShizuku();
        if (state?.status !== "granted") return { state, read: null };
        try {
            const read = await ShizukuPlugin.readPackages();
            void this.scanJournal?.recordShellAudit(read);
            return { state, read };
        } catch (e) {
            const code = errorCode(e);
            if (code === "option_off") return { state, read: "option_off" };
            console.warn("[security] Shizuku packages unread:", code ?? (e instanceof Error ? e.name : typeof e));
            return { state, read: "failed" };
        }
    }

    /**
     * Reads the audit and the shell together: the audit's findings show
     * when it answers (SecurityFindingsPage.read), then the shell's lines
     * join them when it answers, unless a newer read started meanwhile.
     */
    async read(first: boolean): Promise<void> {
        const seq = ++this.readSeq;
        const shell = this.readShell();
        await super.read(first);
        const s = await shell;
        if (this.unmounted || seq !== this.readSeq) return;
        this.audit.shizuku = s.state;
        this.audit.shell = s;
        if (this.auditFindings) this.state.findings = withShellFindings(this.auditFindings, s, (k, p) => this.t(k, p));
    }

    protected async readOnce(): Promise<Finding[] | null> {
        try {
            const audit = await SecurityPlugin.getAppAudit();
            if (!this.unmounted) this.audit.visibility = audit.visibility;
            const t = (key: string, params?: Record<string, string | number>) => this.t(key, params);
            const found = buildAuditFindings(audit, new Date(), t);
            const all = [...AUDIT_SECTIONS.flatMap((s) => found[s]), ...found[SYSTEM_SECTION]];
            // The journal writes an audit unless the last one, younger than a day,
            // saw the same accesses and fix count (auditEntry)
            void this.scanJournal?.recordAudit(audit, countFindings(all).fix);
            this.auditFindings = all;
            // Until the shell answers, the last shell reading keeps its lines (none on the first read)
            return this.audit.shell ? withShellFindings(all, this.audit.shell, t) : all;
        } catch (e) {
            console.warn("[security] app audit unreadable:", e);
            return null;
        }
    }
}
