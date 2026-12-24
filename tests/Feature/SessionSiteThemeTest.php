<?php

namespace Tests\Feature;

use App\Network;
use App\User;
use Tests\TestCase;

class SessionSiteThemeTest extends TestCase
{
    private Network $repairTogether;

    protected function setUp(): void
    {
        parent::setUp();

        $this->repairTogether = Network::factory()->create([
            'name' => 'Repair Together',
            'shortname' => 'repairtogether',
        ]);
    }

    private function fetchSession(?User $user, ?string $origin)
    {
        $headers = $origin ? ['Origin' => $origin] : [];

        if ($user) {
            $headers['Authorization'] = 'Bearer '.$user->createToken('spa')->plainTextToken;
        }

        return $this->get('/api/v2/session', $headers);
    }

    /**
     * @story:SessionController::getSessionv2
     */
    public function testSiteWithNoThemeHasANullTheme(): void
    {
        $site = $this->fetchSession(null, 'https://repairtogether.restarters.net')->assertOk()->json('data.site');

        $this->assertArrayHasKey('theme', $site);
        $this->assertNull($site['theme']);
        $this->assertStringEndsWith('/images/logos/repairtogether.png', $site['logo']);
    }

    /**
     * @story:SessionController::getSessionv2
     */
    public function testSiteCarriesItsThemeWithNullsForUnsetKeys(): void
    {
        $this->repairTogether->forceFill(['theme' => ['preset' => 'modern', 'accent' => '#0f766e', 'logo' => false]])->save();

        $site = $this->fetchSession(null, 'https://repairtogether.restarters.net')->assertOk()->json('data.site');

        $this->assertSame(['preset' => 'modern', 'accent' => '#0f766e', 'highlight' => null, 'groups' => null], $site['theme']);
    }

    /**
     * @story:SessionController::getSessionv2
     */
    public function testLogoIsTheUploadedOneOnlyWhenChosenAndPresent(): void
    {
        $origin = 'https://repairtogether.restarters.net';

        // Chosen but nothing uploaded, and uploaded but not chosen: today's built-in logo.
        $this->repairTogether->forceFill(['theme' => ['logo' => true]])->save();
        $this->assertStringEndsWith('/images/logos/repairtogether.png', $this->fetchSession(null, $origin)->json('data.site.logo'));

        $this->repairTogether->forceFill(['logo' => 'network_logos/x.png', 'theme' => ['accent' => '#0f766e']])->save();
        $this->assertStringEndsWith('/images/logos/repairtogether.png', $this->fetchSession(null, $origin)->json('data.site.logo'));

        // Chosen and uploaded.
        $this->repairTogether->forceFill(['theme' => ['logo' => true]])->save();
        $site = $this->fetchSession(null, $origin)->json('data.site');
        $this->assertStringEndsWith('/uploads/network_logos/x.png', $site['logo']);
        $this->assertNull($site['theme'], 'the logo choice is in site.logo, not site.theme');
    }

    /**
     * A network with an uploaded logo but no site entry of its own has no built-in logo to fall back to.
     *
     * @story:SessionController::getSessionv2
     */
    public function testUploadedLogoOnANetworkWithoutABuiltInLogo(): void
    {
        $restarters = Network::where('shortname', 'restarters')->first();
        $restarters->forceFill(['logo' => 'network_logos/r.png', 'theme' => ['logo' => true]])->save();

        $this->assertStringEndsWith('/uploads/network_logos/r.png', $this->fetchSession(null, 'https://restarters.net')->json('data.site.logo'));
    }

    /**
     * @dataProvider appOrigins
     * @story:SessionController::getSessionv2
     */
    public function testTheAppKeepsTheUsersNetworkAndShowsItsSite(string $origin): void
    {
        $this->repairTogether->forceFill(['theme' => ['preset' => 'modern', 'highlight' => '#ffbe5f']])->save();
        $user = User::factory()->restarter()->create(['repair_network' => $this->repairTogether->id]);

        $site = $this->fetchSession($user, $origin)->assertOk()->json('data.site');

        $this->assertSame($this->repairTogether->id, $user->fresh()->repair_network);
        $this->assertSame($this->repairTogether->id, $site['network_id']);
        $this->assertSame('Repair Together', $site['name']);
        $this->assertSame('modern', $site['theme']['preset']);
        $this->assertStringEndsWith('/images/logos/repairtogether.png', $site['logo']);
    }

    public static function appOrigins(): array
    {
        return [['https://localhost'], ['http://localhost'], ['capacitor://localhost'], ['HTTPS://Localhost/']];
    }

    /**
     * @story:SessionController::getSessionv2
     */
    public function testTheAppShowsRestartersWhenSignedOutOrUnset(): void
    {
        $this->assertSame('restarters', $this->fetchSession(null, 'https://localhost')->json('data.site.shortname'));

        $user = User::factory()->restarter()->create(['repair_network' => 0]);
        $this->assertSame('restarters', $this->fetchSession($user, 'https://localhost')->json('data.site.shortname'));
        $this->assertSame(0, $user->fresh()->repair_network);

        $user->forceFill(['repair_network' => 99])->save();
        $this->assertSame('restarters', $this->fetchSession($user, 'https://localhost')->json('data.site.shortname'));
    }

    /**
     * @dataProvider webOrigins
     * @story:SessionController::getSessionv2
     */
    public function testWebOriginsBehaveAsBefore(?string $origin): void
    {
        $user = User::factory()->restarter()->create(['repair_network' => $this->repairTogether->id]);

        $site = $this->fetchSession($user, $origin)->assertOk()->json('data.site');

        $restarters = Network::where('shortname', 'restarters')->first();
        $this->assertSame($restarters->id, $site['network_id']);
        $this->assertSame($restarters->id, $user->fresh()->repair_network, 'a website visit records the site as the user\'s network');
    }

    public static function webOrigins(): array
    {
        return [['https://restarters.net'], [null], ['http://localhost:8004']];
    }

    /**
     * @story:SessionController::patchSessionv2
     */
    public function testPatchingTheSessionFromTheAppShowsTheUsersSite(): void
    {
        $user = User::factory()->restarter()->create(['repair_network' => $this->repairTogether->id]);
        $this->actingAs($user);

        $response = $this->patchJson('/api/v2/session?api_token='.$user->api_token, ['locale' => 'en'], ['Origin' => 'https://localhost']);

        $response->assertOk();
        $this->assertSame('repairtogether', $response->json('data.site.shortname'));
        $this->assertSame($this->repairTogether->id, $user->fresh()->repair_network);
    }
}
