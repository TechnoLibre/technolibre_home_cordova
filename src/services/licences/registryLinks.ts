/**
 * The page of a library on the registry it is published to, for the
 * licences pages: npm for a JavaScript package, Maven Central, Google's
 * Maven repository or JitPack for a Maven artifact. Each address is generic, built
 * from the package's name alone: nothing is fetched.
 */
import type { NativeNotice } from "./nativeLicences";

export interface RegistryLink {
	/** The registry's name, shown in the link's text. */
	registry: "npm" | "Maven Central" | "Google Maven" | "JitPack";
	url: string;
}

/** An npm package name, scoped or not, as the registry accepts it. */
const NPM_NAME = /^(?:@([a-z0-9][a-z0-9._~-]*)\/)?([a-z0-9][a-z0-9._~-]*)$/;

/** A Maven group or artifact id. */
const MAVEN_ID = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;

/**
 * Groups published to Google's Maven repository (maven.google.com) only,
 * which Maven Central does not serve: the group itself or any group under it.
 */
const GOOGLE_MAVEN_GROUPS = ["androidx", "com.android", "com.google.android", "com.google.mlkit", "com.google.firebase"];

/**
 * Artifacts Gradle resolves from jitpack.io (android/build.gradle), mapped to
 * the GitHub repository JitPack builds them from. Maven Central has no page
 * for them. A com.github group alone does not tell: Maven Central also hosts
 * some, so each JitPack artifact is listed by its coordinate.
 */
const JITPACK_REPOSITORIES: ReadonlyMap<string, string> = new Map([
	["com.github.triniwiz:fancycamera", "triniwiz/fancycamera"],
]);

/**
 * https://www.npmjs.com/package/<name>, the scope's « @ » and « / » kept as
 * they are and each part percent-encoded; null for a name npm would refuse.
 */
export function npmPackageUrl(name: string): string | null {
	const m = NPM_NAME.exec(name.trim());
	if (!m) return null;
	const [, scope, pkg] = m;
	const path = scope ? `@${encodeURIComponent(scope)}/${encodeURIComponent(pkg)}` : encodeURIComponent(pkg);
	return `https://www.npmjs.com/package/${path}`;
}

/** Whether Maven artifacts of `group` live on Google's Maven repository rather than Maven Central. */
export function isGoogleMavenGroup(group: string): boolean {
	return GOOGLE_MAVEN_GROUPS.some((g) => group === g || group.startsWith(g + "."));
}

/**
 * The page of the Maven artifact « group:artifact »: its JitPack page for an
 * artifact of JITPACK_REPOSITORIES, Google's Maven index for a group it hosts
 * (isGoogleMavenGroup), else
 * https://central.sonatype.com/artifact/<group>/<artifact>. Null when the
 * coordinate is not exactly a group and an artifact.
 */
export function mavenArtifactLink(coordinate: string): RegistryLink | null {
	const parts = coordinate.trim().split(":");
	if (parts.length !== 2) return null;
	const [group, artifact] = parts;
	if (!MAVEN_ID.test(group) || !MAVEN_ID.test(artifact)) return null;
	const jitpack = JITPACK_REPOSITORIES.get(`${group}:${artifact}`);
	if (jitpack) return { registry: "JitPack", url: `https://jitpack.io/#${jitpack}` };
	if (isGoogleMavenGroup(group)) {
		return { registry: "Google Maven", url: `https://maven.google.com/web/index.html#${group}:${artifact}` };
	}
	return { registry: "Maven Central", url: `https://central.sonatype.com/artifact/${group}/${artifact}` };
}

/** The npm page of a package, as a RegistryLink; null for a name npm would refuse. */
export function npmLink(name: string): RegistryLink | null {
	const url = npmPackageUrl(name);
	return url ? { registry: "npm", url } : null;
}

/**
 * The registry page of an Android native library: Maven for a Maven
 * artifact, npm for a Capacitor plugin (an npm package); null for the C++
 * code, published to no registry.
 */
export function nativeRegistryLink(notice: Pick<NativeNotice, "name" | "origin">): RegistryLink | null {
	if (notice.origin === "maven") return mavenArtifactLink(notice.name);
	if (notice.origin === "capacitor") return npmLink(notice.name);
	return null;
}
