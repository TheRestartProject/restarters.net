<?php

namespace App\Services\Privacy;

/**
 * Redacts personal data from volunteer free text before it is exported. Used by
 * the ORDS export and the public repair-data CSV download. Personal names
 * are not pattern-detectable and are NOT removed.
 */
class ProblemTextScrubber
{
    public const EMAIL = 'email';
    public const URL_QUERY = 'url_query';
    public const PHONE = 'phone';
    public const LONG_DIGITS = 'long_digits';
    public const HTML = 'html';

    private const PLACEHOLDERS = [
        self::EMAIL => '[email removed]',
        self::PHONE => '[phone removed]',
        self::LONG_DIGITS => '[number removed]',
    ];

    /** @var array<string,int> */
    private array $counts = [];

    public function __construct()
    {
        $this->reset();
    }

    public function reset(): void
    {
        $this->counts = [
            self::HTML => 0,
            self::URL_QUERY => 0,
            self::EMAIL => 0,
            self::PHONE => 0,
            self::LONG_DIGITS => 0,
        ];
    }

    /** @return array<string,int> */
    public function counts(): array
    {
        return $this->counts;
    }

    public function totalRedactions(): int
    {
        return array_sum($this->counts);
    }

    public function scrub(?string $text): string
    {
        if ($text === null || trim($text) === '') {
            return '';
        }

        $text = $this->stripHtml($text);
        // Before the redaction passes, not after: "owner@\nexample.com" and
        // "owner@\u{00A0}example.com" are reconstructible addresses, and the
        // redaction patterns cannot see through the break while it is still there.
        $text = $this->normaliseWhitespace($text);
        // Also before the redaction passes: the patterns below are bounded on
        // ASCII digits and separators, so a fullwidth digit or a typographic
        // dash leaves a number perfectly readable but unmatchable.
        $text = $this->normaliseConfusables($text);
        // Must run before the digit/phone passes, or they chew through tracking params.
        $text = $this->stripUrlQueryStrings($text);
        $text = $this->redactEmails($text);
        $text = $this->redactPhoneNumbers($text);
        $text = $this->redactLongDigitRuns($text);

        // Again, because the placeholders above are inserted with their own spacing.
        return $this->normaliseWhitespace($text);
    }

    /**
     * Block-level tags mark a real word boundary and become a space; inline
     * tags do not and are deleted outright. Substituting a space for every tag
     * would split "owner@ex<b>ample</b>.com" into something no pattern matches
     * but a reader can still reassemble.
     *
     * Not strip_tags(): it truncates after an unterminated "<".
     */
    private const BLOCK_TAGS = [
        'address', 'article', 'aside', 'blockquote', 'br', 'dd', 'div', 'dl', 'dt',
        'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4',
        'h5', 'h6', 'header', 'hr', 'li', 'main', 'nav', 'ol', 'p', 'pre', 'section',
        'table', 'tbody', 'td', 'tfoot', 'th', 'thead', 'tr', 'ul',
    ];

    private function stripHtml(string $text): string
    {
        $decoded = html_entity_decode($text, ENT_QUOTES | ENT_HTML5, 'UTF-8');

        $count = 0;
        $result = preg_replace_callback(
            // The attribute alternation matters: a bare [^>]* stops at the first
            // ">" even when it sits inside a quoted attribute value, which ends
            // the tag early and leaves the rest of the attribute as text. That
            // turned owner@<span title="x>">example.com into owner@">example.com,
            // with the address intact.
            '~<\s*/?\s*([a-z!][^\s>/]*)(?:"[^"]*"|\'[^\']*\'|[^\'">])*>~iu',
            function (array $match) use (&$count) {
                $count++;

                return in_array(strtolower($match[1]), self::BLOCK_TAGS, true) ? ' ' : '';
            },
            $decoded
        );

        return $this->record($result, $count, self::HTML);
    }

    /**
     * Strips the query string and fragment, which is where tracking and
     * identifying parameters live.
     *
     * Three shapes, because a volunteer rarely types the scheme: an explicit
     * http(s):// URL, a "www." host, and a bare "host.tld/path". The last
     * requires a path segment so ordinary prose ("did you mean file.txt?") is
     * not mistaken for a URL and truncated mid-sentence.
     */
    private function stripUrlQueryStrings(string $text): string
    {
        return $this->replace(
            '~((?:https?://|www\.)[^\s<>"\']+?|(?:[a-z0-9-]+\.)+[a-z]{2,}/[^\s<>"\']*?)[?#][^\s<>"\']*~iu',
            '$1',
            $text,
            self::URL_QUERY
        );
    }

    /**
     * Exclusion-based match, not an ASCII allow-list, so international addresses redact whole.
     *
     * Two passes. The strict one takes unbroken addresses. The tolerant one then
     * takes addresses a single space still runs through, which survive because a
     * volunteer wrapped a line or pasted from a client that inserted one. Its
     * top-level domain excludes digits so it cannot swallow "cost 10 @ 2.50 each".
     * Runs after normaliseConfusables and normaliseWhitespace, so the fullwidth
     * commercial-at is already an "@" and one optional space is enough.
     *
     * The strict pass carries the same protection differently: it is guarded on
     * the candidate containing a letter rather than on a non-numeric top-level
     * domain, because excluding digits there would also stop "user@192.168.1.10"
     * redacting. Without the guard "cost 10@2.50 each" matched as an address.
     */
    private function redactEmails(string $text): string
    {
        $strictCount = 0;

        $strict = preg_replace_callback(
            '~[^\s@<>"\'()\[\],;:]+@[^\s@<>"\'()\[\],;:]+\.[^\s@<>"\'()\[\],;:.]{2,}~u',
            function (array $match) use (&$strictCount) {
                // No letter anywhere means a numeric expression ("10@2.50"),
                // not an address; a real local part or domain always has one.
                if (! preg_match('~\p{L}~u', $match[0])) {
                    return $match[0];
                }

                $strictCount++;

                return self::PLACEHOLDERS[self::EMAIL];
            },
            $text
        );

        $strict = $this->record($strict, $strictCount, self::EMAIL);

        return $this->replace(
            '~[^\s@<>"\'()\[\],;:]+ ?@ ?[^\s@<>"\'()\[\],;:]+ ?\. ?[^\s@<>"\'()\[\],;:.\d]{2,}~u',
            self::PLACEHOLDERS[self::EMAIL],
            $strict,
            self::EMAIL
        );
    }

    /**
     * Separator-bearing sequences only; bare runs go to the digit pass below.
     * The separator set includes "/" and "," as well as space, parentheses, dot
     * and hyphen: "020/7946/0958" is a standard continental format, and without
     * them a number written that way was published verbatim -- each group is too
     * short for the bare-digit pass to catch. One consequence is that a
     * slash-grouped serial now redacts as a phone rather than a number; the
     * label is wrong but the digits are gone, which is the point.
     *
     * Nine-digit floor: rpm ranges,
     * part numbers, firmware versions and year ranges sit at 8 digits or
     * fewer, while a dialable number needs 9+ once an area/country code is
     * present. A 7-digit local number is missed by design -- cheaper than
     * destroying ranges and part numbers.
     */
    private function redactPhoneNumbers(string $text): string
    {
        $count = 0;

        $result = preg_replace_callback(
            // Bounded on digits only: \b would let "phone-555-123-4567" through untouched.
            '~(?<!\d)\+?\d[\d\s(),./-]{5,}\d(?!\d)~u',
            function (array $match) use (&$count) {
                $candidate = $match[0];

                // Prefix match ("2024-06-15 14:30" arrives as "2024-06-15 14"):
                // ":" is absent from the candidate class. Slash- and dot-separated
                // forms are covered too now that the candidate class admits "/",
                // and day-first because European notes are written that way.
                if (preg_match('~^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}(?!\d)~', $candidate)
                    || preg_match('~^\d{1,2}[-/.]\d{1,2}[-/.]\d{4}(?!\d)~', $candidate)) {
                    return $candidate;
                }

                $digits = preg_match_all('/\d/u', $candidate);
                $hasSeparator = (bool) preg_match('~[\s(),./-]~u', $candidate);

                if ($digits < 9 || ! $hasSeparator) {
                    return $candidate;
                }

                $count++;

                return self::PLACEHOLDERS[self::PHONE];
            },
            $text
        );

        return $this->record($result, $count, self::PHONE);
    }

    private function redactLongDigitRuns(string $text): string
    {
        return $this->replace(
            '~(?<!\d)\d{8,}(?!\d)~u',
            self::PLACEHOLDERS[self::LONG_DIGITS],
            $text,
            self::LONG_DIGITS
        );
    }

    private function replace(string $pattern, string $replacement, string $text, string $countKey): string
    {
        $count = 0;
        $result = preg_replace($pattern, $replacement, $text, -1, $count);

        return $this->record($result, $count, $countKey);
    }

    /** Null result = regex engine failed; must never leak the original, so text is dropped and the failure counted. */
    private function record(?string $result, int $count, string $countKey): string
    {
        if ($result === null) {
            $this->counts[$countKey]++;

            return '';
        }

        $this->counts[$countKey] += $count;

        return $result;
    }

    /**
     * Characters that render as an ASCII separator or digit but are not one.
     * Every redaction pattern below is ASCII-bounded, so "020\u{2013}7946\u{2013}0958"
     * and fullwidth "\u{FF10}\u{FF12}\u{FF10} 7946 0958" are both readable
     * numbers that would otherwise pass through untouched.
     *
     * The substitution is kept in the exported text rather than being undone
     * afterwards, matching how the fullwidth commercial-at was already handled.
     */
    private const CONFUSABLES = [
        // Commercial at.
        "\u{FF20}" => '@',
        "\u{FE6B}" => '@',
        // Hyphen, figure/en/em dash, horizontal bar, minus, and small/fullwidth forms.
        "\u{2010}" => '-',
        "\u{2011}" => '-',
        "\u{2012}" => '-',
        "\u{2013}" => '-',
        "\u{2014}" => '-',
        "\u{2015}" => '-',
        "\u{2212}" => '-',
        "\u{FE58}" => '-',
        "\u{FE63}" => '-',
        "\u{FF0D}" => '-',
        // Separators that appear in dialling and serial formats.
        "\u{FF0F}" => '/',
        "\u{FF0C}" => ',',
        "\u{FF0E}" => '.',
        // Fullwidth digits.
        "\u{FF10}" => '0',
        "\u{FF11}" => '1',
        "\u{FF12}" => '2',
        "\u{FF13}" => '3',
        "\u{FF14}" => '4',
        "\u{FF15}" => '5',
        "\u{FF16}" => '6',
        "\u{FF17}" => '7',
        "\u{FF18}" => '8',
        "\u{FF19}" => '9',
    ];

    private function normaliseConfusables(string $text): string
    {
        return strtr($text, self::CONFUSABLES);
    }

    /**
     * \p{Zs} as well as \s: under /u alone PCRE leaves U+00A0 and the other
     * Unicode spaces out of \s, so a non-breaking space would survive and keep
     * an address readable but unmatchable.
     */
    private function normaliseWhitespace(string $text): string
    {
        return trim(preg_replace('/[\s\p{Zs}]+/u', ' ', $text) ?? $text);
    }
}
