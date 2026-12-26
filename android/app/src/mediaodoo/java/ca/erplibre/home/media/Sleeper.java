package ca.erplibre.home.media;

/** Waits between tries; tests record the waits instead. */
interface Sleeper {
    void sleep(long ms) throws InterruptedException;
}
