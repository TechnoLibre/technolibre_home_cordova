package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNotNull;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The drop page served to the computer's browser: one HTML page, its
 * script and its style, no inline code, no external resource, the same
 * keys in French and English, and a script that uploads one file at a time
 * with progress and cancel, after the checks the server applies.
 */
public class DropPageTest {

    private static Set<String> matches(String text, String regex) {
        Set<String> out = new HashSet<>();
        Matcher m = Pattern.compile(regex).matcher(text);
        while (m.find()) out.add(m.group(1));
        return out;
    }

    /** text from the first « from » up to the next « to » after it. */
    private static String between(String text, String from, String to) {
        int start = text.indexOf(from);
        assertTrue(from, start >= 0);
        int end = text.indexOf(to, start + from.length());
        assertTrue(to, end > start);
        return text.substring(start, end);
    }

    private static int count(String text, String part) {
        int n = 0;
        for (int i = text.indexOf(part); i >= 0; i = text.indexOf(part, i + part.length())) n++;
        return n;
    }

    @Test
    public void both_languages_have_every_key() {
        assertEquals(DropPage.FR.keySet(), DropPage.EN.keySet());
        for (String k : DropPage.FR.keySet()) {
            assertFalse(k, DropPage.FR.get(k).isEmpty());
            assertFalse(k, DropPage.EN.get(k).isEmpty());
        }
        Set<String> used = matches(DropPage.html("fr"), "data-t=\"([a-z_]+)\"");
        used.addAll(matches(DropPage.JS, "tr\\(\"([a-z_]+)\""));
        assertTrue(used.size() > 10);
        for (String k : used) assertTrue("missing key " + k, DropPage.FR.containsKey(k));
        for (String reason : new String[] {"not_media", "not_image", "type_mismatch", "name_taken", "too_large",
            "batch_full",
            "no_space", "write_failed", "name_invalid", "cut", "cancelled", "busy", "unreadable"}) {
            assertTrue(reason, DropPage.FR.containsKey("reason_" + reason));
        }
        assertTrue(DropPage.JS.contains("\"fr\":{"));
        assertTrue(DropPage.JS.contains("\"en\":{"));
    }

    @Test
    public void the_page_says_to_compare_the_fingerprint() {
        assertTrue(DropPage.FR.get("fingerprint")
                .contains("Comparez l'empreinte affichée sur le téléphone avant de continuer"));
        assertTrue(DropPage.EN.get("fingerprint")
                .contains("Compare the fingerprint shown on the phone before you continue"));
        assertTrue(DropPage.html("fr").contains("data-t=\"fingerprint\""));
    }

    @Test
    public void the_language_is_the_apps() {
        assertTrue(DropPage.html("en").contains("<html lang=\"en\">"));
        assertTrue(DropPage.html("en-CA").contains("<html lang=\"en\">"));
        assertTrue(DropPage.html("fr").contains("<html lang=\"fr\">"));
        assertTrue(DropPage.html(null).contains("<html lang=\"fr\">"));
        assertTrue(DropPage.html("\"><script>").contains("<html lang=\"fr\">"));
        assertTrue(DropPage.JS.contains("document.documentElement.lang"));
    }

    @Test
    public void the_token_lives_in_session_storage_only() {
        assertTrue(DropPage.JS.contains("sessionStorage"));
        assertFalse(DropPage.JS.contains("localStorage"));
        assertFalse(DropPage.JS.contains("document.cookie"));
        assertTrue(DropPage.JS.contains("\"Authorization\", \"Bearer \" + token"));
    }

    @Test
    public void uploads_are_sequential_puts_with_progress_and_abort() {
        String js = DropPage.JS;
        assertTrue(js.contains("new XMLHttpRequest()"));
        assertTrue(js.contains("open(\"PUT\", \"/api/files/\" + encodeURIComponent("));
        assertTrue(js.contains("upload.onprogress"));
        assertTrue(js.contains(".abort()"));
        assertTrue(js.contains("if (current || closed) return;"));
        assertTrue(js.contains("\"/api/close\""));
        assertTrue(js.contains("\"/api/state\""));
    }

    @Test
    public void only_a_401_ends_the_session() {
        String refresh = between(DropPage.JS, "function refresh()", "function lost(");
        assertTrue(refresh.contains("else if (status === 401) { if (!current) closePage(); }"));
        assertTrue(refresh.contains("else lost(true);"));
        assertEquals(1, count(refresh, "closePage()"));
        String login = between(DropPage.JS, "\"/api/login\"", "function takenOrBare(");
        assertEquals("only the lock closes the page at login", 1, count(login, "closePage()"));
        assertTrue(login.contains("show(msg, tr(\"no_answer\"));"));
        String reload = between(DropPage.JS, "var kept = null;", "})();");
        assertTrue(reload.contains("} else if (status === 401) {"));
        assertEquals(1, count(reload, "removeItem(KEY)"));
        assertTrue(DropPage.html("fr").contains("<p id=\"lost\" class=\"msg\" role=\"status\"></p>"));
    }

    @Test
    public void progress_is_said_once_per_state() {
        String progress = between(DropPage.JS, "upload.onprogress", "xhr.onload");
        assertTrue(progress.contains("item.bar.value = pct;"));
        assertFalse("each progress event leaves the live text alone", progress.contains("mark("));
        assertTrue(DropPage.JS.contains("pct.setAttribute(\"aria-hidden\", \"true\");"));
        assertTrue(DropPage.JS.contains("bar.setAttribute(\"aria-label\", file.name);"));
        assertTrue(DropPage.html("fr").contains("<ul id=\"queue\" aria-live=\"polite\"></ul>"));
    }

    @Test
    public void the_script_checks_each_file_before_sending_it() {
        String js = DropPage.JS;
        assertTrue(js.contains("maxFileBytes"));
        assertTrue(js.contains("maxBatchBytes"));
        assertTrue(js.contains("var RESERVE = " + ImportLimits.RESERVE_BYTES + ";"));
        assertTrue(js.contains("var MAX_FILES = " + ImportLimits.MAX_FILES + ";"));
        for (String reason : new String[] {"\"not_media\"", "\"too_large\"", "\"batch_full\"", "\"no_space\""}) {
            assertTrue(reason, js.contains(reason));
        }
        Set<String> want = new HashSet<>(Arrays.asList("mp3", "m4a", "m4b", "aac", "flac", "ogg", "oga", "opus",
                "wav", "amr", "mka", "mp4", "m4v", "mkv", "webm", "3gp", "mov", "ts"));
        assertEquals(want, new HashSet<>(Arrays.asList(DropPage.EXTENSIONS)));
        assertEquals(new HashSet<>(Arrays.asList(MediaKinds.mediaExtensions())), want);
        for (String ext : DropPage.EXTENSIONS) assertNotNull(ext, MediaKinds.kindOf("x." + ext, null));
        assertTrue(js.contains("var EXT = [\"3gp\", \"aac\", \"amr\""));
    }

    @Test
    public void the_login_kind_says_which_album_receives_and_what_it_takes() {
        String js = DropPage.JS;
        assertTrue(js.contains("info = {album: json.album, kind: json.kind, extensions: json.extensions,"));
        String showDrop = between(js, "function showDrop()", "function refresh()");
        assertTrue(showDrop.contains("tr(photos ? \"album_photos\" : \"album\")"));
        assertTrue(showDrop.contains("tr(photos ? \"choose_photos\" : \"choose\")"));
        assertTrue(showDrop.contains("photos ? \"image/*,.heic,.heif\" : \"audio/*,video/*\""));
        String check = between(js, "function takenOrBare(", "function mark(");
        assertTrue("the login's extensions decide", check.contains("info.extensions"));
        assertTrue(check.contains("info.kind === \"photos\" ? \"not_image\" : \"not_media\""));
        assertTrue(DropPage.FR.get("choose_photos").contains("HEIC"));
        assertTrue(DropPage.EN.get("album_photos").contains("photo album"));
        String html = DropPage.html("en");
        assertTrue(html.contains("<span id=\"album-label\" data-t=\"album\"></span>"));
        assertTrue(html.contains("<span id=\"choose\" data-t=\"choose\"></span>"));
    }

    @Test
    public void nothing_inline_nothing_external() {
        String html = DropPage.html("fr");
        assertTrue(html.startsWith("<!DOCTYPE html>"));
        assertTrue(html.contains("<link rel=\"icon\" href=\"data:,\">"));
        assertTrue(html.contains("<link rel=\"stylesheet\" href=\"/drop.css\">"));
        assertTrue(html.contains("<script src=\"/drop.js\"></script>"));
        assertTrue(html.contains("inputmode=\"numeric\""));
        assertTrue(html.contains("autocomplete=\"one-time-code\""));
        assertTrue(html.contains("type=\"file\" multiple accept=\"audio/*,video/*\""));
        assertFalse(html.contains("style="));
        assertFalse(html.contains(" on"));
        for (String part : new String[] {html, DropPage.JS, DropPage.CSS}) {
            assertFalse(part.contains("http://"));
            assertFalse(part.contains("https://"));
            assertFalse(part.contains("url("));
            assertFalse(part.contains("@import"));
        }
        assertFalse(DropPage.JS.contains("innerHTML"));
        assertFalse(DropPage.JS.contains("eval("));
        assertFalse(DropPage.JS.contains("new Function"));
        assertTrue(DropPage.JS.contains("textContent"));
    }
}
