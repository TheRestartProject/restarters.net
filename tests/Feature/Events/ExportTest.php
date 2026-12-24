<?php

namespace Tests\Feature;

use App\Category;
use App\Device;
use App\Group;
use App\Helpers\RepairNetworkService;
use App\Network;
use App\Party;
use App\Role;
use App\User;
use App\UserGroups;
use DB;
use Tests\TestCase;

class ExportTest extends TestCase
{
    /**
     * @dataProvider roleProvider
     * @story:ExportController::groupEvents
     * @story:ExportController::networkEvents
     * @story:ExportController::devices
     * @story:ExportController::devicesEvent
     * @story:ExportController::devicesGroup
     */
    public function testExport($role): void
    {
        $network = Network::factory()->create();

        $admin = User::factory()->administrator()->create();

        switch ($role) {
            case 'Administrator': $user = User::factory()->administrator()->create(); break;
            case 'NetworkCoordinator': $user = User::factory()->networkCoordinator()->create(); break;
            case 'Host': $user = User::factory()->host()->create(); break;
        }

        if ($role == 'NetworkCoordinator') {
            $network->addCoordinator($user);
        }

        $this->actingAs($admin);

        // Create three groups, two approved and one not.
        $group1 = Group::factory()->create([
            'name' => 'test1'
                                                ]);
        $this->networkService = new RepairNetworkService();
        $this->networkService->addGroupToNetwork($admin, $group1, $network);

        if ($role == 'Host') {
            $group1->addVolunteer($user);
            $group1->makeMemberAHost($user);
        }

        $group1->approved = true;
        $group1->save();

        $group2 = Group::factory()->create([
                                                    'name' => 'test2'
                                                ]);
        $this->networkService->addGroupToNetwork($admin, $group2, $network);
        if ($role == 'Host') {
            $group2->addVolunteer($user);
            $group2->makeMemberAHost($user);
        }

        $group2->approved = true;
        $group2->save();

        $group3 = Group::factory()->create([
                                                    'name' => 'test3'
                                                ]);
        $this->networkService->addGroupToNetwork($admin, $group3, $network);
        $group3->approved = false;
        $group3->save();

        $this->artisan("queue:work --stop-when-empty");

        $this->actingAs($user);

        // Some of the requests below are expected to be forbidden for some roles, and we want the
        // HTTP status rather than an exception.
        $this->withExceptionHandling();

        // Create an event on each and approve it.
        $idevents1 = $this->createEvent($group1->idgroups, '2000-01-02');
        self::assertNotNull($idevents1);
        $event1 = Party::find($idevents1);
        $event1->approved = true;
        $event1->save();

        $idevents2 = $this->createEvent($group2->idgroups, '2000-01-01');
        self::assertNotNull($idevents2);
        $event2 = Party::find($idevents2);
        $event2->approved = true;
        $event2->save();

        // group3 is deliberately left unapproved and unrelated to $user - the point of the
        // test is that its data stays out of $user's export - so create its event as the
        // admin rather than as $user, who has no authority over that group.
        $this->actingAs($admin);
        $idevents3 = $this->createEvent($group3->idgroups, '2000-01-01');
        $this->actingAs($user);
        $event3 = Party::find($idevents3);
        $event3->approved = true;
        $event3->save();

        // Add a device for the events.
        $device = Device::factory()->fixed()->create([
                                                                      'category' => 111,
                                                                      'category_creation' => 111,
                                                                      'event' => $idevents1,
                                                                  ]);
        $device = Device::factory()->fixed()->create([
                                                                      'category' => 222,
                                                                      'category_creation' => 222,
                                                                      'event' => $idevents2,
                                                                  ]);
        $device = Device::factory()->fixed()->create([
                                                                      'category' => 111,
                                                                      'category_creation' => 111,
                                                                      'event' => $idevents3,
                                                                  ]);

        // Export parties.
        $response = $this->get("/export/groups/{$group1->idgroups}/events");
        $response->assertSuccessful();
        $filename = $response->baseResponse->getFile()->getPathname();
        $fh = fopen($filename, 'r');
        fgetcsv($fh);
        $row2 = fgetcsv($fh);
        self::assertEquals($event1->getEventName(), $row2[1]);
        self::assertEquals($group1->name, $row2[10]);

        $response = $this->get("/export/groups/{$group2->idgroups}/events");
        $response->assertSuccessful();
        $filename = $response->baseResponse->getFile()->getPathname();
        $fh = fopen($filename, 'r');
        fgetcsv($fh);
        $row2 = fgetcsv($fh);
        self::assertEquals($event2->getEventName(), $row2[1]);
        self::assertEquals($group2->name, $row2[10]);

        // Hosts can export their own groups' event summaries; only network coordinators and
        // admins can export a network's summary.
        if ($role == 'Host') {
            $this->get("/export/networks/{$network->id}/events")->assertStatus(403);
        } else {
            $response = $this->get("/export/networks/{$network->id}/events");
            $response->assertSuccessful();
            $filename = $response->baseResponse->getFile()->getPathname();
            $fh = fopen($filename, 'r');
            fgetcsv($fh);
            $row2 = fgetcsv($fh);
            self::assertEquals($event1->getEventName(), $row2[1]);
            self::assertEquals($group1->name, $row2[10]);
            $row2 = fgetcsv($fh);
            self::assertEquals($event2->getEventName(), $row2[1]);
            self::assertEquals($group2->name, $row2[10]);
            // The unapproved group3's event must not be in the network export.
            self::assertFalse(fgetcsv($fh));
        }

        // Export devices.
        $response = $this->get("/export/devices");
        $header = $response->headers->get('content-disposition');
        $filename = $response->baseResponse->getFile()->getPathname();

        $fh = fopen($filename, 'r');
        fgetcsv($fh);
        $row2 = fgetcsv($fh);
        self::assertEquals(e($event1->getEventName()), e($row2[7]));
        self::assertEquals('Unpowered', e($row2[12]));
        $row3 = fgetcsv($fh);
        self::assertEquals(e($event2->getEventName()), e($row3[7]));
        self::assertEquals('Powered', e($row3[12]));
        $row4 = fgetcsv($fh);

        if ($role == 'Host') {
            self::assertFalse($row4);
        } else {
            self::assertEquals(e($event3->getEventName()), e($row4[7]));
        }

        // Export devices for a particular event.  These exports include the notes column for
        // authorised users, so the event name is at index 8 rather than 7.
        $response = $this->get("/export/devices/event/$idevents1");
        $header = $response->headers->get('content-disposition');
        $filename = $response->baseResponse->getFile()->getPathname();
        $fh = fopen($filename, 'r');
        fgetcsv($fh);
        $row2 = fgetcsv($fh);
        self::assertEquals(e($event1->getEventName()), e($row2[8]));
        $row3 = fgetcsv($fh);

        $response = $this->get("/export/devices/event/$idevents2");
        $header = $response->headers->get('content-disposition');
        $filename = $response->baseResponse->getFile()->getPathname();
        $fh = fopen($filename, 'r');
        fgetcsv($fh);
        $row2 = fgetcsv($fh);
        self::assertEquals(e($event2->getEventName()), e($row2[8]));

        // Hosts can only export the events of groups they host.
        if ($role == 'Host') {
            $this->get("/export/devices/event/$idevents3")->assertStatus(403);
        } else {
            $response = $this->get("/export/devices/event/$idevents3");
            $header = $response->headers->get('content-disposition');
            $filename = $response->baseResponse->getFile()->getPathname();
            $fh = fopen($filename, 'r');
            fgetcsv($fh);
            $row2 = fgetcsv($fh);
            self::assertEquals(e($event3->getEventName()), e($row2[8]));
        }

        // Export devices for a particular group.
        $response = $this->get("/export/devices/group/{$group1->idgroups}");
        $header = $response->headers->get('content-disposition');
        $filename = $response->baseResponse->getFile()->getPathname();
        $fh = fopen($filename, 'r');
        fgetcsv($fh);
        $row2 = fgetcsv($fh);
        self::assertEquals(e($event1->getEventName()), e($row2[8]));

        $response = $this->get("/export/devices/group/{$group2->idgroups}");
        $header = $response->headers->get('content-disposition');
        $filename = $response->baseResponse->getFile()->getPathname();
        $fh = fopen($filename, 'r');
        fgetcsv($fh);
        $row2 = fgetcsv($fh);
        self::assertEquals(e($event2->getEventName()), e($row2[8]));

        // Hosts can only export the device data of groups they host.
        if ($role == 'Host') {
            $this->get("/export/devices/group/{$group3->idgroups}")->assertStatus(403);
        } else {
            $response = $this->get("/export/devices/group/{$group3->idgroups}");
            $header = $response->headers->get('content-disposition');
            $filename = $response->baseResponse->getFile()->getPathname();
            $fh = fopen($filename, 'r');
            fgetcsv($fh);
            $row2 = fgetcsv($fh);
            self::assertEquals(e($event3->getEventName()), e($row2[8]));
        }
    }

    /**
     * @story:ExportController::devicesGroup
     * @story:ExportController::devicesEvent
     */
    public function testSlashesExport()
    {
        $admin = User::factory()->administrator()->create();
        $this->actingAs($admin);

        // Create a group with forward slash in the name
        $group = Group::factory()->create([
            'name' => 'Test/Group/Name',
            'approved' => true
        ]);

        // Create an event for this group with a slash in the title
        $event_start = \Carbon\Carbon::createFromTimestamp(strtotime('2000-01-02'))->setTimezone('UTC');
        $event_end = \Carbon\Carbon::createFromTimestamp(strtotime('2000-01-02'))->setTimezone('UTC')->addHour(2);

        $this->lastResponse = $this->post('/api/v2/events?api_token=' . $admin->api_token, [
            'groupid' => $group->idgroups,
            'start' => $event_start->toIso8601String(),
            'end' => $event_end->toIso8601String(),
            'title' => 'Test/Event/Title',
            'location' => 'London',
            'description' => 'Test Description',
            'timezone' => 'UTC'
        ]);
        $this->assertTrue($this->lastResponse->isSuccessful());
        $json = json_decode($this->lastResponse->getContent(), true);
        $idevents = $json['id'];

        $event = Party::find($idevents);
        $event->approved = true;
        $event->save();

        // Add a device for the event
        Device::factory()->fixed()->create([
            'category' => 111,
            'category_creation' => 111,
            'event' => $idevents,
        ]);

        // Export devices for this group - should not fail
        $response = $this->get("/export/devices/group/{$group->idgroups}");
        $response->assertSuccessful();

        // Check that the filename was created correctly - slugified, leading with the group name.
        $header = $response->headers->get('content-disposition');
        $this->assertMatchesRegularExpression(
            '/^attachment; filename="?testgroupname-items-\d{4}-\d{2}-\d{2}\.csv"?$/',
            $header
        );

        // Verify the file can be read
        $filename = $response->baseResponse->getFile()->getPathname();
        $this->assertFileExists($filename);
        $fh = fopen($filename, 'r');
        $this->assertNotFalse($fh);
        fgetcsv($fh); // Skip header
        $row = fgetcsv($fh);
        $this->assertEquals($group->name, $row[9]); // Group name column (after the notes column)
        fclose($fh);

        // Export devices for this specific event - should not fail
        $response = $this->get("/export/devices/event/{$idevents}");
        $response->assertSuccessful();

        // Check that the event export also works with slashes in title.  The API stores the event
        // title as the venue, so the download name leads with it, then the event's own date.
        $header = $response->headers->get('content-disposition');
        $this->assertMatchesRegularExpression(
            '/^attachment; filename="?testeventtitle-2000-01-02-items\.csv"?$/',
            $header
        );

        // Verify the event export file can be read and contains event data
        $filename = $response->baseResponse->getFile()->getPathname();
        $this->assertFileExists($filename);
        $fh = fopen($filename, 'r');
        $this->assertNotFalse($fh);
        fgetcsv($fh); // Skip header
        $row = fgetcsv($fh);
        $this->assertEquals(e($event->getEventName()), e($row[8])); // Event name column (after the notes column)
        fclose($fh);

        // The group's event summary export is named after the group, with the export date.
        $response = $this->get("/export/groups/{$group->idgroups}/events");
        $response->assertSuccessful();
        $this->assertMatchesRegularExpression(
            '/^attachment; filename="?testgroupname-events-\d{4}-\d{2}-\d{2}\.csv"?$/',
            $response->headers->get('content-disposition')
        );
    }

    /**
     * Test that emdash in group name doesn't break CSV export.
     *
     * The fix was to change //TRANSLIT to //TRANSLIT//IGNORE, which skips
     * characters that cannot be transliterated instead of throwing an error.
     */
    public function testEmdashInGroupNameExport()
    {
        $admin = User::factory()->administrator()->create();
        $this->actingAs($admin);

        $network = Network::factory()->create();

        $group = Group::factory()->create([
            'name' => 'Repair Café — Schöneberg',
            'approved' => true
        ]);

        $this->networkService = new RepairNetworkService();
        $this->networkService->addGroupToNetwork($admin, $group, $network);

        $event_start = \Carbon\Carbon::createFromTimestamp(strtotime('2000-01-02'))->setTimezone('UTC');
        $event_end = \Carbon\Carbon::createFromTimestamp(strtotime('2000-01-02'))->setTimezone('UTC')->addHour(2);

        $this->lastResponse = $this->post('/api/v2/events?api_token=' . $admin->api_token, [
            'groupid' => $group->idgroups,
            'start' => $event_start->toIso8601String(),
            'end' => $event_end->toIso8601String(),
            'title' => 'Test Event',
            'location' => 'London',
            'description' => 'Test Description',
            'timezone' => 'UTC'
        ]);
        $this->assertTrue($this->lastResponse->isSuccessful());
        $json = json_decode($this->lastResponse->getContent(), true);
        $idevents = $json['id'];

        $event = Party::find($idevents);
        $event->approved = true;
        $event->save();

        $this->artisan("queue:work --stop-when-empty");

        $originalLocale = setlocale(LC_ALL, 0);
        setlocale(LC_ALL, 'POSIX');

        try {
            $response = $this->get("/export/networks/{$network->id}/events");
            $response->assertSuccessful();

            $filename = $response->baseResponse->getFile()->getPathname();
            $this->assertFileExists($filename);
            $fh = fopen($filename, 'r');
            $this->assertNotFalse($fh);

            $header = fgetcsv($fh);
            $this->assertNotFalse($header);

            $row = fgetcsv($fh);
            $this->assertNotFalse($row, 'CSV data row should be readable');
            $this->assertNotEmpty($row[10], 'Group name should not be empty');
            $this->assertTrue(
                mb_check_encoding($row[10], 'ASCII'),
                'Group name should be valid ASCII after export. Got: ' . $row[10]
            );

            fclose($fh);
        } finally {
            setlocale(LC_ALL, $originalLocale);
        }
    }

    public static function roleProvider(): array {
        return [
            [ 'Administrator' ],
            [ 'NetworkCoordinator' ],
            [ 'Host' ],
        ];
    }
}
