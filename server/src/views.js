/* Database views (Oracle only), created / replaced by `setup.js ddl` on every deploy.
   ATTENDIQ_EMPLOYEES_V is read by the AttendIQ app (its installer runs GRANT SELECT ... TO ATTENDIQ as ADMIN).
   AttendIQ depends on these names and columns - do not rename or remove. No passwords, phones or salary here. */
module.exports = [
  {
    name: 'attendiq_employees_v',
    sql: `CREATE OR REPLACE VIEW attendiq_employees_v AS
SELECT u.id AS emp_id,
       u.name AS full_name,
       u.email AS email,
       CASE u.role_code WHEN 'EMP' THEN 'EMPLOYEE' ELSE u.role_code END AS role_code,
       u.is_active AS is_active,
       u.employee_code AS emp_code,
       COALESCE(u.department,
                (SELECT MIN(t.name) FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = u.id)) AS department,
       CAST(NULL AS DATE) AS date_of_birth
  FROM users u`,
  },
];
