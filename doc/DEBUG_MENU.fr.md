
# Menu de débogage (⋮)

Chaque en-tête de page d'ERPLibre Home Mobile expose un bouton **⋮** (points de
suspension verticaux) dans le coin supérieur droit. Son but est de donner à Claude
Code le contexte nécessaire pour identifier quel fichier source pilote l'écran
actuellement visible sur l'appareil.

## Ce qu'il affiche

Toucher **⋮ → 🐛 Debug** ouvre une surcouche de trois lignes :

```
Vue       : Options › Transcription
Composant : options_transcription_component.ts
Route     : /options/transcription
```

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