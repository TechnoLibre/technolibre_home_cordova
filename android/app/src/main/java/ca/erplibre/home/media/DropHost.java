package ca.erplibre.home.media;

/**
 * An open drop page, as the phone's screen sees it: where the computer
 * reaches it, the code that unlocks it, and the fingerprint of the
 * certificate it serves, which the person compares with the browser's.
 */
interface DropHost {

    /** {@code https://<Wi-Fi IPv4>:<port>/} */
    String url();

    /** The 6-digit code, spent by the first login; null when the page takes no login. */
    String code();

    /** SHA-256 of the served certificate's DER, upper-case hex pairs joined by ':'. */
    String fingerprint();

    /** Closes the listening socket and every connection; later calls do nothing. */
    void stop(String reason);
}
