<?php

namespace App\Http\Controllers\API;

use App\Attributes\Feature;
use App\Attributes\NoStory;
use App\Http\Controllers\Controller;
use App\Services\UsageLog;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Carbon;

#[Feature('Platform', description: 'Platform-wide statistics and public impact data')]
class UsageController extends Controller
{
    public const MAX_EVENTS = 50;

    public const MAX_BODY_BYTES = 65536;

    public const MAX_VALUE = 500;

    // The client's list of fields and whether what is typed into them is
    // recorded (config restarters.usage_logging.field_list, which is
    // client/app/utils/usageFields.json). The server keeps a value only for a
    // field listed as recorded there, so it is the gate, not just the client.
    // The file ships in the Fly image with the rest of client/app; if it is
    // missing, no value is kept.

    // Bytes of typed values left in this request's batch and in the current
    // event (config restarters.usage_logging.max_value_bytes_per_*).
    private int $batchBytesLeft = 0;

    private int $eventBytesLeft = 0;

    // The field list read into key => recorded, once per request.
    private ?array $fieldList = null;

    private const TYPES = ['page_view', 'click', 'change', 'submit'];

    // Parts of a field name that mark it as private whatever the client sent:
    // its value is dropped. Matched anywhere in the name, so 'mail' catches
    // email, e-mail and useremail. The client's own list
    // (client/app/utils/usageFields.json) decides which fields send a value at
    // all; this is the backstop. Must match privateKeyParts in that file,
    // which UsageLoggingTest checks, along with that no field the client
    // marks as public is caught.
    public const PRIVATE_KEY_PARTS = ['pass', 'pwd', 'mail', 'phone', 'tel', 'mobile', 'contact', 'gender', 'sex', 'birth', 'dob', 'invite', 'honeypot', 'token', 'secret'];

    // An email address, including written with spaces around the @, as (at),
    // [at] or {at}, or with a fullwidth or small @. Same as the client's EMAIL.
    private const EMAIL = '/[^\s@＠﹫()\[\]{}]+\s*(?:[@＠﹫]|[(\[{]\s*at\s*[)\]}])\s*[^\s@＠﹫]+/iu';

    // Six or more digits, counted across spaces, dots, dashes, slashes,
    // brackets and plus signs, so phone numbers however they are written.
    private const LONG_NUMBER = '/\+?\d(?:[\s.\-\/()+]*\d){5,}/u';

    // A whole value that is a date, a time or a coordinate (at most 8
    // decimals) is kept as it is: LONG_NUMBER would blank it.
    private const DATE_TIME_OR_COORDINATE = '/^(\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2})?)?|\d{2}:\d{2}(:\d{2})?|-?\d{1,3}\.\d{1,8})$/';

    // A route pattern or link path, e.g. /group/view/:id(); or, for a link
    // off the site, external:<host>.
    private const PATH = '/^\/[A-Za-z0-9\/_:\-\.\(\)\[\]]{0,127}$/';

    private const EXTERNAL = '/^external:[a-z0-9\.\-]{1,100}$/';

    // Element ids, data-testid values, component and field names.
    private const NAME = '/^[A-Za-z0-9_\-:\.\[\]]{1,64}$/';

    private const TAG = '/^[a-z][a-z0-9\-]{0,15}$/';

    /**
     * @OA\Post(
     *      path="/api/v2/usage/events",
     *      operationId="usageEventsv2",
     *      tags={"Usage"},
     *      summary="Record page views, clicks, field changes and form submits for usage logging",
     *      description="Sent by the client only for visitors who said yes to analytics, with their browser session id in the X-Session-ID header. Without that header, or while usage logging is switched off, the events are dropped. Only the fields listed here are kept, each checked against a narrow pattern. What was typed into a field is kept only for a field listed as recorded in client/app/utils/usageFields.json (fields that other members or the public can see anyway), and never for a field whose name contains a word marking it as private (password, mail, phone, tel, contact, gender, birth, invite and the like). Values are cut to 500 characters, and at most 2KB of values are kept from one event and 16KB from one batch. Email addresses, however written, and runs of 6 or more digits, however separated, are blanked. Rate-limited per visitor.",
     *      @OA\Parameter(
     *          name="X-Session-ID",
     *          in="header",
     *          required=false,
     *          description="The visitor's browser session id (a UUID). Sent only with analytics consent.",
     *          @OA\Schema(type="string", format="uuid")
     *      ),
     *      @OA\RequestBody(
     *          required=true,
     *          @OA\JsonContent(
     *              required={"events"},
     *              @OA\Property(
     *                  property="events",
     *                  type="array",
     *                  minItems=1,
     *                  maxItems=50,
     *                  @OA\Items(
     *                      type="object",
     *                      required={"type"},
     *                      @OA\Property(property="type", type="string", enum={"page_view", "click", "change", "submit"}),
     *                      @OA\Property(property="at", type="string", format="date-time", description="When it happened in the browser"),
     *                      @OA\Property(property="page", type="string", example="/group/view/:id()", description="Route pattern of the page"),
     *                      @OA\Property(property="route_name", type="string", example="group-view-id"),
     *                      @OA\Property(property="from_page", type="string", description="page_view only: the route pattern navigated from"),
     *                      @OA\Property(property="target", type="object", description="click only: the element clicked",
     *                          @OA\Property(property="tag", type="string", example="button"),
     *                          @OA\Property(property="testid", type="string"),
     *                          @OA\Property(property="id", type="string"),
     *                          @OA\Property(property="role", type="string"),
     *                          @OA\Property(property="component", type="string"),
     *                          @OA\Property(property="label", type="string", description="Button text or aria-label, at most 64 characters"),
     *                          @OA\Property(property="href", type="string", description="Link path, or external:<host>")
     *                      ),
     *                      @OA\Property(property="form", type="object", description="submit only: the form",
     *                          @OA\Property(property="testid", type="string"),
     *                          @OA\Property(property="id", type="string"),
     *                          @OA\Property(property="name", type="string"),
     *                          @OA\Property(property="component", type="string")
     *                      ),
     *                      @OA\Property(property="fields", type="array", description="submit only: names of the fields that were filled in", @OA\Items(type="string")),
     *                      @OA\Property(property="values", type="object", description="submit only: what was typed into the public fields, by field name, at most 500 characters each", additionalProperties=true),
     *                      @OA\Property(property="field", type="string", description="change only: the field's name"),
     *                      @OA\Property(property="filled", type="boolean", description="change only: whether the field now holds something"),
     *                      @OA\Property(property="value", type="string", nullable=true, description="change only: what the public field now holds, at most 500 characters")
     *                  )
     *              )
     *          )
     *      ),
     *      @OA\Response(response=204, description="Accepted (or dropped)"),
     *      @OA\Response(response=413, description="Body larger than 64KB"),
     *      @OA\Response(response=422, ref="#/components/responses/ValidationError"),
     *      @OA\Response(response=429, ref="#/components/responses/TooManyRequests")
     * )
     */
    #[NoStory(reason: 'Usage logging intake for the team, not something a user does')]
    public function eventsv2(Request $request, UsageLog $log): Response
    {
        if (strlen($request->getContent()) > self::MAX_BODY_BYTES) {
            return response()->noContent(413);
        }

        $request->validate([
            'events' => 'required|array|min:1|max:'.self::MAX_EVENTS,
            'events.*' => 'array',
        ]);

        $sessionId = UsageLog::sessionId($request);

        // No session id means no analytics consent: keep nothing.
        if (! $log->enabled() || ! $sessionId) {
            return response()->noContent();
        }

        $user = rescue(fn () => auth('sanctum')->user(), null, false);
        $this->batchBytesLeft = (int) config('restarters.usage_logging.max_value_bytes_per_batch');

        foreach ($request->input('events') as $event) {
            $this->eventBytesLeft = (int) config('restarters.usage_logging.max_value_bytes_per_event');
            $clean = $this->clean($event);

            if ($clean) {
                $clean['session_id'] = $sessionId;
                $clean['user_id'] = $user ? (int) $user->id : null;
                $log->write('client', $clean['type'], $clean);
            }
        }

        return response()->noContent();
    }

    /**
     * Keep only the known fields, each only if it matches its pattern.
     */
    private function clean(array $event): ?array
    {
        $type = $event['type'] ?? null;

        if (! in_array($type, self::TYPES, true)) {
            return null;
        }

        $clean = [
            'type' => $type,
            'client_at' => $this->timestamp($event['at'] ?? null),
            'page' => $this->path($event['page'] ?? null),
            'route_name' => $this->match($event['route_name'] ?? null, self::NAME),
        ];

        if ($type === 'page_view') {
            $clean['from_page'] = $this->path($event['from_page'] ?? null);
        } elseif ($type === 'change') {
            $field = $this->match($event['field'] ?? null, self::NAME);

            if (! $field) {
                return null;
            }

            $clean['field'] = $field;
            $clean['filled'] = (bool) ($event['filled'] ?? false);
            $clean['value'] = $this->keptValue($field, $event['value'] ?? null);
        } elseif ($type === 'click') {
            $target = is_array($event['target'] ?? null) ? $event['target'] : [];
            $clean['target'] = [
                'tag' => $this->match($target['tag'] ?? null, self::TAG),
                'testid' => $this->match($target['testid'] ?? null, self::NAME),
                'id' => $this->match($target['id'] ?? null, self::NAME),
                'role' => $this->match($target['role'] ?? null, self::NAME),
                'component' => $this->match($target['component'] ?? null, self::NAME),
                'label' => $this->label($target['label'] ?? null),
                'href' => $this->href($target['href'] ?? null),
            ];
        } else {
            $form = is_array($event['form'] ?? null) ? $event['form'] : [];
            $clean['form'] = [
                'testid' => $this->match($form['testid'] ?? null, self::NAME),
                'id' => $this->match($form['id'] ?? null, self::NAME),
                'name' => $this->match($form['name'] ?? null, self::NAME),
                'component' => $this->match($form['component'] ?? null, self::NAME),
            ];
            $fields = is_array($event['fields'] ?? null) ? $event['fields'] : [];
            $clean['fields'] = array_values(array_unique(array_filter(
                array_map(fn ($f) => $this->match($f, self::NAME), array_slice($fields, 0, self::MAX_EVENTS))
            )));

            $values = [];

            foreach (array_slice(is_array($event['values'] ?? null) ? $event['values'] : [], 0, self::MAX_EVENTS, true) as $field => $value) {
                $field = $this->match((string) $field, self::NAME);
                $value = $field ? $this->keptValue($field, $value) : null;

                if ($value !== null) {
                    $values[$field] = $value;
                }
            }

            $clean['values'] = (object) $values;
        }

        return $clean;
    }

    /**
     * fieldValue(), dropped once the event's or the batch's bytes of values
     * are used up, so one request can't fill the disk.
     */
    private function keptValue(string $field, $value): ?string
    {
        $value = $this->fieldValue($field, $value);

        if ($value === null) {
            return null;
        }

        $bytes = strlen($value);

        if ($bytes > $this->eventBytesLeft || $bytes > $this->batchBytesLeft) {
            return null;
        }

        $this->eventBytesLeft -= $bytes;
        $this->batchBytesLeft -= $bytes;

        return $value;
    }

    /**
     * What was typed into a field, or null: only for a field the field list
     * says is recorded, never for a private field, never anything but a string,
     * number or true/false, cut to 500 characters with email addresses and
     * long numbers blanked.
     */
    private function fieldValue(string $field, $value): ?string
    {
        if (self::privateField($field) || ! $this->recordedField($field)) {
            return null;
        }

        if (is_bool($value)) {
            $value = $value ? 'true' : 'false';
        }

        if (! is_string($value) && ! is_int($value) && ! is_float($value)) {
            return null;
        }

        $value = trim(preg_replace('/[\p{Cc}\p{Cf}]+/u', ' ', (string) $value) ?? '');

        if (! preg_match(self::DATE_TIME_OR_COORDINATE, $value)) {
            $value = $this->scrub($value);
        }

        return $value === '' ? null : mb_substr($value, 0, self::MAX_VALUE);
    }

    /**
     * Whether a field's name marks it as private (see PRIVATE_KEY_PARTS).
     */
    #[NoStory(reason: 'Helper shared with UsageLoggingTest, not a route')]
    public static function privateField(string $field): bool
    {
        $field = strtolower($field);

        foreach (self::PRIVATE_KEY_PARTS as $part) {
            if (str_contains($field, $part)) {
                return true;
            }
        }

        return false;
    }

    /**
     * Whether the field list lists the field as recorded: its own entry, else the
     * longest key ending in * that it starts with, as the client decides.
     */
    private function recordedField(string $field): bool
    {
        if ($this->fieldList === null) {
            $this->fieldList = [];
            $list = json_decode((string) @file_get_contents((string) config('restarters.usage_logging.field_list')), true);

            foreach (is_array($list) ? ($list['fields'] ?? []) : [] as $group) {
                foreach ($group['fields'] ?? [] as $key) {
                    $this->fieldList[$key] = ($group['record'] ?? false) === true;
                }
            }
        }

        if (array_key_exists($field, $this->fieldList)) {
            return $this->fieldList[$field];
        }

        $recorded = false;
        $longest = -1;

        foreach ($this->fieldList as $key => $record) {
            $prefix = substr($key, 0, -1);

            if (str_ends_with($key, '*') && str_starts_with($field, $prefix) && strlen($prefix) > $longest) {
                $recorded = $record;
                $longest = strlen($prefix);
            }
        }

        return $recorded;
    }

    private function scrub(string $value): string
    {
        $value = preg_replace(self::EMAIL, '[email]', $value) ?? '';

        return preg_replace(self::LONG_NUMBER, '[number]', $value) ?? '';
    }

    private function match($value, string $pattern): ?string
    {
        return is_string($value) && preg_match($pattern, $value) ? $value : null;
    }

    private function timestamp($value): ?string
    {
        if (! is_string($value) || strlen($value) > 40) {
            return null;
        }

        try {
            return Carbon::parse($value)->utc()->format('Y-m-d\TH:i:s.v\Z');
        } catch (\Throwable) {
            return null;
        }
    }

    /**
     * A path with any query or fragment cut off, and numbers in it replaced,
     * so /group/view/123?x=1 is kept as /group/view/:n.
     */
    private function path($value): ?string
    {
        if (! is_string($value)) {
            return null;
        }

        $value = preg_replace('/[?#].*$/s', '', $value);
        $value = preg_replace('#/\d+(?=/|$)#', '/:n', $value);

        return $this->match($value, self::PATH);
    }

    private function href($value): ?string
    {
        return $this->match($value, self::EXTERNAL) ?? $this->path($value);
    }

    /**
     * Button text or an aria-label. Email addresses and long numbers are
     * replaced in case one ever appears in a label, and it is cut to 64
     * characters.
     */
    private function label($value): ?string
    {
        if (! is_string($value)) {
            return null;
        }

        $value = preg_replace('/[\p{Cc}\p{Cf}]+/u', ' ', $value) ?? '';
        $value = trim(preg_replace('/\s+/u', ' ', $this->scrub($value)));

        return $value === '' ? null : mb_substr($value, 0, 64);
    }
}
