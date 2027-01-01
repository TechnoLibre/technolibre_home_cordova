import { DatabaseService } from "../databaseService";
import { MigrationResult } from "../migrationService";

/**
 * Creates media_remote_album and media_file_hash, the links of library
 * albums to Odoo albums and the files' hashes (see
 * DatabaseService.createMediaOdooTables). Both start empty.
 */
export async function addMediaOdooTables(db: DatabaseService): Promise<MigrationResult> {
    await db.createMediaOdooTables();
    return { counts: {} };
}
