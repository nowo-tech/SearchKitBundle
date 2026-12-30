<?php

declare(strict_types=1);

namespace Nowo\SearchKitBundle\Tests\Unit\Http;

use Nowo\SearchKitBundle\Http\SearchRequestContext;
use Nowo\SearchKitBundle\Model\SearchAccessRequest;
use Nowo\SearchKitBundle\Scope\SearchContextFactory;
use Nowo\SearchKitBundle\Search\Access\SearchAccess;
use Nowo\SearchKitBundle\Tests\Unit\Everywhere\Fixtures;
use PHPUnit\Framework\TestCase;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Security\Core\User\InMemoryUser;

use function str_repeat;

/**
 * The context of the JSON endpoints (`from`, client input) next to the one of a rendered page (its own request).
 */
final class SearchRequestContextTest extends TestCase
{
    public function testAnAllowedPageGivesTheSamePathRouteAndParametersAsThePageItself(): void
    {
        $user = new InMemoryUser('alice', 'x', ['ROLE_USER']);
        $page = Request::create('/settings/profile');
        $page->attributes->add(['_route' => 'settings', '_route_params' => ['section' => 'profile']]);
        $page->setLocale('es');
        $call = Request::create('/search/actions', 'GET', ['from' => '/settings/profile?tab=1#x']);
        $call->setLocale('es');

        $context = new SearchRequestContext(Fixtures::access());
        self::assertEquals(SearchContextFactory::create($page, $user), $context->create($call, $user));
    }

    public function testTheLocaleIsTheOneOfTheCallAndInternalRouteParametersAreAbsent(): void
    {
        $user = new InMemoryUser('alice', 'x', ['ROLE_USER']);
        $page = Request::create('/settings/profile');
        $page->attributes->add(['_route' => 'settings', '_route_params' => ['section' => 'profile', '_locale' => 'es']]);
        $page->setLocale('es');
        $call = Request::create('/search/actions', 'GET', ['from' => '/settings/profile']);

        $eager = SearchContextFactory::create($page, $user);
        $lazy  = (new SearchRequestContext(Fixtures::access()))->create($call, $user);
        self::assertSame(['es', ['section' => 'profile', '_locale' => 'es']], [$eager->locale, $eager->routeParameters]);
        self::assertSame(['en', ['section' => 'profile']], [$lazy->locale, $lazy->routeParameters]);
    }

    public function testARefusedPageOrNoAccessServiceGivesAnEmptyContext(): void
    {
        $user = new InMemoryUser('alice', 'x', ['ROLE_USER']);
        $call = Request::create('/search/actions', 'GET', ['from' => '/settings/profile', 'scope' => 'acme']);
        foreach ([Fixtures::access(['/settings/profile']), null] as $access) {
            $context = (new SearchRequestContext($access))->create($call, $user);
            self::assertSame(['', null, [], ['ROLE_USER']], [$context->path, $context->routeName, $context->routeParameters, $context->roles]);
        }
        self::assertSame('acme', SearchRequestContext::scope($call));
        self::assertNull(SearchRequestContext::scope(Request::create('/search/actions?scope=a%20b')));
    }

    /**
     * The checker is asked once, about the route and the parameters the providers then get.
     */
    public function testTheCheckerIsAskedAboutTheVeryPageOfTheContext(): void
    {
        $user = new InMemoryUser('alice', 'x', ['ROLE_USER']);
        foreach ([
            '/app/settings/profile'     => ['/settings/profile', 'settings'],
            '/app/app/settings/profile' => ['/app/settings/profile', 'nested'],
        ] as $from => [$path, $route]) {
            foreach ([true, false] as $allowed) {
                $asked   = [];
                $checker = Fixtures::checker(static function (SearchAccessRequest $request) use (&$asked, $allowed): bool {
                    $asked[] = [$request->url, $request->route, $request->routeParameters];

                    return $allowed;
                });
                $context = (new SearchRequestContext(new SearchAccess([$checker], Fixtures::router('GET', '/app'))))
                    ->create(Request::create('/search/actions', 'GET', ['from' => $from . '?tab=1']), $user);
                self::assertSame([[$from, $route, ['section' => 'profile']]], $asked);
                self::assertSame($allowed ? [$path, $route, ['section' => 'profile']] : ['', null, []], [$context->path, $context->routeName, $context->routeParameters]);
            }
        }
    }

    public function testAnOverLongPageIsNoPage(): void
    {
        $user    = new InMemoryUser('alice', 'x', ['ROLE_USER']);
        $context = new SearchRequestContext(new SearchAccess([Fixtures::checker(static fn (): bool => true)], Fixtures::router()));
        $longest = '/settings/' . str_repeat('a', 502);
        self::assertSame($longest, $context->create(Request::create('/search/actions', 'GET', ['from' => $longest]), $user)->path);
        self::assertSame('', $context->create(Request::create('/search/actions', 'GET', ['from' => $longest . 'a']), $user)->path);
        self::assertSame('', $context->create(Request::create('/search/actions', 'GET', ['from' => '/settings/x?' . str_repeat('a', 600)]), $user)->path);
    }
}
