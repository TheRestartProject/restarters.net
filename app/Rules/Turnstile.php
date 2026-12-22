<?php

namespace App\Rules;

use Illuminate\Contracts\Validation\ImplicitRule;
use Illuminate\Support\Facades\Http;

/**
 * Cloudflare Turnstile verification (old-style implicit rule, so that it also
 * runs when the token field is absent). The check is skipped entirely when no
 * secret is configured (e.g. local dev, tests) so that nothing breaks when
 * Turnstile is not enabled for the environment.
 */
class Turnstile implements ImplicitRule
{
    /**
     * Determine if the validation rule passes.
     */
    public function passes($attribute, $value): bool
    {
        $secret = config('services.turnstile.secret');

        if (empty($secret)) {
            return true;
        }

        if (empty($value)) {
            return false;
        }

        try {
            $response = Http::asForm()
                ->timeout(5)
                ->post('https://challenges.cloudflare.com/turnstile/v0/siteverify', [
                    'secret' => $secret,
                    'response' => $value,
                    'remoteip' => request()->ip(),
                ]);
        } catch (\Throwable $e) {
            // Fail closed: treat an unreachable Cloudflare as failed verification.
            report($e);

            return false;
        }

        return (bool) $response->json('success');
    }

    /**
     * Get the validation error message.
     */
    public function message(): string
    {
        return __('registration.turnstile_validation');
    }
}
