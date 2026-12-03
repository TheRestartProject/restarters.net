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

    private const TYPES = ['page_view', 'click', 'submit'];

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
     *      summary="Record page views, clicks and form submits for usage logging",
     *      description="Sent by the client only for visitors who said yes to analytics, with their browser session id in the X-Session-ID header. Without that header, or while usage logging is switched off, the events are dropped. Only the fields listed here are kept, each checked against a narrow pattern; anything else, including what was typed into a form, is discarded. Rate-limited per visitor.",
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
     *                      @OA\Property(property="type", type="string", enum={"page_view", "click", "submit"}),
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
     *                      @OA\Property(property="fields", type="array", description="submit only: names of the fields that were filled in, never their values", @OA\Items(type="string"))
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

        foreach ($request->input('events') as $event) {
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
        }

        return $clean;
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
        $value = preg_replace('/\S+@\S+/u', '[email]', $value);
        $value = preg_replace('/\d[\d\s\-]{4,}\d/u', '[number]', $value);
        $value = trim(preg_replace('/\s+/u', ' ', $value));

        return $value === '' ? null : mb_substr($value, 0, 64);
    }
}
