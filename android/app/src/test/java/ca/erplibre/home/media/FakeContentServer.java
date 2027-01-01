package ca.erplibre.home.media;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

import okhttp3.mockwebserver.Dispatcher;
import okhttp3.mockwebserver.MockResponse;
import okhttp3.mockwebserver.RecordedRequest;
import okio.Buffer;

/**
 * A MockWebServer dispatcher serving one track's bytes on the bearer content
 * route as erplibre_mobile_media does without x_sendfile: a Range answers
 * 206 with Content-Range, an ETag of the SHA-256, at most cap bytes. rules
 * replace the next answers; a rule answering null falls back to the default.
 */
final class FakeContentServer extends Dispatcher {

    interface Rule {
        MockResponse answer(FakeContentServer s, long start, long end) throws Exception;
    }

    private static final Pattern RANGE = Pattern.compile("bytes=(\\d+)-(\\d+)");

    volatile byte[] content;
    volatile String sha;
    long trackId = 41;
    long cap = 16_777_216L;
    volatile boolean sendEtag = true;
    final Deque<Rule> rules = new ArrayDeque<>();
    final List<RecordedRequest> requests = new ArrayList<>();
    final List<long[]> ranges = new ArrayList<>();

    FakeContentServer(byte[] content) throws Exception {
        this.content = content;
        this.sha = FakeMediaServer.sha(content, 0, content.length);
    }

    /** A FLAC head then a pattern, size bytes. */
    static byte[] flac(int size) {
        byte[] b = new byte[size];
        b[0] = 'f';
        b[1] = 'L';
        b[2] = 'a';
        b[3] = 'C';
        for (int i = 4; i < size; i++) b[i] = (byte) (i * 131 + 3);
        return b;
    }

    synchronized void on(Rule r) {
        rules.add(r);
    }

    MockResponse partial(long start, long end) {
        end = Math.min(Math.min(end, content.length - 1L), start + cap - 1);
        Buffer body = new Buffer().write(content, (int) start, (int) (end - start + 1));
        MockResponse m = new MockResponse().setResponseCode(206).setHeader("Content-Type", "audio/flac")
            .setHeader("Content-Range", "bytes " + start + "-" + end + "/" + content.length).setBody(body);
        if (sendEtag) m.setHeader("ETag", "\"" + sha + "\"");
        return m;
    }

    MockResponse whole() {
        return new MockResponse().setResponseCode(200).setHeader("Content-Type", "audio/flac")
            .setBody(new Buffer().write(content));
    }

    @Override
    public synchronized MockResponse dispatch(RecordedRequest r) {
        try {
            requests.add(r);
            if (!r.getRequestUrl().encodedPath().equals("/erplibre_mobile_media/api/track/" + trackId + "/content")) {
                return FakeMediaServer.html(404);
            }
            String range = r.getHeader("Range");
            Matcher m = range == null ? null : RANGE.matcher(range);
            long start = 0;
            long end = content.length - 1L;
            if (m != null && m.matches()) {
                start = Long.parseLong(m.group(1));
                end = Long.parseLong(m.group(2));
            }
            ranges.add(new long[] {start, end});
            if (!rules.isEmpty()) {
                MockResponse a = rules.poll().answer(this, start, end);
                if (a != null) return a;
            }
            if (m == null || !m.matches()) return whole();
            return partial(start, end);
        } catch (Exception e) {
            return FakeMediaServer.html(500);
        }
    }
}
