package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.junit.Test;

/** The data routes' URLs keep a path prefix, drop a trailing slash and carry ?db=. */
public class MediaRoutesTest {

    static TransferKeys.Key key(String url, String db) {
        return new TransferKeys.Key("s", url, db, "k-invented", "dev-1", 7L, false, false);
    }

    @Test
    public void builds_api_urls_with_db_and_offset() {
        assertEquals("https://odoo.example.test/erplibre_mobile_media/api/upload/u1?offset=0&db=my%20db",
            MediaRoutes.upload(key("https://odoo.example.test/", "my db"), "u1", 0).toString());
        assertEquals("https://odoo.example.test/erp/erplibre_mobile_media/api/track/41/content?db=db1",
            MediaRoutes.content(key("https://odoo.example.test/erp", "db1"), 41).toString());
        assertEquals("https://odoo.example.test/erp/jsonrpc",
            MediaRoutes.jsonrpc(key("https://odoo.example.test/erp/", "db1")).toString());
    }

    @Test
    public void http_needs_allow_http() {
        assertTrue(MediaRoutes.allowed("https://odoo.example.test", false));
        assertFalse(MediaRoutes.allowed("http://odoo.example.test", false));
        assertTrue(MediaRoutes.allowed("http://odoo.example.test", true));
        assertFalse(MediaRoutes.allowed("ftp://odoo.example.test", true));
        assertFalse(MediaRoutes.allowed("not a url", true));
        assertFalse(MediaRoutes.allowed(null, true));
    }
}
