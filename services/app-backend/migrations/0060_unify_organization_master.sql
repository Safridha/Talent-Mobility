-- Retain the IDs already referenced by job targets, application targets, admin scopes and batches.
-- Remap roster references by organization path, since the two old ID spaces overlap.
ALTER TABLE divisions
    ADD COLUMN is_vacancy_unit BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE departments
    ADD COLUMN is_vacancy_unit BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN is_secretariat BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE bureaus
    ADD COLUMN is_vacancy_unit BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

UPDATE divisions SET is_vacancy_unit = TRUE;
UPDATE departments SET is_vacancy_unit = TRUE;
UPDATE bureaus SET is_vacancy_unit = TRUE;

CREATE FUNCTION pg_temp.organization_name_key(label TEXT) RETURNS TEXT
LANGUAGE SQL IMMUTABLE STRICT AS $$
    SELECT regexp_replace(regexp_replace(lower(label), '\mdan\M', '', 'g'), '[^[:alnum:]]', '', 'g');
$$;

-- Honor the links established in 0059 and reuse an exact normalized name for any
-- remaining divisi and departemen, always within the resolved parent.
UPDATE divisions d
SET master_division_id = m.id
FROM employee_divisions m
WHERE d.master_division_id IS NULL
  AND pg_temp.organization_name_key(d.name) = pg_temp.organization_name_key(m.name)
  AND NOT EXISTS (SELECT 1 FROM divisions x WHERE x.master_division_id = m.id)
  AND (SELECT count(*) FROM employee_divisions x
       WHERE pg_temp.organization_name_key(x.name) = pg_temp.organization_name_key(d.name)) = 1;

INSERT INTO divisions (name, master_division_id)
SELECT m.name, m.id FROM employee_divisions m
WHERE NOT EXISTS (SELECT 1 FROM divisions d WHERE d.master_division_id = m.id)
ORDER BY m.id;

UPDATE departments p
SET master_department_id = m.id
FROM employee_departments m
JOIN divisions d ON d.master_division_id = m.division_id
WHERE p.master_department_id IS NULL AND p.division_id = d.id
  AND pg_temp.organization_name_key(p.name) = pg_temp.organization_name_key(m.name)
  AND NOT EXISTS (SELECT 1 FROM departments x WHERE x.master_department_id = m.id)
  AND (SELECT count(*) FROM employee_departments x
       WHERE x.division_id = m.division_id
         AND pg_temp.organization_name_key(x.name) = pg_temp.organization_name_key(p.name)) = 1;

-- A linked department must keep the same parent in both hierarchies.
DO $$ BEGIN
    IF EXISTS (
        SELECT 1 FROM departments p
        JOIN divisions d ON d.id = p.division_id
        JOIN employee_departments m ON m.id = p.master_department_id
        WHERE m.division_id IS DISTINCT FROM d.master_division_id
    ) THEN
        RAISE EXCEPTION 'Linked department belongs to a different division in Master Data';
    END IF;
END $$;

INSERT INTO departments (division_id, name, master_department_id)
SELECT d.id, m.name, m.id FROM employee_departments m
JOIN divisions d ON d.master_division_id = m.division_id
WHERE NOT EXISTS (SELECT 1 FROM departments p WHERE p.master_department_id = m.id)
ORDER BY m.id;

UPDATE divisions d SET name = m.name, created_at = m.created_at
FROM employee_divisions m WHERE m.id = d.master_division_id;
UPDATE departments p SET name = m.name, created_at = m.created_at
FROM employee_departments m WHERE m.id = p.master_department_id;

-- One Secretariat per division. When the roster already lists it, keep that
-- department record and take the description and availability from the division.
UPDATE departments p SET is_secretariat = TRUE
FROM divisions d
WHERE p.division_id = d.id
  AND (p.name ~* '^sekretariat[[:space:]]' OR (
      btrim(d.secretariat_name) <> '' AND lower(p.name) = lower(d.secretariat_name)
  ));

CREATE UNIQUE INDEX departments_one_secretariat_per_division
    ON departments (division_id) WHERE is_secretariat;

UPDATE departments p
SET description = CASE WHEN btrim(d.secretariat_description) <> ''
                       THEN d.secretariat_description ELSE p.description END,
    is_vacancy_unit = TRUE
FROM divisions d
WHERE p.division_id = d.id AND p.is_secretariat AND btrim(d.secretariat_name) <> '';

INSERT INTO departments (division_id, name, description, is_secretariat, is_vacancy_unit)
SELECT id, secretariat_name, secretariat_description, TRUE, TRUE FROM divisions d
WHERE btrim(secretariat_name) <> ''
  AND NOT EXISTS (SELECT 1 FROM departments p WHERE p.division_id = d.id AND p.is_secretariat);

-- Merge bureaus by name within the resolved department and keep the existing
-- vacancy description and type. Roster-only units enter Master Data as inactive.
CREATE TEMP TABLE organization_bureau_map (
    legacy_id BIGINT PRIMARY KEY,
    bureau_id BIGINT UNIQUE NOT NULL
) ON COMMIT DROP;

INSERT INTO organization_bureau_map (legacy_id, bureau_id)
SELECT m.id, b.id FROM employee_bureaus m
JOIN departments p ON p.master_department_id = m.department_id
JOIN bureaus b ON b.department_id = p.id
    AND pg_temp.organization_name_key(b.name) = pg_temp.organization_name_key(m.name);

WITH inserted AS (
    INSERT INTO bureaus (department_id, name, unit_type)
    SELECT p.id, m.name, CASE WHEN m.name ~* '^bengkel([[:space:]]|$)' THEN 'bengkel' ELSE 'biro' END
    FROM employee_bureaus m JOIN departments p ON p.master_department_id = m.department_id
    WHERE NOT EXISTS (SELECT 1 FROM organization_bureau_map x WHERE x.legacy_id = m.id)
    ORDER BY m.id
    RETURNING id, department_id, name
)
INSERT INTO organization_bureau_map (legacy_id, bureau_id)
SELECT m.id, b.id FROM inserted b
JOIN departments p ON p.id = b.department_id
JOIN employee_bureaus m ON m.department_id = p.master_department_id AND m.name = b.name;

UPDATE bureaus b SET name = m.name, created_at = m.created_at
FROM organization_bureau_map x JOIN employee_bureaus m ON m.id = x.legacy_id
WHERE b.id = x.bureau_id;

ALTER TABLE applicants
    DROP CONSTRAINT applicants_division_id_fkey,
    DROP CONSTRAINT applicants_department_division_fkey,
    DROP CONSTRAINT applicants_bureau_department_fkey;

WITH remapped AS (
    SELECT a.id, d.id AS division_id, p.id AS department_id, x.bureau_id
    FROM applicants a
    LEFT JOIN divisions d ON d.master_division_id = a.division_id
    LEFT JOIN departments p ON p.master_department_id = a.department_id
    LEFT JOIN organization_bureau_map x ON x.legacy_id = a.bureau_id
)
UPDATE applicants a SET division_id = x.division_id, department_id = x.department_id, bureau_id = x.bureau_id
FROM remapped x WHERE x.id = a.id AND (a.division_id, a.department_id, a.bureau_id)
    IS DISTINCT FROM (x.division_id, x.department_id, x.bureau_id);

ALTER TABLE applicants
    ADD CONSTRAINT applicants_division_id_fkey FOREIGN KEY (division_id) REFERENCES divisions(id) ON DELETE RESTRICT,
    ADD CONSTRAINT applicants_department_division_fkey FOREIGN KEY (department_id, division_id) REFERENCES departments(id, division_id) ON DELETE RESTRICT,
    ADD CONSTRAINT applicants_bureau_department_fkey FOREIGN KEY (bureau_id, department_id) REFERENCES bureaus(id, department_id) ON DELETE RESTRICT;

-- Reinsert the remapped batch exclusions to handle overlapping IDs without
-- transient collisions on the composite primary key.
ALTER TABLE application_batch_excluded_divisions
    DROP CONSTRAINT application_batch_excluded_divisions_employee_division_id_fkey;
ALTER TABLE application_batch_excluded_divisions RENAME COLUMN employee_division_id TO division_id;
ALTER INDEX application_batch_excluded_divisions_employee_idx RENAME TO application_batch_excluded_divisions_division_idx;

CREATE TEMP TABLE organization_batch_exclusions ON COMMIT DROP AS
SELECT e.batch_id, d.id AS division_id
FROM application_batch_excluded_divisions e JOIN divisions d ON d.master_division_id = e.division_id;
DELETE FROM application_batch_excluded_divisions;
INSERT INTO application_batch_excluded_divisions (batch_id, division_id)
SELECT batch_id, division_id FROM organization_batch_exclusions;

ALTER TABLE application_batch_excluded_divisions
    ADD CONSTRAINT application_batch_excluded_divisions_division_id_fkey
    FOREIGN KEY (division_id) REFERENCES divisions(id) ON DELETE RESTRICT;

ALTER TABLE application_batch_departments
    DROP CONSTRAINT application_batch_departments_department_id_fkey,
    ADD CONSTRAINT application_batch_departments_department_id_fkey
    FOREIGN KEY (department_id) REFERENCES departments(id) ON DELETE RESTRICT;
ALTER TABLE application_batch_bureaus
    DROP CONSTRAINT application_batch_bureaus_bureau_id_fkey,
    ADD CONSTRAINT application_batch_bureaus_bureau_id_fkey
    FOREIGN KEY (bureau_id) REFERENCES bureaus(id) ON DELETE RESTRICT;

ALTER TABLE job_postings DROP CONSTRAINT job_postings_target_scope_check;
UPDATE job_postings j SET department_id = p.id
FROM departments p WHERE j.target_level = 'secretariat' AND p.is_secretariat AND p.division_id = j.division_id;

ALTER TABLE job_postings ADD CONSTRAINT job_postings_target_scope_check CHECK (
    (target_level = 'division' AND department_id IS NULL AND bureau_id IS NULL)
    OR (target_level IN ('secretariat', 'department') AND department_id IS NOT NULL AND bureau_id IS NULL)
    OR (target_level = 'bureau' AND department_id IS NOT NULL AND bureau_id IS NOT NULL)
);

UPDATE job_postings SET division = d.name FROM divisions d WHERE d.id = job_postings.division_id;
UPDATE job_postings SET department = p.name FROM departments p
WHERE p.id = job_postings.department_id AND job_postings.target_level <> 'secretariat';
UPDATE job_postings SET unit = p.name FROM departments p
WHERE p.id = job_postings.department_id AND job_postings.target_level = 'secretariat';
UPDATE job_postings SET unit = b.name FROM bureaus b WHERE b.id = job_postings.bureau_id;

ALTER TABLE divisions DROP COLUMN master_division_id, DROP COLUMN secretariat_name, DROP COLUMN secretariat_description;
ALTER TABLE departments DROP COLUMN master_department_id;
DROP TABLE employee_bureaus, employee_departments, employee_divisions;

CREATE UNIQUE INDEX divisions_lower_name_key ON divisions (lower(name));
CREATE UNIQUE INDEX departments_division_lower_name_key ON departments (division_id, lower(name));
CREATE UNIQUE INDEX bureaus_department_lower_name_key ON bureaus (department_id, lower(name));

COMMENT ON TABLE divisions IS 'Master Data divisi untuk akun, hak akses dan lowongan.';
COMMENT ON TABLE departments IS 'Master Data departemen dan sekretariat per divisi.';
COMMENT ON TABLE bureaus IS 'Master Data biro dan bengkel per departemen.';
COMMENT ON TABLE applicants IS 'Akun pelamar. Unit asal mengacu pada hierarki Master Data.';
