package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Set;
import org.junit.Test;

/**
 * ImportNames: the name an imported file or a new album is saved under.
 * Incoming names are cleaned, typed album names are refused rather than
 * changed, and a taken name gets a suffix compared without case.
 */
public class ImportNamesTest {

    private static final MediaSniff.Type MP3 = new MediaSniff.Type("mp3", MediaSniff.Family.AUDIO);
    private static final MediaSniff.Type FLAC = new MediaSniff.Type("flac", MediaSniff.Family.AUDIO);
    private static final MediaSniff.Type MP4 = new MediaSniff.Type("mp4", MediaSniff.Family.EITHER);
    private static final MediaSniff.Type TS = new MediaSniff.Type("ts", MediaSniff.Family.VIDEO);

    private static int bytes(String s) {
        return s.getBytes(StandardCharsets.UTF_8).length;
    }

    private static String repeat(String s, int n) {
        StringBuilder b = new StringBuilder();
        for (int i = 0; i < n; i++) b.append(s);
        return b.toString();
    }

    /** Whether s holds a high surrogate without its low half, or the reverse. */
    private static boolean hasLoneSurrogate(String s) {
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (Character.isHighSurrogate(c)) {
                if (i + 1 >= s.length() || !Character.isLowSurrogate(s.charAt(i + 1))) return true;
                i++;
            } else if (Character.isLowSurrogate(c)) {
                return true;
            }
        }
        return false;
    }

    @Test
    public void constants_have_their_exact_values() {
        assertEquals(240, ImportNames.MAX_NAME_BYTES);
        assertEquals(240, ImportNames.MAX_FOLDER_BYTES);
        assertEquals(999, ImportNames.MAX_SUFFIX);
        assertEquals(".erplibre-part-", ImportNames.PART_PREFIX);
    }

    @Test
    public void clean_takes_the_last_segment_and_replaces_fat_characters() {
        assertEquals("01_ Intro_.mp3", ImportNames.clean("C:\\Users\\x\\01: Intro?.mp3"));
        assertEquals("c.flac", ImportNames.clean("a/b/c.flac"));
        assertEquals("x_y.ogg", ImportNames.clean("x\u0007y.ogg"));
        assertEquals("a_b_c_d_e_f_.wav", ImportNames.clean("a\"b*c<d>e|f\u007f.wav"));
        assertEquals("tab_.mp3", ImportNames.clean("tab\t.mp3"));
        assertEquals("x_.mp3", ImportNames.clean("x\u0000.mp3"));
        assertNull(ImportNames.clean(null));
        assertNull(ImportNames.clean("dir/"));
    }

    @Test
    public void clean_never_gives_a_hidden_or_empty_name() {
        assertEquals("mp3", ImportNames.clean("..mp3"));
        assertNull(ImportNames.clean("...."));
        assertEquals("x.wav", ImportNames.clean("  .x.wav "));
        assertEquals("x.wav", ImportNames.clean("x.wav. . "));
        assertNull(ImportNames.clean(""));
        assertNull(ImportNames.clean("   "));
        assertEquals(ImportNames.PART_PREFIX.substring(1) + "ab", ImportNames.clean(ImportNames.PART_PREFIX + "ab"));
    }

    @Test
    public void clean_cuts_at_240_bytes_keeping_the_extension_and_pairs() {
        String cut = ImportNames.clean(repeat("é", 250) + ".flac");
        assertTrue(cut, bytes(cut) <= 240);
        assertTrue(cut, cut.endsWith(".flac"));
        assertEquals(repeat("é", 117) + ".flac", cut);

        // 'a' then 4-byte emoji: a byte cut at 236 would fall inside a pair.
        String emoji = "\uD83D\uDE00";
        String pairs = ImportNames.clean("a" + repeat(emoji, 100) + ".mp3");
        assertTrue(pairs, bytes(pairs) <= 240);
        assertTrue(pairs, pairs.endsWith(".mp3"));
        assertTrue(pairs, !hasLoneSurrogate(pairs));
        assertEquals("a" + repeat(emoji, 58) + ".mp3", pairs);

        // No extension: the whole name is cut, whole pairs only.
        String bare = ImportNames.clean(repeat(emoji, 70));
        assertEquals(repeat(emoji, 60), bare);

        // An extension over 16 characters is not kept as one.
        String longExt = ImportNames.clean(repeat("a", 230) + "." + repeat("b", 17));
        assertEquals(240, bytes(longExt));
        assertTrue(longExt, longExt.startsWith(repeat("a", 230) + ".b"));

        // A cut that ends on a dot or a space leaves no trailing one.
        String trailing = ImportNames.clean(repeat("a", 239) + " " + repeat("b", 5));
        assertEquals(repeat("a", 239), trailing);

        String fits = repeat("a", 236) + ".mp3";
        assertEquals(fits, ImportNames.clean(fits));
    }

    @Test
    public void clean_normalizes_to_nfc() {
        assertEquals("\u00e9.mp3", ImportNames.clean("e\u0301.mp3"));
    }

    @Test
    public void clean_replaces_a_lone_surrogate() {
        assertEquals("a_.mp3", ImportNames.clean("a\uD83D.mp3"));
        assertEquals("a_.mp3", ImportNames.clean("a\uDE00.mp3"));
    }

    @Test
    public void folder_name_refuses_rather_than_changes() {
        String[] refused = {
            null, "", "  ", ".hidden", ".", "..", "a/b", "a\\b", "Mozart:Requiem", "Why?", "a*b",
            "a\"b", "a<b", "a>b", "a|b", "tab\there", "bell\u0007", "del\u007f", "a\uD83D",
            repeat("a", 241), repeat("\u97f3", 100),
        };
        for (String name : refused) {
            assertNull(String.valueOf(name), ImportNames.folderName(name));
        }
        assertEquals(repeat("a", 240), ImportNames.folderName(repeat("a", 240)));
        assertEquals(repeat("\u97f3", 80), ImportNames.folderName(repeat("\u97f3", 80)));
        assertEquals("Album A", ImportNames.folderName(" Album A "));
        assertEquals("\u00e9t\u00e9", ImportNames.folderName("e\u0301te\u0301"));
    }

    @Test
    public void typed_appends_the_sniffed_extension_or_refuses_a_contradiction() {
        assertEquals("memo.mp3", ImportNames.typed("memo", MP3));
        assertEquals("clip.mp4", ImportNames.typed("clip.mp4", MP4));
        assertEquals("song.m4a", ImportNames.typed("song.m4a", MP4));
        assertNull(ImportNames.typed("song.mp3", TS));
        assertNull(ImportNames.typed("film.mkv", FLAC));
        assertEquals("song.MP3", ImportNames.typed("song.MP3", MP3));
        assertEquals("page.html.mp3", ImportNames.typed("page.html", MP3));
        assertEquals("list.m3u.mp3", ImportNames.typed("list.m3u", MP3));
        assertNull(ImportNames.typed(null, MP3));
        assertNull(ImportNames.typed("memo", null));

        String full = repeat("a", 240);
        String typed = ImportNames.typed(full, FLAC);
        assertEquals(repeat("a", 235) + ".flac", typed);
        assertEquals(240, bytes(typed));
    }

    @Test
    public void fold_compares_without_case_or_composition() {
        assertEquals(ImportNames.fold("\u00c9t\u00e9.MP3"), ImportNames.fold("E\u0301te\u0301.mp3"));
        assertEquals("song.mp3", ImportNames.fold("Song.MP3"));
        assertNull(ImportNames.fold(null));
    }

    @Test
    public void unique_keeps_both_without_case() {
        Set<String> taken = new HashSet<>();
        taken.add(ImportNames.fold("Song.mp3"));
        assertEquals("song (2).MP3", ImportNames.unique("song.MP3", taken));
        assertEquals("Other.mp3", ImportNames.unique("Other.mp3", taken));
    }

    @Test
    public void a_batch_of_twins_keeps_every_one() {
        Set<String> taken = new HashSet<>();
        String[] expected = {"a.mp3", "a (2).mp3", "a (3).mp3"};
        for (String want : expected) {
            String saved = ImportNames.unique("a.mp3", taken);
            assertEquals(want, saved);
            taken.add(ImportNames.fold(saved));
        }
    }

    @Test
    public void unique_gives_up_after_999() {
        Set<String> taken = new HashSet<>();
        taken.add(ImportNames.fold("a.mp3"));
        for (int n = 2; n <= 998; n++) taken.add(ImportNames.fold("a (" + n + ").mp3"));
        assertEquals("a (999).mp3", ImportNames.unique("a.mp3", taken));
        taken.add(ImportNames.fold("a (999).mp3"));
        assertNull(ImportNames.unique("a.mp3", taken));
    }

    @Test
    public void a_name_without_extension_suffixes_at_its_end() {
        Set<String> taken = new HashSet<>();
        taken.add(ImportNames.fold("Intro"));
        assertEquals("Intro (2)", ImportNames.unique("Intro", taken));
        taken.add(ImportNames.fold(".only"));
        assertEquals(".only (2)", ImportNames.unique(".only", taken));
        taken.add(ImportNames.fold("a.b.ogg"));
        assertEquals("a.b (2).ogg", ImportNames.unique("a.b.ogg", taken));
    }
}
