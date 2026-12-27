package ca.erplibre.home.media;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.os.Parcelable;
import android.util.Log;
import android.widget.Toast;

import ca.erplibre.home.MainActivity;
import ca.erplibre.home.R;

import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * Receives audio and video shared by another app, one file or several
 * (ACTION_SEND, ACTION_SEND_MULTIPLE), and forwards the streams it keeps
 * to MainActivity, where MediaImportPlugin offers them to the import
 * screen; then finishes. It opens no stream and runs no web layer.
 *
 * The extras come from the sender and are unparcelled here, so every read
 * runs inside one catch: a RuntimeException (a Parcelable of a class the
 * app lacks, a malformed parcel) says media_share_refused and finishes.
 *
 * Each stream is re-parsed from its string (Uri.parse(raw.toString())): a
 * Uri unparcelled from another app keeps the parts its sender built, and
 * its getAuthority() may name another provider than its toString(). The
 * re-parsed URI is the one checked, forwarded and later opened. It is kept
 * when the ClipData carries it (ShareStreams.covered: the sender's grant
 * covers the ClipData only) and ShareStreams.accepted takes it; at most
 * ImportLimits.MAX_FILES are kept, the rest counted as dropped.
 *
 * The forward is an explicit intent to MainActivity with
 * ShareStreams.ACTION_MEDIA_SHARE, a ClipData of the kept URIs,
 * FLAG_GRANT_READ_URI_PERMISSION and ShareNonce.VALUE. The activity
 * manager then grants each URI to MainActivity's own activity record, so
 * the read lasts as long as MainActivity, while this activity's own grant
 * ends when it finishes. A URI the app may not grant on (a parcel whose
 * parts disagree with its string) makes the start throw SecurityException:
 * the share is refused as a whole.
 *
 * Translucent, in a task of its own, out of Recents and of history; an
 * activity rebuilt from saved state already forwarded its share and only
 * finishes.
 */
public class MediaShareActivity extends Activity {

    private static final String TAG = "MediaShareActivity";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) {
            finish();
            return;
        }
        if (!forward(getIntent())) {
            Toast.makeText(getApplicationContext(), R.string.media_share_refused, Toast.LENGTH_LONG).show();
        }
        finish();
    }

    /** Starts MainActivity with the streams of intent this activity keeps; false when none is kept or the start fails. */
    private boolean forward(Intent intent) {
        List<Uri> kept = new ArrayList<>();
        int dropped = 0;
        int flags;
        try {
            if (intent == null) return false;
            String action = intent.getAction();
            List<Uri> streams;
            if (Intent.ACTION_SEND.equals(action)) {
                streams = single(intent);
            } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
                streams = multiple(intent);
            } else {
                return false;
            }
            flags = intent.getFlags();
            List<String> named = new ArrayList<>(streams.size());
            for (Uri s : streams) named.add(s == null ? null : s.toString());
            Set<String> covered = new HashSet<>(ShareStreams.covered(named, clipUris(intent.getClipData())));
            Set<String> seen = new HashSet<>();
            String own = getPackageName();
            for (Uri raw : streams) {
                if (raw == null) continue;
                Uri u = Uri.parse(raw.toString());
                if (!covered.contains(u.toString()) || !seen.add(u.toString())) continue;
                if (!ShareStreams.accepted(u.getScheme(), u.getAuthority(), flags, own)) continue;
                if (kept.size() >= ImportLimits.MAX_FILES) {
                    dropped++;
                } else {
                    kept.add(u);
                }
            }
        } catch (RuntimeException e) {
            Log.w(TAG, "share extras: " + e.getClass().getSimpleName());
            return false;
        }
        if (kept.isEmpty()) return false;
        ClipData clip = ClipData.newRawUri("media", kept.get(0));
        for (int i = 1; i < kept.size(); i++) clip.addItem(new ClipData.Item(kept.get(i)));
        Intent out = new Intent(this, MainActivity.class);
        out.setAction(ShareStreams.ACTION_MEDIA_SHARE);
        out.setClipData(clip);
        out.putExtra(ShareStreams.EXTRA_NONCE, ShareNonce.VALUE);
        out.putExtra(ShareStreams.EXTRA_DROPPED, dropped);
        out.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(out);
            return true;
        } catch (SecurityException | ActivityNotFoundException e) {
            Log.w(TAG, "share forward: " + e.getClass().getSimpleName());
            return false;
        }
    }

    /** ACTION_SEND: EXTRA_STREAM, else the first ClipData item's URI. */
    @SuppressWarnings("deprecation")
    private static List<Uri> single(Intent intent) {
        List<Uri> out = new ArrayList<>(1);
        Parcelable extra = intent.getParcelableExtra(Intent.EXTRA_STREAM);
        if (extra instanceof Uri) {
            out.add((Uri) extra);
        } else {
            ClipData clip = intent.getClipData();
            if (clip != null && clip.getItemCount() > 0) out.add(clip.getItemAt(0).getUri());
        }
        return out;
    }

    /** ACTION_SEND_MULTIPLE: the EXTRA_STREAM list, else every ClipData item's URI. */
    @SuppressWarnings("deprecation")
    private static List<Uri> multiple(Intent intent) {
        List<Uri> out = new ArrayList<>();
        ArrayList<Parcelable> extra = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
        if (extra != null) {
            for (Parcelable p : extra) {
                if (p instanceof Uri) out.add((Uri) p);
            }
            return out;
        }
        ClipData clip = intent.getClipData();
        for (int i = 0; clip != null && i < clip.getItemCount(); i++) out.add(clip.getItemAt(i).getUri());
        return out;
    }

    /** The ClipData items' URIs as strings, null for an item without one. */
    private static List<String> clipUris(ClipData clip) {
        List<String> out = new ArrayList<>();
        for (int i = 0; clip != null && i < clip.getItemCount(); i++) {
            Uri u = clip.getItemAt(i).getUri();
            out.add(u == null ? null : u.toString());
        }
        return out;
    }
}
