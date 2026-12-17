<?php

namespace App\Http\Controllers;

use App\Attributes\Feature;
use App\Attributes\UserStory;
use App\Device;
use App\EventsUsers;
use App\Group;
use App\GroupTags;
use App\GrouptagsGroups;
use App\Helpers\Fixometer;
use App\Helpers\Filename;
use App\Helpers\SearchHelper;
use App\Network;
use App\Party;
use App\Search;
use App\User;
use App\UserGroups;
use Auth;
use Carbon\Carbon;
use DateTime;
use DB;
use Illuminate\Http\Request;
use Response;
use Illuminate\Database\Eloquent\Collection;

#[Feature('Platform', description: 'Platform-wide statistics and public impact data')]
class ExportController extends Controller
{
    #[UserStory('As a Host, I can export device data from my event as CSV', persona: 'Host', theme: 'Data exports')]
    public function devicesEvent(Request $request, $idevents = NULL) {
        return $this->devices($request, $idevents);
    }

    #[UserStory('As a Host, I can export device data from my group as CSV', persona: 'Host', theme: 'Data exports')]
    public function devicesGroup(Request $request, $idgroups = NULL) {
        return $this->devices($request, NULL, $idgroups);
    }

    #[UserStory('As a Guest, I can export all device records as CSV', persona: 'Guest', theme: 'Data exports')]
    #[UserStory('As a ThirdParty, I can export all device records as CSV, for example for the download-dataset page on therestartproject.org', persona: 'ThirdParty', theme: 'Data exports')]
    public function devices(Request $request, $idevents = NULL, $idgroups = NULL)
    {
        // To not display column if the referring URL is therestartproject.org
        $host = parse_url(\Request::server('HTTP_REFERER'), PHP_URL_HOST);

        $me = auth()->user();

        $export = app(\App\Services\RepairDataExport::class);

        // The Fixometer page can ask for just the records matching its filters.  With none, this is the full export.
        $request->validate([
            'from_date' => 'nullable|date',
            'to_date' => 'nullable|date',
        ]);

        $filters = ApiController::deviceFilters($request);
        $all_devices = $export->query($me, $idevents, $idgroups, $filters);

        // Create CSV.  The download name leads with the group/event name so it is
        // recognisable in a downloads folder; the actual file is unique per request.
        $filename = null;

        // Currently we don't include notes unless it's a group or event export.
        $includeNotes = false;

        if ($idevents != NULL) {
            $event = Party::findOrFail($idevents);
            $this->authorizeGroupExport($me, Group::findOrFail($event->group));
            $includeNotes = true;
            $filename = Filename::slug($event->venue ?: $event->location, 'event')
                . '-' . (new Carbon($event->event_start_utc))->format('Y-m-d')
                . '-items';
        } else if ($idgroups != NULL) {
            $group = Group::findOrFail($idgroups);
            $this->authorizeGroupExport($me, $group);
            $includeNotes = true;
            $filename = Filename::slug($group->name, 'group') . '-items-' . Carbon::now()->format('Y-m-d');
        }

        if ($filename === null) {
            // The all-devices download from the Fixometer page.
            $filename = 'fixometer-items-' . Carbon::now()->format('Y-m-d');
        }

        if (count($filters)) {
            if ($idevents === NULL && $idgroups === NULL && $request->input('from_date') && $request->input('to_date')) {
                // The Fixometer sends its date range; name it so repeated downloads are distinguishable.
                $filename = 'fixometer-items-from-' . Carbon::parse($request->input('from_date'))->format('Y-m-d')
                    . '-to-' . Carbon::parse($request->input('to_date'))->format('Y-m-d');
            } else {
                $filename .= '-filtered';
            }
        }

        $filename .= '.csv';
        // A unique file per request, so overlapping exports (different users, different filters) can't clobber
        // each other.  The friendly name is only the download name.
        $fullpath = tempnam(dirname($this->exportPath($filename)), 'export-');
        $file = fopen($fullpath, 'w+');

        $export->write($all_devices, $file, $includeNotes);

        fclose($file);

        $headers = [
            'Content-Type' => 'text/csv',
        ];

        return Response::download($fullpath, $filename, $headers)->deleteFileAfterSend(true);
    }

    /**
     * @return \Illuminate\Http\Response
     */
    #[UserStory('As a Host, I can export a group\'s event summary as CSV', persona: 'Host', theme: 'Data exports')]
    public function groupEvents(Request $request, $idgroups)
    {
        $group = Group::findOrFail($idgroups);
        $this->authorizeGroupExport(auth()->user(), $group);
        $parties = $group->parties()->undeleted()->get();
        return $this->exportEvents($parties, Filename::slug($group->name, 'group'));
    }

    #[UserStory('As a NetworkCoordinator, I can export a network\'s event summary as CSV', persona: 'NetworkCoordinator', theme: 'Data exports')]
    public function networkEvents(Request $request, $id)
    {
        $network = Network::findOrFail($id);
        $me = auth()->user();

        if (! $me || ! ($me->hasRole('Administrator') || $network->coordinators->contains($me))) {
            abort(403);
        }

        $parties = collect([]);

        foreach ($network->groups()->where('groups.approved', true)->get() as $group) {
            $parties = $parties->merge($group->parties()->undeleted()->where('events.approved', true)->get());
        }

        return $this->exportEvents($parties, Filename::slug($network->name, 'network'));
    }

    private function exportEvents($parties, string $scope) {
        // We can't put accented characters into a CSV file, so flatten them.
        // Use //TRANSLIT//IGNORE to handle characters that can't be transliterated on
        // servers with older glibc (e.g. 2.27) and POSIX locale, which lack transliteration
        // tables for certain Unicode characters like emdash (—). Without //IGNORE, iconv
        // throws "Detected an illegal character in input string" on such systems.
        $headers = [
            iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', __('groups.export.events.date')),
            iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', __('groups.export.events.event')),
            iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', __('groups.export.events.volunteers')),
            iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', __('groups.export.events.participants')),
            iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', __('groups.export.events.items_total')),
            iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', __('groups.export.events.items_fixed')),
            iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', __('groups.export.events.items_repairable')),
            iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', __('groups.export.events.items_end_of_life')),
            iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', __('groups.export.events.items_kg_waste_prevented')),
            iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', __('groups.export.events.items_kg_co2_prevent')),
            iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', __('groups.export.events.group'))
        ];

        // Send these to getEventStats() to speed things up a bit.
        $eEmissionRatio = \App\Helpers\LcaStats::getEmissionRatioPowered();
        $uEmissionratio = \App\Helpers\LcaStats::getEmissionRatioUnpowered();

        // prepare the column values
        $PartyArray = [];
        foreach ($parties as $party) {
            $stats = $party->getEventStats($eEmissionRatio, $uEmissionratio);
            array_walk($stats, function (&$v) {
                $v = round($v);
            });

            $PartyArray[] = [
                $party->getFormattedLocalStart(),
                $party->getEventName(),
                $party->volunteers,
                $party->participants ? $party->participants : 0,
                $stats['fixed_devices'] + $stats ['repairable_devices'] + $stats['dead_devices'],
                $stats['fixed_devices'],
                $stats['repairable_devices'],
                $stats['dead_devices'],
                $stats['waste_powered'] + $stats['waste_unpowered'],
                $stats['co2_powered'] + $stats['co2_unpowered'],
                iconv('UTF-8', 'ASCII//TRANSLIT//IGNORE', $party->theGroup && $party->theGroup->name ? $party->theGroup->name : '?'),
            ];
        }

        // write content to file.  The download name leads with the group/network name, and carries
        // the export date so repeated downloads don't overwrite each other on the user's machine.
        $filename = $scope . '-events-' . Carbon::now()->format('Y-m-d') . '.csv';

        // A unique file per request, so overlapping exports can't clobber each other.  The friendly
        // name is only the download name.
        $fullpath = tempnam(dirname($this->exportPath($filename)), 'export-');
        $file = fopen($fullpath, 'w+');
        fputcsv($file, $headers);

        foreach ($PartyArray as $d) {
            fputcsv($file, \App\Services\RepairDataExport::csvSafeRow($d));
        }
        fclose($file);

        $headers = [
            'Content-Type' => 'text/csv',
        ];

        return Response::download($fullpath, $filename, $headers)->deleteFileAfterSend(true);
    }

    /**
     * Somewhere to build an export that is not served by the webserver.  These files were
     * previously written into public/ under a name derived from the group or venue, where
     * they persisted and could be fetched by anyone who guessed the name.
     */
    private function exportPath($filename)
    {
        $dir = storage_path('app' . DIRECTORY_SEPARATOR . 'exports');

        if (! is_dir($dir)) {
            mkdir($dir, 0755, true);
        }

        return $dir . DIRECTORY_SEPARATOR . $filename;
    }

    /**
     * Group data exports are for those with responsibility for the group - its hosts, the coordinators
     * of networks containing it, and admins.
     */
    private function authorizeGroupExport($user, Group $group): void
    {
        if ($user && ($user->hasRole('Administrator') ||
                      $user->isCoordinatorForGroup($group) ||
                      Fixometer::userIsHostOfGroup($group->idgroups, $user->id))) {
            return;
        }

        abort(403);
    }
}
