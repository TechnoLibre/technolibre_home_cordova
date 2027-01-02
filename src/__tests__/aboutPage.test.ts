// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the page on the real Owl
vi.mock("@odoo/owl", async () => await import("../testing/realOwl"));
vi.mock("../components/heading/heading_component", async () => {
	const { Component, xml } = await import("@odoo/owl");
	class HeadingComponent extends Component {
		static template = xml`<div class="heading-stub" t-esc="props.title"/>`;
	}
	return { HeadingComponent };
});
const openInBrowser = vi.hoisted(() => vi.fn(async (_url: string) => {}));
vi.mock("../services/openInBrowser", () => ({ openInBrowser }));
const platform = vi.hoisted(() => ({ info: null as import("../services/about/aboutInfo").AboutInfo | null }));
vi.mock("../services/about/aboutInfo", async (importOriginal) => {
	const real = await importOriginal<typeof import("../services/about/aboutInfo")>();
	// The page calls it with its base only: it gets the info a test set; a test passing its own deps gets the real read
	const readAboutInfo: typeof real.readAboutInfo = async (base, deps) =>
		deps ? real.readAboutInfo(base, deps) : platform.info ?? base ?? real.baseAboutInfo();
	return { ...real, readAboutInfo };
});

import { mount } from "@odoo/owl";
import { AboutComponent } from "../components/about/about_component";
import {
	aboutCopyText,
	aboutSections,
	baseAboutInfo,
	NOT_AVAILABLE,
	readAboutInfo,
	type AboutDeps,
	type AboutInfo,
} from "../services/about/aboutInfo";
import { identityFromGit, UNKNOWN_IDENTITY, type BuildIdentity } from "../services/about/buildIdentity";
import { NEW_ISSUE_URL, SOURCE_URL, WEBSITE_URL } from "../constants/projectLinks";
import { routes } from "../js/routes";
import { t } from "../i18n";

const HASH = "0123456789abcdef0123456789abcdef01234567";
const APK_HASH = "fedcba9876543210fedcba9876543210fedcba98";

const WEB: BuildIdentity = identityFromGit(
	{
		revParse: HASH,
		revParseShort: "012345678",
		symbolicRef: "dev/mobile_home_about",
		exactTag: null,
		describe: "012345678",
		status: "",
		commitDate: "2026-12-30T08:15:00-05:00",
	},
	"2027-01-02T10:00:00.000Z",
	"8.6.3",
);

/** What App.getInfo answers, the app id included. */
const APP_INFO = { name: "ERPLibre", version: "2026.08.24.01", build: "2026082401", id: "ca.erplibre.home" };
/** What Device.getInfo answers on a phone, the device's model and owner-set name included. */
const DEVICE_INFO = {
	operatingSystem: "android",
	osVersion: "14",
	androidSDKVersion: 34,
	webViewVersion: "131.0.6778.135",
	model: "Model-QX42",
	manufacturer: "Maker-ZZ",
	name: "Phone of Someone",
};

const DEPS: AboutDeps = {
	appInfo: async () => APP_INFO,
	deviceInfo: async () => DEVICE_INFO,
	buildInfo: async () => ({
		versionName: "2026.08.24.01",
		versionCode: 2026082401,
		buildType: "debug",
		debug: true,
		commit: HASH,
		branch: "dev/mobile_home_about",
		dirty: false,
		switches: ["-PlanCleartext"],
	}),
};

const rejecting: AboutDeps = {
	appInfo: async () => { throw new Error("Not implemented on web."); },
	deviceInfo: () => { throw new Error("no plugin"); },
	buildInfo: async () => { throw new Error("BuildInfoPlugin does not have web implementation"); },
};

const rowsOf = (info: AboutInfo) =>
	Object.fromEntries(aboutSections(info, t, "fr").flatMap((s) => s.rows).map((r) => [r.id, r.value]));

describe("readAboutInfo", () => {
	it("keeps the app, build and platform fields it needs, and nothing of the device's identity", async () => {
		const info = await readAboutInfo(baseAboutInfo(WEB, "production"), DEPS);
		expect(info).toEqual({
			appName: "ERPLibre",
			versionName: "2026.08.24.01",
			versionCode: "2026082401",
			buildType: "debug",
			switches: ["-PlanCleartext"],
			webMode: "production",
			web: WEB,
			apk: { commit: HASH, branch: "dev/mobile_home_about", dirty: false },
			androidVersion: "14",
			apiLevel: 34,
			webViewVersion: "131.0.6778.135",
		});
	});

	it("takes the version from the native plugin when App.getInfo fails", async () => {
		const info = await readAboutInfo(baseAboutInfo(WEB, "production"), { ...DEPS, appInfo: rejecting.appInfo });
		expect(info.versionName).toBe("2026.08.24.01");
		expect(info.versionCode).toBe("2026082401");
	});

	it("every answer failing leaves the base fields, never a throw", async () => {
		const base = baseAboutInfo(WEB, "development");
		expect(await readAboutInfo(base, rejecting)).toEqual(base);
	});

	it("an APK commit that is no hash is no APK commit", async () => {
		const info = await readAboutInfo(baseAboutInfo(WEB), { ...DEPS, buildInfo: async () => ({ commit: "", branch: "x" }) });
		expect(info.apk).toBeNull();
		expect(info.buildType).toBe("");
	});

	it("another system than Android has no Android version nor API level", async () => {
		const info = await readAboutInfo(baseAboutInfo(WEB), {
			...DEPS,
			deviceInfo: async () => ({ operatingSystem: "windows", osVersion: "10", webViewVersion: "120" }),
		});
		expect(info.androidVersion).toBe("");
		expect(info.apiLevel).toBeNull();
		expect(info.webViewVersion).toBe("120");
	});
});

describe("aboutSections", () => {
	beforeEach(() => localStorage.setItem("app_lang", "fr"));

	it("shows the values read", async () => {
		const rows = rowsOf(await readAboutInfo(baseAboutInfo(WEB, "production"), DEPS));
		expect(rows).toMatchObject({
			name: "ERPLibre",
			version: "2026.08.24.01 (2026082401)",
			build: "debug · -PlanCleartext",
			web_mode: "production",
			commit: "012345678",
			branch: "dev/mobile_home_about",
			tree: "propre",
			android: "14 (API 34)",
			webview: "131.0.6778.135",
			capacitor: "8.6.3",
		});
		expect(rows.commit_date).toMatch(/2026/);
		expect(rows.build_date).toMatch(/2027/);
		// The same commit on both sides: no APK line, no describe without a tag
		expect(rows.apk_commit).toBeUndefined();
		expect(rows.describe).toBeUndefined();
	});

	it("a build without git reads « inconnu », a platform that did not answer « — »", () => {
		const rows = rowsOf(baseAboutInfo({ ...UNKNOWN_IDENTITY }, ""));
		for (const id of ["commit", "branch", "tree", "commit_date", "build_date", "capacitor"]) expect(rows[id], id).toBe("inconnu");
		for (const id of ["version", "build", "web_mode", "android", "webview"]) expect(rows[id], id).toBe(NOT_AVAILABLE);
	});

	it("a detached HEAD reads its tag, or « détaché »", () => {
		expect(rowsOf(baseAboutInfo({ ...WEB, branch: "", detached: true, tag: "v2" })).branch).toBe("étiquette v2 (détaché)");
		expect(rowsOf(baseAboutInfo({ ...WEB, branch: "", detached: true, tag: "" })).branch).toBe("détaché (aucune branche)");
	});

	it("a dirty tree and a tag show", () => {
		const rows = rowsOf(baseAboutInfo({ ...WEB, dirty: true, describe: "v2-1-g012345678-dirty" }));
		expect(rows.tree).toBe("modifié : changements non commités");
		expect(rows.describe).toBe("v2-1-g012345678-dirty");
	});

	it("an APK built from another commit shows its commit, branch and state", () => {
		const info = { ...baseAboutInfo(WEB), apk: { commit: APK_HASH, branch: "main", dirty: true } };
		expect(rowsOf(info).apk_commit).toBe("fedcba987 · main · modifié");
	});

	it("speaks English when the app does", () => {
		localStorage.setItem("app_lang", "en");
		const rows = rowsOf(baseAboutInfo({ ...UNKNOWN_IDENTITY }, ""));
		expect(rows.commit).toBe("unknown");
	});
});

describe("aboutCopyText", () => {
	beforeEach(() => localStorage.setItem("app_lang", "fr"));

	it("copies every row with the full hash and ISO dates, and nothing of the device's identity", async () => {
		const info = await readAboutInfo(baseAboutInfo(WEB, "production"), { ...DEPS, buildInfo: async () => ({ ...(await DEPS.buildInfo()), commit: APK_HASH }) });
		const text = aboutCopyText(info, t, "fr");
		expect(text.split("\n")[0]).toBe("ERPLibre — État du logiciel");
		expect(text).toContain(`Commit: ${HASH}`);
		expect(text).toContain("Branche: dev/mobile_home_about");
		expect(text).toContain("Date du commit: 2026-12-30T08:15:00-05:00");
		expect(text).toContain("Date de construction: 2027-01-02T10:00:00.000Z");
		expect(text).toContain(`Commit de l'APK: ${APK_HASH} · dev/mobile_home_about`);
		expect(text).toContain("Construction: debug · -PlanCleartext");
		expect(text).toContain("Android: 14 (API 34)");
		for (const secret of ["Model-QX42", "Maker-ZZ", "Phone of Someone", "ca.erplibre.home"]) expect(text).not.toContain(secret);
		expect(text).not.toMatch(/password|mot de passe|token|secret/i);
	});
});

describe("AboutComponent", () => {
	/** Owl renders on the next animation frame. */
	const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
	let host: HTMLElement;
	let destroy: (() => void) | null = null;
	let navigated: string[];
	let clipboard: string[];

	async function mountAbout(info: AboutInfo): Promise<void> {
		platform.info = info;
		const mounted = await mount(AboutComponent, host, { props: {}, env: {} } as unknown as Parameters<typeof mount>[2]);
		const c = mounted as unknown as { navigate(url: string): void; __owl__: { app: { destroy(): void } } };
		c.navigate = (url: string) => navigated.push(url);
		destroy = () => c.__owl__.app.destroy();
		await flush();
		await flush();
	}

	const row = (id: string) => host.querySelector<HTMLElement>(`[data-row="${id}"]`);
	const link = (id: string) => host.querySelector<HTMLAnchorElement>(`[data-link="${id}"]`)!;
	const status = () => host.querySelector('[role="status"]')!.textContent;

	beforeEach(() => {
		localStorage.setItem("app_lang", "fr");
		host = document.createElement("div");
		document.body.appendChild(host);
		navigated = [];
		clipboard = [];
		openInBrowser.mockClear();
		openInBrowser.mockImplementation(async () => {});
		vi.stubGlobal("navigator", { clipboard: { writeText: async (s: string) => { clipboard.push(s); } } });
	});

	afterEach(() => {
		destroy?.();
		destroy = null;
		host.remove();
		platform.info = null;
		vi.unstubAllGlobals();
	});

	it("draws the sections, the commit with its full hash, and the links", async () => {
		await mountAbout(await readAboutInfo(baseAboutInfo(WEB, "production"), DEPS));
		expect(host.querySelector(".heading-stub")!.textContent).toBe("État du logiciel");
		expect([...host.querySelectorAll("h2")].map((h) => h.textContent)).toEqual([
			"Application", "Code source", "Plateforme", "Liens",
		]);
		expect(row("commit")!.querySelector("dt")!.textContent).toBe("Commit");
		expect(row("commit")!.textContent).toContain("012345678");
		expect(row("commit")!.querySelector(".about__hash")!.textContent).toBe(HASH);
		expect(row("version")!.querySelector("dd")!.textContent!.trim()).toBe("2026.08.24.01 (2026082401)");
		expect(row("android")!.querySelector("dd")!.textContent!.trim()).toBe("14 (API 34)");
		expect(row("model")).toBeNull();
		expect(link("website").getAttribute("href")).toBe(WEBSITE_URL);
		expect(link("source").getAttribute("href")).toBe(SOURCE_URL);
		expect(link("licenses").getAttribute("href")).toBe("/options#licenses");
		expect(link("issue").getAttribute("href")!.startsWith(NEW_ISSUE_URL + "?body=")).toBe(true);
	});

	it("without git nor platform, shows « inconnu » and « — » and no copy button for the hash", async () => {
		await mountAbout(baseAboutInfo({ ...UNKNOWN_IDENTITY }, ""));
		expect(row("commit")!.querySelector("dd")!.textContent!.trim()).toBe("inconnu");
		expect(row("android")!.querySelector("dd")!.textContent!.trim()).toBe("—");
		expect(host.querySelector("#about-copy-commit")).toBeNull();
	});

	it("« Copier » copies the full hash, « Copier les informations » the page's text", async () => {
		const info = await readAboutInfo(baseAboutInfo(WEB, "production"), DEPS);
		await mountAbout(info);
		const copyCommit = host.querySelector<HTMLButtonElement>("#about-copy-commit")!;
		expect(copyCommit.getAttribute("aria-label")).toBe("Copier l'empreinte complète du commit");
		copyCommit.click();
		await flush();
		expect(clipboard).toEqual([HASH]);
		expect(status()).toBe("Empreinte du commit copiée");
		host.querySelector<HTMLButtonElement>("#about-copy-all")!.click();
		await flush();
		expect(clipboard[1]).toBe(aboutCopyText(info, t, "fr"));
		expect(status()).toBe("Informations copiées");
	});

	it("external links go to the system browser, the licences link navigates", async () => {
		await mountAbout(await readAboutInfo(baseAboutInfo(WEB, "production"), DEPS));
		link("website").click();
		await flush();
		expect(openInBrowser).toHaveBeenCalledWith(WEBSITE_URL);
		link("issue").click();
		await flush();
		const issue = new URL(openInBrowser.mock.calls[1][0]);
		expect(issue.origin + issue.pathname).toBe(NEW_ISSUE_URL);
		expect(issue.searchParams.get("body")).toContain(`Commit: ${HASH}`);
		link("licenses").click();
		await flush();
		expect(navigated).toEqual(["/options#licenses"]);
		expect(openInBrowser).toHaveBeenCalledTimes(2);
	});

	it("a link no browser takes says so on the status line", async () => {
		openInBrowser.mockImplementation(async () => { throw new Error("no_app"); });
		await mountAbout(baseAboutInfo(WEB));
		link("source").click();
		await flush();
		expect(status()).toBe("Impossible d'ouvrir le lien");
	});

	it("is the page of /about", () => {
		expect(routes.find((r) => r.pathname === "/about")?.component).toBe(AboutComponent);
	});
});
