package ca.erplibre.home;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * A {@link ShellRunner} that answers from fixtures, by the command joined
 * with spaces: each answer is a code, a standard output and an error
 * stream, the error stream added after the output when the call asks for
 * it, as {@link ShellRun} does. An unknown command answers {@code 127}
 * and nothing. Each call is recorded with its timeout and stderr choice.
 */
final class FakeShell implements ShellRunner {

    /** One recorded call. */
    static final class Call {
        final String command;
        final long timeoutMs;
        final boolean withStderr;

        Call(String command, long timeoutMs, boolean withStderr) {
            this.command = command;
            this.timeoutMs = timeoutMs;
            this.withStderr = withStderr;
        }
    }

    private final Map<String, String[]> answers = new HashMap<>();
    private final Map<String, Boolean> truncated = new HashMap<>();
    final List<Call> calls = new ArrayList<>();

    /** The fixture {@code /shizuku/<name>} of the test resources, as UTF-8. */
    static String fx(String name) {
        try (InputStream in = FakeShell.class.getResourceAsStream("/shizuku/" + name)) {
            if (in == null) throw new IllegalArgumentException("no fixture " + name);
            java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) >= 0) out.write(buf, 0, n);
            return new String(out.toByteArray(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    static String key(String[] argv) {
        return String.join(" ", argv);
    }

    FakeShell on(String[] argv, int code, String out) {
        return on(argv, code, out, "");
    }

    FakeShell on(String[] argv, int code, String out, String err) {
        answers.put(key(argv), new String[] {String.valueOf(code), out, err});
        return this;
    }

    /** Marks the answer of {@code argv} as over the output cap. */
    FakeShell truncated(String[] argv) {
        truncated.put(key(argv), true);
        return this;
    }

    /** The commands run, in order. */
    List<String> commands() {
        List<String> out = new ArrayList<>();
        for (Call c : calls) out.add(c.command);
        return out;
    }

    @Override
    public Result run(String[] argv, long timeoutMs, boolean withStderr) {
        String k = key(argv);
        calls.add(new Call(k, timeoutMs, withStderr));
        String[] a = answers.get(k);
        if (a == null) return new Result(127, "", false);
        String out = withStderr ? a[1] + a[2] : a[1];
        return new Result(Integer.parseInt(a[0]), out, truncated.containsKey(k));
    }
}
