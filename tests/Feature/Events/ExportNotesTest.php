<?php

namespace Tests\Feature\Events;

use App\Device;
use App\Group;
use App\Party;
use App\User;
use Illuminate\Support\Facades\Artisan;
use Tests\TestCase;

class ExportNotesTest extends TestCase
{
    private function addDeviceWithNotes(Group $group, string $notes, bool $approved = true): Device
    {
        $event = Party::factory()->create([
            'group' => $group->idgroups,
            'approved' => $approved,
        ]);

        return Device::factory()->fixed()->create([
            'category' => 11,
            'category_creation' => 11,
            'event' => $event->idevents,
            'notes' => $notes,
        ]);
    }

    private function csvRows(string $url): array
    {
        $response = $this->get($url);
        $response->assertSuccessful();
        $filename = $response->baseResponse->getFile()->getPathname();

        $lines = file($filename);

        return [array_map('str_getcsv', $lines), count(str_getcsv(array_shift($lines)))];
    }

    public function testGroupExportForHostOfGroupIncludesNotes(): void
    {
        $user = User::factory()->host()->create();
        $this->actingAs($user);

        $group = Group::factory()->create(['approved' => true]);
        $group->addVolunteer($user);
        $group->makeMemberAHost($user);
        $this->addDeviceWithNotes($group, 'Likely capacitor issue');

        [$rows, $columns] = $this->csvRows('/export/devices/group/'.$group->idgroups);

        $this->assertEquals(14, $columns);
        $this->assertEquals('Notes', $rows[0][7]);
        $this->assertEquals('Likely capacitor issue', $rows[1][7]);
    }

    public function testEventExportForHostOfEventGroupIncludesNotes(): void
    {
        $user = User::factory()->host()->create();
        $this->actingAs($user);

        $group = Group::factory()->create(['approved' => true]);
        $group->addVolunteer($user);
        $group->makeMemberAHost($user);
        $event = Party::factory()->create(['group' => $group->idgroups, 'approved' => true]);
        Device::factory()->fixed()->create([
            'category' => 11,
            'category_creation' => 11,
            'event' => $event->idevents,
            'notes' => 'Tested before repair',
        ]);

        [$rows, $columns] = $this->csvRows('/export/devices/event/'.$event->idevents);

        $this->assertEquals(14, $columns);
        $this->assertEquals('Tested before repair', $rows[1][7]);
    }

    public function testGroupExportForNonHostRestarterIsForbidden(): void
    {
        $user = User::factory()->restarter()->create();
        $this->actingAs($user);

        $group = Group::factory()->create(['approved' => true]);
        $this->addDeviceWithNotes($group, 'Likely capacitor issue');

        $this->withExceptionHandling();
        $this->get('/export/devices/group/'.$group->idgroups)->assertStatus(403);
    }

    public function testGroupExportForGuestRedirectsToLogin(): void
    {
        $group = Group::factory()->create(['approved' => true]);
        $this->addDeviceWithNotes($group, 'Likely capacitor issue');

        $this->withExceptionHandling();
        $this->get('/export/devices/group/'.$group->idgroups)->assertRedirect();
    }

    public function testFullFixometerExportExcludesNotesEvenForHosts(): void
    {
        $user = User::factory()->host()->create();
        $this->actingAs($user);

        $group = Group::factory()->create(['approved' => true]);
        $group->addVolunteer($user);
        $group->makeMemberAHost($user);
        $this->addDeviceWithNotes($group, 'Likely capacitor issue');

        [$rows, $columns] = $this->csvRows('/export/devices');

        $this->assertEquals(13, $columns);
        $this->assertFalse(collect($rows)->flatten()->contains('Likely capacitor issue'));
    }

    public function testPublicRepairDataFileExcludesNotes(): void
    {
        $group = Group::factory()->create(['approved' => true]);
        $this->addDeviceWithNotes($group, 'Likely capacitor issue');

        Artisan::call('export:repair-data');

        $csv = file_get_contents(\App\Console\Commands\ExportRepairData::latestPath());
        $this->assertStringNotContainsString('Likely capacitor issue', $csv);
        $this->assertStringNotContainsString('Notes', $csv);
    }
}
