package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

/** A transfer needs a validated network that is unmetered, or metered with the server's permission. */
public class NetworkRuleTest {

    @Test
    public void the_sixteen_cases() {
        for (int m = 0; m < 16; m++) {
            boolean connected = (m & 1) != 0;
            boolean validated = (m & 2) != 0;
            boolean notMetered = (m & 4) != 0;
            boolean allowMetered = (m & 8) != 0;
            boolean expected = connected && validated && (notMetered || allowMetered);
            assertEquals("case " + m, expected, NetworkRule.allowed(connected, validated, notMetered, allowMetered));
        }
    }
}
