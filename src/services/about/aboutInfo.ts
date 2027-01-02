import { App } from "@capacitor/app";
import { Device } from "@capacitor/device";

import { BuildInfoPlugin, type NativeBuildInfo } from "../../plugins/buildInfoPlugin";
import { BUILD_IDENTITY, type BuildIdentity } from "./buildIdentity";

/**
 * What the « État du logiciel » page shows: the app's version, the build's
 * identity (the web bundle's, from BUILD_IDENTITY, and the APK's, from
 * BuildInfoPlugin) and the platform it runs on. Only these fields are kept
 * from the platform's answers: neither the device's model nor its name, set
 * by its owner, enter it, so the page and the text it copies carry neither.
 */
export interface AboutInfo {
	appName: string;
	/** versionName of the APK; "" when unknown. */
	versionName: string;
	/** versionCode of the APK; "" when unknown. */
	versionCode: string;
	/** "debug" or "release"; "" when no APK answered (the web). */
	buildType: string;
	/** The Gradle switches of the APK (« -PlanCleartext »). */
	switches: string[];
	/** The Vite mode of the web bundle (production, development…). */
	webMode: string;
	/** The web bundle's identity. */
	web: BuildIdentity;
	/** The commit, branch and state the APK was built from; null when no APK answered or it could not tell. */
	apk: { commit: string; branch: string; dirty: boolean } | null;
	/** Android's version; "" on another system. */
	androidVersion: string;
	/** Android's API level; null on another system. */
	apiLevel: number | null;
	/** The WebView's (or browser's) version; "" when unknown. */
	webViewVersion: string;
}

/** The answers readAboutInfo reads; each may reject, and tests pass their own. */
export interface AboutDeps {
	appInfo: () => Promise<{ name?: string; version?: string; build?: string }>;
	deviceInfo: () => Promise<{ operatingSystem?: string; osVersion?: string; androidSDKVersion?: number; webViewVersion?: string }>;
	buildInfo: () => Promise<Partial<NativeBuildInfo>>;
}

const PLATFORM: AboutDeps = {
	appInfo: () => App.getInfo(),
	deviceInfo: () => Device.getInfo(),
	buildInfo: () => BuildInfoPlugin.get(),
};

/** The title of the build's .env, else the product name. */
const APP_TITLE: string = import.meta.env.VITE_TITLE ?? "ERPLibre";

/** What the page knows before any platform answer: the web bundle's identity only. */
export function baseAboutInfo(web: BuildIdentity = BUILD_IDENTITY, webMode: string = import.meta.env.MODE ?? ""): AboutInfo {
	return {
		appName: APP_TITLE,
		versionName: "",
		versionCode: "",
		buildType: "",
		switches: [],
		webMode,
		web,
		apk: null,
		androidVersion: "",
		apiLevel: null,
		webViewVersion: "",
	};
}

/** The promise's value, or null when the call throws or rejects. */
async function settle<T>(call: () => Promise<T>): Promise<T | null> {
	try {
		return await call();
	} catch {
		return null;
	}
}

const text = (v: unknown): string => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

/**
 * Reads the app, device and build answers at once. The version comes from
 * App.getInfo, else from BuildInfoPlugin; a call that fails leaves its
 * fields empty.
 */
export async function readAboutInfo(base: AboutInfo = baseAboutInfo(), deps: AboutDeps = PLATFORM): Promise<AboutInfo> {
	const [app, device, build] = await Promise.all([
		settle(deps.appInfo),
		settle(deps.deviceInfo),
		settle(deps.buildInfo),
	]);
	const commit = text(build?.commit);
	const switches: unknown = build?.switches;
	const android = device?.operatingSystem === "android";
	return {
		...base,
		appName: text(app?.name) || base.appName,
		versionName: text(app?.version) || text(build?.versionName),
		versionCode: text(app?.build) || text(build?.versionCode),
		buildType: text(build?.buildType),
		switches: Array.isArray(switches) ? switches.filter((s): s is string => typeof s === "string") : [],
		apk: /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(commit)
			? { commit, branch: text(build?.branch), dirty: build?.dirty === true }
			: null,
		androidVersion: android ? text(device?.osVersion) : "",
		apiLevel: android && typeof device?.androidSDKVersion === "number" ? device.androidSDKVersion : null,
		webViewVersion: text(device?.webViewVersion),
	};
}

/** One line of the page: its label, the value shown, and the value copied when it differs. */
export interface AboutRow {
	id: string;
	label: string;
	value: string;
	/** The value in the copied text: the full hash of a commit, the ISO form of a date. */
	copyValue?: string;
	/** Shown in a fixed-width font: a hash, a branch. */
	mono?: boolean;
}

export interface AboutSection {
	id: "app" | "source" | "platform";
	title: string;
	rows: AboutRow[];
}

/** The translation function, as `t` of src/i18n. */
type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Shown for a value that does not apply here or that the platform did not give. */
export const NOT_AVAILABLE = "—";

/** An ISO date as the locale writes it, date and time; the text unchanged when it does not parse. */
export function formatDate(iso: string, locale: string): string {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return iso;
	return new Intl.DateTimeFormat(locale === "en" ? "en-CA" : "fr-CA", { dateStyle: "medium", timeStyle: "short" }).format(d);
}

/** The branch line of the web bundle: its name, its tag when detached on one, « détaché » without, unknown without a commit. */
function branchValue(web: BuildIdentity, tr: Translate): string {
	if (!web.commit) return tr("about.unknown");
	if (!web.detached) return web.branch;
	return web.tag ? tr("about.branch_tag", { tag: web.tag }) : tr("about.detached");
}

function treeValue(dirty: boolean | null, tr: Translate): string {
	if (dirty === null) return tr("about.unknown");
	return dirty ? tr("about.tree_dirty") : tr("about.tree_clean");
}

/**
 * The page's sections. A git field the build could not read reads « inconnu »
 * (about.unknown); a platform field that does not apply, or that no platform
 * answered, reads NOT_AVAILABLE. git describe shows only when a tag reaches
 * the commit; the APK's commit only when it differs from the web bundle's,
 * which is the case of a bundle and an APK built from different checkouts.
 */
export function aboutSections(info: AboutInfo, tr: Translate, locale: string): AboutSection[] {
	const unknown = tr("about.unknown");
	const web = info.web;
	const version = info.versionName
		? info.versionCode ? `${info.versionName} (${info.versionCode})` : info.versionName
		: NOT_AVAILABLE;
	const build = info.buildType ? [info.buildType, ...info.switches].join(" · ") : NOT_AVAILABLE;
	const date = (iso: string): Pick<AboutRow, "value" | "copyValue"> =>
		iso ? { value: formatDate(iso, locale), copyValue: iso } : { value: unknown };

	const source: AboutRow[] = [
		{ id: "commit", label: tr("about.commit"), value: web.commitShort || unknown, copyValue: web.commit || unknown, mono: true },
		{ id: "branch", label: tr("about.branch"), value: branchValue(web, tr), mono: !!web.commit && !web.detached },
		{ id: "tree", label: tr("about.tree"), value: treeValue(web.dirty, tr) },
	];
	if (web.describe) source.push({ id: "describe", label: tr("about.describe"), value: web.describe, mono: true });
	source.push({ id: "commit_date", label: tr("about.commit_date"), ...date(web.commitDate) });
	source.push({ id: "build_date", label: tr("about.build_date"), ...date(web.buildDate) });
	if (info.apk && info.apk.commit !== web.commit) {
		const apk = info.apk;
		const parts = [apk.commit.slice(0, 9)];
		if (apk.branch) parts.push(apk.branch);
		if (apk.dirty) parts.push(tr("about.tree_dirty_short"));
		source.push({
			id: "apk_commit",
			label: tr("about.apk_commit"),
			value: parts.join(" · "),
			copyValue: [apk.commit, ...parts.slice(1)].join(" · "),
			mono: true,
		});
	}

	return [
		{
			id: "app",
			title: tr("about.section_app"),
			rows: [
				{ id: "name", label: tr("about.app_name"), value: info.appName },
				{ id: "version", label: tr("about.version"), value: version },
				{ id: "build", label: tr("about.build_type"), value: build },
				{ id: "web_mode", label: tr("about.web_mode"), value: info.webMode || NOT_AVAILABLE },
			],
		},
		{ id: "source", title: tr("about.section_source"), rows: source },
		{
			id: "platform",
			title: tr("about.section_platform"),
			rows: [
				{
					id: "android",
					label: tr("about.android"),
					value: info.androidVersion
						? info.apiLevel !== null ? tr("about.android_value", { version: info.androidVersion, api: info.apiLevel }) : info.androidVersion
						: NOT_AVAILABLE,
				},
				{ id: "webview", label: tr("about.webview"), value: info.webViewVersion || NOT_AVAILABLE },
				{ id: "capacitor", label: tr("about.capacitor"), value: web.capacitor || unknown },
			],
		},
	];
}

/**
 * The page as plain text for a bug report: a title line, then one
 * « label: value » line per row, each section after a blank line, the full
 * hashes and ISO dates in place of their short forms. Built from the rows
 * only, so it holds nothing the page does not show.
 */
export function aboutCopyText(info: AboutInfo, tr: Translate, locale: string): string {
	const lines = [`${info.appName} — ${tr("about.title")}`];
	for (const section of aboutSections(info, tr, locale)) {
		lines.push("", `[${section.title}]`);
		for (const row of section.rows) lines.push(`${row.label}: ${row.copyValue ?? row.value}`);
	}
	return lines.join("\n");
}
