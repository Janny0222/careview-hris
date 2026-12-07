#!/bin/sh
# Init: roles, databases, grants. Used by the dev and prod compose files and by CI; passwords come from env.
set -e
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres <<SQL
CREATE ROLE careview_migrator LOGIN PASSWORD '${CAREVIEW_MIGRATOR_PASSWORD}';
CREATE ROLE careview_app LOGIN PASSWORD '${CAREVIEW_APP_PASSWORD}';
CREATE DATABASE careview OWNER careview_migrator;
CREATE DATABASE careview_test OWNER careview_migrator;
GRANT CONNECT ON DATABASE careview TO careview_app;
GRANT CONNECT ON DATABASE careview_test TO careview_app;
SQL
