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
 *
 * At most restarters.usage_logging.daily_bytes are written a day, across all
 * the files: past that, lines are dropped and budget-<date>.log says so once.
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
            $line = self::line($now, $source, $eventType, $message);

            if ($line === null) {
                return;
            }

            $dir = config('restarters.usage_logging.path');
            $date = $now->format('Y-m-d');

            if (! is_dir($dir)) {
                @mkdir($dir, 0755, true);
            }

            $budget = (int) config('restarters.usage_logging.daily_bytes');

            if ($budget > 0 && $this->bytesWritten($dir, $date) + strlen($line) + 1 > $budget) {
                $this->noteBudgetExceeded($dir, $now, $budget);

                return;
            }

            @file_put_contents($dir.'/'.$source.'-'.$date.'.log', $line."\n", FILE_APPEND | LOCK_EX);
        } catch (\Throwable) {
            // Dropped: see the class comment.
        }
    }

    private static function line($now, string $source, string $eventType, array $message): ?string
    {
        $line = json_encode([
            'timestamp' => $now->format('Y-m-d\TH:i:s.uP'),
            'labels' => [
                'app' => 'restarters',
                'source' => $source,
                'event_type' => $eventType,
            ],
            'message' => $message,
        ], JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_UNICODE | JSON_INVALID_UTF8_SUBSTITUTE);

        return $line === false ? null : $line;
    }

    /**
     * Bytes written to the usage log today, across all its files.
     */
    private function bytesWritten(string $dir, string $date): int
    {
        clearstatcache();

        return array_sum(array_map(fn ($file) => (int) @filesize($file), glob($dir.'/*-'.$date.'.log') ?: []));
    }

    /**
     * Past the daily budget: one line a day says so, in budget-<date>.log. Opening that file with x fails if
     * it already exists, so concurrent requests write it once.
     */
    private function noteBudgetExceeded(string $dir, $now, int $budget): void
    {
        $file = @fopen($dir.'/budget-'.$now->format('Y-m-d').'.log', 'x');

        if ($file === false) {
            return;
        }

        $line = self::line($now, 'budget', 'exceeded', [
            'message' => 'Usage log daily budget reached; events dropped until midnight UTC',
            'daily_bytes' => $budget,
        ]);

        if ($line !== null) {
            fwrite($file, $line."\n");
        }

        fclose($file);
    }
}
