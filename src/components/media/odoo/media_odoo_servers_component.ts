import { onMounted, onWillUnmount, useState, xml } from "@odoo/owl";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { getCurrentLocale, t } from "../../../i18n";
import { mediaSyncAvailable } from "../../../plugins/mediaSyncPlugin";
import { allowMetered } from "../../../services/media/odoo/mediaOdooPrefs";
import type { MediaServer } from "../../../services/media/odoo/mediaOdooServers";
import { spaceText } from "../../../services/media/odoo/mediaOdooText";

interface ServerRow {
    server: MediaServer;
    line: string;
    metered: boolean;
}

interface ServersState {
    shown: boolean;
    rows: ServerRow[];
}

const STATE_KEYS: Record<MediaServer["state"], string> = {
    ready: "",
    needs_pairing: "media.odoo.pair_required",
    key_unusable: "media.odoo.key_unusable",
    no_module: "media.odoo.no_module",
    no_access: "media.odoo.no_access",
    unknown: "media.odoo.unknown",
};

/**
 * The « Odoo » section of Options › Bibliothèque média: one row per
 * server, saying whether it can take albums and why not; a ready one
 * shows its space and quota and a switch « Utiliser les données mobiles »,
 * off by default, kept per server (and handed to the native service at
 * once when transfers wait). Nothing off Android or in a -PnoMediaOdoo
 * build.
 */
export class MediaOdooServersComponent extends EnhancedComponent {
    static template = xml`
      <section t-if="state.shown" class="media-odoo media-odoo--section" id="media-roots-odoo" aria-labelledby="media-roots-odoo-title">
        <h2 id="media-roots-odoo-title" class="media-odoo__heading" t-esc="t('media.odoo.section')"/>
        <p t-if="!state.rows.length" class="media-odoo__note" t-esc="t('media.odoo.no_server')"/>
        <ul class="media-odoo__list">
          <li t-foreach="state.rows" t-as="row" t-key="row.server.key" t-att-id="'media-roots-odoo-' + row_index"
              class="media-odoo__batch">
            <strong t-esc="row.server.label"/>
            <span class="media-odoo__where" t-esc="row.line"/>
            <label t-if="row.server.state === 'ready'" class="media-odoo__switch" t-att-for="'media-roots-odoo-metered-' + row_index">
              <input type="checkbox" t-att-id="'media-roots-odoo-metered-' + row_index" t-att-checked="row.metered"
                     t-on-change="(ev) => this.onMetered(row, ev)"/>
              <span t-esc="t('media.odoo.metered')"/>
            </label>
          </li>
        </ul>
      </section>
    `;

    declare state: ServersState;
    readonly t = t;
    private mounted = false;

    setup() {
        this.state = useState<ServersState>({ shown: false, rows: [] });
        onMounted(() => {
            this.mounted = true;
            void this.load();
        });
        onWillUnmount(() => {
            this.mounted = false;
        });
    }

    private async load(): Promise<void> {
        if (!mediaSyncAvailable()) return;
        try {
            if (!(await this.mediaOdoo.nativeAvailable())) return;
            const servers = await this.mediaOdoo.servers();
            const rows: ServerRow[] = [];
            for (const server of servers) {
                let line = STATE_KEYS[server.state] ? t(STATE_KEYS[server.state]) : "";
                if (server.state === "ready") {
                    try {
                        line = spaceText(await this.mediaOdoo.space(server), getCurrentLocale());
                    } catch {
                        line = t("media.odoo.unknown");
                    }
                }
                rows.push({ server, line, metered: allowMetered(server.key) });
            }
            if (!this.mounted) return;
            this.state.rows = rows;
            this.state.shown = true;
        } catch (e) {
            console.warn("[media odoo] servers not read:", e instanceof Error ? e.name : typeof e);
        }
    }

    async onMetered(row: ServerRow, ev: Event): Promise<void> {
        const on = (ev.target as HTMLInputElement).checked;
        try {
            await this.mediaOdoo.setMetered(row.server, on);
        } catch (e) {
            console.warn("[media odoo] mobile data not handed:", e instanceof Error ? e.name : typeof e);
        }
        row.metered = allowMetered(row.server.key);
    }
}
