package ca.erplibre.home;

import org.json.JSONException;
import org.json.JSONObject;

/**
 * The protocol between the app and its shell service, the Shizuku user
 * service that runs the APK's code under the shell's uid. A transaction
 * carries the interface token {@link #DESCRIPTOR} and two ints: an op,
 * one of the {@code OP_*} constants, and its argument; the reply carries
 * {@code writeNoException()} then one string, the JSON of the reading.
 * No string of the app reaches the shell: each op runs only the fixed
 * {@code *_ARGS} commands of its parser, the user id of
 * {@link #OP_PACKAGES} written into them as digits ({@link #forUser}), and
 * an unknown op runs nothing.
 *
 * <p>The parsing happens in the shell process, so that only compact JSON
 * crosses the binder, whose buffer of about 1 MB the transactions in
 * flight share. A reply over {@link #MAX_REPLY_CHARS} answers
 * {@code {"error":"too_large"}}; an unknown op {@code bad_op}; any
 * exception or error of an op {@code failed}: none leaves
 * {@link #handle}.
 */
final class ShellProtocol {

    static final String DESCRIPTOR = "ca.erplibre.home.ShellService";
    /** The reading transaction: IBinder.FIRST_CALL_TRANSACTION. */
    static final int TX_READ = 1;
    /** The code Shizuku sends a user service that is not AIDL before it replaces or removes it. */
    static final int TX_DESTROY = 16777115;
    /** The version of the shell service: Shizuku replaces a running service of another version. */
    static final int VERSION = 3;

    /** The open sockets of the phone; argument bit {@link #FLAG_PACKAGES}. */
    static final int OP_PORTS = 1;
    /** With {@link #OP_PORTS}: the package list is read too, to name the app of each uid. */
    static final int FLAG_PACKAGES = 1;
    /** The memory and processor of every process; argument ignored. */
    static final int OP_TOP = 2;
    /**
     * The packages installed for one Android user, read from
     * {@code dumpsys package}; argument the user id, a negative one
     * refused {@code bad_op}.
     */
    static final int OP_PACKAGES = 3;

    /** How long one command may run. */
    static final long TIMEOUT_MS = 30_000;
    /**
     * The place of the Android user id in a command template
     * ({@link #forUser}): the only value of a command that is not written
     * in the source, an int of the transaction, never a string.
     */
    static final String USER = "<user>";
    /**
     * The longest reply: Parcel.writeString writes UTF-16, so 200 000
     * characters are about 400 KB, under half of the process's binder
     * buffer.
     */
    static final int MAX_REPLY_CHARS = 200_000;

    private ShellProtocol() {}

    /** The JSON of {@code op} with {@code arg}, its commands run by {@code run}, or {@code {"error": code}}. */
    static String handle(int op, int arg, ShellRunner run) {
        try {
            String out;
            switch (op) {
                case OP_PORTS:
                    out = PortsMath.toJson(PortsMath.read(run, (arg & FLAG_PACKAGES) != 0)).toString();
                    break;
                case OP_TOP:
                    // Every rank: the app masks the hidden apps first, then keeps TopMath.TOP_N
                    out = TopMath.toJson(TopMath.read(run, Integer.MAX_VALUE)).toString();
                    break;
                case OP_PACKAGES:
                    if (arg < 0) return error("bad_op");
                    out = PackageDumpMath.toJson(PackageDumpMath.read(run, arg)).toString();
                    break;
                default:
                    return error("bad_op");
            }
            return out.length() > MAX_REPLY_CHARS ? error("too_large") : out;
        } catch (Throwable t) {
            return error("failed");
        }
    }

    /**
     * A copy of {@code template} with each {@link #USER} replaced by the
     * decimal digits of {@code user}, which only an int can give.
     *
     * @throws IllegalArgumentException for a negative user, which names nobody
     */
    static String[] forUser(String[] template, int user) {
        if (user < 0) throw new IllegalArgumentException("user " + user);
        String[] out = template.clone();
        String id = Integer.toString(user);
        for (int i = 0; i < out.length; i++) if (USER.equals(out[i])) out[i] = id;
        return out;
    }

    private static String error(String code) {
        try {
            return new JSONObject().put("error", code).toString();
        } catch (JSONException e) {
            return "{\"error\":\"failed\"}";
        }
    }
}
