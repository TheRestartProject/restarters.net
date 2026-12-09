<?php

namespace App\Http\Controllers\API;

use Illuminate\Http\JsonResponse;
use App\Barrier;
use App\Device;
use App\DeviceBarrier;
use App\Images;
use App\Events\DeviceCreatedOrUpdated;
use App\Helpers\Fixometer;
use App\Helpers\Tus;
use App\Http\Controllers\ApiController;
use App\Http\Controllers\Controller;
use App\Notifications\AdminAbnormalDevices;
use App\Party;
use App\User;
use App\Xref;
use Illuminate\Auth\AuthenticationException;
use Illuminate\Database\QueryException;
use Illuminate\Validation\ValidationException;
use Notification;
use Auth;
use Illuminate\Http\Request;
use Carbon\Carbon;
use Illuminate\Support\Facades\Log;
use Illuminate\Support\Facades\DB;
use App\Attributes\Feature;
use App\Attributes\UserStory;

#[Feature('Devices', description: 'Repair device tracking and impact measurement')]
class DeviceController extends Controller {
    /**
     * @OA\Get(
     *      path="/api/v2/devices/{id}",
     *      operationId="getDevice",
     *      tags={"Devices"},
     *      summary="Get Device",
     *      description="Returns information about a device. Public - no authentication required.",
     *      @OA\Parameter(
     *          name="id",
     *          description="Device id",
     *          required=true,
     *          in="path",
     *          @OA\Schema(
     *              type="integer"
     *          )
     *      ),
     *      @OA\Response(
     *          response=200,
     *          description="Successful operation",
     *          @OA\JsonContent(
     *              @OA\Property(
     *                property="data",
     *                title="data",
     *                ref="#/components/schemas/Device"
     *              )
     *          )
     *       ),
     *      @OA\Response(response=404, ref="#/components/responses/NotFound"),
     *     )
     */

    #[UserStory('As a Guest, I can view device details via the API', persona: 'Guest', theme: 'Get device details')]
    #[UserStory('As a ThirdParty, I can retrieve device repair data via the API', persona: 'ThirdParty', theme: 'Get device details')]
    public function getDevicev2(Request $request, $iddevices)
    {
        $device = Device::findOrFail($iddevices);

        return \App\Http\Resources\Device::make($device);
    }

    /**
     * @OA\Post(
     *      path="/api/v2/devices",
     *      operationId="createDevice",
     *      tags={"Devices"},
     *      summary="Create Device",
     *      description="Creates a device against an event. Requires edit-events-devices permission (typically the event's host) on the target event (`eventid`). 404 if that event does not exist. If `client_uuid` is sent and a device with it already exists for this event, that device is returned (200) and nothing else happens, whatever else the body says; the same `client_uuid` for another event is a 422 on `client_uuid`.",
     *      security={{"apiToken":{}}},
     *     @OA\RequestBody(
     *         @OA\MediaType(
     *             mediaType="multipart/form-data",
     *             @OA\Schema(
     *                required={"category","item_type"},
     *                @OA\Property(
     *                   property="eventid",
     *                   title="id",
     *                   description="Unique identifier of the event to which the device belongs",
     *                   format="int64",
     *                   example=1
     *                ),
     *                @OA\Property(
     *                   property="category",
     *                   ref="#/components/schemas/Device/properties/category",
     *                ),
     *                @OA\Property(
     *                   property="item_type",
     *                   ref="#/components/schemas/Device/properties/item_type",
     *                ),
     *                @OA\Property(
     *                   property="brand",
     *                   ref="#/components/schemas/Device/properties/brand",
     *                ),
     *                @OA\Property(
     *                   property="model",
     *                   ref="#/components/schemas/Device/properties/model",
     *                ),
     *                @OA\Property(
     *                   property="age",
     *                   ref="#/components/schemas/Device/properties/age",
     *                ),
     *                @OA\Property(
     *                   property="estimate",
     *                   ref="#/components/schemas/Device/properties/estimate",
     *                ),
     *                @OA\Property(
     *                   property="problem",
     *                   ref="#/components/schemas/Device/properties/problem",
     *                ),
     *                @OA\Property(
     *                   property="notes",
     *                   ref="#/components/schemas/Device/properties/notes",
     *                ),
     *                @OA\Property(
     *                    property="repair_status",
     *                    ref="#/components/schemas/Device/properties/repair_status",
     *                ),
     *                @OA\Property(
     *                    property="next_steps",
     *                    ref="#/components/schemas/Device/properties/next_steps",
     *                ),
     *                @OA\Property(
     *                     property="spare_parts",
     *                     ref="#/components/schemas/Device/properties/spare_parts",
     *                 ),
     *                @OA\Property(
     *                     property="barrier",
     *                     ref="#/components/schemas/Device/properties/barrier",
     *                ),
     *                @OA\Property(
     *                     property="reference",
     *                     ref="#/components/schemas/Device/properties/reference",
     *                ),
     *                @OA\Property(
     *                     property="client_uuid",
     *                     ref="#/components/schemas/Device/properties/client_uuid",
     *                ),
     *             )
     *         )
     *    ),
     *    @OA\Response(
     *        response=200,
     *        description="Successful operation. Returns the device and the owning event's stats, to save the client another API call to update its store.",
     *        @OA\JsonContent(
     *            @OA\Property(property="id", type="integer", description="The id of the created device"),
     *            @OA\Property(property="device", ref="#/components/schemas/Device"),
     *            @OA\Property(property="stats", type="object", description="Party::getEventStats() for the device's event - the same shape as the stats block on GET /api/v2/events/{id}.",
     *                @OA\Property(property="co2_powered", type="number"),
     *                @OA\Property(property="co2_unpowered", type="number"),
     *                @OA\Property(property="co2_total", type="number"),
     *                @OA\Property(property="waste_powered", type="number"),
     *                @OA\Property(property="waste_unpowered", type="number"),
     *                @OA\Property(property="waste_total", type="number"),
     *                @OA\Property(property="fixed_devices", type="number"),
     *                @OA\Property(property="fixed_powered", type="number"),
     *                @OA\Property(property="fixed_unpowered", type="number"),
     *                @OA\Property(property="repairable_devices", type="number"),
     *                @OA\Property(property="dead_devices", type="number"),
     *                @OA\Property(property="unknown_repair_status", type="number"),
     *                @OA\Property(property="devices_powered", type="number"),
     *                @OA\Property(property="devices_unpowered", type="number"),
     *                @OA\Property(property="no_weight_powered", type="number"),
     *                @OA\Property(property="no_weight_unpowered", type="number"),
     *                @OA\Property(property="participants", type="number"),
     *                @OA\Property(property="volunteers", type="number"),
     *                @OA\Property(property="hours_volunteered", type="number"),
     *                @OA\Property(property="invited", type="number")
     *            )
     *        ),
     *     ),
     *      @OA\Response(response=401, ref="#/components/responses/Unauthenticated"),
     *      @OA\Response(response=403, ref="#/components/responses/Forbidden"),
     *      @OA\Response(response=404, ref="#/components/responses/NotFound"),
     *      @OA\Response(response=422, ref="#/components/responses/ValidationError")
     *  )
     */
    #[UserStory('As a Restarter, I can log a device repair at an event I attended, and sending the same repair twice (for example after a lost reply) logs it once', persona: 'Restarter', theme: 'Log & edit repairs')]
    public function createDevicev2(Request $request)
    {
        $user = $this->getUser();

        $request->validate([
            'client_uuid' => 'nullable|uuid',
        ]);
        $clientUuid = $request->input('client_uuid');
        $event = null;

        if ($clientUuid) {
            // A repeat is answered from what is stored, before the rest of the body is validated: the
            // first attempt was accepted, so a repeat must not fail on rules that have changed since.
            $request->validate(['eventid' => 'required|integer']);
            $event = $this->eventForDeviceChange($request->input('eventid'), $user);

            $existing = Device::where('client_uuid', $clientUuid)->first();
            if ($existing) {
                return $this->existingDeviceResponse($existing, $event);
            }
        }

        list($eventid,
            $category,
            $item_type,
            $brand,
            $model,
            $age,
            $estimate,
            $problem,
            $notes,
            $repair_status,
            $spare_parts,
            $parts_provider,
            $professional_help,
            $more_time_needed,
            $do_it_yourself,
            $barrier,
            $reference
        ) = $this->validateDeviceParams($request,true);

        // We may have uploaded photos before creation, and we have a draft id which allows us to patch that
        // up.
        $draftId = $request->input('id');

        $event = $event ?? $this->eventForDeviceChange($eventid, $user);

        $data = [
            'event' => $eventid,
            'category' => $category,
            'category_creation' => $category,  // We don't expose this over the API but we record it in case it changes.
            'item_type' => $item_type,
            'brand' => $brand,
            'model' => $model,
            'age' => $age,
            'estimate' => $estimate,
            'problem' => $problem,
            'notes' => $notes,
            'repair_status' => $repair_status,
            'spare_parts' => $spare_parts,
            'parts_provider' => $parts_provider,
            'professional_help' => $professional_help,
            'more_time_needed' => $more_time_needed,
            'do_it_yourself' => $do_it_yourself,
            'reference' => $reference,
            'repaired_by' => $user->id,
        ];

        if ($clientUuid) {
            $data['client_uuid'] = $clientUuid;
        }

        try {
            // The device and its barrier go in together, so a row that carries a client_uuid is always complete
            // and a repeat can be answered from it.
            $device = DB::transaction(function () use ($data, $barrier, $draftId) {
                $device = Device::create($data);
                $idDevice = $device->iddevices;

                if ($barrier) {
                    DeviceBarrier::create([
                        'device_id' => $idDevice,
                        'barrier_id' => $barrier
                    ]);
                }

                // We might have some photos uploaded for this device.  Record them against this device instance.
                // Each instance of a device shares the same underlying photo file.
                $File = new \FixometerFile;
                $images = $File->findImages(env('TBL_DEVICES'), $draftId);
                foreach ($images as $image) {
                    $xref = Xref::findOrFail($image->idxref);
                    $xref->copy($idDevice);
                }

                return $device;
            });
        } catch (QueryException $e) {
            // Two requests with one client_uuid raced and the other one inserted first: this is the repeat.
            $existing = $clientUuid && $this->isDuplicateKey($e) ? Device::where('client_uuid', $clientUuid)->first() : null;

            if (! $existing) {
                throw $e;
            }

            return $this->existingDeviceResponse($existing, $event);
        }

        $idDevice = $device->iddevices;

        event(new DeviceCreatedOrUpdated($device));

        // If the number of devices exceeds set amount then notify admins.
        $deviceMiscCount = DB::table('devices')->where('category', env('MISC_CATEGORY_ID_POWERED'))->where('event', $eventid)->count() +
            DB::table('devices')->where('category', env('MISC_CATEGORY_ID_UNPOWERED'))->where('event', $eventid)->count();
        if ($deviceMiscCount == env('DEVICE_ABNORMAL_MISC_COUNT', 5)) {
            $notify_users = Fixometer::usersWhoHavePreference('admin-abnormal-devices');
            Notification::send($notify_users, new AdminAbnormalDevices([
                'event_venue' => $event->getEventName(),
                'event_url' => url('/party/edit/'.$eventid),
            ]));
        }

        // We return the device and the stats to save the client another API call to update its store.

        return response()->json([
            'id' => $idDevice,
            'device' => \App\Http\Resources\Device::make($device),
            'stats' => $event->getEventStats()
        ]);
    }

    /**
     * The event a device is being added to, or 404/403.  Hosts, network coordinators, admins and confirmed
     * attendees of the event can add devices.
     */
    private function eventForDeviceChange($eventid, $user): Party
    {
        $event = Party::findOrFail($eventid);

        if (!Fixometer::userHasEditEventsDevicesPermission($eventid, $user->id)) {
            abort(403);
        }

        return $event;
    }

    /**
     * Answer a create that has been seen before: the stored device, and nothing else happens.  The same
     * client_uuid for a different event is not a repeat but a mistake, and is refused.
     */
    private function existingDeviceResponse(Device $existing, Party $event): JsonResponse
    {
        if ((int) $existing->event !== (int) $event->idevents) {
            throw ValidationException::withMessages([
                'client_uuid' => [__('devices.client_uuid_other_event')],
            ]);
        }

        return response()->json([
            'id' => $existing->iddevices,
            'device' => \App\Http\Resources\Device::make($existing),
            'stats' => $event->getEventStats()
        ]);
    }

    private function isDuplicateKey(QueryException $e): bool
    {
        // MySQL/MariaDB report 1062; SQLSTATE 23000 covers the other engines' integrity errors.
        return ($e->errorInfo[1] ?? null) === 1062 || $e->getCode() === '23000';
    }

    /**
     * @OA\Patch(
     *      path="/api/v2/devices/{id}",
     *      operationId="editDevice",
     *      tags={"Devices"},
     *      summary="Edit Device",
     *      description="Edits a device. Requires edit-events-devices permission on both the target event (`eventid` in the body) and the device's current owning event - an IDOR guard against a host of one event reassigning/overwriting a device that belongs to another event.",
     *      security={{"apiToken":{}}},
     *      @OA\Parameter(
     *          name="id",
     *          description="Device id",
     *          required=true,
     *          in="path",
     *          @OA\Schema(
     *              type="integer"
     *          )
     *      ),
     *     @OA\RequestBody(
     *         @OA\MediaType(
     *             mediaType="multipart/form-data",
     *             @OA\Schema(
     *                required={"category","item_type"},
     *                @OA\Property(
     *                   property="eventid",
     *                   title="id",
     *                   description="Unique identifier of the event to which the device belongs",
     *                   format="int64",
     *                   example=1
     *                ),
     *                @OA\Property(
     *                   property="category",
     *                   ref="#/components/schemas/Device/properties/category",
     *                ),
     *                @OA\Property(
     *                   property="item_type",
     *                   ref="#/components/schemas/Device/properties/item_type",
     *                ),
     *                @OA\Property(
     *                   property="brand",
     *                   ref="#/components/schemas/Device/properties/brand",
     *                ),
     *                @OA\Property(
     *                   property="model",
     *                   ref="#/components/schemas/Device/properties/model",
     *                ),
     *                @OA\Property(
     *                   property="age",
     *                   ref="#/components/schemas/Device/properties/age",
     *                ),
     *                @OA\Property(
     *                   property="estimate",
     *                   ref="#/components/schemas/Device/properties/estimate",
     *                ),
     *                @OA\Property(
     *                   property="problem",
     *                   ref="#/components/schemas/Device/properties/problem",
     *                ),
     *                @OA\Property(
     *                   property="notes",
     *                   ref="#/components/schemas/Device/properties/notes",
     *                ),
     *                @OA\Property(
     *                    property="repair_status",
     *                    ref="#/components/schemas/Device/properties/repair_status",
     *                ),
     *                @OA\Property(
     *                    property="next_steps",
     *                    ref="#/components/schemas/Device/properties/next_steps",
     *                ),
     *                @OA\Property(
     *                     property="spare_parts",
     *                     ref="#/components/schemas/Device/properties/spare_parts",
     *                 ),
     *                @OA\Property(
     *                     property="barrier",
     *                     ref="#/components/schemas/Device/properties/barrier",
     *                ),
     *                @OA\Property(
     *                     property="reference",
     *                     ref="#/components/schemas/Device/properties/reference",
     *                ),
     *             )
     *         )
     *    ),
     *    @OA\Response(
     *        response=200,
     *        description="Successful operation. Returns the device and the owning event's stats, to save the client another API call to update its store.",
     *        @OA\JsonContent(
     *            @OA\Property(property="id", type="integer", description="The id of the updated device"),
     *            @OA\Property(property="device", ref="#/components/schemas/Device"),
     *            @OA\Property(property="stats", type="object", description="Party::getEventStats() for the device's event - the same shape as the stats block on GET /api/v2/events/{id}.",
     *                @OA\Property(property="co2_powered", type="number"),
     *                @OA\Property(property="co2_unpowered", type="number"),
     *                @OA\Property(property="co2_total", type="number"),
     *                @OA\Property(property="waste_powered", type="number"),
     *                @OA\Property(property="waste_unpowered", type="number"),
     *                @OA\Property(property="waste_total", type="number"),
     *                @OA\Property(property="fixed_devices", type="number"),
     *                @OA\Property(property="fixed_powered", type="number"),
     *                @OA\Property(property="fixed_unpowered", type="number"),
     *                @OA\Property(property="repairable_devices", type="number"),
     *                @OA\Property(property="dead_devices", type="number"),
     *                @OA\Property(property="unknown_repair_status", type="number"),
     *                @OA\Property(property="devices_powered", type="number"),
     *                @OA\Property(property="devices_unpowered", type="number"),
     *                @OA\Property(property="no_weight_powered", type="number"),
     *                @OA\Property(property="no_weight_unpowered", type="number"),
     *                @OA\Property(property="participants", type="number"),
     *                @OA\Property(property="volunteers", type="number"),
     *                @OA\Property(property="hours_volunteered", type="number"),
     *                @OA\Property(property="invited", type="number")
     *            )
     *        ),
     *     ),
     *      @OA\Response(response=401, ref="#/components/responses/Unauthenticated"),
     *      @OA\Response(response=403, ref="#/components/responses/Forbidden"),
     *      @OA\Response(response=404, ref="#/components/responses/NotFound"),
     *      @OA\Response(response=422, ref="#/components/responses/ValidationError")
     *  )
     */
    #[UserStory('As a Restarter, I can update a device repair record at an event I attended', persona: 'Restarter', theme: 'Log & edit repairs')]
    public function updateDevicev2(Request $request, $iddevices): JsonResponse
    {
        $user = $this->getUser();

        list($eventid,
            $category,
            $item_type,
            $brand,
            $model,
            $age,
            $estimate,
            $problem,
            $notes,
            $repair_status,
            $spare_parts,
            $parts_provider,
            $professional_help,
            $more_time_needed,
            $do_it_yourself,
            $barrier,
            $reference
            ) = $this->validateDeviceParams($request,false);

        $event = Party::findOrFail($eventid);
        $device = Device::findOrFail($iddevices);

        // Authorise against the event the device actually belongs to.  Checking only the
        // eventid from the request body would let a host of any event edit any device in
        // the database just by naming their own event here - deleteDevicev2 below already
        // derives the event from the record for this reason.
        if (!Fixometer::userHasEditEventsDevicesPermission($device->event, $user->id)) {
            // Hosts, network coordinators, admins and confirmed attendees of the event can edit its devices.
            abort(403);
        }

        // Moving a device to a different event needs rights on the destination too.
        if ($eventid != $device->event && !Fixometer::userHasEditEventsDevicesPermission($eventid, $user->id)) {
            abort(403);
        }

        $data = [
            'event' => $eventid,
            'category' => $category,
            'item_type' => $item_type,
            'brand' => $brand,
            'model' => $model,
            'age' => $age,
            'estimate' => $estimate,
            'problem' => $problem,
            'notes' => $notes,
            'repair_status' => $repair_status,
            'spare_parts' => $spare_parts,
            'parts_provider' => $parts_provider,
            'professional_help' => $professional_help,
            'more_time_needed' => $more_time_needed,
            'do_it_yourself' => $do_it_yourself,
            'reference' => $reference,
            'repaired_by' => $user->id,
        ];

        $device->update($data);

        event(new DeviceCreatedOrUpdated($device));

        // We only allow one barrier now, so delete any old ones.  An update without a barrier clears it, like the
        // other fields: it was taken off, or the item is no longer end of life.
        DeviceBarrier::where('device_id', $iddevices)->delete();

        if ($barrier) {
            DeviceBarrier::create([
                'device_id' => $iddevices,
                'barrier_id' => $barrier
            ]);
        }

        return response()->json([
            // The route value is a string; create answers a number.
            'id' => (int) $iddevices,
            'device' => \App\Http\Resources\Device::make($device),
            'stats' => $event->getEventStats()
        ]);
    }

    /**
     * @OA\Delete(
     *      path="/api/v2/devices/{id}",
     *      operationId="deleteDevice",
     *      tags={"Devices"},
     *      summary="Delete Device",
     *      description="Deletes a device. Requires edit-events-devices permission on the device's owning event.",
     *      security={{"apiToken":{}}},
     *      @OA\Parameter(
     *          name="id",
     *          description="Device id",
     *          required=true,
     *          in="path",
     *          @OA\Schema(
     *              type="integer"
     *          )
     *      ),
     *      @OA\Response(
     *          response=200,
     *          description="Successful operation. Returns the owning event's stats, to save the client another API call to update its store.",
     *          @OA\JsonContent(
     *              @OA\Property(property="id", type="string", description="The id of the deleted device"),
     *              @OA\Property(property="stats", type="object", description="Party::getEventStats() for the device's (now former) event - the same shape as the stats block on GET /api/v2/events/{id}.",
     *                  @OA\Property(property="co2_powered", type="number"),
     *                  @OA\Property(property="co2_unpowered", type="number"),
     *                  @OA\Property(property="co2_total", type="number"),
     *                  @OA\Property(property="waste_powered", type="number"),
     *                  @OA\Property(property="waste_unpowered", type="number"),
     *                  @OA\Property(property="waste_total", type="number"),
     *                  @OA\Property(property="fixed_devices", type="number"),
     *                  @OA\Property(property="fixed_powered", type="number"),
     *                  @OA\Property(property="fixed_unpowered", type="number"),
     *                  @OA\Property(property="repairable_devices", type="number"),
     *                  @OA\Property(property="dead_devices", type="number"),
     *                  @OA\Property(property="unknown_repair_status", type="number"),
     *                  @OA\Property(property="devices_powered", type="number"),
     *                  @OA\Property(property="devices_unpowered", type="number"),
     *                  @OA\Property(property="no_weight_powered", type="number"),
     *                  @OA\Property(property="no_weight_unpowered", type="number"),
     *                  @OA\Property(property="participants", type="number"),
     *                  @OA\Property(property="volunteers", type="number"),
     *                  @OA\Property(property="hours_volunteered", type="number"),
     *                  @OA\Property(property="invited", type="number")
     *              )
     *          )
     *       ),
     *      @OA\Response(response=401, ref="#/components/responses/Unauthenticated"),
     *      @OA\Response(response=403, ref="#/components/responses/Forbidden"),
     *      @OA\Response(response=404, ref="#/components/responses/NotFound"),
     *     )
     */

    #[UserStory('As a Host, I can delete a device record from my event', persona: 'Host', theme: 'Delete devices')]
    public function deleteDevicev2(Request $request, $iddevices): JsonResponse
    {
        $user = $this->getUser();

        $device = Device::findOrFail($iddevices);
        $eventid = $device->event;

        if (!Fixometer::userHasEditEventsDevicesPermission($device->event, $user->id)) {
            // Hosts, network coordinators, admins and confirmed attendees of the event can delete its devices.
            abort(403);
        }

        $device->delete();

        $event = Party::findOrFail($eventid);

        return response()->json([
            'id' => $iddevices,
            'stats' => $event->getEventStats()
        ]);
    }

    private function validateDeviceParams(Request $request, $create): array
    {
        // We don't validate max lengths of other strings, to avoid duplicating the length information both here
        // and in the migrations.  If we wanted to do that we should extract the length dynamically from the
        // schema, which is possible but not trivial.
        $request->validate([
            'eventid' => 'required|integer',
            'item_type' => 'string',  // Some of the tests, at least, treat this as optional.
            'category' => 'required|integer|exists:categories,idcategories',
            'brand' => 'string',
            'model' => 'string',
            'age' => [ 'numeric', 'max:500' ],
            'estimate' => [ 'numeric', 'min:0' ],
            'problem' => [ 'string', 'nullable' ],
            'reference' => [ 'string', 'nullable', 'max:255' ],
            'notes' => 'string',
            'repair_status' => [ 'string', 'in:Fixed,Repairable,End of life' ],
            'next_steps' => [ 'string', 'in:More time needed,Professional help,Do it yourself', 'nullable' ],
            'spare_parts' => [ 'string', 'in:No,Manufacturer,Third party' ],
            'barrier' => [ 'string', 'nullable', 'in:Spare parts not available,Spare parts too expensive,No way to open the product,Repair information not available,Lack of equipment' ],
        ]);

        $eventid = $request->input('eventid');
        $category = $request->input('category');
        $item_type = $request->input('item_type');
        $brand = $request->input('brand');
        $model = $request->input('model');
        $age = $request->input('age');
        $age = $age ? $age : 0;
        $estimate = $request->input('estimate');
        $estimate = $estimate ? $estimate : 0;
        $problem = $request->input('problem');
        $notes = $request->input('notes');
        $reference = $request->input('reference');
        $repair_status = $request->input('repair_status');
        $barrierInput = $request->input('barrier');

        // Our database has a slightly complex structure for historical reasons, so we need to map some input
        // values to the underlying fields.  This keeps the API clean.
        //
        // There is mirror code in Resources\Device.
        $problem = $problem ? $problem : '';
        $spare_parts = Device::SPARE_PARTS_UNKNOWN;
        $parts_provider = NULL;
        $professional_help = 0;
        $more_time_needed = 0;
        $do_it_yourself = 0;
        $barrier = 0;

        switch ($repair_status) {
            case Device::REPAIR_STATUS_FIXED_STR:
                $repair_status = Device::REPAIR_STATUS_FIXED;
                break;
            case Device::REPAIR_STATUS_REPAIRABLE_STR:
                $repair_status = Device::REPAIR_STATUS_REPAIRABLE;
                break;
            case Device::REPAIR_STATUS_ENDOFLIFE_STR:
                $repair_status = Device::REPAIR_STATUS_ENDOFLIFE;
                break;
            default:
                $repair_status = 0;
                break;
        }

        if ($barrierInput) {
            // Look up the barrier.
            $barrierEnt = Barrier::firstOrFail()->where('barrier', $barrierInput)->get();
            $barrier = $barrierEnt->toArray()[0]['id'];

            if (!$barrier) {
                throw ValidationException::withMessages(['barrier' => ['Invalid barrier supplied']]);
            }
        }

        // We can provide next_steps and spare_parts for any status - this is for recording historical information.
        if ($request->has('next_steps')) {
            switch ($request->input('next_steps')) {
                case Device::NEXT_STEPS_MORE_TIME_NEEDED_STR:
                    $more_time_needed = 1;
                    break;
                case Device::NEXT_STEPS_PROFESSIONAL_HELP_STR:
                    $professional_help = 1;
                    break;
                case Device::NEXT_STEPS_DO_IT_YOURSELF_STR:
                    $do_it_yourself = 1;
                    break;
            }
        }

        if ($request->has('spare_parts')) {
            switch ($request->input('spare_parts')) {
                case Device::PARTS_PROVIDER_NO_STR:
                    $spare_parts = Device::SPARE_PARTS_NOT_NEEDED;
                    break;
                case Device::PARTS_PROVIDER_MANUFACTURER_STR:
                    $spare_parts = Device::SPARE_PARTS_NEEDED;

                    if ($repair_status != Device::REPAIR_STATUS_ENDOFLIFE) {
                        // If it is end of life we record that the parts are needed, but there is no provider.
                        $parts_provider = Device::PARTS_PROVIDER_MANUFACTURER;
                    }
                    break;
                case Device::PARTS_PROVIDER_THIRD_PARTY_STR:
                    $spare_parts = Device::SPARE_PARTS_NEEDED;

                    if ($repair_status != Device::REPAIR_STATUS_ENDOFLIFE) {
                        // If it is end of life we record that the parts are needed, but there is no provider.
                        $parts_provider = Device::PARTS_PROVIDER_THIRD_PARTY;
                    }
                    break;
            }
        }

        return [
            $eventid,
            $category,
            $item_type,
            $brand,
            $model,
            $age,
            $estimate,
            $problem,
            $notes,
            $repair_status,
            $spare_parts,
            $parts_provider,
            $professional_help,
            $more_time_needed,
            $do_it_yourself,
            $barrier,
            $reference
        ];
    }


    /**
     * @OA\Post(
     *      path="/api/v2/devices/{id}/images",
     *      operationId="uploadDeviceImagev2",
     *      tags={"Devices"},
     *      summary="Attach a completed tus upload as a device photo",
     *      description="Mirrors GroupMembershipController::uploadImagev2 and EventAttendanceController::uploadImagev2 (design §5 point 11: extend PR #868's tus pattern to device images too) - upload the file to /api/tus first, then attach it here by upload_key. Devices support multiple photos, so an upload never clears previous ones. Permission: userHasEditEventsDevicesPermission for the device's event.",
     *      security={{"apiToken":{}}},
     *      @OA\Parameter(name="id", required=true, in="path", @OA\Schema(type="integer")),
     *      @OA\RequestBody(
     *          required=true,
     *          @OA\JsonContent(
     *              @OA\Property(property="upload_key", type="string", description="Required unless `client_uuid` names a photo that was already attached."),
     *              @OA\Property(property="client_uuid", type="string", format="uuid", nullable=true, description="Made up by the caller. Sending the same value again for the same device answers as the first time and adds no second photo; for another device it is a 422 on `client_uuid`.")
     *          )
     *      ),
     *      @OA\Response(
     *          response=200,
     *          description="Image attached",
     *          @OA\JsonContent(@OA\Property(property="data", type="object",
     *              @OA\Property(property="image_url", type="string")
     *          ))
     *      ),
     *      @OA\Response(response=401, ref="#/components/responses/Unauthenticated"),
     *      @OA\Response(response=403, ref="#/components/responses/Forbidden"),
     *      @OA\Response(response=404, ref="#/components/responses/NotFound"),
     *      @OA\Response(response=422, ref="#/components/responses/ValidationError")
     * )
     */
    #[UserStory('As a Host, I can add a photo to a device, and sending the same photo twice (for example after a lost reply) adds it once', persona: 'Host', theme: 'Log & edit devices')]
    public function uploadImagev2(Request $request, $iddevices): JsonResponse
    {
        $user = $request->user();
        $device = Device::findOrFail($iddevices);

        if (!Fixometer::userHasEditEventsDevicesPermission($device->event, $user->id)) {
            abort(403);
        }

        $request->validate([
            'client_uuid' => 'nullable|uuid',
        ]);
        $clientUuid = $request->input('client_uuid');

        if (! $clientUuid) {
            return $this->attachDeviceImage($request, $device, null);
        }

        try {
            // The device row is locked so that two sends of one photo for one device run one after the other:
            // the second finds the first one's image.
            return DB::transaction(function () use ($request, $device, $clientUuid) {
                Device::whereKey($device->iddevices)->lockForUpdate()->first();

                $image = Images::where('client_uuid', $clientUuid)->first();

                if (! $image) {
                    return $this->attachDeviceImage($request, $device, $clientUuid);
                }

                // The first attempt's upload key is gone, so it is not validated here.  The new upload a repeat
                // carries is not wanted any more.
                $this->discardTusUpload($request->input('upload_key'));

                return response()->json([
                    'data' => [
                        'image_url' => url('/uploads/mid_'.$this->imageForThisDevice($image, $device)->path),
                    ],
                ]);
            });
        } catch (QueryException $e) {
            // Another device's send of the same client_uuid committed first.
            if (! $this->isDuplicateKey($e)) {
                throw $e;
            }

            throw ValidationException::withMessages([
                'client_uuid' => [__('devices.client_uuid_other_device')],
            ]);
        }
    }

    /**
     * An image that already carries a client_uuid counts as done for this device if it is attached to it,
     * or is attached to no device at all: the photo was removed from this device afterwards (only this endpoint
     * sets a client_uuid, and the device here has passed the permission check).  An image that is attached to
     * other devices only was sent for one of those, which is a mistake.
     */
    private function imageForThisDevice(Images $image, Device $device): Images
    {
        $attachedTo = Xref::where('object', $image->idimages)
            ->where('object_type', env('TBL_IMAGES'))
            ->where('reference_type', env('TBL_DEVICES'))
            ->pluck('reference');

        if ($attachedTo->isNotEmpty() && ! $attachedTo->contains($device->iddevices)) {
            throw ValidationException::withMessages([
                'client_uuid' => [__('devices.client_uuid_other_device')],
            ]);
        }

        return $image;
    }

    private function attachDeviceImage(Request $request, Device $device, ?string $clientUuid): JsonResponse
    {
        $validated = $request->validate([
            'upload_key' => 'required|string',
        ]);

        $filePath = EventAttendanceController::validatedTusFilePath($validated['upload_key'], 'devices');

        $file = new \FixometerFile();
        // $clear=false: devices support multiple photos, unlike a group/profile picture.
        $filename = $file->uploadLocalFile($filePath, 'image', $device->iddevices, env('TBL_DEVICES'), false, true, false);

        $this->discardTusUpload($validated['upload_key'], $filePath);

        if (! $filename) {
            throw ValidationException::withMessages([
                'upload_key' => [__('devices.image_upload_error')],
            ]);
        }

        if ($clientUuid) {
            // FixometerFile names the file but does not return the row, and its signatures are shared with other
            // callers, so find the row it just made by that name.
            Images::where('path', $filename)->orderByDesc('idimages')->limit(1)->update(['client_uuid' => $clientUuid]);
        }

        return response()->json([
            'data' => [
                'image_url' => url('/uploads/mid_'.$filename),
            ],
        ]);
    }

    /**
     * Remove a tus upload and its cache entry.  Does nothing for a key that is not (or no longer) there.
     */
    private function discardTusUpload(mixed $uploadKey, ?string $filePath = null): void
    {
        // Mixed: a repeat's key is not validated, and a malformed one (an array) must not fail the repeat.
        if (! is_string($uploadKey) || $uploadKey === '') {
            return;
        }

        $cache = Tus::buildCache();
        $filePath = $filePath ?? ($cache->get($uploadKey, true)['file_path'] ?? null);
        $cache->delete($uploadKey);

        if ($filePath) {
            @unlink($filePath);
        }
    }

    /**
     * @OA\Delete(
     *      path="/api/v2/devices/{id}/images/{idimages}",
     *      operationId="deleteDeviceImagev2",
     *      tags={"Devices"},
     *      summary="Detach a photo from a device",
     *      security={{"apiToken":{}}},
     *      @OA\Parameter(name="id", required=true, in="path", @OA\Schema(type="integer")),
     *      @OA\Parameter(name="idimages", description="The xref id linking the image to the device", required=true, in="path", @OA\Schema(type="integer")),
     *      @OA\Response(
     *          response=200,
     *          description="Deleted",
     *          @OA\JsonContent(@OA\Property(property="data", type="object",
     *              @OA\Property(property="deleted", type="boolean")
     *          ))
     *      ),
     *      @OA\Response(response=401, ref="#/components/responses/Unauthenticated"),
     *      @OA\Response(response=403, ref="#/components/responses/Forbidden"),
     *      @OA\Response(response=404, ref="#/components/responses/NotFound")
     * )
     */
    #[UserStory('As a Host, I can remove a photo from a device', persona: 'Host', theme: 'Log & edit devices')]
    public function deleteImagev2(Request $request, $iddevices, $idimages): JsonResponse
    {
        $user = $request->user();
        $device = Device::findOrFail($iddevices);

        if (!Fixometer::userHasEditEventsDevicesPermission($device->event, $user->id)) {
            abort(403);
        }

        $xref = Xref::where('idxref', $idimages)
            ->where('reference', $device->iddevices)
            ->where('reference_type', env('TBL_DEVICES'))
            ->first();

        if (! $xref) {
            abort(404, 'Image not found for this device.');
        }

        $xref->delete();

        return response()->json(['data' => ['deleted' => true]]);
    }

    /**
     * @OA\Get(
     *      path="/api/v2/devices/options",
     *      operationId="getDeviceOptionsv2",
     *      tags={"Devices"},
     *      summary="Hard-coded device option lists: barriers, spare parts, next steps",
     *      description="Item-type autocomplete/category suggestion is GET /api/v2/items and brands is GET /api/v2/brands (both already exist and are reused, not duplicated here). spare_parts/next_steps have no table - hard-coded the same way Device::REPAIR_STATUS_*_STR constants already are.",
     *      @OA\Response(
     *          response=200,
     *          description="Successful operation",
     *          @OA\JsonContent(@OA\Property(property="data", type="object",
     *              @OA\Property(property="barriers", type="array", @OA\Items(
     *                  @OA\Property(property="id", type="integer"),
     *                  @OA\Property(property="name", type="string")
     *              )),
     *              @OA\Property(property="spare_parts", type="array", @OA\Items(type="string")),
     *              @OA\Property(property="next_steps", type="array", @OA\Items(type="string"))
     *          ))
     *      )
     * )
     */
    #[UserStory('As a Restarter, I can choose from standard barrier, spare-part and next-step options when logging a device', persona: 'Restarter', theme: 'Log & edit devices')]
    public function optionsv2(): JsonResponse
    {
        return response()->json([
            'data' => [
                'barriers' => Barrier::all()->map(fn ($b) => ['id' => $b->id, 'name' => $b->barrier])->values()->all(),
                'spare_parts' => [
                    Device::PARTS_PROVIDER_NO_STR,
                    Device::PARTS_PROVIDER_MANUFACTURER_STR,
                    Device::PARTS_PROVIDER_THIRD_PARTY_STR,
                ],
                'next_steps' => [
                    Device::NEXT_STEPS_MORE_TIME_NEEDED_STR,
                    Device::NEXT_STEPS_PROFESSIONAL_HELP_STR,
                    Device::NEXT_STEPS_DO_IT_YOURSELF_STR,
                ],
            ],
        ]);
    }

    /**
     * @OA\Get(
     *      path="/api/v2/devices",
     *      operationId="listDevicesv2",
     *      tags={"Devices"},
     *      summary="List/search devices, paginated",
     *      description="v2 equivalent of GET /api/devices/{page}/{size}. Both use ApiController::devicesQuery(), so they filter, join and sort identically; powered is optional (absent means both), status accepts Fixed/Repairable/End of life or 1/2/3, to_date is inclusive and events that have been deleted are excluded.",
     *      @OA\Parameter(name="page", in="query", @OA\Schema(type="integer", default=1)),
     *      @OA\Parameter(name="size", in="query", @OA\Schema(type="integer", default=20)),
     *      @OA\Parameter(name="sortBy", in="query", @OA\Schema(type="string", default="event_date")),
     *      @OA\Parameter(name="sortDesc", in="query", @OA\Schema(type="string", default="DESC")),
     *      @OA\Parameter(name="powered", in="query", @OA\Schema(type="string")),
     *      @OA\Parameter(name="category", in="query", @OA\Schema(type="integer")),
     *      @OA\Parameter(name="brand", in="query", @OA\Schema(type="string")),
     *      @OA\Parameter(name="model", in="query", @OA\Schema(type="string")),
     *      @OA\Parameter(name="item_type", in="query", @OA\Schema(type="string")),
     *      @OA\Parameter(name="status", in="query", @OA\Schema(type="string")),
     *      @OA\Parameter(name="comments", in="query", @OA\Schema(type="string")),
     *      @OA\Parameter(name="wiki", in="query", @OA\Schema(type="boolean")),
     *      @OA\Parameter(name="group", in="query", @OA\Schema(type="string")),
     *      @OA\Parameter(name="from_date", in="query", @OA\Schema(type="string")),
     *      @OA\Parameter(name="to_date", in="query", @OA\Schema(type="string")),
     *      @OA\Response(
     *          response=200,
     *          description="Successful operation",
     *          @OA\JsonContent(@OA\Property(property="data", type="object",
     *              @OA\Property(property="count", type="integer"),
     *              @OA\Property(property="items", type="array", @OA\Items(ref="#/components/schemas/Device"))
     *          ))
     *      )
     * )
     */
    #[UserStory('As a Restarter, I can browse and search the devices logged across events', persona: 'Restarter', theme: 'Browse devices')]
    public function listDevicesv2(Request $request): JsonResponse
    {
        $page = max(1, (int) $request->input('page', 1));
        $size = max(1, (int) $request->input('size', 20));

        // The same query as the v1 list and the filtered download, so the three always agree.  The sort column is
        // whitelisted there; anything unknown falls back to most recent event first.
        $query = ApiController::devicesQuery($request);

        // Count without the ORDER BY: it cannot change the total, and it stops MySQL sorting the whole joined set
        // just to count it.
        $count = (clone $query)->reorder()->count();

        $items = $query->skip(($page - 1) * $size)
            ->take($size)
            ->get();

        // Batch-load device images to avoid N+1 per device.
        $device_ids = $items->pluck('iddevices')->toArray();
        $allImages = (new \FixometerFile)->findImagesForMany(env('TBL_DEVICES'), $device_ids);
        foreach ($items as $item) {
            $item->preloadedImages = $allImages[$item->iddevices] ?? [];
        }

        $item_data = [];
        foreach ($items as $item) {
            $item_data[] = (new \App\Http\Resources\Device($item))->resolve();
        }

        return response()->json([
            'data' => [
                'count' => $count,
                'items' => $item_data,
            ],
        ]);
    }

    /**
     * @OA\Get(
     *      path="/api/v2/stats/latest-repaired-event",
     *      operationId="getLatestRepairedEventv2",
     *      tags={"Devices"},
     *      summary="Most recent finished event with at least one repaired device",
     *      description="Public. Mirrors the inline query in the legacy DeviceController::index() (fixometer home page banner) - Party::with('theGroup')->hasDevicesRepaired(1)->eventHasFinished()->orderBy('event_start_utc','DESC')->first().",
     *      @OA\Response(
     *          response=200,
     *          description="Successful operation",
     *          @OA\JsonContent(@OA\Property(property="data", type="object", nullable=true,
     *              @OA\Property(property="id", type="integer"),
     *              @OA\Property(property="waste_prevented", type="number"),
     *              @OA\Property(property="group", ref="#/components/schemas/GroupSummary")
     *          ))
     *      )
     * )
     */
    #[UserStory('As a Guest, I can see the most recent event with a repaired device', persona: 'Guest', theme: 'Browse devices')]
    public function latestRepairedEventv2(): JsonResponse
    {
        $event = Party::with('theGroup')
            ->hasDevicesRepaired(1)
            ->eventHasFinished()
            ->orderBy('event_start_utc', 'DESC')
            ->first();

        if (! $event) {
            return response()->json(['data' => null]);
        }

        return response()->json([
            'data' => [
                'id' => $event->idevents,
                'waste_prevented' => $event->waste_prevented,
                'group' => \App\Http\Resources\GroupSummary::make($event->theGroup),
            ],
        ]);
    }
}