import { onMounted, onWillUnmount, useState, xml } from "@odoo/owl";
import type { EventBus } from "@odoo/owl";
import { EnhancedComponent } from "../../../js/enhancedComponent";
import { Events } from "../../../constants/events";
import { KeepAwakePlugin } from "../../../plugins/keepAwakePlugin";
import type { DeckPowerOptions } from "../../../plugins/streamDeckPlugin";
import { useFeatureSection } from "../../../utils/featureSection";
import { returnToOptionsAt, useOptionsFold, type OptionsFold } from "../fold/optionsFold";
import { OptionsIconComponent } from "../optionsIcons";
import {
    applyDeckSleepChange,
    deckSleepEffects,
    isDeckSleepMode,
    needsBatteryExemption,
    storedDeckSleep,
    type DeckSleepMode,
} from "../../../services/deckSleepCoupling";
import {
    DECK_POWER_DEFAULTS,
    loadDeckBatteryExempt,
    loadDeckPowerOptions,
    requestDeckBatteryExemption,
    setDeckPowerOption,
} from "../../../services/streamDeckPowerOptions";
import { streamDeckEventLog } from "../../../services/streamDeckEventLog";
import {
    KEEP_AWAKE_STORAGE_KEY,
    storedKeepAwake,
} from "../../../services/keepAwakePreference";

/**
 * Options › Sleep: the phone's screen kept on, then every setting of the
 * Stream Deck while the phone sleeps, grouped: what the deck does with
 * the screen off (deckSleep: dark, lit with every key, lit for the music
 * only, lit for the music with the Neo's lights, whose ⚙ opens their
 * settings page), the phone kept awake while a deck is connected (the keepAwake
 * power option), and a deck key press turning the screen on (the
 * showOverLockScreen power option).
 *
 * « Prevent sleep » sets FLAG_KEEP_SCREEN_ON on the activity window
 * through KeepAwakePlugin and persists in localStorage; app boot
 * (restoreKeepAwakeAtBoot) sets the flag again. deckSleep is stored in
 * localStorage, and a deck kept lit depends on keepAwake (deckSleepCoupling):
 * a change of one may move the other, and the line under the group says
 * so. Both power options are stored by the plugin. Mounting only shows
 * the stored values; app boot applies them.
 *
 * A deck kept lit with the app not exempt from battery optimization gets
 * a warning and a button to the system list (needsBatteryExemption): the
 * exemption is read on mount, after each lit choice, and each time the
 * page is visible again, as on the return from that list.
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
                  <input type="radio" name="deck-sleep" value="off"
                         t-att-checked="state.deckSleep === 'off'"
                         t-on-change="(ev) => this.onDeckSleep('off', ev.target)" />
                  <t t-esc="t('sleep.deck_mode_off')"/>
                </label>
                <p class="options-check__hint"
                   t-esc="t('sleep.deck_mode_off_hint')"/>
              </div>
              <div class="options-camera-stream__setting">
                <label class="options-check">
                  <input type="radio" name="deck-sleep" value="lit"
                         t-att-checked="state.deckSleep === 'lit'"
                         t-on-change="(ev) => this.onDeckSleep('lit', ev.target)" />
                  <t t-esc="t('sleep.deck_awake')"/>
                </label>
                <p class="options-check__hint"
                   t-esc="t('sleep.deck_awake_hint')"/>
              </div>
              <div class="options-camera-stream__setting">
                <label class="options-check">
                  <input type="radio" name="deck-sleep" value="media"
                         t-att-checked="state.deckSleep === 'media'"
                         t-on-change="(ev) => this.onDeckSleep('media', ev.target)" />
                  <t t-esc="t('sleep.deck_media')"/>
                </label>
                <p class="options-check__hint"
                   t-esc="t('sleep.deck_media_hint')"/>
              </div>
              <div class="options-camera-stream__setting">
                <div class="options-keep-awake__choice">
                  <label class="options-check">
                    <input type="radio" name="deck-sleep" value="neo"
                           t-att-checked="state.deckSleep === 'neo'"
                           t-on-change="(ev) => this.onDeckSleep('neo', ev.target)" />
                    <t t-esc="t('sleep.deck_neo')"/>
                  </label>
                  <button type="button" class="options-keep-awake__gear"
                          t-att-aria-label="t('sleep.deck_neo_leds_settings')"
                          t-att-title="t('sleep.deck_neo_leds_settings')"
                          t-on-click="() => this.openNeoLeds()">
                    <OptionsIconComponent name="'gear'"/>
                  </button>
                </div>
                <p class="options-check__hint"
                   t-esc="t('sleep.deck_neo_hint')"/>
              </div>
              <div t-if="batteryWarning" class="options-camera-stream__setting options-keep-awake__battery">
                <p class="options-check__hint" t-esc="t('sleep.deck_battery_warning')"/>
                <button type="button" class="options-button"
                        t-on-click="() => this.onBatteryExemption()"
                        t-esc="t('sleep.deck_battery_open')"/>
              </div>
              <p class="options-check__hint" t-esc="t('sleep.deck_needs_keep_awake')"/>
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
        // What the Stream Deck does while the phone sleeps; stored apart
        // from the screen-on flag above.
        deckSleep: "off" as DeckSleepMode,
        // Mirror of the two native power options; both off until
        // loadPowerOptions reads what the plugin stores.
        power: { ...DECK_POWER_DEFAULTS } as DeckPowerOptions,
        // Whether Android exempts the app from battery optimization; null
        // until read, and where the plugin cannot tell.
        batteryExempt: null as boolean | null,
        // Line saying which other deck setting a change moved, and why.
        notice: "",
        error: "",
    });

    private _deckListener?: (e: any) => void;
    private _powerListener?: (e: any) => void;
    private _visibleListener?: () => void;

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
            const mode = e?.detail?.mode;
            if (isDeckSleepMode(mode)) this.state.deckSleep = mode;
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
            if (this._visibleListener) {
                document.removeEventListener("visibilitychange", this._visibleListener);
            }
        });
        // Back from the system list of battery exemptions: read it again.
        this._visibleListener = () => {
            if (document.visibilityState === "visible") void this.loadBatteryExempt();
        };
        onMounted(async () => {
            document.addEventListener("visibilitychange", this._visibleListener!);
            this.showStored();
            await this.loadPowerOptions();
            await this.loadBatteryExempt();
        });
    }

    /** Shows the screen-on and deck choices as stored, without calling a
     *  plugin: app boot applies them (restoreKeepAwakeAtBoot,
     *  restoreDeckSleepAtBoot, the latter keeping a deck kept lit
     *  coupled with keepAwake). */
    showStored(): void {
        try {
            this.state.enabled = storedKeepAwake();
            this.state.deckSleep = storedDeckSleep();
        } catch (e) {
            this.state.error = e instanceof Error ? e.message : String(e);
        }
    }

    /** Shows both power options as the plugin stores them. */
    async loadPowerOptions(): Promise<void> {
        this.state.power = await loadDeckPowerOptions();
    }

    /** Shows whether Android exempts the app from battery optimization. */
    async loadBatteryExempt(): Promise<void> {
        this.state.batteryExempt = await loadDeckBatteryExempt();
    }

    /** The warning under the deck choices: a deck kept lit, the app not
     *  exempt from battery optimization. */
    get batteryWarning(): boolean {
        return needsBatteryExemption(this.state.deckSleep, this.state.batteryExempt);
    }

    /** Opens the system list of battery exemptions, where the user picks
     *  the app; the answer is read again on the return
     *  (visibilitychange). A phone without the list gets the error. */
    async onBatteryExemption(): Promise<void> {
        this.state.error = "";
        try {
            const r = await requestDeckBatteryExemption();
            if (r.alreadyExempt) this.state.batteryExempt = true;
        } catch (e) {
            this.state.error = e instanceof Error ? e.message : String(e);
        }
    }

    toggle(): void {
        this.fold.toggle();
    }

    /**
     * Opens the settings of the Neo's touch point lights. The current entry
     * becomes /options#keep-awake first, so Back lands on this row open.
     */
    openNeoLeds(): void {
        returnToOptionsAt("keep-awake");
        this.navigate("/options/streamdeck/leds");
    }

    /** Stores and shows the state the plugin answers once the window flag
     *  is applied. A refused or failed change puts the box back by hand,
     *  as onDeckSleep does: an unchanged state renders nothing. */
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

    /** Choosing a deck kept lit ("lit", "media", "neo") first turns on the
     *  keepAwake power option it depends on (deckSleepCoupling), and says
     *  so; when that option stays off, the deck stays as it was and the
     *  error says why. A deck left lit reads the battery exemption again,
     *  for the warning. `input` is the radio touched: when the choice did
     *  not take, it is unchecked and the radio of the choice in force
     *  checked again by hand, as an unchanged state renders nothing. */
    async onDeckSleep(mode: DeckSleepMode, input?: HTMLInputElement | { checked: boolean }): Promise<void> {
        this.state.error = "";
        this.state.notice = "";
        try {
            const power = await loadDeckPowerOptions();
            const r = await applyDeckSleepChange(
                { deckSleep: this.state.deckSleep, keepAwake: power.keepAwake },
                { setting: "deckSleep", mode },
                deckSleepEffects(this._bus),
            );
            this.state.deckSleep = r.settings.deckSleep;
            if (r.power) this.state.power = r.power;
            if (r.notice) this.state.notice = this.t(r.notice);
            if (r.coupledError) this.state.error = r.coupledError;
        } catch (e) {
            this.state.error = e instanceof Error ? e.message : String(e);
        }
        if (this.state.deckSleep !== "off") await this.loadBatteryExempt();
        if (input && this.state.deckSleep !== mode) {
            input.checked = false;
            const kept = (input as HTMLInputElement).closest?.(".options-keep-awake__deck")?.querySelector?.(
                `input[name="deck-sleep"][value="${this.state.deckSleep}"]`,
            ) as HTMLInputElement | null | undefined;
            if (kept) kept.checked = true;
        }
    }

    /** The checkbox shows what the plugin stored, so a refused change
     *  puts it back and says why. `input` is the checkbox itself: the
     *  state did not change, so no render would uncheck it. Turning
     *  keepAwake off also lets a deck kept lit go dark, as it depends on
     *  keepAwake (deckSleepCoupling), and says so. */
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
                    { deckSleep: storedDeckSleep(), keepAwake: this.state.power.keepAwake },
                    { setting: "keepAwake", enabled },
                    deckSleepEffects(this._bus),
                );
                if (r.power) this.state.power = r.power;
                this.state.deckSleep = r.settings.deckSleep;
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
