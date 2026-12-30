<?php

declare(strict_types=1);

namespace Nowo\SearchKitBundle\Controller;

use Nowo\SearchKitBundle\DependencyInjection\Configuration;
use Nowo\SearchKitBundle\Http\EndpointGuard;
use Nowo\SearchKitBundle\Http\SearchRequestContext;
use Nowo\SearchKitBundle\Search\Action\ActionCollector;
use Symfony\Component\HttpFoundation\JsonResponse;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpKernel\Exception\NotFoundHttpException;
use Symfony\Component\Routing\Attribute\Route;

/**
 * `GET {prefix}/actions?scope=…&from=…` (1.14.0, `actions.empty_query`): `{actions: [{title, subtitle, url, kind,
 * shortcut?}]}`, the provider actions listed while the query is empty. The box asks for them when somebody approaches
 * or opens it, so that a page does not pay for them.
 *
 * Guarded like the search endpoint (signed-in, `role`, same per-user rate limit), never cached: the providers run and
 * every action is checked on every call. `scope` and `from` are client input (see SearchRequestContext). 404 in eager
 * mode and without action providers.
 *
 * @author Héctor Franco Aceituno <hectorfranco@nowo.tech>
 * @copyright 2026 Nowo.tech
 */
final readonly class ActionsController
{
    public const string ROUTE = 'nowo_search_kit_actions';

    /**
     * @param EndpointGuard $guard User, role and rate limit
     * @param ActionCollector $actions Runs the providers and checks every action
     * @param SearchRequestContext $context Reads `from` and `scope`
     * @param string $emptyQuery `actions.empty_query` (Configuration::EMPTY_QUERY_*)
     */
    public function __construct(
        private EndpointGuard $guard,
        private ActionCollector $actions,
        private SearchRequestContext $context,
        private string $emptyQuery = Configuration::EMPTY_QUERY_EAGER,
    ) {
    }

    /**
     * Lists the actions of the viewer for a page.
     *
     * @param Request $request The request (optional `scope` and `from`)
     *
     * @throws NotFoundHttpException In eager mode, or without action providers
     *
     * @return JsonResponse `{actions}`; 401 / 403 / 429 like the search endpoint
     */
    #[Route('/actions', name: self::ROUTE, methods: ['GET'])]
    public function __invoke(Request $request): JsonResponse
    {
        if ($this->emptyQuery === Configuration::EMPTY_QUERY_EAGER || !$this->actions->hasProviders()) {
            throw new NotFoundHttpException();
        }
        $user = $this->guard->check();
        if ($user instanceof JsonResponse) {
            return $user;
        }

        return EndpointGuard::json(['actions' => $this->actions->emptyQueryRows($this->context->create($request, $user), SearchRequestContext::scope($request))]);
    }
}
