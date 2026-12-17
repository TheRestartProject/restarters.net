<?php

namespace Tests\Feature\Fixometer;

use App\Device;
use App\Group;
use App\Party;
use Illuminate\Support\Facades\Artisan;
use Tests\TestCase;

class RepairDataFileTest extends TestCase
{
    private string $file;

    protected function setUp(): void
    {
        parent::setUp();

        $this->clearExports();
        $this->file = public_path('exports/fixometer-items-' . date('Y-m-d') . '.csv');
    }

    protected function tearDown(): void
    {
        $this->clearExports();
        parent::tearDown();
    }

    private function clearExports(): void
    {
        foreach (glob(public_path('exports/fixometer-items-*.csv')) ?: [] as $file) {
            @unlink($file);
        }
    }

    private function addDevice(bool $approved = true, string $itemType = 'Kettle'): void
    {
        $group = Group::factory()->create(['approved' => $approved]);
        $event = Party::factory()->create(['group' => $group->idgroups, 'approved' => $approved]);

        Device::factory()->fixed()->create([
            'category' => 11,
            'category_creation' => 11,
            'event' => $event->idevents,
            'item_type' => $itemType,
        ]);
    }

    private function build(): string
    {
        Artisan::call('export:repair-data');

        return Artisan::output();
    }

    private function ageFile(): void
    {
        touch($this->file, time() - 2 * 86400);
        clearstatcache();
    }

    public function testBuildsTheFileWithWhatAnyoneCanSee(): void
    {
        $this->addDevice(true, 'Visible kettle');
        $this->addDevice(false, 'Hidden toaster');

        $this->build();

        $csv = file_get_contents($this->file);
        $this->assertStringContainsString('Visible kettle', $csv);
        $this->assertStringNotContainsString('Hidden toaster', $csv);
    }

    public function testRebuildsOnlyOnceADay(): void
    {
        $this->addDevice(true, 'First kettle');
        $this->build();

        $this->addDevice(true, 'Second kettle');
        $this->build();

        $this->assertStringNotContainsString('Second kettle', file_get_contents($this->file));
    }

    public function testRebuildsADayLaterWhenThereAreNewRepairs(): void
    {
        $this->addDevice(true, 'First kettle');
        $this->build();
        $this->ageFile();

        $this->addDevice(true, 'Second kettle');
        $this->build();

        $this->assertStringContainsString('Second kettle', file_get_contents($this->file));
    }

    public function testDoesNotRebuildWhenNothingHasChanged(): void
    {
        $this->addDevice(true, 'First kettle');
        $this->build();
        $this->ageFile();
        $before = filemtime($this->file);

        $this->assertStringContainsString('unchanged', $this->build());

        clearstatcache();
        $this->assertGreaterThan($before, filemtime($this->file), 'Should be marked as checked so it is not rechecked every hour');
    }

    public function testFixometerDownloadsTheBuiltFile(): void
    {
        $this->addDevice();
        $this->build();

        $this->loginAsTestUser();
        $this->get('/fixometer')->assertSee('/exports/fixometer-items-' . date('Y-m-d') . '.csv', false);
    }

    public function testRebuildReplacesOlderDatedFiles(): void
    {
        $this->addDevice();
        $stale = public_path('exports/fixometer-items-2020-01-01.csv');
        file_put_contents($stale, 'stale');

        $this->build();

        $this->assertFileExists($this->file);
        $this->assertFileDoesNotExist($stale);
    }

    public function testFixometerFallsBackToALiveExportBeforeTheFileIsBuilt(): void
    {
        $this->loginAsTestUser();
        $this->get('/fixometer')
            ->assertDontSee('/exports/fixometer-items-', false)
            ->assertSee('/export/devices', false);
    }
}
