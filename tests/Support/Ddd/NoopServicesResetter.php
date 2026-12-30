<?php

declare(strict_types=1);

namespace Nowo\SearchKitBundle\Tests\Support\Ddd;

use Symfony\Contracts\Service\ResetInterface;

/**
 * Replaces `services_resetter` in the worker kernel: FrankenPHP worker mode with a host that never resets, so nothing
 * tagged `kernel.reset` is reset between requests. The id must exist: Symfony 7.4.28 / 8.1.16 / 8.2.3 and later do not
 * compile a container without it.
 *
 * @author Héctor Franco Aceituno <hectorfranco@nowo.tech>
 * @copyright 2026 Nowo.tech
 */
final class NoopServicesResetter implements ResetInterface
{
    public function reset(): void
    {
    }
}
