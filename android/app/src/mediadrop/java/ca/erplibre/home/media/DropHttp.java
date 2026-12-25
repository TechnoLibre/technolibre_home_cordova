package ca.erplibre.home.media;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.CharacterCodingException;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/**
 * The drop page's HTTP/1.1, one request per connection. Pure Java.
 *
 * read() takes the request line and the headers only, within fixed bounds
 * (MAX_REQUEST_LINE, MAX_HEADER_BYTES, MAX_HEADERS), so a client cannot
 * make the phone buffer an unbounded head; the body stays in the stream for
 * the route to read or drain. A body is framed by Content-Length only:
 * Transfer-Encoding is refused (411), which also rules out the ambiguity of
 * a request carrying both. Header names are lower-cased; a header sent twice
 * is joined with « , », so a doubled Content-Length or Host never matches.
 *
 * answer() writes every answer with Connection: close and the same
 * security headers: a CSP that allows the page's own script and style only
 * (and data: images, for the empty icon link that spares a favicon request),
 * no sniffing, no referrer, no caching, and no cross-origin read. No answer
 * carries an Access-Control-* header, so no other site reads one.
 */
final class DropHttp {

    static final int MAX_REQUEST_LINE = 2_048;
    static final int MAX_HEADER_BYTES = 16_384;
    static final int MAX_HEADERS = 64;
    static final int MAX_JSON_BYTES = 1_024;

    static final String CSP = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; "
            + "img-src 'self' data:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";

    static final String JSON_TYPE = "application/json; charset=utf-8";

    /** Characters a path name may hold raw: what encodeURIComponent leaves, plus the sub-delimiters. */
    private static final String PATH_RAW = "-_.!~*'()+,;=:@$&";

    private DropHttp() {}

    /** A request head; contentLength is -1 when the header is absent. */
    static final class Request {
        final String method;
        final String path;
        final Map<String, String> headers;
        final long contentLength;

        Request(String method, String path, Map<String, String> headers, long contentLength) {
            this.method = method;
            this.path = path;
            this.headers = Collections.unmodifiableMap(headers);
            this.contentLength = contentLength;
        }
    }

    /** A request refused with an HTTP status and a short error code for the JSON answer. */
    static final class Error extends IOException {
        final int status;
        final String code;

        Error(int status, String code) {
            super(status + " " + code);
            this.status = status;
            this.code = code;
        }
    }

    private static Error bad() {
        return new Error(400, "bad_request");
    }

    /**
     * Reads the request line and the headers from in, leaving the body.
     * Throws Error for a head to answer (400, 411) and a plain IOException
     * when the stream ends before the head does: nothing is answered then.
     * The path excludes the query, which no route reads.
     */
    static Request read(InputStream in) throws IOException {
        String line = line(in, MAX_REQUEST_LINE, true);
        String[] parts = line.split(" ", -1);
        if (parts.length != 3) throw bad();
        String method = parts[0];
        if (method.isEmpty() || !method.matches("[A-Z]{1,16}")) throw bad();
        String target = parts[1];
        if (!target.startsWith("/")) throw bad();
        if (!parts[2].equals("HTTP/1.1") && !parts[2].equals("HTTP/1.0")) throw bad();
        int query = target.indexOf('?');
        String path = query >= 0 ? target.substring(0, query) : target;

        Map<String, String> headers = new LinkedHashMap<>();
        int budget = MAX_HEADER_BYTES;
        int count = 0;
        while (true) {
            String h = line(in, budget - 2, false);
            if (h.isEmpty()) break;
            budget -= h.length() + 2;
            if (++count > MAX_HEADERS) throw bad();
            int colon = h.indexOf(':');
            if (colon <= 0) throw bad();
            String name = h.substring(0, colon);
            if (!name.matches("[!#$%&'*+.^_`|~0-9A-Za-z-]+")) throw bad();
            name = name.toLowerCase(Locale.ROOT);
            String value = h.substring(colon + 1).trim();
            String before = headers.get(name);
            headers.put(name, before == null ? value : before + ", " + value);
        }
        if (headers.containsKey("transfer-encoding")) throw new Error(411, "length_required");
        long length = -1;
        String cl = headers.get("content-length");
        if (cl != null) {
            if (!cl.matches("[0-9]{1,18}")) throw bad();
            length = Long.parseLong(cl);
        }
        return new Request(method, path, headers, length);
    }

    /**
     * One line, read byte by byte up to LF, without its CR LF, in
     * ISO-8859-1. A line of more than max bytes, a control byte (but HT) or
     * a CR before the end is refused; a stream that ends first is an
     * IOException. first: an empty line there is refused too.
     */
    private static String line(InputStream in, int max, boolean first) throws IOException {
        StringBuilder b = new StringBuilder();
        boolean cr = false;
        while (true) {
            int c = in.read();
            if (c < 0) throw new EOFException("head cut short");
            if (c == '\n') break;
            if (cr) throw bad();
            if (c == '\r') {
                cr = true;
                continue;
            }
            if ((c < 0x20 && c != '\t') || c == 0x7F) throw bad();
            if (b.length() >= max) throw bad();
            b.append((char) c);
        }
        if (first && b.length() == 0) throw bad();
        return b.toString();
    }

    /**
     * Writes one answer: the status line, the security headers, Content-Type
     * when type is not null, Content-Length, then body (none when null).
     */
    static void answer(OutputStream out, int status, String type, byte[] body) throws IOException {
        byte[] b = body == null ? new byte[0] : body;
        StringBuilder h = new StringBuilder(512);
        h.append("HTTP/1.1 ").append(status).append(' ').append(reason(status)).append("\r\n");
        if (type != null) h.append("Content-Type: ").append(type).append("\r\n");
        h.append("Content-Length: ").append(b.length).append("\r\n");
        h.append("Content-Security-Policy: ").append(CSP).append("\r\n");
        h.append("X-Content-Type-Options: nosniff\r\n");
        h.append("Referrer-Policy: no-referrer\r\n");
        h.append("Cache-Control: no-store\r\n");
        h.append("Cross-Origin-Resource-Policy: same-origin\r\n");
        h.append("Connection: close\r\n\r\n");
        out.write(h.toString().getBytes(StandardCharsets.ISO_8859_1));
        out.write(b);
        out.flush();
    }

    static void json(OutputStream out, int status, JSONObject body) throws IOException {
        answer(out, status, JSON_TYPE, body.toString().getBytes(StandardCharsets.UTF_8));
    }

    private static String reason(int status) {
        switch (status) {
            case 200: return "OK";
            case 201: return "Created";
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 405: return "Method Not Allowed";
            case 409: return "Conflict";
            case 411: return "Length Required";
            case 413: return "Content Too Large";
            case 415: return "Unsupported Media Type";
            case 421: return "Misdirected Request";
            case 429: return "Too Many Requests";
            case 500: return "Internal Server Error";
            default: return "Error";
        }
    }

    /**
     * A file name from one path segment: percent escapes decoded, then the
     * bytes read as strict UTF-8. Null for an empty segment, a malformed or
     * truncated escape, a raw character outside letters, digits and
     * PATH_RAW (a raw « / » included), or bytes that are no valid UTF-8.
     * An escaped « / » decodes: ImportNames.clean keeps only the last part.
     */
    static String decodePathName(String encoded) {
        if (encoded == null || encoded.isEmpty()) return null;
        ByteArrayOutputStream bytes = new ByteArrayOutputStream(encoded.length());
        for (int i = 0; i < encoded.length(); i++) {
            char c = encoded.charAt(i);
            if (c == '%') {
                if (i + 2 >= encoded.length()) return null;
                int hi = Character.digit(encoded.charAt(i + 1), 16);
                int lo = Character.digit(encoded.charAt(i + 2), 16);
                if (hi < 0 || lo < 0) return null;
                bytes.write(hi * 16 + lo);
                i += 2;
            } else if ((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9')
                    || PATH_RAW.indexOf(c) >= 0) {
                bytes.write(c);
            } else {
                return null;
            }
        }
        try {
            return StandardCharsets.UTF_8.newDecoder()
                    .onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT)
                    .decode(ByteBuffer.wrap(bytes.toByteArray()))
                    .toString();
        } catch (CharacterCodingException e) {
            return null;
        }
    }
}
