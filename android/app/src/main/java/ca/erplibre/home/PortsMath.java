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
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.function.Function;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The open ports of the phone and the app that holds each, read by the
 * shell service: the Java port of ERPLibre's {@code
 * script/todo/mobile_app_ports.py} (TODO › Mobile [19]), whose fixtures
 * its JUnit tests share. Pure Java, no I/O: {@link #read} runs its fixed
 * commands through a {@link ShellRunner}.
 *
 * <p>Three sources, in this order, the first that gives a list serving:
 * {@code ss -tuanpe} (iproute2: short states, an IPv6 address in brackets,
 * {@code uid:N} printed only when the uid is not 0, so that a line with
 * {@code ino:} and no {@code uid:} belongs to root; ss reads the sockets
 * through netlink, which a shell may be refused); {@code netstat -tuanWep}
 * (toybox: a blank state for an unconnected UDP socket, the uid as a
 * number); {@code /proc/net/{tcp,tcp6,udp,udp6}}, each file after a line
 * {@code ## <name>}, the address in hexadecimal with each 32-bit word in
 * the little-endian order of the phone's processor, the state in
 * hexadecimal, the uid in the eighth column. Only listening sockets (TCP
 * LISTEN, UDP bound and unconnected, named UNCONN as ss does) and
 * established connections are kept; a state the phone does not name goes
 * to {@code unnamed}.
 *
 * <p>The uid leads to the package through {@code cmd package list packages
 * -U} (else {@code pm}): an Android uid is {@code user × 100000 + appId},
 * an app id under 10000 is a system uid, 10000 to 19999 an app. The
 * exposure of a listening socket comes from its local address; a
 * link-local address is reachable only from the link of the interface
 * that carries it, so it counts as exposed on a link shared with other
 * devices (Wi-Fi, tethering, Ethernet), as local on mobile data or a VPN,
 * and as unknown on any other link or when the interfaces are unread. The
 * interfaces come from the app process ({@link NetworkLinks}), not from
 * the shell.
 *
 * <p>/proc/net differs from TODO [19] on purpose: a file counts as read
 * only once its table header ({@code sl  local_address …}) comes, so that
 * the markers the loop echoes itself never make a refused /proc a source
 * without sockets, and a file that is neither read nor absent marks the
 * reading {@code incomplete} ({@link #procComplete}).
 *
 * <p>Addresses are parsed by hand, never through {@link java.net.InetAddress},
 * which would resolve a host name through DNS.
 */
final class PortsMath {

    static final String[] SS_ARGS = {"ss", "-tuanpe"};
    static final String[] NETSTAT_ARGS = {"netstat", "-tuanWep"};
    /** One shell loop: a missing file (IPv6 turned off) does not stop it; its code is the last cat's. */
    static final String[] PROC_ARGS = {
        "/system/bin/sh", "-c", "for f in tcp tcp6 udp udp6; do echo \"## $f\"; cat /proc/net/$f; done",
    };
    static final String[][] PACKAGES_ARGS = {
        {"cmd", "package", "list", "packages", "-U"},
        {"pm", "list", "packages", "-U"},
    };
    /** toybox ps: every process, its uid as a number, the user name getpwuid gives, the name last. */
    static final String[] PROCESS_ARGS = {"ps", "-A", "-o", "UID,PID,USER,NAME"};
    /** The three sources of the sockets, in the order {@link #read} tries them, and their names. */
    private static final String[][] SOURCE_ARGS = {SS_ARGS, NETSTAT_ARGS, PROC_ARGS};
    private static final String[] SOURCE_NAMES = {"ss", "netstat", "proc"};

    /**
     * What ss writes when netlink is refused, before reading /proc itself:
     * fewer sockets than netstat, no owner, raw bytes in the state column.
     */
    static final String NETLINK_DENIED = "Cannot open netlink socket";

    static final String LISTEN = "LISTEN";
    static final String UNCONN = "UNCONN";
    static final String ESTABLISHED = "ESTABLISHED";
    static final String UNKNOWN_STATE = "UNKNOWN";
    private static final Set<String> KEPT_STATES = new HashSet<>(Arrays.asList(LISTEN, UNCONN, ESTABLISHED));

    static final int FIRST_APP_ID = 10_000;
    static final int LAST_APP_ID = 19_999;
    static final int PER_USER_RANGE = 100_000;
    /** The negative uids of NetworkStats: the traffic of uninstalled apps and of tethering. */
    static final int UID_REMOVED = -4;
    static final int UID_TETHERING = -5;

    /** The characters of the last output a reading without source keeps. */
    static final int MAX_MESSAGE_CHARS = 500;

    static final String NAMES_READ = "read";
    static final String NAMES_OPTION_OFF = "option_off";
    static final String NAMES_UNREAD = "unread";

    /**
     * The system uids and their names: the AID_* of android_filesystem_config.h
     * (system/core, libcutils/include/private) of android-15.0.0_r1, outside
     * the *_START/*_END ranges. The name is the one getpwuid gives: the
     * suffix of the #define in lowercase, except mediadrm, mediaex and
     * mediacodec, which fs_config_generator.py keeps without the
     * underscore. The name ps gives on the phone wins ({@link #uidNames}):
     * it also names the uids absent from the table, those of the ranges
     * reserved to the vendor and those of a newer Android.
     */
    static final Map<Integer, String> SYSTEM_UIDS;

    static {
        Object[] pairs = {
            0, "root", 1, "daemon", 2, "bin", 3, "sys",
            1000, "system", 1001, "radio", 1002, "bluetooth", 1003, "graphics", 1004, "input",
            1005, "audio", 1006, "camera", 1007, "log", 1008, "compass", 1009, "mount",
            1010, "wifi", 1011, "adb", 1012, "install", 1013, "media", 1014, "dhcp",
            1015, "sdcard_rw", 1016, "vpn", 1017, "keystore", 1018, "usb", 1019, "drm",
            1020, "mdnsr", 1021, "gps", 1022, "unused1", 1023, "media_rw", 1024, "mtp",
            1025, "unused2", 1026, "drmrpc", 1027, "nfc", 1028, "sdcard_r", 1029, "clat",
            1030, "loop_radio", 1031, "mediadrm", 1032, "package_info", 1033, "sdcard_pics",
            1034, "sdcard_av", 1035, "sdcard_all", 1036, "logd", 1037, "shared_relro",
            1038, "dbus", 1039, "tlsdate", 1040, "mediaex", 1041, "audioserver",
            1042, "metrics_coll", 1043, "metricsd", 1044, "webserv", 1045, "debuggerd",
            1046, "mediacodec", 1047, "cameraserver", 1048, "firewall", 1049, "trunks",
            1050, "nvram", 1051, "dns", 1052, "dns_tether", 1053, "webview_zygote",
            1054, "vehicle_network", 1055, "media_audio", 1056, "media_video", 1057, "media_image",
            1058, "tombstoned", 1059, "media_obb", 1060, "ese", 1061, "ota_update",
            1062, "automotive_evs", 1063, "lowpan", 1064, "hsm", 1065, "reserved_disk",
            1066, "statsd", 1067, "incidentd", 1068, "secure_element", 1069, "lmkd",
            1070, "llkd", 1071, "iorapd", 1072, "gpu_service", 1073, "network_stack",
            1074, "gsid", 1075, "fsverity_cert", 1076, "credstore", 1077, "external_storage",
            1078, "ext_data_rw", 1079, "ext_obb_rw", 1080, "context_hub",
            1081, "virtualizationservice", 1082, "artd", 1083, "uwb", 1084, "thread_network",
            1085, "diced", 1086, "dmesgd", 1087, "jc_weaver", 1088, "jc_strongbox",
            1089, "jc_identitycred", 1090, "sdk_sandbox", 1091, "security_log_writer",
            1092, "prng_seeder", 1093, "uprobestats",
            2000, "shell", 2001, "cache", 2002, "diag",
            3001, "net_bt_admin", 3002, "net_bt", 3003, "inet", 3004, "net_raw", 3005, "net_admin",
            3006, "net_bw_stats", 3007, "net_bw_acct", 3009, "readproc", 3010, "wakelock",
            3011, "uhid", 3012, "readtracefs", 3013, "virtualmachine",
            9997, "everybody", 9998, "misc", 9999, "nobody",
        };
        Map<Integer, String> m = new HashMap<>();
        for (int i = 0; i < pairs.length; i += 2) m.put((Integer) pairs[i], (String) pairs[i + 1]);
        SYSTEM_UIDS = Collections.unmodifiableMap(m);
    }

    /**
     * The codes of include/net/tcp_states.h of the Linux kernel; a code out
     * of this table (an extra bit a vendor kernel sets) stays hexadecimal
     * and counts among the unnamed states.
     */
    private static final Map<Integer, String> TCP_STATES_HEX = new HashMap<>();
    private static final Map<Integer, String> UDP_STATES_HEX = new HashMap<>();
    /** The state names of ss and netstat brought to those of /proc. */
    private static final Map<String, String> STATE_NAMES = new HashMap<>();

    static {
        String[] tcp = {ESTABLISHED, "SYN_SENT", "SYN_RECV", "FIN_WAIT1", "FIN_WAIT2", "TIME_WAIT", "CLOSE",
            "CLOSE_WAIT", "LAST_ACK", LISTEN, "CLOSING", "NEW_SYN_RECV"};
        for (int i = 0; i < tcp.length; i++) TCP_STATES_HEX.put(i + 1, tcp[i]);
        UDP_STATES_HEX.put(0x01, ESTABLISHED);
        UDP_STATES_HEX.put(0x07, UNCONN);
        STATE_NAMES.put("LISTEN", LISTEN);
        STATE_NAMES.put("ESTAB", ESTABLISHED);
        STATE_NAMES.put("ESTABLISHED", ESTABLISHED);
        STATE_NAMES.put("UNCONN", UNCONN);
    }

    /** The interface kinds, in display order. */
    static final List<String> INTERFACE_KINDS =
        Collections.unmodifiableList(Arrays.asList("wifi", "mobile", "vpn", "tethering", "ethernet", "other"));
    /**
     * The kind of an interface from the start of its name, the first rule
     * that fits serving: the access point (swlan, softap, ap) and USB or
     * Bluetooth tethering before the Wi-Fi, whose name they sometimes
     * reuse. Wi-Fi Direct (p2p-wlan0-0, p2p0) and Wi-Fi Aware (aware_data0,
     * nan0) are Wi-Fi: their link is shared with the devices in front.
     */
    private static final String[][] INTERFACE_PREFIXES = {
        {"tethering", "swlan", "softap", "ap", "rndis", "usb", "ncm", "bt-pan"},
        {"wifi", "wlan", "wifi", "mlan", "p2p", "aware_data", "nan"},
        {"mobile", "rmnet", "r_rmnet", "rev_rmnet", "ccmni", "seth", "pdp"},
        {"vpn", "tun", "ppp", "ipsec", "wg"},
        {"ethernet", "eth"},
    };
    /** The kinds whose link is shared with other devices: a link-local address stays reachable by them. */
    private static final Set<String> SHARED_LINK_KINDS = new HashSet<>(Arrays.asList("wifi", "tethering", "ethernet"));
    /**
     * The kinds whose link leads only to the equipment in front (the
     * carrier, the VPN server): a link-local address there is not exposed.
     */
    private static final Set<String> POINT_TO_POINT_KINDS = new HashSet<>(Arrays.asList("mobile", "vpn"));
    /**
     * The private and link-local ranges: a remote address there is on the
     * local network, even outside the networks of the interfaces. Coded as
     * prefixes, not through {@code InetAddress.isSiteLocalAddress}, which
     * tests the deprecated fec0::/10 and misses the unique local fc00::/7.
     */
    private static final String[] LOCAL_NETWORKS = {
        "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "169.254.0.0/16", "fc00::/7", "fe80::/10",
    };

    private static final Pattern PACKAGE_LINE = Pattern.compile("^package:(\\S+)\\s+uid:([\\d,]+)");
    /**
     * The uid and inode of ss's details, each a whitespace-delimited token:
     * matched only outside the {@code users:((…))} section ({@link #ssUsers}),
     * whose process names ss prints unescaped.
     */
    private static final Pattern SS_UID = Pattern.compile("(?<!\\S)uid:(\\d+)(?!\\S)");
    private static final Pattern SS_INO = Pattern.compile("(?<!\\S)ino:\\d+(?!\\S)");
    /** The opening of ss's process section. */
    private static final String SS_USERS = "users:((";
    /** The end of one entry {@code ("name",pid=N,fd=N)} of the process section. */
    private static final Pattern SS_USER_END = Pattern.compile("\",pid=\\d+,fd=\\d+\\)");
    private static final Pattern PROC_SECTION = Pattern.compile("^## (\\w+)$");
    /** What cat writes, on stderr, for a /proc/net file the kernel does not have (IPv6 turned off). */
    private static final Pattern PROC_ABSENT = Pattern.compile("/proc/net/(\\w+): No such file or directory");
    private static final Pattern STATE_WORD = Pattern.compile("[A-Z0-9_]+");
    private static final Pattern DIGITS = Pattern.compile("[0-9]+");
    private static final Pattern HEX = Pattern.compile("[0-9A-Fa-f]*");
    private static final Pattern HEXTET = Pattern.compile("[0-9A-Fa-f]{1,4}");
    private static final Pattern OCTET = Pattern.compile("0|[1-9][0-9]{0,2}");
    /** The only characters of a literal address, with an optional IPv6 zone after {@code %}. */
    private static final Pattern LITERAL = Pattern.compile("[0-9A-Fa-f:.]+(%[^%\\s]+)?");
    private static final List<String> PROC_FILES = Arrays.asList("tcp", "tcp6", "udp", "udp6");
    private static final List<String> PS_HEADER = Arrays.asList("UID", "PID", "USER", "NAME");
    private static final Pattern BLANKS = Pattern.compile("\\s+");
    private static final String[] NO_WORDS = {};

    private PortsMath() {}

    // ── Sockets and processes ────────────────────────────────────────────────

    /**
     * One socket. {@code address} is the local address without brackets
     * nor zone ({@code *} for every address); {@code portText} the port as
     * printed and {@code port} its number, 0 for {@code *}, −1 when it is
     * not a number (a service name a netstat resolves). {@code remote} is
     * the remote address:port as printed, {@code remotePort} its port, −1
     * when it is not a number. {@code uid} is null when the source does
     * not give it; {@code program} is the process name ss or netstat give
     * with -p, empty otherwise.
     */
    static final class Sock {
        final String proto;
        final String address;
        final String portText;
        final int port;
        final String state;
        final String remote;
        final int remotePort;
        Integer uid;
        String program;

        Sock(String proto, String address, String portText, String state, String remote, int remotePort,
             Integer uid, String program) {
            this.proto = proto;
            this.address = address;
            this.portText = portText;
            this.port = portOf(portText);
            this.state = state;
            this.remote = remote;
            this.remotePort = remotePort;
            this.uid = uid;
            this.program = program;
        }

        boolean listening() {
            return LISTEN.equals(state) || UNCONN.equals(state);
        }

        Sock withProgram(String p) {
            return new Sock(proto, address, portText, state, remote, remotePort, uid, p);
        }
    }

    /** A process ps lists: its uid, pid, the user name printed (digits when unnamed) and its name. */
    static final class Proc {
        final int uid;
        final int pid;
        final String user;
        final String name;

        Proc(int uid, int pid, String user, String name) {
            this.uid = uid;
            this.pid = pid;
            this.user = user;
            this.name = name;
        }

        /** A kernel thread, whose name ps writes in brackets. */
        boolean kernel() {
            return name.startsWith("[") && name.endsWith("]");
        }
    }

    /** An {@code address:port} split: the port as printed, and its number as {@link Sock#port}. */
    static final class Endpoint {
        final String address;
        final int port;
        final String portText;

        Endpoint(String address, String portText) {
            this.address = address;
            this.portText = portText;
            this.port = portOf(portText);
        }
    }

    /** 0 for {@code *}, the number of a decimal port, −1 otherwise. */
    private static int portOf(String text) {
        if ("*".equals(text)) return 0;
        if (!DIGITS.matcher(text).matches()) return -1;
        try {
            return Integer.parseInt(text);
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    /**
     * The lines of {@code text}, split on "\n" only, each without one
     * trailing "\r". A bare "\r", U+000B or U+0085 never ends a line:
     * a process name ss or netstat print may hold one, and a split there
     * would let the name write a socket line of its own.
     */
    private static List<String> lines(String text) {
        if (text == null || text.isEmpty()) return Collections.emptyList();
        List<String> out = new ArrayList<>();
        for (String line : text.split("\n", -1)) {
            out.add(line.endsWith("\r") ? line.substring(0, line.length() - 1) : line);
        }
        if (!out.isEmpty() && out.get(out.size() - 1).isEmpty()) out.remove(out.size() - 1);
        return out;
    }

    /** The words of a line split on blanks, none for a blank line. */
    private static String[] words(String line) {
        String t = line.trim();
        return t.isEmpty() ? NO_WORDS : BLANKS.split(t);
    }

    private static Integer intOrNull(String digits) {
        try {
            return Integer.parseInt(digits);
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /**
     * The address and port of an {@code address:port} of ss or netstat:
     * brackets and {@code %interface} suffix removed, {@code [::]} and
     * {@code ::} kept as they are.
     */
    static Endpoint splitEndpoint(String text) {
        int colon = text.lastIndexOf(':');
        String address = colon < 0 ? "" : text.substring(0, colon);
        String port = colon < 0 ? text : text.substring(colon + 1);
        int zone = address.indexOf('%');
        if (zone >= 0) address = address.substring(0, zone);
        if (address.startsWith("[") && address.endsWith("]") && address.length() >= 2) {
            address = address.substring(1, address.length() - 1);
        }
        return new Endpoint(address, port);
    }

    /**
     * The state name of ss or netstat brought to that of /proc: uppercase,
     * {@code _} for {@code -}, ESTABLISHED for ESTAB. A word that is not a
     * name (raw bytes ss writes without netlink) reads UNKNOWN.
     */
    static String state(String name) {
        String n = name.toUpperCase(Locale.ROOT).replace('-', '_');
        if (!STATE_WORD.matcher(n).matches()) return UNKNOWN_STATE;
        String known = STATE_NAMES.get(n);
        return known != null ? known : n;
    }

    /**
     * The sockets of the output of {@link #SS_ARGS}; null without its
     * header line ({@code Netid State …}), as a missing or refused ss
     * answers. A line continues the previous socket when it starts with a
     * blank (ss moves its details there when the line is wider than it
     * allows), when it is not a socket line, or while the socket's
     * {@code users:((…))} section is still open: a process name may hold a
     * "\n", and what follows it is neither a detail nor another socket. The
     * details are read once the socket's text is whole ({@link #ssDetails}).
     */
    static List<Sock> parseSs(String text) {
        List<Sock> sockets = null;
        List<SsText> texts = new ArrayList<>();
        for (String line : lines(text)) {
            String[] w = words(line);
            if (sockets == null) {
                if (w.length >= 2 && w[0].equals("Netid") && w[1].equals("State")) sockets = new ArrayList<>();
                continue;
            }
            if (w.length == 0) continue;
            Sock s = ssSocket(w);
            if (!sockets.isEmpty()) {
                SsText last = texts.get(texts.size() - 1);
                if (Character.isWhitespace(line.charAt(0)) || s == null || last.usersOpen()) {
                    last.append(line);
                    continue;
                }
            }
            if (s == null) continue;
            sockets.add(s);
            texts.add(new SsText(line));
        }
        if (sockets != null) {
            for (int i = 0; i < sockets.size(); i++) ssDetails(sockets.get(i), texts.get(i).text.toString());
        }
        return sockets;
    }

    /** The socket of a line of ss split in words, without its details; null for a line that is not a TCP or UDP socket. */
    private static Sock ssSocket(String[] w) {
        if (w.length < 6 || !(w[0].equals("tcp") || w[0].equals("udp"))) return null;
        Endpoint local = splitEndpoint(w[4]);
        Endpoint remote = splitEndpoint(w[5]);
        return new Sock(w[0], local.address, local.portText, state(w[1]), w[5], remote.port, null, "");
    }

    /**
     * The text of one socket of ss, its line and the lines that continue
     * it joined by "\n", and whether its {@code users:((} section is still
     * open. The state is kept line by line, so that a long text is never
     * scanned again: an entry end cannot span a "\n", so the last one of
     * the text is the last one of the newest line that holds one.
     */
    private static final class SsText {
        final StringBuilder text = new StringBuilder();
        private int usersFrom = -1;
        private boolean open;

        SsText(String line) {
            append(line);
        }

        void append(String line) {
            int from = text.length();
            if (from > 0) {
                text.append('\n');
                from++;
            }
            text.append(line);
            if (usersFrom < 0) {
                int at = text.indexOf(SS_USERS, from);
                if (at < 0) return;
                usersFrom = at + SS_USERS.length();
                open = true;
                from = usersFrom;
            }
            int end = lastUserEnd(text, from);
            if (end >= 0) open = !(end < text.length() && text.charAt(end) == ')');
        }

        boolean usersOpen() {
            return open;
        }
    }

    /** The index after the last entry end of {@code text} at or after {@code from}, −1 without one. */
    private static int lastUserEnd(CharSequence text, int from) {
        Matcher m = SS_USER_END.matcher(text);
        int end = -1;
        if (from > text.length()) return end;
        m.region(from, text.length());
        while (m.find()) end = m.end();
        return end;
    }

    /**
     * The index after the {@code ))} that closes the process section
     * opened at {@code from} (right after {@code users:((}), −1 while it
     * stays open. ss writes each process name between quotes without
     * escaping anything, so a name may hold {@code "}, {@code )},
     * {@code uid:1000} or an entry end {@code ",pid=N,fd=N)}. Only the last
     * entry end of the text, followed by {@code )}, closes the section: the
     * one ss writes after every name. A copied end and its {@code )} take
     * 14 characters and a name holds 15 (TASK_COMM_LEN): a name that closes
     * one before a line break has no room left, and the next line starts
     * with the rest of the entry ss writes, which opens the section again.
     */
    private static int usersEnd(String text, int from) {
        int end = lastUserEnd(text, from);
        return end >= 0 && end < text.length() && text.charAt(end) == ')' ? end + 1 : -1;
    }

    /**
     * Reads the uid, root when {@code ino:} comes without {@code uid:}, and
     * the first process of the text of one socket. The process section
     * runs from its first {@code users:((} to its end ({@link #usersEnd});
     * without an end it runs to the end of the text, and the uid that
     * follows it is lost rather than read in a name. The tokens are read
     * outside the section only. The first name stops at the first entry
     * end; a "\n" in it is written {@code \\n}, so that it never breaks the
     * line that shows it.
     */
    private static void ssDetails(Sock s, String text) {
        String rest = text;
        int at = text.indexOf(SS_USERS);
        if (at >= 0) {
            int body = at + SS_USERS.length();
            int end = usersEnd(text, body);
            rest = text.substring(0, at) + (end >= 0 ? " " + text.substring(end) : "");
            Matcher first = SS_USER_END.matcher(text);
            first.region(body, text.length());
            if (text.startsWith("\"", body) && first.find()) {
                s.program = text.substring(body + 1, first.start()).replace("\n", "\\n");
            }
        }
        Matcher uid = SS_UID.matcher(rest);
        if (uid.find()) {
            Integer u = intOrNull(uid.group(1));
            if (u != null) s.uid = u;
        } else if (SS_INO.matcher(rest).find()) {
            s.uid = 0;
        }
    }

    private static String stripSix(String w) {
        int end = w.length();
        while (end > 0 && w.charAt(end - 1) == '6') end--;
        return w.substring(0, end);
    }

    /**
     * The sockets of the output of {@link #NETSTAT_ARGS} (toybox); null
     * without its header line ({@code Proto Recv-Q …}). Columns: Proto,
     * Recv-Q, Send-Q, local, remote, state, then User (the uid as a number)
     * and Inode of -e, then PID/Program of -p. An unconnected UDP socket
     * leaves the state blank: the column after the remote one is then the
     * uid.
     */
    static List<Sock> parseNetstat(String text) {
        List<Sock> sockets = null;
        for (String line : lines(text)) {
            String[] w = words(line);
            if (sockets == null) {
                if (w.length >= 1 && w[0].equals("Proto")) sockets = new ArrayList<>();
                continue;
            }
            if (w.length < 5) continue;
            String proto = stripSix(w[0]);
            if (!(proto.equals("tcp") || proto.equals("udp"))) continue;
            List<String> rest = new ArrayList<>(Arrays.asList(w).subList(Math.min(5, w.length), w.length));
            String st;
            if (!rest.isEmpty() && !DIGITS.matcher(rest.get(0)).matches() && !rest.get(0).equals("-")) {
                st = state(rest.remove(0));
            } else {
                st = proto.equals("udp") ? UNCONN : UNKNOWN_STATE;
            }
            Endpoint local = splitEndpoint(w[3]);
            Endpoint remote = splitEndpoint(w[4]);
            Integer uid = !rest.isEmpty() && DIGITS.matcher(rest.get(0)).matches() ? intOrNull(rest.get(0)) : null;
            String program = rest.size() > 2 && !rest.get(2).equals("-") ? rest.get(2) : "";
            int slash = program.indexOf('/');
            if (slash >= 0) program = program.substring(slash + 1);
            sockets.add(new Sock(proto, local.address, local.portText, st, w[4], remote.port, uid, program));
        }
        return sockets;
    }

    /**
     * The address and port of a {@code HEX:PORT} of /proc/net: 8 digits
     * for IPv4, 32 for IPv6, each 32-bit word little-endian; the port in
     * hexadecimal in reading order.
     *
     * @throws IllegalArgumentException for a text that is not such a pair
     */
    static Endpoint decodeProcAddress(String text) {
        String[] parts = text.split(":", -1);
        if (parts.length != 2) throw new IllegalArgumentException(text);
        String hex = parts[0];
        if (hex.length() % 2 != 0 || !HEX.matcher(hex).matches()) throw new IllegalArgumentException(text);
        int n = hex.length() / 2;
        if (n != 4 && n != 16) throw new IllegalArgumentException(text);
        byte[] raw = new byte[n];
        for (int i = 0; i < n; i++) raw[i] = (byte) Integer.parseInt(hex.substring(2 * i, 2 * i + 2), 16);
        byte[] ip = new byte[n];
        for (int word = 0; word < n; word += 4) {
            for (int i = 0; i < 4; i++) ip[word + i] = raw[word + 3 - i];
        }
        int port = Integer.parseInt(parts[1], 16);
        return new Endpoint(ipText(ip), String.valueOf(port));
    }

    private static String joinEndpoint(String address, int port) {
        String p = port == 0 ? "*" : String.valueOf(port);
        return address.indexOf(':') >= 0 ? "[" + address + "]:" + p : address + ":" + p;
    }

    /** True for the first line of a /proc/net table: {@code sl}, then {@code local_address} among its words. */
    private static boolean procHeader(String[] w) {
        return w.length >= 2 && w[0].equals("sl") && Arrays.asList(w).contains("local_address");
    }

    /**
     * The sockets of the output of {@link #PROC_ARGS}; null when no
     * section {@code ## <file>} carries its table header, as when every
     * cat is refused. The rows of a section count only after its header.
     * Columns of each line: sl, local, remote, state, tx:rx, tr:when,
     * retrnsmt, uid, timeout, inode.
     */
    static List<Sock> parseProcNet(String text) {
        List<Sock> sockets = null;
        String proto = null;
        String waiting = null;
        for (String line : lines(text)) {
            Matcher section = PROC_SECTION.matcher(line.trim());
            if (section.matches()) {
                String name = section.group(1);
                waiting = PROC_FILES.contains(name) ? stripSix(name) : null;
                proto = null;
                continue;
            }
            String[] w = words(line);
            if (waiting != null && procHeader(w)) {
                if (sockets == null) sockets = new ArrayList<>();
                proto = waiting;
                waiting = null;
                continue;
            }
            if (proto == null || w.length < 8 || !w[0].endsWith(":")) continue;
            Endpoint local;
            Endpoint remote;
            int code;
            int uid;
            try {
                local = decodeProcAddress(w[1]);
                remote = decodeProcAddress(w[2]);
                code = Integer.parseInt(w[3], 16);
                uid = Integer.parseInt(w[7]);
            } catch (IllegalArgumentException e) {
                continue;
            }
            Map<Integer, String> states = proto.equals("tcp") ? TCP_STATES_HEX : UDP_STATES_HEX;
            String st = states.get(code);
            if (st == null) st = String.format(Locale.ROOT, "0x%02X", code);
            sockets.add(new Sock(proto, local.address, local.portText, st,
                joinEndpoint(remote.address, remote.port), remote.port, uid, ""));
        }
        return sockets;
    }

    /** {@code text} without the {@code ## <file>} lines of {@link #PROC_ARGS}: the error of a refused /proc is cat's own. */
    private static String withoutMarkers(String text) {
        StringBuilder out = new StringBuilder();
        for (String line : lines(text)) {
            if (!PROC_SECTION.matcher(line.trim()).matches()) out.append(line).append('\n');
        }
        return out.toString();
    }

    /**
     * True when each file of {@link #PROC_ARGS} was read (its section
     * carries the table header) or is absent (cat says {@code No such file
     * or directory} for it, wherever that line comes, as stderr follows
     * stdout). A file refused, a loop cut before its marker or a section
     * left empty gives false: the sockets of the other files are then only
     * part of the phone's.
     */
    static boolean procComplete(String text) {
        Set<String> done = new HashSet<>();
        String current = null;
        for (String line : lines(text)) {
            Matcher section = PROC_SECTION.matcher(line.trim());
            if (section.matches()) {
                current = section.group(1);
                continue;
            }
            Matcher absent = PROC_ABSENT.matcher(line);
            if (absent.find()) done.add(absent.group(1));
            if (current != null && procHeader(words(line))) done.add(current);
        }
        return done.containsAll(PROC_FILES);
    }

    /**
     * {appId: [sorted packages]} of {@code list packages -U}; a package
     * whose line carries several uids, comma separated, counts under each.
     * A shared uid (sharedUserId) gathers several packages.
     */
    static Map<Integer, List<String>> parsePackages(String text) {
        Map<Integer, List<String>> out = new TreeMap<>();
        for (String line : lines(text)) {
            Matcher m = PACKAGE_LINE.matcher(line.trim());
            if (!m.lookingAt()) continue;
            for (String uid : m.group(2).split(",")) {
                if (uid.isEmpty()) continue;
                Integer u = intOrNull(uid);
                if (u == null) continue;
                List<String> names = out.computeIfAbsent(u % PER_USER_RANGE, k -> new ArrayList<>());
                if (!names.contains(m.group(1))) names.add(m.group(1));
            }
        }
        for (List<String> names : out.values()) Collections.sort(names);
        return out;
    }

    /**
     * The processes of the output of {@link #PROCESS_ARGS}; null without
     * its header line ({@code UID PID USER NAME}), as a ps that ignores -o
     * or a refusal answers. The name, last column, keeps its blanks.
     */
    static List<Proc> parsePs(String text) {
        List<Proc> out = null;
        for (String line : lines(text)) {
            if (out == null) {
                if (Arrays.asList(words(line)).equals(PS_HEADER)) out = new ArrayList<>();
                continue;
            }
            String t = line.trim();
            if (t.isEmpty()) continue;
            String[] w = BLANKS.split(t, 4);
            if (w.length < 4 || !DIGITS.matcher(w[0]).matches() || !DIGITS.matcher(w[1]).matches()) continue;
            Integer uid = intOrNull(w[0]);
            Integer pid = intOrNull(w[1]);
            if (uid == null || pid == null) continue;
            out.add(new Proc(uid, pid, w[2], w[3]));
        }
        return out;
    }

    /** {appId: name} of the system uids of user 0 that ps names; a name ps writes in digits is none. */
    static Map<Integer, String> uidNames(List<Proc> processes) {
        Map<Integer, String> out = new HashMap<>();
        if (processes == null) return out;
        for (Proc p : processes) {
            if (p.uid < FIRST_APP_ID && !DIGITS.matcher(p.user).matches()) out.putIfAbsent(p.uid, p.user);
        }
        return out;
    }

    /** {kind, name}: an owner as {@link #owner} answers it. */
    private static String[] pair(String kind, String name) {
        String[] p = {kind, name};
        return p;
    }

    /**
     * {kind, name} of the owner of a uid: {@code package} with its sorted
     * packages joined by ", ", {@code system} with the name of
     * {@code names} ({@link #uidNames}) else of {@link #SYSTEM_UIDS}, else
     * "", {@code removed} and {@code tethering} for the negative uids of
     * NetworkStats, or {@code unknown}.
     */
    static String[] owner(Integer uid, Map<Integer, List<String>> packages, Map<Integer, String> names) {
        if (uid == null) return pair("unknown", "");
        if (uid < 0) {
            if (uid == UID_REMOVED) return pair("removed", "");
            if (uid == UID_TETHERING) return pair("tethering", "");
            return pair("unknown", "");
        }
        int appId = uid % PER_USER_RANGE;
        if (appId < FIRST_APP_ID) {
            String name = names == null ? null : names.get(appId);
            if (name == null || name.isEmpty()) name = SYSTEM_UIDS.get(appId);
            return pair("system", name == null ? "" : name);
        }
        if (appId <= LAST_APP_ID && packages != null && !packages.isEmpty() && packages.containsKey(appId)) {
            return pair("package", String.join(", ", packages.get(appId)));
        }
        return pair("unknown", "");
    }

    /** The listening sockets and the established connections. */
    static List<Sock> keep(List<Sock> sockets) {
        List<Sock> out = new ArrayList<>();
        for (Sock s : sockets) if (KEPT_STATES.contains(s.state)) out.add(s);
        return out;
    }

    /** True when the phone does not name the state: UNKNOWN of netstat or of an unreadable ss, a code out of /proc's table. */
    static boolean unnamedState(Sock s) {
        return UNKNOWN_STATE.equals(s.state) || s.state.startsWith("0x");
    }

    // ── Addresses ────────────────────────────────────────────────────────────

    /** The 4 or 16 bytes of a literal address, an IPv6 zone ignored; null for any other text. */
    private static byte[] parseIp(String text) {
        if (text == null || !LITERAL.matcher(text).matches()) return null;
        String t = text;
        int zone = t.indexOf('%');
        if (zone >= 0) {
            t = t.substring(0, zone);
            if (t.indexOf(':') < 0) return null;
        }
        return t.indexOf(':') < 0 ? parseIpv4(t) : parseIpv6(t);
    }

    private static byte[] parseIpv4(String t) {
        String[] parts = t.split("\\.", -1);
        if (parts.length != 4) return null;
        byte[] out = new byte[4];
        for (int i = 0; i < 4; i++) {
            if (!OCTET.matcher(parts[i]).matches()) return null;
            int v = Integer.parseInt(parts[i]);
            if (v > 255) return null;
            out[i] = (byte) v;
        }
        return out;
    }

    /** The hextets of one side of {@code ::}, the last group possibly an IPv4 address; null when invalid. */
    private static List<Integer> hextets(String side, boolean v4Last) {
        List<Integer> out = new ArrayList<>();
        if (side.isEmpty()) return out;
        String[] parts = side.split(":", -1);
        for (int i = 0; i < parts.length; i++) {
            String p = parts[i];
            if (i == parts.length - 1 && v4Last && p.indexOf('.') >= 0) {
                byte[] v4 = parseIpv4(p);
                if (v4 == null) return null;
                out.add(((v4[0] & 0xff) << 8) | (v4[1] & 0xff));
                out.add(((v4[2] & 0xff) << 8) | (v4[3] & 0xff));
            } else if (HEXTET.matcher(p).matches()) {
                out.add(Integer.parseInt(p, 16));
            } else {
                return null;
            }
        }
        return out;
    }

    private static byte[] parseIpv6(String t) {
        int gap = t.indexOf("::");
        if (gap >= 0 && t.indexOf("::", gap + 1) >= 0) return null;
        List<Integer> head = hextets(gap < 0 ? t : t.substring(0, gap), gap < 0);
        List<Integer> tail = gap < 0 ? new ArrayList<>() : hextets(t.substring(gap + 2), true);
        if (head == null || tail == null) return null;
        int n = head.size() + tail.size();
        if (gap < 0 ? n != 8 : n > 7) return null;
        int[] all = new int[8];
        for (int i = 0; i < head.size(); i++) all[i] = head.get(i);
        for (int i = 0; i < tail.size(); i++) all[8 - tail.size() + i] = tail.get(i);
        byte[] out = new byte[16];
        for (int i = 0; i < 8; i++) {
            out[2 * i] = (byte) (all[i] >> 8);
            out[2 * i + 1] = (byte) all[i];
        }
        return out;
    }

    private static boolean mapped(byte[] b) {
        if (b.length != 16) return false;
        for (int i = 0; i < 10; i++) if (b[i] != 0) return false;
        return (b[10] & 0xff) == 0xff && (b[11] & 0xff) == 0xff;
    }

    /** An IPv4 address written in IPv6 ({@code ::ffff:a.b.c.d}) brought to IPv4; any other address unchanged. */
    private static byte[] unmapped(byte[] b) {
        return mapped(b) ? Arrays.copyOfRange(b, 12, 16) : b;
    }

    private static String dotted(byte[] b, int at) {
        return (b[at] & 0xff) + "." + (b[at + 1] & 0xff) + "." + (b[at + 2] & 0xff) + "." + (b[at + 3] & 0xff);
    }

    /**
     * RFC 5952 text of an address: an IPv4 dotted; an IPv6 in lowercase,
     * the first longest run of at least two zero hextets compressed, and
     * an IPv4-mapped one written {@code ::ffff:a.b.c.d}, as Python's
     * ipaddress writes them.
     */
    private static String ipText(byte[] b) {
        if (b.length == 4) return dotted(b, 0);
        if (mapped(b)) return "::ffff:" + dotted(b, 12);
        String[] h = new String[8];
        int[] v = new int[8];
        for (int i = 0; i < 8; i++) {
            v[i] = ((b[2 * i] & 0xff) << 8) | (b[2 * i + 1] & 0xff);
            h[i] = Integer.toHexString(v[i]);
        }
        int bestAt = -1;
        int bestLen = 1;
        for (int i = 0; i < 8; ) {
            if (v[i] != 0) {
                i++;
                continue;
            }
            int j = i;
            while (j < 8 && v[j] == 0) j++;
            if (j - i > bestLen) {
                bestAt = i;
                bestLen = j - i;
            }
            i = j;
        }
        if (bestAt < 0) return String.join(":", h);
        return String.join(":", Arrays.copyOfRange(h, 0, bestAt)) + "::"
            + String.join(":", Arrays.copyOfRange(h, bestAt + bestLen, 8));
    }

    private static boolean allZero(byte[] b) {
        for (byte x : b) if (x != 0) return false;
        return true;
    }

    private static boolean loopback(byte[] b) {
        if (b.length == 4) return (b[0] & 0xff) == 127;
        for (int i = 0; i < 15; i++) if (b[i] != 0) return false;
        return b[15] == 1;
    }

    private static boolean linkLocal(byte[] b) {
        if (b.length == 4) return (b[0] & 0xff) == 169 && (b[1] & 0xff) == 254;
        return (b[0] & 0xff) == 0xfe && (b[1] & 0xc0) == 0x80;
    }

    private static boolean multicast(byte[] b) {
        if (b.length == 4) return (b[0] & 0xf0) == 0xe0;
        return (b[0] & 0xff) == 0xff;
    }

    /** A network: its address masked to its prefix length. */
    private static final class Net {
        final byte[] base;
        final int prefix;

        Net(byte[] base, int prefix) {
            this.base = base;
            this.prefix = prefix;
        }
    }

    /** The network of {@code cidr}, or null when it is not {@code address/prefix}. */
    private static Net network(String cidr) {
        int slash = cidr.indexOf('/');
        if (slash < 0) return null;
        byte[] base = parseIp(cidr.substring(0, slash));
        String bits = cidr.substring(slash + 1);
        Integer prefix = DIGITS.matcher(bits).matches() ? intOrNull(bits) : null;
        if (base == null || prefix == null || prefix > base.length * 8) return null;
        return new Net(masked(base, prefix), prefix);
    }

    private static byte[] masked(byte[] ip, int prefix) {
        byte[] out = ip.clone();
        for (int bit = prefix; bit < out.length * 8; bit++) out[bit / 8] &= (byte) ~(0x80 >> (bit % 8));
        return out;
    }

    private static boolean inNetwork(byte[] ip, String cidr) {
        Net net = network(cidr);
        if (net == null || net.base.length != ip.length) return false;
        return Arrays.equals(masked(ip, net.prefix), net.base);
    }

    /**
     * The address without its {@code %interface} suffix, in RFC 5952 text,
     * an IPv4-mapped one brought to {@code a.b.c.d}; a text that is not a
     * literal address comes back without the suffix.
     */
    static String normal(String address) {
        int zone = address.indexOf('%');
        String a = zone >= 0 ? address.substring(0, zone) : address;
        byte[] ip = parseIp(a);
        return ip == null ? a : ipText(unmapped(ip));
    }

    /**
     * {@code all} for every address, {@code loopback}, {@code link-local}
     * (fe80::/10, 169.254.0.0/16), {@code address} for another precise
     * address (or an unreadable one). An IPv4-mapped address reads as IPv4.
     */
    static String exposure(String address) {
        if (address.equals("*") || address.isEmpty()) return "all";
        byte[] ip = parseIp(address);
        if (ip == null) return "address";
        ip = unmapped(ip);
        if (allZero(ip)) return "all";
        if (loopback(ip)) return "loopback";
        if (linkLocal(ip)) return "link-local";
        return "address";
    }

    /**
     * The kind of an interface from its name: one of
     * {@link #INTERFACE_KINDS}; a {@code v4-<name>} of 464xlat has the kind
     * of {@code <name>}.
     */
    static String interfaceKind(String name) {
        String n = name.startsWith("v4-") ? name.substring(3) : name;
        for (String[] rule : INTERFACE_PREFIXES) {
            for (int i = 1; i < rule.length; i++) if (n.startsWith(rule[i])) return rule[0];
        }
        return "other";
    }

    /**
     * {@code loopback}, {@code local} or {@code internet} for a remote
     * address without port: {@code local} for an address of one of
     * {@code cidrs}, of a range of LOCAL_NETWORKS, multicast or
     * unspecified; null for an unreadable address. An IPv4-mapped address
     * reads as IPv4.
     */
    static String remoteKind(String address, List<String> cidrs) {
        byte[] ip = parseIp(address);
        if (ip == null) return null;
        ip = unmapped(ip);
        if (loopback(ip)) return "loopback";
        if (multicast(ip) || allZero(ip)) return "local";
        for (String n : LOCAL_NETWORKS) if (inNetwork(ip, n)) return "local";
        if (cidrs != null) for (String n : cidrs) if (inNetwork(ip, n)) return "local";
        return "internet";
    }

    /** The remote address of a socket without its port, an IPv4-mapped one brought to IPv4. */
    static String remoteHost(Sock s) {
        return normal(splitEndpoint(s.remote).address);
    }

    // ── Interfaces and exposure ──────────────────────────────────────────────

    /** One address of an interface of the phone, as {@code NetworkInterface} gives it. */
    static final class IfAddr {
        final String name;
        final String address;
        final int prefix;

        IfAddr(String name, String address, int prefix) {
            this.name = name;
            this.address = address;
            this.prefix = prefix;
        }
    }

    /**
     * The interfaces as the exposure and the remote kinds read them:
     * {@code read} is false when they could not be enumerated
     * ({@link #UNREAD}); {@code addressKinds} maps each address
     * ({@link #normal}) to the kinds of the interfaces carrying it, in
     * display order; {@code cidrs} lists the networks of those addresses,
     * the loopback left out.
     */
    static final class Links {
        /** The interfaces could not be read: no link-local socket is then local. */
        static final Links UNREAD = new Links(false, Collections.emptyMap(), Collections.emptyList());

        final boolean read;
        final Map<String, Set<String>> addressKinds;
        final List<String> cidrs;

        Links(boolean read, Map<String, Set<String>> addressKinds, List<String> cidrs) {
            this.read = read;
            this.addressKinds = addressKinds;
            this.cidrs = cidrs;
        }
    }

    /**
     * The links of {@code addresses}, {@code lo} and the {@code dummy*}
     * interfaces of Android left out. An address two interfaces carry
     * keeps both kinds: a VPN may give its tunnel the link-local address
     * of the Wi-Fi.
     */
    static Links links(List<IfAddr> addresses) {
        List<IfAddr> kept = new ArrayList<>();
        for (IfAddr a : addresses) {
            if (a.name.equals("lo") || a.name.startsWith("dummy")) continue;
            kept.add(a);
        }
        kept.sort(Comparator.<IfAddr>comparingInt(a -> INTERFACE_KINDS.indexOf(interfaceKind(a.name)))
            .thenComparing(a -> a.name));
        Map<String, Set<String>> kinds = new LinkedHashMap<>();
        List<String> cidrs = new ArrayList<>();
        for (IfAddr a : kept) {
            kinds.computeIfAbsent(normal(a.address), k -> new LinkedHashSet<>()).add(interfaceKind(a.name));
            byte[] ip = parseIp(a.address);
            if (ip == null || a.prefix < 0 || a.prefix > ip.length * 8) continue;
            byte[] net = masked(ip, a.prefix);
            if (loopback(unmapped(net))) continue;
            String cidr = ipText(net) + "/" + a.prefix;
            if (!cidrs.contains(cidr)) cidrs.add(cidr);
        }
        return new Links(true, kinds, cidrs);
    }

    /**
     * TRUE for a listening socket another machine can reach: on every
     * address or on a precise one; FALSE for a connection or the loopback.
     * On a link-local address it follows the interfaces carrying it: TRUE
     * when one shares its link with other devices, FALSE when every one
     * leads only to the equipment in front (mobile data, a VPN), null
     * otherwise: {@code links} null or unread, no interface carrying the
     * address, or a kind of neither set. Null is not false: the exposure
     * is unknown, and the socket never reads as local.
     */
    static Boolean exposed(Sock s, Links links) {
        if (!s.listening()) return Boolean.FALSE;
        String kind = exposure(s.address);
        if (kind.equals("loopback")) return Boolean.FALSE;
        if (kind.equals("link-local")) {
            Set<String> kinds = links == null || !links.read ? null : links.addressKinds.get(normal(s.address));
            if (kinds == null || kinds.isEmpty()) return null;
            for (String k : kinds) if (SHARED_LINK_KINDS.contains(k)) return Boolean.TRUE;
            return POINT_TO_POINT_KINDS.containsAll(kinds) ? Boolean.FALSE : null;
        }
        return Boolean.TRUE;
    }

    /** 0 for an exposed listening socket, 1 for one of unknown exposure, 2 for another listening one, 3 for a connection. */
    private static int group(Sock s, Links links) {
        if (!s.listening()) return 3;
        Boolean e = exposed(s, links);
        return e == null ? 1 : e ? 0 : 2;
    }

    /**
     * The exposed listening sockets first, then those of unknown exposure,
     * then the other listening ones, then the connections; in each group
     * by port (a port that is not a number last), protocol, address and
     * remote.
     */
    static Comparator<Sock> order(Links links) {
        return Comparator.<Sock>comparingInt(s -> group(s, links))
            .thenComparingInt(s -> s.port < 0 ? 1 << 17 : s.port)
            .thenComparing(s -> s.proto)
            .thenComparing(s -> s.address)
            .thenComparing(s -> s.remote);
    }

    // ── Summary by app ───────────────────────────────────────────────────────

    /**
     * The kept sockets of one owner. {@code kind} and {@code name} are
     * those of {@link #owner}; {@code uids} the uids read, sorted;
     * {@code unknown} its listening sockets of unknown exposure
     * ({@link #exposed} null);
     * {@code remotes} the remote addresses of the established connections;
     * {@code internet} how many of them are on the internet
     * ({@link #remoteKind}); {@code unnamed} its sockets of an unnamed
     * state, which no other counter takes; {@code ports} the
     * {@code <proto>/<port>} of its listening sockets.
     */
    static final class AppSummary {
        final String kind;
        final String name;
        final List<Integer> uids = new ArrayList<>();
        int listening;
        int exposed;
        int unknown;
        int established;
        int unnamed;
        final Set<String> remotes = new LinkedHashSet<>();
        int internet;
        final List<String> ports = new ArrayList<>();

        AppSummary(String kind, String name) {
            this.kind = kind;
            this.name = name;
        }
    }

    /** The grouping key of an owner: a package by its names, a system uid by its app id, another uid by itself. */
    private static String ownerKey(Integer uid, String[] owner) {
        if (owner[0].equals("package")) return "package|" + owner[1];
        if (owner[0].equals("system")) return "system|" + (uid % PER_USER_RANGE);
        return owner[0] + "|" + uid;
    }

    private static int compareUids(List<Integer> a, List<Integer> b) {
        for (int i = 0; i < Math.min(a.size(), b.size()); i++) {
            int c = Integer.compare(a.get(i), b.get(i));
            if (c != 0) return c;
        }
        return Integer.compare(a.size(), b.size());
    }

    /**
     * One summary per owner of the kept {@code sockets} and of the
     * {@code unnamed} ones: the most exposed ports first, then the most
     * ports of unknown exposure, listening ports, connections, remote hosts
     * and unnamed sockets, the kind, the name and the uids breaking ties.
     */
    static List<AppSummary> byApp(List<Sock> sockets, Map<Integer, List<String>> packages,
                                  Map<Integer, String> names, List<Sock> unnamed, Links links) {
        Map<String, AppSummary> rows = new LinkedHashMap<>();
        List<Sock> all = new ArrayList<>(sockets);
        if (unnamed != null) all.addAll(unnamed);
        for (Sock s : all) {
            String[] o = owner(s.uid, packages, names);
            AppSummary row = rows.computeIfAbsent(ownerKey(s.uid, o), k -> new AppSummary(o[0], o[1]));
            if (s.uid != null && !row.uids.contains(s.uid)) row.uids.add(s.uid);
            if (s.listening()) {
                row.listening++;
                Boolean e = exposed(s, links);
                if (e == null) row.unknown++;
                else if (e) row.exposed++;
                String port = s.proto + "/" + s.portText;
                if (!row.ports.contains(port)) row.ports.add(port);
            } else if (ESTABLISHED.equals(s.state)) {
                row.established++;
                row.remotes.add(remoteHost(s));
            } else if (unnamedState(s)) {
                row.unnamed++;
            }
        }
        List<String> cidrs = links == null ? null : links.cidrs;
        List<AppSummary> out = new ArrayList<>(rows.values());
        for (AppSummary row : out) {
            Collections.sort(row.uids);
            for (String r : row.remotes) if ("internet".equals(remoteKind(r, cidrs))) row.internet++;
        }
        out.sort(Comparator.<AppSummary>comparingInt(r -> -r.exposed)
            .thenComparingInt(r -> -r.unknown)
            .thenComparingInt(r -> -r.listening)
            .thenComparingInt(r -> -r.established)
            .thenComparingInt(r -> -r.remotes.size())
            .thenComparingInt(r -> -r.unnamed)
            .thenComparing(r -> r.kind)
            .thenComparing(r -> r.name)
            .thenComparing((a, b) -> compareUids(a.uids, b.uids)));
        return out;
    }

    // ── The reading ──────────────────────────────────────────────────────────

    /**
     * A reading of the ports. {@code source} is {@code ss}, {@code netstat},
     * {@code proc} or null when none gave a list; {@code sockets} the kept
     * ones and {@code unnamed} those of an unnamed state, each in
     * {@link #order} without links; {@code packages} maps an app id to its
     * packages, null when the list was not read; {@code processes} is null
     * when ps did not answer; {@code error} the last output of a reading
     * without source; {@code truncated} whether the source's output went
     * over the output cap; {@code incomplete} whether /proc/net served
     * without reading every one of its files ({@link #procComplete}).
     */
    static final class Reading {
        String source;
        List<Sock> sockets = new ArrayList<>();
        List<Sock> unnamed = new ArrayList<>();
        Map<Integer, List<String>> packages;
        List<Proc> processes;
        String error = "";
        boolean truncated;
        boolean incomplete;
    }

    private interface Parser {
        List<Sock> parse(String text);
    }

    /**
     * Reads ss, else netstat, else /proc/net, then the package list when
     * {@code withPackages} and ps, once a source answered. ss never serves
     * when it says netlink is refused ({@link #NETLINK_DENIED}), even with
     * code 0; ss and netstat serve only with code 0 and at least one
     * socket; /proc/net serves whatever its code, even empty, once one of
     * its files gave its table header ({@link #parseProcNet}). Without a
     * source, the reading has the last non-empty output as {@code error}
     * (that of /proc/net without its markers) and runs nothing else. The package list is {@code cmd}, then
     * {@code pm}, the first non-empty one serving, stdout only.
     */
    static Reading read(ShellRunner run, boolean withPackages) {
        Reading r = new Reading();
        String error = "";
        Parser[] parsers = {PortsMath::parseSs, PortsMath::parseNetstat, PortsMath::parseProcNet};
        for (int i = 0; i < SOURCE_ARGS.length; i++) {
            boolean proc = SOURCE_ARGS[i] == PROC_ARGS;
            ShellRunner.Result res = run.run(SOURCE_ARGS[i], ShellProtocol.TIMEOUT_MS, true);
            String out = res.out == null ? "" : res.out;
            if (SOURCE_ARGS[i] == SS_ARGS && out.contains(NETLINK_DENIED)) {
                error = NETLINK_DENIED;
                continue;
            }
            List<Sock> sockets = res.code == 0 || proc ? parsers[i].parse(out) : null;
            if (sockets != null && (!sockets.isEmpty() || proc)) {
                r.source = SOURCE_NAMES[i];
                r.truncated = res.truncated;
                r.incomplete = proc && !procComplete(out);
                r.sockets = keep(sockets);
                r.sockets.sort(order(null));
                for (Sock s : sockets) if (unnamedState(s)) r.unnamed.add(s);
                r.unnamed.sort(order(null));
                break;
            }
            String trimmed = (proc ? withoutMarkers(out) : out).trim();
            if (!trimmed.isEmpty()) error = trimmed;
        }
        if (r.source == null) {
            r.error = error.length() > MAX_MESSAGE_CHARS ? error.substring(0, MAX_MESSAGE_CHARS) : error;
            return r;
        }
        if (withPackages) {
            for (String[] cmd : PACKAGES_ARGS) {
                ShellRunner.Result res = run.run(cmd, ShellProtocol.TIMEOUT_MS, false);
                Map<Integer, List<String>> p = res.code == 0 ? parsePackages(res.out) : null;
                if (p != null && !p.isEmpty()) {
                    r.packages = p;
                    break;
                }
            }
        }
        ShellRunner.Result ps = run.run(PROCESS_ARGS, ShellProtocol.TIMEOUT_MS, false);
        r.processes = ps.code == 0 ? parsePs(ps.out) : null;
        return r;
    }

    // ── The reply of the shell service ───────────────────────────────────────

    private static Object orNull(Object o) {
        return o == null ? JSONObject.NULL : o;
    }

    /** A socket as the array {@code [proto, address, portText, state, remote, remotePort, uid|null, program]}. */
    private static JSONArray sockJson(Sock s) {
        return new JSONArray().put(s.proto).put(s.address).put(s.portText).put(s.state).put(s.remote)
            .put(s.remotePort).put(orNull(s.uid)).put(s.program);
    }

    private static Sock sockOf(JSONArray a) throws JSONException {
        return new Sock(a.getString(0), a.getString(1), a.getString(2), a.getString(3), a.getString(4),
            a.getInt(5), a.isNull(6) ? null : a.getInt(6), a.getString(7));
    }

    private static JSONArray socksJson(List<Sock> sockets) {
        JSONArray out = new JSONArray();
        for (Sock s : sockets) out.put(sockJson(s));
        return out;
    }

    private static List<Sock> socksOf(JSONArray a) throws JSONException {
        List<Sock> out = new ArrayList<>();
        for (int i = 0; i < a.length(); i++) out.add(sockOf(a.getJSONArray(i)));
        return out;
    }

    /**
     * The reading as the shell service answers it: {@code source},
     * {@code message} (the error of a reading without source),
     * {@code truncated}, {@code incomplete}, {@code sockets} and
     * {@code unnamed} as arrays, {@code packages} as {appId: [names]},
     * {@code processes} as arrays {@code [uid, pid, user, name]}. Only the
     * processes of a system uid of user 0 whose app id holds a kept or
     * unnamed socket are written, the only ones {@link #uidNames} reads:
     * a ps of a thousand processes stays out of the reply, and no app's
     * process name, which is its package name, crosses the binder. Under
     * {@link #FIRST_APP_ID} a uid is its own app id, so both sides compare
     * app ids. Its key is never {@code error}, which the protocol keeps
     * for its own failures.
     */
    static JSONObject toJson(Reading r) throws JSONException {
        JSONObject o = new JSONObject();
        o.put("source", orNull(r.source));
        o.put("message", r.error);
        o.put("truncated", r.truncated);
        o.put("incomplete", r.incomplete);
        o.put("sockets", socksJson(r.sockets));
        o.put("unnamed", socksJson(r.unnamed));
        if (r.packages == null) {
            o.put("packages", JSONObject.NULL);
        } else {
            JSONObject p = new JSONObject();
            for (Map.Entry<Integer, List<String>> e : r.packages.entrySet()) {
                p.put(String.valueOf(e.getKey()), new JSONArray(e.getValue()));
            }
            o.put("packages", p);
        }
        if (r.processes == null) {
            o.put("processes", JSONObject.NULL);
        } else {
            Set<Integer> holders = new HashSet<>();
            for (Sock s : r.sockets) if (s.uid != null) holders.add(s.uid % PER_USER_RANGE);
            for (Sock s : r.unnamed) if (s.uid != null) holders.add(s.uid % PER_USER_RANGE);
            JSONArray procs = new JSONArray();
            for (Proc p : r.processes) {
                if (p.uid < FIRST_APP_ID && holders.contains(p.uid)) procs.put(new JSONArray().put(p.uid).put(p.pid).put(p.user).put(p.name));
            }
            o.put("processes", procs);
        }
        return o;
    }

    /** The reading of {@link #toJson}; a missing key or a value of the wrong type throws. */
    static Reading fromJson(JSONObject o) throws JSONException {
        Reading r = new Reading();
        r.source = o.isNull("source") ? null : o.getString("source");
        r.error = o.getString("message");
        r.truncated = o.getBoolean("truncated");
        r.incomplete = o.getBoolean("incomplete");
        r.sockets = socksOf(o.getJSONArray("sockets"));
        r.unnamed = socksOf(o.getJSONArray("unnamed"));
        if (o.isNull("packages")) {
            r.packages = null;
        } else {
            JSONObject p = o.getJSONObject("packages");
            r.packages = new TreeMap<>();
            for (Iterator<String> it = p.keys(); it.hasNext(); ) {
                String k = it.next();
                JSONArray a = p.getJSONArray(k);
                List<String> names = new ArrayList<>();
                for (int i = 0; i < a.length(); i++) names.add(a.getString(i));
                r.packages.put(Integer.parseInt(k), names);
            }
        }
        if (o.isNull("processes")) {
            r.processes = null;
        } else {
            JSONArray a = o.getJSONArray("processes");
            r.processes = new ArrayList<>();
            for (int i = 0; i < a.length(); i++) {
                JSONArray p = a.getJSONArray(i);
                r.processes.add(new Proc(p.getInt(0), p.getInt(1), p.getString(2), p.getString(3)));
            }
        }
        return r;
    }

    // ── What the page shows ──────────────────────────────────────────────────

    /**
     * A listening socket as the page shows it: its owner ({@link #owner}),
     * its exposure, whether another machine reaches it ({@link #exposed},
     * null when unknown), and for TCP its risk rule
     * ({@link ScanMath#phoneRule}, read as exposed when unknown) and
     * service name.
     */
    static final class SockView {
        final Sock sock;
        final String owner;
        final String name;
        final String exposure;
        final Boolean exposed;
        final String rule;
        final String service;
        final String remoteKind;

        SockView(Sock sock, String owner, String name, String exposure, Boolean exposed, String rule,
                 String service, String remoteKind) {
            this.sock = sock;
            this.owner = owner;
            this.name = name;
            this.exposure = exposure;
            this.exposed = exposed;
            this.rule = rule;
            this.service = service;
            this.remoteKind = remoteKind;
        }
    }

    /**
     * What the page shows of a reading: the listening sockets in
     * {@link #order}, the summary by app, the count of unnamed sockets,
     * and {@code names}: {@code read}, {@code option_off} or
     * {@code unread} (no package list).
     */
    static final class View {
        final List<SockView> sockets;
        final List<AppSummary> apps;
        final int unnamed;
        final String names;

        View(List<SockView> sockets, List<AppSummary> apps, int unnamed, String names) {
            this.sockets = sockets;
            this.apps = apps;
            this.unnamed = unnamed;
            this.names = names;
        }
    }

    /** An app's socket: a uid of app id 10000 or more, or an unknown uid, the side that hides. */
    private static boolean appUid(Integer uid) {
        return uid == null || uid % PER_USER_RANGE >= FIRST_APP_ID;
    }

    private static List<Sock> blanked(List<Sock> sockets) {
        List<Sock> out = new ArrayList<>();
        for (Sock s : sockets) out.add(appUid(s.uid) ? s.withProgram("") : s);
        return out;
    }

    /**
     * The page's view of {@code r}. Without {@code namesAllowed} (« See
     * every installed app » off) the package list is ignored, so that no
     * app is named, and the process name of an app's socket is blanked;
     * the system uids keep their names.
     */
    static View view(Reading r, Links links, boolean namesAllowed) {
        String names = !namesAllowed ? NAMES_OPTION_OFF : r.packages == null ? NAMES_UNREAD : NAMES_READ;
        Map<Integer, List<String>> packages = namesAllowed ? r.packages : null;
        Map<Integer, String> system = uidNames(r.processes);
        List<Sock> sockets = namesAllowed ? r.sockets : blanked(r.sockets);
        List<Sock> unnamed = namesAllowed ? r.unnamed : blanked(r.unnamed);
        List<String> cidrs = links == null ? null : links.cidrs;
        List<Sock> listening = new ArrayList<>();
        for (Sock s : sockets) if (s.listening()) listening.add(s);
        listening.sort(order(links));
        List<SockView> out = new ArrayList<>();
        for (Sock s : listening) {
            String[] o = owner(s.uid, packages, system);
            Boolean exp = exposed(s, links);
            boolean tcp = s.proto.equals("tcp") && s.port >= 0;
            out.add(new SockView(s, o[0], o[1], exposure(s.address), exp,
                tcp ? ScanMath.phoneRule(s.port, !Boolean.FALSE.equals(exp)) : null, tcp ? ScanMath.service(s.port) : null,
                remoteKind(remoteHost(s), cidrs)));
        }
        return new View(out, byApp(sockets, packages, system, unnamed, links), unnamed.size(), names);
    }

    /** The label of a package owner of a single package, null for several packages or another owner. */
    private static Object labelOf(String owner, String name, Function<String, String> label) {
        if (!owner.equals("package") || name.contains(", ")) return JSONObject.NULL;
        return orNull(label.apply(name));
    }

    /**
     * The page's {@code ShellPorts} of a view: {@code label} gives the
     * label of a package (null when hidden or unnamed); {@code readAt}
     * dates the reading.
     */
    static JSONObject pageJson(Reading r, View v, Function<String, String> label, long readAt) throws JSONException {
        JSONArray sockets = new JSONArray();
        for (SockView sv : v.sockets) {
            Sock s = sv.sock;
            sockets.put(new JSONObject()
                .put("proto", s.proto).put("address", s.address).put("port", s.port).put("portText", s.portText)
                .put("state", s.state).put("uid", orNull(s.uid)).put("owner", sv.owner).put("name", sv.name)
                .put("label", labelOf(sv.owner, sv.name, label)).put("program", s.program)
                .put("exposure", sv.exposure).put("exposed", orNull(sv.exposed)).put("rule", orNull(sv.rule))
                .put("service", orNull(sv.service)));
        }
        JSONArray apps = new JSONArray();
        for (AppSummary a : v.apps) {
            apps.put(new JSONObject()
                .put("owner", a.kind).put("name", a.name).put("label", labelOf(a.kind, a.name, label))
                .put("uids", new JSONArray(a.uids)).put("listening", a.listening).put("exposed", a.exposed)
                .put("unknown", a.unknown)
                .put("established", a.established).put("remotes", a.remotes.size()).put("internet", a.internet)
                .put("unnamed", a.unnamed).put("ports", new JSONArray(a.ports)));
        }
        return new JSONObject()
            .put("source", orNull(r.source))
            .put("error", r.source == null ? r.error : JSONObject.NULL)
            .put("names", v.names)
            .put("sockets", sockets)
            .put("apps", apps)
            .put("unnamed", v.unnamed)
            .put("truncated", r.truncated)
            .put("incomplete", r.incomplete)
            .put("readAt", readAt);
    }
}
