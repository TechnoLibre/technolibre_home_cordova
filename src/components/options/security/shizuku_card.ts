import { xml } from "@odoo/owl";

import { EnhancedComponent } from "../../../js/enhancedComponent";
import { SECURITY_SHIZUKU_ROUTE } from "./options_security_component";
import { shizukuLine } from "./shizuku_check";
import type { ShizukuView } from "./shizuku_check";

/**
 * The Shizuku card of a page that reads more through it: the status line,
 * the TODO › Mobile entry of ERPLibre that reads the same over adb, and
 * « Activer Shizuku › », which opens the Shizuku guide. It renders nothing
 * once Shizuku is granted; removed from the build, it shows the status
 * line and the TODO line only.
 *
 * Props: `state`, the state as the page read it (null: unreadable);
 * `todo`, the number of the TODO › Mobile entry, "18" or "19".
 */
export class ShizukuCard extends EnhancedComponent {
    static template = xml`
    <div t-if="shown" class="guide__note security__shizuku" data-shizuku-card="">
      <p class="security__shizuku-status" t-esc="t(line.key)"/>
      <p class="guide__muted" t-esc="t('security.shizuku.card.todo', { todo: props.todo })"/>
      <button t-if="!removed" type="button" class="guide__action guide__go" data-shizuku-guide=""
              t-on-click="() => this.navigate(guideRoute)">
        <t t-esc="t('security.shizuku.card.guide')"/> <span aria-hidden="true">›</span>
      </button>
    </div>
  `;

    get view(): ShizukuView {
        return this.props.state as ShizukuView;
    }

    get line(): { key: string } {
        return shizukuLine(this.view);
    }

    get shown(): boolean {
        return this.view?.status !== "granted";
    }

    get removed(): boolean {
        return this.view?.status === "removed";
    }

    get guideRoute(): string {
        return SECURITY_SHIZUKU_ROUTE;
    }
}
