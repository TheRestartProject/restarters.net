<?php

namespace Tests\Feature\Events;

use App\Device;
use App\Group;
use App\Party;
use App\User;
use Tests\TestCase;

/**
 * The full repair-data download is public, so the volunteer free-text fields get scrubbed.
 */
class DevicesExportScrubbingTest extends TestCase
{
    private function addDevice(array $fields): void
    {
        $group = Group::factory()->create(['approved' => true]);
        $event = Party::factory()->create([
            'group' => $group->idgroups,
            'approved' => true,
            'event_start_utc' => '2024-01-01T10:00:00+00:00',
            'event_end_utc' => '2024-01-01T12:00:00+00:00',
        ]);

        Device::factory()->fixed()->create($fields + [
            'event' => $event->idevents,
        ]);
    }

    private function rows(string $url): array
    {
        $response = $this->get($url);
        $response->assertSuccessful();

        $filename = $response->baseResponse->getFile()->getPathname();
        $lines = file($filename);

        return array_map('str_getcsv', $lines);
    }

    public function testFreeTextFieldsAreScrubbedInFullExport(): void
    {
        $this->addDevice([
            // Column 0.
            'item_type' => 'Kettle SN 1234567890',
            // Column 2.
            'brand' => 'Owned by jane.doe@example.com',
            // Column 3: model is NOT scrubbed, so digits here must survive.
            'model' => 'MW-1234',
            // Column 4.
            'problem' => 'Contact 020 7946 0958 or bob@example.com. <p>Won\'t boil</p> Serial 98765432',
        ]);

        $rows = $this->rows('/export/devices');

        $this->assertCount(2, $rows);
        $this->assertCount(13, $rows[0]);

        $this->assertEquals('Kettle SN [number removed]', $rows[1][0]);
        $this->assertEquals('Owned by [email removed]', $rows[1][2]);
        $this->assertEquals('MW-1234', $rows[1][3]);
        $this->assertEquals(
            'Contact [phone removed] or [email removed]. Won\'t boil Serial [number removed]',
            $rows[1][4]
        );
    }

    public function testGroupScopedExportIsScrubbedToo(): void
    {
        // Group exports are host-only since the notes column landed, so the
        // scrubbing has to be visible to an authorised host, not a guest.
        $user = User::factory()->host()->create();
        $this->actingAs($user);

        $group = Group::factory()->create(['approved' => true]);
        $group->addVolunteer($user);
        $group->makeMemberAHost($user);

        $event = Party::factory()->create([
            'group' => $group->idgroups,
            'approved' => true,
            'event_start_utc' => '2024-01-01T10:00:00+00:00',
            'event_end_utc' => '2024-01-01T12:00:00+00:00',
        ]);

        Device::factory()->fixed()->create([
            'event' => $event->idevents,
            'item_type' => 'Toaster',
            'brand' => 'call 07700 900123',
            'problem' => 'Lever stuck, owner emailed owner@kettle.org',
        ]);

        $rows = $this->rows("/export/devices/group/{$group->idgroups}");

        $this->assertCount(2, $rows);
        $this->assertEquals('call [phone removed]', $rows[1][2]);
        $this->assertEquals('Lever stuck, owner emailed [email removed]', $rows[1][4]);
    }
}
