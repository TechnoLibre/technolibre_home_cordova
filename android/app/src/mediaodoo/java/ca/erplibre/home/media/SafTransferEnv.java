package ca.erplibre.home.media;

import android.content.ContentResolver;
import android.content.Context;
import android.database.Cursor;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.DocumentsContract.Document;
import android.provider.MediaStore;
import android.system.ErrnoException;
import android.system.Os;
import android.system.OsConstants;

import org.json.JSONObject;

import java.io.FileInputStream;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.util.Set;

/**
 * The transfer runner's Android side. An upload reads only a URI the
 * library may read now (MediaLibraryPlugin.readAllowed: the held read
 * trees, the MediaStore kinds granted), with the size and the last change
 * the library stores (a tree document's COLUMN_LAST_MODIFIED, a MediaStore
 * item's DATE_MODIFIED in ms), read on each call, so the job's signature
 * and the hash cache stay valid. Its stream is positioned on a regular
 * file, else skipped to the offset. A download writes only into a held read and write tree
 * (MediaImportPlugin.writeTrees). The network is allowed per NetworkRule
 * on the active network's capabilities.
 */
final class SafTransferEnv implements TransferEnv {

    private final Context ctx;
    private final ContentResolver resolver;

    SafTransferEnv(Context ctx) {
        this.ctx = ctx;
        this.resolver = ctx.getContentResolver();
    }

    @Override
    public FileSource source(TransferJob j) throws IOException {
        if (j.uri == null || !MediaLibraryPlugin.readAllowed(ctx).item(j.uri)) {
            throw new SecurityException(MediaUris.NOT_ALLOWED);
        }
        final Uri uri = Uri.parse(j.uri);
        final boolean media = MediaStore.AUTHORITY.equals(uri.getAuthority());
        final long[] first = stat(uri, media);
        if (first == null) throw new FileNotFoundException("gone");
        return new FileSource() {
            @Override
            public long size() {
                long[] now = stat(uri, media);
                return now != null ? now[0] : first[0];
            }

            @Override
            public long lastModified() {
                long[] now = stat(uri, media);
                return now != null ? now[1] : first[1];
            }

            @Override
            public InputStream openAt(long offset) throws IOException {
                return open(uri, offset);
            }
        };
    }

    /**
     * The size (-1 when unknown) and the last change of uri, read anew on
     * each call so that a file rewritten during its upload reads as changed;
     * null when the provider no longer lists it.
     */
    private long[] stat(Uri uri, boolean media) {
        String[] cols = media
            ? new String[] {MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.DATE_MODIFIED}
            : new String[] {Document.COLUMN_SIZE, Document.COLUMN_LAST_MODIFIED};
        try (Cursor c = resolver.query(uri, cols, null, null, null)) {
            if (c == null || !c.moveToFirst()) return null;
            long size = c.isNull(0) ? -1 : c.getLong(0);
            long mtime = c.isNull(1) ? 0 : media ? c.getLong(1) * 1000L : c.getLong(1);
            return new long[] {size, mtime};
        }
    }

    /** uri's stream at offset: positioned on a regular file, else read and discarded up to offset. */
    private InputStream open(Uri uri, long offset) throws IOException {
        ParcelFileDescriptor pfd = resolver.openFileDescriptor(uri, "r");
        if (pfd == null) throw new FileNotFoundException("no descriptor");
        boolean regular;
        try {
            regular = OsConstants.S_ISREG(Os.fstat(pfd.getFileDescriptor()).st_mode);
        } catch (ErrnoException e) {
            regular = false;
        }
        InputStream in = new ParcelFileDescriptor.AutoCloseInputStream(pfd);
        if (offset <= 0) return in;
        if (regular) {
            ((FileInputStream) in).getChannel().position(offset);
            return in;
        }
        long left = offset;
        while (left > 0) {
            long n = in.skip(left);
            if (n <= 0) break;
            left -= n;
        }
        byte[] buf = new byte[StreamHash.BUFFER];
        while (left > 0) {
            int n = in.read(buf, 0, (int) Math.min(buf.length, left));
            if (n < 0) {
                in.close();
                throw new FileNotFoundException("shorter than the offset");
            }
            left -= n;
        }
        return in;
    }

    private DownloadWriter writer(TransferJob j) {
        if (j.rootUri == null || !MediaImportPlugin.writeTrees(ctx).tree(j.rootUri)) {
            throw new SecurityException(MediaUris.NOT_ALLOWED);
        }
        return new DownloadWriter(resolver, Uri.parse(j.rootUri));
    }

    @Override
    public Target target(TransferJob j) throws IOException {
        DownloadWriter w = writer(j);
        AlbumWriter.Folder f = w.folder(j.relPath, j.newAlbum);
        return new Target(f.relPath, w.part(f, j));
    }

    @Override
    public void dropPart(TransferJob j) {
        if (j.relPath == null || j.partId == null) return;
        try {
            DownloadWriter w = writer(j);
            w.drop(w.folder(j.relPath, null), j);
        } catch (IOException | RuntimeException e) {
            // the folder or its grant is gone: the part went with it, or the next sweep takes it
        }
    }

    @Override
    public boolean networkOk(boolean allowMetered) {
        ConnectivityManager cm = ctx.getSystemService(ConnectivityManager.class);
        if (cm == null) return false;
        Network n = cm.getActiveNetwork();
        NetworkCapabilities caps = n == null ? null : cm.getNetworkCapabilities(n);
        if (caps == null) return false;
        return NetworkRule.allowed(true, caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED),
            caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_METERED), allowMetered);
    }

    @Override
    public void event(String name, JSONObject data) {
        MediaTransfers.emit(name, data);
    }

    @Override
    public void sweep(TransferJob any, Set<String> liveJobIds) {
        if (any.relPath == null) return;
        try {
            DownloadWriter w = writer(any);
            w.sweep(w.folder(any.relPath, null), liveJobIds);
        } catch (IOException | RuntimeException e) {
            // a folder that cannot be reached keeps its parts until the next sweep
        }
    }

    @Override
    public long nowMs() {
        return System.currentTimeMillis();
    }
}
