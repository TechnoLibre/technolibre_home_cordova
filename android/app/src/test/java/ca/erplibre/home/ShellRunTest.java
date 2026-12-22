package ca.erplibre.home;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Assume;
import org.junit.Before;
import org.junit.Test;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import java.util.regex.Pattern;

/**
 * The runner of the shell service, on the host's /bin/sh: the two streams
 * apart, the exit code, a timeout that returns at the deadline even when a
 * grandchild keeps the pipe open, a missing program, invalid UTF-8 and
 * the output cap; the line by line reading, its timeout and a sink that
 * stops it; and a source check that it calls no {@link Process} method
 * newer than the app's minSdk.
 */
public class ShellRunTest {

    private static final String SH = "/bin/sh";

    @Before
    public void needsAShell() {
        Assume.assumeTrue(new File(SH).canExecute());
    }

    private static ShellRunner.Result sh(String script, long timeoutMs, boolean withStderr) {
        return new ShellRun().run(new String[] {SH, "-c", script}, timeoutMs, withStderr);
    }

    @Test
    public void stdout_and_stderr_apart() {
        ShellRunner.Result without = sh("echo out; echo err >&2", 5_000, false);
        assertEquals(0, without.code);
        assertEquals("out\n", without.out);
        ShellRunner.Result with = sh("echo out; echo err >&2", 5_000, true);
        assertEquals("out\nerr\n", with.out);
        assertFalse(with.truncated);
    }

    @Test
    public void exit_code_kept() {
        assertEquals(3, sh("exit 3", 5_000, true).code);
    }

    @Test
    public void timeout_kills_and_reads_124() {
        long start = System.nanoTime();
        ShellRunner.Result r = new ShellRun().run(new String[] {"sleep", "5"}, 300, true);
        long ms = (System.nanoTime() - start) / 1_000_000;
        assertEquals(124, r.code);
        assertEquals("timeout", r.out);
        assertTrue(ms + " ms", ms < 3_000);
    }

    @Test
    public void timeout_with_a_grandchild_holding_the_pipe() {
        long start = System.nanoTime();
        ShellRunner.Result r = sh("sleep 5 & wait", 300, true);
        long ms = (System.nanoTime() - start) / 1_000_000;
        assertEquals(124, r.code);
        assertTrue(ms + " ms", ms < 3_000);
    }

    @Test
    public void no_api_26_process_call() throws IOException {
        String src = new String(Files.readAllBytes(Paths.get("src/main/java/ca/erplibre/home/ShellRun.java")),
            StandardCharsets.UTF_8);
        assertFalse("waitFor with a timeout", Pattern.compile("waitFor\\(\\s*[^)\\s]").matcher(src).find());
        assertFalse(src.contains("isAlive("));
        assertFalse(src.contains("destroyForcibly("));
    }

    @Test
    public void missing_program_reads_127() {
        ShellRunner.Result r = new ShellRun().run(new String[] {"/nonexistent/erplibre-shell-none"}, 5_000, true);
        assertEquals(127, r.code);
    }

    @Test
    public void invalid_utf8_is_replaced() {
        ShellRunner.Result r = sh("printf '\\377'", 5_000, false);
        assertEquals(0, r.code);
        assertTrue(r.out.contains("�"));
    }

    @Test
    public void output_over_the_cap_is_truncated() {
        ShellRunner.Result r = new ShellRun(1000).run(
            new String[] {SH, "-c", "head -c 5000 /dev/zero | tr '\\0' a"}, 5_000, false);
        assertEquals(0, r.code);
        assertEquals(1000, r.out.length());
        assertTrue(r.truncated);
    }

    private static int lines(String script, long timeoutMs, List<String> into, int keep) {
        return new ShellRun().lines(new String[] {SH, "-c", script}, timeoutMs, line -> {
            into.add(line);
            return into.size() < keep;
        });
    }

    @Test
    public void lines_stream_and_time_out() {
        List<String> got = new ArrayList<>();
        long start = System.nanoTime();
        int code = lines("echo a; echo b; sleep 5", 500, got, Integer.MAX_VALUE);
        long ms = (System.nanoTime() - start) / 1_000_000;
        assertEquals(124, code);
        assertEquals(Arrays.asList("a", "b"), got);
        assertTrue(ms + " ms", ms < 3_000);

        got.clear();
        start = System.nanoTime();
        code = lines("echo a; sleep 5 & wait", 500, got, Integer.MAX_VALUE);
        ms = (System.nanoTime() - start) / 1_000_000;
        assertEquals(124, code);
        assertEquals(Collections.singletonList("a"), got);
        assertTrue(ms + " ms", ms < 3_000);
    }

    @Test
    public void lines_split_on_newline_only_and_keep_the_last_line() {
        List<String> got = new ArrayList<>();
        int code = lines("printf 'a\\rb\\nc\\377\\n\\nlast'; echo err >&2; exit 2", 5_000, got, Integer.MAX_VALUE);
        assertEquals(2, code);
        assertEquals(Arrays.asList("a\rb", "c\uFFFD", "", "last"), got);
    }

    @Test
    public void lines_end_when_the_sink_stops() {
        List<String> got = new ArrayList<>();
        long start = System.nanoTime();
        // yes never ends by itself: the stop destroys it
        int code = new ShellRun().lines(new String[] {"yes"}, 10_000, line -> {
            got.add(line);
            return got.size() < 3;
        });
        long ms = (System.nanoTime() - start) / 1_000_000;
        assertEquals(0, code);
        assertEquals(Arrays.asList("y", "y", "y"), got);
        assertTrue(ms + " ms", ms < 3_000);
    }

    @Test
    public void lines_of_a_missing_program_read_127() {
        List<String> got = new ArrayList<>();
        int code = new ShellRun().lines(new String[] {"/nonexistent/erplibre-shell-none"}, 5_000, got::add);
        assertEquals(127, code);
        assertTrue(got.isEmpty());
    }

    @Test(expected = IllegalStateException.class)
    public void lines_rethrow_what_the_sink_throws() {
        new ShellRun().lines(new String[] {"yes"}, 10_000, line -> {
            throw new IllegalArgumentException("sink");
        });
    }

    @Test
    public void constants() {
        assertEquals(4 << 20, ShellRun.MAX_OUTPUT_CHARS);
        assertEquals(500, ShellRun.READER_JOIN_MS);
        assertTrue(ShellRun.DEFAULT_PATH.contains(":/system/bin:"));
    }
}
