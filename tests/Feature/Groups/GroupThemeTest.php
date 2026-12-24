<?php

namespace Tests\Feature\Groups;

use App\Group;
use App\Network;
use App\Party;
use App\User;
use Tests\TestCase;

class GroupThemeTest extends TestCase
{
    private Group $group;

    protected function setUp(): void
    {
        parent::setUp();

        $this->group = Group::factory()->create(['approved' => true]);
    }

    private function patchTheme(?User $user, array $body, ?Group $group = null)
    {
        $group ??= $this->group;
        $url = '/api/v2/groups/'.$group->idgroups.'/theme';

        if ($user) {
            $this->app['auth']->forgetGuards();
            $this->actingAs($user);
            $url .= '?api_token='.$user->api_token;
        }

        return $this->patchJson($url, $body);
    }

    private function host(Group $group): User
    {
        $host = User::factory()->host()->create(['api_token' => 'gt-host-'.uniqid()]);
        $group->addVolunteer($host);
        $group->makeMemberAHost($host);

        return $host;
    }

    private function coordinatorOf(Network $network): User
    {
        $coordinator = User::factory()->networkCoordinator()->create(['api_token' => 'gt-coord-'.uniqid()]);
        $network->addCoordinator($coordinator);

        return $coordinator;
    }

    /**
     * @story:App\Http\Controllers\API\GroupController::updateGroupThemev2
     */
    public function testAdministratorCanSetColours(): void
    {
        $admin = User::factory()->administrator()->create(['api_token' => 'gt-admin']);

        $this->patchTheme($admin, ['accent' => '#C2410C', 'highlight' => '#ffbe5f'])
            ->assertOk()
            ->assertExactJson(['data' => ['theme' => ['accent' => '#c2410c', 'highlight' => '#ffbe5f']]]);

        $this->assertSame(['accent' => '#c2410c', 'highlight' => '#ffbe5f'], $this->group->fresh()->theme);
    }

    /**
     * @story:App\Http\Controllers\API\GroupController::updateGroupThemev2
     */
    public function testHostOfTheGroupCanSetColours(): void
    {
        $this->patchTheme($this->host($this->group), ['accent' => '#7c3aed'])
            ->assertOk()
            ->assertJsonPath('data.theme.accent', '#7c3aed');
    }

    /**
     * @story:App\Http\Controllers\API\GroupController::updateGroupThemev2
     */
    public function testCoordinatorOfTheGroupsNetworkCanSetColours(): void
    {
        $network = Network::factory()->create();
        $network->addGroup($this->group);

        $this->patchTheme($this->coordinatorOf($network), ['accent' => '#7c3aed'])->assertOk();
    }

    /**
     * @story:App\Http\Controllers\API\GroupController::updateGroupThemev2
     */
    public function testOthersCannotSetColours(): void
    {
        $this->withExceptionHandling();
        $otherGroup = Group::factory()->create(['approved' => true]);
        $network = Network::factory()->create();
        $network->addGroup($this->group);
        $member = User::factory()->restarter()->create(['api_token' => 'gt-member']);
        $this->group->addVolunteer($member);

        $others = [
            'host of another group' => $this->host($otherGroup),
            'coordinator of another network' => $this->coordinatorOf(Network::factory()->create()),
            'plain member' => $member,
        ];

        foreach ($others as $who => $user) {
            $this->patchTheme($user, ['accent' => '#7c3aed'])->assertForbidden();
        }

        $this->assertNull($this->group->fresh()->theme);
    }

    /**
     * @story:App\Http\Controllers\API\GroupController::updateGroupThemev2
     */
    public function testSignedOutCannotSetColours(): void
    {
        $this->withExceptionHandling();

        $this->patchTheme(null, ['accent' => '#7c3aed'])->assertUnauthorized();
        $this->assertNull($this->group->fresh()->theme);
    }

    /**
     * @dataProvider badThemes
     * @story:App\Http\Controllers\API\GroupController::updateGroupThemev2
     */
    public function testBadThemesAreRefused(array $body, string $field): void
    {
        $this->withExceptionHandling();
        $admin = User::factory()->administrator()->create(['api_token' => 'gt-admin']);

        $this->patchTheme($admin, $body)->assertStatus(422)->assertJsonValidationErrors($field);
        $this->assertNull($this->group->fresh()->theme);
    }

    public static function badThemes(): array
    {
        return [
            'unknown key' => [['accent' => '#c2410c', 'fontFamily' => 'Comic Sans'], 'fontFamily'],
            'a network key' => [['preset' => 'modern'], 'preset'],
            'bad hex' => [['accent' => 'red'], 'accent'],
            'short hex' => [['accent' => '#c41'], 'accent'],
            'css injection' => [['highlight' => '#ffbe5f;background:url(x)'], 'highlight'],
            'pale accent' => [['accent' => '#ffd1dc'], 'accent'],
            'white accent' => [['accent' => '#ffffff'], 'accent'],
            'near-white highlight' => [['highlight' => '#fefefe'], 'highlight'],
            'not a string' => [['accent' => 123456], 'accent'],
        ];
    }

    /**
     * @story:App\Http\Controllers\API\GroupController::updateGroupThemev2
     */
    public function testTheErrorNamesTheProblem(): void
    {
        $this->withExceptionHandling();
        $admin = User::factory()->administrator()->create(['api_token' => 'gt-admin']);

        $this->patchTheme($admin, ['accent' => '#ffd1dc'])
            ->assertJsonPath('errors.accent.0', 'That colour is too pale to see on a white page.');
    }

    /**
     * @story:App\Http\Controllers\API\GroupController::updateGroupThemev2
     */
    public function testNullRemovesAKeyAndAnEmptyThemeIsNull(): void
    {
        $admin = User::factory()->administrator()->create(['api_token' => 'gt-admin']);
        $this->patchTheme($admin, ['accent' => '#c2410c', 'highlight' => '#ffbe5f'])->assertOk();

        $this->patchTheme($admin, ['highlight' => null])
            ->assertOk()
            ->assertExactJson(['data' => ['theme' => ['accent' => '#c2410c']]]);

        $this->patchTheme($admin, ['accent' => null])
            ->assertOk()
            ->assertExactJson(['data' => ['theme' => null]]);

        $this->assertNull($this->group->fresh()->getRawOriginal('theme'));
    }

    /**
     * @story:App\Http\Controllers\API\GroupController::updateGroupv2
     */
    public function testEditingTheGroupDoesNotClearTheTheme(): void
    {
        $this->group->update(['theme' => ['accent' => '#c2410c']]);
        $admin = User::factory()->administrator()->create(['api_token' => 'gt-admin']);
        $this->actingAs($admin);

        $this->patchJson('/api/v2/groups/'.$this->group->idgroups.'?api_token=gt-admin', ['name' => 'A new name'])
            ->assertOk();

        $this->assertSame('A new name', $this->group->fresh()->name);
        $this->assertSame(['accent' => '#c2410c'], $this->group->fresh()->theme);
    }

    /**
     * @story:App\Http\Controllers\API\GroupController::getGroupv2
     */
    public function testGroupResourceCarriesTheTheme(): void
    {
        $this->get('/api/v2/groups/'.$this->group->idgroups)->assertOk()->assertJsonPath('data.theme', null);

        $this->group->update(['theme' => ['accent' => '#c2410c']]);

        $this->get('/api/v2/groups/'.$this->group->idgroups)
            ->assertOk()
            ->assertJsonPath('data.theme', ['accent' => '#c2410c']);
    }

    /**
     * @story:App\Http\Controllers\API\EventController::getEventv2
     */
    public function testEventEmbedsTheGroupThemeOnlyWhenSet(): void
    {
        $event = Party::factory()->create(['group' => $this->group->idgroups, 'approved' => true]);

        $plain = $this->get('/api/v2/events/'.$event->idevents)->assertOk()->json('data.group');
        $this->assertArrayNotHasKey('theme', $plain);

        $this->group->update(['theme' => ['highlight' => '#ffbe5f']]);

        $this->get('/api/v2/events/'.$event->idevents)
            ->assertOk()
            ->assertJsonPath('data.group.theme', ['highlight' => '#ffbe5f']);
    }

    /**
     * @story:App\Http\Controllers\API\GroupController::auditsv2
     */
    public function testThemeChangeShowsInTheGroupLog(): void
    {
        $admin = User::factory()->administrator()->create(['api_token' => 'gt-admin']);
        $this->patchTheme($admin, ['accent' => '#c2410c'])->assertOk();

        $response = $this->get('/api/v2/groups/'.$this->group->idgroups.'/audits')->assertOk();
        $lines = collect($response->json('data'))->pluck('changes')->flatten()->all();

        $this->assertContains(
            '<strong>Colours</strong> were modified from "<strong>accent none, highlight none</strong>" to "<strong>accent #c2410c, highlight none</strong>"',
            $lines
        );
    }

    /**
     * @story:App\Http\Controllers\API\GroupController::updateGroupThemev2
     */
    public function testAnUnreadableBodyIsRefusedNotTreatedAsASave(): void
    {
        $this->withExceptionHandling();
        $admin = User::factory()->administrator()->create(['api_token' => 'bd-admin']);
        $url = '/api/v2/groups/'.$this->group->idgroups.'/theme'.'?api_token='.$admin->api_token;

        foreach (['{"accent":', 'null', '', '"#c2410c"', '5'] as $raw) {
            $this->app['auth']->forgetGuards();
            $this->actingAs($admin);
            $this->call('PATCH', $url, [], [], [], ['CONTENT_TYPE' => 'application/json', 'HTTP_ACCEPT' => 'application/json'], $raw)
                ->assertStatus(422)
                ->assertJsonValidationErrors('body');
        }

        $this->assertNull($this->group->fresh()->theme);
    }

    /**
     * @story:App\Http\Controllers\API\GroupController::updateGroupThemev2
     */
    public function testAnEmptyObjectIsAHarmlessNoOp(): void
    {
        $admin = User::factory()->administrator()->create(['api_token' => 'bd-admin']);

        $this->patchTheme($admin, [])->assertOk()->assertJsonPath('data.theme', null);
    }

    /**
     * @story:App\Http\Controllers\API\GroupController::updateGroupThemev2
     */
    public function testAFormBodyIsRefusedAsUnsupportedMediaType(): void
    {
        $this->withExceptionHandling();
        $admin = User::factory()->administrator()->create(['api_token' => 'bd-admin']);
        $this->actingAs($admin);

        $this->patch('/api/v2/groups/'.$this->group->idgroups.'/theme'.'?api_token='.$admin->api_token, ['accent' => '#c2410c'], ['Accept' => 'application/json'])
            ->assertStatus(415);
        $this->assertNull($this->group->fresh()->theme);
    }
}
