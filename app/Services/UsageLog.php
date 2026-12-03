<?php

namespace App\Services;

use Illuminate\Http\Request;

/**
 * Writes usage events as JSON lines for Grafana Alloy to ship to Loki
 * (docker/alloy-usage.alloy). One file per source per day, e.g.
 * storage/logs/usage/api-2026-12-03.log.
 *
 * Each line is {"timestamp", "labels": {app, source, event_type}, "message": {...}}.
 * Alloy turns the labels into Loki stream labels and sends the message as the
 * log line. Labels are kept to those three because Loki indexes every distinct
 * label value; session and user ids stay inside the message.
 *
 * Logging must never break a request, so write failures are dropped.
 */
class UsageLog
{
    // A browser session id, as made by client/app/utils/usageLog.js.  The
    // client only sends one when the visitor said yes to analytics, so its
    // presence is what allows session and user ids into the log.
    private const SESSION_ID_PATTERN = '/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i';

    public const SESSION_HEADER = 'X-Session-ID';

    public function enabled(): bool
    {
        return (bool) config('restarters.features.usage_logging');
    }

    /**
     * The visitor's session id, or null if they have not agreed to analytics
     * (or sent something that is not a session id).
     */
    public static function sessionId(Request $request): ?string
    {
        $id = $request->header(self::SESSION_HEADER);

        return is_string($id) && preg_match(self::SESSION_ID_PATTERN, $id) ? strtolower($id) : null;
    }

    public function write(string $source, string $eventType, array $message): void
    {
        if (! $this->enabled()) {
            return;
        }

        try {
            $now = now('UTC');
            $line = json_encode([
                'timestamp' => $now->format('Y-m-d\TH:i:s.uP'),
                'labels' => [
                    'app' => 'restarters',
                    'source' => $source,
                    'event_type' => $eventType,
                ],
                'message' => $message,
            ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);

            if ($line === false) {
                return;
            }

            $dir = config('restarters.usage_logging.path');

            if (! is_dir($dir)) {
                @mkdir($dir, 0755, true);
            }

            @file_put_contents($dir.'/'.$source.'-'.$now->format('Y-m-d').'.log', $line."\n", FILE_APPEND | LOCK_EX);
        } catch (\Throwable) {
            // Dropped: see the class comment.
        }
    }
}
