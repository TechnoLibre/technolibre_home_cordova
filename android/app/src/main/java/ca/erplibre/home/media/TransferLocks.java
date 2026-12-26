package ca.erplibre.home.media;

/**
 * Which Wi-Fi lock the transfer service holds while a job runs.
 * WIFI_MODE_FULL_HIGH_PERF (3) keeps the radio awake with the screen off
 * below Android 14; from API 34 that mode is deprecated and has no effect,
 * so no Wi-Fi lock is taken (-1) and the partial wake lock alone keeps the
 * transfer going. No Android type.
 */
final class TransferLocks {

    static final int WIFI_MODE_FULL_HIGH_PERF = 3;
    static final int NONE = -1;

    private static final int INERT_FROM_SDK = 34;

    private TransferLocks() {}

    static int wifiMode(int sdk) {
        return sdk >= INERT_FROM_SDK ? NONE : WIFI_MODE_FULL_HIGH_PERF;
    }
}
