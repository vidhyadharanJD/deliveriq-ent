-- =====================================================================================
-- DeliverIQ: create tablespace + schema user in PDB JARVIS   (run ONCE, as SYS)
--   On the DB server as the oracle user:
--       sqlplus / as sysdba @01_create_schema.sql
-- It asks for the password to give the DELIVERIQ user (min 12 chars, upper+lower+digit+special
-- is safest for DBCS password policy).
-- =====================================================================================
SET VERIFY OFF
WHENEVER SQLERROR EXIT FAILURE
ALTER SESSION SET CONTAINER = JARVIS;
ACCEPT app_pw CHAR PROMPT 'Password for DELIVERIQ user: ' HIDE

-- DBCS uses Oracle-Managed Files, so no datafile path is needed
DECLARE n NUMBER; BEGIN
  SELECT COUNT(*) INTO n FROM dba_tablespaces WHERE tablespace_name = 'DELIVERIQ_DATA';
  IF n = 0 THEN EXECUTE IMMEDIATE 'CREATE TABLESPACE deliveriq_data DATAFILE SIZE 512M AUTOEXTEND ON NEXT 128M MAXSIZE 32G'; END IF;
END;
/
CREATE USER IF NOT EXISTS deliveriq IDENTIFIED BY "&app_pw"
  DEFAULT TABLESPACE deliveriq_data TEMPORARY TABLESPACE temp QUOTA UNLIMITED ON deliveriq_data;
-- re-runs: make sure the password is the one just entered
ALTER USER deliveriq IDENTIFIED BY "&app_pw" ACCOUNT UNLOCK;

GRANT CREATE SESSION, CREATE TABLE, CREATE VIEW, CREATE SEQUENCE, CREATE PROCEDURE, CREATE TRIGGER, CREATE TYPE TO deliveriq;

PROMPT
PROMPT DELIVERIQ user ready in PDB JARVIS.
PROMPT Service name(s) of this PDB (use one of these in the app connect string):
SELECT name AS service_name FROM v$services WHERE con_id = (SELECT con_id FROM v$pdbs WHERE name = 'JARVIS') ORDER BY 1;
PROMPT Next:  sqlplus deliveriq@//localhost:1521/<service_name_above> @02_tables.sql
EXIT
