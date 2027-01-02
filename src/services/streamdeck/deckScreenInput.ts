/**
 * The deck's input as the key editor's live view sends it: a key pressed
 * and released, a Neo touch point tapped, a Plus dial turned or pressed,
 * the Plus's touch strip touched. Each event has the shape the plugin
 * gives the same input, marked onScreen.
 *
 * listenDeckInput subscribes ONE handler to an input from the plugin and
 * from here together, so an event sent from the screen runs the very
 * function a hardware event of that name runs: the controller's key and
 * touch-point handlers, the now-playing screens' dial and strip handlers,
 * the camera streamer's stop, the event log. Nothing here runs an action
 * itself, and a handler that must tell the two apart reads onScreen.
 *
 * emit calls the listeners of its name in their subscription order; a
 * listener that throws is logged and the next one still runs.
 */
import type { PluginListenerHandle } from "@capacitor/core";
import type { DialPressEvent, DialRotateEvent, KeyEvent, LcdTouchEvent, NeoTouchEvent } from "../../plugins/streamDeckPlugin";

/** The deck inputs the screen sends, by the plugin's event name. */
export interface DeckInputEvents {
    keyChanged: KeyEvent;
    neoTouched: NeoTouchEvent;
    dialRotated: DialRotateEvent;
    dialPressed: DialPressEvent;
    lcdTouched: LcdTouchEvent;
}

export type DeckInputName = keyof DeckInputEvents;

type Handler<N extends DeckInputName> = (ev: DeckInputEvents[N]) => void;

export class DeckScreenInput {
    private readonly handlers = new Map<DeckInputName, Set<(ev: never) => void>>();

    /** Calls fn with each event of name sent from the screen; the handle unsubscribes. */
    addListener<N extends DeckInputName>(name: N, fn: Handler<N>): PluginListenerHandle {
        const set = this.handlers.get(name) ?? new Set();
        set.add(fn as (ev: never) => void);
        this.handlers.set(name, set);
        return { remove: async () => { set.delete(fn as (ev: never) => void); } };
    }

    /** Sends ev, marked onScreen, to the listeners of name; returns how many it reached. */
    emit<N extends DeckInputName>(name: N, ev: DeckInputEvents[N]): number {
        const marked = { ...ev, onScreen: true } as DeckInputEvents[N];
        const list = [...(this.handlers.get(name) ?? [])] as Handler<N>[];
        for (const fn of list) {
            try {
                fn(marked);
            } catch (e) {
                console.warn(`[deck-screen-input] ${name} listener:`, e);
            }
        }
        return list.length;
    }
}

/** What listenDeckInput needs of the plugin: the overloads of StreamDeckPlugin's addListener for the five inputs. */
export interface DeckInputPlugin {
    addListener(eventName: "keyChanged", listener: (ev: KeyEvent) => void): Promise<PluginListenerHandle>;
    addListener(eventName: "neoTouched", listener: (ev: NeoTouchEvent) => void): Promise<PluginListenerHandle>;
    addListener(eventName: "dialRotated", listener: (ev: DialRotateEvent) => void): Promise<PluginListenerHandle>;
    addListener(eventName: "dialPressed", listener: (ev: DialPressEvent) => void): Promise<PluginListenerHandle>;
    addListener(eventName: "lcdTouched", listener: (ev: LcdTouchEvent) => void): Promise<PluginListenerHandle>;
}

/** The overloads above as one signature: name and listener always go together. */
type AnyInputListen = (eventName: DeckInputName, listener: (ev: never) => void) => Promise<PluginListenerHandle>;

/**
 * Subscribes fn to name on the plugin and on screen: the same function
 * takes both. The handle removes both subscriptions. A plugin that
 * refuses the subscription rejects as before, the screen's subscription
 * removed.
 */
export async function listenDeckInput<N extends DeckInputName>(
    plugin: DeckInputPlugin, name: N, fn: Handler<N>, screen: Pick<DeckScreenInput, "addListener"> = deckScreenInput,
): Promise<PluginListenerHandle> {
    const own = screen.addListener(name, fn);
    let native: PluginListenerHandle;
    try {
        native = await (plugin.addListener as AnyInputListen).call(plugin, name, fn);
    } catch (e) {
        await own.remove();
        throw e;
    }
    return {
        remove: async () => {
            await own.remove();
            await native.remove();
        },
    };
}

/** The screen input the app's deck handlers listen to and the key editor sends into. */
export const deckScreenInput = new DeckScreenInput();
