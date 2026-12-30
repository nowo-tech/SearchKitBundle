# Search Kit Bundle

[![CI](https://github.com/nowo-tech/SearchKitBundle/actions/workflows/ci.yml/badge.svg)](https://github.com/nowo-tech/SearchKitBundle/actions/workflows/ci.yml) [![Packagist Version](https://img.shields.io/packagist/v/nowo-tech/search-kit-bundle.svg?style=flat)](https://packagist.org/packages/nowo-tech/search-kit-bundle) [![Packagist Downloads](https://img.shields.io/packagist/dt/nowo-tech/search-kit-bundle.svg)](https://packagist.org/packages/nowo-tech/search-kit-bundle) [![License](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE) [![PHP](https://img.shields.io/badge/PHP-8.3%2B-777BB4?logo=php)](https://php.net) [![Symfony](https://img.shields.io/badge/Symfony-7.4%20%7C%208.0%20%7C%208.1%2B-000000?logo=symfony)](https://symfony.com) [![GitHub stars](https://img.shields.io/github/stars/nowo-tech/SearchKitBundle.svg?style=social&label=Star)](https://github.com/nowo-tech/SearchKitBundle) [![Coverage](https://img.shields.io/badge/Coverage-100%25-brightgreen)](#tests-and-coverage)

> ⭐ **Found this useful?** [Install from Packagist](https://packagist.org/packages/nowo-tech/search-kit-bundle) · Give it a **star** on [GitHub](https://github.com/nowo-tech/SearchKitBundle) so more developers can find it.

**Search Kit Bundle** — a global header search (command palette) for Symfony: a magnifier that stretches into a field, grouped permission-aware results from your own providers, Ctrl/⌘ K, keyboard navigation, recents, UX Icons and theme tokens.

> 📋 **Compatible with Symfony 7.4+ and 8.0–8.1+** — PHP 8.3+ (Symfony 8.x requires PHP 8.4+).

![FrankenPHP Friendly Worker Mode](docs/images/frankenphp-friendly.png)

This bundle is **FrankenPHP worker mode friendly**. See [docs/FRANKENPHP-WORKER-AUDIT.md](docs/FRANKENPHP-WORKER-AUDIT.md).

## Features

![The header search in the demo: grouped results under the stretched field](docs/images/demo/overview.webp)

- **Header magnifier that stretches into a field** in place (no modal), results in a dropdown under it; full-width field and dropdown on phones
- **Your groups, your rules**: implement `SearchProviderInterface` once per group (Projects, Issues, Users, …) — autoconfigured, ordered by priority; the kit never decides what a user may see
- **Pages group out of the box** from [DashboardMenuBundle](https://github.com/nowo-tech/DashboardMenuBundle) menus (permission-filtered tree, breadcrumbs, deduplicated by URL)
- **Scope chip**: `SearchContextScopeResolverInterface` starts the search inside the current project / team / space; Backspace removes it
- **Keyboard first**: Ctrl/⌘ K anywhere, `/` outside fields, ↑ ↓ across groups, Enter, Ctrl/⌘ Enter for a new tab, Esc or a click outside to fold
- **Accessible**: ARIA combobox + listbox, `aria-activedescendant`, live result count, `prefers-reduced-motion`
- **Recents** (per browser, `localStorage`, text only — never HTML) and configurable **quick actions** while the query is empty
- **Safe rendering**: user text is escaped and highlighted with `<mark>` through DOM nodes; only same-site paths or http(s) URLs are ever navigated
- **Debounced, aborted requests**; JSON endpoint rate limited per user, `Cache-Control: no-store, private`, 429 `{"error": "rate_limited"}`
- **Optional UiKit integration** (REQ-UI-003): with `nowo-tech/ui-kit-bundle` ^2.2 the widget takes the host classes of the UiKit theme slots and the `--nowo-search-*` tokens follow the UiKit tokens ([templates](docs/TEMPLATES.md))
- **Overridable Twig blocks**, **theme tokens** (`--nowo-search-*`, light / dark), **Symfony UX Icons** with a built-in SVG fallback
- Framework-agnostic browser module (auto-mounted IIFE), an optional **Stimulus** wrapper and `nowo-search:state` / `nowo-search:navigate` events (morphing icons, Turbo)
- **Search everywhere (1.8.0)**, permission-aware and **deny by default** through your `SearchAccessCheckerInterface`: a **page registry** with per-locale keywords (cross-locale, never shown), a **command palette** (`>` for actions), **typed filters** (`is:open`, `assignee:me`, `project:`, `type:`) with chips and visible-only suggestions, accent / case folding, optional **fuzzy** matching, **synonyms** (built-in concept groups in 7 locales), relevance + recency **ranking**, a full **results page** and **safe recents** (references only, re-checked on every display) — see [USAGE](docs/USAGE.md#search-everywhere-180), [SECURITY](docs/SECURITY.md#anti-leak-model-180) and the ports for other bundles in [CONTRACT-240](docs/CONTRACT-240.md)
- **Entity providers (1.9.0)**: a bundle writes an `EntitySearchDefinition` (tenant, feature, fields, a DBAL or ORM query, its access check, the row) and SearchKit runs one search flow for it — escaped LIKE or full text, bounded candidates, batched access checks, a shared host visibility event (deny wins), the visible total, paging, revalidated recents and `null` on any refusal — with per-group switches (`groups.<key>`) and a contract test kit; see [Write a provider](docs/PROVIDERS.md)
- **Actions on demand (1.14.0, opt-in)**: `actions.empty_query: auto` computes the actions of the empty box when somebody approaches or opens it, not in every page; without it nothing changes — see [what to check first](docs/USAGE.md#turn-it-on)
- **FrankenPHP worker mode** friendly; 7 locales (en, es, fr, de, it, pt, nl)

## Installation

```bash
composer require nowo-tech/search-kit-bundle
```

With **Symfony Flex**, the recipe registers the bundle and creates `config/packages/nowo_search_kit.yaml` and `config/routes/nowo_search_kit.yaml` (prefix `/search`). Without Flex, see [docs/INSTALLATION.md](docs/INSTALLATION.md).

```php
// config/bundles.php
return [
    Nowo\FormKitBundle\NowoFormKitBundle::class => ['all' => true], // required dependency: the search field is a FormKit Type
    Nowo\SearchKitBundle\NowoSearchKitBundle::class => ['all' => true],
];
```

## Quick start

1. Import the routes and publish the assets (`bin/console assets:install`):

```yaml
# config/routes/nowo_search_kit.yaml
nowo_search_kit:
    resource: '@NowoSearchKitBundle/Resources/config/routes.php'
    prefix: /search
    trailing_slash_on_root: false
```

2. Add one provider per group — it returns **only what the user may open**:

```php
use Nowo\SearchKitBundle\Contract\SearchProviderInterface;
use Nowo\SearchKitBundle\Model\SearchGroup;
use Nowo\SearchKitBundle\Model\SearchItem;
use Nowo\SearchKitBundle\Model\SearchQuery;
use Symfony\Component\DependencyInjection\Attribute\AsTaggedItem;

#[AsTaggedItem(priority: 50)]
final readonly class ProjectSearchProvider implements SearchProviderInterface
{
    public function __construct(private ProjectRepository $projects)
    {
    }

    public function search(SearchQuery $query): ?SearchGroup
    {
        $rows = $this->projects->searchVisibleTo($query->userIdentifier, $query->text, $query->limit);

        return new SearchGroup('projects', 'Projects', array_map(
            static fn (Project $p): SearchItem => new SearchItem($p->getName(), '/projects/' . $p->getId(), $p->getSlug(), 'tabler:folder'),
            $rows,
        ));
    }
}
```

3. Render the search in your signed-in header:

```twig
{{ include('@NowoSearchKitBundle/search.html.twig') }}
```

Full guide: [docs/INSTALLATION.md](docs/INSTALLATION.md) · options: [docs/CONFIGURATION.md](docs/CONFIGURATION.md) · providers, scope, templates, theme, JS: [docs/USAGE.md](docs/USAGE.md).

## Requirements

- PHP `>=8.3 <8.7` (8.3 floor: typed class constants)
- Symfony 7.4, 8.0, and 8.1+
- SecurityBundle, TwigBundle, Form, Asset, RateLimiter (installed with the bundle)
- Optional: `symfony/ux-icons` (icons from your set; built-in SVG otherwise), `nowo-tech/dashboard-menu-bundle` (Pages group)

### Version information

| Version | PHP | Symfony | Status |
| --- | --- | --- | --- |
| 1.x | 8.3 – 8.5 | 7.4, 8.0, 8.1+ | Supported (bug and security fixes) |

## Demo

A Symfony 8.1 demo runs on FrankenPHP (worker mode by default); it needs no database:

```bash
make -C demo up
# Demo started at: http://localhost:8157
```

Sign in as **alice** (admin) or **bob** (password `password`), press Ctrl/⌘ K and type `shop`, `api` or `doc`. See [docs/DEMO-FRANKENPHP.md](docs/DEMO-FRANKENPHP.md).

Playwright end-to-end tests and the README screenshots (WebP under `docs/images/demo/`): `make -C demo/symfony8 test-e2e`
and `make -C demo/symfony8 demo-screenshots` (see [docs/CONTRIBUTING.md](docs/CONTRIBUTING.md)).

## Documentation

- [Installation](docs/INSTALLATION.md)
- [Configuration](docs/CONFIGURATION.md)
- [Usage](docs/USAGE.md)
- [Contributing](docs/CONTRIBUTING.md)
- [Code of Conduct](CODE_OF_CONDUCT.md)
- [Changelog](docs/CHANGELOG.md)
- [Upgrading](docs/UPGRADING.md)
- [Release](docs/RELEASE.md)
- [Security](docs/SECURITY.md)
- [Engram](docs/ENGRAM.md)
- [Spec-driven development](docs/SPEC-DRIVEN-DEVELOPMENT.md)
- [GitHub Spec Kit](docs/SPEC-KIT.md)
- [Roadmap](docs/ROADMAP.md)

### Additional documentation

- [Write a provider (1.9.0)](docs/PROVIDERS.md)
- [Usage: standard Symfony host](docs/USAGE.md#standard-symfony-host)
- [Usage: DDD / hexagonal host](docs/USAGE.md#using-it-from-a-ddd--hexagonal-application)
- [Templates (UiKit page contract)](docs/TEMPLATES.md)
- [Architecture](docs/ARCHITECTURE.md)
- [PSR evaluation](docs/PSR.md)
- [Coverage policy](docs/COVERAGE.md)
- [Demo FrankenPHP](docs/DEMO-FRANKENPHP.md)
- [FrankenPHP worker audit](docs/FRANKENPHP-WORKER-AUDIT.md)
- [GitHub CI](docs/GITHUB_CI.md)
- [GitHub About](docs/GITHUB.md)

## Tests and coverage

- Tests: PHPUnit (unit, integration, functional), Vitest (TypeScript), Playwright (demo e2e)
- PHP: 100%
- TS/JS: 96.53%
- Python: N/A

PHP line coverage: **100%** of includable `src/` (gate **100%**; strict gate `make test-coverage-100`). TypeScript coverage is the minimum of statements / branches / functions / lines (REQ-TEST-009): statements, functions and lines 100%, branches 96.53% (defensive fallbacks); Vitest thresholds 100 / 95 (branches), make gate **≥ 90%**.

```bash
make test
make test-coverage
make test-with-db            # the `database` group on MySQL 8.4 and PostgreSQL 16 (root docker-compose.yml, profile `db`)
make test-coverage-with-db
make test-ts
make qa
```

## License

MIT © 2026 Héctor Franco Aceituno / Nowo.tech
