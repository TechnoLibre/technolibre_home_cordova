package ca.erplibre.home.streamdeck;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Build;

/**
 * Reports the phone's screen going on and off (ACTION_SCREEN_ON and
 * ACTION_SCREEN_OFF), which the app's page visibility does not tell: a
 * page is hidden as well when another app takes the screen. The deck is
 * dimmed with the screen, not with the page. It also reports the user
 * unlocking the phone (ACTION_USER_PRESENT, sent once the keyguard is
 * gone), after which the deck shows its private surfaces again. Only the
 * system sends these broadcasts, which a receiver registered at run time
 * and not exported still gets. The owner calls attach and detach; the
 * listener runs on the main thread.
 */
final class ScreenWatch {

    interface Listener {
        void screen(boolean on);

        /** The user unlocked the phone: the keyguard is gone. */
        void userPresent();
    }

    private final Listener listener;
    private BroadcastReceiver receiver;

    ScreenWatch(Listener listener) {
        this.listener = listener;
    }

    /** TRUE for ACTION_SCREEN_ON, FALSE for ACTION_SCREEN_OFF, null for any other action. */
    static Boolean screenOn(String action) {
        if (Intent.ACTION_SCREEN_ON.equals(action)) return Boolean.TRUE;
        if (Intent.ACTION_SCREEN_OFF.equals(action)) return Boolean.FALSE;
        return null;
    }

    /** Whether action is ACTION_USER_PRESENT. */
    static boolean userPresent(String action) {
        return Intent.ACTION_USER_PRESENT.equals(action);
    }

    /** Registers the receiver; nothing when it is registered already. */
    synchronized void attach(Context ctx) {
        if (receiver != null) return;
        IntentFilter f = new IntentFilter();
        f.addAction(Intent.ACTION_SCREEN_ON);
        f.addAction(Intent.ACTION_SCREEN_OFF);
        f.addAction(Intent.ACTION_USER_PRESENT);
        receiver = new BroadcastReceiver() {
            @Override
            public void onReceive(Context context, Intent intent) {
                String action = intent == null ? null : intent.getAction();
                Boolean on = screenOn(action);
                if (on != null) listener.screen(on);
                else if (userPresent(action)) listener.userPresent();
            }
        };
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            ctx.registerReceiver(receiver, f, Context.RECEIVER_NOT_EXPORTED);
        } else {
            ctx.registerReceiver(receiver, f);
        }
    }

    /** Unregisters the receiver; nothing when none is registered. */
    synchronized void detach(Context ctx) {
        if (receiver == null) return;
        try {
            ctx.unregisterReceiver(receiver);
        } catch (IllegalArgumentException ignored) {
            // already unregistered by the system
        }
        receiver = null;
    }
}
