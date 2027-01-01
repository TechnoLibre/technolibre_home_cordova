package ca.erplibre.home.media;

import okhttp3.HttpUrl;

/**
 * The URLs the transfer engines call on a paired Odoo: /jsonrpc and the
 * bearer data routes of erplibre_mobile_media, which need ?db= because no
 * session cookie selects the database. A trailing slash of the server URL
 * is dropped and a path prefix is kept. allowed takes https, and http only
 * when the app's policy allows it for this server.
 */
final class MediaRoutes {

    private static final String API = "erplibre_mobile_media/api";

    private MediaRoutes() {}

    static boolean allowed(String url, boolean allowHttp) {
        if (url == null) return false;
        HttpUrl u = HttpUrl.parse(url.trim());
        if (u == null) return false;
        return "https".equals(u.scheme()) || ("http".equals(u.scheme()) && allowHttp);
    }

    static HttpUrl jsonrpc(TransferKeys.Key k) {
        return base(k).addPathSegment("jsonrpc").build();
    }

    static HttpUrl upload(TransferKeys.Key k, String upload, long offset) {
        return base(k).addPathSegments(API + "/upload").addPathSegment(upload)
            .addQueryParameter("offset", Long.toString(offset)).addQueryParameter("db", k.db).build();
    }

    static HttpUrl content(TransferKeys.Key k, long trackId) {
        return base(k).addPathSegments(API + "/track").addPathSegment(Long.toString(trackId))
            .addPathSegment("content").addQueryParameter("db", k.db).build();
    }

    private static HttpUrl.Builder base(TransferKeys.Key k) {
        String url = k.url.trim();
        while (url.endsWith("/")) url = url.substring(0, url.length() - 1);
        HttpUrl u = HttpUrl.parse(url + "/");
        if (u == null) throw new IllegalArgumentException("bad url");
        return u.newBuilder();
    }
}
