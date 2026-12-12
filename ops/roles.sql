SELECT format('CREATE ROLE %I LOGIN', login)
FROM (VALUES ('afingest'),('afagent'),('afweb'),('afflow'),('afexport')) as roles(login)
WHERE NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = login)
\gexec
SELECT 'CREATE DATABASE adam_frost' WHERE NOT EXISTS
    (SELECT FROM pg_database WHERE datname = 'adam_frost')
\gexec
SELECT 'CREATE DATABASE af_airflow OWNER afflow' WHERE NOT EXISTS
    (SELECT FROM pg_database WHERE datname = 'af_airflow')
\gexec
REVOKE ALL ON DATABASE adam_frost FROM PUBLIC;
GRANT CONNECT ON DATABASE adam_frost TO afingest, afagent, afweb, afexport;
REVOKE ALL ON DATABASE af_airflow FROM PUBLIC;
