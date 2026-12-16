#!/bin/sh
# Laravel's scheduler, run by supervisord so that it has the app's environment (Fly secrets and [env]).
# Cron gives its jobs an empty environment, so `schedule:run` from cron cannot reach the database.
#
# Runs on the live app only.  PR previews, restarters-dev and the yesterday app hold copies of production
# data and real email addresses, and run with APP_ENV=staging.
if [ "$APP_ENV" != "production" ]; then
    echo "scheduler: APP_ENV is '$APP_ENV', not production - not running scheduled jobs"
    exec sleep infinity
fi

exec php /var/www/artisan schedule:work
