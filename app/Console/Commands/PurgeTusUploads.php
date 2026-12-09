<?php

namespace App\Console\Commands;

use App\Helpers\Tus;
use Carbon\Carbon;
use Illuminate\Console\Command;
use TusPhp\Cache\Cacheable;

class PurgeTusUploads extends Command
{
    protected $signature = 'tus:purge {--hours=24 : Remove uploads with no activity for longer than this many hours}';

    protected $description = 'Remove tus uploads (and their cache entries) that were never attached to anything';

    public function handle(): int
    {
        $hours = $this->option('hours');

        if (! is_numeric($hours) || (float) $hours <= 0) {
            $this->error('--hours must be a positive number.');

            return self::INVALID;
        }

        $cutoff = Carbon::now()->subSeconds((int) round((float) $hours * 3600))->getTimestamp();
        $files = 0;
        $entries = 0;

        // An upload is as old as its latest activity: a resumed upload keeps appending to its file.
        $uploadDir = Tus::uploadDir();
        if (is_dir($uploadDir)) {
            foreach (new \DirectoryIterator($uploadDir) as $item) {
                if ($item->isFile() && $item->getFilename()[0] !== '.' && $item->getMTime() < $cutoff && @unlink($item->getPathname())) {
                    $files++;
                }
            }
        }

        // The cache is read directly and never created here, so a machine that has had no uploads is left alone.
        if (is_dir(Tus::cacheDir())) {
            $cache = Tus::buildCache();

            foreach ($cache->keys() as $key) {
                $meta = $cache->get($key, true);
                $created = $this->createdAt($meta);
                $path = $meta['file_path'] ?? null;
                $modified = $path && is_file($path) ? filemtime($path) : null;

                // An entry whose age cannot be told is kept.
                $lastActivity = max($created ?? 0, $modified ?? 0);

                if ($lastActivity > 0 && $lastActivity < $cutoff && $cache->delete($key)) {
                    $entries++;
                }
            }
        }

        $this->info("Removed $files upload file(s) and $entries cache entr".($entries === 1 ? 'y' : 'ies').'.');

        return self::SUCCESS;
    }

    private function createdAt($meta): ?int
    {
        if (! is_array($meta) || empty($meta['created_at'])) {
            return null;
        }

        try {
            return Carbon::createFromFormat(Cacheable::RFC_7231, $meta['created_at'])->getTimestamp();
        } catch (\Throwable $e) {
            return null;
        }
    }
}
