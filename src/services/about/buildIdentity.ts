/**
 * The identity of the web bundle: the git commit it was built from, its
 * branch, whether the tree carried uncommitted changes, the commit and build
 * dates and the Capacitor version.
 *
 * vite.config.ts runs the git commands once per build (readGitOutputs), turns
 * their outputs into a BuildIdentity with identityFromGit and hands it to the
 * bundle as the define `__BUILD_IDENTITY__`. BUILD_IDENTITY reads that define
 * through normalizeIdentity, so a value of the wrong shape, or none at all (a
 * Vitest run, which defines nothing), gives UNKNOWN_IDENTITY's empty fields
 * instead of a crash. This module imports nothing: the Vite config loads it
 * in Node, the app in the WebView.
 */

export interface BuildIdentity {
	/** Full hash of the commit built; "" when git could not tell. */
	commit: string;
	/** The abbreviation git gives that commit (`rev-parse --short`); "" with commit. */
	commitShort: string;
	/** The branch checked out; "" when HEAD is detached or git could not tell. */
	branch: string;
	/** True when a known commit was checked out with a detached HEAD. */
	detached: boolean;
	/** The tag HEAD sits exactly on when detached; "" otherwise. */
	tag: string;
	/** True when tracked files differed from the commit; null when git could not tell. */
	dirty: boolean | null;
	/** `git describe --tags --always --dirty` when a tag reaches the commit; "" when none does. */
	describe: string;
	/** Committer date of the commit, ISO 8601; "" when unknown. */
	commitDate: string;
	/** When the bundle was built, ISO 8601; "" when unknown. */
	buildDate: string;
	/** Version of @capacitor/core the bundle was built with; "" when unknown. */
	capacitor: string;
}

/**
 * The raw stdout of each git command the build runs, null for a command that
 * failed or could not start (no git, no repository, a detached HEAD for
 * symbolic-ref, no tag on HEAD for the exact match).
 */
export interface GitOutputs {
	/** `git rev-parse HEAD` */
	revParse: string | null;
	/** `git rev-parse --short HEAD` */
	revParseShort: string | null;
	/** `git symbolic-ref --short -q HEAD` */
	symbolicRef: string | null;
	/** `git describe --tags --exact-match HEAD` */
	exactTag: string | null;
	/** `git describe --tags --always --dirty` */
	describe: string | null;
	/** `git status --porcelain --untracked-files=no` */
	status: string | null;
	/** `git log -1 --format=%cI` */
	commitDate: string | null;
}

/** Every command failed: what a tarball or a CI checkout without .git gives. */
export const NO_GIT: GitOutputs = {
	revParse: null,
	revParseShort: null,
	symbolicRef: null,
	exactTag: null,
	describe: null,
	status: null,
	commitDate: null,
};

/** The identity of a build nothing is known about. */
export const UNKNOWN_IDENTITY: BuildIdentity = {
	commit: "",
	commitShort: "",
	branch: "",
	detached: false,
	tag: "",
	dirty: null,
	describe: "",
	commitDate: "",
	buildDate: "",
	capacitor: "",
};

const FULL_HASH = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
/** What `describe --always` prints when no tag reaches the commit: the abbreviated hash, maybe marked dirty. */
const BARE_DESCRIBE = /^[0-9a-f]{4,64}(-dirty)?$/;

/** The text as an ISO 8601 date when it parses as a date, else "". */
function isoDate(text: string | null): string {
	const value = (text ?? "").trim();
	if (!value || Number.isNaN(Date.parse(value))) return "";
	return value;
}

/**
 * The identity the git outputs describe. A HEAD that is not a full hash
 * (SHA-1 or SHA-256) makes every git field unknown, whatever the other
 * outputs say: they cannot belong to a commit git did not name. The short
 * hash is git's own abbreviation when it is a prefix of the commit, else its
 * first 7 characters. buildDate and capacitor are passed through.
 */
export function identityFromGit(out: GitOutputs, buildDate: string, capacitor = ""): BuildIdentity {
	const base = { ...UNKNOWN_IDENTITY, buildDate: isoDate(buildDate), capacitor: capacitor.trim() };
	const commit = (out.revParse ?? "").trim().toLowerCase();
	if (!FULL_HASH.test(commit)) return base;
	const givenShort = (out.revParseShort ?? "").trim().toLowerCase();
	const commitShort = givenShort.length >= 4 && commit.startsWith(givenShort) ? givenShort : commit.slice(0, 7);
	const branch = (out.symbolicRef ?? "").trim();
	const detached = branch === "";
	const describe = (out.describe ?? "").trim();
	return {
		...base,
		commit,
		commitShort,
		branch,
		detached,
		tag: detached ? (out.exactTag ?? "").trim() : "",
		dirty: out.status === null ? null : out.status.trim() !== "",
		describe: BARE_DESCRIBE.test(describe) ? "" : describe,
		commitDate: isoDate(out.commitDate),
	};
}

/**
 * A BuildIdentity from any value: each field of the right type is kept, any
 * other takes UNKNOWN_IDENTITY's. A commit that is not a full hash clears
 * every git field, as identityFromGit does.
 */
export function normalizeIdentity(raw: unknown): BuildIdentity {
	if (raw === null || typeof raw !== "object") return { ...UNKNOWN_IDENTITY };
	const r = raw as Record<string, unknown>;
	const str = (key: keyof BuildIdentity) => (typeof r[key] === "string" ? (r[key] as string).trim() : "");
	const base = { ...UNKNOWN_IDENTITY, buildDate: isoDate(str("buildDate")), capacitor: str("capacitor") };
	const commit = str("commit").toLowerCase();
	if (!FULL_HASH.test(commit)) return base;
	const short = str("commitShort").toLowerCase();
	return {
		...base,
		commit,
		commitShort: short && commit.startsWith(short) ? short : commit.slice(0, 7),
		branch: str("branch"),
		detached: r.detached === true,
		tag: str("tag"),
		dirty: typeof r.dirty === "boolean" ? r.dirty : null,
		describe: str("describe"),
		commitDate: isoDate(str("commitDate")),
	};
}

/** The identity of the running bundle, as the build defined it; UNKNOWN_IDENTITY's fields where it did not. */
export const BUILD_IDENTITY: BuildIdentity = normalizeIdentity(
	typeof __BUILD_IDENTITY__ === "undefined" ? undefined : __BUILD_IDENTITY__,
);
