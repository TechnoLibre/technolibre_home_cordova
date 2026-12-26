package ca.erplibre.home.media;

import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertSame;

import org.junit.After;
import org.junit.Test;

/** Pairing keys handed by JS live in memory only and never print. */
public class TransferKeysTest {

    static TransferKeys.Key key(String server) {
        return new TransferKeys.Key(server, "https://odoo.example.test", "db1", "k-invented", "dev-1", 7L, false, false);
    }

    @After
    public void clear() {
        TransferKeys.clear();
    }

    @Test
    public void put_get_drop() {
        TransferKeys.Key k = key("s1");
        TransferKeys.put(k);
        assertSame(k, TransferKeys.get("s1"));
        assertNull(TransferKeys.get("s2"));
        TransferKeys.drop("s1");
        assertNull(TransferKeys.get("s1"));
        TransferKeys.put(k);
        TransferKeys.clear();
        assertNull(TransferKeys.get("s1"));
    }

    @Test
    public void to_string_masks_the_key() {
        assertFalse(key("s1").toString().contains("k-invented"));
    }
}
