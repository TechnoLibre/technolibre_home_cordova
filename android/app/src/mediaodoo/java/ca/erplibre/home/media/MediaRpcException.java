package ca.erplibre.home.media;

import org.json.JSONObject;

/**
 * A JSON-RPC call to Odoo that did not answer a result. KEY_REFUSED is
 * Odoo's AccessDenied (the pairing key was refused); CODE carries the
 * contract's code from error.data.context, with that context; UNREACHABLE
 * is a network failure; HTTP an answer whose status is not 200 (status
 * holds it); PROTOCOL an answer that is not the expected JSON;
 * HTTP_REFUSED a cleartext URL the policy refuses, before any request or
 * by the network security config. The message holds the kind, the code
 * and the status only: never a key, a URL or a body.
 */
final class MediaRpcException extends Exception {

    enum Kind { KEY_REFUSED, CODE, UNREACHABLE, HTTP, PROTOCOL, HTTP_REFUSED }

    final Kind kind;
    final String code;
    final JSONObject context;
    final int status;

    MediaRpcException(Kind kind, String code, JSONObject context, int status) {
        super(kind + (code != null ? " " + code : "") + (status != 0 ? " " + status : ""));
        this.kind = kind;
        this.code = code;
        this.context = context != null ? context : new JSONObject();
        this.status = status;
    }

    static MediaRpcException of(Kind kind) {
        return new MediaRpcException(kind, null, null, 0);
    }
}
