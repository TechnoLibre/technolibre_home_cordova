package ca.erplibre.home.media;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import android.Manifest;

import android.content.Context;
import android.database.Cursor;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.NetworkRequest;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;
import android.util.Log;

import ca.erplibre.home.BuildConfig;
import ca.erplibre.home.WifiLink;

import org.json.JSONObject;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.net.Inet4Address;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Opens and closes the drop page, through which a computer on the same
 * Wi-Fi sends files from its browser to one album: audio and video files
 * to a music or video album, or photos to the phone's photo album
 * « Pictures/ERPLibre » (MediaStorePhotos).
 *
 * The page opens only on the person's tap (start), one at a time (busy).
 * start({target, lang}) checks, on the bridge thread: a build that carries
 * the server (removed otherwise, before anything else), then the target.
 * A music or video album is checked as MediaImportPlugin checks it (a tree
 * held with read and write, an album's relPath or a new album's name:
 * uri_not_allowed, folder_invalid). The photo album, {photos: true}, needs
 * no grant from Android 10; below, WRITE_EXTERNAL_STORAGE is asked first
 * and its refusal rejects storage_denied. Then, on the worker thread: a
 * Wi-Fi network with an IPv4 address (WifiLink.read, not_wifi otherwise);
 * whether a VPN runs, which opens the page all the same and answers vpn:
 * true, since a VPN may keep the computer from reaching the address; the
 * album folder (denied, gone, failed); then DropServers.open on that Wi-Fi
 * address only. It resolves {url, code, fingerprint, ssid, album, relPath,
 * kind, closesAt, maxFileBytes, maxBatchBytes, freeBytes, vpn}, kind
 * being DropSink.KIND_MEDIA or KIND_PHOTOS.
 *
 * The page's events reach JavaScript as dropState {state, name?, savedAs?,
 * bytes?, size?, reason?, received, closesAt}, received counting the files
 * saved; the server sends receiving at most every
 * ImportLimits.PROGRESS_EVERY_MS. stopped comes once, last.
 *
 * The page stops on stop() (closed_by_phone), when the app leaves the
 * foreground (left_app: Owl unmounts nothing when the app goes to the
 * background, and Android may freeze a background process whose kernel
 * still accepts connections that nobody answers), when its Wi-Fi network
 * is lost or loses the page's address (wifi_lost), when the plugin is
 * destroyed, and on the server's own reasons (idle, too_many_codes,
 * closed_by_page, failed). Openings and stops run on one worker thread,
 * never the main one: closing TLS sockets may wait on the network, and a
 * stop asked during an opening runs once that opening is done. A new
 * album folder that ends empty is deleted.
 */
@CapacitorPlugin(
    name = "MediaDrop",
    permissions = {
        @Permission(alias = MediaDropPlugin.STORAGE, strings = { Manifest.permission.WRITE_EXTERNAL_STORAGE }),
    }
)
public class MediaDropPlugin extends Plugin {

    /** Permission alias of WRITE_EXTERNAL_STORAGE, asked for the photo album below API 29 only. */
    static final String STORAGE = "storage";

    static final String STOP_CLOSED_BY_PHONE = "closed_by_phone";
    static final String STOP_LEFT_APP = "left_app";
    static final String STOP_WIFI_LOST = "wifi_lost";

    private static final String TAG = "MediaDropPlugin";

    /** Thread of the openings and the stops. */
    private final ExecutorService worker = Executors.newSingleThreadExecutor();

    /** The page opening or open, null when none. */
    private final AtomicReference<Opening> current = new AtomicReference<>();

    /** {available}: whether this build carries the page's server. */
    @PluginMethod
    public void available(PluginCall call) {
        JSObject answer = new JSObject();
        answer.put("available", BuildConfig.MEDIA_DROP && DropServers.AVAILABLE);
        call.resolve(answer);
    }

    /** Opens the page, see the class comment. */
    @PluginMethod
    public void start(PluginCall call) {
        if (!(BuildConfig.MEDIA_DROP && DropServers.AVAILABLE)) {
            call.reject("removed", "removed");
            return;
        }
        JSObject target = call.getObject("target");
        if (target == null) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        if (target.optBoolean("photos", false)) {
            startPhotos(call);
            return;
        }
        String rootUri = MediaImportPlugin.stringOf(target, "rootUri");
        String relPath = MediaImportPlugin.stringOf(target, "relPath");
        String newAlbum = MediaImportPlugin.stringOf(target, "newAlbum");
        if (rootUri == null || rootUri.isEmpty() || (relPath == null) == (newAlbum == null)) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        if (!MediaImportPlugin.writeTrees(getContext()).tree(rootUri)) {
            call.reject(MediaUris.NOT_ALLOWED, MediaUris.NOT_ALLOWED);
            return;
        }
        String album = null;
        if (newAlbum != null) {
            album = ImportNames.folderName(newAlbum);
            if (album == null) {
                call.reject("folder_invalid", "folder_invalid");
                return;
            }
        }
        String lang = "en".equals(call.getString("lang")) ? "en" : "fr";
        Opening opening = new Opening();
        if (!current.compareAndSet(null, opening)) {
            call.reject("busy", "busy");
            return;
        }
        String newName = album;
        try {
            worker.execute(() -> open(call, opening, Uri.parse(rootUri), relPath, newName, lang));
        } catch (RejectedExecutionException e) {
            current.compareAndSet(opening, null);
            call.reject("MediaDrop: stopped", "failed", e);
        }
    }

    /** The photo album's start: the storage grant below API 29, then the page. */
    private void startPhotos(PluginCall call) {
        if (Build.VERSION.SDK_INT < MediaStorePhotos.SCOPED_SDK && getPermissionState(STORAGE) != PermissionState.GRANTED) {
            requestPermissionForAlias(STORAGE, call, "storageAnswered");
            return;
        }
        openPhotos(call);
    }

    /** Android's answer to the storage grant: storage_denied, or the page. */
    @PermissionCallback
    private void storageAnswered(PluginCall call) {
        if (getPermissionState(STORAGE) != PermissionState.GRANTED) {
            call.reject("storage_denied", "storage_denied");
            return;
        }
        openPhotos(call);
    }

    private void openPhotos(PluginCall call) {
        String lang = "en".equals(call.getString("lang")) ? "en" : "fr";
        Opening opening = new Opening();
        if (!current.compareAndSet(null, opening)) {
            call.reject("busy", "busy");
            return;
        }
        try {
            worker.execute(() -> open(call, opening, null, null, null, lang));
        } catch (RejectedExecutionException e) {
            current.compareAndSet(opening, null);
            call.reject("MediaDrop: stopped", "failed", e);
        }
    }

    /**
     * Runs on the worker: the Wi-Fi, the VPN, the album folder, then the
     * server. root null is the photo album, whose folder MediaStorePhotos
     * makes at the first photo. Any refusal frees the place and rejects; a
     * new album folder created for a page that did not open is deleted.
     */
    private void open(PluginCall call, Opening opening, Uri root, String relPath, String newAlbum, String lang) {
        Context ctx = getContext();
        WifiLink link = WifiLink.read(ctx);
        if (link == null) {
            current.compareAndSet(opening, null);
            call.reject("not_wifi", "not_wifi");
            return;
        }
        boolean vpn = WifiLink.vpnActive(ctx);
        AlbumWriter writer = null;
        AlbumWriter.Folder folder = null;
        DropSink sink;
        String savedPath;
        if (root == null) {
            sink = new PhotoSink(new PhotoWriter(new MediaStorePhotos(ctx, Build.VERSION.SDK_INT)),
                MediaStorePhotos.ALBUM);
            savedPath = MediaStorePhotos.ALBUM;
        } else {
            try {
                writer = new AlbumWriter(ctx.getContentResolver(), root);
                folder = newAlbum != null ? writer.newAlbum(newAlbum) : writer.album(relPath);
            } catch (SecurityException e) {
                refuse(call, opening, "denied");
                return;
            } catch (FileNotFoundException | IllegalArgumentException e) {
                refuse(call, opening, "gone");
                return;
            } catch (IOException | RuntimeException e) {
                refuse(call, opening, "failed");
                return;
            }
            sink = new AlbumSink(writer, folder, albumName(root, folder.relPath));
            savedPath = folder.relPath;
        }
        opening.link = link;
        opening.writer = writer;
        opening.folder = folder;
        DropHost host;
        try {
            host = DropServers.open(new DropServers.Config(link.address, lang, System.currentTimeMillis()), sink,
                opening);
        } catch (IOException | RuntimeException e) {
            Log.w(TAG, "open: " + e.getClass().getSimpleName());
            host = null;
        }
        if (host == null) {
            if (writer != null) writer.dropIfEmpty(folder);
            refuse(call, opening, "failed");
            return;
        }
        opening.host = host;
        watchWifi(opening);
        JSObject answer = new JSObject();
        answer.put("url", host.url());
        answer.put("code", host.code());
        answer.put("fingerprint", host.fingerprint());
        answer.put("ssid", link.ssid == null ? JSONObject.NULL : link.ssid);
        answer.put("album", sink.album());
        answer.put("relPath", savedPath);
        answer.put("kind", sink.kind());
        answer.put("closesAt", opening.closesAt.get());
        answer.put("maxFileBytes", ImportLimits.MAX_FILE_BYTES);
        answer.put("maxBatchBytes", ImportLimits.MAX_BATCH_BYTES);
        Long free = sink.freeBytes();
        answer.put("freeBytes", free == null ? JSONObject.NULL : free);
        answer.put("vpn", vpn);
        call.resolve(answer);
    }

    private void refuse(PluginCall call, Opening opening, String code) {
        current.compareAndSet(opening, null);
        call.reject(code, code);
    }

    /** The album's name on the page: its relPath, or the root folder's own name for relPath "". */
    private String albumName(Uri tree, String relPath) {
        if (!relPath.isEmpty()) return relPath;
        Uri doc = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
        String[] columns = {DocumentsContract.Document.COLUMN_DISPLAY_NAME};
        try (Cursor c = getContext().getContentResolver().query(doc, columns, null, null, null)) {
            if (c != null && c.moveToFirst() && !c.isNull(0)) return c.getString(0);
        } catch (RuntimeException e) {
            // a provider that refuses the query: the page shows no name
        }
        return "";
    }

    /**
     * Stops the opening's page when its Wi-Fi network is lost or no longer
     * holds the page's address. Without the callback the page still stops
     * on idle: a lost network leaves its socket unreachable.
     */
    private void watchWifi(Opening opening) {
        ConnectivityManager cm = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return;
        ConnectivityManager.NetworkCallback watch = new ConnectivityManager.NetworkCallback() {
            @Override
            public void onLost(Network network) {
                if (network.equals(opening.link.network)) stopLater(opening, STOP_WIFI_LOST);
            }

            @Override
            public void onLinkPropertiesChanged(Network network, LinkProperties lp) {
                if (network.equals(opening.link.network) && !holds(lp, opening.link.address)) {
                    stopLater(opening, STOP_WIFI_LOST);
                }
            }
        };
        try {
            cm.registerNetworkCallback(
                new NetworkRequest.Builder().addTransportType(NetworkCapabilities.TRANSPORT_WIFI).build(), watch);
            opening.watch = watch;
            opening.connectivity = cm;
        } catch (RuntimeException e) {
            Log.w(TAG, "wifi watch: " + e.getClass().getSimpleName());
        }
        // A page stopped before the callback was set must not keep it
        if (opening.ended.get()) opening.unwatch();
    }

    private static boolean holds(LinkProperties lp, Inet4Address address) {
        for (LinkAddress la : lp.getLinkAddresses()) {
            if (address.equals(la.getAddress())) return true;
        }
        return false;
    }

    /** Stops the page that is opening or open, on the worker; none is no error. */
    @PluginMethod
    public void stop(PluginCall call) {
        try {
            worker.execute(() -> {
                stopCurrent(STOP_CLOSED_BY_PHONE);
                call.resolve();
            });
        } catch (RejectedExecutionException e) {
            call.resolve();
        }
    }

    /** Runs on the worker: the opening, if any, is done, so its host is set or the place is free. */
    private void stopCurrent(String reason) {
        Opening opening = current.get();
        DropHost host = opening == null ? null : opening.host;
        if (host != null) host.stop(reason);
    }

    /** Stops opening's page on the worker, unless another page replaced it. */
    private void stopLater(Opening opening, String reason) {
        try {
            worker.execute(() -> {
                DropHost host = opening.host;
                if (current.get() == opening && host != null) host.stop(reason);
            });
        } catch (RejectedExecutionException e) {
            // the plugin is destroyed: its stop already closed the page
        }
    }

    /** The app left the foreground: the page closes, see the class comment. */
    @Override
    protected void handleOnStop() {
        try {
            worker.execute(() -> stopCurrent(STOP_LEFT_APP));
        } catch (RejectedExecutionException e) {
            // the plugin is destroyed: its stop already closed the page
        }
        super.handleOnStop();
    }

    @Override
    protected void handleOnDestroy() {
        try {
            worker.execute(() -> stopCurrent(STOP_LEFT_APP));
        } catch (RejectedExecutionException e) {
            // already destroyed
        }
        worker.shutdown();
        super.handleOnDestroy();
    }

    /** Sends one dropState event; a bridge already gone drops it. */
    private void emit(JSObject state) {
        try {
            notifyListeners("dropState", state);
        } catch (RuntimeException e) {
            Log.w(TAG, "dropState: " + e.getClass().getSimpleName());
        }
    }

    /** The album the page writes into, through the checks of a phone import. */
    private static final class AlbumSink implements DropSink {
        private final AlbumWriter writer;
        private final AlbumWriter.Folder folder;
        private final String album;

        AlbumSink(AlbumWriter writer, AlbumWriter.Folder folder, String album) {
            this.writer = writer;
            this.folder = folder;
            this.album = album;
        }

        @Override
        public String album() {
            return album;
        }

        @Override
        public Long freeBytes() {
            try {
                return writer.freeBytes();
            } catch (RuntimeException e) {
                return null;
            }
        }

        @Override
        public AlbumWriter.Saved save(String name, InputStream in, long size, ImportCopy.Bound b,
                                      AtomicBoolean cancelled, ImportCopy.Progress p)
                throws AlbumWriter.ImportException {
            return writer.write(folder, name, in, size, b, cancelled, p);
        }
    }

    /**
     * One opening: what it binds to, its server once open, and the events
     * it forwards. The fields set by open are written on the worker before
     * the host, which the volatile host publishes to the other threads.
     */
    private final class Opening implements DropEvents {
        WifiLink link;
        AlbumWriter writer;
        AlbumWriter.Folder folder;
        volatile DropHost host;
        volatile ConnectivityManager connectivity;
        volatile ConnectivityManager.NetworkCallback watch;
        final AtomicBoolean ended = new AtomicBoolean();
        final AtomicLong closesAt = new AtomicLong();
        final AtomicInteger received = new AtomicInteger();

        private JSObject state(String state, long at) {
            closesAt.set(at);
            JSObject o = new JSObject();
            o.put("state", state);
            o.put("received", received.get());
            o.put("closesAt", at);
            return o;
        }

        @Override
        public void waiting(long at) {
            emit(state("waiting", at));
        }

        @Override
        public void connected(long at) {
            emit(state("connected", at));
        }

        @Override
        public void receiving(String name, long bytes, long size, long at) {
            JSObject o = state("receiving", at);
            o.put("name", name);
            o.put("bytes", bytes);
            o.put("size", size);
            emit(o);
        }

        @Override
        public void saved(String name, String savedAs, long size, long at) {
            received.incrementAndGet();
            JSObject o = state("saved", at);
            o.put("name", name);
            o.put("savedAs", savedAs);
            o.put("size", size);
            emit(o);
        }

        @Override
        public void refused(String name, String reason, long at) {
            JSObject o = state("refused", at);
            o.put("name", name);
            o.put("reason", reason);
            emit(o);
        }

        /** Frees the place, removes the Wi-Fi callback, drops an empty new album, then tells the screen. */
        @Override
        public void stopped(String reason) {
            if (!ended.compareAndSet(false, true)) return;
            current.compareAndSet(this, null);
            unwatch();
            AlbumWriter w = writer;
            AlbumWriter.Folder f = folder;
            if (w != null && f != null && f.created) {
                try {
                    worker.execute(() -> w.dropIfEmpty(f));
                } catch (RejectedExecutionException e) {
                    // destroyed: the empty folder stays, the next rescan skips it
                }
            }
            JSObject o = state("stopped", System.currentTimeMillis());
            o.put("reason", reason);
            emit(o);
        }

        void unwatch() {
            ConnectivityManager cm = connectivity;
            ConnectivityManager.NetworkCallback w = watch;
            watch = null;
            if (cm == null || w == null) return;
            try {
                cm.unregisterNetworkCallback(w);
            } catch (RuntimeException e) {
                // already removed along with the network
            }
        }
    }
}
