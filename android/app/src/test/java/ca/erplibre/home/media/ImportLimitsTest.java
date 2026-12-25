package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertNull;

import org.junit.Test;

/**
 * ImportLimits: the bounds of one import, checked in a fixed order so the
 * code the person reads names the first bound the file crosses.
 */
public class ImportLimitsTest {

    @Test
    public void refuse_order_and_bounds() {
        assertEquals(4_294_967_295L, ImportLimits.MAX_FILE_BYTES);
        assertEquals(17_179_869_184L, ImportLimits.MAX_BATCH_BYTES);
        assertEquals(536_870_912L, ImportLimits.RESERVE_BYTES);
        assertEquals(500, ImportLimits.MAX_FILES);
        assertEquals(65_536, ImportLimits.BUFFER_BYTES);
        assertEquals(250L, ImportLimits.PROGRESS_EVERY_MS);

        assertEquals("too_large", ImportLimits.refuse(ImportLimits.MAX_FILE_BYTES + 1, 0, null));
        assertNull(ImportLimits.refuse(ImportLimits.MAX_FILE_BYTES, 0, null));
        assertEquals("batch_full", ImportLimits.refuse(1L, ImportLimits.MAX_BATCH_BYTES, null));
        assertNull(ImportLimits.refuse(1L, ImportLimits.MAX_BATCH_BYTES - 1, null));
        assertEquals("no_space", ImportLimits.refuse(10L, 0, ImportLimits.RESERVE_BYTES + 9L));
        assertNull(ImportLimits.refuse(10L, 0, ImportLimits.RESERVE_BYTES + 10L));
        assertEquals("no_space", ImportLimits.refuse(0L, 0, 0L));
        assertNull(ImportLimits.refuse(null, 0, 0L));
        assertNull(ImportLimits.refuse(null, ImportLimits.MAX_BATCH_BYTES, 0L));

        // The first bound crossed is the one answered.
        assertEquals("too_large",
            ImportLimits.refuse(ImportLimits.MAX_FILE_BYTES + 1, ImportLimits.MAX_BATCH_BYTES, 0L));
        assertEquals("batch_full", ImportLimits.refuse(10L, ImportLimits.MAX_BATCH_BYTES, 0L));
    }
}
