package ca.erplibre.home;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * The Gradle switches a build was made with, as the À propos page names
 * them: each entry maps a switch's command-line spelling to whether the
 * build carries it. Android-free so the JVM unit tests read it.
 */
final class BuildInfoMath {

    private BuildInfoMath() {}

    /** The names mapped to true, in the map's order. */
    static List<String> switchesOn(Map<String, Boolean> switches) {
        List<String> on = new ArrayList<>();
        for (Map.Entry<String, Boolean> e : switches.entrySet()) {
            if (Boolean.TRUE.equals(e.getValue())) on.add(e.getKey());
        }
        return on;
    }

    /**
     * Every switch android/app/build.gradle reads, from this build's
     * BuildConfig: the -P properties (those that remove a part read as the
     * negation of the part's flag) and the BUNDLE_SKIP_WHISPER variable.
     */
    static Map<String, Boolean> buildSwitches() {
        Map<String, Boolean> m = new LinkedHashMap<>();
        m.put("-PlanCleartext", BuildConfig.LAN_CLEARTEXT);
        m.put("-PtrustUserCa", BuildConfig.TRUST_USER_CA);
        m.put("-PsyncTest", BuildConfig.SYNC_TEST);
        m.put("-PcallSpike", BuildConfig.CALL_SPIKE);
        m.put("-PnoChatRealtime", !BuildConfig.CHAT_REALTIME);
        m.put("-PnoScanService", !BuildConfig.SCAN_SERVICE);
        m.put("-PnoQueryAllPackages", !BuildConfig.QUERY_ALL_PACKAGES);
        m.put("-PnoHibp", !BuildConfig.HIBP);
        m.put("-PnoNfcTransfer", !BuildConfig.NFC_TRANSFER);
        m.put("-PnoShizuku", !BuildConfig.SHIZUKU);
        m.put("-PnoMediaDrop", !BuildConfig.MEDIA_DROP);
        m.put("-PnoMediaOdoo", !BuildConfig.MEDIA_ODOO);
        m.put("BUNDLE_SKIP_WHISPER=1", BuildConfig.SKIP_WHISPER);
        return m;
    }
}
