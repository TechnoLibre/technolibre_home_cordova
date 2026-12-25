package ca.erplibre.home.media;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;
import static org.junit.Assert.fail;

import org.json.JSONObject;
import org.junit.Test;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.Locale;

/**
 * The drop page's HTTP/1.1 reader and writer: bounded request heads,
 * lower-case header names, Transfer-Encoding refused, strict UTF-8 path
 * names, and the security headers on every answer.
 */
public class DropHttpTest {

    private static ByteArrayInputStream in(String s) {
        return new ByteArrayInputStream(s.getBytes(StandardCharsets.ISO_8859_1));
    }

    private static String repeat(char c, int n) {
        StringBuilder b = new StringBuilder(n);
        for (int i = 0; i < n; i++) b.append(c);
        return b.toString();
    }

    private static void assertRefused(String request, int status, String code) {
        try {
            DropHttp.read(in(request));
            fail("refused expected for " + request.substring(0, Math.min(40, request.length())));
        } catch (DropHttp.Error e) {
            assertEquals(status, e.status);
            assertEquals(code, e.code);
        } catch (IOException e) {
            fail("DropHttp.Error expected, got " + e);
        }
    }

    @Test
    public void reads_a_request_and_lowercases_headers() throws IOException {
        DropHttp.Request r = DropHttp.read(in(
                "PUT /api/files/01%20Intro.mp3?x=1 HTTP/1.1\r\n"
                + "Host: 192.0.2.10:8743\r\n"
                + "Content-Type:  audio/mpeg \r\n"
                + "AUTHORIZATION: Bearer abc\r\n"
                + "Content-Length: 12\r\n"
                + "\r\n"
                + "body"));
        assertEquals("PUT", r.method);
        assertEquals("/api/files/01%20Intro.mp3", r.path);
        assertEquals("192.0.2.10:8743", r.headers.get("host"));
        assertEquals("audio/mpeg", r.headers.get("content-type"));
        assertEquals("Bearer abc", r.headers.get("authorization"));
        assertEquals(12L, r.contentLength);

        DropHttp.Request get = DropHttp.read(in("GET / HTTP/1.1\nHost: 192.0.2.10:8743\n\n"));
        assertEquals("GET", get.method);
        assertEquals("/", get.path);
        assertEquals(-1L, get.contentLength);
    }

    @Test
    public void refuses_oversized_lines_headers_and_counts() throws IOException {
        String head = "GET /";
        String line = head + repeat('a', DropHttp.MAX_REQUEST_LINE - head.length() - " HTTP/1.1".length());
        assertEquals(DropHttp.MAX_REQUEST_LINE, (line + " HTTP/1.1").length());
        DropHttp.read(in(line + " HTTP/1.1\r\nHost: h\r\n\r\n"));
        assertRefused(line + "a HTTP/1.1\r\nHost: h\r\n\r\n", 400, "bad_request");

        // One header line of exactly MAX_HEADER_BYTES, its CRLF included, passes; one byte more is refused.
        String name = "X-Pad: ";
        String fits = name + repeat('p', DropHttp.MAX_HEADER_BYTES - name.length() - 2);
        DropHttp.read(in("GET / HTTP/1.1\r\n" + fits + "\r\n\r\n"));
        assertRefused("GET / HTTP/1.1\r\n" + fits + "p\r\n\r\n", 400, "bad_request");

        StringBuilder many = new StringBuilder("GET / HTTP/1.1\r\n");
        for (int i = 0; i < DropHttp.MAX_HEADERS; i++) many.append("X-H").append(i).append(": v\r\n");
        DropHttp.read(in(many + "\r\n"));
        assertRefused(many + "X-More: v\r\n\r\n", 400, "bad_request");

        assertRefused("GET /\r\n\r\n", 400, "bad_request");
        assertRefused("GET / HTTP/2\r\n\r\n", 400, "bad_request");
        assertRefused("GET x HTTP/1.1\r\n\r\n", 400, "bad_request");
        assertRefused("GET / HTTP/1.1\r\nNo colon\r\n\r\n", 400, "bad_request");
        assertRefused("PUT /x HTTP/1.1\r\nContent-Length: 1e3\r\n\r\n", 400, "bad_request");
        assertRefused("PUT /x HTTP/1.1\r\nContent-Length: 1\r\nContent-Length: 2\r\n\r\n", 400, "bad_request");
        assertRefused("GET / HTTP/1.1\r\nX: a\u0001b\r\n\r\n", 400, "bad_request");
    }

    @Test
    public void a_head_cut_short_is_an_io_error() {
        try {
            DropHttp.read(in("GET / HTTP/1.1\r\nHost: h\r\n"));
            fail("a head without its blank line is incomplete");
        } catch (DropHttp.Error e) {
            fail("a cut head is no HTTP error to answer: " + e.status);
        } catch (IOException expected) {
            // The connection is closed without an answer.
        }
    }

    @Test
    public void transfer_encoding_is_length_required() {
        assertRefused("PUT /api/files/a.mp3 HTTP/1.1\r\nTransfer-Encoding: chunked\r\n\r\n",
                411, "length_required");
        assertRefused("PUT /api/files/a.mp3 HTTP/1.1\r\nContent-Length: 4\r\nTransfer-Encoding: chunked\r\n\r\n",
                411, "length_required");
    }

    @Test
    public void path_names_decode_strictly() {
        assertNull(DropHttp.decodePathName("%E9"));
        assertNull(DropHttp.decodePathName("%C3"));
        assertNull(DropHttp.decodePathName("%G1.mp3"));
        assertNull(DropHttp.decodePathName("a%2"));
        assertNull(DropHttp.decodePathName("a b.mp3"));
        assertNull(DropHttp.decodePathName("a/b.mp3"));
        assertNull(DropHttp.decodePathName(""));
        assertEquals("01 Intro.mp3", DropHttp.decodePathName("01%20Intro.mp3"));
        assertEquals("Été.mp3", DropHttp.decodePathName("%C3%89t%C3%A9.mp3"));
        assertEquals("a+b (1)!'~*.mp3", DropHttp.decodePathName("a+b%20(1)!'~*.mp3"));
        assertEquals("../../x", DropHttp.decodePathName("..%2F..%2Fx"));
        assertEquals("x", ImportNames.clean(DropHttp.decodePathName("..%2F..%2Fx")));
    }

    private static String answered(int status, String type, byte[] body) throws IOException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        DropHttp.answer(out, status, type, body);
        return new String(out.toByteArray(), StandardCharsets.ISO_8859_1);
    }

    @Test
    public void every_answer_has_the_security_headers_and_closes() throws Exception {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        DropHttp.json(out, 401, new JSONObject().put("error", "unauthorized"));
        String[] answers = {
            answered(200, "text/html; charset=utf-8", "<p>x</p>".getBytes(StandardCharsets.UTF_8)),
            answered(404, null, null),
            new String(out.toByteArray(), StandardCharsets.ISO_8859_1),
        };
        for (String a : answers) {
            int end = a.indexOf("\r\n\r\n");
            assertTrue(a, end > 0);
            String head = a.substring(0, end);
            assertTrue(head, head.startsWith("HTTP/1.1 "));
            assertTrue(head, head.contains("\r\nContent-Security-Policy: default-src 'none'; script-src 'self'; "
                    + "style-src 'self'; connect-src 'self'; img-src 'self' data:; form-action 'none'; "
                    + "frame-ancestors 'none'; base-uri 'none'\r\n"));
            assertTrue(head, head.contains("\r\nX-Content-Type-Options: nosniff"));
            assertTrue(head, head.contains("\r\nReferrer-Policy: no-referrer"));
            assertTrue(head, head.contains("\r\nCache-Control: no-store"));
            assertTrue(head, head.contains("\r\nCross-Origin-Resource-Policy: same-origin"));
            assertTrue(head, head.contains("\r\nConnection: close"));
            assertFalse(head, head.toLowerCase(Locale.ROOT).contains("access-control-"));
            int length = Integer.parseInt(head.replaceAll("(?s).*\r\nContent-Length: (\\d+).*", "$1"));
            assertEquals(a.length() - end - 4, length);
        }
        assertTrue(answers[0].startsWith("HTTP/1.1 200 OK\r\n"));
        assertTrue(answers[0].contains("\r\nContent-Type: text/html; charset=utf-8\r\n"));
        assertTrue(answers[1].startsWith("HTTP/1.1 404 Not Found\r\n"));
        assertTrue(answers[2].startsWith("HTTP/1.1 401 Unauthorized\r\n"));
        assertTrue(answers[2].contains("\r\nContent-Type: application/json; charset=utf-8\r\n"));
        assertTrue(answers[2].endsWith("{\"error\":\"unauthorized\"}"));
    }
}
