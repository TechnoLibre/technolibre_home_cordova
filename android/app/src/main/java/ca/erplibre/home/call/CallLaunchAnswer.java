package ca.erplibre.home.call;

/**
 * The Answer of a call notification that created the app's activity, kept
 * for the page's boot (callPlugin.ts takeLaunchAnswer), which then joins
 * the call before the rest of its start. One answer at a time, taken once;
 * only the call native code still holds counts.
 */
final class CallLaunchAnswer {

    private String callId;

    /** Keeps callId (null keeps nothing), replacing an answer not taken yet. */
    synchronized void keep(String callId) {
        this.callId = callId;
    }

    /** The kept answer when it is the call held now (current), else null; nothing is kept after. */
    synchronized String take(String current) {
        String kept = callId;
        callId = null;
        return kept != null && kept.equals(current) ? kept : null;
    }
}
