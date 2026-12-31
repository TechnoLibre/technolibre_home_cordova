/**
 * The page actions a screen hands to HeadingComponent's ⋮ menu. The menu
 * lists them in the given order, above « Debug », which stays last.
 *
 * id becomes the item's DOM id (`heading-action-<id>`), for the tests and
 * the UI automation; label is the shown text, already translated; a
 * disabled action stays listed, with aria-disabled, and does nothing.
 */
export interface HeadingAction {
    id: string;
    label: string;
    onSelect: () => void;
    disabled?: boolean;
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
