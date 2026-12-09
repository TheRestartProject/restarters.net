<?php

namespace Tests\Feature\Devices;

use App\Device;
use App\DeviceBarrier;
use App\Events\DeviceCreatedOrUpdated;
use App\Helpers\Tus;
use App\Images;
use App\Party;
use App\Notifications\AdminAbnormalDevices;
use App\Role;
use App\User;
use App\Xref;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Event;
use Illuminate\Support\Facades\Notification;
use Illuminate\Support\Str;
use Tests\TestCase;
use TusPhp\Cache\Cacheable;

/**
 * A create and a photo attach that the app may send twice (the reply was lost, the app was closed in
 * between) must leave exactly one device or photo behind and answer the repeat like the first.
 */
class APIv2DeviceRepeatSafeTest extends TestCase
{
    private array $tmpFiles = [];

    protected function setUp(): void
    {
        parent::setUp();
        $this->withExceptionHandling();
        $_SERVER['DOCUMENT_ROOT'] = getcwd();
        \FixometerFile::$uploadTesting = true;
    }

    protected function tearDown(): void
    {
        \FixometerFile::$uploadTesting = false;

        foreach ($this->tmpFiles as $path) {
            @unlink($path);
        }

        parent::tearDown();
    }

    private function deviceBody(int $idevents, array $overrides = []): array
    {
        return array_merge([
            'eventid' => $idevents,
            'category' => Device::factory()->fixed()->raw()['category'],
            'problem' => 'Would not switch on',
            'notes' => 'Test notes',
            'brand' => 'Test brand',
            'model' => 'Test model',
            'age' => 2,
            'estimate' => 3,
            'item_type' => 'Test item type',
            'repair_status' => Device::REPAIR_STATUS_FIXED_STR,
        ], $overrides);
    }

    private function eventAsAdmin(): int
    {
        $this->loginAsTestUser(Role::ADMINISTRATOR);
        $idgroups = $this->createGroup('Repeat Group '.Str::random(8));

        return $this->createEvent($idgroups, '+1 week', true, true);
    }

    private function devicesWithUuid(string $uuid): int
    {
        return Device::where('client_uuid', $uuid)->count();
    }

    /**
     * @story:DeviceController::createDevicev2
     */
    public function testCreatingTwiceWithOneClientUuidLeavesOneDeviceAndNoRepeatedSideEffects(): void
    {
        Notification::fake();
        Event::fake([DeviceCreatedOrUpdated::class]);

        $idevents = $this->eventAsAdmin();
        $admin = auth()->user();
        $admin->addPreference('admin-abnormal-devices');

        $misc = env('MISC_CATEGORY_ID_POWERED');
        $threshold = (int) env('DEVICE_ABNORMAL_MISC_COUNT', 5);
        for ($i = 0; $i < $threshold - 1; $i++) {
            $this->post('/api/v2/devices', $this->deviceBody($idevents, ['category' => $misc]))->assertSuccessful();
        }

        $uuid = (string) Str::uuid();
        $body = $this->deviceBody($idevents, [
            'category' => $misc,
            'repair_status' => Device::REPAIR_STATUS_ENDOFLIFE_STR,
            'barrier' => 'Spare parts too expensive',
            'client_uuid' => $uuid,
        ]);

        $first = $this->post('/api/v2/devices', $body);
        $first->assertStatus(200);
        $iddevices = $first->json('id');

        Notification::assertSentToTimes($admin, AdminAbnormalDevices::class, 1);
        $eventsAfterFirst = Event::dispatched(DeviceCreatedOrUpdated::class)->count();
        $this->assertGreaterThanOrEqual($threshold, $eventsAfterFirst);

        $devicesBefore = Device::where('event', $idevents)->count();

        $second = $this->post('/api/v2/devices', $body);
        $second->assertStatus(200);

        $this->assertEquals($iddevices, $second->json('id'));
        $this->assertEquals($iddevices, $second->json('device.id'));
        $this->assertEquals($uuid, $second->json('device.client_uuid'));
        $this->assertArrayHasKey('stats', $second->json());
        $this->assertEquals($first->json('device.barrier'), $second->json('device.barrier'));

        $this->assertEquals(1, $this->devicesWithUuid($uuid));
        $this->assertEquals($devicesBefore, Device::where('event', $idevents)->count());
        $this->assertEquals(1, DeviceBarrier::where('device_id', $iddevices)->count());
        Notification::assertSentToTimes($admin, AdminAbnormalDevices::class, 1);
        $this->assertEquals($eventsAfterFirst, Event::dispatched(DeviceCreatedOrUpdated::class)->count());
    }

    /**
     * @story:DeviceController::createDevicev2
     */
    public function testSameClientUuidForAnotherEventIsRefusedOnClientUuid(): void
    {
        $idevents = $this->eventAsAdmin();
        $idgroups = $this->createGroup('Other Repeat Group '.Str::random(8));
        $otherEvent = $this->createEvent($idgroups, '+2 weeks', true, true);

        $uuid = (string) Str::uuid();
        $this->post('/api/v2/devices', $this->deviceBody($idevents, ['client_uuid' => $uuid]))->assertSuccessful();

        $response = $this->post('/api/v2/devices', $this->deviceBody($otherEvent, ['client_uuid' => $uuid]));

        $response->assertStatus(422);
        $response->assertJsonValidationErrors(['client_uuid']);
        $this->assertEquals(1, $this->devicesWithUuid($uuid));
        $this->assertEquals(0, Device::where('event', $otherEvent)->count());
    }

    /**
     * @story:DeviceController::createDevicev2
     */
    public function testRepeatWhoseOtherFieldsNoLongerValidateStillGetsTheExistingDevice(): void
    {
        $idevents = $this->eventAsAdmin();
        $uuid = (string) Str::uuid();
        $first = $this->post('/api/v2/devices', $this->deviceBody($idevents, ['client_uuid' => $uuid]));
        $first->assertSuccessful();

        $response = $this->post('/api/v2/devices', [
            'eventid' => $idevents,
            'client_uuid' => $uuid,
            'category' => 999999,
            'repair_status' => 'Not a status',
        ]);

        $response->assertStatus(200);
        $this->assertEquals($first->json('id'), $response->json('id'));
        $this->assertEquals(1, $this->devicesWithUuid($uuid));
    }

    /**
     * @story:DeviceController::createDevicev2
     */
    public function testRepeatIsStillRefusedForSomeoneWithNoPermissionOnTheEvent(): void
    {
        $idevents = $this->eventAsAdmin();
        $uuid = (string) Str::uuid();
        $this->post('/api/v2/devices', $this->deviceBody($idevents, ['client_uuid' => $uuid]))->assertSuccessful();

        $stranger = User::factory()->restarter()->create(['api_token' => 'rs-tok-'.Str::random(8)]);
        $this->app['auth']->forgetGuards();
        $this->actingAs($stranger);

        $response = $this->post('/api/v2/devices?api_token='.$stranger->api_token, $this->deviceBody($idevents, ['client_uuid' => $uuid]));

        $response->assertStatus(403);
    }

    /**
     * @story:DeviceController::createDevicev2
     */
    public function testCreatingWithoutClientUuidIsUnchanged(): void
    {
        $idevents = $this->eventAsAdmin();
        $body = $this->deviceBody($idevents);

        $first = $this->post('/api/v2/devices', $body);
        $second = $this->post('/api/v2/devices', $body);

        $first->assertStatus(200);
        $second->assertStatus(200);
        $this->assertNotEquals($first->json('id'), $second->json('id'));
        $this->assertNull($first->json('device.client_uuid'));
        $this->assertNull(Device::find($first->json('id'))->client_uuid);
    }

    /**
     * @story:DeviceController::createDevicev2
     */
    public function testClientUuidMustBeAUuid(): void
    {
        $idevents = $this->eventAsAdmin();

        $response = $this->post('/api/v2/devices', $this->deviceBody($idevents, ['client_uuid' => 'not-a-uuid']));

        $response->assertStatus(422);
        $response->assertJsonValidationErrors(['client_uuid']);
    }

    /**
     * @story:DeviceController::createDevicev2
     * @story:DeviceController::getDevicev2
     */
    public function testDeviceResourceCarriesClientUuid(): void
    {
        $idevents = $this->eventAsAdmin();
        $uuid = (string) Str::uuid();
        $created = $this->post('/api/v2/devices', $this->deviceBody($idevents, ['client_uuid' => $uuid]));

        $this->assertEquals($uuid, $created->json('device.client_uuid'));

        $fetched = $this->get('/api/v2/devices/'.$created->json('id'));
        $fetched->assertSuccessful();
        $this->assertEquals($uuid, $fetched->json('data.client_uuid'));
    }

    /**
     * Two requests with one uuid race: both see no device, one insert wins and the other hits the unique key.
     * The row is written by a separate connection after the lookup (from the creating hook) so that the
     * loser's insert fails exactly as it would in production.
     *
     * @story:DeviceController::createDevicev2
     */
    public function testLosingTheUniqueKeyRaceAnswersAsARepeat(): void
    {
        $idevents = $this->eventAsAdmin();
        $uuid = (string) Str::uuid();

        config(['database.connections.race' => config('database.connections.'.config('database.default'))]);
        $winner = null;

        Device::creating(function (Device $device) use ($uuid, $idevents, &$winner) {
            if ($winner !== null || $device->client_uuid !== $uuid) {
                return;
            }
            $winner = DB::connection('race')->table('devices')->insertGetId([
                'event' => $idevents,
                'category' => $device->category,
                'category_creation' => $device->category,
                'item_type' => 'Winner',
                'repair_status' => $device->repair_status,
                'client_uuid' => $uuid,
                'created_at' => now(),
                'updated_at' => now(),
            ]);
        });

        try {
            $response = $this->post('/api/v2/devices', $this->deviceBody($idevents, ['client_uuid' => $uuid]));

            $response->assertStatus(200);
            $this->assertNotNull($winner);
            $this->assertEquals($winner, $response->json('id'));
            $this->assertEquals(1, $this->devicesWithUuid($uuid));
        } finally {
            Device::getEventDispatcher()->forget('eloquent.creating: '.Device::class);
            DB::connection('race')->table('devices')->where('client_uuid', $uuid)->delete();
        }
    }

    // --- photos ---

    private function seedCompletedTusUpload(): string
    {
        $key = 'rs-'.uniqid();
        $uploadDir = Tus::uploadDir();
        if (! is_dir($uploadDir)) {
            mkdir($uploadDir, 0775, true);
        }

        $destPath = $uploadDir.'/'.$key;
        copy(public_path().'/images/community.jpg', $destPath);
        $this->tmpFiles[] = $destPath;

        $size = filesize($destPath);
        $now = new \DateTime();
        Tus::buildCache()->set($key, [
            'name' => $key,
            'size' => $size,
            'offset' => $size,
            'checksum' => null,
            'location' => 'http://localhost/api/tus/'.$key,
            'file_path' => $destPath,
            'metadata' => [],
            'upload_type' => 'normal',
            'created_at' => $now->format(Cacheable::RFC_7231),
            'expires_at' => $now->modify('+1 day')->format(Cacheable::RFC_7231),
        ]);

        return $key;
    }

    private function hostWithDevice(string $token): array
    {
        $host = User::factory()->host()->create(['api_token' => $token]);
        $this->actingAs($host);
        $idgroups = $this->createGroup('Repeat Photo Group '.Str::random(8), 'https://therestartproject.org', 'London');
        $idevents = $this->createEvent($idgroups, '+1 week', true, true);

        return [$idevents, $this->createDevice($idevents, 'fixed')];
    }

    private function xrefs(int $iddevices): int
    {
        return Xref::where('reference', $iddevices)->where('reference_type', env('TBL_DEVICES'))->count();
    }

    /**
     * @story:App\Http\Controllers\API\DeviceController::uploadImagev2
     */
    public function testAttachingTwiceWithOneClientUuidLeavesOnePhotoAndCleansTheSecondUpload(): void
    {
        [, $iddevices] = $this->hostWithDevice('rs-photo-1');
        $uuid = (string) Str::uuid();
        $url = "/api/v2/devices/$iddevices/images?api_token=rs-photo-1";

        $firstKey = $this->seedCompletedTusUpload();
        $first = $this->postJson($url, ['upload_key' => $firstKey, 'client_uuid' => $uuid]);
        $first->assertStatus(200);

        $secondKey = $this->seedCompletedTusUpload();
        $secondPath = Tus::uploadDir().'/'.$secondKey;
        $this->assertFileExists($secondPath);

        $second = $this->postJson($url, ['upload_key' => $secondKey, 'client_uuid' => $uuid]);
        $second->assertStatus(200);

        $this->assertSame($first->json('data.image_url'), $second->json('data.image_url'));
        $this->assertEquals(1, Images::where('client_uuid', $uuid)->count());
        $this->assertEquals(1, $this->xrefs($iddevices));
        $this->assertFileDoesNotExist($secondPath);
        $this->assertNull(Tus::buildCache()->get($secondKey, true));
    }

    /**
     * @story:App\Http\Controllers\API\DeviceController::uploadImagev2
     */
    public function testRepeatAnswersWithoutAUsableUploadKey(): void
    {
        [, $iddevices] = $this->hostWithDevice('rs-photo-2');
        $uuid = (string) Str::uuid();
        $url = "/api/v2/devices/$iddevices/images?api_token=rs-photo-2";

        $first = $this->postJson($url, ['upload_key' => $this->seedCompletedTusUpload(), 'client_uuid' => $uuid]);
        $first->assertStatus(200);

        foreach ([['client_uuid' => $uuid], ['client_uuid' => $uuid, 'upload_key' => 'gone-'.uniqid()]] as $body) {
            $repeat = $this->postJson($url, $body);
            $repeat->assertStatus(200);
            $this->assertSame($first->json('data.image_url'), $repeat->json('data.image_url'));
        }

        $this->assertEquals(1, $this->xrefs($iddevices));
    }

    /**
     * @story:App\Http\Controllers\API\DeviceController::uploadImagev2
     */
    public function testRepeatWithAMalformedUploadKeyStillAnswersAsARepeat(): void
    {
        [, $iddevices] = $this->hostWithDevice('rs-photo-5');
        $uuid = (string) Str::uuid();
        $url = "/api/v2/devices/$iddevices/images?api_token=rs-photo-5";

        $first = $this->postJson($url, ['upload_key' => $this->seedCompletedTusUpload(), 'client_uuid' => $uuid]);
        $first->assertStatus(200);

        $repeat = $this->postJson($url, ['upload_key' => ['a'], 'client_uuid' => $uuid]);
        $repeat->assertStatus(200);
        $this->assertSame($first->json('data.image_url'), $repeat->json('data.image_url'));
        $this->assertEquals(1, Images::where('client_uuid', $uuid)->count());
    }

    /**
     * @story:App\Http\Controllers\API\DeviceController::uploadImagev2
     */
    public function testRepeatAfterThePhotoWasRemovedFromTheDeviceDoesNotAttachItAgain(): void
    {
        [, $iddevices] = $this->hostWithDevice('rs-photo-3');
        $uuid = (string) Str::uuid();
        $url = "/api/v2/devices/$iddevices/images?api_token=rs-photo-3";

        $first = $this->postJson($url, ['upload_key' => $this->seedCompletedTusUpload(), 'client_uuid' => $uuid]);
        $first->assertStatus(200);
        Xref::where('reference', $iddevices)->where('reference_type', env('TBL_DEVICES'))->delete();

        $repeat = $this->postJson($url, ['upload_key' => $this->seedCompletedTusUpload(), 'client_uuid' => $uuid]);

        $repeat->assertStatus(200);
        $this->assertSame($first->json('data.image_url'), $repeat->json('data.image_url'));
        $this->assertEquals(0, $this->xrefs($iddevices));
        $this->assertEquals(1, Images::where('client_uuid', $uuid)->count());
    }

    /**
     * @story:App\Http\Controllers\API\DeviceController::uploadImagev2
     */
    public function testClientUuidAttachedToAnotherDeviceIsRefused(): void
    {
        [$idevents, $iddevices] = $this->hostWithDevice('rs-photo-4');
        $otherDevice = $this->createDevice($idevents, 'fixed');
        $uuid = (string) Str::uuid();

        $this->postJson("/api/v2/devices/$iddevices/images?api_token=rs-photo-4", [
            'upload_key' => $this->seedCompletedTusUpload(), 'client_uuid' => $uuid,
        ])->assertStatus(200);

        $response = $this->postJson("/api/v2/devices/$otherDevice/images?api_token=rs-photo-4", [
            'upload_key' => $this->seedCompletedTusUpload(), 'client_uuid' => $uuid,
        ]);

        $response->assertStatus(422);
        $response->assertJsonValidationErrors(['client_uuid']);
        $this->assertEquals(0, $this->xrefs($otherDevice));
        $this->assertEquals(1, Images::where('client_uuid', $uuid)->count());
    }

    /**
     * @story:App\Http\Controllers\API\DeviceController::uploadImagev2
     */
    public function testPermissionIsCheckedBeforeTheClientUuidLookup(): void
    {
        [, $iddevices] = $this->hostWithDevice('rs-photo-5');
        $uuid = (string) Str::uuid();
        $this->postJson("/api/v2/devices/$iddevices/images?api_token=rs-photo-5", [
            'upload_key' => $this->seedCompletedTusUpload(), 'client_uuid' => $uuid,
        ])->assertStatus(200);

        $stranger = User::factory()->restarter()->create(['api_token' => 'rs-photo-stranger']);
        $this->app['auth']->forgetGuards();
        $this->actingAs($stranger);

        $this->postJson("/api/v2/devices/$iddevices/images?api_token=rs-photo-stranger", ['client_uuid' => $uuid])
            ->assertStatus(403);
    }

    /**
     * @story:App\Http\Controllers\API\DeviceController::uploadImagev2
     */
    public function testAttachClientUuidMustBeAUuidAndIsOptional(): void
    {
        [, $iddevices] = $this->hostWithDevice('rs-photo-6');
        $url = "/api/v2/devices/$iddevices/images?api_token=rs-photo-6";

        $this->postJson($url, ['upload_key' => $this->seedCompletedTusUpload(), 'client_uuid' => 'nope'])
            ->assertStatus(422)
            ->assertJsonValidationErrors(['client_uuid']);

        $this->postJson($url, ['upload_key' => $this->seedCompletedTusUpload()])->assertStatus(200);
        $this->assertEquals(1, $this->xrefs($iddevices));
        $idimage = Xref::where('reference', $iddevices)->where('reference_type', env('TBL_DEVICES'))->value('object');
        $this->assertNull(Images::where('idimages', $idimage)->first()->client_uuid);
    }

    // --- what the app can read back ---

    /**
     * @story:DeviceController::uploadImagev2
     * @story:EventController::devicesv2
     */
    public function testDevicePhotosCarryTheirClientUuidOrNull(): void
    {
        [$idevents, $iddevices] = $this->hostWithDevice('rs-photo-7');
        $uuid = (string) Str::uuid();
        $url = "/api/v2/devices/$iddevices/images?api_token=rs-photo-7";

        $this->postJson($url, ['upload_key' => $this->seedCompletedTusUpload(), 'client_uuid' => $uuid])->assertStatus(200);
        $this->postJson($url, ['upload_key' => $this->seedCompletedTusUpload()])->assertStatus(200);

        $response = $this->get("/api/v2/events/$idevents/devices?api_token=rs-photo-7");
        $response->assertSuccessful();

        $images = collect($response->json('data.0.images') ?? $response->json('0.images'));
        $this->assertCount(2, $images);
        $this->assertEqualsCanonicalizing([$uuid, null], $images->pluck('client_uuid')->all());

        $single = $this->get("/api/v2/devices/$iddevices?api_token=rs-photo-7");
        $single->assertSuccessful();
        $this->assertEqualsCanonicalizing([$uuid, null], collect($single->json('data.images'))->pluck('client_uuid')->all());
    }

    /**
     * @story:EventController::getEventv2
     * @story:GroupController::getGroupv2
     */
    public function testEventAndGroupImagePayloadsStillValidate(): void
    {
        [$idevents] = $this->hostWithDevice('rs-photo-8');

        $key = $this->seedCompletedTusUpload();
        $this->postJson("/api/v2/events/$idevents/images?api_token=rs-photo-8", ['upload_key' => $key])->assertSuccessful();

        $event = $this->get("/api/v2/events/$idevents?api_token=rs-photo-8");
        $event->assertSuccessful();
        $this->assertNotEmpty($event->json('data.images'));
        $this->assertNull($event->json('data.images.0.client_uuid'));

        $idgroups = Party::find($idevents)->group;
        $this->get("/api/v2/groups/$idgroups?api_token=rs-photo-8")->assertSuccessful();
    }

    /**
     * @story:DeviceController::createDevicev2
     * @story:DeviceController::updateDevicev2
     */
    public function testCreateAndUpdateBothAnswerWithANumericId(): void
    {
        $idevents = $this->eventAsAdmin();

        $created = $this->post('/api/v2/devices', $this->deviceBody($idevents));
        $created->assertStatus(200);
        $iddevices = $created->json('id');
        $this->assertIsInt($iddevices);

        $updated = $this->patch("/api/v2/devices/$iddevices", $this->deviceBody($idevents, ['problem' => 'Smells of smoke']));
        $updated->assertStatus(200);
        $this->assertSame($iddevices, $updated->json('id'));
    }
}
