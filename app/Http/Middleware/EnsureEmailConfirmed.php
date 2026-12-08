<?php

namespace App\Http\Middleware;

use Closure;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Auth;
use Symfony\Component\HttpFoundation\Response;

/**
 * Refuses an action to an account whose email address is not yet confirmed: creating groups and
 * events, changing repair records, uploading or deleting photos, and sending invites. Signing in,
 * following groups and signing up for events stay open.
 *
 * The routes it guards authenticate inside their controllers (session, Sanctum token or
 * api_token), so it resolves the user the same way and leaves unauthenticated requests for the
 * controller to refuse. The client recognises `reason` and tells the person to confirm.
 */
class EnsureEmailConfirmed
{
    public function handle(Request $request, Closure $next): Response
    {
        $user = Auth::user() ?? auth('sanctum')->user() ?? auth('api')->user();

        if ($user && ! $user->hasVerifiedEmail()) {
            return response()->json([
                'message' => __('auth.email_unconfirmed'),
                'reason' => 'email_unconfirmed',
            ], 403);
        }

        return $next($request);
    }
}
