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
 *
 * <p>{@link #lines} reads a long output the same way, line by line, without
 * keeping it.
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
        Process process;
        try {
            process = launch(argv);
        } catch (IOException | RuntimeException e) {
            String message = e.getMessage();
            return new Result(127, message == null ? "" : message, false);
        }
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

    /**
     * Streams the standard output line by line to {@code sink} on a reader
     * thread, keeping no line beyond the one being read, itself cut at
     * {@code maxChars}; the error stream is read and dropped. The deadline,
     * the stream closing and the bounded wait for the readers are those of
     * {@link #run}. A sink that answers false ends the read: the process is
     * destroyed and the call answers {@code 0}. Once the call has answered,
     * the sink gets no more line, a late reader being abandoned under the
     * same lock the sink is called under. What the sink throws is thrown
     * again here, wrapped in an IllegalStateException.
     */
    @Override
    public int lines(String[] argv, long timeoutMs, LineSink sink) {
        long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(timeoutMs);
        Process process;
        try {
            process = launch(argv);
        } catch (IOException | RuntimeException e) {
            return 127;
        }
        CountDownLatch ended = new CountDownLatch(2);
        Lines out = new Lines(process.getInputStream(), sink, maxChars, ended);
        Drain err = new Drain(process.getErrorStream(), 0, ended);
        start(out, "shell-lines");
        start(err, "shell-err");
        try {
            boolean read = out.done.await(remainingNanos(deadline), TimeUnit.NANOSECONDS);
            if (read && (out.stopped || out.failure != null)) {
                out.abandon();
                stop(process, ended);
                if (out.failure != null) throw new IllegalStateException("line sink failed", out.failure);
                return 0;
            }
            Integer code = null;
            if (read && ended.await(remainingNanos(deadline), TimeUnit.NANOSECONDS)) code = exitCode(process, deadline);
            if (code == null) {
                out.abandon();
                stop(process, ended);
                return 124;
            }
            return code;
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            out.abandon();
            stop(process, ended);
            return 124;
        }
    }

    /** Starts {@code argv} with the Android shell's PATH when the inherited one is empty, its input closed. */
    private static Process launch(String[] argv) throws IOException {
        ProcessBuilder builder = new ProcessBuilder(argv);
        Map<String, String> env = builder.environment();
        String path = env.get("PATH");
        if (path == null || path.isEmpty()) env.put("PATH", DEFAULT_PATH);
        Process process = builder.start();
        close(process.getOutputStream());
        return process;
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

    /**
     * Reads one stream line by line, split on "\n" only, and gives each line
     * to the sink, the last one even without its "\n"; a line keeps at most
     * {@code maxChars} characters. The sink is called under {@code lock},
     * which {@link #abandon} takes too, so that no line reaches it after the
     * call has answered. {@code done} counts down once the reader stops:
     * at the end of the stream, when the sink answers false or throws, or
     * when the stream closes under it.
     */
    private static final class Lines implements Runnable {
        private final InputStream in;
        private final LineSink sink;
        private final int maxChars;
        private final CountDownLatch ended;
        final CountDownLatch done = new CountDownLatch(1);
        private final Object lock = new Object();
        private boolean abandoned;
        volatile boolean stopped;
        volatile Throwable failure;

        Lines(InputStream in, LineSink sink, int maxChars, CountDownLatch ended) {
            this.in = in;
            this.sink = sink;
            this.maxChars = maxChars;
            this.ended = ended;
        }

        void abandon() {
            synchronized (lock) {
                abandoned = true;
            }
        }

        /** Gives {@code line} to the sink; false once the read is to end. */
        private boolean give(String line) {
            synchronized (lock) {
                if (abandoned) return false;
                if (sink.line(line)) return true;
                stopped = true;
                return false;
            }
        }

        private void append(StringBuilder line, char[] buf, int from, int to) {
            int n = Math.min(to - from, maxChars - line.length());
            if (n > 0) line.append(buf, from, n);
        }

        @Override
        public void run() {
            char[] buf = new char[8192];
            StringBuilder line = new StringBuilder();
            boolean going = true;
            try (Reader r = new InputStreamReader(in, StandardCharsets.UTF_8)) {
                int n;
                while (going && (n = r.read(buf)) >= 0) {
                    int from = 0;
                    for (int i = 0; i < n && going; i++) {
                        if (buf[i] != '\n') continue;
                        append(line, buf, from, i);
                        going = give(line.toString());
                        line.setLength(0);
                        from = i + 1;
                    }
                    if (going) append(line, buf, from, n);
                }
                if (going && line.length() > 0) give(line.toString());
            } catch (IOException e) {
                // The stream closed under the reader after a timeout: the lines it gave stand
            } catch (RuntimeException | Error e) {
                failure = e;
            } finally {
                done.countDown();
                ended.countDown();
            }
        }
    }
}
