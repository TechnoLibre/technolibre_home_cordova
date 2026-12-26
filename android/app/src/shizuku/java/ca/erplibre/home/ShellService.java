package ca.erplibre.home;

import android.content.Context;
import android.os.Binder;
import android.os.Parcel;
import android.os.RemoteException;

/**
 * The shell service: Shizuku starts it in a process of its own, under the
 * shell's uid, with the APK's code, when {@link ShizukuBridge} binds it.
 * It reads two ints of each transaction, an op and its argument, and
 * answers what {@link ShellProtocol#handle} answers; it reads no string
 * of the app, so the app can only select among the fixed commands of the
 * protocol.
 *
 * <p>Both constructors attach {@link ShellProtocol#DESCRIPTOR}: Shizuku
 * writes the service's interface descriptor into the destroy transaction
 * it sends before replacing or removing a service, and a binder without
 * one would fail that write, leaving the process alive under the shell's
 * uid. The destroy transaction ({@link ShellProtocol#TX_DESTROY}) ends
 * the process without checking the token.
 */
public class ShellService extends Binder {

    /** The constructor Shizuku calls when the class has none taking a Context. */
    public ShellService() {
        attachInterface(null, ShellProtocol.DESCRIPTOR);
    }

    /** The constructor Shizuku calls first, with a context of the shell process. */
    public ShellService(Context ctx) {
        attachInterface(null, ShellProtocol.DESCRIPTOR);
    }

    @Override
    protected boolean onTransact(int code, Parcel data, Parcel reply, int flags) throws RemoteException {
        if (code == ShellProtocol.TX_DESTROY) {
            System.exit(0);
            return true;
        }
        if (code == ShellProtocol.TX_READ) {
            data.enforceInterface(ShellProtocol.DESCRIPTOR);
            int op = data.readInt();
            int arg = data.readInt();
            String out = ShellProtocol.handle(op, arg, new ShellRun());
            if (reply != null) {
                reply.writeNoException();
                reply.writeString(out);
            }
            return true;
        }
        return super.onTransact(code, data, reply, flags);
    }
}
