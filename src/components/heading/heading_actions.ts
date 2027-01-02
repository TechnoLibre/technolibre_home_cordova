/**
 * The stroke icons a HeadingAction may show before its label, drawn on a
 * 24×24 grid like the Options page's: each value is the `d` of one `<path>`
 * the menu strokes in the item's text colour, without fill.
 */
export const HEADING_ICONS = {
    // A phone upright between two curved arrows turning clockwise
    autoRotate: "M9 7h6v10H9zM16 3.5a9 9 0 0 1 4.5 7.5M18.5 9.5l2 1.5 1.5-2M8 20.5A9 9 0 0 1 3.5 13M5.5 14.5l-2-1.5-1.5 2",
    // An arrow coming down into a picture: a frame and its mountains
    receive: "M12 2v7M9 6l3 3 3-3M3 12h18v9H3zM3 19l5-4 4 3 3-2 6 4",
} as const;

export type HeadingIconName = keyof typeof HEADING_ICONS;

/** The check mark a checked action shows after its label. */
export const HEADING_CHECK = "M5 12l5 5 9-10";

/**
 * The page actions a screen hands to HeadingComponent's ⋮ menu. The menu
 * lists them in the given order, above « Debug », which stays last.
 *
 * id becomes the item's DOM id (`heading-action-<id>`), for the tests and
 * the UI automation; label is the shown text, already translated; icon
 * names the HEADING_ICONS glyph drawn before the label, hidden from screen
 * readers; a disabled action stays listed, with aria-disabled, and does
 * nothing. An action with checked set is an on/off setting: the item is a
 * menuitemcheckbox whose aria-checked follows checked, a check mark after
 * its label while true; without checked it is a plain menuitem.
 */
export interface HeadingAction {
    id: string;
    label: string;
    onSelect: () => void;
    disabled?: boolean;
    icon?: HeadingIconName;
    checked?: boolean;
}

/** The keys that move the focus within the menu. */
export type MenuKey = "ArrowDown" | "ArrowUp" | "Home" | "End";

/**
 * The index of the menu item the focus moves to from current, among count
 * items, for key: ArrowDown and ArrowUp wrap around, Home and End go to the
 * first and the last item. current -1 (no item focused) goes to the first
 * item for ArrowDown and to the last for ArrowUp. -1 when count is 0.
 */
export function menuIndex(current: number, key: MenuKey, count: number): number {
    if (count <= 0) return -1;
    switch (key) {
        case "Home":
            return 0;
        case "End":
            return count - 1;
        case "ArrowDown":
            return current < 0 ? 0 : (current + 1) % count;
        case "ArrowUp":
            return current < 0 ? count - 1 : (current - 1 + count) % count;
    }
}
