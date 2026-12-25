package ca.erplibre.home.media;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.os.SystemClock;
import android.provider.OpenableColumns;
import android.util.Log;

import androidx.activity.result.ActivityResult;

import ca.erplibre.home.nfc.NfcLaunchGuard;

import org.json.JSONObject;

import java.io.FileNotFoundException;
import java.io.IOException;
import java.io.InputStream;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.TreeSet;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicReference;

/**
 * Copies audio and video files chosen on the phone into an album folder of
 * a library root the app may write.
 *
 * The plugin reads and writes with the app's identity, so JavaScript names
 * nothing it could aim elsewhere. A source is named by its sourceId: the
 * plugin made it from the files the person picked, and keeps their URIs to
 * itself, read under the picker's temporary grant and never persisted. A
 * target is a rootUri that is a tree the app holds a persisted read and
 * write grant for (MediaUris over those grants only: a read-only root and
 * the « All phone media » source are refused uri_not_allowed), with an
 * album's relPath in it ("" for the root) or the name of a new album at
 * its top.
 *
 * pickFiles() opens ACTION_OPEN_DOCUMENT for openable audio and video,
 * several at once, and resolves {source: {sourceId, files: [{index, name,
 * size, mime}]}}, names cleaned by ImportNames.clean ("media" when nothing
 * is left), size null when unknown; {source: null} when the picker is
 * closed. The names are read on the infos thread. At most MAX_SOURCES
 * sources are kept, the oldest dropped; one is forgotten when its import
 * resolves or on forgetSource.
 *
 * importFiles({importId, sourceId, indexes?, target}) copies the source's
 * files (all, or those of indexes) in index order on the copies thread,
 * one import at a time (busy otherwise), each through AlbumWriter: a
 * file past MAX_FILES of the import, or refused by ImportLimits.refuse
 * before it is opened, is skipped with that code; one that cannot be
 * opened is skipped SKIP_GONE (no longer there) or SKIP_UNREADABLE
 * (refused, or no stream). cancelImport stops the copy at its next buffer:
 * the file being copied is skipped ImportCopy.SKIP_CANCELLED, the rest are
 * not tried, and the answer says cancelled. A new album folder that ends
 * empty is deleted. Event importProgress, at most every
 * ImportLimits.PROGRESS_EVERY_MS and once at each file's end.
 *
 * A share reaches the plugin only as MediaShareActivity forwards it to
 * MainActivity (ShareStreams.ACTION_MEDIA_SHARE), read at load() for a
 * cold start and at handleOnNewIntent otherwise (takeShare). MainActivity
 * is exported, so the intent is ignored without the process nonce
 * (ShareNonce), skipped when relaunched from Recents or already taken
 * (NfcLaunchGuard.isFresh, then EXTRA_HANDLED), and each ClipData URI is
 * re-parsed and checked again by ShareStreams.accepted. The kept URIs
 * become a "share-" source, which replaces a share not yet taken; the
 * event mediaShare {sourceId, count, dropped} is retained until the web
 * layer listens (it adds its listener once the app is unlocked), and
 * takePendingShare() hands the share over once.
 */
@CapacitorPlugin(name = "MediaImport")
public class MediaImportPlugin extends Plugin {

    /** Skip reason of a source document no longer there. */
    static final String SKIP_GONE = "gone";
    /** Skip reason of a source the provider refuses to open or read. */
    static final String SKIP_UNREADABLE = "unreadable";

    /** Sources kept at once; a new one drops the oldest. */
    static final int MAX_SOURCES = 4;

    /** Name of a picked file whose display name ImportNames.clean empties. */
    private static final String FALLBACK_NAME = "media";

    private static final String[] PICK_TYPES = {"audio/*", "video/*"};

    private static final SecureRandom RANDOM = new SecureRandom();

    /** Thread of the copies; running keeps it to one import at a time. */
    private final ExecutorService copies = Executors.newSingleThreadExecutor();

    /** Thread of the providers' queries: names and sizes of a source, free space. */
    private final ExecutorService infos = Executors.newSingleThreadExecutor();

    /** importId of the import accepted and not yet answered, or null. */
    private final AtomicReference<String> running = new AtomicReference<>();

    /** Cancel flag of each import accepted and not yet answered, by importId. */
    private final Map<String, AtomicBoolean> cancels = new ConcurrentHashMap<>();

    /** The sources kept, oldest first; guarded by itself. */
    private final LinkedHashMap<String, Source> sources = new LinkedHashMap<>();

    /** The share not yet taken by takePendingShare, or null; guarded by sources. */
    private PendingShare pendingShare;

    private static final String TAG = "MediaImportPlugin";

    /** A share's source and the streams its activity left out past ImportLimits.MAX_FILES. */
    private static final class PendingShare {
        final String sourceId;
        final int dropped;

        PendingShare(String sourceId, int dropped) {
            this.sourceId = sourceId;
            this.dropped = dropped;
        }
    }

    /** One file of a source: its URI, kept native, and what JavaScript is told of it. */
    static final class SourceFile {
        final Uri uri;
        final String name;
        final Long size;
        final String mime;

        SourceFile(Uri uri, String name, Long size, String mime) {
            this.uri = uri;
            this.name = name;
            this.size = size;
            this.mime = mime;
        }
    }

    /** Files picked or shared together, named by sourceId. */
    static final class Source {
        final String id;
        final List<SourceFile> files;

        Source(String id, List<SourceFile> files) {
            this.id = id;
            this.files = Collections.unmodifiableList(files);
        }
    }

    @Override
    public void load() {
        Activity activity = getActivity();
        if (activity != null) takeShare(activity.getIntent());
    }

    @Override
    protected void handleOnNewIntent(Intent intent) {
        super.handleOnNewIntent(intent);
        takeShare(intent);
    }

    /**
     * Takes a share MediaShareActivity forwarded, see the class comment.
     * The extras come from the intent's sender and may throw while they
     * are unparcelled: such an intent is skipped. The streams past
     * ImportLimits.MAX_FILES add to the activity's dropped count. Names and
     * sizes are read on the infos thread, then the event is emitted on the
     * main thread.
     */
    private void takeShare(Intent intent) {
        if (intent == null || !ShareStreams.ACTION_MEDIA_SHARE.equals(intent.getAction())) return;
        List<Uri> uris = new ArrayList<>();
        int dropped;
        try {
            if (!ShareNonce.matches(intent.getStringExtra(ShareStreams.EXTRA_NONCE))) return;
            // MainActivity marks the intent of an activity rebuilt from saved state with the NFC flag
            boolean handled = intent.getBooleanExtra(ShareStreams.EXTRA_HANDLED, false)
                || intent.getBooleanExtra(NfcLaunchGuard.EXTRA_HANDLED, false);
            if (!NfcLaunchGuard.isFresh(intent.getFlags(), handled)) return;
            intent.putExtra(ShareStreams.EXTRA_HANDLED, true);
            dropped = Math.max(0, intent.getIntExtra(ShareStreams.EXTRA_DROPPED, 0));
            int flags = intent.getFlags();
            String own = getContext().getPackageName();
            ClipData clip = intent.getClipData();
            for (int i = 0; clip != null && i < clip.getItemCount(); i++) {
                Uri raw = clip.getItemAt(i).getUri();
                if (raw == null) continue;
                Uri u = Uri.parse(raw.toString());
                if (!ShareStreams.accepted(u.getScheme(), u.getAuthority(), flags, own)) continue;
                if (uris.size() >= ImportLimits.MAX_FILES) {
                    dropped++;
                } else {
                    uris.add(u);
                }
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "share extras: " + e.getClass().getSimpleName());
            return;
        }
        if (uris.isEmpty()) return;
        int left = dropped;
        try {
            infos.execute(() -> {
                Source source = addSource("share-", uris);
                synchronized (sources) {
                    if (pendingShare != null) sources.remove(pendingShare.sourceId);
                    pendingShare = new PendingShare(source.id, left);
                }
                JSObject event = new JSObject();
                event.put("sourceId", source.id);
                event.put("count", source.files.size());
                event.put("dropped", left);
                getBridge().executeOnMainThread(() -> notifyListeners("mediaShare", event, true));
            });
        } catch (RejectedExecutionException e) {
            Log.w(TAG, "share after destroy");
        }
    }

    /**
     * {share: {sourceId, files, dropped}} for the share not yet taken, once;
     * {share: null} when there is none, or its source is gone (dropped by
     * newer sources, or forgotten).
     */
    @PluginMethod
    public void takePendingShare(PluginCall call) {
        PendingShare pending;
        Source source;
        synchronized (sources) {
            pending = pendingShare;
            pendingShare = null;
            source = pending == null ? null : sources.get(pending.sourceId);
        }
        JSObject answer = new JSObject();
        if (source == null) {
            answer.put("share", JSONObject.NULL);
        } else {
            JSObject share = sourceAnswer(source);
            share.put("dropped", pending.dropped);
            answer.put("share", share);
        }
        call.resolve(answer);
    }

    private ContentResolver resolver() {
        return getContext().getContentResolver();
    }

    /**
     * The trees a target may name: the app's persisted grants that hold
     * read and write. No MediaStore collection is passed, so an item of the
     * media index is never a target. The drop page names its album the
     * same way.
     */
    static MediaUris.Allowed writeTrees(Context ctx) {
        List<String> trees = new ArrayList<>();
        for (UriPermission p : ctx.getContentResolver().getPersistedUriPermissions()) {
            if (p.isReadPermission() && p.isWritePermission()) trees.add(p.getUri().toString());
        }
        return new MediaUris.Allowed(trees, ctx.getPackageName(), null, false, null, false);
    }

    private MediaUris.Allowed writeTrees() {
        return writeTrees(getContext());
    }

    @PluginMethod
    public void pickFiles(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT);
        intent.addCategory(Intent.CATEGORY_OPENABLE);
        intent.setType("*/*");
        intent.putExtra(Intent.EXTRA_MIME_TYPES, PICK_TYPES);
        intent.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
        try {
            startActivityForResult(call, intent, "filesPicked");
        } catch (ActivityNotFoundException e) {
            getBridge().releaseCall(call);
            call.reject("no_picker", "no_picker");
        }
    }

    /** The picker's URIs, ClipData first (several files) else the data URI, then their names on the infos thread. */
    @ActivityCallback
    private void filesPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        List<Uri> uris = new ArrayList<>();
        if (result.getResultCode() == Activity.RESULT_OK && data != null) {
            ClipData clip = data.getClipData();
            if (clip != null) {
                for (int i = 0; i < clip.getItemCount(); i++) {
                    Uri u = clip.getItemAt(i).getUri();
                    if (u != null) uris.add(u);
                }
            } else if (data.getData() != null) {
                uris.add(data.getData());
            }
        }
        if (uris.isEmpty()) {
            JSObject answer = new JSObject();
            answer.put("source", JSONObject.NULL);
            call.resolve(answer);
            return;
        }
        onInfos(call, () -> {
            Source source = addSource("pick-", uris);
            JSObject answer = new JSObject();
            answer.put("source", sourceAnswer(source));
            call.resolve(answer);
        });
    }

    /**
     * Makes and keeps a source of uris, named prefix and 16 lower-case hex
     * digits, each file described by its provider. The oldest source goes
     * when MAX_SOURCES are kept. Runs on the infos thread.
     */
    Source addSource(String prefix, List<Uri> uris) {
        List<SourceFile> files = new ArrayList<>(uris.size());
        for (Uri u : uris) files.add(describe(u));
        Source source = new Source(prefix + hex16(), files);
        synchronized (sources) {
            sources.put(source.id, source);
            Iterator<String> oldest = sources.keySet().iterator();
            while (sources.size() > MAX_SOURCES && oldest.hasNext()) {
                oldest.next();
                oldest.remove();
            }
        }
        return source;
    }

    /** uri's display name (cleaned) and size from OpenableColumns, and its MIME type; unknowns stay null. */
    private SourceFile describe(Uri uri) {
        String name = null;
        Long size = null;
        String[] columns = {OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        try (Cursor c = resolver().query(uri, columns, null, null, null)) {
            if (c != null && c.moveToFirst()) {
                if (!c.isNull(0)) name = c.getString(0);
                if (!c.isNull(1)) size = c.getLong(1);
            }
        } catch (RuntimeException e) {
            // a provider that refuses the query: the file stays, described as unknown
        }
        String mime = null;
        try {
            mime = resolver().getType(uri);
        } catch (RuntimeException e) {
            // unknown type: the bytes decide anyway
        }
        String cleaned = ImportNames.clean(name);
        return new SourceFile(uri, cleaned != null ? cleaned : FALLBACK_NAME,
            size != null && size >= 0 ? size : null, mime);
    }

    private static JSObject sourceAnswer(Source source) {
        JSArray files = new JSArray();
        for (int i = 0; i < source.files.size(); i++) {
            SourceFile f = source.files.get(i);
            JSObject o = new JSObject();
            o.put("index", i);
            o.put("name", f.name);
            o.put("size", orNull(f.size));
            o.put("mime", orNull(f.mime));
            files.put(o);
        }
        JSObject o = new JSObject();
        o.put("sourceId", source.id);
        o.put("files", files);
        return o;
    }

    /** {bytes}: the free space of rootUri's volume, null when unknown. Rejects uri_not_allowed for a tree not held with write. */
    @PluginMethod
    public void freeSpace(PluginCall call) {
        String rootUri = call.getString("rootUri");
        if (rootUri == null || rootUri.isEmpty()) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        if (!writeTrees().tree(rootUri)) {
            call.reject(MediaUris.NOT_ALLOWED, MediaUris.NOT_ALLOWED);
            return;
        }
        onInfos(call, () -> {
            Long bytes;
            try {
                bytes = new AlbumWriter(resolver(), Uri.parse(rootUri)).freeBytes();
            } catch (RuntimeException e) {
                bytes = null;
            }
            JSObject answer = new JSObject();
            answer.put("bytes", orNull(bytes));
            call.resolve(answer);
        });
    }

    /**
     * Checks the call on the bridge thread, then copies on the copies
     * thread. Rejects invalid_arguments (no importId, no sourceId, a target
     * with neither or both of relPath and newAlbum, an index out of the
     * source), unknown_source, uri_not_allowed, folder_invalid (a new album
     * name ImportNames.folderName refuses), busy. The source is kept when
     * the call rejects, so the person can choose another album.
     */
    @PluginMethod
    public void importFiles(PluginCall call) {
        String importId = call.getString("importId");
        String sourceId = call.getString("sourceId");
        JSObject target = call.getObject("target");
        if (importId == null || importId.isEmpty() || sourceId == null || target == null) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        String rootUri = stringOf(target, "rootUri");
        String relPath = stringOf(target, "relPath");
        String newAlbum = stringOf(target, "newAlbum");
        if (rootUri == null || rootUri.isEmpty() || (relPath == null) == (newAlbum == null)) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        Source source;
        synchronized (sources) {
            source = sources.get(sourceId);
        }
        if (source == null) {
            call.reject("unknown_source", "unknown_source");
            return;
        }
        List<Integer> chosen = chosenIndexes(call.getArray("indexes", null), source.files.size());
        if (chosen == null) {
            call.reject("invalid_arguments", "invalid_arguments");
            return;
        }
        if (!writeTrees().tree(rootUri)) {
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
        if (!running.compareAndSet(null, importId)) {
            call.reject("busy", "busy");
            return;
        }
        AtomicBoolean cancelled = new AtomicBoolean(false);
        cancels.put(importId, cancelled);
        String newName = album;
        try {
            copies.execute(() -> runImport(call, importId, source, chosen, Uri.parse(rootUri), relPath, newName,
                cancelled));
        } catch (RejectedExecutionException e) {
            cancels.remove(importId);
            running.set(null);
            call.reject("MediaImport: stopped", "failed", e);
        }
    }

    /** o's value at key when it is a string, else null (missing, JSON null, another type). */
    static String stringOf(JSObject o, String key) {
        Object v = o.opt(key);
        return v instanceof String ? (String) v : null;
    }

    /**
     * The source indexes to copy, sorted and without repeats: every index
     * when indexes is null; null when one is not an index of the source.
     */
    private static List<Integer> chosenIndexes(JSArray indexes, int size) {
        TreeSet<Integer> chosen = new TreeSet<>();
        if (indexes == null) {
            for (int i = 0; i < size; i++) chosen.add(i);
        } else {
            for (int i = 0; i < indexes.length(); i++) {
                Object v = indexes.opt(i);
                if (!(v instanceof Integer)) return null;
                int index = (Integer) v;
                if (index < 0 || index >= size) return null;
                chosen.add(index);
            }
        }
        return new ArrayList<>(chosen);
    }

    /**
     * Resolves the target folder, then copies each chosen file. The folder's
     * failure rejects denied (grant withdrawn), gone (album or root no longer
     * there) or failed; once the folder is known the call resolves, every
     * file saved or skipped with its reason. running is cleared before
     * the answer, so an import asked as soon as one resolves is accepted.
     */
    private void runImport(PluginCall call, String importId, Source source, List<Integer> chosen, Uri root,
                           String relPath, String newAlbum, AtomicBoolean cancelled) {
        JSObject answer = null;
        String code = null;
        String message = null;
        try {
            AlbumWriter writer = new AlbumWriter(resolver(), root);
            AlbumWriter.Folder folder = newAlbum != null ? writer.newAlbum(newAlbum) : writer.album(relPath);
            Long free = writer.freeBytes();
            Long announced = 0L;
            for (int index : chosen) {
                Long size = source.files.get(index).size;
                announced = announced == null || size == null ? null : announced + size;
            }
            JSArray saved = new JSArray();
            JSArray skipped = new JSArray();
            boolean stopped = false;
            long batch = 0;
            for (int k = 0; k < chosen.size(); k++) {
                if (cancelled.get() || Thread.currentThread().isInterrupted()) {
                    stopped = true;
                    break;
                }
                int index = chosen.get(k);
                SourceFile file = source.files.get(index);
                String refused = k >= ImportLimits.MAX_FILES ? ImportLimits.BATCH_FULL
                    : ImportLimits.refuse(file.size, batch, free);
                if (refused != null) {
                    skipped.put(skip(index, file.name, refused));
                    continue;
                }
                InputStream in;
                try {
                    in = resolver().openInputStream(file.uri);
                } catch (FileNotFoundException e) {
                    in = null;
                    refused = SKIP_GONE;
                } catch (RuntimeException e) {
                    in = null;
                    refused = SKIP_UNREADABLE;
                }
                if (in == null) {
                    skipped.put(skip(index, file.name, refused != null ? refused : SKIP_UNREADABLE));
                    continue;
                }
                Progress progress = new Progress(importId, index, chosen.size(), file.name, file.size, batch,
                    announced);
                try {
                    AlbumWriter.Saved s = writer.write(folder, file.name, in,
                        file.size, new ImportCopy.Bound(batch, free), cancelled, progress);
                    progress.end(s.size);
                    batch += s.size;
                    if (free != null) free -= s.size;
                    JSObject o = new JSObject();
                    o.put("index", index);
                    o.put("name", file.name);
                    o.put("savedAs", s.name);
                    o.put("size", s.size);
                    saved.put(o);
                } catch (AlbumWriter.ImportException e) {
                    skipped.put(skip(index, file.name, e.code));
                    if (ImportCopy.SKIP_CANCELLED.equals(e.code)) {
                        stopped = true;
                        break;
                    }
                } finally {
                    closeQuietly(in);
                }
            }
            writer.dropIfEmpty(folder);
            answer = new JSObject();
            answer.put("importId", importId);
            answer.put("relPath", folder.relPath);
            answer.put("createdFolder", folder.created && saved.length() > 0);
            answer.put("saved", saved);
            answer.put("skipped", skipped);
            answer.put("cancelled", stopped);
            synchronized (sources) {
                sources.remove(source.id);
            }
        } catch (SecurityException e) {
            code = "denied";
            message = "denied";
        } catch (FileNotFoundException | IllegalArgumentException e) {
            code = "gone";
            message = "gone";
        } catch (IOException | RuntimeException e) {
            code = "failed";
            message = "MediaImport: " + e.getMessage();
        } finally {
            cancels.remove(importId);
            running.set(null);
        }
        if (answer != null) {
            call.resolve(answer);
        } else {
            call.reject(message, code);
        }
    }

    private static JSObject skip(int index, String name, String reason) {
        JSObject o = new JSObject();
        o.put("index", index);
        o.put("name", name);
        o.put("reason", reason);
        return o;
    }

    /**
     * The importProgress events of one file: the first buffer at once, then
     * at most every PROGRESS_EVERY_MS, and end() once the file is saved.
     * doneBytes adds the bytes saved before this file; batchBytes is the
     * announced total of the import, null when a size is unknown.
     */
    private final class Progress implements ImportCopy.Progress {
        private final String importId;
        private final int index;
        private final int count;
        private final String name;
        private final Long size;
        private final long before;
        private final Long batchBytes;
        private long last = Long.MIN_VALUE;

        Progress(String importId, int index, int count, String name, Long size, long before, Long batchBytes) {
            this.importId = importId;
            this.index = index;
            this.count = count;
            this.name = name;
            this.size = size;
            this.before = before;
            this.batchBytes = batchBytes;
        }

        @Override
        public void at(long fileBytes) {
            long now = SystemClock.elapsedRealtime();
            if (last != Long.MIN_VALUE && now - last < ImportLimits.PROGRESS_EVERY_MS) return;
            last = now;
            emit(fileBytes);
        }

        void end(long fileBytes) {
            emit(fileBytes);
        }

        private void emit(long fileBytes) {
            JSObject event = new JSObject();
            event.put("importId", importId);
            event.put("index", index);
            event.put("count", count);
            event.put("name", name);
            event.put("bytes", fileBytes);
            event.put("size", orNull(size));
            event.put("doneBytes", before + fileBytes);
            event.put("batchBytes", orNull(batchBytes));
            notifyListeners("importProgress", event);
        }
    }

    /** Sets the cancel flag of importId; an import already answered or unknown is no error. */
    @PluginMethod
    public void cancelImport(PluginCall call) {
        String importId = call.getString("importId");
        AtomicBoolean cancelled = importId == null ? null : cancels.get(importId);
        if (cancelled != null) cancelled.set(true);
        call.resolve();
    }

    /** Forgets the source sourceId and its URIs; an unknown one is no error. */
    @PluginMethod
    public void forgetSource(PluginCall call) {
        String sourceId = call.getString("sourceId");
        if (sourceId != null) {
            synchronized (sources) {
                sources.remove(sourceId);
            }
        }
        call.resolve();
    }

    /** Runs work on the infos thread; once it is stopped, call rejects failed. */
    private void onInfos(PluginCall call, Runnable work) {
        try {
            infos.execute(work);
        } catch (RejectedExecutionException e) {
            call.reject("MediaImport: stopped", "failed", e);
        }
    }

    private static void closeQuietly(InputStream in) {
        try {
            in.close();
        } catch (IOException | RuntimeException e) {
            // the copy is over: nothing more is read from it
        }
    }

    /** 16 lower-case hex digits from SecureRandom. */
    private static String hex16() {
        byte[] b = new byte[8];
        RANDOM.nextBytes(b);
        StringBuilder s = new StringBuilder(16);
        for (byte x : b) s.append(String.format(Locale.ROOT, "%02x", x & 0xFF));
        return s.toString();
    }

    private static Object orNull(Object value) {
        return value == null ? JSONObject.NULL : value;
    }

    @Override
    protected void handleOnDestroy() {
        for (AtomicBoolean cancelled : cancels.values()) cancelled.set(true);
        copies.shutdownNow();
        infos.shutdownNow();
        synchronized (sources) {
            sources.clear();
            pendingShare = null;
        }
    }
}
