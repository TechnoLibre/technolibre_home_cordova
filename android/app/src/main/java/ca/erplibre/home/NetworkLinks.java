package ca.erplibre.home;

import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.List;

/**
 * The interfaces of the phone and their addresses, read in the app
 * process through {@link NetworkInterface}, which needs no permission, for
 * the exposure of a link-local socket and the kind of a remote host
 * ({@link PortsMath#links}). An interface list that cannot be read, or
 * that Java answers as null, gives {@link PortsMath.Links#UNREAD}: a
 * link-local socket then reads of unknown exposure, never local.
 */
final class NetworkLinks {

    private NetworkLinks() {}

    static PortsMath.Links read() {
        List<PortsMath.IfAddr> out = new ArrayList<>();
        try {
            Enumeration<NetworkInterface> all = NetworkInterface.getNetworkInterfaces();
            if (all == null) return PortsMath.Links.UNREAD;
            for (NetworkInterface ni : Collections.list(all)) {
                for (InterfaceAddress ia : ni.getInterfaceAddresses()) {
                    InetAddress a = ia.getAddress();
                    if (a == null) continue;
                    out.add(new PortsMath.IfAddr(ni.getName(), a.getHostAddress(), ia.getNetworkPrefixLength()));
                }
            }
        } catch (SocketException | RuntimeException e) {
            return PortsMath.Links.UNREAD;
        }
        return PortsMath.links(out);
    }
}
