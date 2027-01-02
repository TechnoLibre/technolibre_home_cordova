import { onMounted, useState, xml } from "@odoo/owl";

import { EnhancedComponent } from "../../js/enhancedComponent";
import { HeadingComponent } from "../heading/heading_component";
import { copyText } from "../options/reader/readerText";
import { getCurrentLocale } from "../../i18n";
import { NEW_ISSUE_URL, SOURCE_URL, WEBSITE_URL } from "../../constants/projectLinks";
import { openInBrowser } from "../../services/openInBrowser";
import {
	aboutCopyText,
	aboutSections,
	baseAboutInfo,
	readAboutInfo,
	type AboutInfo,
	type AboutSection,
} from "../../services/about/aboutInfo";

/** A link of the page: an external one opens in the system browser, an internal one navigates. */
export interface AboutLink {
	id: "website" | "source" | "licenses" | "issue";
	label: string;
	href: string;
	external: boolean;
}

/**
 * « État du logiciel », /about, opened by the clock of the home page: the
 * app's name, version and build type, the commit, branch, tree state and
 * dates of the build, the platform's versions (aboutSections), then links to
 * the website, the source code, Options › Third-party licences and a new
 * issue pre-filled with the page's text. « Copier » copies the full commit
 * hash, « Copier les informations » the whole page as plain text
 * (aboutCopyText); a status line says what a copy or a link did. The page
 * draws the web bundle's identity at once and the platform's answers once
 * they come (readAboutInfo).
 */
export class AboutComponent extends EnhancedComponent {
	static template = xml`
    <div id="about-component" class="about">
      <HeadingComponent title="t('about.title')" breadcrumbs="breadcrumbs"/>
      <div class="about__body">
        <section t-foreach="sections" t-as="section" t-key="section.id" class="about__card"
                 t-att-aria-labelledby="'about__title-' + section.id">
          <h2 class="about__title" t-att-id="'about__title-' + section.id" t-esc="section.title"/>
          <dl class="about__rows">
            <div t-foreach="section.rows" t-as="row" t-key="row.id" class="about__row" t-att-data-row="row.id">
              <dt class="about__label" t-esc="row.label"/>
              <dd class="about__value">
                <span t-att-class="{ 'about__mono': row.mono }" t-esc="row.value"/>
                <t t-if="row.id === 'commit' and state.info.web.commit">
                  <span class="about__hash about__mono" t-esc="state.info.web.commit"/>
                  <button type="button" class="about__action about__action--inline" id="about-copy-commit"
                          t-att-aria-label="t('about.copy_commit_aria')"
                          t-on-click="() => this.onCopyCommit()" t-esc="t('about.copy_commit')"/>
                </t>
              </dd>
            </div>
          </dl>
        </section>

        <section class="about__card" aria-labelledby="about__title-links">
          <h2 class="about__title" id="about__title-links" t-esc="t('about.links')"/>
          <ul class="about__links">
            <li t-foreach="links" t-as="link" t-key="link.id">
              <a class="about__link" t-att-href="link.href" t-att-data-link="link.id"
                 t-on-click.prevent="() => this.openLink(link)"><t t-esc="link.label"/><span t-if="link.external" aria-hidden="true"> ↗</span></a>
            </li>
          </ul>
        </section>

        <button type="button" class="about__action" id="about-copy-all"
                t-on-click="() => this.onCopyAll()" t-esc="t('about.copy_all')"/>
        <p class="about__status" role="status" t-esc="state.status"/>
      </div>
    </div>
  `;

	static components = { HeadingComponent };

	declare state: { info: AboutInfo; status: string };

	setup(): void {
		this.state = useState({ info: baseAboutInfo(), status: "" });
		onMounted(() => this.load());
	}

	/** Reads the platform's answers; the page keeps what it shows when the read fails. */
	async load(): Promise<void> {
		try {
			this.state.info = await readAboutInfo(this.state.info);
		} catch {
			// The web bundle's identity stays on the page
		}
	}

	get breadcrumbs(): Array<{ label: string; url: string }> {
		return [{ label: this.t("nav.home"), url: "/" }];
	}

	get sections(): AboutSection[] {
		return aboutSections(this.state.info, this.t, getCurrentLocale());
	}

	/** The page as plain text, as « Copier les informations » copies it. */
	get copyText(): string {
		return aboutCopyText(this.state.info, this.t, getCurrentLocale());
	}

	get links(): AboutLink[] {
		return [
			{ id: "website", label: this.t("about.link_website"), href: WEBSITE_URL, external: true },
			{ id: "source", label: this.t("about.link_source"), href: SOURCE_URL, external: true },
			{ id: "licenses", label: this.t("about.link_licenses"), href: "/options#licenses", external: false },
			{
				id: "issue",
				label: this.t("about.link_issue"),
				href: `${NEW_ISSUE_URL}?body=${encodeURIComponent(this.copyText)}`,
				external: true,
			},
		];
	}

	/** Opens an external link in the system browser, never in the app's WebView; navigates to an internal one. */
	async openLink(link: AboutLink): Promise<void> {
		if (!link.external) {
			this.navigate(link.href);
			return;
		}
		try {
			await openInBrowser(link.href);
			this.state.status = "";
		} catch {
			this.state.status = this.t("about.open_failed");
		}
	}

	async onCopyCommit(): Promise<void> {
		const result = await copyText(this.state.info.web.commit);
		this.state.status = this.t(result === "copied" ? "about.commit_copied" : "about.copy_failed");
	}

	async onCopyAll(): Promise<void> {
		const result = await copyText(this.copyText);
		this.state.status = this.t(result === "copied" ? "about.copied" : "about.copy_failed");
	}
}
