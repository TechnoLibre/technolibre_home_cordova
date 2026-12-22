package ca.erplibre.home;

import java.io.Closeable;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * Runs a command of the shell service as a child process, in pure Java so
 * that the JUnit tests run it on the host. The standard output and the
 * error stream are read apart, each on its own daemon thread, decoded as
 * UTF-8 with an invalid byte replaced by U+FFFD; each keeps at most
 * {@code maxChars} characters, the rest is read and dropped and the result
 * reads {@code truncated}.
 *
 * <p>The calling thread waits for both readers until the deadline, then for
 * the exit code. At the deadline it destroys the process, closes its
 * three streams and waits for the readers {@link #READER_JOIN_MS} more:
 * a grandchild that keeps a pipe open (a {@code sh -c} whose background
 * job outlives it) leaves its reader blocked, and the call abandons it
 * rather than wait past the deadline. A timeout answers {@code 124}
 * {@code "timeout"}, a program that does not start {@code 127}, as a
 * shell does. Only API 1 calls of {@link Process} serve: the exit code is
 * polled with {@code exitValue()} once the readers have ended.
 */
final class ShellRun implements ShellRunner {

    /** The characters each stream keeps: 4 Mi, well above a package list or a socket table. */
    static final int MAX_OUTPUT_CHARS = 4 << 20;
    /** How long the readers may still run once the process is destroyed. */
    static final long READER_JOIN_MS = 500;
    /** The PATH of the Android shell, set when the inherited one is empty. */
    static final String DEFAULT_PATH = "/product/bin:/apex/com.android.runtime/bin:/apex/com.android.art/bin"
        + ":/system_ext/bin:/system/bin:/system/xbin:/odm/bin:/vendor/bin:/vendor/xbin";
    /** The interval between two reads of the exit code of a process whose streams have closed. */
    private static final long EXIT_POLL_MS = 10;

    private final int maxChars;

    ShellRun() {
        this(MAX_OUTPUT_CHARS);
    }

    ShellRun(int maxChars) {
        this.maxChars = maxChars;
    }

    @Override
    public Result run(String[] argv, long timeoutMs, boolean withStderr) {
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs);
        ProcessBuilder builder = new ProcessBuilder(argv);
        Process process;
        try {
            Map<String, String> env = builder.environment();
            String path = env.get("PATH");
            if (path == null || path.isEmpty()) env.put("PATH", DEFAULT_PATH);
            process = builder.start();
        } catch (IOException | RuntimeException e) {
            String message = e.getMessage();
            return new Result(127, message == null ? "" : message, false);
        }
        close(process.getOutputStream());
        CountDownLatch ended = new CountDownLatch(2);
        Drain out = new Drain(process.getInputStream(), maxChars, ended);
        Drain err = new Drain(process.getErrorStream(), maxChars, ended);
        start(out, "shell-out");
        start(err, "shell-err");
        try {
            Integer code = null;
            if (ended.await(remainingNanos(deadline), TimeUnit.NANOSECONDS)) code = exitCode(process, deadline);
            if (code == null) {
                stop(process, ended);
                return new Result(124, "timeout", false);
            }
            String text = withStderr ? out.text() + err.text() : out.text();
            return new Result(code, text, out.truncated || (withStderr && err.truncated));
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            stop(process, ended);
            return new Result(124, "timeout", false);
        }
    }

    private static long remainingNanos(long deadline) {
        return Math.max(0, deadline - System.nanoTime());
    }

    /** The exit code, polled until the deadline; null when the process still runs then. */
    private static Integer exitCode(Process process, long deadline) throws InterruptedException {
        while (true) {
            try {
                return process.exitValue();
            } catch (IllegalThreadStateException running) {
                if (remainingNanos(deadline) == 0) return null;
                Thread.sleep(EXIT_POLL_MS);
            }
        }
    }

    /** Destroys the process, closes its streams and gives the readers {@link #READER_JOIN_MS} to end. */
    private static void stop(Process process, CountDownLatch ended) {
        process.destroy();
        close(process.getInputStream());
        close(process.getErrorStream());
        close(process.getOutputStream());
        try {
            ended.await(READER_JOIN_MS, TimeUnit.MILLISECONDS);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private static void close(Closeable c) {
        try {
            c.close();
        } catch (IOException ignored) {
            // A stream already closed by the process's end
        }
    }

    private static void start(Runnable drain, String name) {
        Thread t = new Thread(drain, name);
        t.setDaemon(true);
        t.start();
    }

    /**
     * Reads one stream to its end: the first {@code maxChars} characters are
     * kept, the rest only sets {@code truncated}. {@link #text} and
     * {@code truncated} are read once {@code ended} has counted this reader
     * down.
     */
    private static final class Drain implements Runnable {
        private final InputStream in;
        private final int maxChars;
        private final CountDownLatch ended;
        private final StringBuilder kept = new StringBuilder();
        volatile boolean truncated;

        Drain(InputStream in, int maxChars, CountDownLatch ended) {
            this.in = in;
            this.maxChars = maxChars;
            this.ended = ended;
        }

        @Override
        public void run() {
            char[] buf = new char[8192];
            try (Reader r = new InputStreamReader(in, StandardCharsets.UTF_8)) {
                int n;
                while ((n = r.read(buf)) >= 0) {
                    int room = maxChars - kept.length();
                    if (n > room) truncated = true;
                    if (room > 0) kept.append(buf, 0, Math.min(n, room));
                }
            } catch (IOException e) {
                // The stream closed under the reader after a timeout: what it read stays unused
            } finally {
                ended.countDown();
            }
        }

        String text() {
            return kept.toString();
        }
    }
}
