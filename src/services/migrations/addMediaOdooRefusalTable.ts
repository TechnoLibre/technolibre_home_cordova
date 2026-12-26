import { DatabaseService } from "../databaseService";
import { MigrationResult } from "../migrationService";

/**
 * Creates media_odoo_refusal, the files a server skipped on a send, kept
 * past the transfer job that brought them (see
 * DatabaseService.createMediaOdooRefusalTable). It starts empty.
 */
export async function addMediaOdooRefusalTable(db: DatabaseService): Promise<MigrationResult> {
    await db.createMediaOdooRefusalTable();
    return { counts: {} };
}
