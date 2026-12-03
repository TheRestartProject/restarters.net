<?php

namespace App\Services;

use App\User;
use Carbon\Carbon;

/**
 * Builds and checks the link in the "confirm your email address" email.
 *
 * The link carries the user id, a hash of the address, an expiry time and an HMAC of all three
 * keyed on APP_KEY, so it needs no database row. It stops working when it expires or when the
 * address changes, and it cannot be edited to confirm a different account.
 */
class EmailConfirmation
{
    public const LIFETIME_DAYS = 7;

    /**
     * The query parameters of a fresh confirmation link for $user.
     *
     * @return array{id: int, hash: string, expires: int, signature: string}
     */
    public static function paramsFor(User $user): array
    {
        $id = (int) $user->id;
        $hash = self::emailHash($user);
        $expires = Carbon::now()->addDays(self::LIFETIME_DAYS)->getTimestamp();

        return [
            'id' => $id,
            'hash' => $hash,
            'expires' => $expires,
            'signature' => self::sign($id, $hash, $expires),
        ];
    }

    /**
     * The address of the client page that confirms the email address.
     */
    public static function linkFor(User $user): string
    {
        return rtrim(config('restarters.frontend_url'), '/').'/user/confirm-email?'.http_build_query(self::paramsFor($user));
    }

    /**
     * The user a confirmation link belongs to, or null when the link is not valid: a wrong
     * signature, a past expiry time, an unknown user, or an address that has changed since the
     * email was sent.
     */
    public static function userFor($id, $hash, $expires, $signature): ?User
    {
        if (! is_scalar($id) || ! is_scalar($hash) || ! is_scalar($expires) || ! is_scalar($signature)) {
            return null;
        }

        $id = (int) $id;
        $expires = (int) $expires;

        if (! hash_equals(self::sign($id, (string) $hash, $expires), (string) $signature)) {
            return null;
        }

        if ($expires < Carbon::now()->getTimestamp()) {
            return null;
        }

        $user = User::find($id);

        if (! $user || ! hash_equals(self::emailHash($user), (string) $hash)) {
            return null;
        }

        return $user;
    }

    private static function emailHash(User $user): string
    {
        return hash('sha256', strtolower(trim($user->getEmailForVerification())));
    }

    private static function sign(int $id, string $hash, int $expires): string
    {
        return hash_hmac('sha256', "email-confirmation|$id|$hash|$expires", (string) config('app.key'));
    }
}
