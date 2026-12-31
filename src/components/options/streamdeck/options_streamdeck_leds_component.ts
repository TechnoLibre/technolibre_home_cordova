import { onWillUnmount, useState, xml } from "@odoo/owl";

import { Events } from "../../../constants/events";
import { EnhancedComponent } from "../../../js/enhancedComponent";
import { HeadingComponent } from "../../heading/heading_component";
import {
    clampNeoLedBrightness,
    clampNeoLedOffset,
    clampNeoLedSensitivity,
    NEO_LED_BRIGHTNESS_MIN,
    NEO_LED_OFFSET_MAX,
    NEO_LED_OFFSET_STEP,
    storeNeoLedSettings,
    storedNeoLedSettings,
    type NeoLedSettings,
} from "../../../services/streamdeck/neoLeds";

/**
 * The settings page of the Stream Deck Neo's touch point LEDs,
 * /options/streamdeck/leds: the LEDs on or off, when they glow at rest,
 * their colour, the flash on a press, how the music playing colours them,
 * how strongly and how long after the sound handed over (the light/sound
 * offset), and the maximum brightness. Each
 * change is stored at once (storeNeoLedSettings), which the controller
 * hears on the bus and sends to the deck; a change made elsewhere while
 * the page is open shows here too. Turned off, only the switch stays.
 */
export class OptionsStreamDeckLedsComponent extends EnhancedComponent {
    static template = xml`
    <div id="options-streamdeck-leds-component" class="streamdeck-leds">
      <HeadingComponent title="t('streamdeck.leds.title')" breadcrumbs="breadcrumbs"/>
      <div class="streamdeck-leds__body">
        <p class="options-check__hint" t-esc="t('streamdeck.leds.intro')"/>
        <label class="options-check">
          <input type="checkbox" t-att-checked="state.settings.enabled"
                 t-on-change="(ev) => this.set({ enabled: ev.target.checked })"/>
          <t t-esc="t('streamdeck.leds.enabled')"/>
        </label>
        <p class="options-check__hint" t-esc="t('streamdeck.leds.enabled_hint')"/>
        <t t-if="state.settings.enabled">
          <fieldset class="streamdeck-leds__group">
            <legend class="streamdeck-leds__legend" t-esc="t('streamdeck.leds.idle_title')"/>
            <label class="options-check">
              <input type="radio" name="neo-led-idle" t-att-checked="state.settings.idle === 'off'"
                     t-on-change="() => this.set({ idle: 'off' })"/>
              <t t-esc="t('streamdeck.leds.idle_off')"/>
            </label>
            <label class="options-check">
              <input type="radio" name="neo-led-idle" t-att-checked="state.settings.idle === 'always'"
                     t-on-change="() => this.set({ idle: 'always' })"/>
              <t t-esc="t('streamdeck.leds.idle_always')"/>
            </label>
            <label class="options-check">
              <input type="radio" name="neo-led-idle" t-att-checked="state.settings.idle === 'usable'"
                     t-on-change="() => this.set({ idle: 'usable' })"/>
              <t t-esc="t('streamdeck.leds.idle_usable')"/>
            </label>
            <p class="options-check__hint" t-esc="t('streamdeck.leds.idle_usable_hint')"/>
          </fieldset>
          <fieldset class="streamdeck-leds__group">
            <legend class="streamdeck-leds__legend" t-esc="t('streamdeck.leds.colour_title')"/>
            <label class="options-check">
              <input type="radio" name="neo-led-colour" t-att-checked="state.settings.colour === 'action'"
                     t-on-change="() => this.set({ colour: 'action' })"/>
              <t t-esc="t('streamdeck.leds.colour_action')"/>
            </label>
            <label class="options-check">
              <input type="radio" name="neo-led-colour" t-att-checked="state.settings.colour === 'white'"
                     t-on-change="() => this.set({ colour: 'white' })"/>
              <t t-esc="t('streamdeck.leds.colour_white')"/>
            </label>
          </fieldset>
          <label class="options-check">
            <input type="checkbox" t-att-checked="state.settings.flash"
                   t-on-change="(ev) => this.set({ flash: ev.target.checked })"/>
            <t t-esc="t('streamdeck.leds.flash')"/>
          </label>
          <p class="options-check__hint" t-esc="t('streamdeck.leds.flash_hint')"/>
          <fieldset class="streamdeck-leds__group">
            <legend class="streamdeck-leds__legend" t-esc="t('streamdeck.leds.music_title')"/>
            <p class="options-check__hint" t-esc="t('streamdeck.leds.music_intro')"/>
            <label class="options-check">
              <input type="radio" name="neo-led-music" t-att-checked="state.settings.music === 'off'"
                     t-on-change="() => this.set({ music: 'off' })"/>
              <t t-esc="t('streamdeck.leds.music_off')"/>
            </label>
            <label class="options-check">
              <input type="radio" name="neo-led-music" t-att-checked="state.settings.music === 'spectrum'"
                     t-on-change="() => this.set({ music: 'spectrum' })"/>
              <t t-esc="t('streamdeck.leds.music_spectrum')"/>
            </label>
            <p class="options-check__hint" t-esc="t('streamdeck.leds.music_spectrum_hint')"/>
            <label class="options-check">
              <input type="radio" name="neo-led-music" t-att-checked="state.settings.music === 'split'"
                     t-on-change="() => this.set({ music: 'split' })"/>
              <t t-esc="t('streamdeck.leds.music_split')"/>
            </label>
            <label class="options-check">
              <input type="radio" name="neo-led-music" t-att-checked="state.settings.music === 'pulse'"
                     t-on-change="() => this.set({ music: 'pulse' })"/>
              <t t-esc="t('streamdeck.leds.music_pulse')"/>
            </label>
            <label class="options-check">
              <input type="radio" name="neo-led-music" t-att-checked="state.settings.music === 'level'"
                     t-on-change="() => this.set({ music: 'level' })"/>
              <t t-esc="t('streamdeck.leds.music_level')"/>
            </label>
            <label t-if="state.settings.music !== 'off'" class="streamdeck-leds__slider">
              <span t-esc="t('streamdeck.leds.sensitivity', { percent: state.settings.sensitivity })"/>
              <input type="range" min="0" max="100" step="10"
                     t-att-value="state.settings.sensitivity"
                     t-on-input="(ev) => this.set({ sensitivity: clampSensitivity(ev.target.value) })"/>
            </label>
            <t t-if="state.settings.music !== 'off'">
              <label class="streamdeck-leds__slider">
                <span t-esc="t('streamdeck.leds.offset', { ms: state.settings.offset })"/>
                <input type="range" min="0" t-att-max="offsetMax" t-att-step="offsetStep"
                       t-att-value="state.settings.offset"
                       t-on-input="(ev) => this.set({ offset: clampOffset(ev.target.value) })"/>
              </label>
              <p class="options-check__hint" t-esc="t('streamdeck.leds.offset_hint')"/>
            </t>
          </fieldset>
          <label class="streamdeck-leds__slider">
            <span t-esc="t('streamdeck.leds.brightness', { percent: state.settings.brightness })"/>
            <input type="range" t-att-min="brightnessMin" max="100" step="10"
                   t-att-value="state.settings.brightness"
                   t-on-input="(ev) => this.set({ brightness: clamp(ev.target.value) })"/>
          </label>
        </t>
      </div>
    </div>
  `;

    static components = { HeadingComponent };

    readonly brightnessMin = NEO_LED_BRIGHTNESS_MIN;
    readonly offsetMax = NEO_LED_OFFSET_MAX;
    readonly offsetStep = NEO_LED_OFFSET_STEP;

    setup(): void {
        this.state = useState({ settings: storedNeoLedSettings() });
        const bus = this.env?.eventBus as EventTarget | undefined;
        const onChange = (e: Event) => {
            const settings = (e as CustomEvent<{ settings?: NeoLedSettings }>).detail?.settings;
            if (settings) this.state.settings = { ...settings };
        };
        bus?.addEventListener(Events.STREAMDECK_NEO_LEDS, onChange);
        onWillUnmount(() => bus?.removeEventListener(Events.STREAMDECK_NEO_LEDS, onChange));
    }

    get breadcrumbs(): Array<{ label: string; url: string }> {
        return [
            { label: this.t("options.title"), url: "/options" },
            { label: this.t("options.streamdeck"), url: "/options#streamdeck" },
        ];
    }

    /** A slider's value as a stored brightness. */
    clamp(value: string): number {
        return clampNeoLedBrightness(Number(value));
    }

    /** A slider's value as a stored sensitivity. */
    clampSensitivity(value: string): number {
        return clampNeoLedSensitivity(Number(value));
    }

    /** A slider's value as a stored light/sound offset. */
    clampOffset(value: string): number {
        return clampNeoLedOffset(Number(value));
    }

    /** Stores the settings with change applied; the bus carries them to
     *  the controller and back to this page. */
    set(change: Partial<NeoLedSettings>): void {
        const next: NeoLedSettings = { ...this.state.settings, ...change };
        this.state.settings = next;
        storeNeoLedSettings(next, this.env?.eventBus);
    }
}
