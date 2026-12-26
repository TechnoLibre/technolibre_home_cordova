package ca.erplibre.home;

import static ca.erplibre.home.FakeShell.fx;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/**
 * The reading of {@code dumpsys package} line by line: the package
 * section only, the flags, installer and state of the target user, the
 * shared user id, the sensitive permissions granted by default as groups,
 * and the rows the audit lists; a dump without its section, a dump that
 * breaks the parser's rules or one that does not match the package lists
 * reads as unread, and the shell's JSON stays under the reply cap.
 */
public class PackageDumpMathTest {

    /**
     * A shell that answers {@code dump} and the package list of {@code user}
     * through {@code cmd}, and the system list of user 0.
     */
    private static FakeShell shell(String dump, int user) {
        FakeShell sh = new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, dump)
            .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[0], user), 0, fx("pm_list_user_" + user + ".txt"));
        return user == 0 ? withSystem(sh, fx("pm_list_system_user_0.txt")) : sh;
    }

    /** {@code sh} answering {@code list} as the system list of user 0, through {@code cmd}. */
    private static FakeShell withSystem(FakeShell sh, String list) {
        return sh.on(ShellProtocol.forUser(PackageDumpMath.SYSTEM_LIST_ARGS[0], 0), 0, list);
    }

    /**
     * The fixture dump with a sideloaded app's block last before the hidden
     * system packages, {@code payload} after its version name, and its
     * line in the package list {@code list} that {@link #withLast} answers.
     */
    private static String lastBlock(String payload) {
        String dump = fx("dumpsys_package.txt");
        assertTrue(dump.contains("\nHidden system packages:"));
        return dump.replace("\nHidden system packages:", "  Package [com.exemple.malin] (1a2b3c4):\n"
            + "    appId=10130\n    versionName=1.0" + payload + "\n    pkgFlags=[ HAS_CODE ]\n"
            + "    User 0: ceDataInode=4007 installed=true hidden=false suspended=false stopped=false\n"
            + "      runtime permissions:\n        android.permission.CAMERA: granted=true, flags=[ USER_SET ]\n"
            + "    User 10: ceDataInode=0 installed=false hidden=false suspended=false stopped=true\n"
            + "\nHidden system packages:");
    }

    /** The reading of {@code dump} for user 0, the package list naming the app of {@link #lastBlock}. */
    private static PackageDumpMath.Reading withLast(String dump) {
        FakeShell sh = new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, dump)
            .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[0], 0), 0,
                fx("pm_list_user_0.txt") + "package:com.exemple.malin  installer=null uid:10130\n");
        return PackageDumpMath.read(withSystem(sh, fx("pm_list_system_user_0.txt")), 0);
    }

    /** The reading of {@code dump} for user 0, its list from the fixture. */
    private static PackageDumpMath.Reading read(String dump) {
        return PackageDumpMath.read(shell(dump, 0), 0);
    }

    /** The fixture dump with {@code payload} after the version name of com.exemple.notes, as an app can write it. */
    private static String notesVersion(String payload) {
        String dump = fx("dumpsys_package.txt");
        assertTrue(dump.contains("    versionName=2.1\n"));
        return dump.replace("    versionName=2.1\n", "    versionName=2.1" + payload + "\n");
    }

    /** The parser of the packages dump fed with {@code text} split on "\n", as ShellRunner.lines does. */
    private static PackageDumpMath.Parser parse(String text, int user) {
        return parse(text, user, false);
    }

    /** The same, of the whole dump with {@code whole}. */
    private static PackageDumpMath.Parser parse(String text, int user, boolean whole) {
        PackageDumpMath.Parser p = new PackageDumpMath.Parser(user, whole);
        for (String line : text.split("\n", -1)) {
            if (!p.line(line)) break;
        }
        return p;
    }

    private static List<String> names(List<PackageDumpMath.Pkg> pkgs) {
        List<String> out = new ArrayList<>();
        for (PackageDumpMath.Pkg p : pkgs) out.add(p.name);
        return out;
    }

    private static PackageDumpMath.Pkg pkg(List<PackageDumpMath.Pkg> pkgs, String name) {
        for (PackageDumpMath.Pkg p : pkgs) if (p.name.equals(name)) return p;
        throw new AssertionError("no " + name + " in " + names(pkgs));
    }

    @Test
    public void constants() {
        assertEquals(Arrays.asList("dumpsys", "-t", "55", "package", "packages"),
            Arrays.asList(PackageDumpMath.PACKAGE_DUMP_ARGS));
        assertEquals(Arrays.asList("dumpsys", "-t", "55", "package"), Arrays.asList(PackageDumpMath.PACKAGE_DUMP_FALLBACK_ARGS));
        assertEquals(60_000, PackageDumpMath.TIMEOUT_MS);
        // dumpsys gives up before the shell's deadline, and says so
        assertTrue(55_000 < PackageDumpMath.TIMEOUT_MS);
        // The installer and uid of each package, then the uid only when -i is refused
        assertEquals(4, PackageDumpMath.LIST_ARGS.length);
        assertEquals(Arrays.asList("cmd", "package", "list", "packages", "-i", "-U", "--user", "10"),
            Arrays.asList(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[0], 10)));
        assertEquals(Arrays.asList("pm", "list", "packages", "-i", "-U", "--user", "0"),
            Arrays.asList(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[1], 0)));
        assertEquals(Arrays.asList("cmd", "package", "list", "packages", "-U", "--user", "0"),
            Arrays.asList(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[2], 0)));
        assertEquals(Arrays.asList("pm", "list", "packages", "-U", "--user", "0"),
            Arrays.asList(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[3], 0)));
        assertEquals(Arrays.asList("cmd", "package", "list", "packages", "--apex-only", "-U", "--user", "0"),
            Arrays.asList(ShellProtocol.forUser(PackageDumpMath.APEX_LIST_ARGS[0], 0)));
        // The system packages, hidden ones included
        assertEquals(2, PackageDumpMath.SYSTEM_LIST_ARGS.length);
        assertEquals(Arrays.asList("cmd", "package", "list", "packages", "-s", "-u", "-U", "--user", "0"),
            Arrays.asList(ShellProtocol.forUser(PackageDumpMath.SYSTEM_LIST_ARGS[0], 0)));
        assertEquals(Arrays.asList("pm", "list", "packages", "-s", "-u", "-U", "--user", "10"),
            Arrays.asList(ShellProtocol.forUser(PackageDumpMath.SYSTEM_LIST_ARGS[1], 10)));
        assertEquals(new java.util.HashSet<>(Arrays.asList("GRANTED_BY_DEFAULT", "SYSTEM_FIXED", "POLICY_FIXED")),
            PackageDumpMath.DEFAULT_FLAGS);
    }

    @Test
    public void reads_flags_installer_and_user_state() {
        PackageDumpMath.Parser p = parse(fx("dumpsys_package.txt"), 0);
        assertTrue(p.headerSeen());
        List<PackageDumpMath.Pkg> pkgs = p.packages();
        assertEquals(Arrays.asList("com.exemple.notes", "com.exemple.cache", "com.exemple.systeme", "com.exemple.outil",
            "com.exemple.agenda"), names(pkgs));
        PackageDumpMath.Pkg notes = pkg(pkgs, "com.exemple.notes");
        assertEquals(10123, notes.appId);
        // The dump's installer only: the list confirms it or not (read)
        assertEquals("com.android.vending", notes.dumpInstaller);
        assertNull(notes.installer);
        // The dump's flag only: the system list confirms it or not (read)
        assertFalse(notes.dumpSystem);
        assertFalse(notes.system);
        assertFalse(notes.hidden);
        assertFalse(notes.sharedUser);
        PackageDumpMath.Pkg cache = pkg(pkgs, "com.exemple.cache");
        assertTrue(cache.hidden);
        assertNull(cache.dumpInstaller);
        assertFalse(cache.dumpSystem);
        PackageDumpMath.Pkg systeme = pkg(pkgs, "com.exemple.systeme");
        assertTrue(systeme.dumpSystem);
        assertFalse(systeme.system);
        assertEquals(10050, systeme.appId);
    }

    @Test
    public void default_grants_only_with_a_default_flag_and_granted() {
        List<PackageDumpMath.Pkg> pkgs = parse(fx("dumpsys_package.txt"), 0).packages();
        PackageDumpMath.Pkg systeme = pkg(pkgs, "com.exemple.systeme");
        // SENSITIVE order: the microphone comes before the location
        assertEquals(Arrays.asList("microphone", "location"), systeme.defaultGranted);
        // A user's grant (notes' location) and a refused one (outil's camera) are not default grants
        assertTrue(pkg(pkgs, "com.exemple.notes").defaultGranted.isEmpty());
        assertTrue(pkg(pkgs, "com.exemple.outil").defaultGranted.isEmpty());
    }

    @Test
    public void a_shared_user_package_reads_shared_and_no_grant() {
        List<PackageDumpMath.Pkg> pkgs = parse(fx("dumpsys_package.txt"), 0).packages();
        PackageDumpMath.Pkg agenda = pkg(pkgs, "com.exemple.agenda");
        // Its runtime permissions belong to its shared user, which the section does not print
        assertTrue(agenda.sharedUser);
        assertTrue(agenda.dumpSystem);
        assertEquals(10060, agenda.appId);
        assertTrue(agenda.defaultGranted.isEmpty());
        String dump = "Packages:\n  Package [com.exemple.notes] (1):\n    sharedUser=null\n"
            + "    User 0: installed=true hidden=false\n";
        assertFalse(parse(dump, 0).packages().get(0).sharedUser);
    }

    @Test
    public void a_shared_user_line_after_the_version_name_breaks_the_reading() {
        // dumpsys prints sharedUser= before the version name: one after it is the app's own text
        String forged = notesVersion("\n    sharedUser=SharedUserSetting{1 com.exemple.uid.faux/10123}");
        assertEquals("late_shared_user", parse(forged, 0).broken());
        assertEquals(PackageDumpMath.ERROR_MALFORMED, read(forged).error);
        assertEquals("late_shared_user", parse(notesVersion("\n    sharedUser=null"), 0).broken());
        // Before the version name, it reads: agenda's comes first, as dumpsys prints it
        assertTrue(pkg(read(fx("dumpsys_package.txt")).packages, "com.exemple.agenda").sharedUser);
        // A block without a version name keeps the rule of a field given twice
        String twice = "Packages:\n  Package [com.exemple.notes] (1):\n    sharedUser=SharedUserSetting{1 a/1}\n"
            + "    sharedUser=SharedUserSetting{2 b/2}\n    User 0: installed=true hidden=false\n";
        assertEquals("conflicting_field", parse(twice, 0).broken());
    }

    @Test
    public void the_installer_is_the_one_the_list_confirms() {
        PackageDumpMath.Reading r = read(fx("dumpsys_package.txt"));
        assertTrue(r.read);
        // The dump and the list give the same store
        assertEquals("com.android.vending", pkg(r.packages, "com.exemple.notes").installer);
        assertEquals("store", new PackageDumpMath.Row(pkg(r.packages, "com.exemple.notes"), true).source);
        // Hidden on the phone, so out of the list: its installer is not confirmed
        assertNull(pkg(r.packages, "com.exemple.cache").installer);
        assertNull(pkg(r.packages, "com.exemple.systeme").installer);
    }

    @Test
    public void an_installer_line_an_app_writes_does_not_make_it_from_a_store() {
        // A sideloaded app: no installer in the dump, installer=null in the list
        String dump = fx("dumpsys_package.txt").replace("    installerPackageName=com.android.vending\n    User 0: ceDataInode=4001",
                "    User 0: ceDataInode=4001");
        String list = fx("pm_list_user_0.txt").replace("installer=com.android.vending", "installer=null");
        String forged = dump.replace("    versionName=2.1\n",
            "    versionName=2.1\n    installerPackageName=com.android.vending\n");
        FakeShell sh = new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, forged)
            .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[0], 0), 0, list);
        PackageDumpMath.Reading r = PackageDumpMath.read(sh, 0);
        assertTrue(r.read);
        PackageDumpMath.Pkg notes = pkg(r.packages, "com.exemple.notes");
        assertEquals("com.android.vending", notes.dumpInstaller);
        assertNull(notes.installer);
        assertEquals("unknown", new PackageDumpMath.Row(notes, true).source);
        // The list names an installer the dump does not give, or another one: not confirmed either
        String[] lists = {
            list.replace("com.exemple.notes  installer=null", "com.exemple.notes  installer=com.exemple.boutique"),
            fx("pm_list_user_0.txt").replace("installer=com.android.vending", "installer=com.exemple.boutique"),
        };
        String[] dumps = {dump, fx("dumpsys_package.txt")};
        for (int i = 0; i < lists.length; i++) {
            FakeShell other = new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, dumps[i])
                .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[0], 0), 0, lists[i]);
            PackageDumpMath.Reading o = PackageDumpMath.read(other, 0);
            assertTrue(o.read);
            assertNull(lists[i], pkg(o.packages, "com.exemple.notes").installer);
        }
    }

    @Test
    public void a_list_without_installers_leaves_every_source_unconfirmed() throws JSONException {
        // -i refused by cmd and pm: the list without installers keeps the reading, never the dump's installer
        String plain = fx("pm_list_user_0.txt").replaceAll(" +installer=\\S+", "");
        FakeShell sh = withSystem(new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, fx("dumpsys_package.txt"))
            .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[0], 0), 255, "")
            .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[1], 0), 255, "")
            .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[2], 0), 0, plain), fx("pm_list_system_user_0.txt"));
        PackageDumpMath.Reading r = PackageDumpMath.read(sh, 0);
        assertTrue(r.read);
        PackageDumpMath.Pkg notes = pkg(r.packages, "com.exemple.notes");
        assertNull(notes.installer);
        assertEquals("unknown", new PackageDumpMath.Row(notes, true).source);
        // A system app stays system: the system list confirms the dump's flag
        assertEquals("system", new PackageDumpMath.Row(pkg(r.packages, "com.exemple.systeme"), true).source);
        assertFalse(PackageDumpMath.toJson(r).toString().contains("com.android.vending"));
    }

    @Test
    public void other_user_and_uninstalled_left_out() {
        assertFalse(names(parse(fx("dumpsys_package.txt"), 0).packages()).contains("com.exemple.travail"));
        List<PackageDumpMath.Pkg> work = parse(fx("dumpsys_package.txt"), 10).packages();
        assertEquals(Collections.singletonList("com.exemple.travail"), names(work));
        assertEquals(Collections.singletonList("camera"), work.get(0).defaultGranted);
    }

    @Test
    public void hidden_system_packages_section_ignored() {
        assertFalse(names(parse(fx("dumpsys_package.txt"), 0).packages()).contains("com.exemple.ancien"));
    }

    @Test
    public void install_permissions_ignored() throws JSONException {
        String json = PackageDumpMath.toJson(read(fx("dumpsys_package.txt"))).toString();
        assertFalse(json.contains("INTERNET"));
        assertFalse(json.contains("android.permission"));
    }

    @Test
    public void no_packages_header_is_unread() {
        PackageDumpMath.Parser p = parse(fx("dumpsys_package_refused.txt"), 0);
        assertFalse(p.headerSeen());
        assertTrue(p.packages().isEmpty());
    }

    @Test
    public void interesting_rows() {
        List<PackageDumpMath.Pkg> pkgs = read(fx("dumpsys_package.txt")).packages;
        List<PackageDumpMath.Row> rows = PackageDumpMath.interesting(pkgs, name -> name.equals("com.exemple.notes"));
        List<String> rowNames = new ArrayList<>();
        for (PackageDumpMath.Row r : rows) rowNames.add(r.pkg.name);
        assertEquals(Arrays.asList("com.exemple.agenda", "com.exemple.cache", "com.exemple.outil", "com.exemple.systeme"),
            rowNames);
        assertTrue(rows.get(0).hiddenByGate);
        PackageDumpMath.Row cache = rows.get(1);
        // Hidden on the phone: no app sees it, so the gate is not its cause
        assertFalse(cache.hiddenByGate);
        assertTrue(cache.pkg.hidden);
        assertEquals("unknown", cache.source);
        PackageDumpMath.Row outil = rows.get(2);
        // A system package the gate hides and nothing else flags is a row: the audit folds it into one line
        assertTrue(outil.pkg.system);
        assertTrue(outil.hiddenByGate);
        assertFalse(outil.pkg.hidden);
        assertTrue(outil.defaultGroups.isEmpty());
        PackageDumpMath.Row systeme = rows.get(3);
        assertTrue(systeme.hiddenByGate);
        assertEquals(Arrays.asList("microphone", "location"), systeme.defaultGroups);
        assertEquals("system", systeme.source);
        // Every package visible: only the hidden one and the one granted by default stay
        List<PackageDumpMath.Row> all = PackageDumpMath.interesting(pkgs, name -> true);
        assertEquals(2, all.size());
        assertFalse(all.get(0).hiddenByGate);
    }

    @Test
    public void the_parser_reads_to_the_end_and_stops_on_a_break() {
        PackageDumpMath.Parser p = new PackageDumpMath.Parser(0);
        List<String> fed = new ArrayList<>();
        int code = new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, fx("dumpsys_package.txt"))
            .lines(PackageDumpMath.PACKAGE_DUMP_ARGS, PackageDumpMath.TIMEOUT_MS, line -> {
                fed.add(line);
                return p.line(line);
            });
        assertEquals(0, code);
        // The hidden system packages are read to the end, checked, never kept
        assertEquals("    pkgFlags=[ SYSTEM ]", fed.get(fed.size() - 1));
        assertNull(p.broken());
        assertEquals(5, p.packages().size());
        // A break stops the read: nothing after it is fed
        PackageDumpMath.Parser q = new PackageDumpMath.Parser(0);
        List<String> fedQ = new ArrayList<>();
        String timeout = fx("dumpsys_package.txt").replace("\nHidden system packages:",
            "*** SERVICE 'package' DUMP TIMEOUT (55000ms) EXPIRED ***\nHidden system packages:");
        new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, timeout)
            .lines(PackageDumpMath.PACKAGE_DUMP_ARGS, PackageDumpMath.TIMEOUT_MS, line -> {
                fedQ.add(line);
                return q.line(line);
            });
        assertTrue(fedQ.get(fedQ.size() - 1).startsWith("*** SERVICE"));
        assertFalse(q.line("Hidden system packages:"));
    }

    @Test
    public void bad_numbers_and_carriage_returns_are_read_safely() {
        String dump = "Packages:\r\n  Package [com.exemple.notes] (1):\r\n    appId=99999999999\r\n"
            + "    User 0: installed=true hidden=false\r\n";
        assertNull(parse(dump, 0).broken());
        List<PackageDumpMath.Pkg> pkgs = parse(dump, 0).packages();
        assertEquals(Collections.singletonList("com.exemple.notes"), names(pkgs));
        assertEquals(-1, pkgs.get(0).appId);
    }

    @Test
    public void json_round_trip_keeps_groups_not_permission_names() throws JSONException {
        PackageDumpMath.Reading r = read(fx("dumpsys_package.txt"));
        JSONObject json = PackageDumpMath.toJson(r);
        assertTrue(json.getBoolean("read"));
        assertTrue(json.isNull("error"));
        assertEquals(0, json.getInt("user"));
        PackageDumpMath.Reading back = PackageDumpMath.fromJson(json);
        assertEquals(names(r.packages), names(back.packages));
        PackageDumpMath.Pkg systeme = pkg(back.packages, "com.exemple.systeme");
        assertEquals(Arrays.asList("microphone", "location"), systeme.defaultGranted);
        assertTrue(systeme.system);
        assertNull(pkg(back.packages, "com.exemple.cache").installer);
        assertTrue(pkg(back.packages, "com.exemple.cache").hidden);
        assertTrue(pkg(back.packages, "com.exemple.agenda").sharedUser);
        assertEquals(10052, pkg(back.packages, "com.exemple.outil").appId);
        // A field at its default is left out of the shell's JSON, and read back as that default
        JSONObject notes = json.getJSONArray("packages").getJSONObject(0);
        assertEquals("com.exemple.notes", notes.getString("name"));
        for (String key : new String[] {"system", "hidden", "sharedUser", "defaultGranted", "granted"}) {
            assertFalse(key, notes.has(key));
        }
        PackageDumpMath.Pkg back0 = pkg(back.packages, "com.exemple.notes");
        assertFalse(back0.system);
        assertFalse(back0.hidden);
        assertFalse(back0.sharedUser);
        assertTrue(back0.defaultGranted.isEmpty());
        String noAppId = "{\"read\":true,\"error\":null,\"user\":0,\"packages\":[{\"name\":\"com.exemple.notes\"}]}";
        assertEquals(-1, PackageDumpMath.fromJson(new JSONObject(noAppId)).packages.get(0).appId);
    }

    @Test
    public void two_thousand_packages_fit_under_the_reply_cap() throws JSONException {
        List<PackageDumpMath.Pkg> pkgs = new ArrayList<>();
        for (int i = 0; i < 2_000; i++) {
            PackageDumpMath.Pkg p = new PackageDumpMath.Pkg(String.format("com.exemple.fabricant.paquet%04d", i));
            p.appId = 10_000 + i;
            p.installed = true;
            // Three system packages in four; an app from a store otherwise; one in twenty granted by default
            p.system = i % 4 != 0;
            if (!p.system) p.installer = "com.android.vending";
            if (i % 20 == 0) p.defaultGranted.addAll(Arrays.asList("microphone", "location"));
            pkgs.add(p);
        }
        String json = PackageDumpMath.toJson(new PackageDumpMath.Reading(true, null, 0, pkgs)).toString();
        assertTrue(json.length() + " chars", json.length() < ShellProtocol.MAX_REPLY_CHARS);
    }

    @Test
    public void a_dump_without_this_app_is_incomplete() {
        PackageDumpMath.Reading r = read(fx("dumpsys_package.txt"));
        assertTrue(PackageDumpMath.complete(r, "com.exemple.notes"));
        // The dump always lists the app that reads it: without it, the list stopped short
        assertFalse(PackageDumpMath.complete(r, "com.exemple.absente"));
    }

    @Test
    public void page_json_names_each_row() throws JSONException {
        PackageDumpMath.Reading r = read(fx("dumpsys_package.txt"));
        List<PackageDumpMath.Row> rows = PackageDumpMath.interesting(r.packages, name -> !name.equals("com.exemple.cache"));
        JSONObject page = PackageDumpMath.pageJson(r, true, rows,
            name -> name.equals("com.exemple.systeme") ? "Système" : null, 1234L);
        assertTrue(page.getBoolean("read"));
        assertEquals(1234L, page.getLong("readAt"));
        JSONArray apps = page.getJSONArray("apps");
        assertEquals(2, apps.length());
        JSONObject cache = apps.getJSONObject(0);
        assertEquals("com.exemple.cache", cache.getString("packageName"));
        assertTrue(cache.isNull("label"));
        assertEquals(10124, cache.getInt("uid"));
        assertFalse(cache.getBoolean("hiddenByGate"));
        assertTrue(cache.getBoolean("hiddenOnPhone"));
        assertFalse(cache.getBoolean("sharedUser"));
        assertFalse(cache.has("granted"));
        assertEquals("unknown", cache.getString("source"));
        assertTrue(cache.isNull("installer"));
        JSONObject systeme = apps.getJSONObject(1);
        assertEquals("Système", systeme.getString("label"));
        assertFalse(systeme.getBoolean("hiddenByGate"));
        assertTrue(systeme.getBoolean("system"));
        assertEquals("[\"microphone\",\"location\"]", systeme.getJSONArray("defaultGranted").toString());
        // An incomplete dump reads unread, its rows kept
        assertFalse(PackageDumpMath.pageJson(r, false, rows, name -> null, 1L).getBoolean("read"));
    }

    @Test
    public void the_fixture_reads_whole() {
        PackageDumpMath.Parser p = parse(fx("dumpsys_package.txt"), 0);
        assertNull(p.broken());
        assertTrue(p.closed());
        PackageDumpMath.Reading r = read(fx("dumpsys_package.txt"));
        assertTrue(r.read);
        assertNull(r.error);
        PackageDumpMath.Reading work = PackageDumpMath.read(shell(fx("dumpsys_package.txt"), 10), 10);
        assertTrue(work.read);
        assertEquals(Collections.singletonList("com.exemple.travail"), names(work.packages));
    }

    @Test
    public void a_version_name_with_newlines_cannot_cut_or_forge_the_dump() {
        // A header written alone: the block it cuts has no User line
        assertEquals(PackageDumpMath.ERROR_MALFORMED, read(notesVersion("\nHidden system packages:")).error);
        assertEquals(PackageDumpMath.ERROR_MALFORMED, read(notesVersion("\nShared users:")).error);
        // The same with the block's User lines forged: the real end of the block opens no block
        String cut = notesVersion("\n    User 0: installed=true hidden=false\n    User 10: installed=false\n"
            + "Hidden system packages:");
        assertEquals("header_without_block", parse(cut, 0).broken());
        PackageDumpMath.Reading r = read(cut);
        assertFalse(r.read);
        assertEquals(PackageDumpMath.ERROR_MALFORMED, r.error);
        assertTrue(r.packages.isEmpty());
        // The app that reads the dump forged in it: still unread, wherever the app really sits
        String self = notesVersion("\n    User 0: installed=true hidden=false\n    User 10: installed=false\n"
            + "  Package [com.exemple.lecteur] (1):\n    User 0: installed=true hidden=false\n"
            + "    User 10: installed=false\nHidden system packages:");
        assertFalse(PackageDumpMath.complete(read(self), "com.exemple.lecteur"));
        // A forged block takes the real lines that follow: a package the list does not know
        String ghost = notesVersion("\n    User 0: installed=true hidden=false\n    User 10: installed=false\n"
            + "  Package [com.exemple.fantome] (1):");
        assertNull(parse(ghost, 0).broken());
        assertEquals(PackageDumpMath.ERROR_LIST_MISMATCH, read(ghost).error);
        // A forged block of a real package, which takes the real lines that follow: twice in the dump
        String twice = notesVersion("\n    User 0: installed=true hidden=false\n    User 10: installed=false\n"
            + "  Package [com.exemple.cache] (1):");
        assertEquals("duplicate_package", parse(twice, 0).broken());
        assertEquals(PackageDumpMath.ERROR_MALFORMED, read(twice).error);
        // A forged field the dump gives again, with another value: a hidden app cannot show itself
        String shown = fx("dumpsys_package.txt").replace("    versionName=1.0\n",
            "    versionName=1.0\n    User 0: ceDataInode=4002 installed=true hidden=false\n");
        assertEquals("conflicting_field", parse(shown, 0).broken());
        String flags = notesVersion("\n    pkgFlags=[ SYSTEM ]");
        assertEquals("conflicting_field", parse(flags, 0).broken());
        String appId = notesVersion("\n    appId=10050");
        assertEquals("conflicting_field", parse(appId, 0).broken());
        // A name that is not a package name
        assertEquals("package_name", parse(notesVersion("\n    User 0: installed=true hidden=false\n"
            + "    User 10: installed=false\n  Package [a b] (1):"), 0).broken());
        // The block a forged header cuts short is the first to break
        assertEquals("no_user_line", parse(notesVersion("\n  Package [com.exemple.fantome] (1):"), 0).broken());
    }

    @Test
    public void a_header_in_the_last_block_cannot_forge_its_flags_or_grants() {
        String forged = "\n    pkgFlags=[ SYSTEM HAS_CODE ]\n    User 0: ceDataInode=1 installed=true hidden=false\n"
            + "      runtime permissions:\n"
            + "        android.permission.CAMERA: granted=true, flags=[ GRANTED_BY_DEFAULT ]\n"
            + "    User 10: ceDataInode=0 installed=false\nHidden system packages:";
        // The real end of the block follows the forged header: its pkgFlags= line opens no block
        assertEquals("header_without_block", parse(lastBlock(forged), 0).broken());
        PackageDumpMath.Reading r = withLast(lastBlock(forged));
        assertFalse(r.read);
        assertEquals(PackageDumpMath.ERROR_MALFORMED, r.error);
        // Without a payload, the same block reads: sideloaded, nothing granted by default
        PackageDumpMath.Reading plain = withLast(lastBlock(""));
        assertTrue(plain.read);
        PackageDumpMath.Pkg malin = pkg(plain.packages, "com.exemple.malin");
        assertFalse(malin.system);
        assertTrue(malin.defaultGranted.isEmpty());
        assertEquals("unknown", new PackageDumpMath.Row(malin, true).source);
        // A forged hidden block takes the real end of the block, whose flags lack SYSTEM
        String block = forged + "\n  Package [com.exemple.malin] (1):";
        assertEquals("hidden_not_system", parse(lastBlock(block), 0).broken());
        assertEquals("hidden_not_system", parse(lastBlock(forged + "\n  Package [com.exemple.ancien] (1):"), 0).broken());
        // With SYSTEM forged in it too, the real pkgFlags= line gives the field twice
        assertEquals("conflicting_field", parse(lastBlock(block + "\n    pkgFlags=[ SYSTEM ]"), 0).broken());
        // The real header comes after a forged one: twice
        String twice = fx("dumpsys_package.txt") + "\nHidden system packages:\n  Package [com.exemple.vieux] (1):\n"
            + "    pkgFlags=[ SYSTEM ]\n";
        assertEquals("section_twice", parse(twice, 0).broken());
        // A forged header of the whole dump is not one of this dump
        assertEquals("unexpected_line", parse(lastBlock(forged.replace("Hidden system packages:", "Shared users:")
            + "\n  SharedUser [com.exemple.uid.faux] (1):"), 0).broken());
        // A dump that ends on a header lacks its first block
        String dump = fx("dumpsys_package.txt");
        String last = dump.substring(0, dump.indexOf("\nHidden system packages:") + "\nHidden system packages:\n".length());
        assertEquals("header_without_block", parse(last, 0).broken());
    }

    @Test
    public void a_cut_block_header_after_a_forged_header_breaks_the_reading() {
        // A forged grant, a forged hidden header and a block header cut short, on a dump with no real
        // hidden section: the app's real lines after it must not be skipped as an unopened block
        String forged = "\n    User 0: ceDataInode=1 installed=true hidden=false\n      runtime permissions:\n"
            + "        android.permission.CAMERA: granted=true, flags=[ GRANTED_BY_DEFAULT ]\n"
            + "Hidden system packages:\n  Package [x";
        String withHidden = lastBlock(forged);
        String noHidden = withHidden.substring(0, withHidden.lastIndexOf("\nHidden system packages:")) + "\n";
        assertEquals("header_without_block", parse(noHidden, 0).broken());
        assertFalse(withLast(noHidden).read);
        // The same cut header inside a section breaks too
        assertEquals("package_line", parse(notesVersion("\n  Package [y"), 0).broken());
        String hidden = fx("dumpsys_package.txt").replace("    pkgFlags=[ SYSTEM ]\n",
            "    pkgFlags=[ SYSTEM ]\n  Package [z\n");
        assertEquals("package_line", parse(hidden, 0).broken());
        // A cut shared-user header after the whole dump's header breaks the same way
        String shared = fx("dumpsys_package.txt") + "\nShared users:\n  SharedUser [cut\n    userId=10060\n";
        assertEquals("header_without_block", parse(shared, 0, true).broken());
    }

    @Test
    public void the_whole_dump_reads_its_shared_users_then_leaves_the_rest() {
        String shared = "\nShared users:\n  SharedUser [com.exemple.uid.agenda] (2b3c4d5):\n    userId=10060\n"
            + "\nDexopt state:\n  [com.exemple.notes]\n    path: /data/app/notes/base.apk\n";
        String whole = fx("dumpsys_package.txt") + shared;
        PackageDumpMath.Parser p = parse(whole, 0, true);
        assertNull(p.broken());
        assertTrue(p.closed());
        assertEquals(5, p.packages().size());
        // The packages dump has no such section
        assertEquals("unexpected_line", parse(whole, 0).broken());
        // A known header after the shared users: twice, or out of its order
        assertEquals("section_twice", parse(whole + "Shared users:\n  SharedUser [x] (1):\n", 0, true).broken());
        String dump = fx("dumpsys_package.txt");
        String bare = dump.substring(0, dump.indexOf("\nHidden system packages:") + 1) + shared;
        assertNull(parse(bare, 0, true).broken());
        assertEquals("unexpected_line", parse(bare + "Hidden system packages:\n", 0, true).broken());
        // A forged Shared users: in the last block meets the real one
        String forged = "\n    User 0: ceDataInode=1 installed=true hidden=false\n    User 10: ceDataInode=0 installed=false\n"
            + "Shared users:\n  SharedUser [com.exemple.uid.faux] (1):";
        assertEquals("unexpected_line", parse(lastBlock(forged) + shared, 0, true).broken());
        String noHidden = lastBlock(forged);
        noHidden = noHidden.substring(0, noHidden.lastIndexOf("\nHidden system packages:") + 1) + shared;
        assertEquals("section_twice", parse(noHidden, 0, true).broken());
        // Before the shared users, a header the parser does not know
        String queries = fx("dumpsys_package.txt") + "\nQueries:\n  system apps queryable: false\n" + shared;
        assertEquals("unexpected_line", parse(queries, 0, true).broken());
    }

    @Test
    public void the_system_flag_is_the_one_the_system_list_confirms() {
        PackageDumpMath.Reading r = read(fx("dumpsys_package.txt"));
        assertTrue(r.read);
        assertTrue(pkg(r.packages, "com.exemple.systeme").system);
        assertTrue(pkg(r.packages, "com.exemple.agenda").system);
        assertFalse(pkg(r.packages, "com.exemple.notes").system);
        // A listed package with SYSTEM in the dump only, or in the system list only
        String sys = fx("pm_list_system_user_0.txt");
        String[] lists = {
            sys.replace("package:com.exemple.outil uid:10052\n", ""),
            sys + "package:com.exemple.notes uid:10123\n",
        };
        for (String list : lists) {
            FakeShell sh = withSystem(new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, fx("dumpsys_package.txt"))
                .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[0], 0), 0, fx("pm_list_user_0.txt")), list);
            assertEquals(list, PackageDumpMath.ERROR_LIST_MISMATCH, PackageDumpMath.read(sh, 0).error);
        }
        // No system list: the reading keeps, no package reads system
        FakeShell none = new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, fx("dumpsys_package.txt"))
            .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[0], 0), 0, fx("pm_list_user_0.txt"));
        PackageDumpMath.Reading unconfirmed = PackageDumpMath.read(none, 0);
        assertTrue(unconfirmed.read);
        for (PackageDumpMath.Pkg p : unconfirmed.packages) assertFalse(p.name, p.system);
        assertEquals("unknown", new PackageDumpMath.Row(pkg(unconfirmed.packages, "com.exemple.systeme"), true).source);
        // cmd refused, pm answers
        FakeShell pm = new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, fx("dumpsys_package.txt"))
            .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[0], 0), 0, fx("pm_list_user_0.txt"))
            .on(ShellProtocol.forUser(PackageDumpMath.SYSTEM_LIST_ARGS[0], 0), 255, "")
            .on(ShellProtocol.forUser(PackageDumpMath.SYSTEM_LIST_ARGS[1], 0), 0, sys);
        assertTrue(pkg(PackageDumpMath.read(pm, 0).packages, "com.exemple.systeme").system);
        // A hidden package out of the main list: SYSTEM only when the system list gives it too
        String hiddenSystem = fx("dumpsys_package.txt").replace("    pkgFlags=[ HAS_CODE ]\n    installerPackageName=null\n"
            + "    User 0: ceDataInode=4002", "    pkgFlags=[ SYSTEM HAS_CODE ]\n    installerPackageName=null\n"
            + "    User 0: ceDataInode=4002");
        assertTrue(read(hiddenSystem).read);
        assertFalse(pkg(read(hiddenSystem).packages, "com.exemple.cache").system);
        FakeShell confirmed = withSystem(new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, hiddenSystem)
            .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[0], 0), 0, fx("pm_list_user_0.txt")),
            sys + "package:com.exemple.cache uid:10124\n");
        assertTrue(pkg(PackageDumpMath.read(confirmed, 0).packages, "com.exemple.cache").system);
    }

    @Test
    public void a_fake_header_line_is_unread() {
        String dump = fx("dumpsys_package.txt");
        // Any other line that is not indented breaks the reading
        String other = dump.replace("\nHidden system packages:", "\nQueries:");
        assertEquals("unexpected_line", parse(other, 0).broken());
        assertEquals(PackageDumpMath.ERROR_MALFORMED, read(other).error);
        // dumpsys gave up on the service: its *** SERVICE line breaks the reading, even indented
        String timeout = dump.replace("\nHidden system packages:",
            "*** SERVICE 'package' DUMP TIMEOUT (55000ms) EXPIRED ***\nHidden system packages:");
        assertEquals("service_line", parse(timeout, 0).broken());
        assertEquals(PackageDumpMath.ERROR_MALFORMED, read(timeout).error);
        assertEquals("service_line", parse(notesVersion("\n    *** SERVICE 'x'"), 0).broken());
        // Before the header, such a line breaks nothing: the header has yet to come
        assertNull(parse("*** SERVICE 'x'\n" + dump, 0).broken());
    }

    @Test
    public void a_truncated_dump_is_unread() {
        String dump = fx("dumpsys_package.txt");
        // Cut inside a block, before its User line
        String inBlock = dump.substring(0, dump.indexOf("    User 0: ceDataInode=4003"));
        assertEquals("no_user_line", parse(inBlock, 0).broken());
        assertEquals(PackageDumpMath.ERROR_MALFORMED, read(inBlock).error);
        // Cut between two blocks: the packages after the cut are missing from the dump
        String between = dump.substring(0, dump.indexOf("  Package [com.exemple.agenda]"));
        assertNull(parse(between, 0).broken());
        assertFalse(parse(between, 0).closed());
        assertEquals(PackageDumpMath.ERROR_LIST_MISMATCH, read(between).error);
        // Cut by the shell's deadline
        FakeShell late = new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 124, between);
        assertEquals("timeout", PackageDumpMath.read(late, 0).error);
        // A whole section that ends with the stream, without a header after it, reads
        String noHidden = dump.substring(0, dump.indexOf("\nHidden system packages:") + 1);
        assertTrue(read(noHidden).read);
    }

    @Test
    public void the_dump_is_checked_against_the_package_list() {
        String dump = fx("dumpsys_package.txt");
        // A hidden package is out of the list: it reads
        assertTrue(read(dump).read);
        // No list, or one that does not parse
        assertEquals(PackageDumpMath.ERROR_LIST_UNREAD,
            PackageDumpMath.read(new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, dump), 0).error);
        FakeShell bad = new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, dump)
            .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[0], 0), 0, "Error: no user 0\n");
        assertEquals(PackageDumpMath.ERROR_LIST_UNREAD, PackageDumpMath.read(bad, 0).error);
        // cmd refused, pm answers
        FakeShell pm = new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, dump)
            .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[0], 0), 255, "")
            .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[1], 0), 0, fx("pm_list_user_0.txt"));
        assertTrue(PackageDumpMath.read(pm, 0).read);
        // A listed package the dump lacks, another app id, a package the list does not know
        String list = fx("pm_list_user_0.txt");
        String[][] lists = {
            {list + "package:com.exemple.absente uid:10300\n", PackageDumpMath.ERROR_LIST_MISMATCH},
            {list.replace("uid:10050", "uid:10051"), PackageDumpMath.ERROR_LIST_MISMATCH},
            {list.replace("package:com.exemple.outil  installer=null uid:10052\n", ""),
                PackageDumpMath.ERROR_LIST_MISMATCH},
            {list + "package:com.exemple.notes uid:10123\n", PackageDumpMath.ERROR_LIST_UNREAD},
            // A package hidden on the phone is out of the list: one listed is not hidden
            {list + "package:com.exemple.cache  installer=null uid:10124\n", PackageDumpMath.ERROR_LIST_MISMATCH},
        };
        for (String[] c : lists) {
            FakeShell sh = new FakeShell().on(PackageDumpMath.PACKAGE_DUMP_ARGS, 0, dump)
                .on(ShellProtocol.forUser(PackageDumpMath.LIST_ARGS[0], 0), 0, c[0]);
            assertEquals(c[0], c[1], PackageDumpMath.read(sh, 0).error);
        }
        // An APEX module the dump prints among the packages: known through the APEX list only
        String apex = dump.replace("\nHidden system packages:", "  Package [com.exemple.module] (1):\n"
            + "    pkgFlags=[ SYSTEM ]\n    User 0: installed=true hidden=false\n    User 10: installed=true\n"
            + "\nHidden system packages:");
        assertEquals(PackageDumpMath.ERROR_LIST_MISMATCH, read(apex).error);
        FakeShell withApex = shell(apex, 0)
            .on(ShellProtocol.forUser(PackageDumpMath.APEX_LIST_ARGS[0], 0), 0, "package:com.exemple.module\n");
        PackageDumpMath.Reading r = PackageDumpMath.read(withApex, 0);
        assertTrue(r.read);
        assertTrue(names(r.packages).contains("com.exemple.module"));
    }

    @Test
    public void the_list_parses_names_and_app_ids() {
        assertEquals("{com.exemple.notes=10123, com.exemple.module=-1}",
            String.valueOf(PackageDumpMath.parseList("package:com.exemple.notes uid:1010123,10123\r\n\n"
                + "package:com.exemple.module\n")));
        // With -i, the installer comes between the name and the uid; « null » names none
        java.util.Map<String, PackageDumpMath.Listed> withInstaller = PackageDumpMath.parseList(
            "package:com.exemple.notes  installer=com.android.vending uid:10123\n"
                + "package:com.exemple.outil  installer=null uid:10052\n");
        assertEquals("{com.exemple.notes=10123 com.android.vending, com.exemple.outil=10052}",
            String.valueOf(withInstaller));
        assertEquals("com.android.vending", withInstaller.get("com.exemple.notes").installer);
        assertNull(withInstaller.get("com.exemple.outil").installer);
        assertNull(PackageDumpMath.parseList("package:com.exemple.notes uid:10123 extra\n"));
        assertNull(PackageDumpMath.parseList("package:com.exemple.notes  installer=a b uid:10123\n"));
        assertNull(PackageDumpMath.parseList("package:com.exemple.notes uid:10123  installer=com.android.vending\n"));
        assertNull(PackageDumpMath.parseList("package:com.exemple.notes\rpackage:com.exemple.x uid:1\n"));
        assertTrue(PackageDumpMath.parseList("").isEmpty());
    }
}
