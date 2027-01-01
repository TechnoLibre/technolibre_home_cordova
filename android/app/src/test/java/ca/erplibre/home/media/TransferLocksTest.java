package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

/** The Wi-Fi lock is taken below Android 14 only, where its mode still works. */
public class TransferLocksTest {

    @Test
    public void high_perf_below_34_none_from_34() {
        assertEquals(3, TransferLocks.wifiMode(23));
        assertEquals(3, TransferLocks.wifiMode(33));
        assertEquals(-1, TransferLocks.wifiMode(34));
        assertEquals(-1, TransferLocks.wifiMode(36));
    }
}
