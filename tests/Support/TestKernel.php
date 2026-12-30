<?php

declare(strict_types=1);

namespace Nowo\SearchKitBundle\Tests\Support;

use Nowo\FormKitBundle\NowoFormKitBundle;
use Nowo\SearchKitBundle\Contract\SearchContextScopeResolverInterface;
use Nowo\SearchKitBundle\Contract\SearchScopeResolverInterface;
use Nowo\SearchKitBundle\Controller\FilterValuesController;
use Nowo\SearchKitBundle\Controller\RecentController;
use Nowo\SearchKitBundle\Controller\ResultsController;
use Nowo\SearchKitBundle\Controller\SearchController;
use Nowo\SearchKitBundle\NowoSearchKitBundle;
use Nowo\SearchKitBundle\Provider\Entity\EntitySearchDefinition;
use Nowo\SearchKitBundle\Tests\Support\EntitySearch\KernelNoteDefinition;
use Nowo\SearchKitBundle\Tests\Support\EntitySearch\NoteRouteChecker;
use Nowo\SearchKitBundle\Tests\Support\EntitySearch\StubDefinition;
use Nowo\SearchKitBundle\Tests\Support\Everywhere\AssigneeValues;
use Nowo\SearchKitBundle\Tests\Support\Everywhere\HostActions;
use Nowo\SearchKitBundle\Tests\Support\Everywhere\IssuesProvider;
use Nowo\SearchKitBundle\Tests\Support\Everywhere\ProjectTabs;
use Nowo\SearchKitBundle\Tests\Support\Everywhere\RouteAccessChecker;
use Nowo\SearchKitBundle\Tests\Support\Everywhere\VetoChecker;
use Nowo\SearchKitBundle\Tests\Support\Provider\ContextScopeResolver;
use Nowo\SearchKitBundle\Tests\Support\Provider\DualScopeResolver;
use Nowo\SearchKitBundle\Tests\Support\Provider\FailingProvider;
use Nowo\SearchKitBundle\Tests\Support\Provider\FakeMenu;
use Nowo\SearchKitBundle\Tests\Support\Provider\ProjectsProvider;
use Nowo\SearchKitBundle\Tests\Support\Provider\TestScopeResolver;
use Nowo\SearchKitBundle\Tests\Support\Provider\UnusedLegacyScopeResolver;
use Nowo\UiKitBundle\NowoUiKitBundle;
use Symfony\Bundle\FrameworkBundle\FrameworkBundle;
use Symfony\Bundle\FrameworkBundle\Kernel\MicroKernelTrait;
use Symfony\Bundle\SecurityBundle\SecurityBundle;
use Symfony\Bundle\TwigBundle\TwigBundle;
use Symfony\Component\DependencyInjection\Compiler\CompilerPassInterface;
use Symfony\Component\DependencyInjection\ContainerBuilder;
use Symfony\Component\DependencyInjection\Loader\Configurator\ContainerConfigurator;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Kernel;
use Symfony\Component\Routing\Loader\Configurator\RoutingConfigurator;
use Symfony\Component\Translation\DataCollectorTranslator;
use Symfony\UX\Icons\UXIconsBundle;
use Twig\Environment;
use Twig\Extra\TwigExtraBundle\TwigExtraBundle;

use function dirname;
use function Symfony\Component\DependencyInjection\Loader\Configurator\service;

/**
 * Kernel for integration and functional tests: in-memory users (alice, bob, admin), the test providers, a fake
 * menu source and the bundle routes under /search.
 *
 * @author Héctor Franco Aceituno <hectorfranco@nowo.tech>
 * @copyright 2026 Nowo.tech
 */
final class TestKernel extends Kernel
{
    use MicroKernelTrait;

    public const string ASSET_PACKAGES_ALIAS = 'nowo_search_kit_test.assets_packages';

    /** Records every translation lookup, like the profiler does (missing messages included). */
    public const string TRANSLATOR_COLLECTOR = 'nowo_search_kit_test.translator_collector';

    /** Host resolver on the 1.7 port (SearchContextScopeResolverInterface alias). */
    public const string SCOPE_CONTEXT = 'context';

    /** Host resolver on the deprecated port only (SearchScopeResolverInterface alias), as before 1.7. */
    public const string SCOPE_LEGACY = 'legacy';

    /** Both aliases set, to different resolvers: the 1.7 port wins (the deprecated one throws if asked). */
    public const string SCOPE_BOTH = 'both';

    /** One resolver implementing both ports, aliased to the deprecated one: asked through the 1.7 port. */
    public const string SCOPE_DUAL = 'dual';

    /**
     * @param array<string, mixed> $searchKitConfig Merged over the default test configuration
     * @param bool $withUxIcons Register symfony/ux-icons
     * @param array<string, mixed>|null $uiKitConfig Register nowo-tech/ui-kit-bundle with this `nowo_ui_kit` config (null: no UiKit)
     * @param string $scopePort Which resolver port the host wires (self::SCOPE_*)
     * @param bool $everywhere Register the 1.8.0 host services (access checkers, actions, page source, issues, values)
     * @param bool $entitySearch Register the 1.9.0 entity search definitions (one autoconfigured, one tagged with a priority)
     * @param bool $withoutActionsRoute Import the bundle controllers one by one, without ActionsController (a host that lists its routes)
     * @param array<string, string>|string $prefix Prefix of the bundle's route import (one, or one per locale)
     */
    public function __construct(private readonly array $searchKitConfig = [], private readonly bool $withUxIcons = true, private readonly ?array $uiKitConfig = null, private readonly string $scopePort = self::SCOPE_CONTEXT, private readonly bool $everywhere = false, private readonly bool $entitySearch = false, private readonly bool $withoutActionsRoute = false, private readonly array|string $prefix = '/search')
    {
        parent::__construct('test', false);
    }

    public function registerBundles(): iterable
    {
        yield new FrameworkBundle();
        yield new SecurityBundle();
        yield new TwigBundle();
        // REQ-TWIG-004: Twig Extra registered like in a Flex application.
        yield new TwigExtraBundle();
        if ($this->withUxIcons) {
            yield new UXIconsBundle();
        }
        if ($this->uiKitConfig !== null) {
            yield new NowoUiKitBundle();
        }
        yield new NowoFormKitBundle();
        yield new NowoSearchKitBundle();
    }

    public function getProjectDir(): string
    {
        return dirname(__DIR__, 2);
    }

    public function getCacheDir(): string
    {
        return sys_get_temp_dir() . '/nowo-search-kit-bundle/' . md5(serialize([$this->searchKitConfig, $this->withUxIcons, $this->uiKitConfig, $this->scopePort, $this->everywhere, $this->entitySearch, $this->withoutActionsRoute, $this->prefix])) . '/cache';
    }

    public function getLogDir(): string
    {
        return sys_get_temp_dir() . '/nowo-search-kit-bundle/logs';
    }

    protected function configureContainer(ContainerConfigurator $container): void
    {
        $container->extension('framework', [
            'secret'                => 'search-kit-test',
            'test'                  => true,
            'http_method_override'  => false,
            'handle_all_throwables' => true,
            'php_errors'            => ['log' => true],
            'assets'                => ['enabled' => true],
            'form'                  => ['enabled' => true],
            'translator'            => ['enabled' => true, 'fallbacks' => ['en'], 'paths' => [__DIR__ . '/translations']],
            'default_locale'        => 'en',
            'session'               => ['storage_factory_id' => 'session.storage.factory.mock_file'],
            // Filesystem, not array: the services resetter empties array pools between browser requests.
            'cache'  => ['app' => 'cache.adapter.filesystem'],
            'router' => ['utf8' => true],
        ]);
        $container->extension('security', [
            'providers' => ['test_users' => ['memory' => ['users' => [
                'alice' => ['password' => 'x', 'roles' => ['ROLE_USER']],
                'bob'   => ['password' => 'x', 'roles' => ['ROLE_USER']],
                'admin' => ['password' => 'x', 'roles' => ['ROLE_ADMIN']],
            ]]]],
            'firewalls' => ['main' => ['lazy' => true, 'provider' => 'test_users']],
        ]);
        $container->extension('twig', ['strict_variables' => true, 'auto_reload' => true, 'paths' => [__DIR__ . '/templates' => 'SearchKitTest']]);
        if ($this->withUxIcons) {
            // Only `search` and `bug` exist: every other icon falls back to the built-in SVG.
            $container->extension('ux_icons', ['icon_dir' => __DIR__ . '/icons', 'iconify' => ['enabled' => false]]);
        }
        if ($this->uiKitConfig !== null) {
            $container->extension('nowo_ui_kit', $this->uiKitConfig);
        }
        $container->extension('nowo_search_kit', array_replace_recursive([
            'quick_actions' => [
                ['label' => 'Configured page', 'route' => 'test_page', 'route_parameters' => ['tab' => 'x']],
                ['label' => 'Docs', 'url' => 'https://example.com/docs', 'kind' => 'page'],
                ['label' => 'Admin only', 'url' => '/admin', 'role' => 'ROLE_ADMIN'],
            ],
            'menu_pages' => ['enabled' => true, 'service' => 'app.fake_menu', 'menus' => [['code' => 'main', 'label' => 'Main'], 'admin', 'missing']],
        ], $this->searchKitConfig));

        $services = $container->services()->defaults()->autowire()->autoconfigure();
        $services->set(ProjectsProvider::class);
        $services->set(FailingProvider::class);
        $services->set(TestScopeResolver::class);
        $services->set(ContextScopeResolver::class);
        $services->set(DualScopeResolver::class);
        $services->set(UnusedLegacyScopeResolver::class);
        match ($this->scopePort) {
            self::SCOPE_LEGACY => $services->alias(SearchScopeResolverInterface::class, TestScopeResolver::class),
            self::SCOPE_DUAL   => $services->alias(SearchScopeResolverInterface::class, DualScopeResolver::class),
            self::SCOPE_BOTH   => [
                $services->alias(SearchScopeResolverInterface::class, UnusedLegacyScopeResolver::class),
                $services->alias(SearchContextScopeResolverInterface::class, ContextScopeResolver::class),
            ],
            default => $services->alias(SearchContextScopeResolverInterface::class, ContextScopeResolver::class),
        };
        $services->set('app.fake_menu', FakeMenu::class)->factory([FakeMenu::class, 'demo']);
        if ($this->everywhere) {
            $services->set(RouteAccessChecker::class);
            $services->set(VetoChecker::class);
            $services->set(HostActions::class);
            $services->set(ProjectTabs::class);
            $services->set(IssuesProvider::class)->tag('nowo_search_kit.provider', ['priority' => 40]);
            $services->set(AssigneeValues::class);
        }
        if ($this->entitySearch) {
            $services->set(KernelNoteDefinition::class);
            $services->set(NoteRouteChecker::class);
            $services->set('app.stub_definition', StubDefinition::class)
                ->autoconfigure(false)
                ->property('group', 'kernel_stub')
                ->tag(EntitySearchDefinition::TAG, ['priority' => 'high']);
        }
        $services->alias(self::ASSET_PACKAGES_ALIAS, 'assets.packages')->public();
        $services->set(self::TRANSLATOR_COLLECTOR, DataCollectorTranslator::class)
            ->decorate('translator')->args([service('.inner')])->public();
    }

    protected function configureRoutes(RoutingConfigurator $routes): void
    {
        if ($this->withoutActionsRoute) {
            foreach ([SearchController::class, FilterValuesController::class, RecentController::class, ResultsController::class] as $controller) {
                $routes->import($controller, 'attribute')->prefix('/search', false);
            }
        } else {
            $routes->import('@NowoSearchKitBundle/Resources/config/routes.php')->prefix($this->prefix, false);
        }
        $routes->add('test_page', '/page')->controller([self::class, 'page']);
        $routes->add('test_project_page', '/projects/{id}/page')->controller([self::class, 'page']);
        // The locale is only in the path, as in many hosts (1.14.0).
        $routes->add('test_localized_page', '/{_locale}/items/{id}')->controller([self::class, 'page'])->requirements(['_locale' => 'en|es']);
        $routes->add('test_attrs_page', '/page-attrs')->controller([self::class, 'attrsPage']);
        // 1.8.0 targets (registry pages, actions, issues).
        $routes->add('test_admin', '/admin')->controller([self::class, 'page']);
        $routes->add('test_settings', '/settings/{section}')->controller([self::class, 'page']);
        $routes->add('test_new_issue', '/issues/new')->controller([self::class, 'page']);
        $routes->add('test_issue', '/issues/{id}')->controller([self::class, 'page'])->requirements(['id' => '\d+']);
        $routes->add('test_project_tab', '/projects/{id}/tabs/{tab}')->controller([self::class, 'page']);
        $routes->add('test_note', '/kernel-notes/{id}')->controller([self::class, 'page']);
        $routes->add('test_post_only', '/post-only')->controller([self::class, 'page'])->methods(['POST']);
    }

    /** A signed-in page of the host application: renders the header search. */
    public function page(Environment $twig): Response
    {
        return new Response($twig->render('@SearchKitTest/page.html.twig'));
    }

    /** A host page that adds attributes to the root element (`nowo_search_root_attr`). */
    public function attrsPage(Environment $twig): Response
    {
        return new Response($twig->render('@SearchKitTest/page_attrs.html.twig'));
    }

    protected function build(ContainerBuilder $container): void
    {
        // Expose the bundle services to the tests.
        $container->addCompilerPass(new class implements CompilerPassInterface {
            public function process(ContainerBuilder $container): void
            {
                foreach ($container->getDefinitions() as $id => $definition) {
                    if (str_starts_with($id, 'Nowo\\SearchKitBundle\\') || str_starts_with($id, 'limiter.nowo_search')) {
                        $definition->setPublic(true);
                    }
                }
            }
        });
    }
}
