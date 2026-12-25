package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import java.util.Arrays;
import java.util.Collections;
import java.util.List;
import org.junit.Test;

/**
 * FreeSpace: the volume of an external storage tree, read from its
 * document id, and the roots table as a last resort.
 */
public class FreeSpaceTest {

    private static final String EXTERNAL = "com.android.externalstorage.documents";

    private static FreeSpace.Root root(String id, Long bytes) {
        return new FreeSpace.Root(id, bytes);
    }

    @Test
    public void the_longest_matching_root_wins() {
        List<FreeSpace.Root> roots = Arrays.asList(root("primary:", 100L), root("primary:Music", 50L));
        assertEquals(Long.valueOf(50L), FreeSpace.of(roots, "primary:Music/Kids"));
        assertEquals(Long.valueOf(50L), FreeSpace.of(roots, "primary:Music"));
        assertEquals(Long.valueOf(100L), FreeSpace.of(roots, "primary:Musical"));
        assertEquals(Long.valueOf(100L), FreeSpace.of(roots, "primary:"));
    }

    @Test
    public void a_colon_root_prefixes_its_tree() {
        List<FreeSpace.Root> roots = Arrays.asList(root("1234-ABCD:", 7L), root("primary:", 100L));
        assertEquals(Long.valueOf(7L), FreeSpace.of(roots, "1234-ABCD:Albums"));
    }

    @Test
    public void a_single_root_answers_for_an_opaque_id() {
        assertEquals(Long.valueOf(9L), FreeSpace.of(Collections.singletonList(root("0", 9L)), "msf:12"));
    }

    @Test
    public void two_unmatched_roots_answer_unknown() {
        List<FreeSpace.Root> roots = Arrays.asList(root("0", 9L), root("1", 8L));
        assertNull(FreeSpace.of(roots, "msf:12"));
        // A prefix without a separator is no match.
        assertNull(FreeSpace.of(Arrays.asList(root("primary:Mus", 1L), root("x", 2L)), "primary:Music"));
        assertNull(FreeSpace.of(Collections.<FreeSpace.Root>emptyList(), "primary:Music"));
        assertNull(FreeSpace.of(null, "primary:Music"));
        assertNull(FreeSpace.of(Collections.singletonList(root("0", 9L)), null));
    }

    @Test
    public void null_bytes_stay_unknown() {
        List<FreeSpace.Root> roots = Arrays.asList(root("primary:", 100L), root("primary:Music", null));
        assertNull(FreeSpace.of(roots, "primary:Music/Kids"));
        assertNull(FreeSpace.of(Collections.singletonList(root("0", null)), "msf:12"));
        assertEquals(Long.valueOf(100L),
            FreeSpace.of(Arrays.asList(root(null, 5L), root("primary:", 100L)), "primary:Music"));
    }

    @Test
    public void volume_of_external_storage_ids() {
        assertEquals("primary", FreeSpace.volumeOf(EXTERNAL, "primary:Music"));
        assertEquals("primary", FreeSpace.volumeOf(EXTERNAL, "primary:"));
        assertEquals("1234-ABCD", FreeSpace.volumeOf(EXTERNAL, "1234-ABCD:Albums"));
        assertEquals("1234-ABCD", FreeSpace.volumeOf(EXTERNAL, "1234-ABCD:"));
        assertNull(FreeSpace.volumeOf(EXTERNAL, "home:x"));
        assertNull(FreeSpace.volumeOf(EXTERNAL, "1234-abcd:x"));
        assertNull(FreeSpace.volumeOf(EXTERNAL, "../x"));
        assertNull(FreeSpace.volumeOf(EXTERNAL, "1234-ABCDE:x"));
        assertNull(FreeSpace.volumeOf(EXTERNAL, "primary"));
        assertNull(FreeSpace.volumeOf(EXTERNAL, null));
        assertNull(FreeSpace.volumeOf("com.example.docs", "primary:Music"));
        assertNull(FreeSpace.volumeOf(null, "primary:Music"));
    }
}
