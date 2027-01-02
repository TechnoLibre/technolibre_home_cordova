// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The suite's Owl stub renders nothing: this file mounts the pages on the real Owl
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

import { mount } from "@odoo/owl";
import {
	isGoogleMavenGroup,
	mavenArtifactLink,
	nativeRegistryLink,
	npmLink,
	npmPackageUrl,
} from "../services/licences/registryLinks";
import { NATIVE_NOTICES } from "../services/licences/nativeLicences";
import { nativeGroupBySlug, THIRD_PARTY_NOTICES } from "../components/options/licenses/options_licenses_component";
import { OptionsLicenseReaderComponent } from "../components/options/licenses/options_license_reader_component";
import { OptionsNativeLicenseReaderComponent } from "../components/options/licenses/options_native_license_reader_component";
import { t } from "../i18n";

describe("npmPackageUrl", () => {
	it("links a plain and a scoped package, the scope's @ and / kept", () => {
		expect(npmPackageUrl("qrcode")).toBe("https://www.npmjs.com/package/qrcode");
		expect(npmPackageUrl("@capacitor/app")).toBe("https://www.npmjs.com/package/@capacitor/app");
		expect(npmPackageUrl("@breezystack/lamejs")).toBe("https://www.npmjs.com/package/@breezystack/lamejs");
		expect(npmPackageUrl("capacitor-plugin-safe-area")).toBe("https://www.npmjs.com/package/capacitor-plugin-safe-area");
		expect(npmPackageUrl("lodash.merge")).toBe("https://www.npmjs.com/package/lodash.merge");
		expect(npmPackageUrl("@scope/with~tilde")).toBe("https://www.npmjs.com/package/@scope/with~tilde");
	});

	it("refuses a name npm would refuse, rather than build a wrong address", () => {
		for (const name of ["", "Upper", "@scope", "@/pkg", "a/b", "@a/b/c", "has space", "../x", "a?b=c", "a#b"]) {
			expect(npmPackageUrl(name), name).toBeNull();
		}
	});
});

describe("mavenArtifactLink", () => {
	it("links an artifact of Maven Central on central.sonatype.com", () => {
		expect(mavenArtifactLink("com.google.code.gson:gson")).toEqual({
			registry: "Maven Central",
			url: "https://central.sonatype.com/artifact/com.google.code.gson/gson",
		});
		expect(mavenArtifactLink("commons-io:commons-io")!.url).toBe("https://central.sonatype.com/artifact/commons-io/commons-io");
	});

	it("links a group Google hosts on Google's Maven index, which Maven Central does not serve", () => {
		expect(mavenArtifactLink("androidx.activity:activity")).toEqual({
			registry: "Google Maven",
			url: "https://maven.google.com/web/index.html#androidx.activity:activity",
		});
		for (const g of ["androidx.core", "com.google.android.gms", "com.google.android.material", "com.google.mlkit", "com.google.firebase", "com.android.tools"]) {
			expect(isGoogleMavenGroup(g), g).toBe(true);
		}
		for (const g of ["com.google.guava", "com.google.code.gson", "com.google.androidx", "androidxx", "org.jetbrains.kotlin"]) {
			expect(isGoogleMavenGroup(g), g).toBe(false);
		}
	});

	it("links an artifact JitPack serves on its JitPack page, not on Maven Central which has no such page", () => {
		expect(mavenArtifactLink("com.github.triniwiz:fancycamera")).toEqual({
			registry: "JitPack",
			url: "https://jitpack.io/#triniwiz/fancycamera",
		});
		// A com.github group published to Maven Central stays there
		expect(mavenArtifactLink("com.github.mwiede:jsch")).toEqual({
			registry: "Maven Central",
			url: "https://central.sonatype.com/artifact/com.github.mwiede/jsch",
		});
	});

	it("every com.github artifact of the list has a decided registry", () => {
		// JitPack serves com.github.<user> groups too: a new one must be looked up
		// and, when Gradle takes it from jitpack.io, added to JITPACK_REPOSITORIES
		const registries = Object.fromEntries(
			NATIVE_NOTICES.filter((n) => n.origin === "maven" && n.name.startsWith("com.github."))
				.map((n) => [n.name, mavenArtifactLink(n.name)?.registry]),
		);
		expect(registries).toEqual({
			"com.github.mwiede:jsch": "Maven Central",
			"com.github.triniwiz:fancycamera": "JitPack",
		});
	});

	it("omits a coordinate that is not exactly group:artifact", () => {
		for (const c of ["", "gson", "a:b:c", ":b", "a:", "a b:c", "a/b:c"]) expect(mavenArtifactLink(c), c).toBeNull();
	});
});

describe("nativeRegistryLink", () => {
	it("every Maven artifact and Capacitor plugin of the list gets a link, the C++ code none", () => {
		for (const n of NATIVE_NOTICES) {
			const link = nativeRegistryLink(n);
			if (n.origin === "native-code") expect(link, n.name).toBeNull();
			else expect(link?.url, n.name).toMatch(/^https:\/\//);
			if (n.origin === "capacitor") expect(link!.registry, n.name).toBe("npm");
		}
	});
});

describe("the licences pages link to the registries", () => {
	/** Owl renders on the next animation frame. */
	const flush = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
	let host: HTMLElement;
	let destroy: (() => void) | null = null;

	async function mountWith(
		component: typeof OptionsLicenseReaderComponent | typeof OptionsNativeLicenseReaderComponent,
		params: Map<string, string>,
	): Promise<void> {
		const env = { router: { getRouteParams: () => params } };
		const c = await mount(component, host, { props: {}, env } as unknown as Parameters<typeof mount>[2]);
		destroy = () => (c as unknown as { __owl__: { app: { destroy(): void } } }).__owl__.app.destroy();
		await flush();
	}

	const registryLinks = () => [...host.querySelectorAll<HTMLAnchorElement>("a.license-reader__registry")];

	beforeEach(() => {
		localStorage.setItem("app_lang", "fr");
		host = document.createElement("div");
		document.body.appendChild(host);
		openInBrowser.mockClear();
		openInBrowser.mockImplementation(async () => {});
	});

	afterEach(() => {
		destroy?.();
		destroy = null;
		host.remove();
	});

	it("the npm packages of the web bundle name their package; data and fonts have none", () => {
		const npm = Object.fromEntries(THIRD_PARTY_NOTICES.map((n) => [n.id, n.npmPackage]));
		expect(npm).toEqual({
			lamejs: "@breezystack/lamejs",
			"cldr-emoji": undefined,
			qrcode: "qrcode",
			dijkstrajs: "dijkstrajs",
			"open-sans": undefined,
			"atkinson-hyperlegible": undefined,
			opendyslexic: undefined,
			lexend: undefined,
		});
		for (const n of THIRD_PARTY_NOTICES) if (n.npmPackage) expect(npmLink(n.npmPackage), n.id).not.toBeNull();
	});

	it("a web library's page links its npm page and opens it in the system browser", async () => {
		await mountWith(OptionsLicenseReaderComponent, new Map([["id", "lamejs"]]));
		const [link] = registryLinks();
		expect(link.getAttribute("href")).toBe("https://www.npmjs.com/package/@breezystack/lamejs");
		expect(link.textContent).toContain(t("options.licenses_registry_link", { registry: "npm" }));
		expect(link.getAttribute("target")).toBeNull();
		link.click();
		await flush();
		expect(openInBrowser).toHaveBeenCalledWith("https://www.npmjs.com/package/@breezystack/lamejs");
	});

	it("a font's page has no registry link, its licence text stays", async () => {
		await mountWith(OptionsLicenseReaderComponent, new Map([["id", "lexend"]]));
		expect(registryLinks()).toHaveLength(0);
		expect(host.querySelector('[role="tabpanel"]')!.textContent).toContain("SIL OPEN FONT LICENSE");
	});

	it("a native group lists a registry link per Maven and npm library, tied to the library's name", async () => {
		const mit = nativeGroupBySlug("mit")!;
		await mountWith(OptionsNativeLicenseReaderComponent, new Map([["slug", "mit"]]));
		const items = [...host.querySelectorAll(".native-licenses__item")];
		expect(items).toHaveLength(mit.notices.length);
		for (const [i, n] of mit.notices.entries()) {
			const link = items[i].querySelector<HTMLAnchorElement>("a.license-reader__registry");
			const expected = nativeRegistryLink(n);
			if (!expected) {
				expect(link, n.name).toBeNull();
				continue;
			}
			expect(link!.getAttribute("href"), n.name).toBe(expected.url);
			expect(link!.getAttribute("aria-describedby")).toBe(`native-licenses__name-${i}`);
		}
		const app = items[mit.notices.findIndex((n) => n.name === "@capacitor/app")];
		const link = app.querySelector<HTMLAnchorElement>("a.license-reader__registry")!;
		expect(link.getAttribute("href")).toBe("https://www.npmjs.com/package/@capacitor/app");
		link.click();
		await flush();
		expect(openInBrowser).toHaveBeenCalledWith("https://www.npmjs.com/package/@capacitor/app");
	});

	it("a native library's page links its Maven page; a browser that fails says so", async () => {
		openInBrowser.mockImplementation(async () => { throw new Error("no_app"); });
		await mountWith(OptionsNativeLicenseReaderComponent, new Map([["slug", "apache-2.0"], ["lib", "com.google.code.gson:gson"]]));
		const [link] = registryLinks();
		expect(link.getAttribute("href")).toBe("https://central.sonatype.com/artifact/com.google.code.gson/gson");
		expect(link.textContent).toContain(t("options.licenses_registry_link", { registry: "Maven Central" }));
		link.click();
		await flush();
		expect(openInBrowser).toHaveBeenCalledTimes(1);
		expect(host.querySelector('[role="status"]')!.textContent).toBe(t("options.licenses_open_failed"));
	});
});
