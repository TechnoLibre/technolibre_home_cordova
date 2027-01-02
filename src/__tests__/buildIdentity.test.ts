import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
	BUILD_IDENTITY,
	identityFromGit,
	NO_GIT,
	normalizeIdentity,
	UNKNOWN_IDENTITY,
	type GitOutputs,
} from "../services/about/buildIdentity";
import { gitEnvForDirectory, installedVersion, readBuildIdentity, readGitOutputs } from "../../vite.config";

const HASH = "0123456789abcdef0123456789abcdef01234567";
const BUILT = "2027-01-02T10:00:00.000Z";

/** The outputs of a clean checkout of branch dev/x, tagless, each with git's trailing newline. */
const CLEAN: GitOutputs = {
	revParse: HASH + "\n",
	revParseShort: "012345678\n",
	symbolicRef: "dev/x\n",
	exactTag: null,
	describe: "012345678\n",
	status: "",
	commitDate: "2026-12-30T08:15:00-05:00\n",
};

describe("identityFromGit", () => {
	it("reads a clean checkout of a branch", () => {
		expect(identityFromGit(CLEAN, BUILT, "8.6.3")).toEqual({
			commit: HASH,
			commitShort: "012345678",
			branch: "dev/x",
			detached: false,
			tag: "",
			dirty: false,
			describe: "",
			commitDate: "2026-12-30T08:15:00-05:00",
			buildDate: BUILT,
			capacitor: "8.6.3",
		});
	});

	it("marks a tree with modified tracked files dirty", () => {
		const id = identityFromGit({ ...CLEAN, status: " M src/a.ts\n", describe: "012345678-dirty\n" }, BUILT);
		expect(id.dirty).toBe(true);
		expect(id.describe).toBe("");
	});

	it("keeps describe only when a tag reaches the commit", () => {
		expect(identityFromGit({ ...CLEAN, describe: "v1.2-3-g012345678-dirty\n" }, BUILT).describe).toBe("v1.2-3-g012345678-dirty");
	});

	it("a detached HEAD names its exact tag, or none", () => {
		const onTag = identityFromGit({ ...CLEAN, symbolicRef: null, exactTag: "v1.2\n" }, BUILT);
		expect(onTag).toMatchObject({ branch: "", detached: true, tag: "v1.2" });
		const bare = identityFromGit({ ...CLEAN, symbolicRef: null, exactTag: null }, BUILT);
		expect(bare).toMatchObject({ branch: "", detached: true, tag: "" });
		// On a branch, a tag on HEAD is not the branch line's business
		expect(identityFromGit({ ...CLEAN, exactTag: "v1.2" }, BUILT).tag).toBe("");
	});

	it("an unknown status leaves dirty unknown", () => {
		expect(identityFromGit({ ...CLEAN, status: null }, BUILT).dirty).toBeNull();
	});

	it("falls back to the hash's first 7 characters when git's abbreviation is missing or foreign", () => {
		expect(identityFromGit({ ...CLEAN, revParseShort: null }, BUILT).commitShort).toBe("0123456");
		expect(identityFromGit({ ...CLEAN, revParseShort: "fffffff" }, BUILT).commitShort).toBe("0123456");
	});

	it("without git, every git field is unknown and the build still has its date", () => {
		expect(identityFromGit(NO_GIT, BUILT, "8.6.3")).toEqual({ ...UNKNOWN_IDENTITY, buildDate: BUILT, capacitor: "8.6.3" });
	});

	it("a HEAD that is not a full hash discards the other outputs", () => {
		for (const revParse of ["", "HEAD\n", "fatal: not a git repository", HASH.slice(0, 39)]) {
			const id = identityFromGit({ ...CLEAN, revParse }, BUILT);
			expect(id, revParse).toEqual({ ...UNKNOWN_IDENTITY, buildDate: BUILT });
		}
	});

	it("accepts a SHA-256 commit", () => {
		const sha256 = HASH + "0123456789abcdef01234567";
		expect(identityFromGit({ ...CLEAN, revParse: sha256 }, BUILT).commit).toBe(sha256);
	});

	it("drops a date that does not parse", () => {
		expect(identityFromGit({ ...CLEAN, commitDate: "yesterday" }, "soon").commitDate).toBe("");
		expect(identityFromGit({ ...CLEAN, commitDate: "yesterday" }, "soon").buildDate).toBe("");
	});
});

describe("normalizeIdentity", () => {
	it("gives the unknown identity for anything that is not an object", () => {
		for (const raw of [undefined, null, "x", 3, true]) expect(normalizeIdentity(raw)).toEqual(UNKNOWN_IDENTITY);
	});

	it("keeps a well-formed identity as it is", () => {
		const id = identityFromGit(CLEAN, BUILT, "8.6.3");
		expect(normalizeIdentity(JSON.parse(JSON.stringify(id)))).toEqual(id);
	});

	it("takes the default of each field of the wrong type", () => {
		const id = normalizeIdentity({ commit: HASH, commitShort: 5, branch: ["x"], detached: "yes", dirty: "no", buildDate: 7 });
		expect(id).toEqual({ ...UNKNOWN_IDENTITY, commit: HASH, commitShort: "0123456" });
	});

	it("clears the git fields when the commit is no hash", () => {
		expect(normalizeIdentity({ commit: "main", branch: "main", dirty: true, capacitor: "8" })).toEqual({
			...UNKNOWN_IDENTITY,
			capacitor: "8",
		});
	});

	it("Vitest defines no identity: the bundle's reads as unknown", () => {
		expect(BUILD_IDENTITY).toEqual(UNKNOWN_IDENTITY);
	});
});

describe("readGitOutputs / readBuildIdentity (vite.config.ts)", () => {
	const git = (cwd: string, ...args: string[]): string =>
		execFileSync("git", ["-C", cwd, ...args], { env: gitEnvForDirectory(), encoding: "utf8" });
	const dirs: string[] = [];
	const tmp = (prefix: string) => {
		const d = mkdtempSync(join(tmpdir(), prefix));
		dirs.push(d);
		return d;
	};
	/** A repository with one commit on branch `work`. */
	const repo = (): string => {
		const d = tmp("identity-repo-");
		git(d, "init", "-q", "-b", "work");
		writeFileSync(join(d, "a.txt"), "a");
		git(d, "add", "a.txt");
		git(d, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "-m", "one");
		return d;
	};

	afterEach(() => {
		for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	});

	it("reads the commit, branch and state of the directory's own repository", () => {
		const d = repo();
		const id = readBuildIdentity(d, new Date(BUILT));
		expect(id.commit).toBe(git(d, "rev-parse", "HEAD").trim());
		expect(id).toMatchObject({ branch: "work", detached: false, dirty: false, buildDate: BUILT });
		writeFileSync(join(d, "a.txt"), "b");
		expect(readBuildIdentity(d).dirty).toBe(true);
		// An untracked file leaves the tree clean, as git describe --dirty does
		git(d, "checkout", "-q", "a.txt");
		writeFileSync(join(d, "new.txt"), "n");
		expect(readBuildIdentity(d).dirty).toBe(false);
	});

	it("a detached HEAD on a tag names the tag", () => {
		const d = repo();
		git(d, "tag", "v9");
		git(d, "checkout", "-q", "--detach");
		expect(readBuildIdentity(d)).toMatchObject({ branch: "", detached: true, tag: "v9", describe: "v9" });
	});

	it("a directory outside any repository gives NO_GIT", () => {
		expect(readGitOutputs(tmp("identity-none-"))).toEqual(NO_GIT);
	});

	it("a subdirectory of another repository gives NO_GIT, not that repository's commit", () => {
		const d = repo();
		mkdirSync(join(d, "app"));
		expect(readGitOutputs(join(d, "app"))).toEqual(NO_GIT);
	});

	it("installedVersion reads a package's version, empty when absent", () => {
		const d = tmp("identity-pkg-");
		mkdirSync(join(d, "node_modules", "@scope", "pkg"), { recursive: true });
		writeFileSync(join(d, "node_modules", "@scope", "pkg", "package.json"), JSON.stringify({ version: "1.2.3" }));
		expect(installedVersion(d, "@scope/pkg")).toBe("1.2.3");
		expect(installedVersion(d, "missing")).toBe("");
	});
});
