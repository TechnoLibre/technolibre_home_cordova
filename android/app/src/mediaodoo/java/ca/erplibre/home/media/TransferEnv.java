package ca.erplibre.home.media;

import org.json.JSONObject;

import java.io.IOException;
import java.util.Set;

/**
 * What the transfer runner needs from Android: the local file of an upload
 * (checked against the read grants the library holds), the folder and part
 * of a download (checked against the held write trees), the network rule,
 * the events JavaScript listens to, the sweep of orphan download parts,
 * and the clock. source and target throw SecurityException when a grant is
 * gone, FileNotFoundException when the file or folder is.
 */
interface TransferEnv {

    /** A download's folder (its path from the root, created when the job named a new album) and part. */
    final class Target {
        final String relPath;
        final PartSink sink;

        Target(String relPath, PartSink sink) {
            this.relPath = relPath;
            this.sink = sink;
        }
    }

    FileSource source(TransferJob j) throws IOException;

    Target target(TransferJob j) throws IOException;

    /** Deletes the part a cancelled or cleared download recorded (partId), quietly; never one found by name. */
    void dropPart(TransferJob j);

    boolean networkOk(boolean allowMetered);

    void event(String name, JSONObject data);

    /** Deletes the download parts of any's folder that no job of liveJobIds names. */
    void sweep(TransferJob any, Set<String> liveJobIds);

    long nowMs();
}
