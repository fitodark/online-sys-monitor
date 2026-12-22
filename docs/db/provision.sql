-- MSL database provisioning, for the DBA of the PostgreSQL 18 server.
-- Run as a superuser, for example:  psql -U postgres -f docs/db/provision.sql
-- Before running it, replace the literal password CAMBIAR_EN_EL_SERVIDOR with a strong one and
-- put the same value in DATABASE_URL of the production .env. Never commit the real password.
-- No extension is needed: PostgreSQL 18 ships gen_random_uuid() natively.

CREATE ROLE msl_app LOGIN PASSWORD 'CAMBIAR_EN_EL_SERVIDOR';

CREATE DATABASE msl OWNER msl_app;

\connect msl

-- Every MSL table lives in the msl schema; the migrations (node dist/server/migrate.js) create them.
CREATE SCHEMA IF NOT EXISTS msl AUTHORIZATION msl_app;

ALTER ROLE msl_app IN DATABASE msl SET search_path = msl;

-- Nobody creates objects in public by accident.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
