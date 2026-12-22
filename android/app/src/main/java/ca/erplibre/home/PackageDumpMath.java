package ca.erplibre.home;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * What the package visibility gate hides from the app audit, read by the
 * shell service from {@code dumpsys package}: every package installed for
 * one Android user, its flags, its installer, whether it is hidden on the
 * phone ({@code pm hide} or an administrator), whether it shares its
 * user id with other packages, and the sensitive permissions the system
 * granted it by default. Pure Java, no I/O: {@link #read} runs its fixed
 * commands through a {@link ShellRunner}.
 *
 * <p>The dump is several megabytes, so it is read line by line
 * ({@link ShellRunner#lines}) and only its {@code Packages:} section gives
 * packages; the read goes on to the end of the dump, so that a section
 * header an app writes is told from a real one ({@link Parser}), and the
 * blocks of {@code Hidden system packages:} (the system copies an update
 * replaced) are checked, never kept. Permissions are kept as their group
 * ({@link AppAuditMath#SENSITIVE}), not their name, and the shell's JSON
 * leaves out every field at its default ({@link #toJson}), so that a
 * package weighs about 70 characters and two thousand fit under
 * {@link ShellProtocol#MAX_REPLY_CHARS}.
 *
 * <p>The section prints the runtime permissions of a package under its
 * {@code User N:} line only when it has no shared user id; those of a
 * package with a {@code sharedUser=} line belong to its shared user,
 * which this section does not print. Such a package reads
 * {@code sharedUser} and no default grant: unread, not « none ».
 * dumpsys prints that line right after the app id, before the version
 * name, the first text an app writes; a {@code sharedUser=} line after
 * the {@code versionName=} line of its block breaks the reading, so that
 * no app can hide its own default grants behind one.
 *
 * <p>dumpsys prints a version name and other fields of an app as they
 * are, so an app can write lines of its own into the dump: a fake section
 * header, a fake package block, a fake {@code User N:} line. No free text
 * is trusted ({@link Parser}): any line that is not indented other than a
 * known header, a known header twice or not followed by its first block,
 * a hidden system block without the {@code SYSTEM} flag, a
 * {@code *** SERVICE} line, a block without its {@code User <target>:}
 * line, a package twice, or a field of a block given twice with two
 * values breaks the reading. dumpsys prints {@code pkgFlags=} and the
 * {@code User N:} lines after the version name, so a section header an
 * app writes is followed by the real end of its own block, which then
 * breaks one of these rules. The packages then meet the list of
 * {@code pm list packages -i -U --user N} ({@link #LIST_ARGS}), which
 * prints one package name, installer and uid per line: a listed package
 * the dump lacks or says hidden, a dumped one the list does not know
 * (unless hidden on the phone, which the list leaves out, or an APEX
 * module of {@link #APEX_LIST_ARGS}), or two app ids for one package make
 * the reading unread.
 *
 * <p>dumpsys prints {@code installerPackageName=} after the version name
 * and only when the package has an installer, so a sideloaded app can
 * write one of its own that no second line contradicts. The installer of
 * a package ({@link Pkg#installer}) is therefore the one the list and the
 * dump both give ({@link #confirmInstallers}); when either gives none or
 * they differ, it is null and the source reads « unknown », never a
 * store the list did not confirm. This keeps the rest of the reading:
 * a forged installer makes its app one to review, not the audit unread.
 * A phone that refuses {@code -i} falls back to the list without it, and
 * then no installer is confirmed.
 *
 * <p>The {@code SYSTEM} flag of a package ({@link Pkg#system}) is likewise
 * the one the dump's {@code pkgFlags=} line and the system list of
 * {@link #SYSTEM_LIST_ARGS} both give ({@link #confirmSystem}): a listed
 * package for which they disagree makes the reading unread, and when the
 * system list does not read, no package reads « system ».
 *
 * <p>A dump without its {@code Packages:} header, a command that does not
 * end with {@code 0}, a broken dump, a list that does not read or does not
 * match, or a list that lacks the app that reads it ({@link #complete})
 * reads as unread, never as « nothing hidden ».
 */
final class PackageDumpMath {

    private PackageDumpMath() {}

    /**
     * The packages section of the dump. {@code -t 55} lets dumpsys give
     * up before {@link #TIMEOUT_MS} and say so in a {@code *** SERVICE}
     * line, which breaks the reading, rather than be cut mid-line.
     */
    static final String[] PACKAGE_DUMP_ARGS = {"dumpsys", "-t", "55", "package", "packages"};
    /** The whole dump, when the first one does not print the section's header. */
    static final String[] PACKAGE_DUMP_FALLBACK_ARGS = {"dumpsys", "-t", "55", "package"};
    /** The dump walks every package: longer than {@link ShellProtocol#TIMEOUT_MS}. */
    static final long TIMEOUT_MS = 60_000;
    /**
     * The packages installed for the target user, each with its installer
     * and its uid, the authority the dump is checked against: {@code cmd},
     * else {@code pm}, then both without {@code -i}, whose lines name no
     * installer; {@link ShellProtocol#USER} written by
     * {@link ShellProtocol#forUser}.
     */
    static final String[][] LIST_ARGS = {
        {"cmd", "package", "list", "packages", "-i", "-U", "--user", ShellProtocol.USER},
        {"pm", "list", "packages", "-i", "-U", "--user", ShellProtocol.USER},
        {"cmd", "package", "list", "packages", "-U", "--user", ShellProtocol.USER},
        {"pm", "list", "packages", "-U", "--user", ShellProtocol.USER},
    };
    /**
     * The APEX modules of the target user, which the list above leaves out
     * and a recent dump prints among the packages; a phone that does not
     * know the option lists none.
     */
    static final String[][] APEX_LIST_ARGS = {
        {"cmd", "package", "list", "packages", "--apex-only", "-U", "--user", ShellProtocol.USER},
        {"pm", "list", "packages", "--apex-only", "-U", "--user", ShellProtocol.USER},
    };
    /**
     * The system packages of the target user, hidden ones included
     * ({@code -u}), the authority the {@code SYSTEM} flag of the dump is
     * checked against: {@code cmd}, else {@code pm}.
     */
    static final String[][] SYSTEM_LIST_ARGS = {
        {"cmd", "package", "list", "packages", "-s", "-u", "-U", "--user", ShellProtocol.USER},
        {"pm", "list", "packages", "-s", "-u", "-U", "--user", ShellProtocol.USER},
    };
    /** The permission flags of a grant the system made, not the user. */
    static final Set<String> DEFAULT_FLAGS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
        "GRANTED_BY_DEFAULT", "SYSTEM_FIXED", "POLICY_FIXED")));

    /** The header of the section read, alone on its line. */
    private static final String HEADER = "Packages:";
    /** The section that may follow it, its blocks opened by {@link #PACKAGE_BLOCK}. */
    private static final String HIDDEN_HEADER = "Hidden system packages:";
    /** The section after those two, in the whole dump only, its blocks opened by {@link #SHARED_BLOCK}. */
    private static final String SHARED_HEADER = "Shared users:";
    private static final String PACKAGE_BLOCK = "  Package [";
    /** What dumpsys writes when a service did not answer in time, or between the services of a whole dump. */
    private static final String SERVICE_LINE = "*** SERVICE";
    /** The longest error text a reading carries. */
    private static final int MAX_ERROR_CHARS = 200;

    private static final Pattern PACKAGE = Pattern.compile("^  Package \\[([^\\]]+)\\]");
    /** The block header of {@code Shared users:}, whole like {@link #PACKAGE}. */
    private static final Pattern SHARED_BLOCK = Pattern.compile("^  SharedUser \\[[^\\]]+\\]");
    private static final Pattern APP_ID = Pattern.compile("^\\s+(?:appId|userId)=(\\d+)");
    private static final Pattern PKG_FLAGS = Pattern.compile("^\\s+pkgFlags=\\[([^\\]]*)\\]");
    private static final Pattern INSTALLER = Pattern.compile("^\\s+installerPackageName=(\\S+)");
    private static final Pattern SHARED_USER = Pattern.compile("^\\s+sharedUser=(\\S*)");
    private static final Pattern VERSION_NAME = Pattern.compile("^\\s+versionName=");
    private static final Pattern USER = Pattern.compile("^\\s+User (\\d+): ");
    private static final Pattern INSTALLED = Pattern.compile("\\binstalled=(true|false)\\b");
    private static final Pattern HIDDEN = Pattern.compile("\\bhidden=(true|false)\\b");
    private static final Pattern PERMISSION = Pattern.compile(
        "^\\s+([\\w.]+): granted=(true|false)(?:, flags=\\[\\s*([^\\]]*?)\\s*\\])?");
    private static final Pattern FLAG_SEPARATOR = Pattern.compile("[|\\s]+");
    /** A package name: dot-separated words of letters, digits and underscores. */
    private static final Pattern PACKAGE_NAME = Pattern.compile("[A-Za-z0-9_]+(?:\\.[A-Za-z0-9_]+)*");
    /**
     * One line of the package list: its name, its installer with
     * {@code -i}, and its uid unless an APEX module.
     */
    private static final Pattern LIST_LINE = Pattern.compile("package:(" + PACKAGE_NAME.pattern() + ")"
        + "(?: +installer=(" + PACKAGE_NAME.pattern() + "))?(?: uid:(\\d+)(?:,\\d+)*)?");

    /** The error of a dump that breaks the rules of {@link Parser}. */
    static final String ERROR_MALFORMED = "dump_malformed";
    /** The error of a reading whose package list did not read. */
    static final String ERROR_LIST_UNREAD = "list_unread";
    /** The error of a dump that does not match the package list. */
    static final String ERROR_LIST_MISMATCH = "list_mismatch";

    /**
     * One package installed for the target user: {@code appId} -1 when the
     * dump gives none; {@code dumpSystem} the {@code SYSTEM} flag of the
     * dump, {@code system} the one the system list confirms
     * ({@link #confirmSystem}), false until then and when it does not;
     * {@code dumpInstaller} the installer of the dump,
     * null when none or « null »; {@code installer} the one the package
     * list confirms ({@link #confirmInstallers}), null until then and when
     * it does not; {@code sharedUser} when a {@code sharedUser=} line names its shared
     * user id; {@code defaultGranted} the groups of its granted sensitive
     * permissions that a flag of {@link #DEFAULT_FLAGS} marks, in the
     * order of {@link AppAuditMath#SENSITIVE}, without repeats.
     * {@code installed} becomes true once a {@code User <target>:} line
     * says so.
     */
    static final class Pkg {
        final String name;
        int appId = -1;
        boolean dumpSystem;
        boolean system;
        String dumpInstaller;
        String installer;
        boolean installed;
        boolean hidden;
        boolean sharedUser;
        final List<String> defaultGranted = new ArrayList<>();

        Pkg(String name) {
            this.name = name;
        }
    }

    /**
     * Reads the lines of the dump for one Android user, to its end. Before
     * the {@code Packages:} header every line is skipped. After it, a line
     * that is not indented is a section header: {@code Hidden system
     * packages:} may follow the section, then, in the whole dump only
     * ({@code whole}), {@code Shared users:}, after which the dump is left
     * unparsed; each known header comes once, and the first line that is
     * not blank after it opens its first block, a whole
     * {@code   Package [name]} or {@code   SharedUser [name]} header; any
     * other header before {@code Shared
     * users:} breaks the reading, and so does a known header after it.
     * {@code User N:} sets the current user; {@code runtime permissions:}
     * opens the permission list of that user, any other
     * {@code … permissions:} line, a new {@code User} or a new
     * {@code Package} closes it. Only the permissions of the target user
     * count. A trailing carriage return is dropped; a number too large for
     * an int is left unread.
     *
     * <p>The reading breaks ({@link #broken}, and {@link #line} answers
     * false) on a {@code *** SERVICE} line anywhere, a package name that is
     * not one, a line that starts as a {@code   Package [} block header
     * without being a whole one, a package given twice in its section, a
     * block without its
     * {@code User <target>:} line, a block of {@code Hidden system
     * packages:} whose {@code pkgFlags=} line lacks {@code SYSTEM}, or a
     * field of a block ({@code appId}, {@code pkgFlags}, the installer,
     * {@code sharedUser}, a {@code User N:} line) given twice with two
     * values: a line an app writes through its version name can only add
     * a field the dump already gives, and then it gives it twice. A header
     * an app writes to end its own block early is followed by the real end
     * of that block, its {@code pkgFlags=} and {@code User N:} lines: they
     * break the rule of the first block, of a hidden block's flag, or of a
     * field given twice. It breaks too on a {@code sharedUser=} line after
     * the block's first {@code versionName=} line, a field dumpsys prints
     * before it and only when set. The installer, also printed only when
     * set, is left to the package list ({@link #confirmInstallers}), the
     * {@code SYSTEM} flag to the system list ({@link #confirmSystem}).
     */
    static final class Parser implements ShellRunner.LineSink {
        /** The parts of the dump, in their order. */
        private static final int IN_PACKAGES = 0;
        private static final int IN_HIDDEN = 1;
        private static final int IN_SHARED = 2;
        private static final int IN_REST = 3;

        private final int user;
        private final boolean whole;
        private final List<Pkg> out = new ArrayList<>();
        private final Set<String> seen = new HashSet<>();
        private final Set<String> hiddenSeen = new HashSet<>();
        private final Set<String> headers = new HashSet<>();
        private boolean headerSeen;
        private boolean ended;
        private boolean closed;
        private String broken;
        private int section = IN_PACKAGES;
        /** The start of the line the last header must be followed by, null once it was. */
        private Pattern expected;
        private Pkg current;
        private boolean currentUserSeen;
        private boolean versionNameSeen;
        private boolean hiddenOpen;
        private boolean hiddenSystem;
        private final Map<String, String> fields = new HashMap<>();
        private int currentUser = -1;
        private boolean permissionsOpen;
        private final Set<String> byDefault = new HashSet<>();

        /** The parser of {@link #PACKAGE_DUMP_ARGS}. */
        Parser(int user) {
            this(user, false);
        }

        /** The parser of {@link #PACKAGE_DUMP_FALLBACK_ARGS} with {@code whole}. */
        Parser(int user, boolean whole) {
            this.user = user;
            this.whole = whole;
        }

        boolean headerSeen() {
            return headerSeen;
        }

        /** True once a known header ended the section. */
        boolean closed() {
            return closed;
        }

        /** Why the dump breaks the rules, null while it keeps them; read once the read is over. */
        String broken() {
            end();
            return broken;
        }

        /** The packages installed for the target user, in the order of the dump. */
        List<Pkg> packages() {
            end();
            return Collections.unmodifiableList(out);
        }

        private boolean breaks(String why) {
            if (broken == null) broken = why;
            ended = true;
            current = null;
            hiddenOpen = false;
            return false;
        }

        /** Ends the open block at the end of the read; a header the dump ends on breaks the reading. */
        private void end() {
            finish();
            finishHidden();
            if (expected != null) breaks("header_without_block");
        }

        @Override
        public boolean line(String raw) {
            if (ended) return false;
            String line = raw.endsWith("\r") ? raw.substring(0, raw.length() - 1) : raw;
            if (line.trim().startsWith(SERVICE_LINE)) return headerSeen ? breaks("service_line") : true;
            if (!headerSeen) {
                if (line.equals(HEADER)) {
                    headerSeen = true;
                    headers.add(HEADER);
                }
                return true;
            }
            if (line.trim().isEmpty()) return true;
            if (expected != null) {
                if (!expected.matcher(line).find()) return breaks("header_without_block");
                expected = null;
            }
            if (line.startsWith(PACKAGE_BLOCK) && !PACKAGE.matcher(line).find()) return breaks("package_line");
            if (!Character.isWhitespace(line.charAt(0))) return header(line);
            if (section == IN_HIDDEN) return hiddenLine(line);
            if (section != IN_PACKAGES) return true;
            Matcher m = PACKAGE.matcher(line);
            if (m.find()) {
                finish();
                if (broken != null) return false;
                String name = m.group(1);
                if (!PACKAGE_NAME.matcher(name).matches()) return breaks("package_name");
                if (!seen.add(name)) return breaks("duplicate_package");
                current = new Pkg(name);
                currentUserSeen = false;
                versionNameSeen = false;
                fields.clear();
                currentUser = -1;
                permissionsOpen = false;
                return true;
            }
            if (current != null) readPackageLine(line);
            return broken == null || breaks(broken);
        }

        /**
         * A line that is not indented: it ends the open block, then moves to
         * the section it names, or breaks the reading as described on
         * {@link Parser}.
         */
        private boolean header(String line) {
            finish();
            finishHidden();
            if (broken != null) return false;
            boolean known = line.equals(HEADER) || line.equals(HIDDEN_HEADER) || whole && line.equals(SHARED_HEADER);
            boolean twice = known && !headers.add(line);
            if (section >= IN_SHARED) {
                section = IN_REST;
                return !known || breaks(twice ? "section_twice" : "unexpected_line");
            }
            if (twice) return breaks("section_twice");
            if (section == IN_PACKAGES && line.equals(HIDDEN_HEADER)) {
                section = IN_HIDDEN;
                expected = PACKAGE;
            } else if (whole && line.equals(SHARED_HEADER)) {
                section = IN_SHARED;
                expected = SHARED_BLOCK;
            } else {
                return breaks("unexpected_line");
            }
            closed = true;
            return true;
        }

        /**
         * A line of {@code Hidden system packages:}: a block header opens a
         * block, of a package name not given twice in the section; its
         * {@code pkgFlags=} line, given once, sets whether it is a system
         * copy. Any other line is left unread.
         */
        private boolean hiddenLine(String line) {
            Matcher m = PACKAGE.matcher(line);
            if (m.find()) {
                finishHidden();
                if (broken != null) return false;
                String name = m.group(1);
                if (!PACKAGE_NAME.matcher(name).matches()) return breaks("package_name");
                if (!hiddenSeen.add(name)) return breaks("duplicate_package");
                hiddenOpen = true;
                hiddenSystem = false;
                fields.clear();
                return true;
            }
            if (hiddenOpen && (m = PKG_FLAGS.matcher(line)).find() && field("pkgFlags", m.group(1).trim())) {
                hiddenSystem = isSystem(m.group(1));
            }
            return broken == null || breaks(broken);
        }

        /** Ends the open block of {@code Hidden system packages:}: one without the {@code SYSTEM} flag breaks the reading. */
        private void finishHidden() {
            if (!hiddenOpen) return;
            hiddenOpen = false;
            if (!hiddenSystem) breaks("hidden_not_system");
        }

        /** Records {@code value} for {@code key} in the current block; false when the block gave another value. */
        private boolean field(String key, String value) {
            String before = fields.put(key, value);
            if (before == null || before.equals(value)) return true;
            breaks("conflicting_field");
            return false;
        }

        private void readPackageLine(String line) {
            Matcher m = USER.matcher(line);
            if (m.find()) {
                if (!field("User " + m.group(1), line.trim())) return;
                currentUser = parseInt(m.group(1));
                permissionsOpen = false;
                if (currentUser == user) {
                    currentUserSeen = true;
                    Matcher installed = INSTALLED.matcher(line);
                    current.installed = !installed.find() || installed.group(1).equals("true");
                    Matcher hidden = HIDDEN.matcher(line);
                    current.hidden = hidden.find() && hidden.group(1).equals("true");
                }
                return;
            }
            String trimmed = line.trim();
            if (trimmed.endsWith("permissions:")) {
                permissionsOpen = trimmed.equals("runtime permissions:");
                return;
            }
            if (permissionsOpen) {
                m = PERMISSION.matcher(line);
                if (m.find()) {
                    if (currentUser == user) permission(m.group(1), m.group(2).equals("true"), m.group(3));
                    return;
                }
            }
            if (VERSION_NAME.matcher(line).find()) {
                versionNameSeen = true;
            } else if ((m = APP_ID.matcher(line)).find()) {
                if (field("appId", m.group(1))) current.appId = parseInt(m.group(1));
            } else if ((m = PKG_FLAGS.matcher(line)).find()) {
                if (field("pkgFlags", m.group(1).trim())) current.dumpSystem = isSystem(m.group(1));
            } else if ((m = INSTALLER.matcher(line)).find()) {
                if (field("installer", m.group(1))) {
                    current.dumpInstaller = m.group(1).equals("null") ? null : m.group(1);
                }
            } else if ((m = SHARED_USER.matcher(line)).find()) {
                if (versionNameSeen) {
                    breaks("late_shared_user");
                } else if (!m.group(1).equals("null") && !m.group(1).isEmpty() && field("sharedUser", trimmed)) {
                    current.sharedUser = true;
                }
            }
        }

        private void permission(String name, boolean isGranted, String flags) {
            String group = AppAuditMath.SENSITIVE.get(name);
            if (group == null || !isGranted || flags == null) return;
            for (String flag : FLAG_SEPARATOR.split(flags)) {
                if (DEFAULT_FLAGS.contains(flag)) {
                    byDefault.add(group);
                    return;
                }
            }
        }

        /**
         * Ends the current block: it breaks the reading without its
         * {@code User <target>:} line, else it is kept when installed for
         * the target user.
         */
        private void finish() {
            if (current == null) return;
            Pkg done = current;
            current = null;
            if (!currentUserSeen) {
                byDefault.clear();
                breaks("no_user_line");
                return;
            }
            if (done.installed) {
                done.defaultGranted.addAll(inGroupOrder(byDefault));
                out.add(done);
            }
            byDefault.clear();
        }
    }

    /** True when the flags of a {@code pkgFlags=[…]} line name {@code SYSTEM}. */
    private static boolean isSystem(String flags) {
        return Arrays.asList(FLAG_SEPARATOR.split(flags.trim())).contains("SYSTEM");
    }

    /** {@code n} as an int; -1 when it does not fit. */
    private static int parseInt(String n) {
        try {
            return Integer.parseInt(n);
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    /** The groups of {@code groups} that are sensitive, in the order of {@link AppAuditMath#SENSITIVE}. */
    static List<String> inGroupOrder(Set<String> groups) {
        List<String> out = new ArrayList<>();
        for (String g : new LinkedHashSet<>(AppAuditMath.SENSITIVE.values())) {
            if (groups.contains(g)) out.add(g);
        }
        return out;
    }

    /**
     * A reading: {@code read} once the section was seen, the command ended
     * with 0, the dump kept the parser's rules and matched the package
     * list; else {@code error} says why.
     */
    static final class Reading {
        final boolean read;
        final String error;
        final int user;
        final List<Pkg> packages;

        Reading(boolean read, String error, int user, List<Pkg> packages) {
            this.read = read;
            this.error = error;
            this.user = user;
            this.packages = packages;
        }
    }

    /** A sink that keeps the first line that is not blank, then passes each line to the parser. */
    private static final class FirstLine implements ShellRunner.LineSink {
        final Parser parser;
        String first;

        FirstLine(Parser parser) {
            this.parser = parser;
        }

        @Override
        public boolean line(String line) {
            if (first == null && !line.trim().isEmpty()) {
                first = line.length() > MAX_ERROR_CHARS ? line.substring(0, MAX_ERROR_CHARS) : line;
            }
            return parser.line(line);
        }
    }

    /**
     * Reads the packages of {@code user}: {@link #PACKAGE_DUMP_ARGS}, then,
     * when it ends with 0 without the section's header,
     * {@link #PACKAGE_DUMP_FALLBACK_ARGS} with a new parser for the whole
     * dump; then, once a dump read whole and kept the rules of
     * {@link Parser}, the package list ({@link #LIST_ARGS}), the APEX
     * modules ({@link #APEX_LIST_ARGS}) and the system packages
     * ({@link #SYSTEM_LIST_ARGS}), which it must match ({@link #mismatch}),
     * and which confirm each installer ({@link #confirmInstallers}) and
     * each {@code SYSTEM} flag ({@link #confirmSystem}). A reading that is
     * not read carries no package, and as its error {@code timeout}, else
     * the first line the dump printed, else its exit code; or
     * {@link #ERROR_MALFORMED}, {@link #ERROR_LIST_UNREAD},
     * {@link #ERROR_LIST_MISMATCH}.
     */
    static Reading read(ShellRunner run, int user) {
        FirstLine sink = new FirstLine(new Parser(user));
        int code = run.lines(PACKAGE_DUMP_ARGS, TIMEOUT_MS, sink);
        if (code == 0 && !sink.parser.headerSeen()) {
            sink = new FirstLine(new Parser(user, true));
            code = run.lines(PACKAGE_DUMP_FALLBACK_ARGS, TIMEOUT_MS, sink);
        }
        if (code != 0 || !sink.parser.headerSeen()) {
            String error = code == 124 ? "timeout" : sink.first != null ? sink.first : "exit " + code;
            return unread(error, user);
        }
        if (sink.parser.broken() != null) return unread(ERROR_MALFORMED, user);
        Map<String, Listed> listed = list(run, user, MAIN_LIST);
        if (listed == null) return unread(ERROR_LIST_UNREAD, user);
        Map<String, Listed> apex = list(run, user, APEX_LIST);
        if (apex == null) apex = Collections.emptyMap();
        Map<String, Listed> system = list(run, user, SYSTEM_LIST);
        List<Pkg> pkgs = sink.parser.packages();
        if (mismatch(pkgs, listed, apex, system)) return unread(ERROR_LIST_MISMATCH, user);
        confirmInstallers(pkgs, listed);
        confirmSystem(pkgs, apex, system);
        return new Reading(true, null, user, pkgs);
    }

    private static Reading unread(String error, int user) {
        return new Reading(false, error, user, Collections.emptyList());
    }

    /** The lists {@link #list} reads: {@link #LIST_ARGS}, {@link #APEX_LIST_ARGS}, {@link #SYSTEM_LIST_ARGS}. */
    private static final int MAIN_LIST = 0;
    private static final int APEX_LIST = 1;
    private static final int SYSTEM_LIST = 2;

    /**
     * The first command of the list {@code kind} that ends with 0 whole
     * and lists at least one package, stdout only; null when none does.
     */
    private static Map<String, Listed> list(ShellRunner run, int user, int kind) {
        for (String[] cmd : kind == APEX_LIST ? APEX_LIST_ARGS : kind == SYSTEM_LIST ? SYSTEM_LIST_ARGS : LIST_ARGS) {
            ShellRunner.Result res = run.run(ShellProtocol.forUser(cmd, user), ShellProtocol.TIMEOUT_MS, false);
            Map<String, Listed> p = res.code == 0 && !res.truncated ? parseList(res.out) : null;
            if (p != null && !p.isEmpty()) return p;
        }
        return null;
    }

    /**
     * One line of a package list: {@code appId} −1 for a line without uid
     * (an APEX module); {@code installer} the installer the line names,
     * null when it names none, « null » included.
     */
    static final class Listed {
        final int appId;
        final String installer;

        Listed(int appId, String installer) {
            this.appId = appId;
            this.installer = installer;
        }

        @Override
        public String toString() {
            return installer == null ? Integer.toString(appId) : appId + " " + installer;
        }
    }

    /**
     * {name: line} of the output of a package list, in the order of the
     * list; null when a line is not
     * {@code package:<name>[  installer=<name>][ uid:<uid>[,<uid>…]]} or a
     * name comes twice. Lines split on "\n" only, a trailing "\r"
     * dropped.
     */
    static Map<String, Listed> parseList(String text) {
        Map<String, Listed> out = new LinkedHashMap<>();
        for (String raw : (text == null ? "" : text).split("\n", -1)) {
            String line = raw.endsWith("\r") ? raw.substring(0, raw.length() - 1) : raw;
            if (line.trim().isEmpty()) continue;
            Matcher m = LIST_LINE.matcher(line);
            if (!m.matches()) return null;
            int uid = m.group(3) == null ? -1 : parseInt(m.group(3));
            String installer = m.group(2) == null || m.group(2).equals("null") ? null : m.group(2);
            Listed before = out.put(m.group(1), new Listed(uid < 0 ? -1 : uid % PortsMath.PER_USER_RANGE, installer));
            if (before != null) return null;
        }
        return out;
    }

    /**
     * True when the packages of a dump do not match the lists: a package of
     * {@code listed} that the dump lacks or says hidden on the phone (the
     * list leaves those out), a dumped package that neither {@code listed}
     * nor {@code apex} knows and that is not hidden on the phone, a package
     * whose app id differs from the list's, or, when {@code system} read, a
     * package of {@code listed} whose {@code SYSTEM} flag in the dump
     * {@code system} does not give.
     */
    static boolean mismatch(List<Pkg> pkgs, Map<String, Listed> listed, Map<String, Listed> apex,
        Map<String, Listed> system) {
        Set<String> dumped = new HashSet<>();
        for (Pkg p : pkgs) {
            dumped.add(p.name);
            boolean inList = listed.containsKey(p.name);
            Listed l = inList ? listed.get(p.name) : apex.get(p.name);
            if (l == null && !p.hidden) return true;
            if (inList && p.hidden) return true;
            if (l != null && l.appId >= 0 && l.appId != p.appId) return true;
            if (inList && system != null && p.dumpSystem != system.containsKey(p.name)) return true;
        }
        return !dumped.containsAll(listed.keySet());
    }

    /**
     * Sets {@link Pkg#system} of each package to the {@code SYSTEM} flag
     * the dump and a list both give: {@code system}, or {@code apex} for an
     * APEX module, which the system list leaves out and only the system
     * ships. False for every package when {@code system} is null.
     */
    static void confirmSystem(List<Pkg> pkgs, Map<String, Listed> apex, Map<String, Listed> system) {
        for (Pkg p : pkgs) {
            p.system = system != null && p.dumpSystem && (system.containsKey(p.name) || apex.containsKey(p.name));
        }
    }

    /**
     * Sets {@link Pkg#installer} of each package to the installer that
     * {@code listed} and the dump both name, else null: the dump names
     * none, the list names none or does not list the package (hidden on
     * the phone, an APEX module), or they name two.
     */
    static void confirmInstallers(List<Pkg> pkgs, Map<String, Listed> listed) {
        for (Pkg p : pkgs) {
            Listed l = listed.get(p.name);
            p.installer = l != null && l.installer != null && l.installer.equals(p.dumpInstaller) ? l.installer : null;
        }
    }

    /**
     * True when the reading is read and lists {@code self}, the app that
     * reads it: the dump always lists it, so a list without it stopped
     * short.
     */
    static boolean complete(Reading r, String self) {
        if (!r.read) return false;
        for (Pkg p : r.packages) if (p.name.equals(self)) return true;
        return false;
    }

    /**
     * A package the audit lists: hidden from it by the gate, hidden on the
     * phone, or holding a permission granted by default. A package hidden
     * on the phone is never {@code hiddenByGate}: Android lists it to no
     * app, whatever the gate's mode, so the phone is its one cause.
     * {@code source} is that of {@link AppAuditMath#installSource}, the
     * shell seeing the installer the gate hides, once the package list
     * confirms it.
     */
    static final class Row {
        final Pkg pkg;
        final boolean hiddenByGate;
        final List<String> defaultGroups;
        final String source;

        Row(Pkg pkg, boolean hiddenByGate) {
            this.pkg = pkg;
            this.hiddenByGate = hiddenByGate;
            this.defaultGroups = pkg.defaultGranted;
            this.source = AppAuditMath.installSource(true, pkg.installer, null, pkg.system);
        }
    }

    /** The rows of {@code pkgs} the audit lists, {@code visible} telling what the gate shows, sorted by name. */
    static List<Row> interesting(List<Pkg> pkgs, Predicate<String> visible) {
        List<Row> out = new ArrayList<>();
        for (Pkg p : pkgs) {
            boolean shown = visible.test(p.name);
            if (!shown || p.hidden || !p.defaultGranted.isEmpty()) out.add(new Row(p, !shown && !p.hidden));
        }
        out.sort(Comparator.comparing(r -> r.pkg.name));
        return out;
    }

    // ── JSON ────────────────────────────────────────────────────────────────

    private static JSONArray strings(List<String> values) {
        JSONArray a = new JSONArray();
        for (String v : values) a.put(v);
        return a;
    }

    /** The groups of {@code a} that are sensitive, in their order; the shell's JSON names no other. */
    private static List<String> groups(JSONArray a) throws JSONException {
        Set<String> seen = new HashSet<>();
        for (int i = 0; a != null && i < a.length(); i++) seen.add(a.getString(i));
        return inGroupOrder(seen);
    }

    /**
     * The JSON the shell service answers: {@code {read, error, user,
     * packages}}. A package carries {@code name}, and each other field
     * only away from its default ({@code appId} -1, {@code system},
     * {@code hidden} and {@code sharedUser} false, {@code installer} null,
     * {@code defaultGranted} empty), which {@link #fromJson} restores.
     */
    static JSONObject toJson(Reading r) throws JSONException {
        JSONArray pkgs = new JSONArray();
        for (Pkg p : r.packages) {
            JSONObject j = new JSONObject().put("name", p.name);
            if (p.appId >= 0) j.put("appId", p.appId);
            if (p.system) j.put("system", true);
            if (p.installer != null) j.put("installer", p.installer);
            if (p.hidden) j.put("hidden", true);
            if (p.sharedUser) j.put("sharedUser", true);
            if (!p.defaultGranted.isEmpty()) j.put("defaultGranted", strings(p.defaultGranted));
            pkgs.put(j);
        }
        return new JSONObject()
            .put("read", r.read)
            .put("error", r.error == null ? JSONObject.NULL : r.error)
            .put("user", r.user)
            .put("packages", pkgs);
    }

    /** The reading back from {@link #toJson}, in the app process. */
    static Reading fromJson(JSONObject o) throws JSONException {
        List<Pkg> pkgs = new ArrayList<>();
        JSONArray a = o.getJSONArray("packages");
        for (int i = 0; i < a.length(); i++) {
            JSONObject j = a.getJSONObject(i);
            Pkg p = new Pkg(j.getString("name"));
            p.appId = j.optInt("appId", -1);
            p.system = j.optBoolean("system");
            p.installer = j.isNull("installer") ? null : j.getString("installer");
            p.installed = true;
            p.hidden = j.optBoolean("hidden");
            p.sharedUser = j.optBoolean("sharedUser");
            p.defaultGranted.addAll(groups(j.optJSONArray("defaultGranted")));
            pkgs.add(p);
        }
        return new Reading(o.getBoolean("read"), o.isNull("error") ? null : o.getString("error"), o.getInt("user"),
            pkgs);
    }

    /**
     * The page's {@code ShellPackages}: {@code {read, error, apps, readAt}},
     * each row as {@code {packageName, label, uid, system, source,
     * installer, hiddenByGate, hiddenOnPhone, sharedUser, defaultGranted}},
     * {@code uid} -1 when the dump gave no app id. {@code read} is the
     * plugin's verdict ({@link #complete}); a reading it refuses without an
     * error of the shell reads {@code incomplete}.
     */
    static JSONObject pageJson(Reading r, boolean read, List<Row> rows, Function<String, String> label, long readAt)
        throws JSONException {
        JSONArray apps = new JSONArray();
        for (Row row : rows) {
            Pkg p = row.pkg;
            String l = label.apply(p.name);
            apps.put(new JSONObject()
                .put("packageName", p.name)
                .put("label", l == null ? JSONObject.NULL : l)
                .put("uid", p.appId < 0 ? -1 : r.user * PortsMath.PER_USER_RANGE + p.appId)
                .put("system", p.system)
                .put("source", row.source)
                .put("installer", p.installer == null ? JSONObject.NULL : p.installer)
                .put("hiddenByGate", row.hiddenByGate)
                .put("hiddenOnPhone", p.hidden)
                .put("sharedUser", p.sharedUser)
                .put("defaultGranted", strings(row.defaultGroups)));
        }
        String error = r.error != null ? r.error : read ? null : "incomplete";
        return new JSONObject()
            .put("read", read)
            .put("error", error == null ? JSONObject.NULL : error)
            .put("apps", apps)
            .put("readAt", readAt);
    }
}
