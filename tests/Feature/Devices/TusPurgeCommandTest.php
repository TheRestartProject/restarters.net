<?php

namespace Tests\Feature\Devices;

use App\Helpers\Tus;
use Illuminate\Support\Facades\Artisan;
use Tests\TestCase;
use TusPhp\Cache\Cacheable;

/**
 * tus:purge works in a private storage folder, so it never touches real uploads.
 */
class TusPurgeCommandTest extends TestCase
{
    private string $storage;
    private string $originalStorage;

    protected function setUp(): void
    {
        parent::setUp();
        $this->originalStorage = $this->app->storagePath();
        $this->storage = sys_get_temp_dir().'/tus-purge-'.uniqid();
        mkdir($this->storage, 0775, true);
        $this->app->useStoragePath($this->storage);
    }

    protected function tearDown(): void
    {
        $this->app->useStoragePath($this->originalStorage);
        $this->removeTree($this->storage);
        parent::tearDown();
    }

    private function removeTree(string $dir): void
    {
        if (! is_dir($dir)) {
            return;
        }
        foreach (scandir($dir) as $entry) {
            if ($entry === '.' || $entry === '..') {
                continue;
            }
            is_dir("$dir/$entry") ? $this->removeTree("$dir/$entry") : unlink("$dir/$entry");
        }
        rmdir($dir);
    }

    private function upload(string $key, int $hoursOld): string
    {
        $dir = Tus::uploadDir();
        if (! is_dir($dir)) {
            mkdir($dir, 0775, true);
        }
        $path = $dir.'/'.$key;
        file_put_contents($path, 'bytes');
        touch($path, time() - $hoursOld * 3600);

        $created = (new \DateTime())->modify("-$hoursOld hours");
        Tus::buildCache()->set($key, [
            'name' => $key,
            'size' => 5,
            'offset' => 5,
            'file_path' => $path,
            'created_at' => $created->format(Cacheable::RFC_7231),
            'expires_at' => (clone $created)->modify('+1 day')->format(Cacheable::RFC_7231),
        ]);

        return $path;
    }

    public function testRemovesUploadsOlderThanTheCutoffAndKeepsNewerOnes(): void
    {
        $old = $this->upload('old-one', 30);
        $justOver = $this->upload('just-over', 25);
        $fresh = $this->upload('fresh-one', 2);
        $almost = $this->upload('almost', 23);

        $this->assertEquals(0, Artisan::call('tus:purge'));

        $this->assertFileDoesNotExist($old);
        $this->assertFileDoesNotExist($justOver);
        $this->assertFileExists($fresh);
        $this->assertFileExists($almost);

        $cache = Tus::buildCache();
        $this->assertNull($cache->get('old-one', true));
        $this->assertNull($cache->get('just-over', true));
        $this->assertNotNull($cache->get('fresh-one', true));
        $this->assertNotNull($cache->get('almost', true));
    }

    public function testHoursOptionMovesTheCutoff(): void
    {
        $threeHours = $this->upload('three-hours', 3);
        $oneHour = $this->upload('one-hour', 1);

        Artisan::call('tus:purge', ['--hours' => 2]);

        $this->assertFileDoesNotExist($threeHours);
        $this->assertFileExists($oneHour);
        $this->assertNull(Tus::buildCache()->get('three-hours', true));
        $this->assertNotNull(Tus::buildCache()->get('one-hour', true));
    }

    public function testAResumedUploadWithRecentFileActivityIsKept(): void
    {
        $path = $this->upload('resumed', 30);
        touch($path, time() - 600);

        Artisan::call('tus:purge');

        $this->assertFileExists($path);
        $this->assertNotNull(Tus::buildCache()->get('resumed', true));
    }

    public function testOrphanedCacheEntryOlderThanTheCutoffIsRemoved(): void
    {
        $path = $this->upload('orphan', 30);
        unlink($path);

        Artisan::call('tus:purge');

        $this->assertNull(Tus::buildCache()->get('orphan', true));
    }

    public function testNobodyElseCanWriteTheCacheWhileOldEntriesAreRemoved(): void
    {
        // An upload in progress records how far it has got in the same file; a write in the middle would be lost.
        $this->upload('old-one', 30);
        $this->upload('fresh-one', 2);
        $locked = null;

        $removed = Tus::forgetUploads(function ($meta) use (&$locked) {
            $other = fopen(Tus::buildCache()->getCacheFile(), 'r+b');
            $locked = ! flock($other, LOCK_EX | LOCK_NB);
            fclose($other);

            return $meta['name'] === 'old-one';
        });

        $this->assertTrue($locked);
        $this->assertEquals(1, $removed);
        $this->assertNull(Tus::buildCache()->get('old-one', true));
        $this->assertEquals('fresh-one', Tus::buildCache()->get('fresh-one', true)['name']);
    }

    public function testCopesWithMissingFolders(): void
    {
        $this->assertDirectoryDoesNotExist(Tus::uploadDir());

        $this->assertEquals(0, Artisan::call('tus:purge'));
    }

    public function testRejectsANonPositiveHoursOption(): void
    {
        $fresh = $this->upload('fresh', 1);

        $this->assertNotEquals(0, Artisan::call('tus:purge', ['--hours' => 'abc']));
        $this->assertFileExists($fresh);
    }

    public function testIsScheduledDaily(): void
    {
        Artisan::call('schedule:list');
        $line = collect(explode("\n", Artisan::output()))->first(fn ($l) => str_contains($l, 'tus:purge'));

        $this->assertNotNull($line);
        $this->assertStringContainsString('0 0 * * * php artisan tus:purge', preg_replace('/\s+/', ' ', trim($line)));
    }
}
