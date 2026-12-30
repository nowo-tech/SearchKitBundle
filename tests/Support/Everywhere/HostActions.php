<?php

declare(strict_types=1);

namespace Nowo\SearchKitBundle\Tests\Support\Everywhere;

use Nowo\SearchKitBundle\Contract\SearchActionProviderInterface;
use Nowo\SearchKitBundle\Model\SearchAction;
use Nowo\SearchKitBundle\Model\SearchContext;

/**
 * Palette actions of the tests: a scoped one when the page or the scope is a project.
 */
final class HostActions implements SearchActionProviderInterface
{
    /** Calls of actions(), read by the lazy-mode tests. */
    public int $calls = 0;

    /** Context of the last call. */
    public ?SearchContext $context = null;

    public function actions(SearchContext $context, ?string $scope): iterable
    {
        ++$this->calls;
        $this->context = $context;
        yield new SearchAction('New issue', '/issues/new', ['create', 'ticket', 'nueva incidencia'], 'tabler:bug', 'n i');
        yield new SearchAction('Admin console', '/admin', ['secret-admin-keyword']);
        yield new SearchAction('Read the docs', 'https://example.com/docs', ['help']);
        yield new SearchAction('Unrouted', '/nowhere', ['unrouted']);
        // Audit SP-L1 probe: an allowed URL whose subtitle comes from the page context (the project of the page).
        if ($context->routeName === 'test_project_page') {
            yield new SearchAction('Report a bug here', '/issues/new', ['report'], null, null, (string) ($context->routeParameters['id'] ?? ''));
        }
        $project = $scope ?? ($context->routeName === 'test_project_page' ? (string) ($context->routeParameters['id'] ?? '') : null);
        if ($project !== null && $project !== '') {
            yield new SearchAction('Project members', '/projects/' . rawurlencode($project) . '/tabs/members', ['team'], null, null, $project);
        }
    }
}
