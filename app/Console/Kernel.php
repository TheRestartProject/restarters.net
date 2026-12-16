<?php

namespace App\Console;

use App\Helpers\Fixometer;
use App\Mail\NotifyAdminNoDevices;
use App\Notifications\NotifyAdminNoDevices as Mail;
use App\Party;
use App\User;
use Carbon\Carbon;
use Illuminate\Console\Scheduling\Schedule;
use Illuminate\Foundation\Console\Kernel as ConsoleKernel;
use Notification;

class Kernel extends ConsoleKernel
{
    /**
     * Define the application's command schedule.
     */
    protected function schedule(Schedule $schedule): void
    {
        $schedule->call(function () {
            $parties = Party::doesnthave('devices')
            ->where('event_start_utc', '>=', date('Y-m-d', strtotime(Carbon::now()->subDays(env('NO_DATA_ENTERED', 5)))))
              ->where('event_end_utc', '<', date('Y-m-d', strtotime(Carbon::now())))
                ->get();

            foreach ($parties as $party) {
                $all_admins = Fixometer::usersWhoHavePreference('admin-no-devices');
                Notification::send($all_admins, new Mail([
                'event_venue' => $party->venue,
                'event_url' => url('/party/edit/'.$party->idevents),
                ]));
            }
        })->cron('0 0 */3 * *');

        // Not scheduled, but can be run by hand:
        // - sync:discourseusernames fetches every Talk user one request at a time (hours against Talk's shared
        //   API rate limit) to copy usernames back.
        // - wordpress:event:create_failed publishes events to WordPress without checking they are approved.

        $schedule->command('groups:country')->hourly();

        $schedule->command('event:timezones')->hourly();

        // Rebuilds at most daily; hourly so that a new machine gets the file soon after it starts.
        $schedule->command('export:repair-data')->hourly()->withoutOverlapping();
    }

    /**
     * Register the commands for the application.
     */
    protected function commands(): void
    {
        $this->load(__DIR__.'/Commands');

        require base_path('routes/console.php');
    }
}
