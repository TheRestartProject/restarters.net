<?php

namespace Tests\Unit\Helpers;

use App\Helpers\Filename;
use PHPUnit\Framework\TestCase;

class FilenameTest extends TestCase
{
    public function slugProvider(): array
    {
        return [
            'plain name' => ['Test Group Name', 'test-group-name'],
            'accents transliterated' => ['Repair Café — Schöneberg', 'repair-cafe-schoneberg'],
            'slashes and punctuation' => ['A/B: C & D?', 'ab-c-d'],
            'collapses whitespace' => ["  Spaced \t out \n name  ", 'spaced-out-name'],
        ];
    }

    /** @dataProvider slugProvider */
    public function testSlugifiesNames(string $value, string $expected): void
    {
        $this->assertEquals($expected, Filename::slug($value));
    }

    public function testFallsBackWhenNothingUsableRemains(): void
    {
        // A name made only of characters with no ASCII transliteration.
        $this->assertEquals('group', Filename::slug('🎭👏', 'group'));
        $this->assertEquals('unnamed', Filename::slug(''));
    }

    public function testCapsLengthSoFilenamesStayUsable(): void
    {
        $slug = Filename::slug(str_repeat('word ', 60));

        $this->assertLessThanOrEqual(100, strlen($slug));
        $this->assertStringEndsNotWith('-', $slug);
    }
}
