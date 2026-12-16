<?php

namespace Tests\Unit;

use Illuminate\Console\Scheduling\Event;
use Illuminate\Console\Scheduling\Schedule;
use Tests\TestCase;

/**
 * Pins what the scheduler runs.  The scheduler never ran on Fly until it moved from cron (which gave it no
 * environment) to supervisord, so these guard against jobs that would misbehave on their first run in months.
 */
class ScheduleTest extends TestCase
{
    private function scheduled(string $command): ?Event
    {
        foreach (app(Schedule::class)->events() as $event) {
            if ($event->command && str_contains($event->command, "artisan' $command")) {
                return $event;
            }
        }

        return null;
    }

    public function testRoutineJobsAreScheduled(): void
    {
        foreach (['groups:country', 'event:timezones', 'export:repair-data'] as $command) {
            $this->assertNotNull($this->scheduled($command), "$command should be scheduled");
        }

        $closures = array_filter(app(Schedule::class)->events(), fn ($e) => ! $e->command);
        $this->assertCount(1, $closures, 'the admin no-devices email should be scheduled');
    }

    public function testJobsThatWouldMisbehaveAreNotScheduled(): void
    {
        // discourse:syncgroups can reconcile a Talk group against the wrong group's members after a rename, and
        // removes anyone added on Talk by hand; sync:discourseusernames fetches every Talk user one request at a
        // time.  wordpress:event:create_failed publishes events without checking they are approved.
        foreach (['discourse:syncgroups', 'sync:discourseusernames', 'wordpress:event:create_failed'] as $command) {
            $this->assertNull($this->scheduled($command), "$command should not be scheduled");
        }
    }

    public function testLanguageSyncRunsHourlyOnlyWhenTheWikiDatabaseIsConfigured(): void
    {
        $event = $this->scheduled('language:sync');
        $this->assertNotNull($event);
        $this->assertEquals('0 * * * *', $event->expression);

        config(['restarters.wiki.db.host' => null]);
        $this->assertFalse($event->filtersPass($this->app));

        config(['restarters.wiki.db.host' => '127.0.0.1']);
        $this->assertTrue($event->filtersPass($this->app));
    }
}
