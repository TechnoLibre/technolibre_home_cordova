package ca.erplibre.home.media;

/**
 * What the drop page tells the phone's screen, from the server's threads.
 * closesAt is the wall-clock time, in ms, at which the page closes unless
 * an upload or a login moves it. stopped is called once, last.
 */
interface DropEvents {

    /** The page listens and nobody has logged in. */
    void waiting(long closesAt);

    /** A browser typed the right code: the only session of this opening exists. */
    void connected(long closesAt);

    /** bytes of the upload name, of size bytes, have arrived. */
    void receiving(String name, long bytes, long size, long closesAt);

    /** The upload name is saved in the album as savedAs. */
    void saved(String name, String savedAs, long size, long closesAt);

    /** The upload name is refused with reason, and nothing of it is kept. */
    void refused(String name, String reason, long closesAt);

    /** The page is closed for reason: no socket listens any more. */
    void stopped(String reason);
}
