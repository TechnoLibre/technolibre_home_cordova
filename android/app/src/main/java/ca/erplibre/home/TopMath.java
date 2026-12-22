package ca.erplibre.home;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.Comparator;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.function.Function;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The memory and processor of every app and system process, read by the
 * shell service: the Java port of ERPLibre's {@code
 * script/todo/mobile_app_top.py} (TODO › Mobile [18]), whose fixtures its
 * JUnit tests share. Pure Java, no I/O: {@link #read} runs its fixed
 * commands through a {@link ShellRunner}.
 *
 * <p>The memory comes from {@code dumpsys meminfo}, its section « Total
 * PSS by process », else « Total RSS by process », each line
 * {@code 123,456K: <process> (pid 1234 / activities)} or the older
 * {@code 123456 kB: …}. PSS shares each common page between the processes
 * that map it, RSS counts it whole in each: PSS comes first when both
 * sections exist. « Total RAM » and « Used RAM » come from the same output.
 *
 * <p>The processor comes from one iteration of {@code top -b -n 1}
 * (toybox), its columns set by {@code -o}: an instant sample, in percent of
 * one core, its {@code 800%cpu} line giving the capacity of the whole
 * phone. When top refuses these options or lists no process,
 * {@code dumpsys cpuinfo} serves instead: the average of Android's last
 * measuring window. top runs before meminfo, whose walk of every
 * process's smaps would otherwise show in the processor sample.
 *
 * <p>Each process folds into its package: {@code com.exemple.app:remote}
 * counts for {@code com.exemple.app}; a native process keeps its name.
 * One {@code ps} after the readings gives each entry its uid by pid, which
 * tells an app's process (app id 10000 or more) from a system one; the
 * app process uses it to merge the apps the option « See every installed
 * app » hides ({@link #maskHidden}).
 *
 * <p>Lines are split on {@code \n} only, and every pattern reads with
 * {@link Pattern#UNIX_LINES}: a process name carrying a carriage return
 * or another line separator stays inside its own line and never forges a
 * line of its own.
 */
final class TopMath {

    static final String[] TOP_ARGS = {"top", "-b", "-n", "1", "-o", "PID,USER,%CPU,%MEM,RES,NAME"};
    static final String[] CPUINFO_ARGS = {"dumpsys", "cpuinfo"};
    static final String[] MEMINFO_ARGS = {"dumpsys", "meminfo"};

    /** dumpsys meminfo walks every process: longer than {@link ShellProtocol#TIMEOUT_MS} on a loaded phone. */
    static final long MEMINFO_TIMEOUT_MS = 60_000;
    /** The ranks each list of the page shows. */
    static final int TOP_N = 15;

    static final String SOURCE_TOP = "top";
    static final String SOURCE_CPUINFO = "cpuinfo";

    private static final int FLAGS = Pattern.UNIX_LINES;
    private static final Pattern SECTION = Pattern.compile("^Total (PSS|RSS) by process:$", FLAGS);
    private static final Pattern MEMORY = Pattern.compile("^\\s*([\\d,]+)\\s*(?:K|kB):\\s+(.+?)\\s+\\(pid\\s+(\\d+)", FLAGS);
    private static final Pattern TOTAL_RAM = Pattern.compile("^\\s*Total RAM:\\s+([\\d,]+)\\s*(?:K|kB)\\b", FLAGS);
    private static final Pattern USED_RAM = Pattern.compile("^\\s*Used RAM:\\s+([\\d,]+)\\s*(?:K|kB)\\b", FLAGS);
    private static final Pattern CAPACITY = Pattern.compile("^\\s*(\\d+)%cpu\\b", FLAGS);
    /**
     * {@code 12% 1234/com.exemple.app:remote: 8% user + 4% kernel}; {@code +}
     * marks a process born during the window, {@code -} one that died. The
     * name ends at the first « : » followed by a blank: a « : » inside it
     * belongs to the name.
     */
    private static final Pattern CPUINFO = Pattern.compile("^\\s*[+-]?(\\d+(?:\\.\\d+)?)%\\s+(\\d+)/(.+?):(?:\\s|$)", FLAGS);
    private static final Pattern NUMBER = Pattern.compile("[0-9]+(\\.[0-9]+)?");
    private static final Pattern DIGITS = Pattern.compile("[0-9]+");
    private static final Pattern BLANKS = Pattern.compile("\\s+", FLAGS);
    private static final Pattern BRACKETS = Pattern.compile("[\\[\\]]");
    private static final String[] NO_WORDS = {};
    /** The meminfo sections, in the order they serve. */
    private static final String[] RAM_KINDS = {"PSS", "RSS"};

    /** Value descending, then name ascending. */
    private static final Comparator<Rank> ORDER = (a, b) -> {
        int c = Double.compare(b.value, a.value);
        return c != 0 ? c : a.name.compareTo(b.name);
    };

    private TopMath() {}

    // ── Entries and ranks ────────────────────────────────────────────────────

    /**
     * One process of a reading: its name, pid and value, kB or percent of
     * a core. {@code uid} comes from ps ({@link #joinUids}), null when ps
     * did not list the pid under that name.
     */
    static final class Entry {
        final String name;
        final int pid;
        final double value;
        Integer uid;

        Entry(String name, int pid, double value) {
            this.name = name;
            this.pid = pid;
            this.value = value;
        }
    }

    /**
     * An app's process: a uid of app id 10000 or more (an isolated
     * process's included); when the uid is unknown, a name holding a
     * {@code .}, the side that hides.
     */
    static boolean isApp(Entry e) {
        return e.uid != null ? e.uid % PortsMath.PER_USER_RANGE >= PortsMath.FIRST_APP_ID : e.name.contains(".");
    }

    /**
     * One line of a ranking: the package (or native process), the value
     * summed over its processes, their count, and whether one of them is
     * an app's ({@link #isApp}). The name {@code ""} is the merged rank of
     * the apps the option hides.
     */
    static final class Rank {
        final String name;
        final double value;
        final int processes;
        final boolean app;

        Rank(String name, double value, int processes, boolean app) {
            this.name = name;
            this.value = value;
            this.processes = processes;
            this.app = app;
        }

        @Override
        public boolean equals(Object o) {
            if (!(o instanceof Rank)) return false;
            Rank r = (Rank) o;
            return name.equals(r.name) && Double.compare(value, r.value) == 0 && processes == r.processes && app == r.app;
        }

        @Override
        public int hashCode() {
            return Objects.hash(name, value, processes, app);
        }

        @Override
        public String toString() {
            return "Rank(" + name + ", " + value + ", " + processes + (app ? ", app)" : ")");
        }
    }

    /** The package of a process name: what comes before its first « : ». */
    static String packageOf(String name) {
        int at = name.indexOf(':');
        return (at < 0 ? name : name.substring(0, at)).trim();
    }

    /** The lines of {@code text}, split on {@code \n} alone, a trailing {@code \r} dropped. */
    private static List<String> lines(String text) {
        if (text == null || text.isEmpty()) return Collections.emptyList();
        List<String> out = new ArrayList<>();
        for (String line : text.split("\n", -1)) out.add(line.endsWith("\r") ? line.substring(0, line.length() - 1) : line);
        if (out.get(out.size() - 1).isEmpty()) out.remove(out.size() - 1);
        return out;
    }

    private static String[] words(String line) {
        String t = line.trim();
        return t.isEmpty() ? NO_WORDS : BLANKS.split(t);
    }

    /** A number of kB with its thousands commas; null when it does not read as one. */
    private static Long kb(String text) {
        String digits = text.replace(",", "");
        if (!DIGITS.matcher(digits).matches()) return null;
        try {
            return Long.parseLong(digits);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    private static Integer intOrNull(String digits) {
        try {
            return Integer.parseInt(digits);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    // ── Memory ───────────────────────────────────────────────────────────────

    /** The memory section read: {@code PSS}, {@code RSS} or null, and its processes in kB. */
    static final class Meminfo {
        final String kind;
        final List<Entry> processes;

        Meminfo(String kind, List<Entry> processes) {
            this.kind = kind;
            this.processes = processes;
        }
    }

    /**
     * The processes of {@code dumpsys meminfo}: {@code PSS} when its section
     * has at least one line, else {@code RSS}, else null with no process. A
     * section ends at its first line that is not a process (a blank line,
     * the next section).
     */
    static Meminfo parseMeminfo(String text) {
        Map<String, List<Entry>> sections = new LinkedHashMap<>();
        List<Entry> current = null;
        for (String line : lines(text)) {
            Matcher head = SECTION.matcher(line.trim());
            if (head.matches()) {
                current = sections.computeIfAbsent(head.group(1), k -> new ArrayList<>());
                continue;
            }
            if (current == null) continue;
            Matcher m = MEMORY.matcher(line);
            Long kb = m.lookingAt() ? kb(m.group(1)) : null;
            Integer pid = kb == null ? null : intOrNull(m.group(3));
            if (pid == null) {
                current = null;
                continue;
            }
            current.add(new Entry(m.group(2), pid, kb));
        }
        for (String kind : RAM_KINDS) {
            List<Entry> s = sections.get(kind);
            if (s != null && !s.isEmpty()) return new Meminfo(kind, s);
        }
        return new Meminfo(null, new ArrayList<>());
    }

    /** {@code {Total RAM, Used RAM}} in kB of {@code dumpsys meminfo}, each null when its line is missing. */
    static Long[] parseTotalRam(String text) {
        Long total = null;
        Long used = null;
        for (String line : lines(text)) {
            Matcher t = TOTAL_RAM.matcher(line);
            if (total == null && t.lookingAt()) total = kb(t.group(1));
            Matcher u = USED_RAM.matcher(line);
            if (used == null && u.lookingAt()) used = kb(u.group(1));
        }
        return new Long[] {total, used};
    }

    // ── Processor ────────────────────────────────────────────────────────────

    /** The processes of top, null without its header line, and the capacity of its {@code %cpu} line. */
    static final class TopOut {
        final List<Entry> lines;
        final Integer capacity;

        TopOut(List<Entry> lines, Integer capacity) {
            this.lines = lines;
            this.capacity = capacity;
        }
    }

    /** The header line of top: toybox brackets its sort column, glued to its neighbours ({@code USER[%CPU]%MEM}). */
    private static boolean topHeader(String line) {
        List<String> w = Arrays.asList(words(BRACKETS.matcher(line).replaceAll(" ")));
        return w.contains("PID") && w.contains("%CPU");
    }

    /**
     * The processes of the output of {@link #TOP_ARGS}; {@code lines} is
     * null without a header line, as a top that refuses {@code -o} or
     * {@code -b} answers. The columns follow {@code -o}: PID, USER, %CPU,
     * %MEM, RES, then NAME, the only one that may hold blanks. A %CPU that
     * is not a plain decimal number skips its line. The capacity is that of
     * the {@code 800%cpu} line (100 per core), null when missing.
     */
    static TopOut parseTop(String text) {
        Integer capacity = null;
        List<Entry> out = null;
        for (String line : lines(text)) {
            if (out == null) {
                Matcher c = CAPACITY.matcher(line);
                if (c.lookingAt()) {
                    capacity = intOrNull(c.group(1));
                } else if (topHeader(line)) {
                    out = new ArrayList<>();
                }
                continue;
            }
            String[] w = words(line);
            if (w.length < 6 || !DIGITS.matcher(w[0]).matches() || !NUMBER.matcher(w[2]).matches()) continue;
            Integer pid = intOrNull(w[0]);
            if (pid == null) continue;
            out.add(new Entry(String.join(" ", Arrays.asList(w).subList(5, w.length)), pid, Double.parseDouble(w[2])));
        }
        return new TopOut(out, capacity);
    }

    /** The processes of {@code dumpsys cpuinfo}; its TOTAL line, without a pid, is none of them. */
    static List<Entry> parseCpuinfo(String text) {
        List<Entry> out = new ArrayList<>();
        for (String line : lines(text)) {
            Matcher m = CPUINFO.matcher(line);
            if (!m.lookingAt()) continue;
            Integer pid = intOrNull(m.group(2));
            if (pid != null) out.add(new Entry(m.group(3), pid, Double.parseDouble(m.group(1))));
        }
        return out;
    }

    // ── Ranking ──────────────────────────────────────────────────────────────

    /** The first {@code limit} ranks of {@code entries} folded by package, the largest value first, the name breaking ties. */
    static List<Rank> byPackage(List<Entry> entries, int limit) {
        Map<String, double[]> sums = new LinkedHashMap<>();
        Map<String, Boolean> apps = new HashMap<>();
        for (Entry e : entries) {
            String pkg = packageOf(e.name);
            if (pkg.isEmpty()) continue;
            double[] s = sums.computeIfAbsent(pkg, k -> new double[2]);
            s[0] += e.value;
            s[1] += 1;
            apps.merge(pkg, isApp(e), Boolean::logicalOr);
        }
        List<Rank> out = new ArrayList<>();
        for (Map.Entry<String, double[]> s : sums.entrySet()) {
            out.add(new Rank(s.getKey(), s.getValue()[0], (int) s.getValue()[1], apps.get(s.getKey())));
        }
        out.sort(ORDER);
        return limit(out, limit);
    }

    /** The first {@code limit} ranks of {@code ranks}, in a list of their own. */
    static List<Rank> limit(List<Rank> ranks, int limit) {
        return new ArrayList<>(ranks.subList(0, Math.min(ranks.size(), Math.max(0, limit))));
    }

    /**
     * {@code ranks} with every app rank that {@code shown} refuses merged
     * into one rank of name {@code ""}, its value and process count summed,
     * placed by its value; then the first {@code limit}. A system rank keeps
     * its name, a dotted one too ({@code android.hardware.*} runs under a
     * system uid). The merge comes before the limit, so that a hidden app
     * never pushes a visible rank out of the list.
     */
    static List<Rank> maskHidden(List<Rank> ranks, Predicate<String> shown, int limit) {
        List<Rank> out = new ArrayList<>();
        double sum = 0;
        int processes = 0;
        boolean merged = false;
        for (Rank r : ranks) {
            if (r.app && !shown.test(r.name)) {
                sum += r.value;
                processes += r.processes;
                merged = true;
            } else {
                out.add(r);
            }
        }
        if (merged) out.add(new Rank("", sum, processes, true));
        out.sort(ORDER);
        return limit(out, limit);
    }

    /** A process name compared as ps and the readings print it: blanks collapsed, any path before it dropped. */
    private static String baseName(String name) {
        String t = String.join(" ", words(name));
        return t.substring(t.lastIndexOf('/') + 1);
    }

    /**
     * Gives each entry the uid ps lists for its pid, when ps lists it under
     * the same name: ps runs after the readings, and a pid that ps names
     * otherwise belongs to a process started since, whose uid is not the
     * entry's. Null {@code processes} (ps did not answer) leaves every uid
     * null.
     */
    static void joinUids(List<Entry> entries, List<PortsMath.Proc> processes) {
        if (processes == null) return;
        Map<Integer, PortsMath.Proc> byPid = new HashMap<>();
        for (PortsMath.Proc p : processes) byPid.put(p.pid, p);
        for (Entry e : entries) {
            PortsMath.Proc p = byPid.get(e.pid);
            e.uid = p != null && baseName(p.name).equals(baseName(e.name)) ? p.uid : null;
        }
    }

    // ── Reading ──────────────────────────────────────────────────────────────

    /**
     * A reading of both rankings. {@code cpuSource} is {@code top},
     * {@code cpuinfo} or null; {@code ramKind} {@code PSS}, {@code RSS} or
     * null when no meminfo section read. The totals and the capacity are
     * null when the output lacks them; {@code ramSumKb} sums every process
     * read, beyond the ranking. {@code error} is the last output of a
     * command that gave nothing, empty otherwise.
     */
    static final class Reading {
        String cpuSource;
        String ramKind;
        String error = "";
        Integer cpuCapacity;
        Long totalRamKb;
        Long usedRamKb;
        long ramSumKb;
        List<Rank> cpu = new ArrayList<>();
        List<Rank> ram = new ArrayList<>();
    }

    private static String text(ShellRunner.Result r) {
        return r.out == null ? "" : r.out;
    }

    private static String message(String out) {
        String t = out.trim();
        return t.length() > PortsMath.MAX_MESSAGE_CHARS ? t.substring(0, PortsMath.MAX_MESSAGE_CHARS) : t;
    }

    /**
     * Reads top (else dumpsys cpuinfo), then dumpsys meminfo, then ps, and
     * ranks the first {@code limit} of each list. top, cpuinfo and meminfo
     * are read with their error stream, which carries a refusal and whose
     * lines look like no process line. Without an answer of the shell (top
     * and cpuinfo both fail) meminfo is not run and {@code error} keeps the
     * last output; a top that answers without a process line, followed by
     * a failed cpuinfo, still lets the memory read. A process at 0 % is not
     * in the processor ranking. ps runs only when an entry was read.
     */
    static Reading read(ShellRunner run, int limit) {
        Reading r = new Reading();
        ShellRunner.Result top = run.run(TOP_ARGS, ShellProtocol.TIMEOUT_MS, true);
        String out = text(top);
        boolean answers = top.code == 0;
        TopOut sample = top.code == 0 ? parseTop(out) : null;
        List<Entry> cpu = sample == null ? null : sample.lines;
        if (cpu != null && !cpu.isEmpty()) {
            r.cpuSource = SOURCE_TOP;
            r.cpuCapacity = sample.capacity;
        } else {
            ShellRunner.Result info = run.run(CPUINFO_ARGS, ShellProtocol.TIMEOUT_MS, true);
            out = text(info);
            answers = answers || info.code == 0;
            cpu = info.code == 0 ? parseCpuinfo(out) : new ArrayList<>();
            if (!cpu.isEmpty()) r.cpuSource = SOURCE_CPUINFO;
        }
        List<Entry> busy = new ArrayList<>();
        for (Entry e : cpu) if (e.value > 0) busy.add(e);
        List<Entry> ram = new ArrayList<>();
        if (!answers) {
            r.error = message(out);
        } else {
            ShellRunner.Result mem = run.run(MEMINFO_ARGS, MEMINFO_TIMEOUT_MS, true);
            if (mem.code != 0) {
                r.error = message(text(mem));
            } else {
                Meminfo m = parseMeminfo(text(mem));
                r.ramKind = m.kind;
                ram = m.processes;
                for (Entry e : ram) r.ramSumKb += (long) e.value;
                Long[] totals = parseTotalRam(text(mem));
                r.totalRamKb = totals[0];
                r.usedRamKb = totals[1];
            }
        }
        if (!busy.isEmpty() || !ram.isEmpty()) {
            ShellRunner.Result ps = run.run(PortsMath.PROCESS_ARGS, ShellProtocol.TIMEOUT_MS, false);
            List<PortsMath.Proc> processes = ps.code == 0 ? PortsMath.parsePs(ps.out) : null;
            joinUids(busy, processes);
            joinUids(ram, processes);
        }
        r.cpu = byPackage(busy, limit);
        r.ram = byPackage(ram, limit);
        return r;
    }

    // ── The reply of the shell service ───────────────────────────────────────

    private static Object orNull(Object o) {
        return o == null ? JSONObject.NULL : o;
    }

    /** Each rank as the array {@code [name, value, processes, app]}. */
    private static JSONArray ranksJson(List<Rank> ranks) throws JSONException {
        JSONArray out = new JSONArray();
        for (Rank r : ranks) out.put(new JSONArray().put(r.name).put(r.value).put(r.processes).put(r.app));
        return out;
    }

    private static List<Rank> ranksOf(JSONArray a) throws JSONException {
        List<Rank> out = new ArrayList<>();
        for (int i = 0; i < a.length(); i++) {
            JSONArray r = a.getJSONArray(i);
            out.add(new Rank(r.getString(0), r.getDouble(1), r.getInt(2), r.getBoolean(3)));
        }
        return out;
    }

    /**
     * The reading as the shell service answers it: the error goes under
     * {@code message}, never {@code error}, which the protocol keeps for its
     * own failures.
     */
    static JSONObject toJson(Reading r) throws JSONException {
        return new JSONObject()
            .put("cpuSource", orNull(r.cpuSource))
            .put("cpuCapacity", orNull(r.cpuCapacity))
            .put("ramKind", orNull(r.ramKind))
            .put("message", r.error)
            .put("totalRamKb", orNull(r.totalRamKb))
            .put("usedRamKb", orNull(r.usedRamKb))
            .put("ramSumKb", r.ramSumKb)
            .put("cpu", ranksJson(r.cpu))
            .put("ram", ranksJson(r.ram));
    }

    /** The reading of {@link #toJson}; a missing key or a value of the wrong type throws. */
    static Reading fromJson(JSONObject o) throws JSONException {
        Reading r = new Reading();
        r.cpuSource = o.isNull("cpuSource") ? null : o.getString("cpuSource");
        r.cpuCapacity = o.isNull("cpuCapacity") ? null : o.getInt("cpuCapacity");
        r.ramKind = o.isNull("ramKind") ? null : o.getString("ramKind");
        r.error = o.getString("message");
        r.totalRamKb = o.isNull("totalRamKb") ? null : o.getLong("totalRamKb");
        r.usedRamKb = o.isNull("usedRamKb") ? null : o.getLong("usedRamKb");
        r.ramSumKb = o.getLong("ramSumKb");
        r.cpu = ranksOf(o.getJSONArray("cpu"));
        r.ram = ranksOf(o.getJSONArray("ram"));
        return r;
    }

    // ── What the page shows ──────────────────────────────────────────────────

    private static JSONArray pageRanks(List<Rank> ranks, Function<String, String> label) throws JSONException {
        JSONArray out = new JSONArray();
        for (Rank r : ranks) {
            out.put(new JSONObject().put("name", r.name)
                .put("label", r.name.isEmpty() ? JSONObject.NULL : orNull(label.apply(r.name)))
                .put("value", r.value).put("processes", r.processes));
        }
        return out;
    }

    /**
     * The page's {@code ShellTop}: {@code cpu} and {@code ram} are the ranks
     * already limited (and masked when {@code namesAllowed} is false, which
     * {@code names} reports as {@code option_off}); {@code label} gives the
     * label of a package, null when hidden or not a package; {@code readAt}
     * dates the reading.
     */
    static JSONObject pageJson(Reading r, List<Rank> cpu, List<Rank> ram, boolean namesAllowed,
                               Function<String, String> label, long readAt) throws JSONException {
        return new JSONObject()
            .put("cpuSource", orNull(r.cpuSource))
            .put("cpuCapacity", orNull(r.cpuCapacity))
            .put("cpu", pageRanks(cpu, label))
            .put("ramKind", orNull(r.ramKind))
            .put("ram", pageRanks(ram, label))
            .put("totalRamKb", orNull(r.totalRamKb))
            .put("usedRamKb", orNull(r.usedRamKb))
            .put("ramSumKb", r.ramSumKb)
            .put("error", r.error.isEmpty() ? JSONObject.NULL : r.error)
            .put("names", namesAllowed ? PortsMath.NAMES_READ : PortsMath.NAMES_OPTION_OFF)
            .put("readAt", readAt);
    }
}
