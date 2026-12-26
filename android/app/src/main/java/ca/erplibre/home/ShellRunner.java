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

    /** Takes the lines of a command's output, one at a time; false stops the read. */
    interface LineSink {
        boolean line(String line);
    }

    /**
     * Runs {@code argv} for at most {@code timeoutMs} and gives each line of
     * its standard output to {@code sink}, split on "\n" only, the last
     * line given even without its "\n". Answers the exit code, as
     * {@link #run}; a sink that stops the read ends it with {@code 0}, as it
     * has read what it needed. This default splits the output of
     * {@link #run}; {@link ShellRun} streams it, keeping no line.
     */
    default int lines(String[] argv, long timeoutMs, LineSink sink) {
        Result r = run(argv, timeoutMs, false);
        String[] lines = r.out.split("\n", -1);
        int count = r.out.isEmpty() ? 0 : r.out.endsWith("\n") ? lines.length - 1 : lines.length;
        for (int i = 0; i < count; i++) {
            if (!sink.line(lines[i])) return 0;
        }
        return r.code;
    }
}
