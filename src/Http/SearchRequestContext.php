<?php

declare(strict_types=1);

namespace Nowo\SearchKitBundle\Http;

use Nowo\SearchKitBundle\Model\SearchAccessRequest;
use Nowo\SearchKitBundle\Model\SearchContext;
use Nowo\SearchKitBundle\Model\SearchItem;
use Nowo\SearchKitBundle\Model\SearchReference;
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
    /** Longest `from` read (characters). */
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
        $from      = mb_substr($request->query->getString('from'), 0, self::MAX_FROM);
        $from      = SearchItem::isSafeUrl($from) && str_starts_with($from, '/') ? strtok($from, '?#') : '';
        $identity  = $user->getUserIdentifier();
        $reference = $from !== '' ? $this->access?->referenceFor($from, 'page') : null;
        if (!$reference instanceof SearchReference || !$this->access?->allowsUrl($from, $identity, SearchAccessRequest::KIND_PAGE)) {
            return new SearchContext($identity, '', null, [], $request->getLocale(), array_values($user->getRoles()));
        }

        return new SearchContext($identity, $from, $reference->route, $reference->routeParameters, $request->getLocale(), array_values($user->getRoles()));
    }
}
