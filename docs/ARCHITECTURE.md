# Architecture

## Table of contents

- [Layers](#layers)
- [Request flow](#request-flow)
- [Design rules](#design-rules)

## Layers

| Layer | Namespace / path | Role |
| --- | --- | --- |
| Contracts | `Contract` | `SearchProviderInterface` (one group, tagged `nowo_search_kit.provider`), `SearchContextScopeResolverInterface` (1.7; `SearchScopeResolverInterface` deprecated), `SearchEngineInterface`, `MenuTreeSourceInterface` |
| Model | `Model` | `SearchQuery` (text, userIdentifier, deprecated user, limit, scope), `SearchContext` (page + user as plain values, for the scope resolver), `SearchGroup`, `SearchItem` (safe URL check), `SearchBadge`, `SearchScope` |
| Engine | `Search` | `SearchEngine`: min length, providers in priority order, empty groups skipped, rows cut, failures logged and skipped |
| Built-in providers | `Provider`, `Scope` | `MenuPagesProvider` (DashboardMenuBundle menus, duck-typed), `NullScopeResolver` |
| HTTP | `Controller` | `SearchController`: user + role, per-user limiter, input limits, JSON, no-store; `ActionsController` (1.14.0): the provider actions of the empty box, on demand |
| Icons | `Icon` | `SearchIcons`: UX Icons with the built-in SVG fallback |
| View | `Twig`, `Form`, `Resources/views` | `SearchKitExtension` (`nowo_search_kit_*` functions), `SearchFieldType`, `search.html.twig` |
| DI | `DependencyInjection` | Flat configuration tree, rate limiter + asset package prepend, Twig paths pass |
| Browser | `Resources/assets/src` | `GlobalSearch` (DOM, keyboard, fetch), recents, highlighting, URL guard, IIFE / Stimulus entries; built file in `Resources/public/js` |
| Styles | `Resources/public/css` | `nowo-search.css` (field, tokens), `nowo-search-popover.css` (dropdown, lazy) |

## Request flow

1. The browser sends `GET /search?q=…&scope=…` (debounced, the previous request aborted).
2. `SearchController` → signed-in user granted `role`? → limiter `nowo_search_kit` (key = SHA-256 of the user
   identifier) → `q` cut to `max_length`, `scope` kept only when it matches `SearchScope::ID_PATTERN`.
3. `SearchEngine::search()` trims the text, returns nothing below `min_length` (unless it matches
   `min_length_exempt_patterns`: then it calls only the providers implementing
   `MinLengthExemptSearchProviderInterface`), then calls each provider with one `SearchQuery`.
4. Groups are serialised (`SearchGroup::toArray()`), row icons rendered through `SearchIcons::render()`; the response is
   `no-store, private`.

## Design rules

- The application decides what a user may see; the kit never queries application data and never leaks counts.
- Stateless services only (FrankenPHP worker mode); no per-request caches.
- Text reaches the DOM through text nodes; row icon SVG from the icon set is cleaned by `sanitizeSvg()` (`svg.ts`) and
  appended as nodes — no HTML string is assigned anywhere (lint rule).
- URLs are checked on both sides: `SearchItem` refuses anything but paths and http(s); the browser re-checks before
  rendering and navigating, and stores only same-site paths as recents.
