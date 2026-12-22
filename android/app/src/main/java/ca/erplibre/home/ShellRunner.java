package ca.erplibre.home;

/**
 * Runs one command of the shell service and answers its exit code and
 * output. {@link ShellRun} starts a real process; the JUnit tests answer
 * from fixtures. The parsers of the shell readings only see this
 * interface, so every reading runs the same in both.
 */
interface ShellRunner {

    /**
     * The end of a command: its exit code ({@code 124} after a timeout,
     * {@code 127} when the program does not start), its output decoded as
     * UTF-8, and whether a stream went over the output cap.
     */
    final class Result {
        final int code;
        final String out;
        final boolean truncated;

        Result(int code, String out, boolean truncated) {
            this.code = code;
            this.out = out;
            this.truncated = truncated;
        }
    }

    /**
     * Runs {@code argv} for at most {@code timeoutMs}. With
     * {@code withStderr} the error stream follows the standard output in
     * {@link Result#out}; without it the error stream is read and dropped.
     */
    Result run(String[] argv, long timeoutMs, boolean withStderr);
}
