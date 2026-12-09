<?php

namespace Tests\Feature\Networks;

use App\Network;
use App\User;
use Illuminate\Support\Facades\Log;
use Tests\TestCase;

class NetworkThemeTest extends TestCase
{
    private Network $network;

    protected function setUp(): void
    {
        parent::setUp();

        $this->network = Network::factory()->create();
    }

    private function patchTheme(?User $user, array $body, ?Network $network = null)
    {
        $url = '/api/v2/networks/'.($network ?? $this->network)->id.'/theme';

        if ($user) {
            $this->app['auth']->forgetGuards();
            $this->actingAs($user);
            $url .= '?api_token='.$user->api_token;
        }

        return $this->patchJson($url, $body);
    }

    private function coordinatorOf(Network $network): User
    {
        $coordinator = User::factory()->networkCoordinator()->create(['api_token' => 'nt-coord-'.uniqid()]);
        $network->addCoordinator($coordinator);

        return $coordinator;
    }

    /**
     * @story:App\Http\Controllers\API\NetworkController::updateThemev2
     */
    public function testAdministratorCanSetTheLookAndColours(): void
    {
        $admin = User::factory()->administrator()->create(['api_token' => 'nt-admin']);

        $this->patchTheme($admin, ['preset' => 'modern', 'accent' => '#0F766E', 'groups' => false])
            ->assertOk()
            ->assertExactJson(['data' => ['theme' => ['preset' => 'modern', 'accent' => '#0f766e', 'groups' => false]]]);

        $this->assertSame('modern', $this->network->fresh()->theme['preset']);
    }

    /**
     * @story:App\Http\Controllers\API\NetworkController::updateThemev2
     */
    public function testCoordinatorOfThatNetworkCanSetIt(): void
    {
        $this->patchTheme($this->coordinatorOf($this->network), ['highlight' => '#ffbe5f'])->assertOk();
    }

    /**
     * @story:App\Http\Controllers\API\NetworkController::updateThemev2
     */
    public function testOthersCannotSetIt(): void
    {
        $this->withExceptionHandling();
        $group = \App\Group::factory()->create();
        $host = User::factory()->host()->create(['api_token' => 'nt-host']);
        $group->addVolunteer($host);
        $group->makeMemberAHost($host);
        $this->network->addGroup($group);

        $others = [
            $this->coordinatorOf(Network::factory()->create()),
            $host,
            User::factory()->restarter()->create(['api_token' => 'nt-member']),
        ];

        foreach ($others as $user) {
            $this->patchTheme($user, ['accent' => '#7c3aed'])->assertForbidden();
        }

        $this->patchTheme(null, ['accent' => '#7c3aed'])->assertUnauthorized();
        $this->assertNull($this->network->fresh()->theme);
    }

    /**
     * @dataProvider badThemes
     * @story:App\Http\Controllers\API\NetworkController::updateThemev2
     */
    public function testBadThemesAreRefused(array $body, string $field): void
    {
        $this->withExceptionHandling();
        $admin = User::factory()->administrator()->create(['api_token' => 'nt-admin']);

        $this->patchTheme($admin, $body)->assertStatus(422)->assertJsonValidationErrors($field);
        $this->assertNull($this->network->fresh()->theme);
    }

    public static function badThemes(): array
    {
        return [
            'unknown key' => [['accent' => '#c2410c', 'css' => 'body{}'], 'css'],
            'bad hex' => [['accent' => 'teal'], 'accent'],
            'pale accent' => [['accent' => '#ffff00'], 'accent'],
            'near-white highlight' => [['highlight' => '#fefefe'], 'highlight'],
            'preset typo' => [['preset' => 'modren'], 'preset'],
            'groups not boolean' => [['groups' => 'yes'], 'groups'],
            'logo not boolean' => [['logo' => 1], 'logo'],
            'logo without an upload' => [['logo' => true], 'logo'],
        ];
    }

    /**
     * @story:App\Http\Controllers\API\NetworkController::updateThemev2
     */
    public function testLogoCanBeShownOnceUploaded(): void
    {
        $admin = User::factory()->administrator()->create(['api_token' => 'nt-admin']);
        $this->network->forceFill(['logo' => 'network_logos/x.png'])->save();

        $this->patchTheme($admin, ['logo' => true])->assertOk()->assertJsonPath('data.theme.logo', true);
    }

    /**
     * @story:App\Http\Controllers\API\NetworkController::updateThemev2
     */
    public function testNullRemovesAKeyAndAnEmptyThemeIsNull(): void
    {
        $admin = User::factory()->administrator()->create(['api_token' => 'nt-admin']);
        $this->patchTheme($admin, ['accent' => '#c2410c', 'preset' => 'modern'])->assertOk();

        $this->patchTheme($admin, ['accent' => null])->assertExactJson(['data' => ['theme' => ['preset' => 'modern']]]);
        $this->patchTheme($admin, ['preset' => null])->assertExactJson(['data' => ['theme' => null]]);

        $this->assertNull($this->network->fresh()->getRawOriginal('theme'));
    }

    /**
     * @story:App\Http\Controllers\API\NetworkController::updateThemev2
     */
    public function testChangesAreLogged(): void
    {
        Log::spy();
        $coordinator = $this->coordinatorOf($this->network);

        $this->patchTheme($coordinator, ['accent' => '#c2410c'])->assertOk();

        Log::shouldHaveReceived('info')->withArgs(fn ($message, $context = []) => ($context['user_id'] ?? null) === $coordinator->id
            && ($context['network_id'] ?? null) === $this->network->id
            && ($context['theme'] ?? null) === ['accent' => '#c2410c'])->once();
    }

    /**
     * @story:App\Http\Controllers\API\NetworkController::getNetworkv2
     */
    public function testNetworkResourceCarriesTheTheme(): void
    {
        $admin = User::factory()->administrator()->create();
        $this->actingAs($admin);

        $this->get('/api/v2/networks/'.$this->network->id)->assertOk()->assertJsonPath('data.theme', null);

        $this->network->forceFill(['theme' => ['preset' => 'modern', 'logo' => false]])->save();

        $this->get('/api/v2/networks/'.$this->network->id)
            ->assertOk()
            ->assertJson(['data' => ['theme' => ['preset' => 'modern', 'logo' => false]]]);
    }

    /**
     * @story:App\Http\Controllers\API\NetworkController::updateNetworkv2
     */
    public function testReportingUrlStaysAdministratorOnly(): void
    {
        $this->withExceptionHandling();
        $coordinator = $this->coordinatorOf($this->network);
        $this->actingAs($coordinator);

        $this->patchJson('/api/v2/networks/'.$this->network->id.'?api_token='.$coordinator->api_token, ['theme' => ['accent' => '#c2410c']])
            ->assertForbidden();
    }

    /**
     * @story:App\Http\Controllers\API\NetworkController::updateThemev2
     */
    public function testAnUnreadableBodyIsRefusedNotTreatedAsASave(): void
    {
        $this->withExceptionHandling();
        $admin = User::factory()->administrator()->create(['api_token' => 'bd-admin']);
        $url = '/api/v2/networks/'.$this->network->id.'/theme'.'?api_token='.$admin->api_token;

        foreach (['{"accent":', 'null', '', '"#c2410c"', '5'] as $raw) {
            $this->app['auth']->forgetGuards();
            $this->actingAs($admin);
            $this->call('PATCH', $url, [], [], [], ['CONTENT_TYPE' => 'application/json', 'HTTP_ACCEPT' => 'application/json'], $raw)
                ->assertStatus(422)
                ->assertJsonValidationErrors('body');
        }

        $this->assertNull($this->network->fresh()->theme);
    }

    /**
     * @story:App\Http\Controllers\API\NetworkController::updateThemev2
     */
    public function testAnEmptyObjectIsAHarmlessNoOp(): void
    {
        $admin = User::factory()->administrator()->create(['api_token' => 'bd-admin']);

        $this->patchTheme($admin, [])->assertOk()->assertJsonPath('data.theme', null);
    }

    /**
     * @story:App\Http\Controllers\API\NetworkController::updateThemev2
     */
    public function testAFormBodyIsRefusedAsUnsupportedMediaType(): void
    {
        $this->withExceptionHandling();
        $admin = User::factory()->administrator()->create(['api_token' => 'bd-admin']);
        $this->actingAs($admin);

        $this->patch('/api/v2/networks/'.$this->network->id.'/theme'.'?api_token='.$admin->api_token, ['accent' => '#c2410c'], ['Accept' => 'application/json'])
            ->assertStatus(415);
        $this->assertNull($this->network->fresh()->theme);
    }
}
