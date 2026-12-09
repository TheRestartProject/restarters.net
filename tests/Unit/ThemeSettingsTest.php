<?php

namespace Tests\Unit;

use App\Services\ThemeSettings;
use Illuminate\Validation\ValidationException;
use Tests\TestCase;

class ThemeSettingsTest extends TestCase
{
    /**
     * The same list the client's tests read, so the PHP and JavaScript rules cannot drift apart.
     */
    public static function colours(): array
    {
        $list = json_decode(file_get_contents(dirname(__DIR__, 2).'/client/tests/fixtures/theme-colours.json'), true)['colours'];

        return array_combine(array_map('strval', array_column($list, 'hex')), array_map(fn ($c) => [$c['hex'], $c['accentOk'], $c['highlightOk']], $list));
    }

    /**
     * @dataProvider colours
     */
    public function testContrastVerdictsMatchTheSharedFixtures(?string $hex, bool $accentOk, bool $highlightOk): void
    {
        $this->assertSame($accentOk, ThemeSettings::accentVisible($hex), "accent ".var_export($hex, true));
        $this->assertSame($highlightOk, ThemeSettings::highlightVisible($hex), "highlight ".var_export($hex, true));
    }

    public function testWhiteAgainstWhiteIsOne(): void
    {
        $this->assertEqualsWithDelta(1.0, ThemeSettings::contrastWithWhite('#ffffff'), 0.0001);
        $this->assertEqualsWithDelta(21.0, ThemeSettings::contrastWithWhite('#000000'), 0.0001);
    }

    public function testValidColoursAreStoredLowerCase(): void
    {
        $this->assertSame(['accent' => '#c2410c'], ThemeSettings::validate('group', ['accent' => '#C2410C']));
    }

    public function testApplyRemovesNullKeysAndEmptyBecomesNull(): void
    {
        $this->assertSame(['accent' => '#c2410c'], ThemeSettings::apply(['accent' => '#c2410c', 'highlight' => '#ffbe5f'], ['highlight' => null]));
        $this->assertNull(ThemeSettings::apply(['accent' => '#c2410c'], ['accent' => null]));
        $this->assertSame(['accent' => '#c2410c'], ThemeSettings::apply(null, ['accent' => '#c2410c']));
        $this->assertNull(ThemeSettings::apply(null, ['accent' => null]));
    }

    public function testGroupsCannotSetNetworkKeys(): void
    {
        $this->expectException(ValidationException::class);

        ThemeSettings::validate('group', ['preset' => 'modern']);
    }

    public function testNetworkKeysAreChecked(): void
    {
        $this->assertSame(
            ['preset' => 'modern', 'logo' => false, 'groups' => true],
            ThemeSettings::validate('network', ['preset' => 'modern', 'logo' => false, 'groups' => true])
        );
    }

    public function testDescribeNamesBothColours(): void
    {
        $this->assertSame('accent #c2410c, highlight none', ThemeSettings::describe(['accent' => '#c2410c']));
        $this->assertSame('accent none, highlight none', ThemeSettings::describe(null));
    }
}
