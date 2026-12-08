<?php

namespace Tests\Feature\Usage;

use App\Http\Controllers\API\UsageController;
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
                // A private field's value is dropped even if a client sends it.
                'values' => ['register-password' => 'typed-secret-value'],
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
        $this->assertSame([], $submit['values']);

        $raw = $this->raw();
        $this->assertStringNotContainsString('typed-secret-value', $raw);
        $this->assertStringNotContainsString('jane.doe', $raw);
        $this->assertStringNotContainsString('10.1.2.3', $raw);
        $this->assertStringNotContainsString('token=abc', $raw);
        $this->assertStringNotContainsString($token, $raw);
    }

    public function testPublicFieldValuesAreKeptCutAndScrubbed(): void
    {
        $this->postEvents([[
            'type' => 'submit',
            'page' => '/group/create',
            'form' => ['testid' => 'group-form'],
            'fields' => ['group-form-name'],
            'values' => [
                'group-form-name' => '  Restart Cafe Penge ',
                'group-form-description' => str_repeat('fixing ', 100),
                'device-form-problem' => 'Owner jane.doe@example.org on 07700 900123 says it hums',
                'event-form-date-native' => '2026-12-03',
                'event-form-start' => '10:30',
                'location-picker-lat' => '51.5073509',
                'device-form-age' => 5,
                'event-form-online' => true,
                'device-form-brand' => ['not', 'a', 'string'],
                'bad key!' => 'dropped',
            ],
        ]], ['X-Session-ID' => (string) Str::uuid()])->assertNoContent();

        $values = $this->lines('client')[0]['message']['values'];

        $this->assertSame('Restart Cafe Penge', $values['group-form-name']);
        // Cut to 500 characters.
        $this->assertSame(500, mb_strlen($values['group-form-description']));
        $this->assertSame('Owner [email] on [number] says it hums', $values['device-form-problem']);
        // Dates, times and coordinates are not taken for long numbers.
        $this->assertSame('2026-12-03', $values['event-form-date-native']);
        $this->assertSame('10:30', $values['event-form-start']);
        $this->assertSame('51.5073509', $values['location-picker-lat']);
        $this->assertSame('5', $values['device-form-age']);
        $this->assertSame('true', $values['event-form-online']);
        $this->assertArrayNotHasKey('device-form-brand', $values);
        $this->assertArrayNotHasKey('bad key!', $values);
        $this->assertStringNotContainsString('jane.doe', $this->raw());
    }

    public function testPrivateFieldValuesAreDroppedWhateverTheClientSends(): void
    {
        $private = [
            'register-password' => 'hunter2-secret',
            'reset-password-confirmation' => 'hunter2-secret',
            'login-email' => 'someone-secret',
            'group-form-phone' => 'phone-secret',
            'profile-gender' => 'gender-secret',
            'event-invite-message' => 'invite-secret',
            'group-invite-emails' => 'invite-list-secret',
            'register-honeypot' => 'bot-secret',
        ];

        $this->postEvents([
            ['type' => 'submit', 'page' => '/', 'values' => $private],
            ['type' => 'change', 'page' => '/', 'field' => 'login-password', 'filled' => true, 'value' => 'hunter2-secret'],
        ], ['X-Session-ID' => (string) Str::uuid()])->assertNoContent();

        [$submit, $change] = array_column($this->lines('client'), 'message');

        $this->assertSame([], $submit['values']);
        $this->assertSame('login-password', $change['field']);
        $this->assertTrue($change['filled']);
        $this->assertNull($change['value']);
        $this->assertStringNotContainsString('secret', $this->raw());
    }

    /**
     * @dataProvider bypassProvider
     */
    public function testEmailAddressesAndPhoneNumbersAreBlankedHoweverWritten(string $typed, string $kept): void
    {
        $this->postEvents([
            ['type' => 'change', 'page' => '/', 'field' => 'device-search-comments', 'filled' => true, 'value' => $typed],
        ], ['X-Session-ID' => (string) Str::uuid()])->assertNoContent();

        $this->assertSame($kept, $this->lines('client')[0]['message']['value']);
    }

    public static function bypassProvider(): array
    {
        return [
            'spaces around the @' => ['mail jane @ example.org please', 'mail [email] please'],
            '(at)' => ['jane(at)example.org', '[email]'],
            '[at] with spaces' => ['jane [at] example.org', '[email]'],
            '{AT}' => ['jane{AT}example.org', '[email]'],
            'fullwidth @' => ['jane＠example.org', '[email]'],
            'small @' => ['jane﹫example.org', '[email]'],
            'dots' => ['ring 07700.900.123 later', 'ring [number] later'],
            'brackets' => ['ring (07700) 900123', 'ring ([number]'],
            'international' => ['ring +44 (0)7700 900123', 'ring [number]'],
            'slashes' => ['020/7946/0000', '[number]'],
            'six digits' => ['code 123 456', 'code [number]'],
            'five digits are kept' => ['postcode 12345', 'postcode 12345'],
            'model numbers are kept' => ['KD-55X8505, 230 V, 2015', 'KD-55X8505, 230 V, 2015'],
            'a coordinate is kept' => ['51.5073509', '51.5073509'],
            'a negative coordinate is kept' => ['-0.12775830', '-0.12775830'],
            'too many decimals is not a coordinate' => ['51.123456789012', '[number]'],
            'a coordinate inside text is not kept' => ['at 51.5073509 now', 'at [number] now'],
            'a date is kept' => ['2026-12-03', '2026-12-03'],
        ];
    }

    public function testThePrivateWordsMatchTheClientAndCatchNoPublicField(): void
    {
        $registry = json_decode(file_get_contents(base_path('client/app/utils/usageFields.json')), true);

        $this->assertSame(UsageController::PRIVATE_KEY_PARTS, $registry['privateKeyParts']['parts']);

        $values = [];
        foreach ($registry['fields'] as $group) {
            if ($group['record']) {
                array_push($values, ...$group['fields']);
            }
        }
        $this->assertGreaterThan(90, count($values));

        $caught = array_filter($values, fn ($key) => UsageController::privateField(str_replace('*', 'x', $key)));
        $this->assertSame([], array_values($caught), 'Fields the client marks public that the server would drop');

        // The names the old whole-word match let through.
        foreach (['birthdate', 'telephone', 'phonenumber', 'useremail', 'e-mail', 'dob', 'contact', 'user_pwd'] as $name) {
            $this->assertTrue(UsageController::privateField("profile-$name"), $name);
        }

        // Group and event locations are public.
        foreach (['location-picker-input', 'location-picker-postcode', 'group-form-area'] as $name) {
            $this->assertFalse(UsageController::privateField($name), $name);
        }
    }

    public function testChangeEventsKeepTheFieldAndAPublicValue(): void
    {
        $this->postEvents([
            ['type' => 'change', 'page' => '/fixometer', 'field' => 'device-search-brand', 'filled' => true, 'value' => 'Dyson'],
            ['type' => 'change', 'page' => '/fixometer', 'field' => 'device-search-status', 'filled' => false, 'value' => null],
            ['type' => 'change', 'page' => '/fixometer', 'value' => 'no field'],
            ['type' => 'change', 'page' => '/fixometer', 'field' => 'device-search-model', 'filled' => true, 'value' => str_repeat('m', 700)],
        ], ['X-Session-ID' => (string) Str::uuid()])->assertNoContent();

        $lines = $this->lines('client');
        // The change with no field is dropped.
        $this->assertCount(3, $lines);
        $this->assertSame('change', $lines[0]['labels']['event_type']);
        $this->assertSame(['device-search-brand', true, 'Dyson'], [$lines[0]['message']['field'], $lines[0]['message']['filled'], $lines[0]['message']['value']]);
        $this->assertSame(['device-search-status', false, null], [$lines[1]['message']['field'], $lines[1]['message']['filled'], $lines[1]['message']['value']]);
        $this->assertSame(500, mb_strlen($lines[2]['message']['value']));
    }

    public function testValuesAreDroppedWithoutAnalyticsConsent(): void
    {
        $this->postEvents([
            ['type' => 'change', 'page' => '/', 'field' => 'group-form-name', 'filled' => true, 'value' => 'Repair Cafe'],
            ['type' => 'submit', 'page' => '/', 'values' => ['group-form-name' => 'Repair Cafe']],
        ])->assertNoContent();

        $this->assertSame([], $this->lines('client'));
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
        config([
            'restarters.usage_logging.batches_per_minute' => 1,
            'restarters.usage_logging.batches_per_minute_per_address' => 3,
        ]);
        $events = [['type' => 'page_view', 'page' => '/']];

        // The address limit, then no more, whatever the session id.
        for ($i = 0; $i < 3; $i++) {
            $this->postEvents($events, ['X-Session-ID' => (string) Str::uuid()])->assertNoContent();
        }

        $this->postEvents($events, ['X-Session-ID' => (string) Str::uuid()])->assertStatus(429);
        $this->assertCount(3, $this->lines('client'));
    }

    public function testTheAddressLimitIs120BatchesAMinuteByDefault(): void
    {
        $this->assertSame(120, config('restarters.usage_logging.batches_per_minute_per_address'));
    }

    public function testValuesAreKeptOnlyForFieldsTheListRecords(): void
    {
        $this->postEvents([[
            'type' => 'submit',
            'page' => '/',
            'values' => [
                'group-form-name' => 'listed as recorded',
                'register-skill-12' => 'true',
                'some-new-field' => 'not listed',
                'device-form-notes' => 'listed as not recorded',
                'group-network-data-field-crm' => 'covered by a not-recorded prefix',
            ],
        ]], ['X-Session-ID' => (string) Str::uuid()])->assertNoContent();

        $this->assertSame(
            ['group-form-name' => 'listed as recorded', 'register-skill-12' => 'true'],
            $this->lines('client')[0]['message']['values']
        );
    }

    public function testNoValuesAreKeptWithoutTheFieldList(): void
    {
        config(['restarters.usage_logging.field_list' => $this->dir.'/missing.json']);

        $this->postEvents([
            ['type' => 'change', 'page' => '/', 'field' => 'group-form-name', 'filled' => true, 'value' => 'Repair Cafe'],
        ], ['X-Session-ID' => (string) Str::uuid()])->assertNoContent();

        $this->assertNull($this->lines('client')[0]['message']['value']);
    }

    public function testValueBytesAreCappedPerEventAndPerBatch(): void
    {
        config([
            'restarters.usage_logging.max_value_bytes_per_event' => 100,
            'restarters.usage_logging.max_value_bytes_per_batch' => 150,
        ]);
        $sixty = str_repeat('a', 60);

        $this->postEvents([
            // Per event: the second value would take it past 100.
            ['type' => 'submit', 'page' => '/', 'values' => ['group-form-name' => $sixty, 'group-form-area' => $sixty]],
            // Per batch: 60 used above, 60 here, then nothing left for the third.
            ['type' => 'change', 'page' => '/', 'field' => 'device-search-brand', 'filled' => true, 'value' => $sixty],
            ['type' => 'change', 'page' => '/', 'field' => 'device-search-model', 'filled' => true, 'value' => $sixty],
        ], ['X-Session-ID' => (string) Str::uuid()])->assertNoContent();

        [$submit, $first, $second] = array_column($this->lines('client'), 'message');

        $this->assertSame(['group-form-name' => $sixty], $submit['values']);
        $this->assertSame($sixty, $first['value']);
        $this->assertNull($second['value']);
        // The events themselves are still logged.
        $this->assertSame('device-search-model', $second['field']);
    }

    public function testTheDailyBudgetDropsLinesAndSaysSoOnce(): void
    {
        config(['restarters.usage_logging.daily_bytes' => 1000]);
        $events = [['type' => 'page_view', 'page' => '/dashboard']];
        $headers = ['X-Session-ID' => (string) Str::uuid()];

        for ($i = 0; $i < 10; $i++) {
            $this->postEvents($events, $headers)->assertNoContent();
            $this->getJson('/api/timezones')->assertOk();
        }

        $written = array_sum(array_map('filesize', glob($this->dir.'/*-*.log')));
        $budget = $this->lines('budget');

        $this->assertLessThanOrEqual(1000 + 300, $written);
        $this->assertGreaterThan(0, count($this->lines('client')));
        $this->assertLessThan(10, count($this->lines('client')));
        $this->assertCount(1, $budget);
        $this->assertSame('exceeded', $budget[0]['labels']['event_type']);
        $this->assertSame(1000, $budget[0]['message']['daily_bytes']);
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
