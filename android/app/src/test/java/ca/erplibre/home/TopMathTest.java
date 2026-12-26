package ca.erplibre.home;

import static ca.erplibre.home.FakeShell.fx;
import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.function.Predicate;

/**
 * The port of ERPLibre's mobile_app_top.py: each test mirrors the Python
 * test of test/test_todo_mobile_app_top.py of the same name, on the same
 * fixtures (rendered once to src/test/resources/shizuku) and with the
 * same expected values. A call list of the Python tests gains a trailing
 * ps call when a CPU or RAM entry was read, which gives each entry its
 * uid; then the masking of the apps the option hides.
 */
public class TopMathTest {

    private static final String TOP = FakeShell.key(TopMath.TOP_ARGS);
    private static final String CPUINFO = FakeShell.key(TopMath.CPUINFO_ARGS);
    private static final String MEMINFO = FakeShell.key(TopMath.MEMINFO_ARGS);
    private static final String PS = FakeShell.key(PortsMath.PROCESS_ARGS);

    /** {@code name/pid/value} of each entry, the value as Python prints a float or an int. */
    private static List<String> entries(List<TopMath.Entry> es) {
        List<String> out = new ArrayList<>();
        for (TopMath.Entry e : es) out.add(e.name + "/" + e.pid + "/" + e.value);
        return out;
    }

    private static TopMath.Rank rank(String name, double value, int processes, boolean app) {
        return new TopMath.Rank(name, value, processes, app);
    }

    private static TopMath.Entry entry(String name, int pid, double value, Integer uid) {
        TopMath.Entry e = new TopMath.Entry(name, pid, value);
        e.uid = uid;
        return e;
    }

    @Test
    public void constants() {
        assertArrayEquals(new String[] {"top", "-b", "-n", "1", "-o", "PID,USER,%CPU,%MEM,RES,NAME"}, TopMath.TOP_ARGS);
        assertArrayEquals(new String[] {"dumpsys", "cpuinfo"}, TopMath.CPUINFO_ARGS);
        assertArrayEquals(new String[] {"dumpsys", "meminfo"}, TopMath.MEMINFO_ARGS);
        assertEquals(60_000, TopMath.MEMINFO_TIMEOUT_MS);
        assertEquals(15, TopMath.TOP_N);
    }

    @Test
    public void process_names_fold_into_their_package() {
        assertEquals("com.exemple.notes", TopMath.packageOf("com.exemple.notes:sync"));
        assertEquals("com.exemple.web", TopMath.packageOf("com.exemple.web:sandboxed_process0:org.exemple.Service0:0"));
        assertEquals("surfaceflinger", TopMath.packageOf("surfaceflinger"));
    }

    // ── Memory ───────────────────────────────────────────────────────────────

    @Test
    public void android_11_prefers_pss_over_rss() {
        TopMath.Meminfo m = TopMath.parseMeminfo(fx("meminfo_11.txt"));
        assertEquals("PSS", m.kind);
        assertEquals(Arrays.asList("system/1500/250880.0", "com.exemple.notes/4100/204800.0",
            "com.exemple.notes:sync/4120/51200.0", "org.exemple.cartes/4200/102400.0", "surfaceflinger/600/1024.0"),
            entries(m.processes));
    }

    @Test
    public void rss_alone_is_read() {
        TopMath.Meminfo m = TopMath.parseMeminfo(fx("meminfo_rss.txt"));
        assertEquals("RSS", m.kind);
        assertEquals(Arrays.asList("com.exemple.notes/4100/307200.0", "system/1500/204800.0"), entries(m.processes));
    }

    @Test
    public void older_kb_form() {
        TopMath.Meminfo m = TopMath.parseMeminfo(fx("meminfo_ancien.txt"));
        assertEquals("PSS", m.kind);
        assertEquals(3, m.processes.size());
        assertEquals("com.exemple.notes:remote/3120/51200.0", entries(m.processes).get(1));
    }

    @Test
    public void total_and_used_ram() {
        assertArrayEquals(new Long[] {3145728L, 2097152L}, TopMath.parseTotalRam(fx("meminfo_11.txt")));
        assertArrayEquals(new Long[] {1048576L, 524288L}, TopMath.parseTotalRam(fx("meminfo_ancien.txt")));
        assertArrayEquals(new Long[] {2097152L, null}, TopMath.parseTotalRam(fx("meminfo_rss.txt")));
    }

    @Test
    public void empty_or_refused_output_reads_nothing() {
        for (String text : new String[] {"", null, fx("non_autorise.txt")}) {
            TopMath.Meminfo m = TopMath.parseMeminfo(text);
            assertNull(m.kind);
            assertTrue(m.processes.isEmpty());
            assertArrayEquals(new Long[] {null, null}, TopMath.parseTotalRam(text));
        }
    }

    @Test
    public void a_forged_line_break_stays_inside_its_line() {
        // A process name carrying a carriage return or a vertical tab never starts a line of its own
        String forged = "Total PSS by process:\n    1,024K: x\r    999,999K: com.exemple.faux (pid 9) (pid 7)\n"
            + "    2,048K: y\u000b    888,888K: com.exemple.faux (pid 8) (pid 6)\n";
        TopMath.Meminfo m = TopMath.parseMeminfo(forged);
        assertEquals(2, m.processes.size());
        assertEquals(9, m.processes.get(0).pid);
        assertEquals(1024.0, m.processes.get(0).value, 0);
        assertEquals(8, m.processes.get(1).pid);
        assertEquals(2048.0, m.processes.get(1).value, 0);
        // The same in top's output: the forged half is part of the name
        String top = "  PID USER        [%CPU]%MEM  RES NAME\n 4100 u0_a201  1.0  0.1 1M x\r 4101 u0_a201 99.0 0.1 1M y\n";
        assertEquals(1, TopMath.parseTop(top).lines.size());
        assertEquals(1.0, TopMath.parseTop(top).lines.get(0).value, 0);
    }

    // ── Processor ────────────────────────────────────────────────────────────

    @Test
    public void top_reads_its_columns_and_capacity() {
        TopMath.TopOut t = TopMath.parseTop(fx("top.txt"));
        assertEquals(Integer.valueOf(800), t.capacity);
        assertEquals(Arrays.asList("com.exemple.notes/4100/25.0", "com.exemple.notes:sync/4120/5.0",
            "system_server/1500/12.5", "org.exemple.cartes/4200/0.0"), entries(t.lines));
    }

    @Test
    public void top_refusing_its_options_has_no_header() {
        for (String text : new String[] {fx("top_refuse.txt"), ""}) {
            TopMath.TopOut t = TopMath.parseTop(text);
            assertNull(t.lines);
            assertNull(t.capacity);
        }
        TopMath.TopOut header = TopMath.parseTop(fx("top_header.txt"));
        assertTrue(header.lines.isEmpty());
    }

    @Test
    public void values_over_one_core_are_kept() {
        String out = fx("top.txt").replace(" 4200 u0_a202        0.0", " 4200 u0_a202      212.5");
        boolean found = false;
        for (TopMath.Entry e : TopMath.parseTop(out).lines) found |= e.value == 212.5;
        assertTrue(found);
        String cpuinfo = fx("cpuinfo.txt").replace("  18% 4100/", "  105% 4100/");
        found = false;
        for (TopMath.Entry e : TopMath.parseCpuinfo(cpuinfo)) found |= e.value == 105.0;
        assertTrue(found);
    }

    @Test
    public void a_value_that_is_not_a_plain_number_is_skipped() {
        String out = fx("top.txt").replace(" 4200 u0_a202        0.0", " 4200 u0_a202        NaN");
        assertEquals(3, TopMath.parseTop(out).lines.size());
    }

    @Test
    public void cpuinfo_lines_and_total() {
        assertEquals(Arrays.asList("com.exemple.notes/4100/18.0", "system_server/1500/9.5",
            "com.exemple.notes:remote/4130/2.0", "org.exemple.cartes/4300/0.5"),
            entries(TopMath.parseCpuinfo(fx("cpuinfo.txt"))));
        assertTrue(TopMath.parseCpuinfo(fx("non_autorise.txt")).isEmpty());
    }

    // ── Ranks ────────────────────────────────────────────────────────────────

    @Test
    public void processes_fold_sum_and_sort() {
        List<TopMath.Rank> ranks = TopMath.byPackage(TopMath.parseMeminfo(fx("meminfo_11.txt")).processes, TopMath.TOP_N);
        // No uid is known: a dotted name is an app's
        assertEquals(Arrays.asList(rank("com.exemple.notes", 256000, 2, true), rank("system", 250880, 1, false),
            rank("org.exemple.cartes", 102400, 1, true), rank("surfaceflinger", 1024, 1, false)), ranks);
    }

    @Test
    public void limit_and_ties_by_name() {
        List<TopMath.Entry> es = new ArrayList<>();
        for (int i = 20; i > 0; i--) es.add(new TopMath.Entry(String.format("com.exemple.app%02d", i), i, 10));
        List<TopMath.Rank> ranks = TopMath.byPackage(es, 15);
        assertEquals(15, ranks.size());
        assertEquals("com.exemple.app01", ranks.get(0).name);
        assertEquals(5, TopMath.limit(ranks, 5).size());
        assertEquals(15, TopMath.limit(ranks, 99).size());
    }

    // ── Reading ──────────────────────────────────────────────────────────────

    @Test
    public void read_top_then_meminfo() {
        FakeShell sh = new FakeShell().on(TopMath.TOP_ARGS, 0, fx("top.txt")).on(TopMath.MEMINFO_ARGS, 0, fx("meminfo_11.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        TopMath.Reading r = TopMath.read(sh, TopMath.TOP_N);
        assertEquals(Arrays.asList(TOP, MEMINFO, PS), sh.commands());
        assertEquals("top", r.cpuSource);
        assertEquals(Integer.valueOf(800), r.cpuCapacity);
        // The process at 0 % is not in the processor ranking
        assertEquals(Arrays.asList(rank("com.exemple.notes", 30.0, 2, true), rank("system_server", 12.5, 1, false)), r.cpu);
        assertEquals("PSS", r.ramKind);
        assertEquals(610304, r.ramSumKb);
        assertEquals(Long.valueOf(3145728), r.totalRamKb);
        assertEquals(Long.valueOf(2097152), r.usedRamKb);
        assertEquals("", r.error);
    }

    @Test
    public void read_cpuinfo_when_top_refuses_its_options() {
        FakeShell sh = new FakeShell().on(TopMath.TOP_ARGS, 1, "", fx("top_refuse.txt"))
            .on(TopMath.CPUINFO_ARGS, 0, fx("cpuinfo.txt")).on(TopMath.MEMINFO_ARGS, 0, fx("meminfo_ancien.txt"));
        TopMath.Reading r = TopMath.read(sh, TopMath.TOP_N);
        assertEquals(Arrays.asList(TOP, CPUINFO, MEMINFO, PS), sh.commands());
        assertEquals("cpuinfo", r.cpuSource);
        assertNull(r.cpuCapacity);
        assertEquals(rank("com.exemple.notes", 20.0, 2, true), r.cpu.get(0));
        assertEquals("PSS", r.ramKind);
    }

    @Test
    public void read_cpuinfo_when_top_lists_no_process() {
        FakeShell sh = new FakeShell().on(TopMath.TOP_ARGS, 0, fx("top_refuse.txt"))
            .on(TopMath.CPUINFO_ARGS, 0, fx("cpuinfo.txt")).on(TopMath.MEMINFO_ARGS, 0, fx("meminfo_rss.txt"));
        TopMath.Reading r = TopMath.read(sh, TopMath.TOP_N);
        assertEquals("cpuinfo", r.cpuSource);
        assertEquals("RSS", r.ramKind);
    }

    @Test
    public void read_meminfo_when_top_answers_and_cpuinfo_fails() {
        // A top that answers without a process line proves the shell answers: a failed cpuinfo still lets the RAM read
        FakeShell sh = new FakeShell().on(TopMath.TOP_ARGS, 0, fx("top_header.txt"))
            .on(TopMath.CPUINFO_ARGS, 1, "", "Can't find service: cpuinfo\n").on(TopMath.MEMINFO_ARGS, 0, fx("meminfo_rss.txt"));
        TopMath.Reading r = TopMath.read(sh, TopMath.TOP_N);
        assertEquals(Arrays.asList(TOP, CPUINFO, MEMINFO, PS), sh.commands());
        assertNull(r.cpuSource);
        assertTrue(r.cpu.isEmpty());
        assertEquals("RSS", r.ramKind);
    }

    @Test
    public void read_unauthorized_skips_meminfo() {
        FakeShell sh = new FakeShell().on(TopMath.TOP_ARGS, 1, "", fx("non_autorise.txt"))
            .on(TopMath.CPUINFO_ARGS, 1, "", fx("non_autorise.txt"));
        TopMath.Reading r = TopMath.read(sh, TopMath.TOP_N);
        assertEquals(Arrays.asList(TOP, CPUINFO), sh.commands());
        assertNull(r.cpuSource);
        assertNull(r.ramKind);
        assertTrue(r.cpu.isEmpty());
        assertTrue(r.ram.isEmpty());
        assertTrue(r.error.startsWith("error: device unauthorized."));
    }

    @Test
    public void read_a_failed_meminfo_keeps_its_message() {
        FakeShell sh = new FakeShell().on(TopMath.TOP_ARGS, 0, fx("top.txt"))
            .on(TopMath.MEMINFO_ARGS, 1, "", "Can't find service: meminfo\n");
        TopMath.Reading r = TopMath.read(sh, TopMath.TOP_N);
        assertEquals(Arrays.asList(TOP, MEMINFO, PS), sh.commands());
        assertNull(r.ramKind);
        assertTrue(r.ram.isEmpty());
        assertEquals("Can't find service: meminfo", r.error);
        assertEquals(2, r.cpu.size());
        // Nothing read at all: no ps
        sh = new FakeShell().on(TopMath.TOP_ARGS, 0, fx("top_header.txt"))
            .on(TopMath.MEMINFO_ARGS, 0, "Applications Memory Usage (in Kilobytes):\n");
        TopMath.read(sh, TopMath.TOP_N);
        assertFalse(sh.commands().contains(PS));
    }

    @Test
    public void meminfo_runs_with_a_longer_timeout() {
        FakeShell sh = new FakeShell().on(TopMath.TOP_ARGS, 0, fx("top.txt")).on(TopMath.MEMINFO_ARGS, 0, fx("meminfo_11.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        TopMath.read(sh, TopMath.TOP_N);
        for (FakeShell.Call c : sh.calls) {
            if (c.command.equals(MEMINFO)) {
                assertEquals(TopMath.MEMINFO_TIMEOUT_MS, c.timeoutMs);
                assertTrue(c.withStderr);
            } else if (c.command.equals(TOP)) {
                assertEquals(ShellProtocol.TIMEOUT_MS, c.timeoutMs);
                assertTrue(c.withStderr);
            } else {
                assertEquals(PS, c.command);
                assertEquals(ShellProtocol.TIMEOUT_MS, c.timeoutMs);
                assertFalse(c.withStderr);
            }
        }
        sh = new FakeShell().on(TopMath.TOP_ARGS, 1, "", fx("top_refuse.txt")).on(TopMath.CPUINFO_ARGS, 0, fx("cpuinfo.txt"));
        TopMath.read(sh, TopMath.TOP_N);
        assertTrue(sh.calls.get(1).withStderr);
    }

    @Test
    public void entries_take_their_uid_from_ps() {
        List<PortsMath.Proc> ps = PortsMath.parsePs(fx("ps.txt"));
        List<TopMath.Entry> es = TopMath.parseTop(fx("top.txt")).lines;
        TopMath.joinUids(es, ps);
        // 4100 is listed under the same name; 4120 and 1500 are not listed
        assertEquals(Integer.valueOf(10123), es.get(0).uid);
        assertNull(es.get(1).uid);
        assertNull(es.get(2).uid);
        // ps lists 4200 under another name: a pid reused since, whose uid is not this entry's
        assertNull(es.get(3).uid);

        List<TopMath.Entry> refused = TopMath.parseTop(fx("top.txt")).lines;
        TopMath.joinUids(refused, PortsMath.parsePs(fx("ps_refuse.txt")));
        for (TopMath.Entry e : refused) assertNull(e.uid);
        TopMath.joinUids(refused, null);
        for (TopMath.Entry e : refused) assertNull(e.uid);

        // A path before the name and repeated blanks do not make two names differ
        List<TopMath.Entry> pathed = new ArrayList<>(Collections.singletonList(new TopMath.Entry("/system/bin/system_server", 800, 1)));
        TopMath.joinUids(pathed, ps);
        assertEquals(Integer.valueOf(1000), pathed.get(0).uid);
        List<TopMath.Entry> blanks = new ArrayList<>(Collections.singletonList(new TopMath.Entry("exemple worker", 970, 1)));
        TopMath.joinUids(blanks, ps);
        assertEquals(Integer.valueOf(5050), blanks.get(0).uid);

        assertTrue(TopMath.isApp(entry("x", 1, 0, 10123)));
        assertTrue(TopMath.isApp(entry("x", 1, 0, 1_010_123)));
        assertTrue(TopMath.isApp(entry("x", 1, 0, 99001)));
        assertFalse(TopMath.isApp(entry("com.exemple.notes", 1, 0, 1000)));
        assertTrue(TopMath.isApp(entry("com.exemple.notes", 1, 0, null)));
        assertFalse(TopMath.isApp(entry("surfaceflinger", 1, 0, null)));
    }

    @Test
    public void read_gives_each_rank_its_app_flag_from_ps() {
        // A dotted process of a system uid (pid 801 of ps.txt) is no app's; without ps its dotted name would say so
        String top = fx("top.txt").replace(" 1500 system        12.5 13.1 412M system_server",
            "  801 system        12.5 13.1 412M exemple.hal@1.0-service");
        FakeShell sh = new FakeShell().on(TopMath.TOP_ARGS, 0, top).on(TopMath.MEMINFO_ARGS, 0, fx("meminfo_11.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        TopMath.Reading r = TopMath.read(sh, TopMath.TOP_N);
        assertEquals(Arrays.asList(rank("com.exemple.notes", 30.0, 2, true), rank("exemple.hal@1.0-service", 12.5, 1, false)),
            r.cpu);
        sh = new FakeShell().on(TopMath.TOP_ARGS, 0, top).on(TopMath.MEMINFO_ARGS, 0, fx("meminfo_11.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps_refuse.txt"));
        assertTrue(TopMath.read(sh, TopMath.TOP_N).cpu.get(1).app);
    }

    /** The ranks of processes_fold_sum_and_sort with uids, a HAL of a system uid, and an app of unknown uid. */
    private static List<TopMath.Rank> maskedRanks(boolean withUnknown) {
        List<TopMath.Entry> es = new ArrayList<>(Arrays.asList(
            entry("system", 1500, 250880, 1000),
            entry("com.exemple.notes", 4100, 204800, 10123),
            entry("com.exemple.notes:sync", 4120, 51200, 10123),
            entry("org.exemple.cartes", 4200, 102400, 10202),
            entry("surfaceflinger", 600, 1024, 1000),
            entry("android.hardware.audio.service", 700, 2048, 1041)));
        if (withUnknown) es.add(entry("org.exemple.inconnu", 4300, 512, null));
        return TopMath.byPackage(es, Integer.MAX_VALUE);
    }

    @Test
    public void mask_hidden_merges_hidden_apps() {
        Predicate<String> none = n -> false;
        assertEquals(Arrays.asList(rank("", 358400, 3, true), rank("system", 250880, 1, false),
            rank("android.hardware.audio.service", 2048, 1, false), rank("surfaceflinger", 1024, 1, false)),
            TopMath.maskHidden(maskedRanks(false), none, TopMath.TOP_N));
        // A dotted rank of unknown uid is merged too
        assertEquals(rank("", 358912, 4, true), TopMath.maskHidden(maskedRanks(true), none, TopMath.TOP_N).get(0));
        // A visible app keeps its name
        assertEquals(Arrays.asList(rank("", 256000, 2, true), rank("system", 250880, 1, false),
            rank("org.exemple.cartes", 102400, 1, true), rank("android.hardware.audio.service", 2048, 1, false),
            rank("surfaceflinger", 1024, 1, false)),
            TopMath.maskHidden(maskedRanks(false), n -> n.equals("org.exemple.cartes"), TopMath.TOP_N));
        // Nothing hidden: no merged rank
        for (TopMath.Rank r : TopMath.maskHidden(maskedRanks(false), n -> true, TopMath.TOP_N)) assertFalse(r.name.isEmpty());
    }

    @Test
    public void mask_before_the_limit() {
        List<TopMath.Entry> es = new ArrayList<>();
        for (int i = 0; i < 16; i++) es.add(entry(String.format("com.exemple.app%02d", i), 100 + i, 100, 10_100 + i));
        es.add(entry("org.exemple.visible", 200, 10, 10_500));
        List<TopMath.Rank> ranks = TopMath.byPackage(es, Integer.MAX_VALUE);
        assertEquals("org.exemple.visible", ranks.get(16).name);
        List<TopMath.Rank> masked = TopMath.maskHidden(ranks, n -> n.equals("org.exemple.visible"), 15);
        assertEquals(Arrays.asList(rank("", 1600, 16, true), rank("org.exemple.visible", 10, 1, true)), masked);
        // The limit still applies after the merge
        assertEquals(1, TopMath.maskHidden(ranks, n -> false, 1).size());
    }

    @Test
    public void json_round_trip() throws JSONException {
        FakeShell sh = new FakeShell().on(TopMath.TOP_ARGS, 0, fx("top.txt")).on(TopMath.MEMINFO_ARGS, 0, fx("meminfo_11.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        TopMath.Reading r = TopMath.read(sh, Integer.MAX_VALUE);
        JSONObject json = TopMath.toJson(r);
        assertFalse("the protocol keeps the key error for its failures", json.has("error"));
        TopMath.Reading back = TopMath.fromJson(new JSONObject(json.toString()));
        assertEquals(r.cpuSource, back.cpuSource);
        assertEquals(r.cpuCapacity, back.cpuCapacity);
        assertEquals(r.ramKind, back.ramKind);
        assertEquals(r.error, back.error);
        assertEquals(r.totalRamKb, back.totalRamKb);
        assertEquals(r.usedRamKb, back.usedRamKb);
        assertEquals(r.ramSumKb, back.ramSumKb);
        assertEquals(r.cpu, back.cpu);
        assertEquals(r.ram, back.ram);

        TopMath.Reading empty = TopMath.fromJson(TopMath.toJson(new TopMath.Reading()));
        assertNull(empty.cpuSource);
        assertNull(empty.cpuCapacity);
        assertNull(empty.totalRamKb);
        assertTrue(empty.cpu.isEmpty());
    }

    @Test
    public void page_names_the_ranks_and_labels_the_packages() throws JSONException {
        TopMath.Reading r = new TopMath.Reading();
        r.cpuSource = "top";
        r.cpuCapacity = 800;
        r.ramKind = "PSS";
        r.totalRamKb = 3145728L;
        List<TopMath.Rank> cpu = Arrays.asList(rank("", 30, 2, true), rank("system_server", 12.5, 1, false));
        List<TopMath.Rank> ram = Collections.singletonList(rank("org.exemple.cartes", 102400, 1, true));
        JSONObject page = TopMath.pageJson(r, cpu, ram, false,
            n -> n.equals("org.exemple.cartes") ? "Cartes" : null, 1_000);
        assertEquals("option_off", page.getString("names"));
        assertEquals("", page.getJSONArray("cpu").getJSONObject(0).getString("name"));
        assertTrue(page.getJSONArray("cpu").getJSONObject(0).isNull("label"));
        assertEquals(2, page.getJSONArray("cpu").getJSONObject(0).getInt("processes"));
        assertEquals("Cartes", page.getJSONArray("ram").getJSONObject(0).getString("label"));
        assertEquals(102400, page.getJSONArray("ram").getJSONObject(0).getDouble("value"), 0);
        assertEquals(800, page.getInt("cpuCapacity"));
        assertTrue(page.isNull("usedRamKb"));
        assertTrue(page.isNull("error"));
        assertEquals(1_000, page.getLong("readAt"));
        assertEquals("read", TopMath.pageJson(r, cpu, ram, true, n -> null, 0).getString("names"));
    }
}
