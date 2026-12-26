package ca.erplibre.home;

import android.content.Context;

import org.json.JSONObject;

/**
 * The Shizuku access of a {@code -PnoShizuku} build: it names no Shizuku
 * class and starts no process, so the APK holds neither the library nor a
 * way to reach the shell. Its static methods are those of the src/shizuku
 * class, which ShizukuMathTest compares: the state reads {@code removed},
 * and a request or a reading fails {@code removed}.
 */
final class ShizukuBridge {

    private ShizukuBridge() {}

    static void init(Context ctx, Runnable onChange) {
    }

    static JSONObject state(Context ctx) {
        return ShizukuMath.stateJson(false, ShizukuMath.STATUS_REMOVED, null, null);
    }

    static void request(Context ctx) throws ShizukuMath.Failure {
        throw new ShizukuMath.Failure(ShizukuMath.STATUS_REMOVED);
    }

    static String call(Context ctx, int op, int arg) throws ShizukuMath.Failure {
        throw new ShizukuMath.Failure(ShizukuMath.STATUS_REMOVED);
    }

    static void release() {
    }
}
