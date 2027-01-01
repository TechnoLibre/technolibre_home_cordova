package ca.erplibre.home.media;

/**
 * What the engines ask the runner between requests: whether the active
 * network allows a transfer (NetworkRule), and whether this job was paused,
 * cancelled or stopped since it started.
 */
interface Gate {
    boolean networkOk(boolean allowMetered);

    boolean stopped(String jobId);
}
