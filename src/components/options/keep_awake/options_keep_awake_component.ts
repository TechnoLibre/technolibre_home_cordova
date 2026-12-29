import { onMounted, onWillUnmount, useState, xml } from "@odoo/owl";
import type { EventBus } from "@odoo/owl";
import { EnhancedComponent } from "../../../js/enhancedComponent";
import { Events } from "../../../constants/events";
import { KeepAwakePlugin } from "../../../plugins/keepAwakePlugin";
import type { DeckPowerOptions } from "../../../plugins/streamDeckPlugin";
import { useFeatureSection } from "../../../utils/featureSection";
import { useOptionsFold, type OptionsFold } from "../fold/optionsFold";
import { OptionsIconComponent } from "../optionsIcons";
import {
    applyDeckSleepChange,
    deckSleepEffects,
    storedWakeOnKeyPress,
} from "../../../services/deckSleepCoupling";
import {
    DECK_POWER_DEFAULTS,
    loadDeckPowerOptions,
    setDeckPowerOption,
} from "../../../services/streamDeckPowerOptions";
import { streamDeckEventLog } from "../../../services/streamDeckEventLog";
import {
    KEEP_AWAKE_STORAGE_KEY,
    storedKeepAwake,
} from "../../../services/keepAwakePreference";

/**
 * Options › Sleep: the phone's screen kept on, then every setting of the
 * Stream Deck while the phone sleeps, grouped: the deck kept lit, the
 * phone kept awake while a deck is connected (the keepAwake power
 * option), and a deck key press turning the screen on (the
 * showOverLockScreen power option).
 *
 * « Prevent sleep » sets FLAG_KEEP_SCREEN_ON on the activity window
 * through KeepAwakePlugin and persists in localStorage; app boot
 * (restoreKeepAwakeAtBoot) sets the flag again. The deck kept lit is
 * stored in localStorage and depends on keepAwake (deckSleepCoupling):
 * a change of one may move the other, and the line under the group says
 * so. Both power options are stored by the plugin. Mounting only shows
 * the stored values; app boot applies them.
 */
export class OptionsKeepAwakeComponent extends EnhancedComponent {
    static template = xml`
        <li id="keep-awake" class="options-list__item options-fold" t-att-class="{ 'options-fold--open': state.expanded }" t-att-hidden="props.hidden">
          <div class="options-fold__header" role="button" tabindex="0"
               t-att-aria-expanded="state.expanded ? 'true' : 'false'" aria-controls="options-keep-awake__body"
               t-on-click="() => this.fold.toggle()" t-on-keydown="(ev) => this.fold.onKey(ev)">
            <t t-slot="icon"/>
            <span class="options-fold__title" t-esc="t('section.sleep')"/>
            <span t-if="props.status" class="options-fold__status" t-esc="props.status"/>
            <span class="options-fold__chevron" aria-hidden="true"><OptionsIconComponent name="'chevron'"/></span>
          </div>
          <t t-slot="aside"/>
          <div t-if="state.expanded" id="options-keep-awake__body" class="options-fold__body options-camera-stream__body">
            <p class="options-fold__intro" t-esc="t('options.intro.keep-awake')"/>
            <div class="options-camera-stream__setting">
              <label class="options-check">
                <input type="checkbox"
                       t-att-checked="state.enabled"
                       t-on-change="onToggle" />
                <t t-esc="t('sleep.screen_on')"/>
              </label>
              <p class="options-check__hint"
                 t-esc="t('sleep.screen_on_hint')"/>
            </div>
            <div class="options-camera-stream__settings options-keep-awake__deck">
              <p class="options-keep-awake__deck-title" t-esc="t('sleep.deck_title')"/>
              <p class="options-check__hint" t-esc="t('sleep.deck_intro')"/>
              <div class="options-camera-stream__setting">
                <label class="options-check">
                  <input type="checkbox"
                         t-att-checked="state.deckEnabled"
                         t-on-change="onToggleDeck" />
                  <t t-esc="t('sleep.deck_awake')"/>
                </label>
                <p class="options-check__hint"
                   t-esc="t('sleep.deck_awake_hint')"/>
              </div>
              <div class="options-camera-stream__setting">
                <label class="options-check">
                  <input type="checkbox"
                         t-att-checked="state.power.keepAwake"
                         t-on-change="(ev) => this.togglePowerOption('keepAwake', ev.target.checked, ev.target)" />
                  <t t-esc="t('streamdeck.power_keep_awake')" />
                </label>
                <p class="options-check__hint"
                   t-esc="t('streamdeck.power_keep_awake_hint')" />
              </div>
              <div class="options-camera-stream__setting">
                <label class="options-check">
                  <input type="checkbox"
                         t-att-checked="state.power.showOverLockScreen"
                         t-on-change="(ev) => this.togglePowerOption('showOverLockScreen', ev.target.checked, ev.target)" />
                  <t t-esc="t('streamdeck.power_show_over_lock_screen')" />
                </label>
                <p class="options-check__hint"
                   t-esc="t('streamdeck.power_show_over_lock_screen_hint')" />
              </div>
              <p t-if="state.notice"
                 class="options-check__hint"
                 t-esc="state.notice"/>
            </div>
            <t t-if="state.error">
              <p class="options-camera-stream__error" t-esc="state.error" />
            </t>
          </div>
        </li>
    `;

    static components = { OptionsIconComponent };

    state = useState({
        expanded: false,
        enabled: false,
        // "Keep the Stream Deck lit during sleep", i.e. wake-on-key-press;
        // stored apart from the screen-on flag above.
        deckEnabled: false,
        // Mirror of the two native power options; both off until
        // loadPowerOptions reads what the plugin stores.
        power: { ...DECK_POWER_DEFAULTS } as DeckPowerOptions,
        // Line saying which other deck setting a change moved, and why.
        notice: "",
        error: "",
    });

    private _deckListener?: (e: any) => void;
    private _powerListener?: (e: any) => void;

    /** Undefined where the component runs without an Owl env (tests). */
    private get _bus(): EventBus | undefined {
        return this.env?.eventBus;
    }

    fold!: OptionsFold;

    setup(): void {
        this.fold = useOptionsFold("keep-awake", {
            isOpen: () => this.state.expanded,
            setOpen: (open) => { this.state.expanded = open; },
        });
        useFeatureSection("keep-awake", () => this.fold.open(false));
        // Mirror both deck settings however they change, app boot's
        // repair of a broken coupling included.
        this._deckListener = (e: any) => {
            this.state.deckEnabled = !!e?.detail?.enabled;
        };
        this._powerListener = (e: any) => {
            if (e?.detail) this.state.power = { ...e.detail };
        };
        this._bus?.addEventListener(Events.STREAMDECK_KEEP_AWAKE, this._deckListener);
        this._bus?.addEventListener(Events.STREAMDECK_POWER_OPTIONS, this._powerListener);
        onWillUnmount(() => {
            if (this._deckListener) {
                this._bus?.removeEventListener(Events.STREAMDECK_KEEP_AWAKE, this._deckListener);
            }
            if (this._powerListener) {
                this._bus?.removeEventListener(Events.STREAMDECK_POWER_OPTIONS, this._powerListener);
            }
        });
        onMounted(async () => {
            this.showStored();
            await this.loadPowerOptions();
        });
    }

    /** Shows the screen-on and deck-lit choices as stored, without
     *  calling a plugin: app boot applies them (restoreKeepAwakeAtBoot,
     *  restoreDeckSleepAtBoot, the latter keeping wake-on-key-press
     *  coupled with keepAwake). */
    showStored(): void {
        try {
            this.state.enabled = storedKeepAwake();
            this.state.deckEnabled = storedWakeOnKeyPress();
        } catch (e) {
            this.state.error = e instanceof Error ? e.message : String(e);
        }
    }

    /** Shows both power options as the plugin stores them. */
    async loadPowerOptions(): Promise<void> {
        this.state.power = await loadDeckPowerOptions();
    }

    toggle(): void {
        this.fold.toggle();
    }

    /** Stores and shows the state the plugin answers once the window flag
     *  is applied. A refused or failed change puts the box back by hand,
     *  as onToggleDeck does: an unchanged state renders nothing. */
    async onToggle(ev: Event): Promise<void> {
        const box = ev.target as HTMLInputElement;
        const checked = box.checked;
        this.state.error = "";
        try {
            const r = await KeepAwakePlugin.setEnabled({ enabled: checked });
            this.state.enabled = r.enabled;
            localStorage.setItem(KEEP_AWAKE_STORAGE_KEY, r.enabled ? "true" : "false");
            this._bus?.trigger(Events.OPTIONS_STATUS_CHANGED, {});
        } catch (e) {
            this.state.error = e instanceof Error ? e.message : String(e);
            this.state.enabled = !checked;
        }
        box.checked = this.state.enabled;
    }

    /** Turning it on first turns on the keepAwake power option it depends
     *  on (deckSleepCoupling), and says so; when that option stays off,
     *  this one does too and the error says why. The checkbox is set back
     *  by hand: an unchanged state renders nothing. */
    async onToggleDeck(ev: Event): Promise<void> {
        const box = ev.target as HTMLInputElement;
        const checked = box.checked;
        this.state.error = "";
        this.state.notice = "";
        try {
            const power = await loadDeckPowerOptions();
            const r = await applyDeckSleepChange(
                { wakeOnKeyPress: this.state.deckEnabled, keepAwake: power.keepAwake },
                { setting: "wakeOnKeyPress", enabled: checked },
                deckSleepEffects(this._bus),
            );
            this.state.deckEnabled = r.settings.wakeOnKeyPress;
            if (r.power) this.state.power = r.power;
            if (r.notice) this.state.notice = this.t(r.notice);
            if (r.coupledError) this.state.error = r.coupledError;
        } catch (e) {
            this.state.error = e instanceof Error ? e.message : String(e);
            this.state.deckEnabled = !checked;
        }
        box.checked = this.state.deckEnabled;
    }

    /** The checkbox shows what the plugin stored, so a refused change
     *  puts it back and says why. `input` is the checkbox itself: the
     *  state did not change, so no render would uncheck it. Turning
     *  keepAwake off also turns off the deck kept lit, which depends on
     *  it (deckSleepCoupling), and says so. */
    async togglePowerOption(
        name: keyof DeckPowerOptions,
        enabled: boolean,
        input?: { checked: boolean },
    ): Promise<void> {
        this.state.error = "";
        this.state.notice = "";
        try {
            if (name === "keepAwake") {
                const r = await applyDeckSleepChange(
                    { wakeOnKeyPress: storedWakeOnKeyPress(), keepAwake: this.state.power.keepAwake },
                    { setting: "keepAwake", enabled },
                    deckSleepEffects(this._bus),
                );
                if (r.power) this.state.power = r.power;
                this.state.deckEnabled = r.settings.wakeOnKeyPress;
                if (r.notice) this.state.notice = this.t(r.notice);
                if (r.coupledError) this.state.error = r.coupledError;
            } else {
                this.state.power = await setDeckPowerOption(name, enabled);
            }
            streamDeckEventLog.add(`power ${name} → ${this.state.power[name] ? "ON" : "OFF"}`);
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            this.state.error = msg;
            streamDeckEventLog.add(`setPowerOptions ERROR: ${msg}`);
        }
        if (input) input.checked = this.state.power[name];
    }
}
