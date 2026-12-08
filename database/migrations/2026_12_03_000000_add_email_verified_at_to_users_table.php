<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // When the account's email address was confirmed. Null means not yet confirmed, and
        // EnsureEmailConfirmed then refuses the actions that create or change shared data.
        Schema::table('users', function (Blueprint $table) {
            $table->timestamp('email_verified_at')->nullable();
        });

        // Every account that exists today counts as confirmed: only accounts registered from
        // now on have to confirm their address. NOW() rather than created_at, because old rows
        // can hold a zero created_at, which strict mode (NO_ZERO_DATE) refuses to copy.
        DB::table('users')->update(['email_verified_at' => DB::raw('NOW()')]);
    }

    public function down(): void
    {
        Schema::table('users', function (Blueprint $table) {
            $table->dropColumn('email_verified_at');
        });
    }
};
