<!---------------------------->
<!-- multilingual suffix: en, fr -->
<!-- no suffix: en -->
<!---------------------------->

<!-- [en] -->
# Debug Menu (⋮)

Every page header in ERPLibre Home Mobile exposes a **⋮** (vertical ellipsis) button
in the top-right corner. Its purpose is to give Claude Code the context it needs to
identify which source file drives the screen currently visible on the device.

## What it shows

Tapping **⋮ → 🐛 Debug** opens an overlay with three lines:

<!-- [fr] -->
# Menu de débogage (⋮)

Chaque en-tête de page d'ERPLibre Home Mobile expose un bouton **⋮** (points de
suspension verticaux) dans le coin supérieur droit. Son but est de donner à Claude
Code le contexte nécessaire pour identifier quel fichier source pilote l'écran
actuellement visible sur l'appareil.

## Ce qu'il affiche

Toucher **⋮ → 🐛 Debug** ouvre une surcouche de trois lignes :

<!-- [common] -->
```
Vue       : Options › Transcription
Composant : options_transcription_component.ts
Route     : /options/transcription
```

<!-- [en] -->
| Field | Meaning |
|-------|---------|
| `Vue` | Human-readable breadcrumb trail + page title |
| `Composant` | Source file name for the component (note / heading pages) |
| `Route` | Current `window.location.pathname` |

`HeadingComponent`-backed pages (Options sub-pages, Servers…) show `Vue` + `Route`
only, because the component file is always `heading_component.ts` there — the
sub-page identity is captured by the route and breadcrumb trail.

## Page actions

A page that uses `HeadingComponent` hands its own actions to the ⋮ menu
through the `actions` prop: a list of `HeadingAction` (`id`, `label`,
`onSelect`, optional `disabled`, `icon`, `checked`) from `heading_actions.ts`.
They are listed in order above **🐛 Debug**, which stays last and keeps its
look; each item's DOM id is `heading-action-<id>`. `icon` names a stroke
glyph of `HEADING_ICONS`, drawn before the label and hidden from screen
readers. An action with `checked` is a setting: its item is a
`menuitemcheckbox` whose `aria-checked` follows `checked`, with a check mark
after the label while it is on. The menu is a real menu: opening focuses its first
item, the arrows, Home and End move between the items, Escape closes it and
gives the focus back to ⋮, and a touch outside closes it. A disabled action
stays listed with `aria-disabled` and does nothing.

| Page | Action |
|------|--------|
| Applications › Gallery | Receive photos over the network (Android); Auto-rotate, a checked setting |
| Media | Receive through the internal web server |
| An album of the media library | Receive through the internal web server |

## Create a debug note

The overlay also contains a **📝 Ajouter une note** button. Tapping it creates a
new note pre-filled with the debug text and navigates to it. This lets you paste
the context directly into a conversation with Claude Code.

## Implementation

| File | Role |
|------|------|
| `src/utils/debugUtils.ts` | Pure `buildViewPath(crumbs, title)` helper |
| `src/components/heading/heading_component.ts` | ⋮ menu + debug dialog for all HeadingComponent pages |
| `src/components/heading/heading_actions.ts` | `HeadingAction`, its icons and the menu's arrow-key rule |
| `src/components/note/note_component.ts` | ⋮ menu + debug dialog for the note editor |
| `src/components/note_list/note_list_component.ts` | ⋮ menu + debug dialog for the note list |
| `src/components/tags/tag_notes_component.ts` | ⋮ menu + debug dialog for the tag view |
| `src/components/note/note_component.scss` | Shared CSS for `.breadcrumb__options-*` classes |
| `src/components/heading/heading_component.scss` | `.debug-dialog__message` monospace style |

The `⋮` CSS classes (`breadcrumb__options-wrap`, `breadcrumb__options-btn`,
`breadcrumb__options-menu`, `breadcrumb__options-item`) are defined in
`note_component.scss` and loaded globally via `src/css/components.scss`, so all
components can reuse them without duplication.

## Adding ⋮ to a new page

1. Add `showOptionsMenu: false` and `debugDialog: { visible: false, message: "" }`
   to the component state.
2. Copy the `⋮` button markup and menu from an existing component.
3. Set the `message` in `onDebugClick` using `buildViewPath` from `debugUtils.ts`.
4. Add the debug overlay template (reuses `.error-dialog-overlay` / `.error-dialog`
   CSS already defined in `note_component.scss`).

<!-- [fr] -->
| Champ | Signification |
|-------|---------------|
| `Vue` | Fil d'Ariane lisible + titre de la page |
| `Composant` | Nom du fichier source du composant (pages note / heading) |
| `Route` | `window.location.pathname` courant |

Les pages portées par `HeadingComponent` (sous-pages d'Options, Serveurs…)
n'affichent que `Vue` + `Route`, car le fichier du composant y est toujours
`heading_component.ts` — l'identité de la sous-page est portée par la route et le
fil d'Ariane.

## Actions de la page

Une page qui utilise `HeadingComponent` donne ses propres actions au menu ⋮
par la propriété `actions` : une liste de `HeadingAction` (`id`, `label`,
`onSelect`, `disabled`, `icon` et `checked` facultatifs) de
`heading_actions.ts`. Elles sont listées dans l'ordre au-dessus de
**🐛 Debug**, qui reste le dernier et garde son allure ; l'id DOM de chaque
élément est `heading-action-<id>`. `icon` nomme un pictogramme au trait de
`HEADING_ICONS`, dessiné avant le libellé et caché aux lecteurs d'écran.
Une action avec `checked` est un réglage : son élément est un
`menuitemcheckbox` dont `aria-checked` suit `checked`, avec une coche après
le libellé tant qu'il est actif. Le menu est un vrai
menu : l'ouvrir met le focus sur son premier élément, les flèches, Début et
Fin passent d'un élément à l'autre, Échap le ferme et rend le focus à ⋮, et
une touche en dehors le ferme. Une action désactivée reste listée avec
`aria-disabled` et ne fait rien.

| Page | Action |
|------|--------|
| Applications › Galerie | Recevoir des photos par le réseau (Android) ; Rotation automatique, un réglage coché |
| Médias | Recevoir par serveur web interne |
| Un album de la médiathèque | Recevoir par serveur web interne |

## Créer une note de débogage

La surcouche contient aussi un bouton **📝 Ajouter une note**. Le toucher crée une
note préremplie avec le texte de débogage et y navigue. Cela permet de coller le
contexte directement dans une conversation avec Claude Code.

## Implémentation

| Fichier | Rôle |
|---------|------|
| `src/utils/debugUtils.ts` | Fonction pure `buildViewPath(crumbs, title)` |
| `src/components/heading/heading_component.ts` | Menu ⋮ + dialogue de débogage pour toutes les pages HeadingComponent |
| `src/components/heading/heading_actions.ts` | `HeadingAction`, ses pictogrammes et la règle des flèches du menu |
| `src/components/note/note_component.ts` | Menu ⋮ + dialogue de débogage pour l'éditeur de note |
| `src/components/note_list/note_list_component.ts` | Menu ⋮ + dialogue de débogage pour la liste de notes |
| `src/components/tags/tag_notes_component.ts` | Menu ⋮ + dialogue de débogage pour la vue par tag |
| `src/components/note/note_component.scss` | CSS partagé des classes `.breadcrumb__options-*` |
| `src/components/heading/heading_component.scss` | Style monospace de `.debug-dialog__message` |

Les classes CSS du `⋮` (`breadcrumb__options-wrap`, `breadcrumb__options-btn`,
`breadcrumb__options-menu`, `breadcrumb__options-item`) sont définies dans
`note_component.scss` et chargées globalement via `src/css/components.scss` : tous
les composants peuvent donc les réutiliser sans duplication.

## Ajouter le ⋮ à une nouvelle page

1. Ajouter `showOptionsMenu: false` et `debugDialog: { visible: false, message: "" }`
   à l'état du composant.
2. Copier le balisage du bouton `⋮` et son menu depuis un composant existant.
3. Renseigner le `message` dans `onDebugClick` avec `buildViewPath` de
   `debugUtils.ts`.
4. Ajouter le gabarit de la surcouche de débogage (il réutilise le CSS
   `.error-dialog-overlay` / `.error-dialog` déjà défini dans
   `note_component.scss`).
