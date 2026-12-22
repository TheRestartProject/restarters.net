<?php

namespace Tests\Feature;

use Illuminate\Support\Facades\Http;
use Tests\TestCase;

/**
 * Cloudflare Turnstile protection on the signup form (guests only).
 *
 * The check is skipped entirely when no sitekey/secret are configured
 * (e.g. local dev without keys), and uses Cloudflare's always-passing
 * test keys in these tests.
 */
class TurnstileTest extends TestCase
{
    private const SITEKEY = '1x00000000000000000000AA';
    // Dummy SECRET key (33 chars): siteverify always passes. The 22-char
    // 1x00000000000000000000AA value is the matching dummy SITE key - the two
    // families are not interchangeable.
    private const SECRET = '1x0000000000000000000000000000000AA';

    private function turnstileConfig(): void
    {
        config([
            'services.turnstile.sitekey' => self::SITEKEY,
            'services.turnstile.secret' => self::SECRET,
        ]);
    }

    public function testRegisterPageDoesNotLoadTurnstileWhenNotConfigured(): void
    {
        config(['services.turnstile.sitekey' => null, 'services.turnstile.secret' => null]);

        $response = $this->get('/user/register');

        $response->assertStatus(200);
        $this->assertStringNotContainsString('challenges.cloudflare.com/turnstile', $response->getContent());
    }

    public function testRegisterPageShowsTurnstileWhenConfigured(): void
    {
        $this->turnstileConfig();

        $response = $this->get('/user/register');

        $response->assertStatus(200);
        $this->assertStringContainsString('https://challenges.cloudflare.com/turnstile/v0/api.js', $response->getContent());
        $this->assertStringContainsString('cf-turnstile', $response->getContent());
        $this->assertStringContainsString(self::SITEKEY, $response->getContent());
        // The widget sits to the left of the submit button, with a label and hint.
        $this->assertStringContainsString(__('registration.turnstile_label'), $response->getContent());
        $this->assertStringContainsString(__('registration.turnstile_hint'), $response->getContent());
        $this->assertStringContainsString('registration__turnstile', $response->getContent());
        // Guests are creating an account; the logged-in consent flow keeps the
        // "Complete my profile" label.
        $this->assertStringContainsString(__('registration.create-account'), $response->getContent());
        $this->assertStringNotContainsString(__('registration.complete-profile'), $response->getContent());
    }

    public function testRegisterPageMarksTurnstileErrorOnFailedVerification(): void
    {
        $this->turnstileConfig();

        $errors = new \Illuminate\Support\ViewErrorBag();
        $errors->put('default', new \Illuminate\Support\MessageBag([
            'cf-turnstile-response' => __('registration.turnstile_validation'),
        ]));

        $response = $this->withSession(['errors' => $errors])->get('/user/register');

        $response->assertStatus(200);
        $this->assertStringContainsString('data-turnstile-error', $response->getContent());
        $this->assertStringContainsString('data-turnstile-error-message', $response->getContent());
        $this->assertStringContainsString(__('registration.turnstile_validation'), $response->getContent());
    }

    public function testRegisterPageDoesNotMarkTurnstileErrorWithoutError(): void
    {
        $this->turnstileConfig();

        $response = $this->get('/user/register');

        $response->assertStatus(200);
        $this->assertStringNotContainsString('data-turnstile-error', $response->getContent());
    }

    public function testRegistrationWorksWhenNotConfigured(): void
    {
        config(['services.turnstile.sitekey' => null, 'services.turnstile.secret' => null]);

        $userAttributes = $this->userAttributes();
        $response = $this->post('/user/register/', $userAttributes);

        $response->assertStatus(302);
        $response->assertRedirect('dashboard');
        $this->assertDatabaseHas('users', ['email' => $userAttributes['email']]);
    }

    public function testRegistrationFailsWhenTokenMissing(): void
    {
        $this->turnstileConfig();
        $userAttributes = $this->userAttributes();

        $response = $this->post('/user/register/', $userAttributes);

        $response->assertStatus(302);
        $response->assertSessionHasErrors(['cf-turnstile-response']);
        $this->assertDatabaseMissing('users', ['email' => $userAttributes['email']]);
    }

    public function testRegistrationFailsWhenVerificationFails(): void
    {
        $this->turnstileConfig();
        Http::fake([
            'https://challenges.cloudflare.com/turnstile/v0/siteverify' => Http::response(['success' => false]),
        ]);
        $userAttributes = $this->userAttributes();
        $userAttributes['cf-turnstile-response'] = 'XXXX.DUMMY.TOKEN.XXXX';

        $response = $this->post('/user/register/', $userAttributes);

        $response->assertStatus(302);
        $response->assertSessionHasErrors(['cf-turnstile-response']);
        $this->assertDatabaseMissing('users', ['email' => $userAttributes['email']]);
    }

    public function testRegistrationFailsWhenSiteverifyUnreachable(): void
    {
        $this->turnstileConfig();
        Http::fake([
            'https://challenges.cloudflare.com/turnstile/v0/siteverify' => function () {
                throw new \Illuminate\Http\Client\ConnectionException('unreachable');
            },
        ]);
        $userAttributes = $this->userAttributes();
        $userAttributes['cf-turnstile-response'] = 'XXXX.DUMMY.TOKEN.XXXX';

        $response = $this->post('/user/register/', $userAttributes);

        $response->assertStatus(302);
        $response->assertSessionHasErrors(['cf-turnstile-response']);
        $this->assertDatabaseMissing('users', ['email' => $userAttributes['email']]);
    }

    public function testRegistrationSucceedsWhenVerificationSucceeds(): void
    {
        $this->turnstileConfig();
        Http::fake([
            'https://challenges.cloudflare.com/turnstile/v0/siteverify' => Http::response(['success' => true]),
        ]);
        $userAttributes = $this->userAttributes();
        $userAttributes['cf-turnstile-response'] = 'XXXX.DUMMY.TOKEN.XXXX';

        $response = $this->post('/user/register/', $userAttributes);

        $response->assertStatus(302);
        $response->assertRedirect('dashboard');
        $this->assertDatabaseHas('users', ['email' => $userAttributes['email']]);

        Http::assertSent(function ($request) {
            return $request->url() === 'https://challenges.cloudflare.com/turnstile/v0/siteverify'
                && $request['secret'] === self::SECRET
                && $request['response'] === 'XXXX.DUMMY.TOKEN.XXXX';
        });
    }
}
