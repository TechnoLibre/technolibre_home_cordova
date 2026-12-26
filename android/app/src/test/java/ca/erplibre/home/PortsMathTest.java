package ca.erplibre.home;

import static ca.erplibre.home.FakeShell.fx;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * The port of ERPLibre's mobile_app_ports.py: each test mirrors the
 * Python test of test/test_todo_mobile_app_ports.py named in its
 * comment, on the same fixtures (rendered once to
 * src/test/resources/shizuku) and with the same expected values.
 */
public class PortsMathTest {

    private static final String SS = FakeShell.key(PortsMath.SS_ARGS);
    private static final String NETSTAT = FakeShell.key(PortsMath.NETSTAT_ARGS);
    private static final String PROC = FakeShell.key(PortsMath.PROC_ARGS);
    private static final String CMD = FakeShell.key(PortsMath.PACKAGES_ARGS[0]);
    private static final String PM = FakeShell.key(PortsMath.PACKAGES_ARGS[1]);
    private static final String PS = FakeShell.key(PortsMath.PROCESS_ARGS);

    private static PortsMath.Sock udp(String address, int port, String state) {
        return new PortsMath.Sock("udp", address, String.valueOf(port), state, "*", -1, null, "");
    }

    private static PortsMath.Sock tcpListen(String address, int port, Integer uid) {
        return new PortsMath.Sock("tcp", address, String.valueOf(port), PortsMath.LISTEN, "0.0.0.0:*", 0, uid, "");
    }

    private static List<Integer> ports(List<PortsMath.Sock> sockets) {
        List<Integer> out = new ArrayList<>();
        for (PortsMath.Sock s : sockets) out.add(s.port);
        return out;
    }

    private static Map<Integer, List<String>> paquets() {
        return PortsMath.parsePackages(fx("paquets.txt"));
    }

    /** A shell whose ss answers {@code ss.txt}, cmd the packages and ps the processes. */
    private static FakeShell ssShell() {
        return new FakeShell()
            .on(PortsMath.SS_ARGS, 0, fx("ss.txt"))
            .on(PortsMath.PACKAGES_ARGS[0], 0, fx("paquets.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
    }

    // ── Addresses (LesAdresses) ──────────────────────────────────────────────

    @Test
    public void endpoints_of_ss_and_netstat() {
        Object[][] cases = {
            {"0.0.0.0:5555", "0.0.0.0", 5555},
            {"*:7070", "*", 7070},
            {"[::]:*", "::", 0},
            {"[::ffff:192.0.2.10]:41000", "::ffff:192.0.2.10", 41000},
            {"::ffff:192.0.2.10:41000", "::ffff:192.0.2.10", 41000},
            {"0.0.0.0%wlan0:67", "0.0.0.0", 67},
            {"[fe80::1]%wlan0:5353", "fe80::1", 5353},
            {"0.0.0.0:http", "0.0.0.0", -1},
        };
        for (Object[] c : cases) {
            PortsMath.Endpoint e = PortsMath.splitEndpoint((String) c[0]);
            assertEquals((String) c[0], c[1], e.address);
            assertEquals((String) c[0], c[2], e.port);
        }
        assertEquals("http", PortsMath.splitEndpoint("0.0.0.0:http").portText);
    }

    @Test
    public void proc_words_are_little_endian() {
        PortsMath.Endpoint a = PortsMath.decodeProcAddress("0100007F:1F90");
        assertEquals("127.0.0.1", a.address);
        assertEquals(8080, a.port);
        PortsMath.Endpoint b = PortsMath.decodeProcAddress("0A0200C0:A028");
        assertEquals("192.0.2.10", b.address);
        assertEquals(41000, b.port);
        PortsMath.Endpoint c = PortsMath.decodeProcAddress("00000000000000000000000001000000:2328");
        assertEquals("::1", c.address);
        assertEquals(9000, c.port);
        PortsMath.Endpoint d = PortsMath.decodeProcAddress("0000000000000000FFFF00000100007F:1F91");
        assertEquals("::ffff:127.0.0.1", d.address);
        assertEquals(8081, d.port);
    }

    @Test
    public void normal_writes_rfc_5952() {
        assertEquals("fe80::db8", PortsMath.normal("FE80:0:0:0:0:0:0:DB8"));
        assertEquals("192.0.2.10", PortsMath.normal("::ffff:192.0.2.10"));
        assertEquals("fe80::1", PortsMath.normal("fe80::1%wlan0"));
        assertEquals("2001:db8::1:0:0:1", PortsMath.normal("2001:db8:0:0:1:0:0:1"));
        assertEquals("illisible", PortsMath.normal("illisible%x"));
        // A host name is never resolved: the literal check refuses it first
        assertEquals("localhost", PortsMath.normal("localhost"));
        assertEquals("::", PortsMath.normal("0:0:0:0:0:0:0:0"));
        assertEquals("2001:db8:0:1:1:1:1:1", PortsMath.normal("2001:db8:0:1:1:1:1:1"));
    }

    // ── ss, netstat, /proc (Ss, Netstat, ProcNet) ────────────────────────────

    @Test
    public void ss_states_uids_and_details() {
        List<PortsMath.Sock> s = PortsMath.parseSs(fx("ss.txt"));
        assertEquals(7, s.size());
        PortsMath.Sock udp = s.get(0);
        assertEquals("udp", udp.proto);
        assertEquals("0.0.0.0", udp.address);
        assertEquals(5353, udp.port);
        assertEquals("UNCONN", udp.state);
        assertEquals(Integer.valueOf(10077), udp.uid);
        PortsMath.Sock adb = s.get(1);
        assertEquals(5555, adb.port);
        assertEquals("LISTEN", adb.state);
        assertEquals(Integer.valueOf(2000), adb.uid);
        // ss leaves uid 0 out: ino: without uid: is root
        PortsMath.Sock root = s.get(3);
        assertEquals("*", root.address);
        assertEquals(Integer.valueOf(0), root.uid);
        assertEquals("faux_daemon", root.program);
        // The details moved to the next line complete the previous socket
        PortsMath.Sock conn = s.get(4);
        assertEquals("ESTABLISHED", conn.state);
        assertEquals(Integer.valueOf(10123), conn.uid);
        assertEquals(443, conn.remotePort);
        assertEquals("::ffff:192.0.2.10", conn.address);
        PortsMath.Sock wait = s.get(5);
        assertEquals("TIME_WAIT", wait.state);
        assertNull(wait.uid);
        PortsMath.Sock v6 = s.get(6);
        assertEquals("::1", v6.address);
        assertEquals(9000, v6.port);
        assertEquals(Integer.valueOf(10200), v6.uid);
        PortsMath.Sock local = s.get(2);
        assertEquals("127.0.0.1", local.address);
        assertEquals(8080, local.port);
        assertEquals(Integer.valueOf(10123), local.uid);
    }

    @Test
    public void ss_no_header_reads_nothing() {
        assertNull(PortsMath.parseSs(fx("ss_absent.txt")));
        assertNull(PortsMath.parseSs(""));
    }

    private static final String SS_HEADER =
        "Netid State  Recv-Q Send-Q Local Address:Port Peer Address:Port Process\n";

    /** One listening TCP line of ss whose process is {@code name}, then the uid and inode ss writes after it. */
    private static String ssListen(int port, String name, String details) {
        return "tcp   LISTEN 0      50     0.0.0.0:" + port + " 0.0.0.0:* users:((\"" + name + "\",pid=42,fd=3)) "
            + details + "\n";
    }

    @Test
    public void ss_uid_is_read_after_the_process_section() {
        List<PortsMath.Sock> s = PortsMath.parseSs(SS_HEADER + ssListen(8000, "uid:1000", "uid:10123 ino:555 sk:1 <->"));
        assertEquals(1, s.size());
        // The name holds a uid token: the one after the section wins
        assertEquals(Integer.valueOf(10123), s.get(0).uid);
        assertEquals("uid:1000", s.get(0).program);
        // A name holding ino: does not make the socket root's
        s = PortsMath.parseSs(SS_HEADER + ssListen(8001, "x ino:9", "uid:10124 sk:2 <->"));
        assertEquals(Integer.valueOf(10124), s.get(0).uid);
        s = PortsMath.parseSs(SS_HEADER + ssListen(8002, "ino:9 x", "sk:3 <->"));
        assertNull(s.get(0).uid);
        // uid:1000x and xuid:1000 are not tokens
        s = PortsMath.parseSs(SS_HEADER + "tcp LISTEN 0 50 0.0.0.0:8003 0.0.0.0:* xuid:1000 uid:1000x ino:7\n");
        assertEquals(Integer.valueOf(0), s.get(0).uid);
        // Quotes and parentheses in a name, several processes
        s = PortsMath.parseSs(SS_HEADER + "tcp LISTEN 0 50 0.0.0.0:8004 0.0.0.0:* "
            + "users:((\"a\\\")) uid:0\",pid=1,fd=3),(\"b\",pid=2,fd=4)) uid:10125 ino:8\n");
        assertEquals(Integer.valueOf(10125), s.get(0).uid);
        assertEquals("a\\\")) uid:0", s.get(0).program);
    }

    @Test
    public void ss_process_names_cannot_write_a_socket_line() {
        String forged = "tcp LISTEN 0 0 0.0.0.0:9 0.0.0.0:* uid:0";
        for (String sep : new String[] {"\n", "\r", "\u000b", "\u0085", "\r\n"}) {
            List<PortsMath.Sock> s = PortsMath.parseSs(SS_HEADER
                + ssListen(8000, "evil" + sep + forged, "uid:10123 ino:555 sk:1 <->")
                + ssListen(8100, "next", "uid:10200 ino:556 sk:2 <->"));
            String what = "separator " + (int) sep.charAt(0);
            assertEquals(what, Arrays.asList(8000, 8100), ports(s));
            assertEquals(what, Integer.valueOf(10123), s.get(0).uid);
            assertEquals(what, Integer.valueOf(10200), s.get(1).uid);
            assertTrue(what, s.get(0).program.startsWith("evil"));
            assertFalse(what, s.get(0).program.contains("\n"));
        }
        // A section left open by a cut output loses its uid rather than read one in the name
        List<PortsMath.Sock> cut = PortsMath.parseSs(SS_HEADER
            + "tcp LISTEN 0 50 0.0.0.0:8000 0.0.0.0:* users:((\"evil\n" + forged + "\n");
        assertEquals(Collections.singletonList(8000), ports(cut));
        assertNull(cut.get(0).uid);
    }

    @Test
    public void a_raw_state_reads_unknown() {
        List<PortsMath.Sock> s = PortsMath.parseSs(fx("ss_netlink_partial.txt"));
        assertEquals(Arrays.asList("UNKNOWN", "UNCONN"), Arrays.asList(s.get(0).state, s.get(1).state));
        assertNull(s.get(0).uid);
    }

    @Test
    public void netstat_blank_udp_state_uid_and_program() {
        List<PortsMath.Sock> s = PortsMath.parseNetstat(fx("netstat.txt"));
        assertEquals(6, s.size());
        PortsMath.Sock adb = s.get(0);
        assertEquals("tcp", adb.proto);
        assertEquals(5555, adb.port);
        assertEquals("LISTEN", adb.state);
        assertEquals(Integer.valueOf(2000), adb.uid);
        assertEquals("", adb.program);
        PortsMath.Sock conn = s.get(2);
        assertEquals("tcp", conn.proto);
        assertEquals("ESTABLISHED", conn.state);
        assertEquals("com.exemple.notes", conn.program);
        assertEquals(443, conn.remotePort);
        assertEquals("TIME_WAIT", s.get(3).state);
        PortsMath.Sock udp = s.get(4);
        assertEquals("udp", udp.proto);
        assertEquals("UNCONN", udp.state);
        assertEquals(Integer.valueOf(10077), udp.uid);
        assertEquals("::", s.get(5).address);
        assertEquals(5353, s.get(5).port);
    }

    @Test
    public void netstat_no_header_reads_nothing() {
        assertNull(PortsMath.parseNetstat("netstat: not found\n"));
    }

    @Test
    public void proc_sections_states_and_missing_file() {
        List<PortsMath.Sock> s = PortsMath.parseProcNet(fx("proc.txt"));
        assertEquals(7, s.size());
        PortsMath.Sock adb = s.get(0);
        assertEquals("tcp", adb.proto);
        assertEquals("0.0.0.0", adb.address);
        assertEquals(5555, adb.port);
        assertEquals("LISTEN", adb.state);
        assertEquals(Integer.valueOf(2000), adb.uid);
        PortsMath.Sock conn = s.get(2);
        assertEquals("ESTABLISHED", conn.state);
        assertEquals("198.51.100.7:443", conn.remote);
        assertEquals(443, conn.remotePort);
        // Each code of tcp_states.h has its name
        assertEquals("TIME_WAIT", s.get(3).state);
        assertFalse(PortsMath.unnamedState(s.get(3)));
        assertEquals("tcp", s.get(4).proto);
        assertEquals("::1", s.get(4).address);
        assertEquals(9000, s.get(4).port);
        assertEquals(Integer.valueOf(1010123), s.get(5).uid);
        PortsMath.Sock udp = s.get(6);
        assertEquals("udp", udp.proto);
        assertEquals(5353, udp.port);
        assertEquals("UNCONN", udp.state);
        assertEquals(Integer.valueOf(10077), udp.uid);
    }

    @Test
    public void proc_no_section_reads_nothing() {
        assertNull(PortsMath.parseProcNet(fx("non_autorise.txt")));
    }

    @Test
    public void proc_markers_without_a_table_read_nothing() {
        // The loop echoes every marker itself: refused cats leave only them
        assertNull(PortsMath.parseProcNet(fx("proc_refuse.txt")));
        assertNull(PortsMath.parseProcNet("## tcp\n## tcp6\n## udp\n## udp6\n"));
        assertFalse(PortsMath.procComplete(fx("proc_refuse.txt")));
        // A row before its header does not count
        String headless = fx("proc.txt").replaceFirst("  sl  local_address[^\n]*\n", "");
        assertEquals(3, PortsMath.parseProcNet(headless).size());
    }

    @Test
    public void proc_complete_only_when_each_file_is_read_or_absent() {
        // udp6 absent, said on its own line
        assertTrue(PortsMath.procComplete(fx("proc.txt")));
        assertTrue(PortsMath.procComplete("## tcp\n  sl  local_address rem_address\n## tcp6\n"
            + "  sl  local_address rem_address\n## udp\n  sl  local_address rem_address\n## udp6\n"
            + "  sl  local_address rem_address\n"));
        // stderr after stdout, as ShellRun joins them: the absence still names its file
        String split = fx("proc.txt").replace("cat: /proc/net/udp6: No such file or directory\n", "")
            .concat("cat: /proc/net/udp6: No such file or directory\n");
        assertTrue(PortsMath.procComplete(split));
        // tcp6 refused: its section has no table
        String refused = fx("proc.txt").replaceAll("(?s)## tcp6\n.*?(?=## udp\n)", "## tcp6\ncat: /proc/net/tcp6: Permission denied\n");
        assertFalse(PortsMath.procComplete(refused));
        assertEquals(5, PortsMath.parseProcNet(refused).size());
        // A loop cut before udp6 never printed its marker
        assertFalse(PortsMath.procComplete(fx("proc.txt").substring(0, fx("proc.txt").indexOf("## udp6"))));
        assertFalse(PortsMath.procComplete(fx("proc_empty.txt")));
    }

    @Test
    public void proc_code_out_of_the_table_stays_hexadecimal() {
        // 0x8A: the code of LISTEN with one more bit
        List<PortsMath.Sock> s = PortsMath.parseProcNet(fx("proc_hex_8a.txt"));
        assertEquals(1, s.size());
        assertEquals("0x8A", s.get(0).state);
        assertTrue(PortsMath.unnamedState(s.get(0)));
    }

    // ── Packages, owners, processes ──────────────────────────────────────────

    @Test
    public void packages_shared_uid_and_other_user() {
        Map<Integer, List<String>> p = PortsMath.parsePackages(
            fx("paquets.txt") + "package:com.exemple.double uid:10300,1010300\n");
        assertEquals(Arrays.asList("com.exemple.partage", "com.exemple.partage.extension"), p.get(10200));
        assertEquals(Collections.singletonList("com.exemple.double"), p.get(10300));
        assertTrue(PortsMath.parsePackages("Error: unknown option -U\n").isEmpty());
    }

    @Test
    public void owner_by_app_id() {
        Map<Integer, List<String>> p = paquets();
        Object[][] cases = {
            {null, "unknown", ""},
            {0, "system", "root"},
            {1000, "system", "system"},
            {2000, "system", "shell"},
            // A vendor range: no name without the one of ps
            {2950, "system", ""},
            {1066, "system", "statsd"},
            {1040, "system", "mediaex"},
            {10123, "package", "com.exemple.notes"},
            // User 10 holds the same app id
            {1010123, "package", "com.exemple.notes"},
            {10999, "unknown", ""},
            {99005, "unknown", ""},
        };
        for (Object[] c : cases) {
            String[] o = PortsMath.owner((Integer) c[0], p, null);
            assertEquals(String.valueOf(c[0]), c[1], o[0]);
            assertEquals(String.valueOf(c[0]), c[2], o[1]);
        }
        assertEquals("unknown", PortsMath.owner(10123, null, null)[0]);
        assertEquals("removed", PortsMath.owner(PortsMath.UID_REMOVED, p, null)[0]);
        assertEquals("tethering", PortsMath.owner(PortsMath.UID_TETHERING, p, null)[0]);
        assertEquals("unknown", PortsMath.owner(-1, p, null)[0]);
    }

    @Test
    public void ps_columns_kernel_threads_and_no_header() {
        List<PortsMath.Proc> procs = PortsMath.parsePs(fx("ps.txt"));
        assertEquals(14, procs.size());
        PortsMath.Proc init = procs.get(0);
        assertEquals(0, init.uid);
        assertEquals(1, init.pid);
        assertEquals("root", init.user);
        assertEquals("init", init.name);
        assertFalse(init.kernel());
        int kernel = 0;
        for (PortsMath.Proc p : procs) if (p.name.startsWith("[")) {
            assertTrue(p.kernel());
            kernel++;
        }
        assertEquals(2, kernel);
        // The name, last column, keeps its blank
        assertEquals("exemple worker", procs.get(10).name);
        assertNull(PortsMath.parsePs(fx("ps_refuse.txt")));
        assertNull(PortsMath.parsePs(""));
    }

    @Test
    public void uid_names_from_ps() {
        Map<Integer, String> names = PortsMath.uidNames(PortsMath.parsePs(fx("ps.txt")));
        Map<Integer, String> expected = new HashMap<>();
        expected.put(0, "root");
        expected.put(1000, "system");
        expected.put(1020, "mdnsr");
        expected.put(2000, "shell");
        expected.put(2950, "vendor_exemple");
        assertEquals(expected, names);
        assertTrue(PortsMath.uidNames(null).isEmpty());
        Map<Integer, List<String>> p = paquets();
        // The name ps gives wins over the table and names the uids it lacks, user 10 included
        assertEquals("vendor_exemple", PortsMath.owner(2950, p, names)[1]);
        assertEquals("vendor_exemple", PortsMath.owner(1002950, p, names)[1]);
        Map<Integer, String> other = new HashMap<>();
        other.put(1066, "autre");
        assertEquals("autre", PortsMath.owner(1066, p, other)[1]);
        assertEquals("", PortsMath.owner(5050, p, names)[1]);
        assertEquals("system", PortsMath.owner(5050, p, names)[0]);
        assertEquals("com.exemple.notes", PortsMath.owner(10123, p, names)[1]);
    }

    @Test
    public void system_uids_follow_the_aosp_names() {
        assertEquals("mediadrm", PortsMath.SYSTEM_UIDS.get(1031));
        assertEquals("mediacodec", PortsMath.SYSTEM_UIDS.get(1046));
        assertEquals("network_stack", PortsMath.SYSTEM_UIDS.get(1073));
        assertEquals("inet", PortsMath.SYSTEM_UIDS.get(3003));
        assertEquals("nobody", PortsMath.SYSTEM_UIDS.get(9999));
        for (int uid : PortsMath.SYSTEM_UIDS.keySet()) assertTrue(String.valueOf(uid), uid < PortsMath.FIRST_APP_ID);
        assertEquals(116, PortsMath.SYSTEM_UIDS.size());
    }

    // ── Exposure, interfaces, remote hosts (LExposition, LesInterfaces) ──────

    @Test
    public void exposure_of_addresses() {
        String[][] cases = {
            {"*", "all"}, {"0.0.0.0", "all"}, {"::", "all"}, {"::ffff:0.0.0.0", "all"},
            {"127.0.0.1", "loopback"}, {"127.0.0.53", "loopback"}, {"::1", "loopback"},
            {"::ffff:127.0.0.1", "loopback"}, {"192.0.2.10", "address"}, {"2001:db8::10", "address"},
            {"fe80::1", "link-local"}, {"169.254.3.1", "link-local"}, {"::ffff:169.254.3.1", "link-local"},
            {"illisible", "address"},
            // A unique local address and a deprecated site-local one are precise addresses
            {"fd00:db8::5", "address"}, {"fec0::5", "address"},
        };
        for (String[] c : cases) assertEquals(c[0], c[1], PortsMath.exposure(c[0]));
    }

    private static PortsMath.Links sharedLinks() {
        return PortsMath.links(Arrays.asList(
            new PortsMath.IfAddr("wlan0", "192.0.2.10", 24),
            new PortsMath.IfAddr("wlan0", "fe80::10", 64),
            new PortsMath.IfAddr("rmnet_data0", "fe80::db8", 64),
            new PortsMath.IfAddr("tun0", "fe80::db9", 64),
            new PortsMath.IfAddr("rndis0", "169.254.3.1", 16),
            new PortsMath.IfAddr("p2p-wlan0-0", "fe80::5", 64),
            new PortsMath.IfAddr("aware_data0", "fe80::6", 64)));
    }

    @Test
    public void link_local_exposed_on_a_shared_link_only() {
        PortsMath.Links links = sharedLinks();
        Object[][] cases = {
            {"fe80::10", "wifi", true},
            {"FE80::DB8", "mobile", false},
            {"fe80::db9", "vpn", false},
            {"169.254.3.1", "tethering", true},
            {"::ffff:169.254.3.1", "tethering", true},
            // Wi-Fi Direct and Wi-Fi Aware share their link
            {"fe80::5", "wifi", true},
            {"fe80::6", "wifi", true},
            // No interface carries it: the exposure is unknown, never local
            {"fe80::dba", null, null},
            {"192.0.2.10", "wifi", true},
            {"0.0.0.0", null, true},
            {"127.0.0.1", null, false},
        };
        for (Object[] c : cases) {
            String address = (String) c[0];
            Set<String> kinds = links.addressKinds.get(PortsMath.normal(address));
            assertEquals(address, c[1], kinds == null ? null : String.join(",", kinds));
            assertEquals(address, c[2], PortsMath.exposed(udp(address, 4000, PortsMath.UNCONN), links));
        }
        // A connection is never exposed
        assertEquals(Boolean.FALSE, PortsMath.exposed(udp("fe80::10", 4000, PortsMath.ESTABLISHED), links));
        // The order and the summary follow the interfaces received
        PortsMath.Sock mobile = udp("fe80::db8", 4001, PortsMath.UNCONN);
        PortsMath.Sock wifi = udp("fe80::10", 4002, PortsMath.UNCONN);
        List<PortsMath.Sock> sorted = new ArrayList<>(Arrays.asList(mobile, wifi));
        sorted.sort(PortsMath.order(links));
        assertEquals(Arrays.asList(wifi, mobile), sorted);
        PortsMath.AppSummary row = PortsMath.byApp(Arrays.asList(mobile, wifi), new HashMap<>(), null,
            Collections.emptyList(), links).get(0);
        assertEquals(2, row.listening);
        assertEquals(1, row.exposed);
        assertEquals(0, row.unknown);
        PortsMath.AppSummary unread = PortsMath.byApp(Arrays.asList(mobile, wifi), new HashMap<>(), null,
            Collections.emptyList(), null).get(0);
        assertEquals(0, unread.exposed);
        assertEquals(2, unread.unknown);
    }

    @Test
    public void link_local_exposure_unknown_when_the_interfaces_are_unread_or_unknown() {
        PortsMath.Sock wifi = udp("fe80::10", 4000, PortsMath.UNCONN);
        // Enumeration failed, no links at all, or an empty list: never local
        assertFalse(PortsMath.Links.UNREAD.read);
        assertNull(PortsMath.exposed(wifi, PortsMath.Links.UNREAD));
        assertNull(PortsMath.exposed(wifi, null));
        assertNull(PortsMath.exposed(wifi, PortsMath.links(Collections.emptyList())));
        // An interface whose kind is neither shared nor point to point
        PortsMath.Links other = PortsMath.links(Collections.singletonList(new PortsMath.IfAddr("ifb0", "fe80::10", 64)));
        assertNull(PortsMath.exposed(wifi, other));
        // A link-local address a VPN and the Wi-Fi both carry is exposed; mobile data and a VPN only is local
        PortsMath.Links both = PortsMath.links(Arrays.asList(
            new PortsMath.IfAddr("tun0", "fe80::10", 64), new PortsMath.IfAddr("wlan0", "fe80::10", 64)));
        assertEquals(Boolean.TRUE, PortsMath.exposed(wifi, both));
        PortsMath.Links carrier = PortsMath.links(Arrays.asList(
            new PortsMath.IfAddr("tun0", "fe80::10", 64), new PortsMath.IfAddr("rmnet_data0", "fe80::10", 64)));
        assertEquals(Boolean.FALSE, PortsMath.exposed(wifi, carrier));
        PortsMath.Links mixed = PortsMath.links(Arrays.asList(
            new PortsMath.IfAddr("tun0", "fe80::10", 64), new PortsMath.IfAddr("ifb0", "fe80::10", 64)));
        assertNull(PortsMath.exposed(wifi, mixed));
        // Every other address keeps its exposure without the interfaces
        assertEquals(Boolean.TRUE, PortsMath.exposed(udp("0.0.0.0", 4001, PortsMath.UNCONN), PortsMath.Links.UNREAD));
        assertEquals(Boolean.FALSE, PortsMath.exposed(udp("127.0.0.1", 4002, PortsMath.UNCONN), PortsMath.Links.UNREAD));

        // Sorted after the exposed sockets, before the local ones; to fix by the rule of an exposed port
        PortsMath.Reading r = new PortsMath.Reading();
        r.source = "ss";
        r.sockets = new ArrayList<>(Arrays.asList(
            tcpListen("127.0.0.1", 8080, 10123), tcpListen("fe80::10", 21, 10123), tcpListen("fe80::10", 8081, 10123),
            tcpListen("0.0.0.0", 5555, 2000)));
        PortsMath.View v = PortsMath.view(r, PortsMath.Links.UNREAD, true);
        List<Integer> order = new ArrayList<>();
        for (PortsMath.SockView sv : v.sockets) order.add(sv.sock.port);
        assertEquals(Arrays.asList(5555, 21, 8081, 8080), order);
        assertNull(at(v, 21).exposed);
        assertEquals("ftp", at(v, 21).rule);
        assertNull(at(v, 8081).exposed);
        assertEquals(ScanMath.phoneRule(8081, true), at(v, 8081).rule);
        assertEquals(Boolean.FALSE, at(v, 8080).exposed);
    }

    @Test
    public void page_json_writes_an_unknown_exposure_as_null() throws JSONException {
        PortsMath.Reading r = new PortsMath.Reading();
        r.source = "ss";
        r.sockets = new ArrayList<>(Collections.singletonList(tcpListen("fe80::10", 8081, 10123)));
        PortsMath.View v = PortsMath.view(r, PortsMath.Links.UNREAD, true);
        JSONObject page = PortsMath.pageJson(r, v, pkg -> null, 1L);
        assertTrue(page.getJSONArray("sockets").getJSONObject(0).isNull("exposed"));
        JSONObject app = page.getJSONArray("apps").getJSONObject(0);
        assertEquals(0, app.getInt("exposed"));
        assertEquals(1, app.getInt("unknown"));
    }

    @Test
    public void order_exposed_first_then_by_port() {
        List<PortsMath.Sock> s = PortsMath.keep(PortsMath.parseSs(fx("ss.txt")));
        s.sort(PortsMath.order(null));
        assertEquals(Arrays.asList(5353, 5555, 7070, 8080, 9000, 41000), ports(s));
        for (PortsMath.Sock x : s) assertFalse("TIME_WAIT".equals(x.state));
    }

    @Test
    public void interface_kind_by_name() {
        String[][] cases = {
            {"wlan0", "wifi"}, {"swlan0", "tethering"}, {"ap0", "tethering"}, {"rndis0", "tethering"},
            {"rmnet_data7", "mobile"}, {"ccmni0", "mobile"}, {"v4-rmnet_data0", "mobile"}, {"tun0", "vpn"},
            {"eth0", "ethernet"}, {"p2p0", "wifi"}, {"p2p-wlan0-0", "wifi"}, {"aware_data0", "wifi"},
            {"nan0", "wifi"}, {"ifb0", "other"},
        };
        for (String[] c : cases) assertEquals(c[0], c[1], PortsMath.interfaceKind(c[0]));
    }

    /** The interfaces of the Python IP fixture, lo and dummy0 included. */
    private static PortsMath.Links ipLinks() {
        return PortsMath.links(Arrays.asList(
            new PortsMath.IfAddr("lo", "127.0.0.1", 8),
            new PortsMath.IfAddr("lo", "::1", 128),
            new PortsMath.IfAddr("dummy0", "fe80::d", 64),
            new PortsMath.IfAddr("rmnet_data0", "198.51.100.66", 30),
            new PortsMath.IfAddr("wlan0", "192.0.2.10", 24),
            new PortsMath.IfAddr("wlan0", "2001:db8:1::10", 64),
            new PortsMath.IfAddr("wlan0", "fe80::10%wlan0", 64),
            new PortsMath.IfAddr("tun0", "198.51.100.200", 32)));
    }

    @Test
    public void links_skip_lo_and_dummy() {
        PortsMath.Links links = ipLinks();
        assertNull(links.addressKinds.get("127.0.0.1"));
        assertNull(links.addressKinds.get("::1"));
        assertNull(links.addressKinds.get("fe80::d"));
        assertEquals(Collections.singleton("wifi"), links.addressKinds.get("fe80::10"));
        assertTrue(links.read);
        assertFalse(links.cidrs.contains("127.0.0.0/8"));
        assertTrue(links.cidrs.contains("192.0.2.0/24"));
        assertTrue(links.cidrs.contains("2001:db8:1::/64"));
        assertTrue(links.cidrs.contains("198.51.100.64/30"));
        assertTrue(links.cidrs.contains("198.51.100.200/32"));
        assertTrue(PortsMath.links(Collections.emptyList()).cidrs.isEmpty());
    }

    @Test
    public void remote_hosts_classified() {
        List<String> cidrs = ipLinks().cidrs;
        String[][] cases = {
            {"127.0.0.1", "loopback"}, {"::1", "loopback"}, {"::ffff:127.0.0.1", "loopback"},
            {"192.0.2.1", "local"}, {"::ffff:192.0.2.1", "local"}, {"2001:db8:1::99", "local"},
            {"fe80::99", "local"}, {"ff02::fb", "local"}, {"198.51.100.7", "internet"},
            {"2001:db8:2::7", "internet"}, {"*", null},
        };
        for (String[] c : cases) assertEquals(c[0], c[1], PortsMath.remoteKind(c[0], cidrs));
        // Without the networks of the interfaces, only a private range is local
        assertEquals("internet", PortsMath.remoteKind("192.0.2.1", Collections.emptyList()));
        assertEquals("local", PortsMath.remoteKind("fe80::99", null));
        assertEquals("local", PortsMath.remoteKind("fd00:db8::5", null));
        assertEquals("internet", PortsMath.remoteKind("fec0::5", null));
    }

    // ── Summary by app (LeResumeParAppli) ────────────────────────────────────

    @Test
    public void by_app_one_row_per_owner_most_exposed_first() {
        List<PortsMath.Sock> s = PortsMath.keep(PortsMath.parseSs(fx("ss.txt")));
        // A second connection of the same app to the same host, written in IPv4: one remote host; another to another host
        s.add(new PortsMath.Sock("tcp", "192.0.2.10", "41010", "ESTABLISHED", "198.51.100.7:443", 443, 1010123, ""));
        s.add(new PortsMath.Sock("tcp", "192.0.2.10", "41011", "ESTABLISHED", "[2001:db8::5]:443", 443, 10123, ""));
        List<PortsMath.AppSummary> rows = PortsMath.byApp(s, paquets(), null, Collections.emptyList(), null);
        List<String> got = new ArrayList<>();
        for (PortsMath.AppSummary r : rows) {
            got.add(r.kind + "|" + r.name + "|" + r.uids + "|" + r.listening + "|" + r.exposed + "|"
                + r.established + "|" + r.remotes.size());
        }
        assertEquals(Arrays.asList(
            "package|org.exemple.cartes|[10077]|1|1|0|0",
            "system|root|[0]|1|1|0|0",
            "system|shell|[2000]|1|1|0|0",
            "package|com.exemple.notes|[10123, 1010123]|1|0|3|2",
            "package|com.exemple.partage, com.exemple.partage.extension|[10200]|1|0|0|0"), got);
        assertEquals(new HashSet<>(Arrays.asList("198.51.100.7", "2001:db8::5")), rows.get(3).remotes);
        assertEquals(2, rows.get(3).internet);
        assertEquals(Collections.singletonList("udp/5353"), rows.get(0).ports);
        assertEquals(Collections.singletonList("tcp/8080"), rows.get(3).ports);
    }

    @Test
    public void by_app_unknown_uids_stay_apart() {
        List<PortsMath.Sock> s = Arrays.asList(
            tcpListen("0.0.0.0", 7001, 10998), tcpListen("0.0.0.0", 7002, 10999), tcpListen("0.0.0.0", 7003, null));
        List<PortsMath.AppSummary> rows = PortsMath.byApp(s, new HashMap<>(), null, Collections.emptyList(), null);
        assertEquals(Arrays.asList(Collections.<Integer>emptyList(), Collections.singletonList(10998),
            Collections.singletonList(10999)), Arrays.asList(rows.get(0).uids, rows.get(1).uids, rows.get(2).uids));
        for (PortsMath.AppSummary r : rows) assertEquals("unknown", r.kind);
    }

    @Test
    public void by_app_unnamed_sockets_counted_by_owner() {
        List<PortsMath.Sock> kept = PortsMath.keep(PortsMath.parseSs(fx("ss.txt")));
        List<PortsMath.Sock> unnamed = PortsMath.parseNetstat("Proto\n" + fx("inconnus.txt"));
        Map<Integer, List<String>> p = paquets();
        for (PortsMath.AppSummary r : PortsMath.byApp(kept, p, null, Collections.emptyList(), null)) {
            assertEquals(0, r.unnamed);
        }
        List<PortsMath.AppSummary> rows = PortsMath.byApp(kept, p, null, unnamed, null);
        // 1001 holds only sockets of an unnamed state: its row comes last, no other counter takes them
        PortsMath.AppSummary last = rows.get(rows.size() - 1);
        assertEquals("system", last.kind);
        assertEquals(Collections.singletonList(1001), last.uids);
        assertEquals(0, last.listening);
        assertEquals(0, last.exposed);
        assertEquals(0, last.established);
        assertEquals(6, last.unnamed);
        PortsMath.AppSummary notes = null;
        for (PortsMath.AppSummary r : rows) if (r.name.equals("com.exemple.notes")) notes = r;
        assertNotNull(notes);
        assertEquals(1, notes.listening);
        assertEquals(1, notes.established);
        assertEquals(1, notes.unnamed);
    }

    // ── The reading (LaLecture) ──────────────────────────────────────────────

    @Test
    public void read_ss_first() {
        FakeShell sh = ssShell();
        PortsMath.Reading r = PortsMath.read(sh, true);
        assertEquals(Arrays.asList(SS, CMD, PS), sh.commands());
        assertEquals("ss", r.source);
        assertEquals(6, r.sockets.size());
        assertEquals(Collections.singletonList("com.exemple.notes"), r.packages.get(10123));
        assertEquals(14, r.processes.size());
        assertFalse(r.truncated);
    }

    @Test
    public void read_netstat_then_proc_as_fallbacks() {
        FakeShell sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 1, "", fx("netlink_refuse.txt"))
            .on(PortsMath.NETSTAT_ARGS, 0, fx("netstat.txt"))
            .on(PortsMath.PACKAGES_ARGS[0], 0, fx("paquets.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        assertEquals("netstat", PortsMath.read(sh, true).source);
        sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 127, "", fx("ss_absent.txt"))
            .on(PortsMath.NETSTAT_ARGS, 127, "", "netstat: not found\n")
            // The last cat fails on udp6: the loop answers 1
            .on(PortsMath.PROC_ARGS, 1, fx("proc.txt"))
            .on(PortsMath.PACKAGES_ARGS[0], 0, fx("paquets.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        PortsMath.Reading r = PortsMath.read(sh, true);
        assertEquals(Arrays.asList(SS, NETSTAT, PROC, CMD, PS), sh.commands());
        assertEquals("proc", r.source);
        assertEquals(6, r.sockets.size());
    }

    @Test
    public void read_ss_without_netlink_falls_back_to_netstat() {
        // ss answers 0 without netlink: a partial list, no uid, raw bytes in the state column
        FakeShell sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 0, fx("ss_netlink_partial.txt"))
            .on(PortsMath.NETSTAT_ARGS, 0, fx("netstat.txt"))
            .on(PortsMath.PACKAGES_ARGS[0], 0, fx("paquets.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        PortsMath.Reading r = PortsMath.read(sh, true);
        assertEquals(Arrays.asList(SS, NETSTAT, CMD, PS), sh.commands());
        assertEquals("netstat", r.source);
        for (PortsMath.Sock s : r.sockets) assertNotNull(s.uid);
    }

    @Test
    public void read_unnamed_states_are_kept_apart() {
        FakeShell sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 127, "", fx("ss_absent.txt"))
            .on(PortsMath.NETSTAT_ARGS, 0, fx("netstat.txt") + fx("inconnus.txt"))
            .on(PortsMath.PACKAGES_ARGS[0], 0, fx("paquets.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        PortsMath.Reading r = PortsMath.read(sh, true);
        assertEquals(7, r.unnamed.size());
        for (PortsMath.Sock s : r.unnamed) assertEquals("UNKNOWN", s.state);
        assertEquals(Arrays.asList(42000, 50001, 50001, 50002, 50003, 50004, 50007), ports(r.unnamed));
        assertFalse(ports(r.sockets).contains(50001));
        assertTrue(PortsMath.read(ssShell(), true).unnamed.isEmpty());
    }

    @Test
    public void read_an_empty_ss_list_falls_back() {
        FakeShell sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 0, fx("ss_header.txt"))
            .on(PortsMath.NETSTAT_ARGS, 0, fx("netstat_header.txt"))
            .on(PortsMath.PROC_ARGS, 0, fx("proc_empty.txt"))
            .on(PortsMath.PACKAGES_ARGS[0], 0, fx("paquets.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        PortsMath.Reading r = PortsMath.read(sh, true);
        assertEquals("proc", r.source);
        assertTrue(r.sockets.isEmpty());
    }

    @Test
    public void read_pm_when_cmd_lists_nothing() {
        FakeShell sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 0, fx("ss.txt"))
            .on(PortsMath.PACKAGES_ARGS[0], 0, "Error: unknown option -U\n")
            .on(PortsMath.PACKAGES_ARGS[1], 0, fx("paquets.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        PortsMath.Reading r = PortsMath.read(sh, true);
        assertEquals(Arrays.asList(SS, CMD, PM, PS), sh.commands());
        assertTrue(r.packages.containsKey(10077));
        sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 0, fx("ss.txt"))
            .on(PortsMath.PACKAGES_ARGS[0], 255, "", "cmd: Can't find service: package\n")
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        r = PortsMath.read(sh, true);
        assertEquals(Arrays.asList(SS, CMD, PM, PS), sh.commands());
        assertNull(r.packages);
    }

    @Test
    public void read_refused_proc_is_no_source() {
        FakeShell sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 0, "", fx("netlink_refuse.txt"))
            .on(PortsMath.NETSTAT_ARGS, 1, "", "netstat: /proc/net/tcp: Permission denied\n")
            .on(PortsMath.PROC_ARGS, 1, fx("proc_refuse.txt"));
        PortsMath.Reading r = PortsMath.read(sh, true);
        assertEquals(Arrays.asList(SS, NETSTAT, PROC), sh.commands());
        assertNull(r.source);
        assertNull(r.processes);
        assertFalse(r.error, r.error.contains("##"));
        assertTrue(r.error, r.error.startsWith("cat: /proc/net/tcp: Permission denied"));
        // The same refusal with stderr after stdout, as ShellRun joins them
        sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 127, "", fx("ss_absent.txt"))
            .on(PortsMath.PROC_ARGS, 1, "## tcp\n## tcp6\n## udp\n## udp6\n",
                "cat: /proc/net/tcp: Permission denied\ncat: /proc/net/udp: Permission denied\n");
        assertNull(PortsMath.read(sh, true).source);
    }

    @Test
    public void read_proc_with_a_refused_file_is_incomplete() {
        String refused = fx("proc.txt").replaceAll("(?s)## tcp6\n.*?(?=## udp\n)", "## tcp6\ncat: /proc/net/tcp6: Permission denied\n");
        FakeShell sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 127, "", fx("ss_absent.txt"))
            .on(PortsMath.PROC_ARGS, 1, refused)
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        PortsMath.Reading r = PortsMath.read(sh, false);
        assertEquals("proc", r.source);
        assertTrue(r.incomplete);
        sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 127, "", fx("ss_absent.txt"))
            .on(PortsMath.PROC_ARGS, 1, fx("proc.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        assertFalse(PortsMath.read(sh, false).incomplete);
        assertFalse(PortsMath.read(ssShell(), true).incomplete);
    }

    @Test
    public void read_unauthorized_reads_nothing() {
        FakeShell sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 1, "", fx("non_autorise.txt"))
            .on(PortsMath.NETSTAT_ARGS, 1, "", fx("non_autorise.txt"))
            .on(PortsMath.PROC_ARGS, 1, "", fx("non_autorise.txt"));
        PortsMath.Reading r = PortsMath.read(sh, true);
        assertEquals(Arrays.asList(SS, NETSTAT, PROC), sh.commands());
        assertNull(r.source);
        assertNull(r.packages);
        assertNull(r.processes);
        assertTrue(r.error, r.error.startsWith("error: device unauthorized."));
    }

    @Test
    public void read_without_packages_lists_none() {
        FakeShell sh = ssShell();
        PortsMath.Reading r = PortsMath.read(sh, false);
        assertEquals(Arrays.asList(SS, PS), sh.commands());
        assertNull(r.packages);
        assertEquals("ss", r.source);
    }

    @Test
    public void read_passes_stderr_to_ss_only() {
        FakeShell sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 127, "", fx("ss_absent.txt"))
            .on(PortsMath.NETSTAT_ARGS, 127, "", "netstat: not found\n")
            .on(PortsMath.PROC_ARGS, 1, fx("proc.txt"))
            .on(PortsMath.PACKAGES_ARGS[0], 255, "", "cmd: Can't find service: package\n")
            .on(PortsMath.PACKAGES_ARGS[1], 0, fx("paquets.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        PortsMath.read(sh, true);
        assertEquals(Arrays.asList(SS, NETSTAT, PROC, CMD, PM, PS), sh.commands());
        List<Boolean> stderr = new ArrayList<>();
        for (FakeShell.Call c : sh.calls) {
            stderr.add(c.withStderr);
            assertEquals(ShellProtocol.TIMEOUT_MS, c.timeoutMs);
        }
        // The sources read their errors, as TODO's adb calls do; the lists read stdout only
        assertEquals(Arrays.asList(true, true, true, false, false, false), stderr);
    }

    @Test
    public void read_keeps_the_truncation_of_its_source() {
        FakeShell sh = ssShell().truncated(PortsMath.SS_ARGS);
        assertTrue(PortsMath.read(sh, true).truncated);
    }

    @Test
    public void json_round_trip() throws JSONException {
        PortsMath.Reading r = PortsMath.read(ssShell().truncated(PortsMath.SS_ARGS), true);
        PortsMath.Reading back = PortsMath.fromJson(new JSONObject(PortsMath.toJson(r).toString()));
        assertEquals(r.source, back.source);
        assertEquals(r.error, back.error);
        assertTrue(back.truncated);
        assertEquals(r.sockets.size(), back.sockets.size());
        for (int i = 0; i < r.sockets.size(); i++) {
            PortsMath.Sock a = r.sockets.get(i);
            PortsMath.Sock b = back.sockets.get(i);
            assertEquals(Arrays.asList(a.proto, a.address, a.portText, a.state, a.remote, a.program),
                Arrays.asList(b.proto, b.address, b.portText, b.state, b.remote, b.program));
            assertEquals(a.port, b.port);
            assertEquals(a.remotePort, b.remotePort);
            assertEquals(a.uid, b.uid);
        }
        assertEquals(r.packages, back.packages);
        // Only the system processes of the uids holding a socket: root and shell, never the notes app
        assertEquals(5, back.processes.size());
        HashSet<Integer> uids = new HashSet<>();
        for (PortsMath.Proc p : back.processes) {
            uids.add(p.uid);
            assertTrue(p.name, p.uid < PortsMath.FIRST_APP_ID);
        }
        assertEquals(new HashSet<>(Arrays.asList(0, 2000)), uids);
        assertFalse(PortsMath.toJson(r).toString().contains("com.exemple.notes:sync"));
        // uidNames reads the same names from the reduced list for every uid that holds a socket
        for (int uid : uids) assertEquals(PortsMath.uidNames(r.processes).get(uid), PortsMath.uidNames(back.processes).get(uid));
        assertFalse(back.incomplete);
        r.incomplete = true;
        assertTrue(PortsMath.fromJson(PortsMath.toJson(r)).incomplete);

        PortsMath.Reading none = PortsMath.read(new FakeShell(), true);
        PortsMath.Reading noneBack = PortsMath.fromJson(PortsMath.toJson(none));
        assertNull(noneBack.source);
        assertNull(noneBack.packages);
        assertNull(noneBack.processes);
        assertFalse(PortsMath.toJson(none).has("error"));
    }

    // ── What the page shows ──────────────────────────────────────────────────

    /** The netstat reading, the uid 10123 app listening on 8080 under its process name. */
    private static PortsMath.Reading notesListening(boolean withPackages) {
        String netstat = fx("netstat.txt").replace(
            "LISTEN      10123      40003       -", "LISTEN      10123      40003       4100/com.exemple.notes");
        FakeShell sh = new FakeShell()
            .on(PortsMath.SS_ARGS, 127, "", fx("ss_absent.txt"))
            .on(PortsMath.NETSTAT_ARGS, 0, netstat)
            .on(PortsMath.PACKAGES_ARGS[0], 0, fx("paquets.txt"))
            .on(PortsMath.PROCESS_ARGS, 0, fx("ps.txt"));
        return PortsMath.read(sh, withPackages);
    }

    private static PortsMath.SockView at(PortsMath.View v, int port) {
        for (PortsMath.SockView s : v.sockets) if (s.sock.port == port) return s;
        throw new AssertionError("no socket on " + port);
    }

    @Test
    public void view_without_names_blanks_app_programs() {
        PortsMath.Reading r = notesListening(true);
        PortsMath.View off = PortsMath.view(r, null, false);
        assertEquals("option_off", off.names);
        assertEquals("", at(off, 8080).sock.program);
        assertEquals("unknown", at(off, 8080).owner);
        assertEquals("", at(off, 8080).name);
        for (PortsMath.AppSummary a : off.apps) assertFalse(a.kind.equals("package"));
        PortsMath.View on = PortsMath.view(r, null, true);
        assertEquals("read", on.names);
        assertEquals("package", at(on, 8080).owner);
        assertEquals("com.exemple.notes", at(on, 8080).name);
        assertEquals("com.exemple.notes", at(on, 8080).sock.program);
        PortsMath.View unread = PortsMath.view(notesListening(false), null, true);
        assertEquals("unread", unread.names);
        assertEquals("unknown", at(unread, 8080).owner);
        // A system socket keeps its process name with the option off
        PortsMath.View root = PortsMath.view(PortsMath.read(ssShell(), false), null, false);
        assertEquals("faux_daemon", at(root, 7070).sock.program);
        assertEquals("root", at(root, 7070).name);
    }

    @Test
    public void view_lists_listening_sockets_in_order() {
        PortsMath.View v = PortsMath.view(PortsMath.read(ssShell(), true), null, true);
        List<Integer> got = new ArrayList<>();
        for (PortsMath.SockView s : v.sockets) {
            assertTrue(s.sock.listening());
            got.add(s.sock.port);
        }
        assertEquals(Arrays.asList(5353, 5555, 7070, 8080, 9000), got);
        assertEquals("all", at(v, 5555).exposure);
        assertEquals("loopback", at(v, 8080).exposure);
        assertEquals(Boolean.TRUE, at(v, 5555).exposed);
        assertEquals(Boolean.FALSE, at(v, 8080).exposed);
        assertEquals(0, v.unnamed);
        assertEquals(5, v.apps.size());
    }

    @Test
    public void view_rules_tcp_only() {
        PortsMath.Reading r = new PortsMath.Reading();
        r.source = "ss";
        r.sockets = new ArrayList<>(Arrays.asList(
            tcpListen("0.0.0.0", 5555, 2000),
            new PortsMath.Sock("udp", "0.0.0.0", "5353", PortsMath.UNCONN, "0.0.0.0:*", 0, 10077, "")));
        PortsMath.View v = PortsMath.view(r, null, true);
        assertEquals("adb", at(v, 5555).rule);
        assertEquals(ScanMath.service(5555), at(v, 5555).service);
        assertNull(at(v, 5353).rule);
        assertNull(at(v, 5353).service);
    }

    @Test
    public void page_json_labels_single_packages_only() throws JSONException {
        PortsMath.Reading r = PortsMath.read(ssShell(), true);
        PortsMath.View v = PortsMath.view(r, null, true);
        List<String> asked = new ArrayList<>();
        JSONObject page = PortsMath.pageJson(r, v, pkg -> {
            asked.add(pkg);
            return pkg.equals("com.exemple.notes") ? "Notes" : null;
        }, 1234L);
        assertEquals("ss", page.getString("source"));
        assertTrue(page.isNull("error"));
        assertEquals("read", page.getString("names"));
        assertEquals(1234L, page.getLong("readAt"));
        assertFalse(page.getBoolean("truncated"));
        assertEquals(0, page.getInt("unnamed"));
        for (String pkg : asked) assertFalse(pkg, pkg.contains(", "));
        JSONArray sockets = page.getJSONArray("sockets");
        JSONObject first = sockets.getJSONObject(0);
        assertEquals(5353, first.getInt("port"));
        assertEquals("org.exemple.cartes", first.getString("name"));
        assertEquals("package", first.getString("owner"));
        assertTrue(first.isNull("label"));
        assertTrue(first.isNull("rule"));
        JSONObject adb = sockets.getJSONObject(1);
        assertEquals("adb", adb.getString("rule"));
        assertEquals("system", adb.getString("owner"));
        assertEquals(2000, adb.getInt("uid"));
        JSONObject shared = sockets.getJSONObject(4);
        assertEquals("com.exemple.partage, com.exemple.partage.extension", shared.getString("name"));
        assertTrue(shared.isNull("label"));
        JSONObject notes = page.getJSONArray("apps").getJSONObject(3);
        assertEquals("Notes", notes.getString("label"));
        assertEquals(1, notes.getInt("established"));
        assertEquals(1, notes.getInt("remotes"));
        assertEquals(1, notes.getInt("internet"));

        PortsMath.Reading none = PortsMath.read(new FakeShell().on(PortsMath.SS_ARGS, 1, "", "refus\n"), true);
        JSONObject failed = PortsMath.pageJson(none, PortsMath.view(none, null, true), pkg -> null, 1L);
        assertTrue(failed.isNull("source"));
        assertEquals("refus", failed.getString("error"));
    }
}
