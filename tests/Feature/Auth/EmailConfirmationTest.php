<?php

namespace Tests\Feature\Auth;

use Addwiki\Mediawiki\Api\Service\UserCreator;
use App\Group;
use App\Invite;
use App\Notifications\ConfirmEmail;
use App\Party;
use App\Role;
use App\Services\EmailConfirmation;
use App\SsoTicket;
use App\User;
use App\WikiSyncStatus;
use Carbon\Carbon;
use DB;
use Illuminate\Support\Facades\Hash;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Facades\RateLimiter;
use Mockery;
use Tests\TestCase;

/**
 * New accounts confirm their email address before they can create groups and events, change
 * repair records, handle photos or send invites. Accounts that existed when this was introduced
 * count as confirmed (the factory default here).
 */
class EmailConfirmationTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $this->withExceptionHandling();
        $this->withoutMiddleware(\Illuminate\Routing\Middleware\ThrottleRequests::class);

        DB::statement('SET foreign_key_checks=0');
        DB::table('personal_access_tokens')->truncate();
        Invite::truncate();
        DB::statement('SET foreign_key_checks=1');
    }

    protected function tearDown(): void
    {
        Carbon::setTestNow();
        parent::tearDown();
    }

    private function register(string $email = 'newbie@restarters.test', array $extra = [])
    {
        return $this->post('/api/v2/auth/register', array_merge([
            'name' => 'New Volunteer',
            'email' => $email,
            'password' => 'longenough',
            'password_confirmation' => 'longenough',
            'age' => '1980',
            'country' => 'GBR',
            'consent_gdpr' => true,
            'consent_future_data' => true,
        ], $extra), ['Accept' => 'application/json']);
    }

    /**
     * The query parameters of the link in the confirmation email sent to $user.
     */
    private function linkParamsSentTo(User $user): array
    {
        $url = null;

        Notification::assertSentTo($user, ConfirmEmail::class, function (ConfirmEmail $notification) use ($user, &$url) {
            $url = $notification->toMail($user)->actionUrl;

            return true;
        });

        $this->assertStringStartsWith(rtrim(config('restarters.frontend_url'), '/').'/user/confirm-email?', $url);
        parse_str(parse_url($url, PHP_URL_QUERY), $params);

        return $params;
    }

    /**
     * @story:AuthController::registerv2
     */
    public function testRegisteringSendsTheConfirmationEmailAndLeavesTheAccountUnconfirmed(): void
    {
        Notification::fake();

        $response = $this->register();

        $response->assertStatus(201);
        $this->assertFalse($response->json('data.user.email_confirmed'));

        $user = User::where('email', 'newbie@restarters.test')->first();
        $this->assertFalse($user->hasVerifiedEmail());
        Notification::assertSentToTimes($user, ConfirmEmail::class, 1);

        $session = $this->getJson('/api/v2/session', ['Authorization' => 'Bearer '.$response->json('data.token')]);
        $session->assertOk();
        $this->assertFalse($session->json('data.user.email_confirmed'));
    }

    /**
     * @story:AuthController::registerv2
     * @story:AuthController::confirmEmailv2
     */
    public function testTheLinkInTheEmailConfirmsTheAddress(): void
    {
        Notification::fake();
        $token = $this->register()->json('data.token');
        $user = User::where('email', 'newbie@restarters.test')->first();
        $params = $this->linkParamsSentTo($user);

        // Opened on any device: no sign-in needed.
        $response = $this->post('/api/v2/auth/email/confirm', $params, ['Accept' => 'application/json']);

        $response->assertOk();
        $this->assertTrue($response->json('data.confirmed'));
        $this->assertTrue($user->fresh()->hasVerifiedEmail());

        $session = $this->getJson('/api/v2/session', ['Authorization' => 'Bearer '.$token]);
        $this->assertTrue($session->json('data.user.email_confirmed'));

        // Opening the link again is harmless.
        $this->post('/api/v2/auth/email/confirm', $params, ['Accept' => 'application/json'])->assertOk();
    }

    /**
     * @story:AuthController::confirmEmailv2
     */
    public function testWrongExpiredOrOutdatedLinksAreRefused(): void
    {
        $user = User::factory()->unconfirmed()->create(['email' => 'owner@restarters.test']);
        $other = User::factory()->unconfirmed()->create();
        $params = EmailConfirmation::paramsFor($user);

        $attempts = [
            'tampered signature' => array_merge($params, ['signature' => str_repeat('0', 64)]),
            'another account' => array_merge($params, ['id' => $other->id]),
            'longer expiry' => array_merge($params, ['expires' => $params['expires'] + 86400]),
            'missing signature' => array_diff_key($params, ['signature' => true]),
            'array instead of a value' => array_merge($params, ['id' => [$user->id]]),
        ];

        foreach ($attempts as $name => $attempt) {
            $response = $this->postJson('/api/v2/auth/email/confirm', $attempt);
            $this->assertEquals(422, $response->getStatusCode(), $name);
        }

        // Expired: the link lasts LIFETIME_DAYS.
        Carbon::setTestNow(Carbon::now()->addDays(EmailConfirmation::LIFETIME_DAYS)->addMinute());
        $this->postJson('/api/v2/auth/email/confirm', $params)->assertStatus(422);
        Carbon::setTestNow();

        // The address has changed since the email was sent.
        $user->email = 'changed@restarters.test';
        $user->save();
        $this->postJson('/api/v2/auth/email/confirm', $params)->assertStatus(422);

        $this->assertFalse($user->fresh()->hasVerifiedEmail());
        $this->assertFalse($other->fresh()->hasVerifiedEmail());
    }

    /**
     * @dataProvider guardedRoutes
     */
    public function testUnconfirmedAccountsAreRefusedTheGuardedActions(string $method, string $uri): void
    {
        $user = User::factory()->unconfirmed()->create();

        $response = $this->json($method, $uri.'?api_token='.$user->api_token, []);

        $response->assertStatus(403);
        $response->assertJson(['reason' => 'email_unconfirmed']);
        $this->assertEquals(__('auth.email_unconfirmed'), $response->json('message'));
    }

    public static function guardedRoutes(): array
    {
        return [
            'create group' => ['POST', '/api/v2/groups'],
            'group invites' => ['POST', '/api/v2/groups/1/invites'],
            'group photo upload' => ['POST', '/api/v2/groups/1/images'],
            'group photo delete' => ['DELETE', '/api/v2/groups/1/images/1'],
            'create event' => ['POST', '/api/v2/events'],
            'event invites' => ['POST', '/api/v2/events/1/invites'],
            'event photo upload' => ['POST', '/api/v2/events/1/images'],
            'event photo delete' => ['DELETE', '/api/v2/events/1/images/1'],
            'add repair record' => ['POST', '/api/v2/devices'],
            'change repair record' => ['PATCH', '/api/v2/devices/1'],
            'delete repair record' => ['DELETE', '/api/v2/devices/1'],
            'repair photo upload' => ['POST', '/api/v2/devices/1/images'],
            'repair photo delete' => ['DELETE', '/api/v2/devices/1/images/1'],
            'add volunteer by email (older API)' => ['PUT', '/api/events/1/volunteers'],
        ];
    }

    public function testTheCheckAppliesToTokenSignInsToo(): void
    {
        $user = User::factory()->unconfirmed()->create();

        $sanctum = $this->postJson('/api/v2/groups', [], ['Authorization' => 'Bearer '.$user->createToken('spa')->plainTextToken]);
        $sanctum->assertStatus(403)->assertJson(['reason' => 'email_unconfirmed']);

        $apiToken = $this->postJson('/api/v2/devices?api_token='.$user->api_token, []);
        $apiToken->assertStatus(403)->assertJson(['reason' => 'email_unconfirmed']);
    }

    public function testConfirmedAccountsGetPastTheCheck(): void
    {
        $user = User::factory()->create();
        $this->actingAs($user);

        // An empty payload fails later, in the controller, for its own reasons.
        $response = $this->postJson('/api/v2/devices', []);

        $this->assertNotEquals('email_unconfirmed', $response->json('reason'));
    }

    public function testUnconfirmedAccountsCanStillFollowGroupsAndSignUpForEvents(): void
    {
        $group = Group::factory()->create(['approved' => true]);
        $event = Party::factory()->create(['group' => $group->idgroups, 'approved' => true]);
        $user = User::factory()->unconfirmed()->create();

        $this->post('/api/v2/groups/'.$group->idgroups.'/members/me?api_token='.$user->api_token)->assertSuccessful();
        $this->post('/api/v2/events/'.$event->idevents.'/attendees/me?api_token='.$user->api_token)->assertSuccessful();
    }

    /**
     * @story:AuthController::registerv2
     */
    public function testRegisteringFromAnEmailedInviteToTheSameAddressConfirmsIt(): void
    {
        Notification::fake();
        $group = Group::factory()->create();
        Invite::create(['record_id' => $group->idgroups, 'email' => 'Invited@Restarters.test', 'hash' => 'invitehash1', 'type' => 'group']);

        $response = $this->register('invited@restarters.test', ['invite_hash' => 'invitehash1']);

        $response->assertStatus(201);
        $this->assertTrue($response->json('data.user.email_confirmed'));
        $user = User::where('email', 'invited@restarters.test')->first();
        $this->assertTrue($user->hasVerifiedEmail());
        Notification::assertNotSentTo($user, ConfirmEmail::class);
    }

    /**
     * @story:AuthController::registerv2
     */
    public function testAnInviteSentToADifferentAddressDoesNotConfirm(): void
    {
        Notification::fake();
        $group = Group::factory()->create();
        Invite::create(['record_id' => $group->idgroups, 'email' => 'someone.else@restarters.test', 'hash' => 'invitehash2', 'type' => 'group']);

        $response = $this->register('forwarded@restarters.test', ['invite_hash' => 'invitehash2']);

        $response->assertStatus(201);
        $this->assertFalse($response->json('data.user.email_confirmed'));
        $user = User::where('email', 'forwarded@restarters.test')->first();
        Notification::assertSentTo($user, ConfirmEmail::class);
    }

    /**
     * @story:AuthController::resetPasswordv2
     */
    public function testResettingThePasswordConfirmsTheAddress(): void
    {
        $user = User::factory()->unconfirmed()->create([
            'recovery' => 'confirmviareset',
            'recovery_expires' => date('Y-m-d H:i:s', time() + 3600),
        ]);

        $this->post('/api/v2/auth/password/reset', [
            'recovery' => 'confirmviareset',
            'password' => 'newpassword',
            'password_confirmation' => 'newpassword',
        ], ['Accept' => 'application/json'])->assertOk();

        $this->assertTrue($user->fresh()->hasVerifiedEmail());
    }

    /**
     * @story:UserController::createUserv2
     */
    public function testAccountsCreatedByAnAdministratorAreConfirmed(): void
    {
        $admin = User::factory()->administrator()->create();

        $this->postJson('/api/v2/users?api_token='.$admin->api_token, [
            'name' => 'Made By Admin',
            'email' => 'madebyadmin@restarters.test',
            'password' => 'longenough',
            'role' => Role::RESTARTER,
        ])->assertStatus(201);

        $this->assertTrue(User::where('email', 'madebyadmin@restarters.test')->first()->hasVerifiedEmail());
    }

    /**
     * @story:AuthController::resendConfirmationv2
     */
    public function testResendSendsTheEmailUpToThreeTimesAnHour(): void
    {
        Notification::fake();
        $user = User::factory()->unconfirmed()->create();
        RateLimiter::clear('confirm-email-resend:'.$user->id);
        $resend = '/api/v2/auth/email/resend?api_token='.$user->api_token;

        for ($i = 0; $i < 3; $i++) {
            $response = $this->post($resend, [], ['Accept' => 'application/json']);
            $response->assertOk();
            $this->assertFalse($response->json('data.already_confirmed'));
        }

        $this->post($resend, [], ['Accept' => 'application/json'])->assertStatus(429);
        Notification::assertSentToTimes($user, ConfirmEmail::class, 3);

        RateLimiter::clear('confirm-email-resend:'.$user->id);
    }

    /**
     * @story:AuthController::resendConfirmationv2
     */
    public function testResendDoesNothingForAConfirmedAddress(): void
    {
        Notification::fake();
        $user = User::factory()->create();

        $response = $this->post('/api/v2/auth/email/resend?api_token='.$user->api_token, [], ['Accept' => 'application/json']);

        $response->assertOk();
        $this->assertTrue($response->json('data.already_confirmed'));
        Notification::assertNotSentTo($user, ConfirmEmail::class);
    }

    public function testTheConfirmationEmailIsSentInTheUsersLanguage(): void
    {
        $user = User::factory()->unconfirmed()->create(['language' => 'fr']);

        $mail = (new ConfirmEmail(['url' => EmailConfirmation::linkFor($user)]))->toMail($user);

        $this->assertEquals(__('notifications.confirm_email_subject', [], 'fr'), $mail->subject);
        $this->assertNotEquals(__('notifications.confirm_email_subject', [], 'en'), $mail->subject);
    }

    public function testAccountsCountAsConfirmedWhileTheDeployIsStillAddingTheColumn(): void
    {
        $columnExists = new \ReflectionProperty(User::class, 'confirmationColumnExists');
        $columnExists->setAccessible(true);

        try {
            // A row read before the migration has added the column has no such attribute.
            $columnExists->setValue(null, false);
            $this->assertTrue((new User)->newFromBuilder(['id' => 1, 'email' => 'old@restarters.test'])->hasVerifiedEmail());
        } finally {
            $columnExists->setValue(null, null);
        }

        // Once the column exists, a model that has not loaded it is not taken as confirmed.
        $this->assertFalse((new User)->hasVerifiedEmail());
    }

    public function testTheWikiAccountWaitsForConfirmation(): void
    {
        $creator = Mockery::mock(UserCreator::class);
        $creator->shouldNotReceive('create');
        $this->instance(UserCreator::class, $creator);

        $user = User::factory()->unconfirmed()->create();
        $user->wiki_sync_status = WikiSyncStatus::CreateAtLogin;
        $user->save();

        // Signing in to the wiki goes through the SSO bridge, which fires the Login event.
        $this->get('/auth/bridge?ticket='.SsoTicket::issue($user));

        $user->refresh();
        $this->assertEquals(WikiSyncStatus::CreateAtLogin, $user->wiki_sync_status);
        $this->assertEmpty($user->mediawiki);
    }
}
