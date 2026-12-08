<?php

namespace App\Http\Middleware;

use App\Services\UsageLog;
use Closure;
use Illuminate\Http\Request;
use Symfony\Component\HttpFoundation\Response;

/**
 * Logs one line per request to the usage log, after the response has gone.
 *
 * Every request is logged at route level: the route pattern (never the URL,
 * so no ids, query strings or api_token), both HTTP methods, the status and
 * how long it took. No IP address. The session id and user id are added only
 * when the request carries the analytics session header, which the client
 * sends only for visitors who said yes to analytics.
 */
class RecordApiUsage
{
    private const STARTED = 'usage_log_started_at';

    // Browser events are logged by UsageController itself, one line per
    // event; a line for the request that carried them would only be noise.
    private const NOT_LOGGED = ['api/v2/usage/events'];

    public function handle(Request $request, Closure $next): Response
    {
        $request->attributes->set(self::STARTED, microtime(true));

        return $next($request);
    }

    public function terminate(Request $request, Response $response): void
    {
        $log = app(UsageLog::class);

        if (! $log->enabled()) {
            return;
        }

        $route = $request->route();
        $pattern = $route ? $route->uri() : null;

        if (in_array($pattern, self::NOT_LOGGED, true)) {
            return;
        }

        $started = $request->attributes->get(self::STARTED);

        $message = [
            'route' => $pattern === null ? null : '/'.ltrim($pattern, '/'),
            // Laravel applies _method overrides before middleware runs, so
            // both are kept: the method the route answered and the one sent.
            'method' => $request->method(),
            'wire_method' => $request->getRealMethod(),
            'status' => $response->getStatusCode(),
            'duration_ms' => $started ? round((microtime(true) - $started) * 1000, 1) : null,
        ];

        $sessionId = UsageLog::sessionId($request);

        if ($sessionId) {
            $message['session_id'] = $sessionId;
            $message['user_id'] = $this->userId($request);
        }

        $log->write('api', 'request', $message);
    }

    private function userId(Request $request): ?int
    {
        // Routes with auth middleware have set the user already; on the rest
        // (GET /api/v2/session, say) a bearer token may still name one.
        $user = rescue(fn () => $request->user() ?? auth('sanctum')->user(), null, false);

        return $user ? (int) $user->id : null;
    }
}
