<?php

namespace App\Providers;

use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Support\ServiceProvider;

class ScheduleServiceProvider extends ServiceProvider
{
    public function boot(): void
    {
        $this->app->booted(function () {
            $schedule = $this->app->make(Schedule::class);

            // Hourly rather than every five minutes: it reads every user.  Skipped until the wiki database is
            // configured.
            $schedule->command('language:sync')->hourly()->withoutOverlapping()
                ->when(fn () => (bool) config('restarters.wiki.db.host'));

            // discourse:syncgroups is not scheduled.  After a rename that needed a uniqueness suffix it reconciles a
            // Talk group against another group's member list, it removes anyone added on Talk by hand, and one
            // failure stops the run for every group after it.  It can still be run by hand.
        });
    }

    public function register(): void
    {
    }
}
