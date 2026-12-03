<?php

namespace Tests\Feature\Usage;

use App\User;
use Illuminate\Support\Facades\File;
use Illuminate\Support\Str;
use Tests\TestCase;

/**
 * Usage logging: POST /api/v2/usage/events (browser events) and the
 * RecordApiUsage middleware (one line per API request), both writing JSON
 * lines for Alloy to ship to Loki.
 */
class UsageLoggingTest extends TestCase
{
    private string $dir;

    protected function setUp(): void
    {
        parent::setUp();

        $this->dir = sys_get_temp_dir().'/usage-log-test-'.Str::random(8);
        config([
            'restarters.features.usage_logging' => true,
            'restarters.usage_logging.path' => $this->dir,
        ]);
    }

    protected function tearDown(): void
    {
        File::deleteDirectory($this->dir);

        parent::tearDown();
    }

    /**
     * Every line written for a source, decoded.
     */
    private function lines(string $source): array
    {
        $lines = [];

        foreach (glob($this->dir.'/'.$source.'-*.log') ?: [] as $file) {
            foreach (file($file, FILE_IGNORE_NEW_LINES | FILE_SKIP_EMPTY_LINES) as $line) {
                $lines[] = json_decode($line, true);
            }
        }

        return $lines;
    }

    private function raw(): string
    {
        $text = '';

        foreach (glob($this->dir.'/*.log') ?: [] as $file) {
            $text .= file_get_contents($file);
        }

        return $text;
    }

    private function sampleEvents(): array
    {
        return [
            [
                'type' => 'page_view',
                'at' => '2026-12-03T10:00:00.123Z',
                'page' => '/group/view/:id()',
                'route_name' => 'group-view-id',
                'from_page' => '/dashboard',
            ],
            [
                'type' => 'click',
                'at' => '2026-12-03T10:00:01.000Z',
                'page' => '/group/view/:id()',
                'target' => [
                    'tag' => 'button',
                    'testid' => 'group-join',
                    'component' => 'GroupActions',
                    'label' => 'Email jane.doe@example.org or call 07700 900123',
                    'href' => '/group/view/42?token=abc#top',
                    'value' => 'typed-secret-value',
                ],
                'ip' => '10.1.2.3',
            ],
            [
                'type' => 'submit',
                'page' => '/user/register',
                'form' => ['testid' => 'register-form', 'action' => 'https://evil.example'],
                'fields' => ['name', 'email', 'name', '<script>', 'x'.str_repeat('y', 80)],
                'values' => ['name' => 'typed-secret-value'],
            ],
        ];
    }

    private function postEvents(array $events, array $headers = [])
    {
        return $this->withHeaders($headers)->postJson('/api/v2/usage/events', ['events' => $events]);
    }

    public function testEventsWithoutASessionIdAreDropped(): void
    {
        // No X-Session-ID means the visitor has not said yes to analytics.
        $this->postEvents($this->sampleEvents())->assertNoContent();

        $this->assertSame([], $this->lines('client'));
    }

    public function testEventsWithAMalformedSessionIdAreDropped(): void
    {
        $this->postEvents($this->sampleEvents(), ['X-Session-ID' => 'jane@example.org'])->assertNoContent();

        $this->assertSame([], $this->lines('client'));
    }

    public function testNothingIsWrittenWhenSwitchedOff(): void
    {
        config(['restarters.features.usage_logging' => false]);

        $this->postEvents($this->sampleEvents(), ['X-Session-ID' => (string) Str::uuid()])->assertNoContent();
        $this->getJson('/api/timezones')->assertOk();

        $this->assertDirectoryDoesNotExist($this->dir);
    }

    public function testEventsAreWrittenWithOnlyTheKnownFields(): void
    {
        $user = User::factory()->create();
        $token = $user->createToken('spa')->plainTextToken;
        $session = strtoupper((string) Str::uuid());

        $this->postEvents($this->sampleEvents(), [
            'X-Session-ID' => $session,
            'Authorization' => 'Bearer '.$token,
        ])->assertNoContent();

        $lines = $this->lines('client');
        $this->assertCount(3, $lines);

        foreach ($lines as $line) {
            $this->assertSame('restarters', $line['labels']['app']);
            $this->assertSame('client', $line['labels']['source']);
            $this->assertSame(strtolower($session), $line['message']['session_id']);
            $this->assertSame($user->id, $line['message']['user_id']);
        }

        [$view, $click, $submit] = array_column($lines, 'message');

        $this->assertSame('page_view', $lines[0]['labels']['event_type']);
        $this->assertSame('/group/view/:id()', $view['page']);
        $this->assertSame('/dashboard', $view['from_page']);
        $this->assertSame('2026-12-03T10:00:00.123Z', $view['client_at']);

        $this->assertSame('click', $click['type']);
        $this->assertSame('button', $click['target']['tag']);
        $this->assertSame('group-join', $click['target']['testid']);
        // Email addresses and long numbers never reach the log, even in a label.
        $this->assertSame('Email [email] or call [number]', $click['target']['label']);
        // A link is kept as its path, with numbers and the query cut out.
        $this->assertSame('/group/view/:n', $click['target']['href']);
        $this->assertArrayNotHasKey('value', $click['target']);
        $this->assertArrayNotHasKey('ip', $click);

        $this->assertSame('submit', $submit['type']);
        $this->assertSame('register-form', $submit['form']['testid']);
        $this->assertArrayNotHasKey('action', $submit['form']);
        // Field names only, each once, and only ones that look like names.
        $this->assertSame(['name', 'email'], $submit['fields']);
        $this->assertArrayNotHasKey('values', $submit);

        $raw = $this->raw();
        $this->assertStringNotContainsString('typed-secret-value', $raw);
        $this->assertStringNotContainsString('jane.doe', $raw);
        $this->assertStringNotContainsString('10.1.2.3', $raw);
        $this->assertStringNotContainsString('token=abc', $raw);
        $this->assertStringNotContainsString($token, $raw);
    }

    public function testEventsFromAGuestHaveNoUserId(): void
    {
        // A form post rather than JSON, and through TestCase::post, which checks
        // the response against the OpenAPI spec.
        $this->post('/api/v2/usage/events', ['events' => [['type' => 'page_view', 'page' => '/']]], [
            'X-Session-ID' => (string) Str::uuid(),
        ])->assertNoContent();

        $lines = $this->lines('client');
        $this->assertCount(1, $lines);
        $this->assertNull($lines[0]['message']['user_id']);
    }

    public function testUnknownEventTypesAndBadValuesAreDropped(): void
    {
        $this->postEvents([
            ['type' => 'keystroke', 'key' => 'a'],
            ['type' => 'page_view', 'page' => 'javascript:alert(1)', 'route_name' => 'a b', 'at' => 'yesterday-ish but much too long to be a date'],
        ], ['X-Session-ID' => (string) Str::uuid()])->assertNoContent();

        $lines = $this->lines('client');
        $this->assertCount(1, $lines);
        $this->assertNull($lines[0]['message']['page']);
        $this->assertNull($lines[0]['message']['route_name']);
        $this->assertNull($lines[0]['message']['client_at']);
    }

    public function testBatchesMustBeAListOfAtMostFiftyEvents(): void
    {
        // Let the 422s come back as responses.
        $this->withExceptionHandling();
        $headers = ['X-Session-ID' => (string) Str::uuid()];

        $this->postEvents(array_fill(0, 51, ['type' => 'page_view', 'page' => '/']), $headers)->assertStatus(422);
        $this->withHeaders($headers)->postJson('/api/v2/usage/events', [])->assertStatus(422);
        $this->withHeaders($headers)->postJson('/api/v2/usage/events', ['events' => 'page_view'])->assertStatus(422);

        $this->postEvents(array_fill(0, 50, ['type' => 'page_view', 'page' => '/']), $headers)->assertNoContent();
        $this->assertCount(50, $this->lines('client'));
    }

    public function testBodiesOver64KbAreRefused(): void
    {
        $this->postEvents(
            [['type' => 'page_view', 'page' => '/', 'padding' => str_repeat('x', 70000)]],
            ['X-Session-ID' => (string) Str::uuid()]
        )->assertStatus(413);

        $this->assertSame([], $this->lines('client'));
    }

    public function testBatchesAreRateLimitedPerVisitor(): void
    {
        // Let the 429 come back as a response.
        $this->withExceptionHandling();
        config(['restarters.usage_logging.batches_per_minute' => 2]);
        $headers = ['X-Session-ID' => (string) Str::uuid()];
        $events = [['type' => 'page_view', 'page' => '/']];

        $this->postEvents($events, $headers)->assertNoContent();
        $this->postEvents($events, $headers)->assertNoContent();
        $this->postEvents($events, $headers)->assertStatus(429);

        // Another browser on the same address, say at a venue's wifi, has its own allowance.
        $this->postEvents($events, ['X-Session-ID' => (string) Str::uuid()])->assertNoContent();

        $this->assertCount(3, $this->lines('client'));
    }

    public function testMakingUpSessionIdsDoesNotLiftTheLimitForAnAddress(): void
    {
        $this->withExceptionHandling();
        config(['restarters.usage_logging.batches_per_minute' => 1]);
        $events = [['type' => 'page_view', 'page' => '/']];

        // Ten times the per-session limit from one address, then no more.
        for ($i = 0; $i < 10; $i++) {
            $this->postEvents($events, ['X-Session-ID' => (string) Str::uuid()])->assertNoContent();
        }

        $this->postEvents($events, ['X-Session-ID' => (string) Str::uuid()])->assertStatus(429);
        $this->assertCount(10, $this->lines('client'));
    }

    public function testApiRequestsAreLoggedByRouteWithoutIdsTokensOrAddresses(): void
    {
        $this->getJson('/api/timezones?api_token=secret-token-value')->assertOk();
        $this->getJson('/api/group/987654/stats');

        $lines = $this->lines('api');
        $this->assertCount(2, $lines);

        $this->assertSame('api', $lines[0]['labels']['source']);
        $this->assertSame('request', $lines[0]['labels']['event_type']);
        $this->assertSame('/api/timezones', $lines[0]['message']['route']);
        $this->assertSame('GET', $lines[0]['message']['method']);
        $this->assertSame('GET', $lines[0]['message']['wire_method']);
        $this->assertSame(200, $lines[0]['message']['status']);
        $this->assertIsNumeric($lines[0]['message']['duration_ms']);

        // The route pattern, not the URL.
        $this->assertSame('/api/group/{id}/stats', $lines[1]['message']['route']);

        // Without the analytics session header there is nothing to link
        // requests to a visitor.
        foreach ($lines as $line) {
            $this->assertArrayNotHasKey('session_id', $line['message']);
            $this->assertArrayNotHasKey('user_id', $line['message']);
        }

        $raw = $this->raw();
        $this->assertStringNotContainsString('secret-token-value', $raw);
        $this->assertStringNotContainsString('987654', $raw);
        $this->assertStringNotContainsString('127.0.0.1', $raw);
    }

    /**
     * @story:SessionController::getSessionv2
     */
    public function testApiRequestsCarryTheSessionAndUserWithTheSessionHeader(): void
    {
        $user = User::factory()->create();
        $token = $user->createToken('spa')->plainTextToken;
        $session = (string) Str::uuid();

        $this->withHeaders(['X-Session-ID' => $session, 'Authorization' => 'Bearer '.$token])
            ->getJson('/api/v2/session')
            ->assertOk()
            ->assertJsonPath('data.config.usage_logging', true);

        $lines = $this->lines('api');
        $this->assertCount(1, $lines);
        $this->assertSame('/api/v2/session', $lines[0]['message']['route']);
        $this->assertSame($session, $lines[0]['message']['session_id']);
        $this->assertSame($user->id, $lines[0]['message']['user_id']);
    }

    /**
     * @story:SessionController::getSessionv2
     */
    public function testTheSessionEndpointSaysWhenLoggingIsOff(): void
    {
        config(['restarters.features.usage_logging' => false]);

        // TestCase::get checks the response against the OpenAPI spec.
        $this->get('/api/v2/session')->assertOk()->assertJsonPath('data.config.usage_logging', false);
    }

    public function testTheEventsRequestItselfIsNotLoggedAsAnApiRequest(): void
    {
        $this->postEvents([['type' => 'page_view', 'page' => '/']], ['X-Session-ID' => (string) Str::uuid()])
            ->assertNoContent();

        $this->assertCount(1, $this->lines('client'));
        $this->assertSame([], $this->lines('api'));
    }
}
