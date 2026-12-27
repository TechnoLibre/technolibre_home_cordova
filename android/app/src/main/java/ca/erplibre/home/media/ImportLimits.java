package ca.erplibre.home.media;

/**
 * The bounds of one import: one batch of picked files, one share or one
 * drop page opening. Pure: no Android type.
 *
 * refuse() checks a file before its copy, from the size its source
 * announces; the copy applies the same three bounds to the bytes written
 * so far, so a source whose size is unknown or false stops at the bound
 * with the same code.
 */
final class ImportLimits {

    /** 4 GiB − 1: the largest file a FAT32 memory card holds. */
    static final long MAX_FILE_BYTES = 4_294_967_295L;
    /** 16 GiB per import. */
    static final long MAX_BATCH_BYTES = 17_179_869_184L;
    /** 512 MiB the copy always leaves free on the target volume. */
    static final long RESERVE_BYTES = 536_870_912L;
    /** Files per import. */
    static final int MAX_FILES = 500;
    /** Size of each copy buffer: a file is never held whole in memory. */
    static final int BUFFER_BYTES = 65_536;
    /** Least delay between two progress events of one file. */
    static final long PROGRESS_EVERY_MS = 250L;

    static final String TOO_LARGE = "too_large";
    static final String BATCH_FULL = "batch_full";
    static final String NO_SPACE = "no_space";

    private ImportLimits() {}

    /**
     * The first bound a file of size bytes crosses, after batchBefore bytes
     * of the same import, on a volume with free bytes available: TOO_LARGE,
     * then BATCH_FULL, then NO_SPACE (the reserve included), else null. An
     * unknown size or free space passes here and is bounded by the copy.
     */
    static String refuse(Long size, long batchBefore, Long free) {
        if (size == null) return null;
        if (size > MAX_FILE_BYTES) return TOO_LARGE;
        if (batchBefore + size > MAX_BATCH_BYTES) return BATCH_FULL;
        if (free != null && size > free - RESERVE_BYTES) return NO_SPACE;
        return null;
    }
}
