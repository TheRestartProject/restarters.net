<?php

namespace Tests\Feature;

use App\EventsUsers;
use App\Group;
use App\Network;
use App\Party;
use App\User;
use DB;
use Tests\TestCase;
use Illuminate\Support\Facades\Storage;
use Symfony\Component\HttpKernel\Exception\NotFoundHttpException;

class CalendarTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();

        // Create a network, group, event, user.
        $network = Network::factory()->create();
        $this->network = $network;

        $host = User::factory()->create([
                                                 'latitude' => 50.64,
                                                 'longitude' => 5.58,
                                                 'location' => 'London',
                                                 'calendar_hash' => \Str::random(15)
                                             ]);
        $this->actingAs($host);
        $this->host = $host;

        $group = Group::factory()->create([
                                                   'latitude' => 50.63,
                                                   'longitude' => 5.57,
                                                   'approved' => true,
                                                   'area' => 'London'
                                               ]);
        $network->addGroup($group);
        $group->addVolunteer($host);
        $group->makeMemberAHost($host);
        $group->approved = true;
        $group->save();
        $this->group = $group;

        $group2 = Group::factory()->create([
                                                   'latitude' => 1,
                                                   'longitude' => 2,
                                                   'approved' => true,
                                               ]);
        $this->group2 = $group2;

        $this->start = '2100-01-01T10:15:05+05:00';
        $this->end = '2100-01-0113:45:05+05:00';

        $event = Party::factory()->create([
                                                   'group' => $group->idgroups,
                                                   'latitude' => 50.645,
                                                   'longitude' => 5.575,
                                                   'event_start_utc' => $this->start,
                                                   'event_end_utc' => $this->end,
                                                   'approved' => true,
                                               ]);

        $event->approve();
        $this->event = $event;

        EventsUsers::create([
                                'event' => $event->idevents,
                                'user' => $host->id,
                                'status' => 1,
                                'role' => 4,
                                'full_name' => $host->name,
                            ]);


        $event2 = Party::factory()->create([
            'group' => $group->idgroups,
            'latitude' => 50.645,
            'longitude' => 5.575,
            'event_start_utc' => $this->start,
            'event_end_utc' => $this->end,
        ]);

        $event2->approve();

        EventsUsers::create([
            'event' => $event2->idevents,
            'user' => $host->id,
            'status' => 1,
            'role' => 4,
            'full_name' => $host->name,
        ]);
    }

    /** @story:CalendarEventsController::allEventsByUser */
    public function testByUser(): void {
        // Valid hash.
        $response = $this->get('/calendar/user/' . $this->host->calendar_hash);
        $response->assertStatus(200);
        $this->assertMatchesRegularExpression(
            '/^attachment; filename="[a-z0-9-]+-events\.ics"$/',
            $response->headers->get('Content-Disposition')
        );
        $content = $response->getContent();
        $this->assertStringContainsString('VEVENT', $content);
        // Dates come out in the iCal Ymd\THis format in the event's local timezone.
        $this->assertStringContainsString('21000101', $content);
        $this->assertStringContainsString('CONFIRMED', $content);

        // Invalid hash.
        $this->expectException(\Exception::class);
        $response = $this->get('/calendar/user/' . $this->host->calendar_hash . '1');
    }

    /** @story:CalendarEventsController::allEventsByGroup */
    public function testByGroup(): void {
        // One event.
        $response = $this->get('/calendar/group/' . $this->group->idgroups);
        $response->assertStatus(200);
        $this->assertMatchesRegularExpression(
            '/^attachment; filename="[a-z0-9-]+-events\.ics"$/',
            $response->headers->get('Content-Disposition')
        );
        $content = $response->getContent();
        $this->assertStringContainsString('VEVENT', $content);
        $this->assertStringContainsString('21000101', $content);

        // No events.
        $this->expectException(NotFoundHttpException::class);
        $response = $this->get('/calendar/group/' . $this->group2->idgroups);
    }

    /** @story:CalendarEventsController::allEventsByNetwork */
    public function testByNetwork(): void {
        // One event.
        $response = $this->get('/calendar/network/' . $this->network->id);
        $response->assertStatus(200);
        $this->assertMatchesRegularExpression(
            '/^attachment; filename="[a-z0-9-]+-events\.ics"$/',
            $response->headers->get('Content-Disposition')
        );
        $content = $response->getContent();
        $this->assertStringContainsString('VEVENT', $content);
        $this->assertStringContainsString('21000101', $content);

        // No events.
        $network = Network::factory()->create();
        $this->expectException(NotFoundHttpException::class);
        $response = $this->get('/calendar/network/' . $network->id);
    }

    public function testByNetworkExcludesUnapproved(): void {
        $network = Network::factory()->create();

        // An approved group with only an unapproved event, and an unapproved group with an approved event.
        $group = Group::factory()->create(['approved' => true]);
        $network->addGroup($group);
        Party::factory()->create(['group' => $group->idgroups, 'approved' => false,
            'event_start_utc' => $this->start, 'event_end_utc' => $this->end]);

        $group2 = Group::factory()->create(['approved' => false]);
        $network->addGroup($group2);
        $event = Party::factory()->create(['group' => $group2->idgroups, 'approved' => true,
            'event_start_utc' => $this->start, 'event_end_utc' => $this->end]);
        $event->approve();

        $this->expectException(NotFoundHttpException::class);
        $this->get('/calendar/network/' . $network->id);
    }

    /** @story:CalendarEventsController::allEventsByArea */
    public function testByArea(): void {
        // One event.
        $response = $this->get('/calendar/group-area/London');
        $response->assertStatus(200);
        $this->assertEquals('attachment; filename="london-events.ics"', $response->headers->get('Content-Disposition'));
        $content = $response->getContent();
        $this->assertStringContainsString('VEVENT', $content);
        $this->assertStringContainsString('21000101', $content);

        // No events.
        $this->expectException(NotFoundHttpException::class);
        $response = $this->get('/calendar/group-area/Edinburgh');
    }

    public function testAll(): void {
        // One event.
        $response = $this->get('/calendar/all-events/' . env('CALENDAR_HASH'));
        $response->assertStatus(200);
        $this->assertEquals('attachment; filename="all-events.ics"', $response->headers->get('Content-Disposition'));
        $content = $response->getContent();
        $this->assertStringContainsString('VEVENT', $content);
        $this->assertStringContainsString('21000101', $content);

        $this->expectException(NotFoundHttpException::class);
        $response = $this->get('/calendar/all-events/' . env('CALENDAR_HASH') . '1');
    }

    /** @story:CalendarEventsController::allEventsByUser */
    public function testCancelled(): void {
        $this->event->cancelled = 1;
        $this->event->save();
        $response = $this->get('/calendar/user/' . $this->host->calendar_hash);
        $response->assertStatus(200);
        $this->assertStringContainsString('CANCELLED', $response->getContent());
    }

    /** @story:CalendarEventsController::allEventsByUser */
    public function testEventNotApproved(): void {
        $this->event->approved = false;
        $this->event->save();
        $response = $this->get('/calendar/user/' . $this->host->calendar_hash);
        $response->assertStatus(200);
        $this->assertStringContainsString('TENTATIVE', $response->getContent());
    }

    /** @story:CalendarEventsController::allEventsByUser */
    public function testGroupNotApproved(): void {
        $this->group->approved = false;
        $this->group->save();
        $response = $this->get('/calendar/user/' . $this->host->calendar_hash);
        $response->assertStatus(200);
        $this->assertStringContainsString('TENTATIVE', $response->getContent());
    }

    /** @story:CalendarEventsController::allEventsByUser */
    public function testEventNotVisible(): void {
        $host = User::factory()->create([
                                            'latitude' => 50.64,
                                                 'longitude' => 5.58,
                                                 'location' => 'London',
                                                 'calendar_hash' => \Str::random(15)
                                             ]);
        $this->actingAs($host);
        $response = $this->get('/calendar/user/' . $host->calendar_hash);
        $response->assertStatus(200);
        $this->assertStringNotContainsString('/VEVENT/', $response->getContent());
    }
}