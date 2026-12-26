package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** Retry delays of an unreachable server: doubling from 2 s, capped at a minute, eight tries. */
public class TransferBackoffTest {

    @Test
    public void delays_double_from_two_seconds_to_a_minute() {
        long[] expected = {2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000};
        for (int i = 0; i < expected.length; i++) assertEquals(expected[i], TransferBackoff.delayMs(i + 1));
    }

    @Test
    public void gives_up_after_eight() {
        assertFalse(TransferBackoff.exhausted(8));
        assertTrue(TransferBackoff.exhausted(9));
    }
}
