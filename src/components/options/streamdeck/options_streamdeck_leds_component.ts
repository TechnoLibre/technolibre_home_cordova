import { onWillUnmount, useState, xml } from "@odoo/owl";

import { Events } from "../../../constants/events";
import { EnhancedComponent } from "../../../js/enhancedComponent";
import { HeadingComponent } from "../../heading/heading_component";
import {
    clampNeoLedBrightness,
    NEO_LED_BRIGHTNESS_MIN,
    storeNeoLedSettings,
    storedNeoLedSettings,
    type NeoLedSettings,
} from "../../../services/streamdeck/neoLeds";

/**
 * The settings page of the Stream Deck Neo's touch point LEDs,
 * /options/streamdeck/leds: the LEDs on or off, when they glow at rest,
 * their colour, the flash on a press and the maximum brightness. Each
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

    /** Stores the settings with change applied; the bus carries them to
     *  the controller and back to this page. */
    set(change: Partial<NeoLedSettings>): void {
        const next: NeoLedSettings = { ...this.state.settings, ...change };
        this.state.settings = next;
        storeNeoLedSettings(next, this.env?.eventBus);
    }
}
