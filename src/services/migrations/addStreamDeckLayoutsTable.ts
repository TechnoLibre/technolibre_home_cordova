import { DatabaseService } from "../databaseService";
import { MigrationResult } from "../migrationService";

/**
 * Creates streamdeck_layouts, the Stream Deck key layout of each model
 * (see DatabaseService.createStreamDeckLayoutsTable). Starts empty: a
 * model without a row keeps the Notes profile.
 */
export async function addStreamDeckLayoutsTable(db: DatabaseService): Promise<MigrationResult> {
    await db.createStreamDeckLayoutsTable();
    return { counts: {} };
}
