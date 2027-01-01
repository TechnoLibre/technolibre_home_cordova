package ca.erplibre.home.media;

/**
 * Whether a transfer may use the active network: it must be connected and
 * validated (a captive portal is not), and unmetered, unless the person
 * allowed mobile data for that server. No Android type.
 */
final class NetworkRule {

    private NetworkRule() {}

    static boolean allowed(boolean connected, boolean validated, boolean notMetered, boolean allowMetered) {
        return connected && validated && (notMetered || allowMetered);
    }
}
