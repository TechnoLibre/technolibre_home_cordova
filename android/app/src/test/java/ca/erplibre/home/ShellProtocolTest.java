package ca.erplibre.home;

import static ca.erplibre.home.FakeShell.fx;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The protocol of the shell service: an op selects a fixed list of
 * commands, an unknown op runs nothing, a reply over the cap and a
 * failing shell answer an error; and source checks that no string of the
 * app reaches a command line.
 */
public class ShellProtocolTest {

    private static final String MAIN = "src/main/java/ca/erplibre/home/";
    private static final String SERVICE = "src/shizuku/java/ca/erplibre/home/ShellService.java";

    /** A first argument that names a command constant, maybe of another class, maybe indexed. */
    private static final Pattern CONSTANT_ARG = Pattern.compile("(\\w+\\.)?[A-Z_]+_ARGS(\\[\\w+\\])?");
    private static final Pattern PACKAGES_LOOP = Pattern.compile("for \\(String\\[\\] (\\w+) : PACKAGES_ARGS\\)");

    private static String read(String path) throws IOException {
        return new String(Files.readAllBytes(Paths.get(path)), StandardCharsets.UTF_8);
    }

    private static FakeShell portsShell() {
        return new FakeShell()
            .on(PortsMath.SS_ARGS, 0, fx("ss.txt"))
            .on(PortsMath.PACKAGES_ARGS[0], 0, fx("paquets.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
    }

    @Test
    public void constants() {
        assertEquals("ca.erplibre.home.ShellService", ShellProtocol.DESCRIPTOR);
        assertEquals(1, ShellProtocol.TX_READ);
        assertEquals(16777115, ShellProtocol.TX_DESTROY);
        assertEquals(2, ShellProtocol.VERSION);
        assertEquals(1, ShellProtocol.OP_PORTS);
        assertEquals(2, ShellProtocol.OP_TOP);
        assertEquals(1, ShellProtocol.FLAG_PACKAGES);
        assertEquals(30_000, ShellProtocol.TIMEOUT_MS);
        assertEquals(200_000, ShellProtocol.MAX_REPLY_CHARS);
    }

    @Test
    public void unknown_op_runs_nothing() {
        FakeShell sh = portsShell();
        assertEquals("{\"error\":\"bad_op\"}", ShellProtocol.handle(99, 0, sh));
        assertEquals("{\"error\":\"bad_op\"}", ShellProtocol.handle(0, ShellProtocol.FLAG_PACKAGES, sh));
        assertTrue(sh.calls.isEmpty());
    }

    @Test
    public void ports_op_runs_the_fixed_commands() throws JSONException {
        FakeShell sh = portsShell();
        JSONObject out = new JSONObject(ShellProtocol.handle(ShellProtocol.OP_PORTS, ShellProtocol.FLAG_PACKAGES, sh));
        assertEquals(Arrays.asList(FakeShell.key(PortsMath.SS_ARGS), FakeShell.key(PortsMath.PACKAGES_ARGS[0]),
            FakeShell.key(PortsMath.PROCESS_ARGS)), sh.commands());
        assertEquals("ss", out.getString("source"));
        assertFalse(out.has("error"));
    }

    @Test
    public void top_op_runs_the_fixed_commands() throws JSONException {
        // Twenty processes: the shell answers every rank, the app keeps TOP_N
        StringBuilder meminfo = new StringBuilder("Total PSS by process:\n");
        for (int i = 0; i < 20; i++) {
            meminfo.append("    ").append(1_000 + i).append("K: com.exemple.app").append(i).append(" (pid ").append(5_000 + i)
                .append(")\n");
        }
        FakeShell sh = new FakeShell().on(TopMath.TOP_ARGS, 0, fx("top.txt")).on(TopMath.MEMINFO_ARGS, 0, meminfo.toString())
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        // The argument is ignored
        JSONObject out = new JSONObject(ShellProtocol.handle(ShellProtocol.OP_TOP, 7, sh));
        assertEquals(Arrays.asList(FakeShell.key(TopMath.TOP_ARGS), FakeShell.key(TopMath.MEMINFO_ARGS),
            FakeShell.key(PortsMath.PROCESS_ARGS)), sh.commands());
        assertFalse(out.has("error"));
        TopMath.Reading r = TopMath.fromJson(out);
        assertEquals("top", r.cpuSource);
        assertEquals(20, r.ram.size());
        assertTrue(r.ram.size() > TopMath.TOP_N);
    }

    @Test
    public void packages_listed_only_with_the_flag() throws JSONException {
        FakeShell sh = portsShell();
        JSONObject out = new JSONObject(ShellProtocol.handle(ShellProtocol.OP_PORTS, 0, sh));
        for (String c : sh.commands()) {
            assertFalse(c, c.startsWith("cmd ") || c.startsWith("pm "));
        }
        assertTrue(out.isNull("packages"));
    }

    @Test
    public void reply_over_the_cap_is_refused() {
        StringBuilder ss = new StringBuilder(fx("ss_header.txt"));
        for (int i = 0; i < 20_000; i++) {
            ss.append("tcp   LISTEN 0 4 0.0.0.0:").append(1 + i % 60_000)
                .append(" 0.0.0.0:* uid:10000 ino:1 sk:1 <->\n");
        }
        FakeShell sh = new FakeShell().on(PortsMath.SS_ARGS, 0, ss.toString())
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        assertEquals("{\"error\":\"too_large\"}", ShellProtocol.handle(ShellProtocol.OP_PORTS, 0, sh));
        // The UTF-16 bytes of a reply at the cap stay under half of the binder buffer
        assertTrue(2L * ShellProtocol.MAX_REPLY_CHARS <= 512 * 1024);
    }

    @Test
    public void a_throwing_shell_answers_failed() {
        ShellRunner throwing = (argv, timeoutMs, withStderr) -> {
            throw new IllegalStateException("shell");
        };
        assertEquals("{\"error\":\"failed\"}", ShellProtocol.handle(ShellProtocol.OP_PORTS, 0, throwing));
        // An Error, not only an exception, stays inside handle
        ShellRunner erring = (argv, timeoutMs, withStderr) -> {
            throw new StackOverflowError();
        };
        assertEquals("{\"error\":\"failed\"}", ShellProtocol.handle(ShellProtocol.OP_PORTS, 0, erring));
        assertEquals("{\"error\":\"failed\"}", ShellProtocol.handle(ShellProtocol.OP_TOP, 0, throwing));
    }

    /** The parsers that run commands: those of later readings join when they exist. */
    private static List<Path> parsers() {
        List<Path> out = new ArrayList<>();
        for (String name : new String[] {"ShellProtocol", "PortsMath", "TopMath", "PackageDumpMath"}) {
            Path p = Paths.get(MAIN + name + ".java");
            if (Files.exists(p)) out.add(p);
        }
        return out;
    }

    @Test
    public void commands_are_constants_selected_by_op() throws IOException {
        int runs = 0;
        for (Path p : parsers()) {
            String src = read(p.toString());
            Set<String> loops = new HashSet<>();
            Matcher loop = PACKAGES_LOOP.matcher(src);
            while (loop.find()) loops.add(loop.group(1));
            for (String call : new String[] {".run(", ".lines("}) {
                for (int at = src.indexOf(call); at >= 0; at = src.indexOf(call, at + 1)) {
                    int start = at + call.length();
                    int comma = src.indexOf(',', start);
                    String first = src.substring(start, comma < 0 ? src.length() : comma).trim();
                    assertTrue(p + ": " + call + first, CONSTANT_ARG.matcher(first).matches() || loops.contains(first));
                    runs++;
                }
            }
            for (String line : src.split("\n")) {
                if (line.contains("new String[]")) assertTrue(p + ": " + line, line.contains("static final"));
            }
        }
        assertTrue("the parsers run commands", runs >= 3);

        String service = read(SERVICE);
        for (String banned : new String[] {"readString", "createStringArray", "readStringArray", "readStrongBinder",
            "readValue", "readBundle", "readParcelable", "readSerializable"}) {
            assertFalse("ShellService calls " + banned, service.contains(banned));
        }
        assertTrue(service.contains("readInt()"));
        assertTrue(service.contains("ShellProtocol.handle("));

        String plugin = read(MAIN + "ShizukuPlugin.java");
        Matcher calls = Pattern.compile("ShizukuBridge\\.call\\(([^;]*)\\)").matcher(plugin);
        int n = 0;
        while (calls.find()) {
            String[] args = calls.group(1).split(",");
            assertTrue(calls.group(0), args.length == 3 && args[1].trim().matches("ShellProtocol\\.OP_[A-Z_]+"));
            n++;
        }
        assertTrue("the plugin calls the bridge", n >= 1);
    }
}
