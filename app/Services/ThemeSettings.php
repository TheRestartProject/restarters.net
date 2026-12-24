<?php

namespace App\Services;

use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;

/**
 * The colours (and, for a network, the look and logo choice) a group or network sets for its own pages:
 * which keys exist, what a valid value is, and how a change is merged into what is stored.
 *
 * The contrast rules are mirrored in client/app/utils/themeColours.js; both are tested against
 * client/tests/fixtures/theme-colours.json.
 */
class ThemeSettings
{
    public const GROUP = 'group';
    public const NETWORK = 'network';

    private const KEYS = [
        self::GROUP => ['accent', 'highlight'],
        self::NETWORK => ['preset', 'accent', 'highlight', 'logo', 'groups'],
    ];

    private const PRESETS = ['classic', 'modern'];

    /** An accent is a fill, a tab marker and a focus ring, so it has to be visible on a white page. */
    public const ACCENT_MIN_CONTRAST = 3.0;

    /** A highlight only has to be told apart from white. */
    public const HIGHLIGHT_MIN_CONTRAST = 1.25;

    public static function allowedKeys(string $kind): array
    {
        return self::KEYS[$kind];
    }

    /**
     * WCAG 2.x relative luminance of a #rrggbb colour.
     */
    public static function luminance(string $hex): float
    {
        $channels = array_map(function ($pair) {
            $c = hexdec($pair) / 255;

            return $c <= 0.03928 ? $c / 12.92 : (($c + 0.055) / 1.055) ** 2.4;
        }, str_split(ltrim($hex, '#'), 2));

        return 0.2126 * $channels[0] + 0.7152 * $channels[1] + 0.0722 * $channels[2];
    }

    /**
     * WCAG contrast ratio between a colour and white.
     */
    public static function contrastWithWhite(string $hex): float
    {
        return 1.05 / (self::luminance($hex) + 0.05);
    }

    public static function isHexColour(mixed $value): bool
    {
        return is_string($value) && preg_match('/^#[0-9a-fA-F]{6}$/', $value) === 1;
    }

    public static function accentVisible(mixed $value): bool
    {
        return self::isHexColour($value) && self::contrastWithWhite($value) >= self::ACCENT_MIN_CONTRAST;
    }

    public static function highlightVisible(mixed $value): bool
    {
        return self::isHexColour($value) && self::contrastWithWhite($value) >= self::HIGHLIGHT_MIN_CONTRAST;
    }

    /**
     * The JSON object sent as the request body.
     *
     * @throws ValidationException
     */
    public static function bodyFrom(Request $request): array
    {
        $decoded = json_decode($request->getContent(), true);

        // A truncated or non-object body must not look like a save that changed nothing; {} is a deliberate no-op.
        if (! is_array($decoded)) {
            throw ValidationException::withMessages(['body' => [__('themes.body')]]);
        }

        return $decoded;
    }

    /**
     * Check a requested change (key => value, null removing the key) and return it normalised.  Anything that is
     * not on the list for this kind is refused, because the values end up in CSS.
     *
     * @throws ValidationException
     */
    public static function validate(string $kind, array $input): array
    {
        $errors = [];
        $clean = [];

        foreach ($input as $key => $value) {
            if (! in_array($key, self::KEYS[$kind], true)) {
                $errors[$key][] = __('themes.unknown', ['key' => (string) $key]);

                continue;
            }

            if ($value === null) {
                $clean[$key] = null;

                continue;
            }

            $problem = null;

            if ($key === 'accent' || $key === 'highlight') {
                if (! self::isHexColour($value)) {
                    $problem = __('themes.hex');
                } else {
                    $value = strtolower($value);

                    if ($key === 'accent' && ! self::accentVisible($value)) {
                        $problem = __('themes.accent_pale');
                    } elseif ($key === 'highlight' && ! self::highlightVisible($value)) {
                        $problem = __('themes.highlight_pale');
                    }
                }
            } elseif ($key === 'preset') {
                if (! in_array($value, self::PRESETS, true)) {
                    $problem = __('themes.preset');
                }
            } elseif (! is_bool($value)) {
                $problem = __('themes.boolean', ['key' => $key]);
            }

            if ($problem) {
                $errors[$key][] = $problem;
            } else {
                $clean[$key] = $value;
            }
        }

        if ($errors) {
            throw ValidationException::withMessages($errors);
        }

        return $clean;
    }

    /**
     * Merge a validated change into the stored theme: a null value removes its key, and nothing left is NULL.
     */
    public static function apply(?array $current, array $changes): ?array
    {
        $theme = $current ?? [];

        foreach ($changes as $key => $value) {
            if ($value === null) {
                unset($theme[$key]);
            } else {
                $theme[$key] = $value;
            }
        }

        return $theme ?: null;
    }

    /**
     * "accent #c2410c, highlight none" for the group log, with the words translated.
     */
    public static function describe(?array $theme): string
    {
        $theme ??= [];

        return implode(', ', array_map(
            fn ($key) => __('group-audits.theme_'.$key).' '.($theme[$key] ?? __('group-audits.theme_none')),
            self::KEYS[self::GROUP]
        ));
    }
}
