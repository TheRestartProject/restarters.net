<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // The app makes these up on the phone so that a create or a photo attach that is sent
        // twice (the reply was lost, the app was closed) is recognised and answered, not repeated.
        Schema::table('devices', function (Blueprint $table) {
            $table->char('client_uuid', 36)->nullable()->unique();
        });

        Schema::table('images', function (Blueprint $table) {
            $table->char('client_uuid', 36)->nullable()->unique();
        });
    }

    public function down(): void
    {
        Schema::table('images', function (Blueprint $table) {
            $table->dropUnique(['client_uuid']);
            $table->dropColumn('client_uuid');
        });

        Schema::table('devices', function (Blueprint $table) {
            $table->dropUnique(['client_uuid']);
            $table->dropColumn('client_uuid');
        });
    }
};
