<?php

namespace Tests\Feature\Fixometer;

use App\Category;
use App\Device;
use App\Party;
use App\Role;
use Carbon\Carbon;
use Illuminate\Support\Facades\Cache;
use Tests\TestCase;

class HeadlineStatsTest extends TestCase
{
    public function testCountsEventsHeld(): void
    {
        Cache::flush();
        $this->loginAsTestUser(Role::ADMINISTRATOR);

        $idgroups = $this->createGroup('Stats Group');

        // Two past events count; a future one and a deleted one don't.
        foreach (['-2 months', '-1 month'] as $when) {
            Party::factory()->moderated()->create([
                'group' => $idgroups,
                'event_start_utc' => Carbon::parse($when)->toIso8601String(),
                'event_end_utc' => Carbon::parse($when)->addHours(2)->toIso8601String(),
            ]);
        }

        Party::factory()->moderated()->create([
            'group' => $idgroups,
            'event_start_utc' => Carbon::parse('+1 month')->toIso8601String(),
            'event_end_utc' => Carbon::parse('+1 month')->addHours(2)->toIso8601String(),
        ]);

        Party::factory()->moderated()->create([
            'group' => $idgroups,
            'event_start_utc' => Carbon::parse('-3 months')->toIso8601String(),
            'event_end_utc' => Carbon::parse('-3 months')->addHours(2)->toIso8601String(),
        ])->delete();

        // Cancelled events weren't held.
        Party::factory()->moderated()->create([
            'group' => $idgroups,
            'event_start_utc' => Carbon::parse('-4 months')->toIso8601String(),
            'event_end_utc' => Carbon::parse('-4 months')->addHours(2)->toIso8601String(),
            'cancelled' => true,
        ]);

        // Only approved groups count.
        $unapproved = $this->createGroup('Unapproved Group', 'https://therestartproject.org', 'London', 'Some text.', true, false);
        Party::factory()->moderated()->create([
            'group' => $unapproved,
            'event_start_utc' => Carbon::parse('-2 months')->toIso8601String(),
            'event_end_utc' => Carbon::parse('-2 months')->addHours(2)->toIso8601String(),
        ]);

        $json = $this->get('/api/homepage_data')->assertSuccessful()->json();
        $this->assertEquals(2, $json['events']);
    }

    public function testCountsAllItemsSeen(): void
    {
        Cache::flush();
        $json = $this->get('/api/homepage_data')->assertSuccessful()->json();

        $this->assertEquals($json['total_powered'] + $json['total_unpowered'], $json['total_items']);
    }

    public function testCountsItemsFixed(): void
    {
        Cache::flush();

        $powered = Category::factory()->create(['name' => 'Powered', 'revision' => 1, 'powered' => 1]);
        $unpowered = Category::factory()->create(['name' => 'Unpowered', 'revision' => 1, 'powered' => 0]);

        $past = Party::factory()->moderated()->create([
            'event_start_utc' => Carbon::parse('-1 month')->toIso8601String(),
            'event_end_utc' => Carbon::parse('-1 month')->addHours(2)->toIso8601String(),
        ]);
        $upcoming = Party::factory()->moderated()->create([
            'event_start_utc' => Carbon::parse('+1 week')->toIso8601String(),
            'event_end_utc' => Carbon::parse('+1 week')->addHours(2)->toIso8601String(),
        ]);

        // Two powered and one unpowered item fixed...
        foreach ([$powered, $powered, $unpowered] as $category) {
            Device::factory()->create([
                'event' => $past->idevents,
                'category' => $category->idcategories,
                'category_creation' => $category->idcategories,
                'repair_status' => Device::REPAIR_STATUS_FIXED,
            ]);
        }

        // ...plus a fixed item at an event that hasn't started yet, which still counts...
        Device::factory()->create([
            'event' => $upcoming->idevents,
            'category' => $powered->idcategories,
            'category_creation' => $powered->idcategories,
            'repair_status' => Device::REPAIR_STATUS_FIXED,
        ]);

        // ...while items that aren't fixed don't.
        foreach ([Device::REPAIR_STATUS_REPAIRABLE, Device::REPAIR_STATUS_ENDOFLIFE] as $status) {
            Device::factory()->create([
                'event' => $past->idevents,
                'category' => $powered->idcategories,
                'category_creation' => $powered->idcategories,
                'repair_status' => $status,
            ]);
        }

        $json = $this->get('/api/homepage_data')->assertSuccessful()->json();

        $this->assertEquals(3, $json['fixed_powered']);
        $this->assertEquals(1, $json['fixed_unpowered']);
        $this->assertEquals($json['fixed_powered'] + $json['fixed_unpowered'], $json['items_fixed']);
        $this->assertEquals(4, $json['items_fixed']);
    }
}
