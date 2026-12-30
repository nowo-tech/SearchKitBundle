<?php

declare(strict_types=1);

namespace Nowo\SearchKitBundle\Http;

use Nowo\SearchKitBundle\Model\SearchAccessRequest;
use Nowo\SearchKitBundle\Model\SearchContext;
use Nowo\SearchKitBundle\Model\SearchScope;
use Nowo\SearchKitBundle\Search\Access\SearchAccess;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\Security\Core\User\UserInterface;

/**
 * Reads the client input shared by the JSON endpoints that ask the action providers (search, actions): `from`, the
 * same-site path of the page the box is on, and `scope`. Stateless.
 *
 * `from` is only a claim (audit SP-L1): its path, route and parameters reach the providers when the access checkers
 * allow that page for the viewer; otherwise the context is empty, the same for a hidden page and a missing one.
 *
 * @internal
 *
 * @author Héctor Franco Aceituno <hectorfranco@nowo.tech>
 * @copyright 2026 Nowo.tech
 */
final readonly class SearchRequestContext
{
    /** Longest `from` (characters); a longer one names no page. */
    private const int MAX_FROM = 512;

    /**
     * @param SearchAccess|null $access Matches `from` to its route and checks it (null: the context is always empty)
     */
    public function __construct(
        private ?SearchAccess $access = null,
    ) {
    }

    /**
     * The scope id of the request.
     *
     * @param Request $request The request
     *
     * @return string|null The `scope` parameter, or null when it is absent or not a valid id
     */
    public static function scope(Request $request): ?string
    {
        $scope = $request->query->getString('scope');

        return preg_match(SearchScope::ID_PATTERN, $scope) === 1 ? $scope : null;
    }

    /**
     * The page the box claims to be on, for the action providers.
     *
     * @param Request $request The request (optional `from`)
     * @param UserInterface $user The signed-in user
     *
     * @return SearchContext The page's path, route and parameters, or an empty context when the viewer may not open it
     */
    public function create(Request $request, UserInterface $user): SearchContext
    {
        $from     = $request->query->getString('from');
        $identity = $user->getUserIdentifier();
        // One access request: the page the checkers answer for is the page of the context.
        $page = str_starts_with($from, '/') && mb_strlen($from) <= self::MAX_FROM
            ? $this->access?->requestForUrl(strtok($from, '?#'), $identity, SearchAccessRequest::KIND_PAGE)
            : null;
        if (!$this->access instanceof SearchAccess || !$page instanceof SearchAccessRequest || !$this->access->isAllowed($page)) {
            return new SearchContext($identity, '', null, [], $request->getLocale(), array_values($user->getRoles()));
        }

        return new SearchContext($identity, $this->access->appPath($page->url), $page->route, $page->routeParameters, $request->getLocale(), array_values($user->getRoles()));
    }
}
