package ca.erplibre.home.call;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import org.junit.Test;

import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;

public class CallSilenceTest {

    /** The table callSilenceParity.test.ts runs through callService.ts isSilenced. */
    private static final String TABLE = "../../src/__tests__/fixtures/call/silence_cases.json";

    private static String text(JSONObject c, String key) throws JSONException {
        return c.isNull(key) ? null : c.getString(key);
    }

    @Test
    public void everyCaseOfTheSharedTableGivesItsAnswer() throws IOException, JSONException {
        JSONArray cases = new JSONArray(new String(Files.readAllBytes(Paths.get(TABLE)), StandardCharsets.UTF_8));
        assertTrue(cases.length() > 20);
        for (int i = 0; i < cases.length(); i++) {
            JSONObject c = cases.getJSONObject(i);
            JSONObject quiet = c.getJSONObject("quiet");
            boolean silent = CallSilence.silenced(text(c, "muteUntilDt"), text(c, "globalMuteUntil"),
                c.getLong("nowMs"), quiet.getBoolean("on"), quiet.getInt("from"), quiet.getInt("to"),
                c.getInt("minuteOfDay"), c.getBoolean("alwaysRing"));
            assertEquals(c.getString("name"), c.getBoolean("silent"), silent);
        }
    }

    @Test
    public void anOdooDateIsItsUtcInstant() {
        assertEquals(1_773_144_000_000L, CallSilence.utcMs("2026-03-10 12:00:00"));
        assertEquals(0L, CallSilence.utcMs("1970-01-01 00:00:00"));
        assertEquals(951_782_400_000L, CallSilence.utcMs("2000-02-29 00:00:00"));
        assertEquals(253_402_300_799_000L, CallSilence.utcMs("9999-12-31 23:59:59"));
    }

    @Test
    public void noDateIsNeverAhead() {
        assertFalse(CallSilence.ahead(null, 0));
        assertFalse(CallSilence.ahead("", 0));
        assertEquals(Long.MIN_VALUE, CallSilence.utcMs("2026-03-10 24:00:01"));
        assertEquals(Long.MIN_VALUE, CallSilence.utcMs("2026-03-32 00:00:00"));
    }
}
