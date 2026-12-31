<?php

declare(strict_types=1);

namespace Nowo\SearchKitBundle\Tests\Functional;

use Nowo\SearchKitBundle\Tests\Support\Everywhere\HostActions;
use Nowo\SearchKitBundle\Tests\Support\Everywhere\RouteAccessChecker;
use Nowo\SearchKitBundle\Tests\Support\TestKernel;
use PHPUnit\Framework\Attributes\DataProvider;
use PHPUnit\Framework\Attributes\TestWith;
use PHPUnit\Framework\TestCase;
use Symfony\Bundle\FrameworkBundle\KernelBrowser;
use Symfony\Component\DependencyInjection\ContainerInterface;
use Symfony\Component\Filesystem\Filesystem;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Security\Core\User\InMemoryUser;

use function array_slice;
use function assert;
use function is_array;

use const JSON_THROW_ON_ERROR;

/**
 * 1.14.0 `actions.empty_query` (default `eager`, the page of 1.13; the tests below use `auto` unless they say otherwise): in lazy mode a page runs no action provider and no access checker; the actions come
 * from `GET {prefix}/actions`, guarded like the search endpoint, each one checked for the viewer on every call.
 *
 * Fixtures: alice is a member of acme + beta, bob of beta only (tests/Support/Everywhere).
 */
final class LazyActionsTest extends TestCase
{
    private const string FROM_ACME = '/search/actions?from=%2Fprojects%2Facme%2Fpage';

    private ?TestKernel $kernel = null;

    protected function tearDown(): void
    {
        $this->kernel?->shutdown();
        (new Filesystem())->remove(sys_get_temp_dir() . '/nowo-search-kit-bundle');
    }

    /**
     * @return iterable<string, array{0: array<string, mixed>}>
     */
    public static function lazyModes(): iterable
    {
        yield 'auto' => [['actions' => ['empty_query' => 'auto']]];
        yield 'lazy' => [['actions' => ['empty_query' => 'lazy']]];
    }

    /**
     * @param array<string, mixed> $config
     */
    #[DataProvider('lazyModes')]
    public function testAPageRunsNoProviderAndNoChecker(array $config): void
    {
        $client = $this->client('alice', $config);
        $page   = $this->pageConfig($client, '/projects/acme/page');

        self::assertSame(0, $this->provider()->calls);
        self::assertSame(0, $this->checker()->calls);
        self::assertSame('/search/actions', $page['actionsUrl']);
        self::assertSame(['Host action'], array_column($page['actions'], 'title'), 'the rows of the host template stay inline');
        self::assertSame('>', $page['actionPrefix']);

        $rows = $this->actions($client, self::FROM_ACME);
        self::assertSame(1, $this->provider()->calls);
        self::assertGreaterThan(0, $this->checker()->calls);
        self::assertSame(['New issue', 'Read the docs', 'Report a bug here', 'Project members'], array_column($rows, 'title'));
    }

    public function testWithoutTheOptionNothingIsAskedLater(): void
    {
        $client = $this->client('alice', []);
        $page   = $this->pageConfig($client, '/projects/acme/page');
        self::assertArrayNotHasKey('actionsUrl', $page);
        self::assertSame(['Host action', 'New issue', 'Read the docs', 'Report a bug here', 'Project members'], array_column($page['actions'], 'title'));
        self::assertSame(1, $this->provider()->calls);
        $client->request(Request::METHOD_GET, self::FROM_ACME);
        self::assertSame(404, $client->getResponse()->getStatusCode());
        self::assertSame(1, $this->provider()->calls);
    }

    /**
     * The locale is only in the path of the page, the endpoint has none: `auto` keeps the rows of the page (in its
     * language), an explicit `lazy` asks an endpoint that answers in the default one (documented).
     */
    public function testALocalizedPageWithAnEndpointThatHasNoLocale(): void
    {
        $rows = [];
        foreach (['eager', 'auto'] as $mode) {
            $client = $this->client('alice', ['actions' => ['empty_query' => $mode]]);
            $page   = $this->pageConfig($client, '/es/items/1');
            self::assertArrayNotHasKey('actionsUrl', $page, $mode);
            self::assertSame(['es', 'test_localized_page'], [$this->provider()->context?->locale, $this->provider()->context?->routeName], $mode);
            $rows[$mode] = $page['actions'];
        }
        self::assertCount(3, $rows['eager']);
        self::assertSame($rows['eager'], $rows['auto']);
        self::assertSame('/search/actions', $this->pageConfig($client, '/page')['actionsUrl'], 'the same host, a page without a locale in its route');

        $client = $this->client('alice', ['actions' => ['empty_query' => 'lazy']]);
        self::assertSame('/search/actions', $this->pageConfig($client, '/es/items/1')['actionsUrl']);
        self::assertSame(0, $this->provider()->calls);
        $this->actions($client, '/search/actions?from=%2Fes%2Fitems%2F1');
        self::assertSame(['en', '/es/items/1'], [$this->provider()->context?->locale, $this->provider()->context?->path]);
    }

    /**
     * @return iterable<string, array{0: string, 1: array<string, string>|string, 2: string}>
     */
    public static function localizedPrefixes(): iterable
    {
        foreach (['auto', 'lazy'] as $mode) {
            yield $mode . ', locale in the prefix' => [$mode, '/{_locale}/search', '/es/search/actions'];
            yield $mode . ', one prefix per locale' => [$mode, ['en' => '/search', 'es' => '/buscar'], '/buscar/actions'];
        }
    }

    /**
     * @param array<string, string>|string $prefix
     */
    #[DataProvider('localizedPrefixes')]
    public function testAnEndpointWithTheLocaleOfThePageAnswersInItsLanguage(string $mode, array|string $prefix, string $url): void
    {
        $client = $this->client('alice', ['actions' => ['empty_query' => $mode]], true, false, $prefix);
        self::assertSame($url, $this->pageConfig($client, '/es/items/1')['actionsUrl']);
        self::assertSame(0, $this->provider()->calls);
        $this->actions($client, $url . '?from=%2Fes%2Fitems%2F1');
        self::assertSame(['es', '/es/items/1'], [$this->provider()->context?->locale, $this->provider()->context?->path]);
    }

    #[TestWith(['/app', '/app/index.php'])]
    #[TestWith(['/index.php', '/index.php'])]
    public function testAnApplicationUnderABasePathGivesTheRowsOfTheEagerMode(string $base, string $script): void
    {
        $server = ['SCRIPT_NAME' => $script, 'SCRIPT_FILENAME' => '/srv/index.php'];
        $client = $this->client('alice', []);
        $client->setServerParameters($server);
        $eager = $this->pageConfig($client, $base . '/projects/acme/page')['actions'];
        self::assertContains('Project members', array_column($eager, 'title'));

        $client = $this->client('alice');
        $client->setServerParameters($server);
        self::assertSame($base . '/search/actions', $this->pageConfig($client, $base . '/projects/acme/page')['actionsUrl']);
        self::assertSame(array_slice($eager, 1), $this->actions($client, $base . '/search/actions?from=' . rawurlencode($base . '/projects/acme/page')));
        self::assertSame('/projects/acme/page', $this->provider()->context?->path);

        $client = $this->client('bob');
        $client->setServerParameters($server);
        self::assertNotContains('Report a bug here', array_column($this->actions($client, $base . '/search/actions?from=' . rawurlencode($base . '/projects/acme/page')), 'title'), 'the checker still refuses the page');
    }

    public function testTheEndpointGivesTheRowsOfTheEagerModeOnAPageTheViewerMayOpen(): void
    {
        $client = $this->client('alice', ['actions' => ['empty_query' => 'eager']]);
        $eager  = $this->pageConfig($client, '/projects/acme/page');
        self::assertArrayNotHasKey('actionsUrl', $eager);
        self::assertSame(1, $this->provider()->calls);

        $client = $this->client('alice');
        self::assertSame(array_slice($eager['actions'], 1), $this->actions($client, self::FROM_ACME));
        self::assertSame(array_slice($eager['actions'], 1), $this->actions($client, self::FROM_ACME . '%3Ftoken%3Dx%23y'), 'the query string and the fragment are ignored');
    }

    /**
     * The documented difference: eager mode knows the page it renders, lazy mode only has a client claim.
     */
    public function testAPageTheCheckerRefusesGivesNoContextInLazyMode(): void
    {
        $eager = $this->client('bob', ['actions' => ['empty_query' => 'eager']]);
        self::assertContains('Report a bug here', array_column($this->pageConfig($eager, '/projects/acme/page')['actions'], 'title'));

        $client = $this->client('bob');
        $hidden = $this->actions($client, self::FROM_ACME);
        self::assertSame(['New issue', 'Read the docs'], array_column($hidden, 'title'));
        self::assertSame($hidden, $this->actions($client, '/search/actions?from=%2Fprojects%2Fnope%2Fpage'), 'hidden page = missing page');
        self::assertSame($hidden, $this->actions($client, '/search/actions'));
        foreach (['//evil.test/projects/beta/page', 'https://evil.test/projects/beta/page', 'projects/beta/page', "/\t/projects/beta/page", '/post-only', '/' . str_repeat('a', 5000)] as $from) {
            self::assertSame($hidden, $this->actions($client, '/search/actions?from=' . rawurlencode($from)), $from);
        }
    }

    public function testTheScopeOfTheClientGivesNoActionOfAHiddenProject(): void
    {
        $client = $this->client('bob');
        self::assertContains('/projects/beta/tabs/members', array_column($this->actions($client, '/search/actions?scope=beta'), 'url'));
        self::assertNotContains('Project members', array_column($this->actions($client, '/search/actions?scope=acme'), 'title'));
        self::assertNotContains('Project members', array_column($this->actions($client, '/search/actions?scope=' . rawurlencode('../x y')), 'title'), 'not a scope id: ignored');
    }

    public function testDeniedActionsAreAbsentAndEveryCallChecksAgain(): void
    {
        $client = $this->client('alice');
        self::assertNotContains('Admin console', array_column($this->actions($client, '/search/actions'), 'title'));
        $checks = $this->checker()->calls;
        $this->actions($client, '/search/actions');
        self::assertSame(2 * $checks, $this->checker()->calls, 'nothing is cached');

        // One kept-alive kernel, another viewer.
        $client->loginUser(new InMemoryUser('admin', 'x', ['ROLE_ADMIN']));
        self::assertContains('Admin console', array_column($this->actions($client, '/search/actions'), 'title'));
        $client->loginUser(new InMemoryUser('alice', 'x', ['ROLE_USER']));
        self::assertNotContains('Admin console', array_column($this->actions($client, '/search/actions'), 'title'));
    }

    public function testTheEndpointIsGuardedLikeTheSearch(): void
    {
        $guest = $this->client(null);
        $guest->request(Request::METHOD_GET, '/search/actions');
        $this->assertRefused($guest, 401, 'unauthenticated');

        $client = $this->client('alice', ['role' => 'ROLE_ADMIN', 'actions' => ['empty_query' => 'auto']]);
        $client->request(Request::METHOD_GET, '/search/actions');
        $this->assertRefused($client, 403, 'forbidden');

        $client = $this->client('alice', ['rate_limit' => ['limit' => 1], 'actions' => ['empty_query' => 'auto']]);
        $client->request(Request::METHOD_GET, '/search?q=checkout');
        self::assertSame(200, $client->getResponse()->getStatusCode());
        $calls = $this->provider()->calls;
        $client->request(Request::METHOD_GET, '/search/actions');
        self::assertSame(429, $client->getResponse()->getStatusCode(), 'one budget for the searches and the actions');
        self::assertSame($calls, $this->provider()->calls);

        $client = $this->client('alice');
        $client->request(Request::METHOD_POST, '/search/actions');
        self::assertSame(405, $client->getResponse()->getStatusCode());
    }

    public function testTheEndpointIsOffInEagerModeAndWithoutProviders(): void
    {
        $client = $this->client('alice', ['actions' => ['empty_query' => 'eager']]);
        $client->request(Request::METHOD_GET, '/search/actions');
        self::assertSame(404, $client->getResponse()->getStatusCode());

        foreach (['auto', 'lazy'] as $mode) {
            $client = $this->client('alice', ['actions' => ['empty_query' => $mode]], false);
            $client->request(Request::METHOD_GET, '/search/actions');
            self::assertSame(404, $client->getResponse()->getStatusCode());
        }
    }

    public function testWithoutProvidersEveryModeRendersTheSamePage(): void
    {
        $pages = [];
        foreach (['auto', 'eager', 'lazy'] as $mode) {
            $client = $this->client('alice', ['actions' => ['empty_query' => $mode]], false);
            $client->request(Request::METHOD_GET, '/projects/acme/page');
            $pages[$mode] = (string) $client->getResponse()->getContent();
        }
        self::assertStringContainsString('Configured&#x20;page', $pages['eager']);
        self::assertStringNotContainsString('actionsUrl', $pages['eager']);
        self::assertSame($pages['eager'], $pages['auto']);
        self::assertSame($pages['eager'], $pages['lazy']);
    }

    public function testAHostThatDoesNotImportTheRouteKeepsTheEagerListUnderAuto(): void
    {
        $client = $this->client('alice', ['actions' => ['empty_query' => 'auto']], true, true);
        $page   = $this->pageConfig($client, '/projects/acme/page');
        self::assertArrayNotHasKey('actionsUrl', $page);
        self::assertContains('Project members', array_column($page['actions'], 'title'));

        $client = $this->client('alice', ['actions' => ['empty_query' => 'lazy']], true, true);
        $client->request(Request::METHOD_GET, '/projects/acme/page');
        self::assertSame(500, $client->getResponse()->getStatusCode(), 'an explicit lazy mode needs the route');
    }

    public function testTheNoJsFormIsOptInAndKeepsTheScope(): void
    {
        $results = ['results_page' => ['enabled' => true]];
        $crawler = $this->client('alice', $results, false)->request(Request::METHOD_GET, '/projects/acme/page');
        self::assertCount(0, $crawler->filter('.nowo-search form'), 'the results page alone changes no markup');
        self::assertSame('-1', $crawler->filter('[data-part="input"]')->attr('tabindex'));

        $crawler = $this->client('alice', ['results_page' => ['no_js_form' => true]], false)->request(Request::METHOD_GET, '/page');
        self::assertCount(0, $crawler->filter('.nowo-search form'), 'nothing to submit to without the results page');

        $client  = $this->client('alice', ['results_page' => ['enabled' => true, 'no_js_form' => true]], false);
        $crawler = $client->request(Request::METHOD_GET, '/projects/acme/page');
        $form    = $crawler->filter('.nowo-search form.nowo-search__form');
        self::assertCount(1, $form);
        self::assertSame(['get', '/search/results'], [strtolower((string) $form->attr('method')), $form->attr('action')]);
        self::assertSame(['scope', 'q'], $form->filter('input')->each(static fn ($input): ?string => $input->attr('name')));
        self::assertSame('acme', $form->filter('input[name="scope"]')->attr('value'));
        self::assertNull($form->filter('input[name="q"]')->attr('tabindex'), 'reachable by keyboard without the script');

        $client->submit($form->form(['q' => 'shop']));
        self::assertSame(200, $client->getResponse()->getStatusCode());
        self::assertStringContainsString('q=shop', (string) $client->getRequest()->getQueryString());

        self::assertCount(1, $client->request(Request::METHOD_GET, '/page')->filter('.nowo-search form input'), 'no scope, no hidden field');
    }

    private function assertRefused(KernelBrowser $client, int $status, string $error): void
    {
        $response = $client->getResponse();
        self::assertSame($status, $response->getStatusCode());
        self::assertSame('{"error":"' . $error . '"}', $response->getContent());
        self::assertStringContainsString('no-store', (string) $response->headers->get('Cache-Control'));
        self::assertSame(0, $this->provider()->calls);
        self::assertSame(0, $this->checker()->calls);
    }

    /**
     * @param array<string, mixed> $config
     * @param array<string, string>|string $prefix
     */
    private function client(?string $user, array $config = ['actions' => ['empty_query' => 'auto']], bool $everywhere = true, bool $withoutActionsRoute = false, array|string $prefix = '/search'): KernelBrowser
    {
        $this->kernel?->shutdown();
        $this->kernel = new TestKernel($config, true, null, TestKernel::SCOPE_CONTEXT, $everywhere, false, $withoutActionsRoute, $prefix);
        $this->kernel->boot();
        $client = $this->kernel->getContainer()->get('test.client');
        assert($client instanceof KernelBrowser);
        $client->disableReboot();
        if ($user !== null) {
            $client->loginUser(new InMemoryUser($user, 'x', [$user === 'admin' ? 'ROLE_ADMIN' : 'ROLE_USER']));
        }

        return $client;
    }

    private function provider(): HostActions
    {
        $provider = $this->services()->get(HostActions::class);
        assert($provider instanceof HostActions);

        return $provider;
    }

    private function checker(): RouteAccessChecker
    {
        $checker = $this->services()->get(RouteAccessChecker::class);
        assert($checker instanceof RouteAccessChecker);

        return $checker;
    }

    private function services(): ContainerInterface
    {
        $services = $this->kernel?->getContainer()->get('test.service_container');
        assert($services instanceof ContainerInterface);

        return $services;
    }

    /**
     * @return array<string, mixed>
     */
    private function pageConfig(KernelBrowser $client, string $url): array
    {
        $crawler = $client->request(Request::METHOD_GET, $url);
        $config  = json_decode((string) $crawler->filter('.nowo-search')->attr('data-nowo-search-config'), true, 512, JSON_THROW_ON_ERROR);
        assert(is_array($config));

        /* @var array<string, mixed> $config */
        return $config;
    }

    /**
     * @return list<array<string, string>>
     */
    private function actions(KernelBrowser $client, string $url): array
    {
        $client->request(Request::METHOD_GET, $url);
        $response = $client->getResponse();
        self::assertSame(200, $response->getStatusCode(), (string) $response->getContent());
        self::assertStringContainsString('no-store', (string) $response->headers->get('Cache-Control'));
        self::assertStringContainsString('private', (string) $response->headers->get('Cache-Control'));
        $data = json_decode((string) $response->getContent(), true, 512, JSON_THROW_ON_ERROR);
        assert(is_array($data));
        self::assertSame(['actions'], array_keys($data));

        /** @var list<array<string, string>> $rows */
        $rows = $data['actions'];

        return $rows;
    }
}
