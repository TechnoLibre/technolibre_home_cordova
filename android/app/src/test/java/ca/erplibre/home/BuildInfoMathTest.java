package ca.erplibre.home;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertTrue;

import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import org.junit.Test;

public class BuildInfoMathTest {

    @Test
    public void switchesOnKeepsTheTrueOnesInOrder() {
        Map<String, Boolean> m = new LinkedHashMap<>();
        m.put("-Pb", true);
        m.put("-Pa", false);
        m.put("-Pc", true);
        m.put("-Pd", null);
        assertEquals(Arrays.asList("-Pb", "-Pc"), BuildInfoMath.switchesOn(m));
        assertEquals(Collections.emptyList(), BuildInfoMath.switchesOn(new LinkedHashMap<>()));
    }

    @Test
    public void buildSwitchesNameEveryGradleSwitch() {
        assertEquals(Arrays.asList(
                "-PlanCleartext", "-PtrustUserCa", "-PsyncTest", "-PcallSpike",
                "-PnoChatRealtime", "-PnoScanService", "-PnoQueryAllPackages", "-PnoHibp",
                "-PnoNfcTransfer", "-PnoShizuku", "-PnoMediaDrop", "-PnoMediaOdoo",
                "BUNDLE_SKIP_WHISPER=1"),
                new ArrayList<>(BuildInfoMath.buildSwitches().keySet()));
    }

    /** The flags read as this build's BuildConfig says: a removal switch is on when its part is off. */
    @Test
    public void buildSwitchesFollowBuildConfig() {
        Map<String, Boolean> m = BuildInfoMath.buildSwitches();
        assertEquals(BuildConfig.LAN_CLEARTEXT, m.get("-PlanCleartext"));
        assertEquals(!BuildConfig.HIBP, m.get("-PnoHibp"));
        assertEquals(!BuildConfig.MEDIA_ODOO, m.get("-PnoMediaOdoo"));
        assertEquals(BuildConfig.SKIP_WHISPER, m.get("BUNDLE_SKIP_WHISPER=1"));
        List<String> on = BuildInfoMath.switchesOn(m);
        assertEquals(BuildConfig.SKIP_WHISPER, on.contains("BUNDLE_SKIP_WHISPER=1"));
    }

    /** build.gradle gives a commit as a full hash or nothing, and a dirty tree only with a commit. */
    @Test
    public void gitFieldsAreAFullHashOrEmpty() {
        String commit = BuildConfig.GIT_COMMIT;
        assertTrue(commit, commit.isEmpty() || commit.matches("[0-9a-f]{40}([0-9a-f]{24})?"));
        if (commit.isEmpty()) {
            assertEquals("", BuildConfig.GIT_BRANCH);
            assertEquals(false, BuildConfig.GIT_DIRTY);
        }
    }
}
