<?php

namespace App\Helpers;

use Illuminate\Support\Str;

/**
 * Group, network, event and user names go into download filenames, which need to be safe
 * (ASCII, no slashes or Content-Disposition metacharacters) and still recognisable in a
 * downloads folder.
 */
class Filename
{
    public const MAX_LENGTH = 100;

    /**
     * Transliterates to ASCII, lowercases and collapses the rest into dashes. Returns
     * $fallback when nothing usable remains (e.g. an empty name, or one made only of
     * emoji).
     */
    public static function slug($value, string $fallback = 'unnamed'): string
    {
        $slug = Str::slug(trim((string) $value));

        if (strlen($slug) > self::MAX_LENGTH) {
            $slug = substr($slug, 0, self::MAX_LENGTH);
            $slug = rtrim($slug, '-');
        }

        return $slug ?: $fallback;
    }
}
