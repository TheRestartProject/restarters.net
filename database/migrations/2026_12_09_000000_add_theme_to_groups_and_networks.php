<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    public function up(): void
    {
        // The few colours (and for a network, the look and logo choice) a group or network sets for its own
        // pages.  NULL means nothing is set.
        Schema::table('groups', function (Blueprint $table) {
            $table->json('theme')->nullable();
        });

        Schema::table('networks', function (Blueprint $table) {
            $table->json('theme')->nullable();
        });
    }

    public function down(): void
    {
        Schema::table('groups', function (Blueprint $table) {
            $table->dropColumn('theme');
        });

        Schema::table('networks', function (Blueprint $table) {
            $table->dropColumn('theme');
        });
    }
};
